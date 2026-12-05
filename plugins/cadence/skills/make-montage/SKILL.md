---
name: make-montage
description: Build a beat-synced video montage from a video and audio file by orchestrating cadence's MCP tools. Use when the user asks to create a montage, edit action footage to music, or cut video to the beat.
argument-hint: <video-path> <audio-path> [output-path]
---

Read the video path, audio path, and optional output path from the request (or the slash command arguments in Claude Code). Resolve them to absolute paths. The default output is `montage.mp4` in the current working directory.

## How this skill thinks

Cadence runs as a **three-party conversation**: the local agent (Codex or Claude) orchestrates tool calls; Gemini acts as the subject-matter expert for video/audio perception and creative judgment; the user speaks through you. Gemini's reasoning carries *across* the calls in a session — it remembers what moments it found, which segment it picked, and why. Your job is to synthesize the user's raw request into a coherent `userIntent` at session-begin, then make targeted calls and inspect results.

## Interpreting the user's request

Split intent across two axes before calling tools:

- **Content intent** — *what* should appear in the montage. Feeds the session's `userIntent` (shapes every Gemini call) and the optional per-call `focusPrompt` for refinement.
- **Arrangement style** — *how* the content should be cut. Passed as `stylePrompt` to `reason-plan-edit`.

Enrich vague user phrases into concrete criteria before passing. "Badass close combat" → "physical melee engagements — punches, kicks, grapples, throws, blocks; exclude ranged attacks, environmental destruction, and dialogue."

If the user hasn't given arrangement direction, ask. Reasonable defaults:

- **Fast-paced anime action**: rapid cross-cutting, rarely hold a shot, anchor hardest hits on downbeats
- **Cinematic build**: longer holds, moments breathe, cuts only on strong beats
- **Sequential scene**: clips roughly follow the video's original order

## Pipeline

### 1. Begin the session

```
session-begin(videoPath: <video path>, audioPath: <audio path>, userIntent: "<your synthesis>", videoResolution?: "high")
```

`videoResolution: "high"` sharpens Gemini's per-frame view (~4x video token cost) — worth it for footage with fine detail or on-screen text; omit for typical action footage.

Uploads both files to Gemini and opens a stored server-side conversation. Everything below runs within this session — Gemini remembers the intent across all `reason-*` calls.

### 2. Measure the audio

```
audio-detect-beats(audioPath: <audio path>) → { bpm, durationS, beatCount, firstBeatS, lastBeatS }
```

Pure DSP, not in the Gemini conversation. The full beat grid stays server-side — the reason-* tools read it directly, so never ferry beat arrays through your context.

### 3. Find action moments

```
reason-find-action-moments(focusPrompt?: "<optional refinement>")
```

Stores moments on the session. Returns `{ momentCount, highestIntensity, usage }`. Gemini scores moments by fit-to-intent, not generic visual impact — a wide-shot explosion is low-intensity if the user wants hand-to-hand. Cadence uses the default 1 frame/second for discovery, so moment timestamps carry ~±0.5s uncertainty — `reason-plan-edit` compensates by re-examining each anchor at 24 fps before saving the proposal.

### 4. Pick the energy segment

```
reason-pick-energy-segment(targetDurationS: 30, focusPrompt?: "<optional>")
```

Gemini picks the best audio window; the server snaps the bounds to the detected beat grid (never ask the model for exact beat times). Returns `{ segmentStartS, segmentEndS, reasoning, usage }`; segment is stored on the session for planning.

### 5. Propose, inspect, and edit

```
reason-plan-edit(stylePrompt?: "<arrangement direction>")
```

Uses stored moments and segment, then refines each anchor at 24 fps. Returns
`planPath`, `journalPath`, `summaryLogPath`, clip count, segment bounds, token
usage, and refinement statistics. The active timeline stays unchanged.

Read `journalPath` for Gemini's complete requests, responses, thoughts, usage,
and API errors. Each network attempt is recorded before retrying or parsing.
Preserve that JSONL as raw evidence. If output is malformed, the error exposes
the journal path even when no proposal exists.

Read and edit the standalone JSON at `planPath`. Use seconds throughout:

```json
{
  "audioPath": "/absolute/audio.mp3",
  "segmentBounds": { "startS": 10, "endS": 12 },
  "clips": [{
    "sourcePath": "/absolute/video.mp4",
    "sourceStartS": 30, "sourceEndS": 32, "positionS": 0,
    "description": "Impact",
    "anchor": { "sourceTimestampS": 31, "beatS": 1, "buildupS": 1, "resolutionS": 1 }
  }]
}
```

`positionS` and `anchor.beatS` are relative to the output timeline;
`segmentBounds` are absolute audio offsets. Optional clip fields include
`reasoning` and `intensity` (0–10). Use the evidence and creative intent to
resolve source ranges, placement, and pacing. Finish inspection before import.

### 6. Load the inspected proposal

```
timeline-load-plan(logPath: "<planPath>")
```

Use one video source per plan and choose a segment within the audio track. Place the first cut at zero and join cuts end to end. Keep source times within the video track, even when the file also contains a longer audio track.
The loader checks media bounds and cut positions before replacing the timeline. On rejection, edit the file
using the reported field or clip issue and retry; the prior timeline remains
intact. A successful load returns clip IDs and error/warning counts. Inspect
warnings with `timeline-list-issues`; resolve them according to creative intent.
Use `timeline-inspect-clip` for loaded clip metadata. Render only after the
intended proposal is loaded and error count is zero.

### 7. Render

```
render-final(outputPath: <absolute output path>)
```

Refuses if errors remain. Returns `{ outputPath, outputBytes, clipCount, durationS, warnings }`.

### 8. End the session

```
session-end
```

Deletes the stored Gemini conversation state. Do this even if you hit errors — stored interactions expire on their own, but explicit cleanup is polite.

## Report back to the user

After render, summarize in 3-4 lines:

- Output path and size (MB)
- Segment chosen (MM:SS → MM:SS)
- Clip count and BPM
- Total Gemini token usage (sum `usage.totalTokens` across `reason-*` calls)

Don't dump clip details — they're inspectable via `timeline-inspect-clip` and the plan thoughts blob is on the timeline resource. Use the returned `journalPath`, `planPath`, and `summaryLogPath` to inspect the files for this edit.
