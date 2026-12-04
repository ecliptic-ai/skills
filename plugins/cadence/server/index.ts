/**
 * Cadence MCP server — stdio transport.
 *
 * IMPORTANT: stdout is the MCP protocol channel. Never write to it.
 * Use `console.error` for anything that needs to reach a log.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { bootstrap } from "./src/bootstrap.js";
import * as timeline from "./src/timeline.js";
import * as audioSensor from "./src/sensors/audio.js";
import * as videoSensor from "./src/sensors/video.js";
import * as reason from "./src/sensors/reason.js";
import * as session from "./src/session.js";
import { renderFinal } from "./src/render/ffmpeg.js";

const json = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data) }],
});

// Probe a clip source's real duration (once per path) so timeline validation
// can flag clips that reach past end-of-file.
async function ensureSourceDuration(path: string): Promise<void> {
  if (timeline.knownSourceDuration(path) !== undefined) return;
  const meta = await videoSensor.getMetadata(path);
  timeline.registerSourceDuration(path, meta.durationS);
}
const err = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

// Server instructions mirror the make-montage skill verbatim (frontmatter
// stripped), so the editorial method reaches the client even when the skill
// isn't invoked. $0/$1/$2 are defined by the doc's own first line.
function loadInstructions(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../skills/make-montage/SKILL.md"), // dev: server/index.ts
    resolve(here, "../../skills/make-montage/SKILL.md"), // bundled: server/dist/index.js
  ];
  const path = candidates.find(existsSync);
  if (!path) {
    throw new Error(`cadence: make-montage SKILL.md not found (looked in: ${candidates.join(", ")})`);
  }
  return readFileSync(path, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

const server = new McpServer(
  {
    name: "cadence",
    version: "0.3.9",
  },
  { instructions: loadInstructions() },
);

// ---------- Resources ----------

server.registerResource(
  "active_timeline",
  "timeline://active",
  {
    title: "Active Timeline",
    description: "Current edit state: clips (with per-clip reasoning and anchors), audio track, validation issues, and plan thoughts.",
    mimeType: "application/json",
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(timeline.toJSON()),
      },
    ],
  }),
);

// ---------- Session lifecycle ----------

server.registerTool(
  "session-begin",
  {
    description:
      "Begin a new Gemini edit session for this montage. Uploads the video and audio to the Gemini Files API and opens a stored server-side conversation (Interactions API) that Gemini carries across subsequent reason-* calls, steered by a system instruction summarizing the user's creative intent. Must be called before any reason-* tool. Replaces the prior session after the new warm-up succeeds. Returns journalPath for append-only raw Gemini evidence, including this warm-up.",
    inputSchema: {
      videoPath: z.string().describe("Absolute path to the video source"),
      audioPath: z.string().describe("Absolute path to the audio source"),
      userIntent: z
        .string()
        .describe(
          "The user's creative direction for this edit, in their own words or your synthesis. Examples: 'fast-paced hand-to-hand combat highlights for an anime action montage', 'slow cinematic showcase of the protagonist's powers'. This becomes Gemini's primary scoring axis throughout the session.",
        ),
      videoResolution: z
        .enum(["low", "medium", "high"])
        .optional()
        .describe(
          "Per-frame detail level for Gemini's view of the video. Sampling is fixed at 1 frame/second by the API; this sets tokens per frame: low/medium ≈70 (default), high ≈280 (~4x video token cost, sharper frames — use for fine visual detail or on-screen text).",
        ),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async ({ videoPath, audioPath, userIntent, videoResolution }) => {
    const s = await session.beginSession({ videoPath, audioPath, userIntent, videoResolution });
    return json({
      sessionId: s.id,
      journalPath: s.journalPath,
      videoFile: s.files.video.name,
      audioFile: s.files.audio.name,
    });
  },
);

server.registerTool(
  "session-status",
  {
    description: "Return the active session's status, including journalPath for raw Gemini evidence, stored artifacts (moments, segment) and turn count.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => json(session.sessionStatus()),
);

server.registerTool(
  "session-end",
  {
    description: "End the active session. Deletes the stored Gemini interaction state (best-effort). No-op if no session is active.",
    inputSchema: {},
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async () => json(await session.endSession()),
);

server.registerTool(
  "session-send-message",
  {
    description:
      "Send a free-form message to the session's Gemini chat. Use this for ad-hoc questions that don't fit the structured reason-* tools — e.g. 'which of these two conflicting clips matters more?' or 'describe what's happening in the video around 00:45'. Accepts an optional JSON schema to get a structured response. Otherwise returns plain text plus journalPath for raw evidence. The message joins the session's conversation history, so later reason-* calls will see it.",
    inputSchema: {
      message: z.string().describe("The message to send to Gemini within the active session"),
      responseJsonSchema: z
        .union([z.record(z.string(), z.unknown()), z.string()])
        .optional()
        .describe(
          "Optional JSON schema object (or the same schema JSON-encoded as a string). If provided, Gemini must return JSON matching this shape. Otherwise returns free-form text.",
        ),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async ({ message, responseJsonSchema }) => {
    // MCP clients may deliver the schema as a JSON-encoded string (untyped
    // params serialize that way in some harnesses); normalize at the boundary
    // so Gemini always receives an object.
    let schema = responseJsonSchema;
    if (typeof schema === "string") {
      try {
        schema = JSON.parse(schema);
      } catch {
        return err(
          "responseJsonSchema is not valid JSON. Pass a JSON schema object, or that object JSON-encoded as a string.",
        );
      }
    }
    const result = await session.sendTurn(message, { responseJsonSchema: schema });
    return json({
      text: result.text,
      journalPath: result.journalPath,
      thoughtCount: result.thoughts.length,
      usage: result.usage,
    });
  },
);

// ---------- Measurement sensors (deterministic) ----------

server.registerTool(
  "audio-detect-beats",
  {
    description:
      "Detect BPM and every beat timestamp in an audio file using librosa. Deterministic signal processing, not AI inference. The full beat grid is retained server-side for the reason-* tools — the response is a summary, so you never need to pass beats around.",
    inputSchema: {
      audioPath: z.string().describe("Absolute path to the audio file"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ audioPath }) => {
    const analysis = await audioSensor.detectBeats(audioPath);
    return json({
      bpm: analysis.bpm,
      durationS: analysis.durationS,
      beatCount: analysis.beats.length,
      firstBeatS: analysis.beats[0],
      lastBeatS: analysis.beats[analysis.beats.length - 1],
    });
  },
);

server.registerTool(
  "audio-metadata",
  {
    description: "Get audio duration via ffprobe",
    inputSchema: {
      audioPath: z.string().describe("Absolute path to the audio file"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ audioPath }) => json({ durationS: await audioSensor.getDuration(audioPath) }),
);

server.registerTool(
  "video-metadata",
  {
    description: "Get video duration, fps, resolution, codec via ffprobe",
    inputSchema: {
      videoPath: z.string().describe("Absolute path to the video file"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ videoPath }) => json(await videoSensor.getMetadata(videoPath)),
);

// ---------- Gemini file inventory ----------

server.registerTool(
  "gemini-list-files",
  {
    description:
      "List all files currently uploaded to the Gemini Files API for this API key. Files auto-expire after 48 hours.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const files = await reason.listUploadedFiles();
    return json({ count: files.length, files });
  },
);

server.registerTool(
  "gemini-delete-file",
  {
    description:
      "Delete a single file from the Gemini Files API by its file ID (e.g. 'files/abc123'). Also removes it from the local disk cache if referenced.",
    inputSchema: {
      fileId: z.string().describe("Gemini file ID, e.g. 'files/abc123'"),
    },
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: true },
  },
  async ({ fileId }) => {
    await reason.deleteUploadedFile(fileId);
    return json({ deleted: fileId });
  },
);

server.registerTool(
  "gemini-purge-orphans",
  {
    description:
      "Preview files under this API key that are absent from this server's upload cache. Set dryRun to false to delete them. Deletion requires a readable, valid, nonempty cache. Files uploaded by other clients may be included.",
    inputSchema: {
      dryRun: z
        .boolean()
        .default(true)
        .describe("If true (default), only report what would be deleted; don't actually delete."),
    },
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: true },
  },
  async ({ dryRun }) => {
    const result = await reason.purgeOrphans(dryRun);
    const totalBytes = result.orphans.reduce((s, f) => s + (f.sizeBytes ?? 0), 0);
    return json({
      dryRun,
      keptCount: result.kept.length,
      orphanCount: result.orphans.length,
      orphanBytes: totalBytes,
      deletedCount: result.deleted.length,
      orphans: result.orphans.map((f) => ({
        name: f.name,
        displayName: f.displayName,
        sizeBytes: f.sizeBytes,
        createTime: f.createTime,
      })),
    });
  },
);

// ---------- Reasoning sensors (session-bound Gemini) ----------

server.registerTool(
  "reason-find-action-moments",
  {
    description:
      "Ask Gemini to watch the session's video and return every moment that fits the user's intent. Requires an active session (see session-begin). The API samples video at a fixed 1 frame/second, so moment timestamps are accurate to ~±0.5s (set videoResolution on session-begin for sharper frames). Stores the full moments list in the session's artifacts; returns a compact summary (count + highest intensity).",
    inputSchema: {
      focusPrompt: z
        .string()
        .optional()
        .describe(
          "Optional additional narrowing for this step. The session's userIntent already steers selection; use this only to refine (e.g. 'exclude moments shorter than 0.5s', 'prefer character-driven frames over environmental shots').",
        ),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async ({ focusPrompt }) => json(await reason.findActionMoments(focusPrompt)),
);

server.registerTool(
  "reason-pick-energy-segment",
  {
    description:
      "Ask Gemini to listen to the session's audio and pick the best segment for the montage. The bounds are snapped to the detected beat grid server-side. Requires an active session and a prior audio-detect-beats call on the session's audio. Stores the segment in the session's artifacts; returns the picked bounds and reasoning.",
    inputSchema: {
      targetDurationS: z.number().describe("Desired segment duration in seconds (e.g. 30)"),
      focusPrompt: z
        .string()
        .optional()
        .describe(
          "Optional structural preference (e.g. 'prefer the drop after the build; avoid intro/outro'). Skip unless the user has a specific preference.",
        ),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async ({ targetDurationS, focusPrompt }) =>
    json(await reason.pickEnergySegment(targetDurationS, focusPrompt)),
);

server.registerTool(
  "reason-plan-edit",
  {
    description:
      "Ask Gemini to propose a montage using stored moments and segment. Refines anchors at 24 fps and saves a standalone seconds-based JSON proposal without changing the timeline. Returns planPath, journalPath (complete append-only Gemini requests/responses/errors), summaryLogPath, clip count and refinement stats. Read the evidence and proposal, edit planPath as needed, then explicitly call timeline-load-plan before render-final.",
    inputSchema: {
      stylePrompt: z
        .string()
        .optional()
        .describe(
          "Arrangement direction — how clips should be cut and paced (e.g. 'fast anime cross-cutting, rarely hold a shot', 'slow cinematic holds with cuts on downbeats'). Applied after intent filtering.",
        ),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async ({ stylePrompt }) => json(await reason.planEdit(stylePrompt)),
);

// ---------- Timeline inspection + conflict resolution ----------

server.registerTool(
  "timeline-list-issues",
  {
    description:
      "Return every validation issue on the current timeline (overlaps, gaps, anchor drift, out-of-segment). Each issue includes affected clip IDs and a human-readable message. Call timeline-inspect-clip for full clip metadata.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => json({ issues: timeline.listIssues() }),
);

server.registerTool(
  "timeline-inspect-clip",
  {
    description:
      "Return the full clip document for a given clip ID: source range, position, anchor metadata, and Gemini's description + reasoning.",
    inputSchema: {
      clipId: z.string().describe("Clip ID, e.g. 'clip-16'"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ clipId }) => {
    try {
      return json(timeline.inspectClip(clipId));
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  },
);

server.registerTool(
  "timeline-update-clip",
  {
    description:
      "Patch a clip's source range, position, anchor, description, or reasoning. Use this to resolve validation issues (e.g. trim a clip's source end to remove an overlap with the next clip). Revalidates the timeline after the change.",
    inputSchema: {
      clipId: z.string().describe("Clip ID to update"),
      sourceStartS: z.number().optional(),
      sourceEndS: z.number().optional(),
      positionS: z.number().optional(),
      description: z.string().optional(),
      reasoning: z.string().optional(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  async ({ clipId, sourceStartS, sourceEndS, positionS, description, reasoning }) => {
    try {
      const updated = timeline.updateClip(clipId, {
        sourceStartS,
        sourceEndS,
        positionS,
        description,
        reasoning,
      });
      return json({ clip: updated, issues: timeline.listIssues() });
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  },
);

server.registerTool(
  "timeline-remove-clip",
  {
    description: "Delete a clip from the timeline. Revalidates the timeline.",
    inputSchema: {
      clipId: z.string().describe("Clip ID to remove"),
    },
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
  },
  async ({ clipId }) => {
    try {
      timeline.removeClip(clipId);
      return json({ removed: clipId, issues: timeline.listIssues() });
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  },
);

server.registerTool(
  "timeline-insert-clip",
  {
    description:
      "Insert a new clip into the timeline (e.g. to fill a gap identified by timeline-list-issues). Revalidates the timeline.",
    inputSchema: {
      sourcePath: z.string().describe("Path to source video file"),
      sourceStartS: z.number().min(0),
      sourceEndS: z.number(),
      positionS: z.number().min(0),
      description: z.string(),
      reasoning: z.string().optional(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  async ({ sourcePath, sourceStartS, sourceEndS, positionS, description, reasoning }) => {
    try {
      await ensureSourceDuration(sourcePath);
      const clip = timeline.insertClip(
        { sourcePath, sourceStartS, sourceEndS, positionS, description, reasoning },
        "manual",
      );
      return json({ clip, issues: timeline.listIssues() });
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  },
);

server.registerTool(
  "timeline-load-plan",
  {
    description:
      "Load an inspected/edited proposal JSON (or legacy plan-edit log) without Gemini calls. Checks that all clips share one video source, the selected audio covers the segment, and clip geometry is valid before replacing the timeline. Invalid imports return actionable errors and preserve the current timeline; edit the file and retry. Warnings remain inspectable after a successful import.",
    inputSchema: {
      logPath: z.string().describe("Absolute path to an edited proposal JSON or legacy plan-edit log"),
    },
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
  },
  async ({ logPath }) => {
    try {
      return json(await reason.loadPlanFromLog(logPath));
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  },
);

// ---------- Timeline primitives (manual-path) ----------

server.registerTool(
  "timeline-reset",
  {
    description: "Clear the timeline — remove all clips, audio, issues, and thoughts.",
    inputSchema: {},
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
  },
  async () => json({ version: timeline.reset().version }),
);

server.registerTool(
  "timeline-add-clip",
  {
    description:
      "Add a video clip to the timeline at a specific output-timeline position. Use this for manual composition; in the session flow, load the inspected proposal using timeline-load-plan.",
    inputSchema: {
      sourceUri: z.string(),
      videoStartS: z.number().min(0),
      videoEndS: z.number(),
      positionS: z.number().min(0),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  async ({ sourceUri, videoStartS, videoEndS, positionS }) => {
    try {
      await ensureSourceDuration(sourceUri);
      return json(timeline.addClip(sourceUri, videoStartS, videoEndS, positionS));
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  },
);

server.registerTool(
  "timeline-set-audio",
  {
    description: "Set the audio track for the timeline (a range from a source audio file).",
    inputSchema: {
      sourceUri: z.string(),
      startS: z.number().min(0),
      durationS: z.number().positive(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  async ({ sourceUri, startS, durationS }) => json(timeline.setAudio(sourceUri, startS, durationS)),
);

// ---------- Rendering ----------

server.registerTool(
  "render-final",
  {
    description:
      "Render the current timeline to an MP4 via ffmpeg. Refuses if the timeline has error-severity issues (overlaps, out-of-bounds). Call timeline-list-issues first if unsure.",
    inputSchema: {
      outputPath: z.string().describe("Absolute path where the rendered MP4 should be written"),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  async ({ outputPath }) => {
    const state = timeline.get();
    if (state.clips.length === 0) return err("Timeline has no clips. Apply a plan or add clips first.");
    if (!state.audio) return err("Timeline has no audio track. Call timeline-load-plan or timeline-set-audio first.");
    if (timeline.hasErrors()) {
      const errors = state.issues.filter((i) => i.severity === "error");
      return err(
        `Timeline has ${errors.length} error-severity issue(s); refuse to render. Call timeline-list-issues and resolve them (via timeline-update-clip / timeline-remove-clip) before retrying.`,
      );
    }
    return json(await renderFinal(state, outputPath));
  },
);

// ---------- Connect over stdio ----------

await bootstrap();
const transport = new StdioServerTransport();
await server.connect(transport);
