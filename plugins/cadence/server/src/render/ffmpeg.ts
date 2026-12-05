/**
 * Renderer — turns the timeline into a video file via ffmpeg.
 */
import { execa } from "execa";
import { stat } from "node:fs/promises";

import { validateState, type TimelineState } from "../timeline.js";
import { getMetadata } from "../sensors/video.js";

export type RenderResult = {
  outputPath: string;
  outputBytes: number;
  clipCount: number;
  durationS: number;
  warnings: string[];
};

// Patterns for warnings we know are benign in our use case and should be
// filtered out to reduce noise in the tool response.
const BENIGN_WARNING_PATTERNS: RegExp[] = [
  /\d+ buffers queued in out_/i, // "N buffers queued, something may be wrong" — queue depth chatter on large filter graphs
];

function parseFfmpegWarnings(stderr: string): string[] {
  // ffmpeg mixes \r (progress overwrite) and \n (new message). Split on both.
  const lines = stderr.split(/[\r\n]+/);
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (BENIGN_WARNING_PATTERNS.some((p) => p.test(line))) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    warnings.push(line);
  }
  return warnings;
}

export async function renderFinal(timeline: TimelineState, outputPath: string): Promise<RenderResult> {
  if (timeline.clips.length === 0) throw new Error("Timeline has no clips");
  if (!timeline.audio) throw new Error("Timeline has no audio track");
  const errors = validateState(timeline).filter((issue) => issue.severity === "error");
  if (errors.length) throw new Error(errors.map((issue) => issue.message).join("\n"));

  const sourcePath = timeline.clips[0].source.path;
  const sameSource = timeline.clips.every((c) => c.source.path === sourcePath);
  if (!sameSource) {
    throw new Error("Multi-source rendering not yet supported; all clips must share a source");
  }

  const filters: string[] = [];
  const concatInputs: string[] = [];
  // A track can begin later than its container. Measure trim offsets from
  // its first frame, then reset the trimmed timestamps for the output.
  for (const [i, clip] of timeline.clips.entries()) {
    filters.push(
      `[0:v:0]setpts=PTS-STARTPTS,trim=start=${clip.source.startS.toFixed(3)}:end=${clip.source.endS.toFixed(3)},` +
        `setpts=PTS-STARTPTS,format=yuv420p[v${i}]`,
    );
    concatInputs.push(`[v${i}]`);
  }
  filters.push(`${concatInputs.join("")}concat=n=${timeline.clips.length}:v=1:a=0[outv]`);
  filters.push(
    `[1:a:0]asetpts=PTS-STARTPTS,atrim=start=${timeline.audio.startS.toFixed(3)}:duration=${timeline.audio.durationS.toFixed(3)},` +
      "asetpts=PTS-STARTPTS[outa]",
  );

  const cmd = [
    // Keep ffmpeg's stderr lean: no banner, no per-frame progress, warnings+errors only.
    "-hide_banner",
    "-nostats",
    "-loglevel", "warning",
    "-y",
    "-i", sourcePath,
    "-i", timeline.audio.path,
    "-filter_complex", filters.join(";"),
    "-map", "[outv]",
    "-map", "[outa]",
    "-c:v", "libx264",
    "-preset", "fast",
    "-c:a", "aac",
    "-shortest",
    outputPath,
  ];

  const result = await execa("ffmpeg", cmd, { reject: true });
  const [{ size }, { durationS }] = await Promise.all([stat(outputPath), getMetadata(outputPath)]);

  return {
    outputPath,
    outputBytes: size,
    clipCount: timeline.clips.length,
    durationS,
    warnings: parseFfmpegWarnings(result.stderr ?? ""),
  };
}
