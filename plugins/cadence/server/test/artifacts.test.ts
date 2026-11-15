import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
vi.mock("../src/files.js", () => ({
  client: () => ({ interactions: { create, delete: async () => {} }, models: { generateContent: generate } }),
  detectMimeType: () => "video/mp4",
  uploadAndWait: async () => ({ name: "files/test", uri: "gs://test", mimeType: "video/mp4" }),
}));
vi.mock("../src/sensors/audio.js", () => ({ getBeatAnalysis: () => ({ beats: [0, 1, 2], bpm: 60 }), nearestBeat: (_: unknown, n: number) => n }));
const { create, generate } = vi.hoisted(() => ({ create: vi.fn(), generate: vi.fn() }));
import { beginSession, endSession, sendTurn, storeMoments, storeSegment } from "../src/session.js";
import { findActionMoments, planEdit, loadPlanFromLog, refineAnchor } from "../src/sensors/reason.js";
import { get, reset, registerSourceDuration } from "../src/timeline.js";
let session: Awaited<ReturnType<typeof beginSession>>;
async function records() {
  return (await readFile(session.journalPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
}
beforeEach(async () => {
  reset();
  create.mockReset().mockResolvedValue({ id: "warm", output_text: "ready", steps: [] });
  generate.mockReset();
  session = await beginSession({ videoPath: "/tmp/artifact-video", audioPath: "/tmp/artifact-audio", userIntent: "impact" });
  registerSourceDuration(session.project.videoPath, 20);
});
afterEach(endSession);
it("keeps complete warmup and malformed turn evidence before parsing, with an inspectable path", async () => {
  create.mockResolvedValue({ id: "bad", output_text: "{broken", steps: [{ type: "thought", signature: "evidence" }] });
  await expect(findActionMoments()).rejects.toThrow(/journal.*\.jsonl/i);
  const rows = await records();
  expect(rows.map((r) => r.kind)).toEqual(["request", "response", "request", "response"]);
  expect(rows[0].request.input[0].uri).toBe("gs://test");
  expect(rows[3].response.output_text).toBe("{broken");
  expect(rows[3].response.steps[0].signature).toBe("evidence");
});
it("saves an editable proposal without changing timeline, journals concurrent refinement retries, then loads it", async () => {
  storeMoments([{ startS: 5, endS: 9, description: "impact", intensity: 8 }]);
  storeSegment({ segmentStartS: 0, segmentEndS: 2, reasoning: "drop" });
  create.mockResolvedValue({ id: "plan", output_text: JSON.stringify({ clips: [
    { anchorTimestamp: "00:05.000", buildupS: 0, resolutionS: 1, targetBeat: "00:00.000", description: "one" },
    { anchorTimestamp: "00:08.000", buildupS: 0, resolutionS: 1, targetBeat: "00:01.000", description: "two" },
  ] }) });
  generate.mockResolvedValueOnce({ text: '{"offsetS":99}' }).mockResolvedValue({ text: '{"offsetS":1.25}', candidates: [] });
  const before = structuredClone(get());
  const proposal = await planEdit();
  expect(get()).toEqual(before);
  const path = proposal.planPath;
  const editable = JSON.parse(await readFile(path, "utf8"));
  expect(editable.clips).toHaveLength(2);
  expect(editable.clips[0].sourceStartS).toBe(5);
  const rows = await records();
  expect(rows.filter((r) => r.api === "generateContent" && r.kind === "response")).toHaveLength(3);
  expect(rows.filter((r) => r.kind === "request")).toHaveLength(5);
  await loadPlanFromLog(path);
  expect(get().clips).toHaveLength(2);
  expect(get().audio?.durationS).toBe(2);
});
it("journals network failure and keeps concurrent turns valid JSONL", async () => {
  create.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 503 })).mockResolvedValue({ id: "ok", output_text: "ok" });
  await expect(sendTurn("fail")).rejects.toThrow(/\.jsonl/);
  await Promise.all([sendTurn("one"), sendTurn("two")]);
  const rows = await records();
  expect(rows.find((r) => r.kind === "error").error).toMatchObject({ message: "offline", status: 503 });
  expect(rows.filter((r) => r.kind === "response")).toHaveLength(3);
});

it("retains malformed refinement evidence and exposes the session journal", async () => {
  generate.mockResolvedValue({ text: "not JSON", candidates: [{ finishReason: "STOP" }] });
  await expect(refineAnchor(session.files.video, 5, "hit", 20, session.journalPath)).rejects.toThrow(/journal.*\.jsonl/i);
  const rows = await records();
  expect(rows.at(-1).response.text).toBe("not JSON");
});
it("exposes evidence when a JSON response has the wrong domain shape", async () => {
  create.mockResolvedValue({ id: "wrong", output_text: "{}" });
  await expect(findActionMoments()).rejects.toThrow(/journal.*\.jsonl/i);
});
