# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A Claude Code plugin marketplace (`ecliptic-ai/skills`). `.claude-plugin/marketplace.json` at the root lists the plugins; each plugin lives under `plugins/<name>/` with its own `.claude-plugin/plugin.json` manifest. Two plugins, both doing beat-synced video editing with different architectures:

- **`plugins/ecliptic`** — script-based. A skill + slash command + agent that drive plain bash scripts (`scripts/*.sh`) calling the Gemini REST API via curl/jq and rendering with ffmpeg. No build step, no server.
- **`plugins/cadence`** — a bundled TypeScript MCP server (`server/`) with a Python librosa sidecar (`server/python/beats.py`) for beat detection. This is where all the real code is.

## Commands (cadence server)

All run from `plugins/cadence/server/`. The package manager is **bun** (lockfile: `bun.lock`); the runtime is still node.

```bash
bun install
bun run build        # tsc --noEmit type check + esbuild bundle → dist/index.js
bun run typecheck    # tsc --noEmit only
bun run test         # vitest run (all tests) — NOT `bun test`, which runs bun's own test runner
bunx vitest run test/timeline.test.ts   # single test file
bun run dev          # tsx watch index.ts (needs GEMINI_API_KEY in env)

# One-time for local dev (librosa sidecar):
python3 -m venv python/venv && python/venv/bin/pip install -r python/requirements.txt
```

**`server/dist/` is committed intentionally** — marketplace installs run the bundle directly with no build step. After changing any server source, run `npm run build` and commit the updated `dist/`.

## Cadence architecture

Entry point `server/index.ts` registers all MCP tools over stdio and delegates to modules in `server/src/`. **stdout is the MCP protocol channel — never write to it; use `console.error`** (applies to subprocess stdout too).

Three layers, deliberately separated:

1. **Measurement sensors** (`src/sensors/audio.ts`, `video.ts`) — deterministic: librosa beat detection via the Python sidecar, ffprobe metadata. Never ask an LLM to count beats.
2. **Reasoning sensors** (`src/sensors/reason.ts`) — Gemini-backed creative judgment: find action moments in video, pick the audio energy segment, plan the edit. Perception is **two-pass**: discovery sees the whole video at the Interactions API's fixed 1 fps (~±0.5s timestamps); `reason-plan-edit` then re-examines each planned anchor at 24 fps via targeted `generateContent` calls with `videoMetadata` excerpt clipping (the only API path with fps control) before saving an editable proposal. The agent reads the raw journal and proposal, edits the seconds-based JSON, then explicitly calls `timeline-load-plan` before rendering. Anchor shifts move a clip's source window, never its duration or position, so segment tiling is preserved.
3. **Timeline + render** (`src/timeline.ts`, `src/render/ffmpeg.ts`) — module-level singleton timeline with clips, audio track, and validation (overlaps, gaps, anchor drift). `render-final` refuses to render while error-severity issues exist.

**Session model** (`src/session.ts`): one active Gemini session at a time, module-level. Built on the **Interactions API** (`client.interactions.create`, snake_case params): `session-begin` sends the uploaded files in a minimal warm-up interaction (primes the implicit cache — explicit `caches.create` is not supported on this API), and every turn after chains via `previous_interaction_id` so conversation state lives server-side. `system_instruction` is interaction-scoped and re-sent every turn. Turns are serialized via a promise chain so concurrent calls don't race on the chain head. Files auto-expire from Gemini after 48h; `gemini-purge-orphans` cleans up.

**Format boundaries**: librosa and ffmpeg speak seconds; Gemini speaks MM:SS.mmm. All conversions live at the `reason.ts` boundary — every other module sees seconds only.

**Bootstrap** (`src/bootstrap.ts`): runs before the transport connects. Verifies `GEMINI_API_KEY`, python3, ffmpeg, ffprobe; in plugin mode (env vars `PYTHON_BIN`/`BEATS_SCRIPT`/`CACHE_DIR` injected by `.mcp.json` from `${CLAUDE_PLUGIN_DATA}`) it creates/updates the venv and re-runs pip when `requirements.txt` changes. Dev mode leaves those env vars unset and expects a hand-managed venv at `server/python/venv/`.

**Lean tool responses**: MCP tool results stay small (counts, summaries, IDs); verbose Gemini reasoning traces go to disk logs under the cache dir. Every inference request, response, and API error (warm-up, session turn, and refinement attempt) is appended to the session `journalPath` JSONL before parsing. Treat this as immutable evidence; edit only the separate `planPath` proposal. Failed imports preserve the active timeline and report field/geometry errors for repair. Detail is inspectable via `timeline-inspect-clip` and the `timeline://active` resource.

The end-to-end workflow is documented in `plugins/cadence/skills/make-montage/SKILL.md` (session-begin → detect beats → find moments → pick segment → propose plan → inspect/edit JSON → timeline-load-plan → resolve issues → render → session-end).

## Ecliptic architecture

Pipeline of composable scripts, each JSON-in/JSON-out:
`scripts/gemini-edit-plan.sh` (video+audio → EditPlan JSON) → `scripts/validate-plan.sh` → `scripts/build-filter.sh` (EditPlan → ffmpeg `-filter_complex` string) → ffmpeg render. The EditPlan format (MM:SS timestamps, clip durations must sum to `audio_duration` within 0.5s) is specified in `plugins/ecliptic/skills/beat-sync-video-editing/references/edit-plan-schema.md`.

## Error-handling convention

From the cadence framework principles: **no fallbacks**. Errors surface at trust boundaries only (file I/O, subprocess, network/API calls); internal pure algorithms run unguarded — don't wrap them in try/catch or return degraded defaults.
