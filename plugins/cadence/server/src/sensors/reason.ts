/**
 * Reasoning sensors — AI-based perception via Gemini.
 *
 * All reason-* calls run inside an active edit session (see ../session.ts).
 * The session carries the user's intent, uploaded files, and conversation
 * history; each call here issues one turn to Gemini and parses the JSON
 * response. findActionMoments / pickEnergySegment store their outputs in the
 * session's artifacts so downstream calls (planEdit) can retrieve them.
 *
 * planEdit saves a standalone editable proposal. The agent inspects/edits it
 * and explicitly imports it with timeline-load-plan before rendering.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";
import { ThinkingLevel } from "@google/genai";
import { randomUUID } from "node:crypto";
import { evidenceError, journalInference, journalPathFor, parseEvidenceJson, saveProposal } from "../artifacts.js";
import { client, type GeminiFile } from "../files.js";
import { GEMINI_MODEL, USE_MINIMAL_THINKING } from "../model.js";
import { getActiveSession, sendTurn, type ActionMoment, type EditSession, type SegmentPick, type TurnUsage } from "../session.js";
import { applyPlan, validateState, knownSourceDuration, registerSourceDuration, setAudio, TOLERANCE_S, type PlanClipInput } from "../timeline.js";
import { getBeatAnalysis, getDuration, nearestBeat, type BeatAnalysis } from "./audio.js";
import { getMetadata } from "./video.js";

// Beats are detected once (audio-detect-beats) and retained server-side; the
// reason-* tools read them here instead of taking a beats parameter, so the
// grid never round-trips through the orchestrating client's context.
function requireBeats(audioPath: string): BeatAnalysis {
  const analysis = getBeatAnalysis(audioPath);
  if (!analysis) {
    throw new Error(
      `No beat analysis for ${audioPath}. Call audio-detect-beats on the session's audio file first.`,
    );
  }
  return analysis;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = process.env.CACHE_DIR || resolve(__dirname, "../../.mcp-cache");
const LOGS_DIR = resolve(CACHE_DIR, "logs");

// --- Timestamp conversion at the Gemini boundary ---

function secondsToMmss(s: number): string {
  if (s < 0) throw new Error(`Cannot convert negative seconds to MM:SS: ${s}`);
  const totalMs = Math.round(s * 1000);
  const mm = Math.floor(totalMs / 60000);
  const remMs = totalMs - mm * 60000;
  const ss = Math.floor(remMs / 1000);
  const ms = remMs - ss * 1000;
  return `${mm.toString().padStart(2, "0")}:${ss.toString().padStart(2, "0")}.${ms.toString().padStart(3, "0")}`;
}

function mmssToSeconds(ts: string): number {
  const parts = ts.trim().split(":");
  if (parts.length === 2) return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  if (parts.length === 3)
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  throw new Error(`Timestamp must be MM:SS.mmm or HH:MM:SS.mmm, got: ${ts}`);
}

// --- Per-call logging (disk) ---

async function logTurn(tool: string, prompt: string, thoughts: string[], usage: TurnUsage, result: unknown): Promise<string> {
  await mkdir(LOGS_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const path = resolve(LOGS_DIR, `${ts}-${tool}-${randomUUID()}.json`);
  await writeFile(
    path,
    JSON.stringify({ ts, tool, prompt, thoughts, usage, result }, null, 2),
  );
  return path;
}

// --- Schemas (Gemini-facing; timestamps as MM:SS.mmm strings) ---

const actionMomentsSchema = {
  type: "object",
  properties: {
    moments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          start: { type: "string", description: "MM:SS.mmm start" },
          end: { type: "string", description: "MM:SS.mmm end" },
          description: { type: "string", description: "Brief description of the moment" },
          intensity: {
            type: "number",
            description: "Score 0-10 reflecting fit to the USER'S intent, not generic visual impact",
          },
        },
        required: ["start", "end", "description", "intensity"],
      },
    },
  },
  required: ["moments"],
};

const segmentPickSchema = {
  type: "object",
  properties: {
    segmentStart: { type: "string", description: "MM:SS.mmm, must appear in the provided beat grid" },
    segmentEnd: { type: "string", description: "MM:SS.mmm, must appear in the provided beat grid" },
    reasoning: { type: "string", description: "Brief explanation tying the pick to user intent and video content" },
  },
  required: ["segmentStart", "segmentEnd", "reasoning"],
};

const editPlanSchema = {
  type: "object",
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        properties: {
          anchorTimestamp: {
            type: "string",
            description:
              "MM:SS.mmm — the key frame in source video (e.g. the impact frame). For continuous moments with no single hit, use the clip's start or end.",
          },
          buildupS: {
            type: "number",
            description: "Seconds of source BEFORE the anchor. Must be >= 0. For clips that start on their anchor, use 0.",
          },
          resolutionS: {
            type: "number",
            description: "Seconds of source AFTER the anchor. Must be >= 0. For clips that end on their anchor, use 0.",
          },
          targetBeat: {
            type: "string",
            description:
              "MM:SS.mmm beat (copied verbatim from the provided segment beat grid) where the anchor frame should land on the output timeline",
          },
          description: { type: "string", description: "What this clip shows" },
          reasoning: {
            type: "string",
            description:
              "Short rationale for THIS clip: why this source range, why this anchor, why this target beat",
          },
          intensity: {
            type: "number",
            description: "Intensity score carried from the source moment, 0-10",
          },
        },
        required: ["anchorTimestamp", "buildupS", "resolutionS", "targetBeat", "description", "reasoning"],
      },
    },
  },
  required: ["clips"],
};

// --- Anchor refinement (two-pass perception) ---
//
// Discovery sees the whole video at the Interactions API's fixed 1 fps, so
// planned anchors carry ~±0.5s uncertainty — up to half a beat at typical BPM.
// Before a plan is applied, each clip's anchor is re-examined with a targeted
// generateContent call: the only API path that supports videoMetadata (fps up
// to 24, startOffset/endOffset clipping). A short window around the planned
// anchor at 24 fps gives ~42ms timestamp resolution, and only footage that
// made the plan pays for high-fps tokens.

const REFINE_FPS = 24; // API maximum; ~42ms between frames
const REFINE_WINDOW_S = 1.25; // each side of the planned anchor; covers the ±0.5s coarse uncertainty with margin
const REFINE_CONCURRENCY = 5;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

// Exported for tests.
export async function refineAnchor(
  video: GeminiFile,
  plannedAnchorS: number,
  description: string,
  mediaDurationS: number,
  journalPath = journalPathFor(`refinement-${randomUUID()}`),
): Promise<number> {
  const windowStartS = Math.max(0, plannedAnchorS - REFINE_WINDOW_S);
  const windowEndS = Math.min(mediaDurationS, plannedAnchorS + REFINE_WINDOW_S);
  const windowLenS = windowEndS - windowStartS;

  // The valid range lives in the schema (enforced at generation time), not
  // just in prose — models occasionally violate prose-stated numeric bounds.
  const schema = {
    type: "object",
    properties: {
      offsetS: {
        type: "number",
        minimum: 0,
        maximum: Number(windowLenS.toFixed(3)),
        description: "Seconds from the start of THIS EXCERPT (not the full video) where the impact/key frame occurs",
      },
    },
    required: ["offsetS"],
  };

  // Retry the SINGLE failed call once: a stochastic out-of-range answer is the
  // textbook reattempt case, and failing here after a successful (expensive)
  // plan turn would otherwise discard the whole plan. Other clips' refinements
  // are unaffected either way.
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await journalInference(journalPath, "generateContent", `anchor-refinement:${description}:attempt-${attempt}`, {
      model: GEMINI_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: { fileUri: video.uri, mimeType: video.mimeType },
              videoMetadata: {
                fps: REFINE_FPS,
                startOffset: `${windowStartS.toFixed(3)}s`,
                endOffset: `${windowEndS.toFixed(3)}s`,
              },
            },
            {
              text: `This is a ${windowLenS.toFixed(2)}s excerpt of a longer video, sampled at ${REFINE_FPS} fps. It contains this moment: "${description}".

Identify the single impact/key frame of that moment — the exact frame a beat-synced cut should land on (point of contact, detonation, or peak of the motion).

Return offsetS: seconds from the start of THIS EXCERPT, in [0, ${windowLenS.toFixed(3)}].`,
            },
          ],
        },
      ],
      config: {
        httpOptions: { retryOptions: { attempts: 1 } },
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        thinkingConfig: { thinkingLevel: USE_MINIMAL_THINKING ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW },
      },
    }, (request) => client().models.generateContent(request));

    const parsed = parseEvidenceJson(response.text ?? "", journalPath);
    const offsetS = parsed.offsetS;
    if (typeof offsetS === "number" && offsetS >= -0.001 && offsetS <= windowLenS + 0.001) {
      return windowStartS + offsetS;
    }
    lastError = new Error(
      `Anchor refinement returned offsetS=${offsetS} outside the excerpt [0, ${windowLenS.toFixed(3)}] for "${description}" (attempt ${attempt}/2). Gemini journal: ${journalPath}`,
    );
    console.error(`cadence: ${lastError.message}${attempt === 1 ? "; retrying this refinement" : ""}`);
  }
  throw lastError!;
}

// --- Sensor implementations ---

async function findActionMomentsInternal(
  session: EditSession,
  focusPrompt?: string,
): Promise<{ momentCount: number; highestIntensity: number; usage: TurnUsage }> {
  const focusSection = focusPrompt
    ? `\n\nFOCUS — narrow selection to match this; exclude moments that don't fit (even if visually striking in isolation):\n${focusPrompt}`
    : "";

  const message = `Find every striking moment in the video that fits the user's creative intent.

You see the video sampled at 1 frame per second, so your timestamps are accurate to about ±0.5s. Report the timestamps you can actually justify from the frames you saw — do not fabricate finer precision.

Scoring axis: intensity 0-10 as the fit to the user's intent — not generic visual impact. A wide-shot jutsu is intensity 2 if the user wants hand-to-hand, even if it would be intensity 10 for a general montage.

For each moment provide:
- start, end: MM:SS.mmm format
- description: brief
- intensity: 0-10, fit-to-intent${focusSection}

Spread moments across the video. Return them sorted by intensity (highest first).`;

  const { text, thoughts, usage } = await sendTurn(message, {
    responseJsonSchema: actionMomentsSchema,
  });
  const parsed = parseEvidenceJson(text, session.journalPath);
  const moments: ActionMoment[] = parsed.moments.map((m: any) => ({
    startS: mmssToSeconds(m.start),
    endS: mmssToSeconds(m.end),
    description: m.description,
    intensity: m.intensity,
  }));

  session.artifacts.moments = moments;
  await logTurn("find-action-moments", message, thoughts, usage, { moments });

  return {
    momentCount: moments.length,
    highestIntensity: moments.reduce((m, x) => Math.max(m, x.intensity), 0),
    usage,
  };
}

async function pickEnergySegmentInternal(
  session: EditSession,
  targetDurationS: number,
  focusPrompt?: string,
): Promise<{ segmentStartS: number; segmentEndS: number; reasoning: string; usage: TurnUsage }> {
  const analysis = requireBeats(session.project.audioPath);
  const beatIntervalS = 60 / analysis.bpm;
  const focusSection = focusPrompt
    ? `\n\nSEGMENT PREFERENCE (apply this structural hint):\n${focusPrompt}`
    : "";

  const message = `Pick the best ~${targetDurationS}s audio segment for this montage.

The track is ${secondsToMmss(analysis.durationS)} long at ${analysis.bpm.toFixed(1)} BPM (a beat every ~${beatIntervalS.toFixed(3)}s).

Choose:
- segmentStart and segmentEnd: MM:SS.mmm, roughly ${targetDurationS}s apart; small deviations okay for structural fit
- The highest-energy passage that suits the user's intent (drop, chorus, climax)

Your bounds are snapped to the detected beat grid server-side — give the musically right window, not exact beat times.${focusSection}`;

  const { text, thoughts, usage } = await sendTurn(message, {
    responseJsonSchema: segmentPickSchema,
    thinkingLevel: "low",
  });
  const parsed = parseEvidenceJson(text, session.journalPath);
  const segment: SegmentPick = {
    segmentStartS: nearestBeat(analysis.beats, mmssToSeconds(parsed.segmentStart)),
    segmentEndS: nearestBeat(analysis.beats, mmssToSeconds(parsed.segmentEnd)),
    reasoning: parsed.reasoning,
  };
  if (segment.segmentEndS <= segment.segmentStartS) {
    throw new Error(
      `Segment pick collapsed after beat snapping: [${segment.segmentStartS}, ${segment.segmentEndS}] from raw [${parsed.segmentStart}, ${parsed.segmentEnd}]`,
    );
  }

  session.artifacts.segment = segment;
  await logTurn("pick-energy-segment", message, thoughts, usage, segment);

  return { ...segment, usage };
}

export type PlanEditSummary = {
  clipCount: number;
  planPath: string;
  summaryLogPath: string;
  journalPath: string;
  segmentBounds: { startS: number; endS: number };
  totalGeminiTokens: number;
  anchorRefinement: { refined: number; meanAbsShiftS: number; maxAbsShiftS: number };
};

async function planEditInternal(session: EditSession, stylePrompt?: string): Promise<PlanEditSummary> {
  const moments = session.artifacts.moments;
  const segment = session.artifacts.segment;

  if (!moments) {
    throw new Error(
      "No action moments stored on session. Call reason-find-action-moments before reason-plan-edit.",
    );
  }
  if (!segment) {
    throw new Error(
      "No segment picked on session. Call reason-pick-energy-segment before reason-plan-edit.",
    );
  }

  const { beats } = requireBeats(session.project.audioPath);
  const segmentBeats = beats.filter(
    (b) => b >= segment.segmentStartS - 1e-6 && b <= segment.segmentEndS + 1e-6,
  );
  if (segmentBeats.length < 2) {
    throw new Error(
      `Not enough beats in segment [${segment.segmentStartS}, ${segment.segmentEndS}]: got ${segmentBeats.length}`,
    );
  }

  const segmentBeatsMmss = segmentBeats.map(secondsToMmss);
  const momentsForGemini = moments.map((m) => ({
    start: secondsToMmss(m.startS),
    end: secondsToMmss(m.endS),
    description: m.description,
    intensity: m.intensity,
  }));

  const styleSection = stylePrompt
    ? `\n\nSTYLE DIRECTION (applies to how clips are arranged; overrides defaults where they conflict):\n${stylePrompt}`
    : "";

  const message = `Plan the montage for the chosen segment.

Beat grid for segment (${segmentBeatsMmss.length} beats, MM:SS.mmm — these are absolute audio timestamps):
${JSON.stringify(segmentBeatsMmss)}

Segment bounds: ${secondsToMmss(segment.segmentStartS)} → ${secondsToMmss(segment.segmentEndS)}.

Available video moments (previously identified; intensity reflects fit to user intent):
${JSON.stringify(momentsForGemini, null, 2)}
${styleSection}

For each clip output:
- anchorTimestamp: MM:SS.mmm of the impact/key frame in the source video
- buildupS, resolutionS: source seconds needed before/after the anchor for the moment to read (0 is allowed if the clip starts or ends on its anchor)
- targetBeat: MM:SS.mmm from the segment beat grid above, copied verbatim — the timeline beat where the anchor lands
- description, reasoning: short
- intensity: 0-10 carried from the source moment

Constraints:
- Clips must tile the segment: cumulative (buildupS + resolutionS) across clips in order must equal (segmentEnd - segmentStart). Adjacent clips share no overlap and leave no gap.
- The first clip's buildupS must not extend before the segment start.
- The last clip's resolutionS must not extend beyond the segment end.
- Not every beat has to be a cut. A clip can span multiple beat intervals if the moment benefits from holding — e.g. an explosion clip might anchor on one beat and cover several.
- Higher-intensity (fit-to-intent) moments should anchor on stronger beats.`;

  const { text, thoughts, usage } = await sendTurn(message, {
    responseJsonSchema: editPlanSchema,
  });
  const parsed = parseEvidenceJson(text, session.journalPath);

  // Register the real media duration first: refinement clamps its excerpt
  // windows to it, and validation catches clips planned past end-of-file.
  if (knownSourceDuration(session.project.videoPath) === undefined) {
    const meta = await getMetadata(session.project.videoPath);
    registerSourceDuration(session.project.videoPath, meta.durationS);
  }
  const mediaDurationS = knownSourceDuration(session.project.videoPath)!;

  // Second perception pass: re-examine each planned anchor at high fps to pin
  // the true impact frame. Shifting an anchor moves the clip's source window
  // but not its duration or timeline position, so the segment tiling the plan
  // established is preserved exactly.
  const refinements = await mapLimit(parsed.clips as any[], REFINE_CONCURRENCY, async (c) => {
    const plannedAnchorS = mmssToSeconds(c.anchorTimestamp);
    const refinedAnchorS = await refineAnchor(
      session.files.video,
      plannedAnchorS,
      c.description,
      mediaDurationS,
      session.journalPath,
    );
    return { plannedAnchorS, refinedAnchorS, shiftS: refinedAnchorS - plannedAnchorS };
  });

  // Convert to seconds and compute positions from the refined anchors.
  // targetBeat is an absolute audio timestamp; convert to timeline time by subtracting segmentStart.
  const planClips: PlanClipInput[] = parsed.clips.map((c: any, i: number) => {
    const anchorS = refinements[i].refinedAnchorS;
    const beatAbsS = mmssToSeconds(c.targetBeat);
    const beatOnTimelineS = beatAbsS - segment.segmentStartS;
    const positionS = beatOnTimelineS - c.buildupS;
    return {
      sourcePath: session.project.videoPath,
      sourceStartS: anchorS - c.buildupS,
      sourceEndS: anchorS + c.resolutionS,
      positionS,
      anchor: {
        sourceTimestampS: anchorS,
        beatS: beatOnTimelineS,
        buildupS: c.buildupS,
        resolutionS: c.resolutionS,
      },
      description: c.description,
      reasoning: c.reasoning,
      intensity: c.intensity,
    } satisfies PlanClipInput;
  });

  const absShifts = refinements.map((r) => Math.abs(r.shiftS));
  const anchorRefinement = {
    refined: refinements.length,
    meanAbsShiftS: absShifts.length ? absShifts.reduce((a, b) => a + b, 0) / absShifts.length : 0,
    maxAbsShiftS: absShifts.length ? Math.max(...absShifts) : 0,
  };

  const applied: AppliedPlan = {
    videoPath: session.project.videoPath,
    audioPath: session.project.audioPath,
    segmentBounds: { startS: segment.segmentStartS, endS: segment.segmentEndS },
    clips: planClips,
  };
  const planPath = await saveProposal(session.id, applied);
  const summaryLogPath = await logTurn("plan-edit", message, thoughts, usage, {
    rawClips: parsed.clips, anchorRefinements: refinements, planPath,
    journalPath: session.journalPath,
  });
  return {
    clipCount: planClips.length, planPath, summaryLogPath, journalPath: session.journalPath,
    segmentBounds: applied.segmentBounds,
    totalGeminiTokens: usage.totalTokens, anchorRefinement,
  };
}

// --- Plan loading (replay a logged plan without re-planning) ---

export type AppliedPlan = {
  videoPath?: string;
  audioPath: string;
  segmentBounds: { startS: number; endS: number };
  clips: PlanClipInput[];
};

const nonnegative = z.number().finite().nonnegative();
const appliedPlanSchema = z.object({
  videoPath: z.string().min(1).optional(), audioPath: z.string().min(1),
  segmentBounds: z.object({ startS: nonnegative, endS: nonnegative })
    .refine((b) => b.endS > b.startS, "segment endS must exceed startS"),
  clips: z.array(z.object({
    sourcePath: z.string().min(1), sourceStartS: nonnegative, sourceEndS: nonnegative,
    positionS: z.number().finite(), description: z.string(), reasoning: z.string().optional(),
    intensity: z.number().finite().min(0).max(10).optional(),
    anchor: z.object({ sourceTimestampS: nonnegative, beatS: nonnegative,
      buildupS: nonnegative, resolutionS: nonnegative }).optional(),
  }).refine((c) => c.sourceEndS > c.sourceStartS, "sourceEndS must exceed sourceStartS")).min(1),
});

/**
 * Restore a timeline from a plan-edit log (cadence >= 0.3.9 logs carry
 * `result.applied`) or from a bare applied-plan JSON file with the same shape.
 * Replaces the current timeline and audio track.
 */
