/**
 * Audio measurement sensors. librosa via Python subprocess for BPM/beats.
 * Everything else via ffprobe.
 */
import { execa } from "execa";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { ensureBeatEnvironment } from "../bootstrap.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
// The plugin launcher supplies both paths.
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
  if (process.env.CADENCE_LAZY_SETUP === "1") await ensureBeatEnvironment();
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
  const probe = await execa("ffprobe", [
    "-v", "error",
    "-select_streams", "a:0",
    "-show_entries", "stream=duration:stream_tags=DURATION:format=duration,nb_streams",
    "-of", "json",
    audioPath,
  ], { reject: false });
  if (probe.failed) throw new Error(`Cannot probe audio file ${audioPath}: ${probe.stderr || probe.shortMessage}`);
  const { streams, format } = JSON.parse(probe.stdout);
  if (!streams?.length) throw new Error(`No audio stream in ${audioPath}`);
  // A multi-stream container can continue long after its audio ends.
  const durationS = Number(streams[0].duration ?? (format?.nb_streams === 1 ? format.duration : undefined));
  if (Number.isFinite(durationS) && durationS > 0) return durationS;
  // Matroska and WebM can store a per-track HH:MM:SS duration tag.
  const tagged = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(streams[0].tags?.DURATION ?? "");
  if (tagged) {
    const seconds = Number(tagged[1]) * 3600 + Number(tagged[2]) * 60 + Number(tagged[3]);
    if (seconds > 0 && Number.isFinite(seconds)) return seconds;
  }

  // Streaming muxers can omit both fields. Walk just the first audio track's
  // packet timestamps without decoding or buffering the entire packet list.
  const packets = execa("ffprobe", [
    "-v", "error", "-select_streams", "a:0",
    "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", audioPath,
  ], { buffer: false });
  let firstS = Infinity;
  let endS = -Infinity;
  for await (const line of packets) {
    const [pts, duration] = line.split(",");
    const ptsS = Number.parseFloat(pts);
    const packetDurationS = Number.parseFloat(duration);
    if (!Number.isFinite(ptsS)) continue;
    firstS = Math.min(firstS, ptsS);
    endS = Math.max(endS, ptsS + (Number.isFinite(packetDurationS) ? packetDurationS : 0));
  }
  await packets;
  if (endS > firstS) return endS - firstS;
  throw new Error(`Cannot determine audio stream duration for ${audioPath}`);
}
