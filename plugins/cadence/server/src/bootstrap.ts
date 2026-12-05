/**
 * Claude checks prerequisites at startup. The Codex launcher defers Python
 * setup until the beat tool runs so discovery and local editing stay available.
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { execa } from "execa";

async function hasCommand(cmd: string): Promise<boolean> {
  try {
    await execa("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function fail(message: string): never {
  console.error(`cadence: ${message}`);
  process.exit(1);
}

export async function bootstrap(): Promise<void> {
  if (process.env.CADENCE_LAZY_SETUP === "1") return;
  if (!process.env.GEMINI_API_KEY?.trim()) {
    fail(
      "GEMINI_API_KEY is not set. Open /plugin → Installed → cadence → " +
        "Configure options to set gemini_api_key, then /reload-plugins.",
    );
  }

  for (const cmd of ["python3", "ffmpeg", "ffprobe"]) {
    if (!(await hasCommand(cmd))) {
      fail(`'${cmd}' is required but not found on PATH. Install it and retry.`);
    }
  }

  await ensureBeatEnvironment();
}

export async function ensureBeatEnvironment(): Promise<void> {
  // Dev mode uses a hand-managed venv under server/python/venv.
  const pythonBin = process.env.PYTHON_BIN;
  const beatsScript = process.env.BEATS_SCRIPT;
  const cacheDir = process.env.CACHE_DIR;
  if (!pythonBin || !beatsScript || !cacheDir) return;

  mkdirSync(cacheDir, { recursive: true });
  const setup = resolve(dirname(beatsScript), "setup_venv.py");
  // stdout carries MCP messages. Forward installer output to stderr and keep
  // it in the error returned to the beat caller if installation fails.
  await execa("python3", [setup, pythonBin], {
    stdin: "ignore", stdout: process.stderr, stderr: ["pipe", process.stderr],
  });
}
