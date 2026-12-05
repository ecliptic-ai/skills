import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
vi.mock("../src/files.js", () => ({
  client: () => ({ interactions: { create, delete: async () => {} }, models: { generateContent: generate } }),
  detectMimeType: () => "video/mp4",
  uploadAndWait: async () => ({ name: "files/test", uri: "gs://test", mimeType: "video/mp4" }),
}));
vi.mock("../src/sensors/audio.js", () => ({ getDuration: async () => 20, getBeatAnalysis: () => ({ beats: [0, 1, 2], bpm: 60, durationS: 2 }), nearestBeat: (_: unknown, n: number) => n }));
vi.mock("../src/sensors/video.js", () => ({
  getMetadata: async () => ({ durationS: 20, fps: 30, width: 16, height: 16, codec: "h264" }),
}));
const { create, generate } = vi.hoisted(() => ({ create: vi.fn(), generate: vi.fn() }));
import { beginSession, endSession, getActiveSession, hasActiveSession, sendTurn } from "../src/session.js";
import { findActionMoments, pickEnergySegment, planEdit, loadPlanFromLog, refineAnchor } from "../src/sensors/reason.js";
import { get, registerSourceDuration, reset } from "../src/timeline.js";
let session: Awaited<ReturnType<typeof beginSession>>;
async function records() {
  return (await readFile(session.journalPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
}
beforeEach(async () => {
  reset();
  create.mockReset().mockResolvedValue({ status: "completed", id: "warm", output_text: "ready", steps: [] });
  generate.mockReset();
  session = await beginSession({ videoPath: "/tmp/artifact-video", audioPath: "/tmp/artifact-audio", userIntent: "impact" });
});
afterEach(endSession);
it("keeps complete warmup and malformed turn evidence before parsing, with an inspectable path", async () => {
  create.mockResolvedValue({ status: "completed", id: "bad", output_text: "{broken", steps: [{ type: "thought", signature: "evidence" }] });
  await expect(findActionMoments()).rejects.toThrow(/journal.*\.jsonl/i);
  const rows = await records();
  expect(rows.map((r) => r.kind)).toEqual(["request", "response", "request", "response"]);
  expect(rows[0].request.input[0].uri).toBe("gs://test");
  expect(rows[3].response.output_text).toBe("{broken");
  expect(rows[3].response.steps[0].signature).toBe("evidence");
});
it("saves an editable proposal without changing timeline, journals concurrent refinement retries, then loads it", async () => {
  // An earlier edit at this path had only one second of video.
  registerSourceDuration(session.project.videoPath, 1);
  create.mockResolvedValueOnce({ status: "completed", id: "moments", output_text: JSON.stringify({
    moments: [{ start: "00:05.000", end: "00:09.000", description: "impact", intensity: 8 }],
  }) });
  await findActionMoments();
  create.mockResolvedValueOnce({ status: "completed", id: "segment", output_text: JSON.stringify({
    segmentStart: "00:00.000", segmentEnd: "00:02.000", reasoning: "drop",
  }) });
  await pickEnergySegment(2);
  create.mockResolvedValue({ status: "completed", id: "plan", output_text: JSON.stringify({ clips: [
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
  expect(rows.filter((r) => r.kind === "request")).toHaveLength(7);
  const sessionsDir = dirname(proposal.journalPath);
  expect((await readdir(sessionsDir)).filter((name) => name.startsWith(session.id))).toEqual([basename(proposal.journalPath)]);
  expect(await readdir(dirname(sessionsDir))).not.toContain("logs");
  await loadPlanFromLog(path);
  expect(get().clips).toHaveLength(2);
  expect(get().audio?.durationS).toBe(2);
});
it("journals network failure and keeps concurrent turns valid JSONL", async () => {
  create.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 403 })).mockResolvedValue({ status: "completed", id: "ok", output_text: "ok" });
  await expect(sendTurn("fail")).rejects.toThrow(/\.jsonl/);
  await Promise.all([sendTurn("one"), sendTurn("two")]);
  const rows = await records();
  expect(rows.find((r) => r.kind === "error").error).toMatchObject({ message: "offline", status: 403 });
  expect(rows.filter((r) => r.kind === "response")).toHaveLength(3);
});

it("retains malformed refinement evidence and exposes the session journal", async () => {
  generate.mockResolvedValue({ text: "not JSON", candidates: [{ finishReason: "STOP" }] });
  await expect(refineAnchor(session.files.video, 5, "hit", 20, session.journalPath)).rejects.toThrow(/journal.*\.jsonl/i);
  const rows = await records();
  expect(rows.at(-1).response.text).toBe("not JSON");
});
it("exposes evidence when a JSON response has the wrong domain shape", async () => {
  create.mockResolvedValue({ status: "completed", id: "wrong", output_text: "{}" });
  await expect(findActionMoments()).rejects.toThrow(/journal.*\.jsonl/i);
});

it.each(["moments", "segment"] as const)("stores delayed %s in the originating session", async (kind) => {
  const original = session;
  let finish!: (reply: unknown) => void;
  const started = new Promise<void>((startedCall) => {
    create.mockImplementationOnce(() => new Promise((resolve) => {
      finish = resolve;
      startedCall();
    }));
  });
  const pending = kind === "moments" ? findActionMoments() : pickEnergySegment(1);
  await started;
  const replacement = await beginSession({ videoPath: "/tmp/b.mp4", audioPath: "/tmp/b.wav", userIntent: "different footage" });
  const answer = kind === "moments"
    ? { moments: [{ start: "00:01.000", end: "00:02.000", description: "first project", intensity: 8 }] }
    : { segmentStart: "00:00.000", segmentEnd: "00:01.000", reasoning: "first project" };
  finish({ status: "completed", id: "late-reply", output_text: JSON.stringify(answer) });
  await pending;
  expect(replacement.artifacts).toEqual({});
  expect(original.artifacts[kind]).toBeDefined();
});

it("retains the working session when its replacement fails to open", async () => {
  create.mockRejectedValueOnce(Object.assign(new Error("invalid model"), { status: 400 }));
  await expect(beginSession({ ...session.project, userIntent: "replacement" })).rejects.toThrow("invalid model");
  expect(getActiveSession()).toBe(session);
  await sendTurn("continue the original");
  expect(create.mock.lastCall![0].previous_interaction_id).toBe("warm");
});

it("honors session-end submitted while a replacement is opening", async () => {
  const opening = beginSession({ ...session.project, userIntent: "replacement" });
  const closing = endSession();
  const replacement = await opening;
  expect((await closing).closedSessionId).toBe(replacement.id);
  expect(hasActiveSession()).toBe(false);
});

it("can warm up and refine with the advertised Gemini Pro model", async () => {
  vi.stubEnv("GEMINI_MODEL", "gemini-3.1-pro-preview");
  vi.resetModules();
  const proSessions = await import("../src/session.js");
  try {
    const pro = await proSessions.beginSession(session.project);
    const { refineAnchor } = await import("../src/sensors/reason.js");
    generate.mockResolvedValue({ text: '{"offsetS":0.5}' });
    await refineAnchor(pro.files.video, 5, "hit", 20, pro.journalPath);
    const warm = create.mock.lastCall![0];
    const refinement = generate.mock.lastCall![0];
    expect(warm.model).toBe("gemini-3.1-pro-preview");
    expect(warm.generation_config.thinking_level).toBe("low");
    expect(refinement.model).toBe(warm.model);
    expect(refinement.config.thinkingConfig.thinkingLevel).toBe("LOW");
  } finally {
    await proSessions.endSession();
    vi.unstubAllEnvs();
  }
});
