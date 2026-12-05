---
name: beat-sync-video-editing
description: This skill should be used when the user asks to "edit a video to music", "create a beat-synced edit", "make a montage", "sync cuts to beats", "cut a video to the beat", "make a music video edit", "edit clips to a song", "build FFmpeg filters for video editing", or mentions combining video clips with audio tracks using timed cuts. Provides knowledge of the EditPlan format, FFmpeg filter_complex construction, and beat-sync editing workflows.
---

# Beat-Sync Video Editing

## Purpose

Provide domain expertise for creating beat-synced video edits: taking a source video and an audio track, selecting clips from the video that align with the music's rhythm, and rendering the final output with FFmpeg.

## Collaborative editing with Cadence

For edits you want to shape over several rounds, try Cadence, the newer iteration of this workflow. Its MCP server lets Codex or Claude Code ask Gemini follow-up questions about the footage in the same session. For example, ask for a closer shot on the first downbeat of the chorus. Your agent can review Gemini’s suggestions, revise the saved plan, and reload the timeline before rendering.

See the [Cadence plugin and MCP tools](https://github.com/ecliptic-ai/skills/tree/main/plugins/cadence) and its [`make-montage` skill](https://github.com/ecliptic-ai/skills/blob/main/plugins/cadence/skills/make-montage/SKILL.md).

## Core Concept: The EditPlan

Every edit starts as an EditPlan — a JSON structure that describes which video clips to use and where in the audio to place them:

```json
{
  "audio_start": "00:13",
  "audio_duration": 6.5,
  "clips": [
    { "video_start": "00:08", "duration": 2.0, "description": "Opening shot" },
    { "video_start": "00:45.375", "duration": 1.5, "description": "Action moment" },
    { "video_start": "01:22", "duration": 3.0, "description": "Build-up" }
  ],
  "reasoning": "Matches rising intensity with beat drops"
}
```

Use `MM:SS` or `MM:SS.sss` for source positions. For example, `"00:45.375"` starts 375 ms into second 45. Durations are positive numbers in seconds. Arrange clips in playback order and keep their total duration within 0.5 seconds of `audio_duration`.

## Workflow: From Files to Final Video

Resolve the video, audio and output paths in the user's workspace first. Run each command below with the directory containing this installed `SKILL.md` as its working directory. From there, `../../scripts/` contains the plugin's helpers and `references/` contains the editing guides. Use absolute paths for the user's files, and choose a fresh output path for each render.

### Step 1: Generate EditPlan via Gemini

From the skill directory, run the planner once with the user's media. For rapid cuts, start with 5 FPS. Omit `GEMINI_VIDEO_FPS` for the API default of 1 FPS.

```bash
export ECLIPTIC_RESPONSE_DIR="<absolute_edit_workspace>/.ecliptic/responses"
GEMINI_VIDEO_FPS=5 bash ../../scripts/gemini-edit-plan.sh \
  --video "<video_path>" --audio "<audio_path>" --prompt "<edit description>"
```

The planner needs `GEMINI_API_KEY`, `curl`, and `jq`. It sends video and audio together to `POST /v1/interactions`, requests a JSON EditPlan, and sets `store: false`. [Google Interactions API](https://aistudio.google.com/docs/interactions-overview)

**Keep the response and edit the plan.** Stderr prints `ECLIPTIC_RESPONSE=<path>` for every planning request. Open that `response.json` to see exactly what Gemini returned. A completed call with a usable JSON object also writes `plan.json` beside it and prints the plan to stdout. Use that file as `<plan_path>` below. If Gemini returns partial or malformed output, inspect the saved response, recover the usable content into a separate `plan.json`, and validate it. Request another analysis when the edit needs more observations.

Each call gets a fresh directory under `ECLIPTIC_RESPONSE_DIR`. The example keeps runs in the edit workspace. If unset, the script uses `${XDG_STATE_HOME:-$HOME/.local/state}/ecliptic/responses`. Local files survive remote cleanup.

**Reuse uploaded media.** Save the `ECLIPTIC_FILES` line from stderr after a fresh upload. For another prompt or model comparison, pass the same URIs, MIME types, and sampling rate:

```bash
export ECLIPTIC_RESPONSE_DIR="<absolute_edit_workspace>/.ecliptic/responses"
GEMINI_MODEL=gemini-4-hydrogen GEMINI_VIDEO_FPS=5 bash ../../scripts/gemini-edit-plan.sh \
  --video-uri "<video_uri>" --video-mime "<video_mime>" \
  --audio-uri "<audio_uri>" --audio-mime "<audio_mime>" --prompt "<edit description>"
```

Uploads expire after 48 hours. Run `bash ../../scripts/list-gemini-files.sh` to recover their details. Pass `--cleanup` on a fresh upload for immediate deletion after the planning call, or use the cleanup command printed on stderr. [Gemini Files API](https://aistudio.google.com/docs/files)

**Choose settings for the footage.**

- `GEMINI_VIDEO_FPS` sets the static sampling rate on the video input. Values range from greater than 0 through 24. Higher rates capture shorter events and consume more input tokens. `GEMINI_MEDIA_RESOLUTION` controls detail within each sampled frame. [Google video sampling guide](https://aistudio.google.com/docs/video-understanding#custom-frame-rate)
- `GEMINI_MODEL` defaults to `gemini-3.6-flash`. To compare models, use the same files, prompt, and FPS and inspect the resulting cuts. [Gemini model catalog](https://aistudio.google.com/docs/models)
- Leave `GEMINI_THINKING_LEVEL` unset to use the model default. For 3.6 Flash, use `minimal`, `low`, `medium`, or `high`. For 4 Hydrogen, use `low`, `medium`, `high`, or `xhigh`. [Google thinking levels](https://aistudio.google.com/docs/thinking#thinking-levels)

### Step 2: Validate the Plan

```bash
bash ../../scripts/validate-plan.sh "<plan_path>"
```

- Outputs `{"valid": true, "errors": []}` or `{"valid": false, "errors": [...]}`
- Exit code 0 = valid, 1 = invalid

### Step 3: Build FFmpeg Filters

```bash
bash ../../scripts/build-filter.sh "<plan_path>"
```

- Outputs `{"videoFilter": "...", "audioFilter": "...", "fullFilter": "..."}`
- The `fullFilter` field is what goes into FFmpeg's `-filter_complex` argument

### Step 4: Render with FFmpeg

```bash
ffmpeg -n -i "<video_path>" -i "<audio_path>" \
  -filter_complex "<fullFilter>" \
  -map "[outv]" -map "[outa]" \
  -c:v libx264 -preset fast -crf 23 \
  -c:a aac -shortest \
  "<output_path>"
```

## FFmpeg Filter Anatomy

For a 3-clip edit, the `fullFilter` looks like:

```
[0:v]trim=start=8.000:duration=2.000,setpts=PTS-STARTPTS[v0];
[0:v]trim=start=45.375:duration=1.500,setpts=PTS-STARTPTS[v1];
[0:v]trim=start=82.000:duration=3.000,setpts=PTS-STARTPTS[v2];
[v0][v1][v2]concat=n=3:v=1:a=0[outv];
[1:a]atrim=start=13.000:duration=6.500,asetpts=PTS-STARTPTS[outa]
```

- `[0:v]` = first input (video), `[1:a]` = second input (audio)
- `trim` extracts a segment, `setpts=PTS-STARTPTS` resets timestamps
- `concat` joins all video segments in order
- `atrim` extracts the audio section

For the full FFmpeg filter reference, see [FFmpeg filters](references/ffmpeg-filters.md).

## Troubleshooting

**Duration mismatch error**: Clip durations don't sum to `audio_duration`. Fix by adjusting the last clip's duration to absorb the difference, or re-run Gemini with a stricter prompt.

**FFmpeg errors**: FFmpeg writes progress and warnings to stderr. Check its exit status before reporting success. On failure, look for messages such as `No such file`, `Invalid data`, or `Conversion failed`.

**Unsupported format (.mkv)**: The Interactions API does not accept Matroska. Remux losslessly first: `ffmpeg -i input.mkv -c copy input.mp4`.

**Expired file URIs**: Uploaded files expire after 48 hours. If a `--video-uri`/`--audio-uri` reuse run fails with a Gemini error about the file (e.g. not found or permission denied), the URIs are stale — re-run with `--video`/`--audio` local paths to upload fresh copies.

**Gemini returns poor clips**: Add specificity to the prompt. Instead of "make an edit", say "make a fast 30-second action edit, cut every 1-2 seconds on the beat drops, start from the chorus".

## Additional Resources

### Reference Files

- [FFmpeg filters](references/ffmpeg-filters.md) — Detailed FFmpeg filter_complex syntax, encoding options, common flags
- [EditPlan schema](references/edit-plan-schema.md) — Full EditPlan JSON schema, validation rules, edge cases

### Scripts

- [gemini-edit-plan.sh](../../scripts/gemini-edit-plan.sh) — Generate an EditPlan from local media or existing Gemini file URIs
- [validate-plan.sh](../../scripts/validate-plan.sh) — Validate EditPlan JSON
- [build-filter.sh](../../scripts/build-filter.sh) — Convert EditPlan to FFmpeg filters
- [list-gemini-files.sh](../../scripts/list-gemini-files.sh) — List uploaded files with names, URIs, and expiration times
- [cleanup-gemini-files.sh](../../scripts/cleanup-gemini-files.sh) — Delete uploaded files from Gemini when done iterating
