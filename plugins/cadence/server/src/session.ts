/**
 * Gemini edit session — server-side stateful conversation for one project.
 *
 * Built on the Interactions API: the first turn sends the uploaded video +
 * audio files; every later turn chains via previous_interaction_id, so Gemini
 * carries the full conversation (files, thoughts, prior answers) server-side.
 * Nothing is re-sent, and implicit caching discounts the stable prefix —
 * explicit cache objects are not supported (or needed) on this API.
 *
 * system_instruction is interaction-scoped, so it is re-specified on every
 * turn (it is not carried by previous_interaction_id).
 *
 * One active session at a time, module-level. Turns are serialized via a
 * promise chain so concurrent sendTurn calls don't race on the chain head.
 */
import { randomUUID } from "node:crypto";
import type { Interactions } from "@google/genai";
import { journalInference, journalPathFor } from "./artifacts.js";
import { existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { client, detectMimeType, uploadAndWait, type GeminiFile } from "./files.js";
import { GEMINI_MODEL, USE_MINIMAL_THINKING } from "./model.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = process.env.CACHE_DIR || resolve(__dirname, "../.mcp-cache");
const SESSION_DIR = resolve(CACHE_DIR, "sessions");

export type SessionProject = {
  videoPath: string;
  audioPath: string;
  userIntent: string;
  // Per-frame detail level for the video (Gemini 3 per-part media resolution).
  // Video sampling is fixed at 1 fps by the API; this controls tokens/frame:
  // low/medium ≈ 70, high ≈ 280. Unset = API default (70).
  videoResolution?: "low" | "medium" | "high";
};

export type ActionMoment = {
  startS: number;
  endS: number;
  description: string;
  intensity: number;
};

export type SegmentPick = {
  segmentStartS: number;
  segmentEndS: number;
  reasoning: string;
};

export type SessionArtifacts = {
  moments?: ActionMoment[];
  segment?: SegmentPick;
};

export type SessionFiles = {
  video: GeminiFile;
  audio: GeminiFile;
};

export type EditSession = {
  id: string;
  journalPath: string;
  project: SessionProject;
  files: SessionFiles;
  lastInteractionId: string | null;
  turnCount: number;
  artifacts: SessionArtifacts;
  createdAt: number;
};

let active: EditSession | null = null;
let turnLock: Promise<unknown> = Promise.resolve();
let sessionChange: Promise<unknown> = Promise.resolve();

// --- Begin / end ---

function queueSessionChange<T>(change: () => Promise<T>): Promise<T> {
  const next = sessionChange.then(change);
  sessionChange = next.catch(() => {});
  return next;
}

export function beginSession(project: SessionProject): Promise<EditSession> {
  return queueSessionChange(() => openSession(project));
}

async function openSession(project: SessionProject): Promise<EditSession> {
  const videoMime = detectMimeType(project.videoPath, "video");
  const audioMime = detectMimeType(project.audioPath, "audio");
  const [video, audio] = await Promise.all([
    uploadAndWait(project.videoPath, videoMime),
    uploadAndWait(project.audioPath, audioMime),
  ]);

  const id = `session-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;

  // Warm-up turn: sends the media files once, immediately, so the large stable
  // prefix enters Gemini's implicit cache BEFORE the first expensive reason-*
  // call (implicit caching rewards similar prefixes sent close together; there
  // is no explicit cache on the Interactions API). Every later turn chains on this id.
  const journalPath = journalPathFor(id);
  const warm = await completedInteraction(journalPath, "warmup", {
    model: GEMINI_MODEL,
    input: [
      {
        type: "video" as const,
        uri: video.uri,
        mime_type: video.mimeType,
        ...(project.videoResolution ? { resolution: project.videoResolution } : {}),
      },
      { type: "audio" as const, uri: audio.uri, mime_type: audio.mimeType },
      { type: "text" as const, text: "These are the project's video and audio sources. Reply: ready." },
    ],
    system_instruction: buildSystemInstruction(project),
    generation_config: USE_MINIMAL_THINKING
      ? { thinking_level: "minimal", max_output_tokens: 16 }
      : { thinking_level: "low" },
  });

  const session: EditSession = {
    id,
    journalPath,
    project,
    files: { video, audio },
    lastInteractionId: warm.id,
    turnCount: 0,
    artifacts: {},
    createdAt: Date.now(),
  };

  await persistSession(session);
  // Finish any old turns against their own chain while the new project starts.
  void replaceActiveSession(session);
  return session;
}

async function replaceActiveSession(next: EditSession | null): Promise<void> {
  const previous = active;
  const pendingTurns = turnLock;
  active = next;
  turnLock = Promise.resolve();
  if (!previous) return;
  await pendingTurns;
  if (previous.lastInteractionId) {
    try {
      await client().interactions.delete(previous.lastInteractionId);
    } catch {
      // Best-effort. Stored interactions also expire under Gemini's retention policy.
    }
  }
}

export function endSession(): Promise<{ closedSessionId: string | null }> {
  return queueSessionChange(async () => {
    const closedSessionId = active?.id ?? null;
    await replaceActiveSession(null);
    return { closedSessionId };
  });
}

export function getActiveSession(): EditSession {
  if (!active) {
    throw new Error(
      "No active edit session. Call `session-begin` with videoPath, audioPath, and userIntent first.",
    );
  }
  return active;
}

export function hasActiveSession(): boolean {
  return active !== null;
}

export function sessionStatus() {
  if (!active) return { active: false as const };
  return {
    active: true as const,
    id: active.id,
    journalPath: active.journalPath,
    project: active.project,
    turnCount: active.turnCount,
    artifacts: {
      hasMoments: !!active.artifacts.moments,
      momentCount: active.artifacts.moments?.length,
      hasSegment: !!active.artifacts.segment,
      segment: active.artifacts.segment,
    },
    createdAt: new Date(active.createdAt).toISOString(),
  };
}

// --- Turns ---

export type TurnUsage = {
  promptTokens: number;
  responseTokens: number;
  thoughtsTokens: number;
  cachedTokens: number;
  totalTokens: number;
};

export type TurnResult = {
  text: string;
  journalPath: string;
  thoughts: string[];
  usage: TurnUsage;
};

export type TurnConfig = {
  responseJsonSchema?: any;
  // Per-turn thinking depth; omit for the model default. Use "low" for simple
  // judgments where deep reasoning is wasted output tokens.
  thinkingLevel?: "minimal" | "low" | "medium" | "high";
};

async function completedInteraction(
  journalPath: string, label: "warmup" | "turn",
  request: Interactions.CreateModelInteractionParamsNonStreaming & { stream?: false },
) {
  const result = await journalInference(journalPath, "interactions.create", label, request,
    (params) => client().interactions.create(params, { maxRetries: 0 }));
  const operation = label === "warmup" ? "session warm-up" : "session turn";
  if (result.status !== "completed") {
    const diagnostic = result.errors?.[0]?.message?.slice(0, 200);
    const status = String(result.status ?? "missing").slice(0, 64);
    throw new Error(`Interactions API returned status ${status} on ${operation}${diagnostic ? ` (${diagnostic})` : ""}. Gemini journal: ${journalPath}`);
  }
  if (typeof result.id !== "string" || !result.id.trim()) {
    throw new Error(`Interactions API returned no interaction id on ${operation}. Gemini journal: ${journalPath}`);
  }
  return result;
}

export async function sendTurn(message: string, config: TurnConfig = {}): Promise<TurnResult> {
  const session = getActiveSession();

  const next = turnLock.then(async () => {
    if (!session.lastInteractionId) {
      throw new Error("Session has no interaction chain head; beginSession must complete before sendTurn.");
    }

    // The media files were sent by the warm-up turn at session-begin; every
    // turn here chains on the stored interaction and sends only the new
    // message. system_instruction and generation_config are interaction-scoped
    // and must be re-specified per turn.
    const interaction = await completedInteraction(session.journalPath, "turn", {
      model: GEMINI_MODEL,
      input: message,
      system_instruction: buildSystemInstruction(session.project),
      previous_interaction_id: session.lastInteractionId,
      generation_config: {
        thinking_summaries: "auto" as const,
        ...(config.thinkingLevel ? { thinking_level: config.thinkingLevel } : {}),
      },
      ...(config.responseJsonSchema
        ? {
            response_format: {
              type: "text" as const,
              mime_type: "application/json" as const,
              schema: config.responseJsonSchema,
            },
          }
        : {}),
    });

    const thoughts: string[] = [];
    for (const step of interaction.steps ?? []) {
      if (step.type !== "thought") continue;
      for (const block of step.summary ?? []) {
        if (block.type === "text" && block.text) thoughts.push(block.text);
      }
    }
    const answerText = interaction.output_text ?? "";

    session.lastInteractionId = interaction.id;
    session.turnCount += 1;

    const u = interaction.usage ?? {};
    const usage: TurnUsage = {
      promptTokens: u.total_input_tokens ?? 0,
      responseTokens: u.total_output_tokens ?? 0,
      thoughtsTokens: u.total_thought_tokens ?? 0,
      cachedTokens: u.total_cached_tokens ?? 0,
      totalTokens: u.total_tokens ?? 0,
    };

    await persistSession(session);
    return { text: answerText, thoughts, usage, journalPath: session.journalPath };
  });

  turnLock = next.catch(() => {}); // keep chain alive even on error
  return next;
}

// --- Persistence ---

async function persistSession(session: EditSession): Promise<void> {
  if (!existsSync(SESSION_DIR)) mkdirSync(SESSION_DIR, { recursive: true });
  const path = resolve(SESSION_DIR, `${session.id}.json`);
  await writeFile(
    path,
    JSON.stringify(
      {
        id: session.id,
        journalPath: session.journalPath,
        project: session.project,
        files: session.files,
        lastInteractionId: session.lastInteractionId,
        artifacts: session.artifacts,
        turnCount: session.turnCount,
        createdAt: session.createdAt,
      },
      null,
      2,
    ),
  );
}

function buildSystemInstruction(project: SessionProject): string {
  return `You are the editor working on a beat-synced video montage.

PROJECT
- Video: ${project.videoPath}
- Audio: ${project.audioPath}
- User's creative intent: ${project.userIntent}

Over the course of this edit you will be called multiple times — to analyze the video for striking moments, to pick the best audio segment, and to plan clip placement. Your prior answers are available as conversation history. Keep decisions coherent with the user's intent and with your own earlier choices, and keep each answer scoped to the current question — don't restate earlier answers.

When scoring visual moments, the user's intent is the PRIMARY scoring axis — not generic visual intensity. A wide-shot explosion may be visually striking but irrelevant if the user asked for hand-to-hand combat; score it low.`;
}
