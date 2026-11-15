/** Tests for restoring a timeline from a logged plan (timeline-load-plan). */
import { describe, it, expect, beforeEach } from "vitest";
import { vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../src/files.js", () => ({
  client: () => ({ interactions: { create: vi.fn(), delete: vi.fn() }, models: {}, files: {} }),
  detectMimeType: () => "video/mp4",
  uploadAndWait: vi.fn(),
}));

import { loadPlanFromLog } from "../src/sensors/reason.js";
import { get, listIssues, registerSourceDuration, reset } from "../src/timeline.js";

const SRC = "/tmp/loadplan-video.mp4";

const applied = {
  videoPath: SRC,
  audioPath: "/tmp/loadplan-audio.mp3",
  segmentBounds: { startS: 10, endS: 13 },
  clips: [
    { sourcePath: SRC, sourceStartS: 50, sourceEndS: 51.5, positionS: 0, description: "first" },
    { sourcePath: SRC, sourceStartS: 80, sourceEndS: 81.5, positionS: 1.5, description: "second" },
  ],
};

describe("loadPlanFromLog", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadence-loadplan-"));

  beforeEach(() => {
    reset();
    // Pre-register so the loader skips the ffprobe path for the fake file.
    registerSourceDuration(SRC, 200);
  });

  it("restores clips and audio from a full plan-edit log", async () => {
    const logPath = join(dir, "plan-edit-log.json");
    writeFileSync(logPath, JSON.stringify({ ts: "t", tool: "plan-edit", result: { applied } }));

    const result = await loadPlanFromLog(logPath);

    expect(result.clipIds).toHaveLength(2);
    const state = get();
    expect(state.clips.map((c) => c.meta.description)).toEqual(["first", "second"]);
    expect(state.audio).toEqual({ path: "/tmp/loadplan-audio.mp3", startS: 10, durationS: 3 });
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

  it.each([
    ["numeric type", { ...applied, clips: [{ ...applied.clips[0], positionS: "0" }] }],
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

  it("rejects files without an applied plan", async () => {
    const badPath = join(dir, "old-log.json");
    writeFileSync(badPath, JSON.stringify({ ts: "t", tool: "plan-edit", result: { rawClips: [] } }));

    await expect(loadPlanFromLog(badPath)).rejects.toThrow(/no applied plan/);
  });
});