export async function loadPlanFromLog(logPath: string) {
  const parsed = JSON.parse(await readFile(logPath, "utf8"));
  const candidate =
    parsed?.result?.applied ??
    parsed?.applied ??
    (parsed?.clips && parsed?.audioPath && parsed?.segmentBounds ? parsed : undefined);
  if (!candidate) {
    throw new Error(
      `${logPath} contains no applied plan. Expected result.applied (plan-edit logs from cadence >= 0.3.9) or a bare {clips, audioPath, segmentBounds} JSON.`,
    );
  }

  const validated = appliedPlanSchema.safeParse(candidate);
  if (!validated.success) {
    throw new Error(`Invalid plan ${logPath}: ${validated.error.message}. Edit this file and retry timeline-load-plan; timeline unchanged.`);
  }
  const applied = validated.data;
  const sourcePath = applied.clips[0].sourcePath;
  if (applied.clips.some((clip) => clip.sourcePath !== sourcePath)) {
    throw new Error(`Invalid plan ${logPath}: all clips must share one video source for rendering.`);
  }
  if (knownSourceDuration(sourcePath) === undefined) {
    const meta = await getMetadata(sourcePath);
    registerSourceDuration(sourcePath, meta.durationS);
  }

  const issues = validateState({
    clips: applied.clips.map((c, i) => ({
      id: `clips[${i}]`, source: { path: c.sourcePath, startS: c.sourceStartS, endS: c.sourceEndS },
      positionS: c.positionS, durationS: c.sourceEndS - c.sourceStartS, anchor: c.anchor,
      meta: { description: c.description, origin: logPath },
    })).sort((a, b) => a.positionS - b.positionS),
    audio: null, issues: [], planThoughts: null, segmentBounds: applied.segmentBounds, version: 0,
  });
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) {
    throw new Error(`Invalid plan ${logPath}: ${errors.map((i) => i.message).join("; ")}. Edit this file and retry timeline-load-plan; timeline unchanged.`);
  }
  const audioDurationS = await getDuration(applied.audioPath);
  const { startS, endS } = applied.segmentBounds;
  if (startS >= audioDurationS || endS > audioDurationS + TOLERANCE_S) {
    throw new Error(`Invalid plan ${logPath}: segment [${startS}, ${endS}]s exceeds audio duration ${audioDurationS}s for ${applied.audioPath}.`);
  }
  const result = applyPlan(applied.clips, {
    origin: `timeline-load-plan:${logPath}`,
    segmentBounds: applied.segmentBounds,
    resetFirst: true,
  });
  setAudio(
    applied.audioPath,
    applied.segmentBounds.startS,
    applied.segmentBounds.endS - applied.segmentBounds.startS,
  );
  return { ...result, segmentBounds: applied.segmentBounds };
}

// --- Re-exports for the gemini-* management tools ---
export { listUploadedFiles, deleteUploadedFile, purgeOrphans } from "../files.js";
export type { UploadedFile } from "../files.js";

// Response parsing and conversion are an external-data boundary. Keep the
// original journal intact and include its path for every rejected response.
async function withSessionEvidence<T>(run: (session: EditSession) => Promise<T>): Promise<T> {
  const session = getActiveSession();
  try { return await run(session); } catch (error) { throw evidenceError(error, session.journalPath); }
}
export function findActionMoments(focusPrompt?: string) {
  return withSessionEvidence((session) => findActionMomentsInternal(session, focusPrompt));
}
export function pickEnergySegment(targetDurationS: number, focusPrompt?: string) {
  return withSessionEvidence((session) => pickEnergySegmentInternal(session, targetDurationS, focusPrompt));
}
export function planEdit(stylePrompt?: string) {
  return withSessionEvidence((session) => planEditInternal(session, stylePrompt));
}
