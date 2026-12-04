/** Tests for restoring a timeline from a logged plan (timeline-load-plan). */
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import { vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../src/files.js", () => ({
  client: () => ({ interactions: { create: vi.fn(), delete: vi.fn() }, models: {}, files: {} }),
  detectMimeType: () => "video/mp4",
  uploadAndWait: vi.fn(),
}));

import { loadPlanFromLog } from "../src/sensors/reason.js";
import { get, listIssues, reset } from "../src/timeline.js";

const dir = mkdtempSync(join(tmpdir(), "cadence-loadplan-"));
const SRC = join(dir, "video.mp4");
const audioPath = join(dir, "audio.wav");
const shortAudioInVideo = join(dir, "short-audio.mp4");
const taggedMkv = join(dir, "tagged.mkv");
const streamingMkv = join(dir, "streaming.mkv");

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

  it.each([taggedMkv, streamingMkv])("loads audio from %s using the length of its audio stream", async (mkv) => {
    const path = join(dir, "mkv-plan.json");
    writeFileSync(path, JSON.stringify({ ...applied, audioPath: mkv }));
    await loadPlanFromLog(path);
    const before = structuredClone(get());
    expect(before.audio).toEqual({ path: mkv, startS: 10, durationS: 3 });
    writeFileSync(path, JSON.stringify({ ...applied, audioPath: mkv, segmentBounds: { startS: 11, endS: 14 } }));
    await expect(loadPlanFromLog(path)).rejects.toThrow(/audio duration 13s/i);
    expect(get()).toEqual(before);
  });

  it.each([
    ["numeric type", { ...applied, clips: [{ ...applied.clips[0], positionS: "0" }] }],
    ["negative position", { ...applied, clips: [{ ...applied.clips[0], positionS: -0.04 }] }],
    ["bounds", { ...applied, clips: [{ ...applied.clips[0], sourceEndS: 999 }] }],
    ["overlap", { ...applied, clips: applied.clips.map((c) => ({ ...c, positionS: 0 })) }],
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
    ["segment past audio end", { ...applied, segmentBounds: { startS: 11, endS: 14 } }, /audio.*13/i],
    ["segment starting at audio EOF", { ...applied, segmentBounds: { startS: 13, endS: 13.01 } }, /audio.*13/i],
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
