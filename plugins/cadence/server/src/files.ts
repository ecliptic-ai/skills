/**
 * Gemini Files API: upload + disk-backed cache.
 *
 * Gemini retains uploaded files for 48h. We cache file IDs keyed by
 * (absolute path, size, mtime) so re-runs within that window skip the upload.
 * Before trusting the cache we verify with `files.get` in case Gemini expired
 * or deleted the file early.
 */
import { GoogleGenAI } from "@google/genai";
import { randomUUID } from "node:crypto";
import { readFile, stat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = process.env.CACHE_DIR || resolve(__dirname, "../.mcp-cache");
const CACHE_PATH = resolve(CACHE_DIR, "gemini-files.json");

let cachedClient: GoogleGenAI | null = null;
export function client(): GoogleGenAI {
  if (!cachedClient) {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "Cadence needs GEMINI_API_KEY for Gemini requests. In Codex, configure the key as described in the Cadence README. In Claude Code, set gemini_api_key in the plugin options and reload the plugin.",
      );
    }
    cachedClient = new GoogleGenAI({ apiKey });
  }
  return cachedClient;
}

// --- MIME detection ---

const VIDEO_MIMES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  "3gp": "video/3gpp",
  flv: "video/x-flv",
  wmv: "video/wmv",
};

const AUDIO_MIMES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  aac: "audio/aac",
  ogg: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
};

export function detectMimeType(path: string, kind: "video" | "audio"): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  const map = kind === "video" ? VIDEO_MIMES : AUDIO_MIMES;
  const found = map[ext];
  if (!found) {
    throw new Error(
      `Unsupported ${kind} extension: .${ext}. Supported: ${Object.keys(map).join(", ")}`,
    );
  }
  return found;
}

// --- Cache ---

export type GeminiFile = {
  name: string;
  uri: string;
  mimeType: string;
};

const cacheEntrySchema = z.object({
  name: z.string().regex(/^files\/[^\s/]+$/),
  uri: z.string().min(1),
  mimeType: z.string().min(1),
  sourcePath: z.string().min(1),
  sourceSize: z.number().int().nonnegative(),
  sourceMtimeMs: z.number(),
  uploadedAtMs: z.number(),
});
const cacheSchema = z.record(z.string(), cacheEntrySchema);
type UploadCache = z.infer<typeof cacheSchema>;

