import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

export default async function setup(project: TestProject) {
  const cache = await mkdtemp(join(tmpdir(), "cadence-test-cache-"));
  // Configure workers before server modules read CACHE_DIR at import time.
  project.config.env = { ...project.config.env, CACHE_DIR: cache };
  return () => rm(cache, { recursive: true, force: true });
}
