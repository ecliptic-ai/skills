/**
 * Audio measurement sensors. librosa via Python subprocess for BPM/beats.
 * Everything else via ffprobe.
 */
import { execa } from "execa";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
// In plugin mode these are set by .mcp.json (CLAUDE_PLUGIN_ROOT / CLAUDE_PLUGIN_DATA).
// In local dev, fall back to repo-relative paths under server/.
const BEATS_SCRIPT = process.env.BEATS_SCRIPT || resolve(__dirname, "../../python/beats.py");
const PYTHON = process.env.PYTHON_BIN || resolve(__dirname, "../../python/venv/bin/python3");

export type BeatAnalysis = {
  bpm: number;
  durationS: number;
  beats: number[];
};

// Detected beat grids, keyed by audio path. The full array stays server-side
// (like moments and segments on the session) so the orchestrating client never
// has to ferry hundreds of timestamps through its context — reason-* tools
// read from here.
const beatCache = new Map<string, BeatAnalysis>();

export async function detectBeats(audioPath: string): Promise<BeatAnalysis> {
  const { stdout } = await execa(PYTHON, [BEATS_SCRIPT, audioPath]);
  const parsed = JSON.parse(stdout);
  const analysis: BeatAnalysis = {
    bpm: parsed.bpm,
    durationS: parsed.duration_s,
    beats: parsed.beats,
  };
  beatCache.set(audioPath, analysis);
  return analysis;
}

export function getBeatAnalysis(audioPath: string): BeatAnalysis | undefined {
  return beatCache.get(audioPath);
}

/** Snap a timestamp to the closest detected beat. Pure arithmetic — never ask the LLM to do this. */
export function nearestBeat(beats: number[], t: number): number {
  if (beats.length === 0) throw new Error("Cannot snap to an empty beat grid");
  let best = beats[0];
  for (const b of beats) {
    if (Math.abs(b - t) < Math.abs(best - t)) best = b;
  }
  return best;
}

export async function getDuration(audioPath: string): Promise<number> {
  const { stdout } = await execa("ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    audioPath,
  ]);
  return parseFloat(stdout.trim());
}
