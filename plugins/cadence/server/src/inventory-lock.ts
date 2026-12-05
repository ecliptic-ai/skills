import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Refuse to reclaim a lock or upload held by a process on a different host.
const host = createHash("sha256").update(hostname()).digest("hex");
export const processRef = `${host}.${process.pid}`;

export function mayBeRunning(ref: string): boolean {
  const [machine, pid] = ref.split(".");
  if (machine !== host) return true;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

// Delete only this generation's marker. rmdir cannot remove the nonempty
// directory of a newer owner, even if several waiters recover a crashed owner.
async function release(lock: string, marker?: string): Promise<void> {
  if (marker) {
    try {
      await unlink(join(lock, marker));
    } catch (error) {
      if (codeOf(error) !== "ENOENT") throw error;
    }
  }
  try {
    await rmdir(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(codeOf(error) ?? "")) throw error;
  }
}

export async function withInventoryLock<T>(directory: string, change: () => Promise<T>): Promise<T> {
  await mkdir(directory, { recursive: true });
  const lock = join(directory, "gemini-files.lock");
  const staged = await mkdtemp(join(directory, ".gemini-lock-"));
  const marker = `${processRef}.${basename(staged)}`;
  let acquired = false;
  try {
    await writeFile(join(staged, marker), "");
    const deadline = Date.now() + 15_000;
    while (!acquired) {
      try {
        // Publish the owner and acquire the lock in one operation. A rename
        // cannot replace a nonempty directory on POSIX or Windows.
        await rename(staged, lock);
        acquired = true;
      } catch (error) {
        if (!["ENOTEMPTY", "EEXIST", "EPERM", "EACCES"].includes(codeOf(error) ?? "")) throw error;
        let entries: string[];
        try {
          entries = await readdir(lock);
        } catch (readError) {
          if (codeOf(readError) === "ENOENT") {
            if (Date.now() >= deadline) throw error;
            continue;
          }
          throw readError;
        }
        const owner = entries[0];
        if (entries.length === 0 || (entries.length === 1 && !mayBeRunning(owner))) {
          await release(lock, owner);
        } else {
          if (Date.now() >= deadline) throw new Error(`Timed out waiting for Gemini upload cache lock at ${lock}`);
          await delay(10 + Math.random() * 20);
        }
      }
    }
    return await change();
  } finally {
    if (acquired) await release(lock, marker);
    else await rm(staged, { recursive: true, force: true });
  }
}
