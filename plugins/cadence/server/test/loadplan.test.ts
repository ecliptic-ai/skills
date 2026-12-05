/** Tests for restoring a timeline from a logged plan (timeline-load-plan). */
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import { vi } from "vitest";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

vi.mock("../src/files.js", () => ({
  client: () => ({ interactions: { create: vi.fn(), delete: vi.fn() }, models: {}, files: {} }),
  detectMimeType: () => "video/mp4",
  uploadAndWait: vi.fn(),
}));

import { loadPlanFromLog } from "../src/sensors/reason.js";
import { get, knownSourceDuration, listIssues, reset } from "../src/timeline.js";

const dir = mkdtempSync(join(tmpdir(), "cadence-loadplan-"));
const SRC = join(dir, "video.mp4");
const audioPath = join(dir, "audio.wav");
const shortAudioInVideo = join(dir, "short-audio.mp4");
const taggedMkv = join(dir, "tagged.mkv");
const streamingMkv = join(dir, "streaming.mkv");
const shortVideo = join(dir, "short-video.mp4");
const shortVideoTagged = join(dir, "short-video-tagged.mkv");
const delayedVideoTagged = join(dir, "delayed-video-tagged.mkv");
const shortVideoStreaming = join(dir, "short-video-streaming.mkv");
const shortElementaryVideo = join(dir, "short-video.h264");
const delayedAudioTagged = join(dir, "delayed-audio-tagged.mkv");

const applied = {
  videoPath: SRC,
  audioPath,
  segmentBounds: { startS: 10, endS: 13 },
  clips: [
    { sourcePath: SRC, sourceStartS: 50, sourceEndS: 51.5, positionS: 0, description: "first" },
    { sourcePath: SRC, sourceStartS: 80, sourceEndS: 81.5, positionS: 1.5, description: "second" },
  ],
};

