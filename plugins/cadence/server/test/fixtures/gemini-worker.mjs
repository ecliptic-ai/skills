import { randomUUID } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { client, purgeOrphans, uploadAndWait } from "../../src/files.ts";
import { withInventoryLock } from "../../src/inventory-lock.ts";

const root = process.env.CACHE_DIR;
const remotePath = (name) => join(root, name);
const files = client().files;
files.get = async ({ name }) => JSON.parse(await readFile(remotePath(name), "utf8"));
files.list = async () => Promise.all((await readdir(join(root, "files"))).map((id) => files.get({ name: "files/" + id })));
files.delete = async ({ name }) => rm(remotePath(name));
let releaseUpload;
files.upload = async ({ config }) => {
  const name = "files/" + randomUUID();
  const file = { name, uri: "test://" + name, state: "ACTIVE", createTime: new Date().toISOString(), ...config };
  await writeFile(remotePath(name), JSON.stringify(file));
  if (releaseUpload === null) {
    await new Promise((resolve) => {
      releaseUpload = resolve;
      process.send({ staged: name });
    });
  }
  return file;
};

process.on("message", async (command) => {
  if (command === "continue") return releaseUpload();
  if (command === "holdLock") {
    return withInventoryLock(root, async () => {
      process.send({ locked: true });
      await new Promise(() => {});
    });
  }
  try {
    releaseUpload = command.hold ? null : undefined;
    const result = command.path ? await uploadAndWait(command.path, "video/mp4") : await purgeOrphans(command.dryRun ?? false);
    process.send({ result });
  } catch (error) {
    process.send({ error: error.message });
  }
});
