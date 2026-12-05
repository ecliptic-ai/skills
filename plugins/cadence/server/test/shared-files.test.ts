import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let directory: string;
let workers: ChildProcess[];
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cadence-shared-files-"));
  await mkdir(join(directory, "files"));
  workers = [];
});
afterEach(async () => {
  await Promise.all(workers.map((child) => stop(child)));
  await rm(directory, { recursive: true, force: true });
});

function worker(key = "test") {
  const child = fork(new URL("./fixtures/gemini-worker.mjs", import.meta.url), {
    execArgv: ["--import", "tsx"],
    env: { ...process.env, GEMINI_API_KEY: key, CACHE_DIR: directory },
  });
  workers.push(child);
  return child;
}

async function command(child: ChildProcess, data: object | string) {
  const message = once(child, "message");
  child.send(data);
  const [reply] = await message;
  if (reply.error) throw new Error(reply.error);
  return reply.result ?? reply;
}

async function stop(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill(signal);
  await exited;
}

it("preserves six inventory writes and all remote files when separate servers upload and purge together", async () => {
  const cache = join(directory, "gemini-files.json");
  const path = join(directory, "seed.mp4");
  await writeFile(path, "seed");
  const cleaner = worker();
  const seed = await command(cleaner, { path });
  const uploads = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
    const media = join(directory, i + ".mp4");
    await writeFile(media, "v");
    const child = worker();
    const staged = await command(child, { path: media, hold: true });
    return { media, child, name: staged.staged };
  }));
  const during = await command(cleaner, { dryRun: false });
  expect(during.deleted).toEqual([]);
  await Promise.all(uploads.map(({ child }) => command(child, "continue")));
  const inventory = JSON.parse(await readFile(cache, "utf8"));
  expect(inventory[path]?.name).toBe(seed.name);
  for (const { media, name } of uploads) {
    expect(inventory[media]?.name).toBe(name);
    expect(JSON.parse(await readFile(join(directory, name), "utf8")).name).toBe(name);
  }
});

it("preserves a replaced upload until the last server that reused it exits", async () => {
  const path = join(directory, "clip.mp4");
  await writeFile(path, "v1");
  const producer = worker();
  const original = await command(producer, { path });
  await stop(producer);
  const consumer = worker();
  expect((await command(consumer, { path })).name).toBe(original.name);
  await writeFile(path, "version two");
  const cleaner = worker();
  const current = await command(cleaner, { path });
  expect(current.name).not.toBe(original.name);
  expect((await command(cleaner, { dryRun: false })).deleted).toEqual([]);
  await stop(consumer);
  expect((await command(worker("different-key"), { dryRun: false })).deleted).toEqual([]);
  expect((await command(cleaner, { dryRun: true })).orphans.map((f: {name: string}) => f.name)).toEqual([original.name]);
  expect((await command(cleaner, { dryRun: false })).deleted).toEqual([original.name]);
  expect((await command(cleaner, { dryRun: false })).deleted).toEqual([]);
  expect(JSON.parse(await readFile(join(directory, current.name), "utf8")).name).toBe(current.name);
});

it("leaves a different remote upload that reused a retired ID alone", async () => {
  const path = join(directory, "clip.mp4");
  await writeFile(path, "v1");
  const producer = worker();
  const original = await command(producer, { path });
  await stop(producer);
  await writeFile(path, "version two");
  const cleaner = worker();
  await command(cleaner, { path });
  const replacement = { ...original, createTime: "2040-01-01T00:00:00Z" };
  await writeFile(join(directory, original.name), JSON.stringify(replacement));
  expect((await command(cleaner, { dryRun: false })).deleted).toEqual([]);
  expect(JSON.parse(await readFile(join(directory, original.name), "utf8"))).toEqual(replacement);
});

it("recovers the cache lock after its writer is killed", async () => {
  const interrupted = worker();
  expect(await command(interrupted, "holdLock")).toEqual({ locked: true });
  await stop(interrupted, "SIGKILL");
  const path = join(directory, "clip.mp4");
  await writeFile(path, "v");
  const result = await command(worker(), { path });
  expect(JSON.parse(await readFile(join(directory, "gemini-files.json"), "utf8"))[path].name).toBe(result.name);
});
