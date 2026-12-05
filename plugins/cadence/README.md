# cadence

AI-augmented video splicing framework. A shared timeline and FFmpeg renderer for Codex and Claude Code.

## What it does

Given a video and an audio track, cadence produces a beat-synced montage. The framework separates **measurement** (librosa beats, ffprobe metadata), **judgment** (Gemini vision and editing decisions), and **execution** (ffmpeg). The default workflow produces an action montage; prompts can steer it toward other styles (cinematic, dialogue, etc.).

## Layout

```
cadence/
├── plugin.json, mcp.json        # portable plugin and stdio command
├── .codex-plugin/plugin.json    # Codex metadata and Gemini env forwarding
├── .claude-plugin/plugin.json   # Claude Code manifest and plugin options
├── .mcp.json                    # Claude Code MCP configuration
├── skills/make-montage/         # /cadence:make-montage workflow
└── server/                      # the bundled MCP server
    ├── src/                     # TypeScript source
    │   └── bootstrap.ts         # runtime and beat detector setup
    ├── codex.mjs                # launches the bundle with Codex data paths
    ├── index.ts                 # MCP entry point
    ├── package.json
    └── python/                  # Python sidecars (librosa)
        ├── beats.py
        └── requirements.txt
```

Three layers:

- **Measurement sensors** — classical, deterministic. `audio-detect-beats` (librosa BPM + beat grid), `audio-metadata`, `video-metadata` (ffprobe).
- **Reasoning sensors** — Gemini-backed. `reason-find-action-moments` (video → ranked moments), `reason-pick-energy-segment` (audio + beat grid → best segment), `reason-plan-edit` (beats + moments → clip list, with optional `stylePrompt` for creative direction).
- **Timeline + render** — `timeline-reset`, `timeline-add-clip`, `timeline-set-audio`, `render-final`.

Use `gemini-list-files` to see remote uploads. `gemini-purge-orphans` previews superseded files this cache recorded for the current API key. It can delete them after the Cadence processes that used them exit. Use `gemini-delete-file` to delete a specific file by ID.

## Local development

```bash
# One-time
cd server
bun install
python3 -m venv python/venv && python/venv/bin/pip install -r python/requirements.txt

# Per session (from server/)
GEMINI_API_KEY=... bun run dev
```

The server speaks MCP over stdio. Use the plugin install below to run the bundled server in your editor.

## Install in Codex

From the repository root, register this checkout and install Cadence.

```sh
codex plugin marketplace add "$PWD"
codex plugin add cadence@skills
```

Start Codex with `GEMINI_API_KEY` exported. The plugin forwards it to the server along with the optional `GEMINI_MODEL` override. In a fresh thread, select `$cadence:make-montage` and provide the video, audio, and desired output path.

Metadata, timeline editing, and rendering work without a Gemini key. The first `audio-detect-beats` call installs librosa in the plugin's persistent data directory. The session journal and editable plans are under that directory's `cache/` folder. Use the absolute paths in tool results to open them.

## Install in Claude Code

```sh
claude plugin marketplace add ecliptic-ai/skills
claude plugin install cadence@skills
```

Set `gemini_api_key` in Cadence's plugin options. Claude prepares the beat detector on startup. Run `/cadence:make-montage <video> <audio>` to start an edit.

## Prerequisites

- Node.js 22 or later to run the bundled server
- FFmpeg and ffprobe for inspecting and rendering media
- Python 3.11 or later with venv and pip for beat detection, plus network access for the first dependency install

## Framework principles

1. **Measurement vs judgment** — classical tools for signal processing, LLMs only for creative decisions. Never ask an LLM to count beats.
2. **Format boundaries** — librosa speaks seconds, Gemini speaks MM:SS.mmm, ffmpeg speaks seconds. Conversions live at the `reason.ts` boundary; everyone else sees seconds.
3. **Lean tool responses** — MCP tools return counts and paths. The session JSONL contains the full Gemini responses.
4. **No fallbacks** — errors surface at trust boundaries (file I/O, subprocess, API calls); internal algorithms run unguarded.

## Review a proposed edit

`reason-plan-edit` saves an editable JSON proposal and returns `planPath`,
`journalPath`, clip count, and anchor refinement statistics.
Read the proposal and Gemini evidence, adjust the JSON, then call
`timeline-load-plan(logPath: planPath)` before `render-final`. Planning leaves
an existing timeline intact. Invalid imports report field or geometry errors
and preserve that timeline so you can repair the file and retry.

Cadence 0.4 removes the `summaryLogPath` result and the timeline’s `planThoughts` field. Read `journalPath` for the request, response, and usage for each Gemini call.

The proposal uses `{audioPath, segmentBounds: {startS, endS}, clips}` with
seconds throughout. Each clip has `sourcePath`, `sourceStartS`, `sourceEndS`,
`positionS`, `description`, and optional `reasoning`, `intensity`, and `anchor`
(`sourceTimestampS`, `beatS`, `buildupS`, `resolutionS`). Legacy logs containing
`result.applied` remain loadable.

The append-only session JSONL records complete Gemini requests, responses,
and API errors before parsing. Use `callId` and `attempt` to follow an
Interactions request across retries. Only completed interactions advance the conversation.
`session-begin`, `session-status`, and `session-send-message` expose its path;
response errors include it too. Preserve this raw evidence and edit the
separate proposal. Malformed output survives in the journal even when no
proposal can be created. Logging failure stops the call instead of losing
its evidence silently.
