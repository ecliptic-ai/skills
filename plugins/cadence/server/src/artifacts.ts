/** Append-only Gemini inference evidence, persisted before interpretation. */
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const cacheDir = process.env.CACHE_DIR || resolve(dirname(fileURLToPath(import.meta.url)), "../.mcp-cache");
const queues = new Map<string, Promise<void>>();
export function journalPathFor(sessionId: string): string {
  return resolve(cacheDir, "sessions", `${sessionId}-gemini.jsonl`);
}
async function append(path: string, record: unknown): Promise<void> {
  const line = JSON.stringify(record) + "\n";
  const next = (queues.get(path) ?? Promise.resolve()).then(async () => {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, line, "utf8");
  });
  queues.set(path, next);
  try { await next; } finally { if (queues.get(path) === next) queues.delete(path); }
}
export function evidenceError(error: unknown, path: string): Error {
  return new Error(`${error instanceof Error ? error.message : String(error)} (Gemini journal: ${path})`, { cause: error });
}
export async function journalInference<Q, R>(path: string, api: string, label: string, request: Q, invoke: (request: Q) => Promise<R>): Promise<R> {
  const callId = randomUUID();
  const base = { callId, api, label };
  await append(path, { ...base, timestamp: new Date().toISOString(), kind: "request", request });
  let response: R;
  try { response = await invoke(request); } catch (error) {
    const e = error as { name?: string; message?: string; status?: number; code?: string | number };
    await append(path, { ...base, timestamp: new Date().toISOString(), kind: "error", error: {
      name: e?.name, message: e?.message ?? String(error), status: e?.status, code: e?.code,
    } });
    throw evidenceError(error, path);
  }
  await append(path, { ...base, timestamp: new Date().toISOString(), kind: "response", response });
  return response;
}
export function parseEvidenceJson(text: string, path: string): any {
  try { return JSON.parse(text); } catch (error) { throw evidenceError(error, path); }
}
export async function saveProposal(sessionId: string, plan: unknown): Promise<string> {
  const path = resolve(cacheDir, "plans", `${sessionId}-${randomUUID()}.json`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(plan, null, 2), { flag: "wx" });
  return path;
}