async function loadCache(): Promise<UploadCache | null> {
  try {
    const cache = cacheSchema.parse(JSON.parse(await readFile(CACHE_PATH, "utf8")));
    if (Object.entries(cache).some(([path, entry]) => path !== entry.sourcePath)) {
      throw new Error("Source paths do not match their entries");
    }
    return cache;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Cannot read Gemini upload cache at ${CACHE_PATH}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

// Video and audio upload concurrently. Merge each change into the current disk
// inventory and expose only complete JSON documents to other readers.
let saveChain = Promise.resolve();
function updateCache(edit: (cache: UploadCache | null) => UploadCache | null): Promise<void> {
  const next = saveChain.then(async () => {
    const cache = edit(await loadCache());
    if (!cache) return;
    await mkdir(CACHE_DIR, { recursive: true });
    const temp = `${CACHE_PATH}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(cache, null, 2), { flag: "wx", mode: 0o600 });
      await rename(temp, CACHE_PATH);
    } finally {
      await rm(temp, { force: true });
    }
  });
  saveChain = next.catch(() => {});
  return next;
}

let uploadsInProgress = 0;

export async function uploadAndWait(path: string, mimeType: string): Promise<GeminiFile> {
  uploadsInProgress++;
  try {
    return await uploadFile(path, mimeType);
  } finally {
    uploadsInProgress--;
  }
}

async function uploadFile(path: string, mimeType: string): Promise<GeminiFile> {
  const ai = client();
  const absPath = resolve(path);
  const st = await stat(absPath);
  const cache = await loadCache();
  const cached = cache?.[absPath];

  if (cached && cached.sourceSize === st.size && cached.sourceMtimeMs === st.mtimeMs) {
    try {
      const remote = await ai.files.get({ name: cached.name });
      if (remote.state === "ACTIVE") {
        console.error(`cadence: reusing cached upload ${cached.name} for ${basename(absPath)}`);
        return { name: cached.name, uri: cached.uri, mimeType: cached.mimeType };
      }
      console.error(
        `cadence: cached upload ${cached.name} for ${basename(absPath)} is ${remote.state}; re-uploading`,
      );
    } catch (e) {
      // Fall through to re-upload — but say why, so silent cache misses are diagnosable.
      console.error(
        `cadence: cache verify failed for ${cached.name} (${e instanceof Error ? e.message : String(e)}); re-uploading ${basename(absPath)}`,
      );
    }
  } else if (cached) {
    console.error(`cadence: ${basename(absPath)} changed on disk since last upload; re-uploading`);
  }

  const buffer = await readFile(absPath);
  const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
  let file = await ai.files.upload({
    file: blob,
    config: { displayName: basename(absPath), mimeType },
  });

  while (file.state === "PROCESSING") {
    await new Promise((r) => setTimeout(r, 2000));
    file = await ai.files.get({ name: file.name! });
  }
  if (file.state === "FAILED") {
    throw new Error(`File processing failed: ${file.name}`);
  }

  const result: GeminiFile = {
    name: file.name!,
    uri: file.uri!,
    mimeType: file.mimeType!,
  };

  const entry = cacheEntrySchema.parse({
    ...result,
    sourcePath: absPath,
    sourceSize: st.size,
    sourceMtimeMs: st.mtimeMs,
    uploadedAtMs: Date.now(),
  });
  await updateCache((current) => {
    if (current === null && cache !== null) {
      throw new Error(`Gemini upload cache disappeared during upload: ${CACHE_PATH}`);
    }
    return { ...current, [absPath]: entry };
  });

  return result;
}

// --- Listing + purging (for the gemini-* tools) ---

export type UploadedFile = {
  name: string;
  displayName: string | null;
  uri: string;
  mimeType: string;
  sizeBytes: number | null;
  state: string;
  createTime: string | null;
  expirationTime: string | null;
};

export async function listUploadedFiles(): Promise<UploadedFile[]> {
  const ai = client();
  const pager = await ai.files.list();
  const out: UploadedFile[] = [];
  for await (const f of pager) {
    out.push({
      name: f.name ?? "",
      displayName: f.displayName ?? null,
      uri: f.uri ?? "",
      mimeType: f.mimeType ?? "",
      sizeBytes: f.sizeBytes ? Number(f.sizeBytes) : null,
      state: (f.state as any) ?? "UNKNOWN",
      createTime: f.createTime ? String(f.createTime) : null,
      expirationTime: f.expirationTime ? String(f.expirationTime) : null,
    });
  }
  return out;
}

export async function deleteUploadedFile(fileId: string): Promise<void> {
  const ai = client();
  await ai.files.delete({ name: fileId });
  try {
    await updateCache((cache) => {
      if (!cache) return null;
      const entries = Object.entries(cache);
      const keep = entries.filter(([, entry]) => entry.name !== fileId);
      return keep.length === entries.length ? null : Object.fromEntries(keep);
    });
  } catch (error) {
    throw new Error(`Deleted ${fileId}, but could not update the Gemini upload cache at ${CACHE_PATH}`, { cause: error });
  }
}

export async function purgeOrphans(dryRun: boolean): Promise<{
  kept: string[];
  orphans: UploadedFile[];
  deleted: string[];
}> {
  const all = await listUploadedFiles();
  if (!dryRun && uploadsInProgress > 0) {
    throw new Error("Wait for active Gemini uploads to finish before purging.");
  }
  const cache = await loadCache();
  if (cache === null) {
    throw new Error(`Missing Gemini upload cache at ${CACHE_PATH}. Use gemini-list-files to inspect remote files.`);
  }
  const cachedIds = new Set(Object.values(cache).map((e) => e.name));
  if (!dryRun && cachedIds.size === 0) {
    throw new Error("The Gemini upload cache is empty. Use gemini-delete-file for individual files.");
  }
  const kept: string[] = [];
  const orphans: UploadedFile[] = [];
  for (const f of all) {
    if (cachedIds.has(f.name)) kept.push(f.name);
    else orphans.push(f);
  }

  const deleted: string[] = [];
  if (!dryRun) {
    const ai = client();
    for (const f of orphans) {
      await ai.files.delete({ name: f.name });
      deleted.push(f.name);
    }
  }
  return { kept, orphans, deleted };
}
