/**
 * Tests for session turnLock serialization and Interactions API chaining.
 * Mocks the Gemini client at the files.ts module boundary so nothing hits the network.
 */
import { readFile } from "node:fs/promises";
import { describe, it, expect, beforeEach, vi } from "vitest";

// Must hoist above imports. Defines fake Gemini client whose behavior we
// control per-test via the exported mock fns.
vi.mock("../src/files.js", async (importOriginal) => {
  const { detectMimeType } = await importOriginal<typeof import("../src/files.js")>();
  const mockInteractionsCreate = vi.fn();
  const mockInteractionsDelete = vi.fn().mockResolvedValue(undefined);
  const mockClient = {
    interactions: { create: mockInteractionsCreate, delete: mockInteractionsDelete },
    files: { get: vi.fn(), upload: vi.fn() },
  };
  return {
    client: () => mockClient,
    detectMimeType,
    uploadAndWait: vi.fn().mockResolvedValue({
      name: "files/test",
      uri: "gs://test",
      mimeType: "video/mp4",
    }),
  };
});

import { beginSession, sendTurn, endSession, getActiveSession, hasActiveSession } from "../src/session.js";
import { client, uploadAndWait } from "../src/files.js";

// Grab the same mock fns the session module sees.
const mockCreate = (client() as any).interactions.create;
const mockDelete = (client() as any).interactions.delete;

let interactionCounter = 0;
function fakeInteraction(overrides: Record<string, unknown> = {}) {
  interactionCounter += 1;
  return {
    id: `int-${interactionCounter}`,
    status: "completed",
    output_text: "",
    steps: [],
    usage: {},
    ...overrides,
  };
}

// Opens a session (which issues the warm-up interaction, id int-1) and then
// clears call history, so tests observe only their own sendTurn calls.
async function freshSession() {
  mockCreate.mockImplementation(async () => fakeInteraction());
  await endSession();
  await beginSession({
    videoPath: "/tmp/fake-video.mp4",
    audioPath: "/tmp/fake-audio.mp3",
    userIntent: "test intent",
  });
  mockCreate.mockClear();
}

describe("session warm-up", () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockDelete.mockClear();
    interactionCounter = 0;
  });

  it("session-begin sends the media files in a warm-up interaction", async () => {
    mockCreate.mockImplementation(async () => fakeInteraction());
    await endSession();
    await beginSession({
      videoPath: "/tmp/fake-video.mp4",
      audioPath: "/tmp/fake-audio.mp3",
      userIntent: "test intent",
    });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const warm = mockCreate.mock.calls[0][0];
    expect(warm.input.map((p: any) => p.type)).toEqual(["video", "audio", "text"]);
    expect(warm.input[0].uri).toBe("gs://test");
    expect(warm.system_instruction).toContain("test intent");
    expect(warm.generation_config).toEqual({ thinking_level: "minimal", max_output_tokens: 16 });
    expect(warm.previous_interaction_id).toBeUndefined();
  });

  it("passes videoResolution through to the warm-up video part", async () => {
    mockCreate.mockImplementation(async () => fakeInteraction());
    await endSession();
    await beginSession({
      videoPath: "/tmp/fake-video.mp4",
      audioPath: "/tmp/fake-audio.mp3",
      userIntent: "test intent",
      videoResolution: "high",
    });

    const warm = mockCreate.mock.calls[0][0];
    expect(warm.input[0].resolution).toBe("high");
    expect(warm.input[1].resolution).toBeUndefined();
  });

  it.each([
    ["clip.MOV", "video/quicktime", "video/mov"],
    ["clip.avi", "video/x-msvideo", "video/avi"],
  ])("sends Interactions MIME types even when %s and M4A reuse older uploads", async (videoPath, storedType, inputType) => {
    await endSession();
    vi.mocked(uploadAndWait)
      .mockResolvedValueOnce({ name: "files/video", uri: "gs://video", mimeType: storedType })
      .mockResolvedValueOnce({ name: "files/audio", uri: "gs://audio", mimeType: "audio/mp4" });
    mockCreate.mockResolvedValue(fakeInteraction());

    await beginSession({ videoPath, audioPath: "song.m4a", userIntent: "cut on the beat" });
    expect(mockCreate.mock.calls[0][0].input.slice(0, 2)).toEqual([
      { type: "video", uri: "gs://video", mime_type: inputType },
      { type: "audio", uri: "gs://audio", mime_type: "audio/m4a" },
    ]);
  });

  it("rejects Matroska before uploading either file", async () => {
    await endSession();
    vi.mocked(uploadAndWait).mockClear();
    await expect(beginSession({ videoPath: "clip.mkv", audioPath: "song.mp3", userIntent: "edit" }))
      .rejects.toThrow(/mkv/i);
    expect(uploadAndWait).not.toHaveBeenCalled();
  });

  it("session-begin throws when the warm-up returns no interaction id", async () => {
    mockCreate.mockResolvedValue(fakeInteraction({ id: undefined }));
    await endSession();
    await expect(
      beginSession({
        videoPath: "/tmp/fake-video.mp4",
        audioPath: "/tmp/fake-audio.mp3",
        userIntent: "test intent",
      }),
    ).rejects.toThrow(/warm-up/);
  });

  it("refuses to open a chain from a failed warm-up with an id", async () => {
    await endSession();
    mockCreate.mockResolvedValue(fakeInteraction({ status: "failed", errors: [{ message: "media unreadable" }] }));
    await expect(beginSession({
      videoPath: "/tmp/fake-video.mp4",
      audioPath: "/tmp/fake-audio.mp3",
      userIntent: "test intent",
    })).rejects.toThrow(/failed.*\.jsonl/);
    expect(hasActiveSession()).toBe(false);
  });
});

