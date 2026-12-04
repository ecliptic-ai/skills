import { GoogleGenAI } from "@google/genai";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { refineAnchor } from "../src/sensors/reason.js";
import { beginSession, endSession, sendTurn } from "../src/session.js";

let sdk: GoogleGenAI;
const video = { name: "files/example", uri: "gs://example/video", mimeType: "video/mp4" };
vi.mock("../src/files.js", () => ({
  client: () => sdk,
  uploadAndWait: async () => video,
  detectMimeType: () => "video/mp4",
}));

const project = { videoPath: "/video.mp4", audioPath: "/audio.mp3", userIntent: "impact" };
const success = { id: "ready", status: "completed", steps: [] };
const unavailable = { error: { code: 503, message: "busy", details: [{ reason: "overloaded" }] } };
const replies: Array<{ status: number; body: unknown; headers?: Record<string, string> } | "disconnect"> = [];
const requests: string[] = [];
const server = createServer((req, res) => {
  req.resume();
  if (req.method === "DELETE") {
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
    return;
  }
  requests.push(req.url!);
  const reply = replies.shift() ?? { status: 400, body: { error: { message: "unexpected request" } } };
  if (reply === "disconnect") {
    req.socket.destroy();
    return;
  }
  res.writeHead(reply.status, { "content-type": "application/json", "retry-after-ms": "1", ...reply.headers });
  res.end(JSON.stringify(reply.body));
});

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cadence-attempts-"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  sdk = new GoogleGenAI({
    apiKey: "local-test-key",
    httpOptions: {
      baseUrl: `http://127.0.0.1:${port}`,
      retryOptions: { attempts: 2, initialDelay: 0 },
    },
  });
});
beforeEach(async () => {
  await endSession();
  replies.length = 0;
  requests.length = 0;
});
afterAll(async () => {
  await endSession();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(dir, { recursive: true, force: true });
});

async function journal(path: string) {
  return (await readFile(path, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
}

it("records each HTTP attempt for both warm-up and later interactions", async () => {
  for (const id of ["warm", "turn"]) {
    replies.push({ status: 503, body: unavailable }, { status: 200, body: { ...success, id } });
  }
  const session = await beginSession(project);
  await sendTurn("first");
  expect(requests).toHaveLength(4);
  const rows = await journal(session.journalPath);
  for (const label of ["warmup", "turn"]) {
    const attemptRows = rows.filter((r) => r.label === label);
    expect(attemptRows.map((r) => r.kind)).toEqual(["request", "error", "request", "response"]);
    expect(attemptRows[1].error).toMatchObject({ status: 503, message: expect.stringContaining("busy") });
    expect(attemptRows[0].request).toEqual(attemptRows[2].request);
  }
  expect(session.turnCount).toBe(1);
  expect(session.lastInteractionId).toBe("turn");
});

it("surfaces the fifth transient failure and journals every attempt", async () => {
  replies.push({ status: 200, body: success });
  const session = await beginSession(project);
  for (let i = 0; i < 5; i++) replies.push({ status: 503, body: unavailable });
  await expect(sendTurn("try")).rejects.toThrow(/503.*\.jsonl/);
  const rows = (await journal(session.journalPath)).filter((r) => r.label === "turn");
  expect(requests).toHaveLength(6);
  expect(rows.filter((r) => r.kind === "error" && r.error.status === 503)).toHaveLength(5);
  expect(rows.filter((r) => r.kind === "request")).toHaveLength(5);
  expect(session.lastInteractionId).toBe("ready");
  expect(session.turnCount).toBe(0);
});

it("journals and retries a disconnected interaction", async () => {
  replies.push("disconnect", { status: 200, body: success });
  const session = await beginSession(project);
  expect(requests).toHaveLength(2);
  const rows = await journal(session.journalPath);
  expect(rows.map((r) => r.kind)).toEqual(["request", "error", "request", "response"]);
  expect(session.lastInteractionId).toBe("ready");
});

it("surfaces a rejected interaction configuration after a single attempt", async () => {
  const message = `invalid configuration ${"x".repeat(20_000)}`;
  replies.push({ status: 200, body: success }, { status: 400, body: { error: { message } } });
  const session = await beginSession(project);
  await expect(sendTurn("rejected")).rejects.toThrow(/400.*\.jsonl/);
  expect(requests).toHaveLength(2);
  const rows = (await journal(session.journalPath)).filter((r) => r.label === "turn");
  expect(rows.map((r) => r.kind)).toEqual(["request", "error"]);
  expect(Object.keys(rows[1].error).sort()).toEqual(["message", "name", "status"]);
  expect(rows[1].error.message).toContain("invalid configuration");
  expect(rows[1].error.message.length).toBeLessThanOrEqual(1024);
  expect(session.lastInteractionId).toBe("ready");
});

it("surfaces a server retry delay that exceeds the local backoff budget", async () => {
  replies.push(
    { status: 200, body: success },
    { status: 503, body: unavailable, headers: { "retry-after-ms": "", "retry-after": "120" } },
    { status: 200, body: { ...success, id: "unexpected" } },
  );
  const session = await beginSession(project);
  await expect(sendTurn("busy")).rejects.toThrow(/503.*\.jsonl/);
  expect(requests).toHaveLength(2);
  expect(session.lastInteractionId).toBe("ready");
});

it("keeps one HTTP attempt per refinement even with SDK-level retries configured", async () => {
  replies.push(
    { status: 503, body: unavailable },
    { status: 200, body: { candidates: [{ content: { parts: [{ text: '{"offsetS":1}' }] } }] } },
  );
  const path = join(dir, "refinement.jsonl");
  await expect(refineAnchor(video, 3, "impact", 10, path)).rejects.toThrow(/503.*\.jsonl/);
  expect(requests).toHaveLength(1);
  const rows = await journal(path);
  expect(rows.map((r) => r.kind)).toEqual(["request", "error"]);
  expect(rows[1].error.status).toBe(503);
});
