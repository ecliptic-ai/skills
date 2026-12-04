---
name: beat-sync-video-editing
description: This skill should be used when the user asks to "edit a video to music", "create a beat-synced edit", "make a montage", "sync cuts to beats", "cut a video to the beat", "make a music video edit", "edit clips to a song", "build FFmpeg filters for video editing", or mentions combining video clips with audio tracks using timed cuts. Provides knowledge of the EditPlan format, FFmpeg filter_complex construction, and beat-sync editing workflows.
---

# Beat-Sync Video Editing

## Purpose

Provide domain expertise for creating beat-synced video edits: taking a source video and an audio track, selecting clips from the video that align with the music's rhythm, and rendering the final output with FFmpeg.

## Core Concept: The EditPlan

Every edit starts as an EditPlan — a JSON structure that describes which video clips to use and where in the audio to place them:

```json
{
  "audio_start": "00:13",
  "audio_duration": 6.5,
  "clips": [
    { "video_start": "00:08", "duration": 2.0, "description": "Opening shot" },
    { "video_start": "00:45", "duration": 1.5, "description": "Action moment" },
    { "video_start": "01:22", "duration": 3.0, "description": "Build-up" }
  ],
  "reasoning": "Matches rising intensity with beat drops"
}
```

**Timestamp format:** `audio_start` and `video_start` use MM:SS strings (e.g. `"01:15"` for 1 minute 15 seconds). `audio_duration` and clip `duration` use numbers in seconds.

**Critical constraints:**
- `audio_start` must be valid MM:SS format, non-negative
- `audio_duration` must be positive (seconds)
- Every clip must have valid MM:SS `video_start` and positive `duration` (seconds)
- Sum of all clip durations must equal `audio_duration` (within 0.5s tolerance)
- Clip order is intentional — not necessarily chronological. Non-linear ordering creates dynamic edits.

## Workflow: From Files to Final Video

Resolve the video, audio, plan and output paths in the user's workspace first. Run each command below with the directory containing this installed `SKILL.md` as its working directory. From there, `../../scripts/` contains the plugin's helpers and `references/` contains the editing guides. Use absolute paths for the user's files, and choose a fresh output path for each render.

### Step 1: Generate EditPlan via Gemini

Run the Gemini script to analyze video + audio and produce a plan:

```bash
# Fresh upload (default: files kept 48h for reuse, ECLIPTIC_FILES printed on stderr):
bash ../../scripts/gemini-edit-plan.sh \
  --video "<video_path>" \
  --audio "<audio_path>" \
  --prompt "<user's edit description>" > "<plan_path>"

# Reuse previously uploaded files (skips upload, much faster):
bash ../../scripts/gemini-edit-plan.sh \
  --video-uri "<video_uri>" --video-mime "<video_mime>" \
  --audio-uri "<audio_uri>" --audio-mime "<audio_mime>" \
  --prompt "<different description>" > "<plan_path>"

# One-shot mode (delete files immediately after use):
bash ../../scripts/gemini-edit-plan.sh \
  --video "<video_path>" \
  --audio "<audio_path>" \
  --prompt "<description>" --cleanup > "<plan_path>"
```

- Outputs EditPlan JSON to stdout, progress to stderr
- Requires `GEMINI_API_KEY`, `curl`, and `jq`
- Gemini watches the video and listens to the audio simultaneously

**Supported formats** (the Interactions API enforces these — anything else is rejected):

- Video: mp4, mov, avi, mpeg, mpg, webm, wmv, 3gpp (not mkv — see Troubleshooting)
- Audio: mp3, wav, aac, ogg, flac, m4a, opus, aiff

**File lifecycle.** A fresh upload keeps files for 48 hours by default. Save the `ECLIPTIC_FILES` JSON line from stderr for subsequent runs with `--video-uri` and `--audio-uri`. It includes both file names, URIs and MIME types. The script also prints a cleanup command you can run from any directory. To recover these details, run `bash ../../scripts/list-gemini-files.sh` from the skill directory. For a one-shot edit, pass `--cleanup` or set `GEMINI_CLEANUP=1` to delete the uploads after the planning request.

**Model selection.** The script defaults to `gemini-3.6-flash`. To use a different model, export `GEMINI_MODEL` before invocation:

```bash
export GEMINI_MODEL=gemini-3.1-pro-preview   # stronger reasoning, slower
# or
export GEMINI_MODEL=gemini-3.5-flash-lite    # cheaper/faster for simple edits
```

The model name is passed straight into the request body, so any Gemini model that supports video + audio input and structured JSON output will work. Avoid deprecated `gemini-2.x` and `gemini-1.5` models.

**Tuning (optional env vars).** Both default to unset, which uses the API/model defaults:

```bash
export GEMINI_MEDIA_RESOLUTION=high    # low | medium | high | ultra_high
export GEMINI_THINKING_LEVEL=medium    # minimal | low | medium | high
```

- `GEMINI_MEDIA_RESOLUTION` — how much visual detail the model sees per frame. Higher values improve clip selection on detailed footage at higher token cost.
- `GEMINI_THINKING_LEVEL` — how long the model reasons about the edit. `minimal` is fastest/cheapest for simple edits; `high` helps complex pacing requests.

**API note.** The script calls the Gemini Interactions API (`POST /v1beta/interactions`) with the video and audio referenced as typed input parts and the EditPlan schema enforced via `response_format`. Requests are sent with `store: false`, so interactions are not retained server-side (uploaded files are separate — see the file lifecycle above).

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
[0:v]trim=start=45.000:duration=1.500,setpts=PTS-STARTPTS[v1];
[0:v]trim=start=22.000:duration=3.000,setpts=PTS-STARTPTS[v2];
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
