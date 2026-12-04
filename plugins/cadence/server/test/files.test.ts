import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), delete: vi.fn(), upload: vi.fn(), get: vi.fn() }));
vi.mock("@google/genai", () => ({ GoogleGenAI: class { files = api; } }));

function remote(id: string) {
  return { name: `files/${id}`, uri: `https://example.test/files/${id}`, mimeType: "video/mp4", state: "ACTIVE" };
}
function entry(path: string, id: string) {
  return { ...remote(id), sourcePath: path, sourceSize: 1, sourceMtimeMs: 123, uploadedAtMs: 456 };
}

let directory: string;
let cache: string;
let diskFiles: typeof import("../src/files.js");
let remaining: Map<string, ReturnType<typeof remote>>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cadence-files-test-"));
  cache = join(directory, "gemini-files.json");
  vi.stubEnv("CACHE_DIR", directory);
  vi.stubEnv("GEMINI_API_KEY", "test");
  vi.resetModules();
  vi.resetAllMocks();
  diskFiles = await import("../src/files.js");
  remaining = new Map([remote("kept"), remote("orphan")].map((file) => [file.name, file]));
  api.list.mockImplementation(async () => [...remaining.values()]);
  api.delete.mockImplementation(async ({ name }) => remaining.delete(name));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("Gemini upload inventory", () => {
  it.each([
    ["missing", undefined], ["malformed JSON", "{"], ["an array", "[]"], ["empty", "{}"],
    ["partially corrupt", JSON.stringify({ "/clip.mp4": entry("/clip.mp4", "kept"), "/other.mp4": { name: "" } })],
  ])("refuses an actual purge when the cache is %s", async (_label, content) => {
    if (content !== undefined) await writeFile(cache, content);
    await expect(diskFiles.purgeOrphans(false)).rejects.toThrow(/cache/i);
    expect([...remaining.keys()]).toEqual(["files/kept", "files/orphan"]);
  });

  it("refuses an actual purge when the cache cannot be read as a file", async () => {
    await mkdir(cache);
    await expect(diskFiles.purgeOrphans(false)).rejects.toThrow(/cache/i);
    expect(remaining.size).toBe(2);
  });

  it("preserves corrupt cache data across an upload attempt", async () => {
    const media = join(directory, "clip.mp4");
    await writeFile(media, "v");
    await writeFile(cache, "broken json");
    api.upload.mockResolvedValue(remote("fresh"));
    await expect(diskFiles.uploadAndWait(media, "video/mp4")).rejects.toThrow(/cache/i);
    expect(await readFile(cache, "utf8")).toBe("broken json");
    await expect(diskFiles.purgeOrphans(false)).rejects.toThrow(/cache/i);
    expect(remaining.size).toBe(2);
  });

  it("checks the current inventory again after a successful preview", async () => {
    await writeFile(cache, JSON.stringify({ "/clip.mp4": entry("/clip.mp4", "kept") }));
    const preview = await diskFiles.purgeOrphans(true);
    expect(preview.orphans.map((f) => f.name)).toEqual(["files/orphan"]);
    expect(preview.deleted).toEqual([]);
    await rm(cache);
    await expect(diskFiles.purgeOrphans(false)).rejects.toThrow(/cache/i);
    expect(remaining.size).toBe(2);
  });

  it("creates a first-run upload cache and deletes only an unreferenced file", async () => {
    const media = join(directory, "clip.mp4");
    await writeFile(media, "v");
    api.upload.mockResolvedValue(remote("kept"));
    await diskFiles.uploadAndWait(media, "video/mp4");
    expect(JSON.parse(await readFile(cache, "utf8"))[media].name).toBe("files/kept");
    const result = await diskFiles.purgeOrphans(false);
    expect(result.kept).toEqual(["files/kept"]);
    expect(result.deleted).toEqual(["files/orphan"]);
    expect([...remaining.keys()]).toEqual(["files/kept"]);
  });

  it("preserves an entry another server saved since this process last loaded the cache", async () => {
    const a = join(directory, "a.mp4");
    const b = join(directory, "b.mp4");
    await Promise.all([writeFile(a, "a"), writeFile(b, "b")]);
    api.upload.mockImplementation(async ({ config }) => remote(config.displayName));
    await diskFiles.uploadAndWait(a, "video/mp4");
    const stored = JSON.parse(await readFile(cache, "utf8"));
    stored["/other.mp4"] = entry("/other.mp4", "other");
    await writeFile(cache, JSON.stringify(stored));
    await diskFiles.uploadAndWait(b, "video/mp4");
    const current = JSON.parse(await readFile(cache, "utf8"));
    expect(current["/other.mp4"]?.name).toBe("files/other");
  });

  it("protects a remote upload while this server is still recording it", async () => {
    const media = join(directory, "clip.mp4");
    await writeFile(media, "v");
    await writeFile(cache, JSON.stringify({ "/clip.mp4": entry("/clip.mp4", "kept") }));
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((r) => { release = r; });
    const uploading = new Promise<void>((r) => { started = r; });
    api.upload.mockImplementation(async () => {
      const file = remote("new");
      remaining.set(file.name, file);
      started();
      await pending;
      return file;
    });
    const upload = diskFiles.uploadAndWait(media, "video/mp4");
    await uploading;
    try {
      await expect(diskFiles.purgeOrphans(false)).rejects.toThrow(/upload/i);
      expect(remaining.has("files/new")).toBe(true);
    } finally {
      release();
      await upload;
    }
    expect((await diskFiles.purgeOrphans(false)).deleted).toEqual(["files/orphan"]);
  });
});
