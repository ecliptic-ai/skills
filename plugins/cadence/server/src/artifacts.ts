/** Append-only Gemini inference evidence, persisted before interpretation. */
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
type GeminiError = Error & { status?: number; code?: string | number; headers?: Headers };

function isTransient(error: GeminiError): boolean {
  if (error?.status !== undefined) {
    return [408, 409, 429].includes(error.status) || (error.status >= 500 && error.status < 600);
  }
  return error?.name === "APIConnectionTimeoutError" ||
    (error?.name === "APIConnectionError" && (error.cause as Error | undefined)?.name === "ConnectionError");
}

function retryDelayMs(error: GeminiError, attempt: number): number {
  const milliseconds = error.headers?.get("retry-after-ms")?.trim();
  if (milliseconds && /^\d+(\.\d+)?$/.test(milliseconds)) return Number(milliseconds);
  const retryAfter = error.headers?.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (seconds >= 0) return seconds * 1000;
    if (Number.isNaN(seconds)) {
      const timestamp = Date.parse(retryAfter);
      if (Number.isFinite(timestamp)) return Math.max(0, timestamp - Date.now());
    }
  }
  return 500 * 2 ** (attempt - 1) * (1 - Math.random() * 0.25);
}

export async function journalInference<Q, R>(
  path: string,
  api: "interactions.create" | "generateContent",
  label: string,
  request: Q,
  invoke: (request: Q) => Promise<R>,
): Promise<R> {
  const callId = randomUUID();
  // Interactions normally retries four times inside the SDK. Its callers disable
  // that loop so every network attempt has durable evidence before the next one.
  const maxAttempts = api === "interactions.create" ? 5 : 1;
  for (let attempt = 1; ; attempt++) {
    const base = { callId, attempt, api, label };
    await append(path, { ...base, timestamp: new Date().toISOString(), kind: "request", request });
    let response: R;
    try {
      response = await invoke(request);
    } catch (error) {
      const e = error as GeminiError;
      const failure = {
        name: e?.name?.slice(0, 128),
        message: (e?.message ?? String(error)).slice(0, 1024),
        status: e?.status,
        code: typeof e?.code === "string" ? e.code.slice(0, 128) : e?.code,
      };
      await append(path, {
        ...base, timestamp: new Date().toISOString(), kind: "error", error: failure,
      });
      const waitMs = attempt < maxAttempts && isTransient(e) ? retryDelayMs(e, attempt) : undefined;
      if (waitMs === undefined || waitMs > 8000) {
        const status = failure.status === undefined ? "" : `HTTP ${failure.status}, `;
        throw new Error(`${failure.message} (${status}Gemini journal: ${path})`, { cause: error });
      }
      await delay(waitMs);
      continue;
    }
    await append(path, { ...base, timestamp: new Date().toISOString(), kind: "response", response });
    return response;
  }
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