describe("turnLock serialization", () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockDelete.mockClear();
    interactionCounter = 0;
  });

  it("serializes two concurrent sendTurn calls", async () => {
    await freshSession();

    const order: string[] = [];
    mockCreate.mockImplementation(async (req: any) => {
      order.push(`start:${req.input}`);
      await new Promise((r) => setTimeout(r, req.input === "slow" ? 50 : 10));
      order.push(`end:${req.input}`);
      return fakeInteraction({ output_text: `reply-${req.input}` });
    });

    const [r1, r2] = await Promise.all([sendTurn("slow"), sendTurn("fast")]);

    expect(r1.text).toBe("reply-slow");
    expect(r2.text).toBe("reply-fast");
    // Second turn must not start until the first ends
    expect(order).toEqual(["start:slow", "end:slow", "start:fast", "end:fast"]);
  });

  it("chains every turn via previous_interaction_id, starting from the warm-up", async () => {
    await freshSession(); // warm-up is int-1

    mockCreate.mockImplementation(async (req: any) =>
      fakeInteraction({ output_text: `r-${req.input}` }),
    );
    await sendTurn("q1"); // int-2
    await sendTurn("q2"); // int-3

    const firstCall = mockCreate.mock.calls[0][0];
    const secondCall = mockCreate.mock.calls[1][0];

    // Turns send only the message; the files traveled with the warm-up.
    expect(firstCall.input).toBe("q1");
    expect(firstCall.previous_interaction_id).toBe("int-1");
    expect(secondCall.input).toBe("q2");
    expect(secondCall.previous_interaction_id).toBe("int-2");
  });

  it("re-specifies system_instruction and thinking_summaries on every turn", async () => {
    await freshSession();

    mockCreate.mockImplementation(async () => fakeInteraction());
    await sendTurn("q1");
    await sendTurn("q2");

    for (const [req] of mockCreate.mock.calls) {
      expect(req.system_instruction).toContain("test intent");
      expect(req.generation_config).toEqual({ thinking_summaries: "auto" });
    }
  });

  it("passes a per-turn thinkingLevel into generation_config", async () => {
    await freshSession();
    mockCreate.mockResolvedValue(fakeInteraction());

    await sendTurn("simple judgment", { thinkingLevel: "low" });

    const req = mockCreate.mock.calls[0][0];
    expect(req.generation_config).toEqual({ thinking_summaries: "auto", thinking_level: "low" });
  });

  it("a failed turn does not break the lock chain", async () => {
    await freshSession();

    mockCreate
      .mockRejectedValueOnce(new Error("api error"))
      .mockResolvedValueOnce(fakeInteraction({ output_text: "ok" }));

    await expect(sendTurn("failing")).rejects.toThrow("api error");
    const r = await sendTurn("good");
    expect(r.text).toBe("ok");
  });

  it("throws when the API returns no interaction id", async () => {
    await freshSession();
    mockCreate.mockResolvedValue(fakeInteraction({ id: undefined }));

    await expect(sendTurn("hello")).rejects.toThrow(/no interaction id/);
  });

  it.each([
    { status: "incomplete", id: "partial" },
    { status: "failed", id: "failure" },
    { status: "in_progress", id: "unfinished" },
    { status: undefined, id: "unknown" },
    { status: "completed", id: "  " },
  ])("preserves the chain and journals an unusable turn ($status, $id)", async (fields) => {
    await freshSession();
    const session = getActiveSession();
    const response = fakeInteraction({ ...fields, output_text: "partial reply" });
    mockCreate.mockResolvedValueOnce(response);
    await expect(sendTurn("first")).rejects.toThrow(/\.jsonl/);
    expect(session.lastInteractionId).toBe("int-1");
    expect(session.turnCount).toBe(0);
    const lines = (await readFile(session.journalPath, "utf8")).trimEnd().split("\n");
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      kind: "response", response: JSON.parse(JSON.stringify(response)),
    });
    await sendTurn("second");
    expect(mockCreate.mock.calls[1][0].previous_interaction_id).toBe("int-1");
  });

  it("passes response_format when responseJsonSchema is provided", async () => {
    await freshSession();
    mockCreate.mockResolvedValue(fakeInteraction({ output_text: "{}" }));

    const schema = { type: "object", properties: {} };
    await sendTurn("hello", { responseJsonSchema: schema });

    const req = mockCreate.mock.calls[0][0];
    expect(req.response_format).toEqual({
      type: "text",
      mime_type: "application/json",
      schema,
    });
  });

  it("collects thought summaries from thought steps", async () => {
    await freshSession();
    mockCreate.mockResolvedValue(
      fakeInteraction({
        output_text: "the answer",
        steps: [
          {
            type: "thought",
            signature: "sig",
            summary: [{ type: "text", text: "internal reasoning" }],
          },
          { type: "model_output", content: [{ type: "text", text: "the answer" }] },
        ],
        usage: { total_thought_tokens: 5, total_tokens: 42 },
      }),
    );

    const r = await sendTurn("hi");
    expect(r.text).toBe("the answer");
    expect(r.thoughts).toEqual(["internal reasoning"]);
    expect(r.usage.thoughtsTokens).toBe(5);
    expect(r.usage.totalTokens).toBe(42);
  });

  it("deletes the stored interaction chain on session end", async () => {
    await freshSession(); // warm-up is int-1
    mockCreate.mockResolvedValue(fakeInteraction());

    await sendTurn("hello"); // int-2
    await endSession();

    expect(mockDelete).toHaveBeenCalledWith("int-2");
  });
});