describe("loadPlanFromLog", () => {
  beforeAll(() => {
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=s=16x16:r=1:d=90", SRC]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono:d=13", audioPath]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-i", SRC, "-t", "1", "-i", audioPath, "-c:v", "copy", "-c:a", "aac", shortAudioInVideo]);
    const mux = ["-loglevel", "error", "-i", SRC, "-i", audioPath, "-map", "0:v", "-map", "1:a", "-c", "copy"];
    execFileSync("ffmpeg", [...mux, taggedMkv]);
    execFileSync("ffmpeg", [...mux, "-live", "1", streamingMkv]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=s=16x16:r=10:d=1",
      "-t", "5", "-i", audioPath, "-c:v", "libx264", "-c:a", "alac", shortVideo]);
    const remux = ["-loglevel", "error", "-i", shortVideo, "-c", "copy"];
    execFileSync("ffmpeg", [...remux, shortVideoTagged]);
    execFileSync("ffmpeg", [...remux, "-live", "1", shortVideoStreaming]);
    execFileSync("ffmpeg", [...remux, "-map", "0:v:0", shortElementaryVideo]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-itsoffset", "2", "-i", shortVideo, "-i", shortVideo,
      "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", delayedVideoTagged]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-itsoffset", "2", "-i", audioPath, "-i", SRC,
      "-map", "1:v:0", "-map", "0:a:0", "-c", "copy", delayedAudioTagged]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => { reset(); });

  it("restores clips and audio from a full plan-edit log", async () => {
    const logPath = join(dir, "plan-edit-log.json");
    writeFileSync(logPath, JSON.stringify({ ts: "t", tool: "plan-edit", result: { applied } }));

    const result = await loadPlanFromLog(logPath);

    expect(result.clipIds).toHaveLength(2);
    const state = get();
    expect(state.clips.map((c) => c.meta.description)).toEqual(["first", "second"]);
    expect(state.audio).toEqual({ path: audioPath, startS: 10, durationS: 3 });
    expect(state.segmentBounds).toEqual({ startS: 10, endS: 13 });
    expect(listIssues()).toEqual([]);
  });

  it("accepts a bare applied-plan JSON", async () => {
    const barePath = join(dir, "bare-plan.json");
    writeFileSync(barePath, JSON.stringify(applied));

    const result = await loadPlanFromLog(barePath);
    expect(result.clipIds).toHaveLength(2);
    expect(get().clips).toHaveLength(2);
  });

  it("imports a clip positioned at the segment origin by floating-point beat arithmetic", async () => {
    const first = { ...applied.clips[0], positionS: 0.3 - 0.1 - 0.2 };
    const path = join(dir, "rounded-position.json");
    writeFileSync(path, JSON.stringify({ ...applied, clips: [first, applied.clips[1]] }));
    await loadPlanFromLog(path);
    expect(get().clips[0].positionS).toBeCloseTo(0, 12);
    expect(listIssues()).toEqual([]);
  });

  it.each([taggedMkv, streamingMkv, delayedAudioTagged])("loads audio from %s using the length of its audio stream", async (mkv) => {
    const path = join(dir, "mkv-plan.json");
    writeFileSync(path, JSON.stringify({ ...applied, audioPath: mkv }));
    await loadPlanFromLog(path);
    const before = structuredClone(get());
    expect(before.audio).toEqual({ path: mkv, startS: 10, durationS: 3 });
    writeFileSync(path, JSON.stringify({ ...applied, audioPath: mkv, segmentBounds: { startS: 11, endS: 14 } }));
    await expect(loadPlanFromLog(path)).rejects.toThrow(/audio duration 13s/i);
    expect(get()).toEqual(before);
  });

  const shortVideoSources = [shortVideo, shortVideoTagged, delayedVideoTagged, shortVideoStreaming, shortElementaryVideo];
  it.each(shortVideoSources)("bounds clips by the first video track in %s", async (sourcePath) => {
    const path = join(dir, "video-track-plan.json");
    const plan = {
      videoPath: sourcePath, audioPath, segmentBounds: { startS: 0, endS: 1 },
      clips: [{ sourcePath, sourceStartS: 0, sourceEndS: 1, positionS: 0, description: "one second of video" }],
    };
    writeFileSync(path, JSON.stringify(plan));
    await loadPlanFromLog(path);
    expect(knownSourceDuration(sourcePath)).toBeCloseTo(1, 6);
    const before = structuredClone(get());
    plan.clips[0].sourceStartS = 3;
    plan.clips[0].sourceEndS = 4;
    writeFileSync(path, JSON.stringify(plan));
    await expect(loadPlanFromLog(path)).rejects.toThrow(/source.*duration/i);
    expect(get()).toEqual(before);
  });

  it.each(["deleted", "replaced"] as const)("rechecks a previously loaded source after it is %s", async (change) => {
    const sourcePath = join(dir, `cached-${change}.mp4`);
    const path = join(dir, "cached-plan.json");
    copyFileSync(SRC, sourcePath);
    writeFileSync(path, JSON.stringify({
      ...applied, videoPath: sourcePath, clips: applied.clips.map((clip) => ({ ...clip, sourcePath })),
    }));
    await loadPlanFromLog(path);
    const before = structuredClone(get());
    if (change === "deleted") rmSync(sourcePath);
    else copyFileSync(shortVideo, sourcePath);
    await expect(loadPlanFromLog(path)).rejects.toThrow(change === "deleted" ? /cached-deleted/ : /source.*duration/i);
    expect(get()).toEqual(before);
    expect(knownSourceDuration(sourcePath)).toBe(90);
  });

  it("rechecks source media during manual clip additions and insertions", async () => {
    const sourcePath = join(dir, "manual-source.mp4");
    copyFileSync(SRC, sourcePath);
    const client = new Client({ name: "cadence-test", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath, args: ["--import", "tsx", fileURLToPath(new URL("../index.ts", import.meta.url))],
      env: { CADENCE_LAZY_SETUP: "1", PATH: process.env.PATH! }, stderr: "pipe",
    });
    try {
      await client.connect(transport);
      const add = { name: "timeline-add-clip", arguments: { sourceUri: sourcePath, videoStartS: 0, videoEndS: 1, positionS: 0 } };
      expect((await client.callTool(add)).isError).toBeFalsy();
      copyFileSync(shortVideo, sourcePath);
      const inserted = await client.callTool({ name: "timeline-insert-clip", arguments: {
        sourcePath, sourceStartS: 3, sourceEndS: 4, positionS: 1, description: "outside the replaced source",
      } });
      const [{ text }] = inserted.content as { text: string }[];
      expect(JSON.parse(text).issues).toContainEqual(expect.objectContaining({ type: "source-bounds" }));
      rmSync(sourcePath);
      expect((await client.callTool(add)).isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it.each([
    ["numeric type", { ...applied, clips: [{ ...applied.clips[0], positionS: "0" }] }],
    ["negative position", { ...applied, clips: [{ ...applied.clips[0], positionS: -0.04 }] }],
    ["bounds", { ...applied, clips: [{ ...applied.clips[0], sourceEndS: 999 }] }],
    ["overlap", { ...applied, clips: applied.clips.map((c) => ({ ...c, positionS: 0 })) }],
    ["interior gap", { ...applied, clips: [applied.clips[0], { ...applied.clips[1], positionS: 2, sourceStartS: 80.5 }] }],
    ["segment", { ...applied, segmentBounds: { startS: 13, endS: 10 } }],
    ["empty clips", { ...applied, clips: [] }],
    ["anchor", { ...applied, clips: [{ ...applied.clips[0], anchor: { sourceTimestampS: "bad" } }] }],
  ])("rejects invalid %s and preserves the active timeline", async (_, invalid) => {
    const validPath = join(dir, "valid.json");
    writeFileSync(validPath, JSON.stringify(applied));
    await loadPlanFromLog(validPath);
    const before = structuredClone(get());
    const badPath = join(dir, "invalid.json");
    writeFileSync(badPath, JSON.stringify(invalid));
    await expect(loadPlanFromLog(badPath)).rejects.toThrow(/invalid|clips|segment|source|overlap/i);
    expect(get()).toEqual(before);
  });

  it.each([
    ["missing audio", { ...applied, audioPath: join(dir, "missing.wav") }, /audio.*missing\.wav/i],
    ["video-only audio file", { ...applied, audioPath: SRC }, /audio stream/i],
    ["audio-only video source", { ...applied, clips: applied.clips.map((c) => ({ ...c, sourcePath: audioPath })) }, /video stream/i],
    ["segment past audio end", { ...applied, segmentBounds: { startS: 11, endS: 14 } }, /audio.*13/i],
    ["segment starting at audio EOF", { ...applied, segmentBounds: { startS: 13, endS: 13.01 },
      clips: [{ ...applied.clips[0], sourceEndS: 50.01 }] }, /audio.*13/i],
    ["segment past audio stream in a longer video", { ...applied, audioPath: shortAudioInVideo }, /audio.*1(?:\.0+)?s/i],
    ["multiple video sources", { ...applied, clips: [applied.clips[0], { ...applied.clips[1], sourcePath: shortAudioInVideo }] }, /source/i],
  ] as const)("rejects %s before replacing the active timeline", async (_, invalid, message) => {
    const path = join(dir, "import.json");
    writeFileSync(path, JSON.stringify(applied));
    await loadPlanFromLog(path);
    const before = structuredClone(get());
    writeFileSync(path, JSON.stringify(invalid));
    await expect(loadPlanFromLog(path)).rejects.toThrow(message);
    expect(get()).toEqual(before);
  });

  it("rejects files without an applied plan", async () => {
    const badPath = join(dir, "old-log.json");
    writeFileSync(badPath, JSON.stringify({ ts: "t", tool: "plan-edit", result: { rawClips: [] } }));

    await expect(loadPlanFromLog(badPath)).rejects.toThrow(/no applied plan/);
  });
});
