#!/usr/bin/env bash
set -euo pipefail

# Upload video + audio to Gemini via REST API, get a structured EditPlan back.
# Uses stable Interactions for planning and the Files API for media reuse.
# Requires: curl, jq, GEMINI_API_KEY environment variable
# Optional env vars: GEMINI_MODEL, GEMINI_THINKING_LEVEL, GEMINI_VIDEO_FPS,
#   GEMINI_MEDIA_RESOLUTION, GEMINI_CLEANUP, ECLIPTIC_RESPONSE_DIR
#
# File lifecycle: uploaded files are KEPT by default (48h TTL) so subsequent
# runs can reuse them. Pass --cleanup (or export GEMINI_CLEANUP=1) for
# one-shot behavior that deletes immediately after use.
#
# Usage (fresh upload; files kept for reuse):
#   bash gemini-edit-plan.sh --video clip.mp4 --audio song.mp3 --prompt "fast 30s action edit"
#
# Usage (reuse previously uploaded files; skips upload):
#   bash gemini-edit-plan.sh --video-uri <uri> --video-mime video/mp4 \
#     --audio-uri <uri> --audio-mime audio/mpeg --prompt "different prompt"
#
# Usage (one-shot: upload, run, delete):
#   bash gemini-edit-plan.sh --video clip.mp4 --audio song.mp3 --prompt "..." --cleanup
#
# Output (stdout): EditPlan JSON
# Logs (stderr): ECLIPTIC_RESPONSE path for each call, ECLIPTIC_FILES for reusable uploads
# --no-cleanup is accepted as a no-op alias for the new default.

BASE_URL="https://generativelanguage.googleapis.com"
MODEL="${GEMINI_MODEL:-gemini-3.6-flash}"

# Optional tuning (empty = API/model default)
VIDEO_RESOLUTION="${GEMINI_MEDIA_RESOLUTION:-}"
THINKING_LEVEL="${GEMINI_THINKING_LEVEL:-}"
VIDEO_FPS="${GEMINI_VIDEO_FPS:-}"

case "$VIDEO_RESOLUTION" in
  ""|low|medium|high|ultra_high) ;;
  *) echo "Error: GEMINI_MEDIA_RESOLUTION must be one of: low, medium, high, ultra_high" >&2; exit 1 ;;
esac
if [[ -n "$VIDEO_FPS" ]] && ! jq -ne --arg fps "$VIDEO_FPS" \
  '$fps | tonumber? | . > 0 and . <= 24' > /dev/null; then
  echo "Error: GEMINI_VIDEO_FPS must be a number greater than 0 and at most 24" >&2
  exit 1
fi
TMPDIR="${TMPDIR:-/tmp}"
WORK_DIR=$(mktemp -d "${TMPDIR}/ecliptic-XXXXXX")
trap 'rm -rf "$WORK_DIR"' EXIT

# Parse arguments
VIDEO_PATH=""
AUDIO_PATH=""
VIDEO_URI=""
VIDEO_MIME=""
AUDIO_URI=""
AUDIO_MIME=""
VIDEO_NAME=""
AUDIO_NAME=""
USER_PROMPT=""

# Cleanup behavior: keep files by default so users can iterate without
# re-uploading. CLI flags override the env var.
CLEANUP=false
case "${GEMINI_CLEANUP:-}" in
  1|true|yes|TRUE|YES|True|Yes) CLEANUP=true ;;
esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --video) VIDEO_PATH="$2"; shift 2 ;;
    --audio) AUDIO_PATH="$2"; shift 2 ;;
    --video-uri) VIDEO_URI="$2"; shift 2 ;;
    --video-mime) VIDEO_MIME="$2"; shift 2 ;;
    --audio-uri) AUDIO_URI="$2"; shift 2 ;;
    --audio-mime) AUDIO_MIME="$2"; shift 2 ;;
    --prompt) USER_PROMPT="$2"; shift 2 ;;
    --cleanup) CLEANUP=true; shift ;;
    --no-cleanup) CLEANUP=false; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

# Determine mode: reuse (URIs provided) or upload (local files)
REUSE_MODE=false
if [[ -n "$VIDEO_URI" && -n "$AUDIO_URI" ]]; then
  REUSE_MODE=true
  if [[ -z "$VIDEO_MIME" || -z "$AUDIO_MIME" ]]; then
    echo "Error: --video-mime and --audio-mime are required when using --video-uri/--audio-uri" >&2
    exit 1
  fi
elif [[ -z "$VIDEO_PATH" || -z "$AUDIO_PATH" ]]; then
  echo "Usage: bash gemini-edit-plan.sh --video <path> --audio <path> [--prompt <text>] [--cleanup]" >&2
  echo "  Or:  bash gemini-edit-plan.sh --video-uri <uri> --video-mime <mime> --audio-uri <uri> --audio-mime <mime> [--prompt <text>]" >&2
  exit 1
fi

if [[ -z "${GEMINI_API_KEY:-}" ]]; then
  echo "Error: GEMINI_API_KEY environment variable is required" >&2
  exit 1
fi

# Validate local files exist (upload mode only)
if [[ "$REUSE_MODE" == false ]]; then
  if [[ ! -f "$VIDEO_PATH" ]]; then
    echo "Error: Video file not found: $VIDEO_PATH" >&2
    exit 1
  fi
  if [[ ! -f "$AUDIO_PATH" ]]; then
    echo "Error: Audio file not found: $AUDIO_PATH" >&2
    exit 1
  fi
fi

# Detect MIME type. The Interactions API enforces an enum of supported
# video/audio MIME types (e.g. video/mov, not video/quicktime; audio/m4a,
# not audio/mp4). Matroska is not supported at all.
get_mime_type() {
  local path="$1"
  local ext="${path##*.}"
  ext=$(echo "$ext" | tr '[:upper:]' '[:lower:]')
  case "$ext" in
    mp4) echo "video/mp4" ;;
    mov) echo "video/mov" ;;
    avi) echo "video/avi" ;;
    mpeg) echo "video/mpeg" ;;
    mpg) echo "video/mpg" ;;
    webm) echo "video/webm" ;;
    wmv) echo "video/wmv" ;;
    3gp|3gpp) echo "video/3gpp" ;;
    mkv)
      echo "Error: Matroska (.mkv) is not supported by the Gemini Interactions API." >&2
      echo "  Remux to MP4 first: ffmpeg -i \"$path\" -c copy \"${path%.*}.mp4\"" >&2
      return 1
      ;;
    mp3) echo "audio/mp3" ;;
    wav) echo "audio/wav" ;;
    aac) echo "audio/aac" ;;
    ogg) echo "audio/ogg" ;;
    flac) echo "audio/flac" ;;
    m4a) echo "audio/m4a" ;;
    opus) echo "audio/opus" ;;
    aiff|aif) echo "audio/aiff" ;;
    *) file -b --mime-type "$path" ;;
  esac
}

# Upload a file to Gemini using resumable upload protocol
# Args: $1=file_path $2=display_name $3=mime_type
# Outputs: JSON file info to stdout
upload_file() {
  local file_path="$1"
  local display_name="$2"
  local mime_type="$3"
  local num_bytes
  num_bytes=$(wc -c < "$file_path" | tr -d ' ')

  local header_file="${WORK_DIR}/upload-header-${display_name}.tmp"

  # Step 1: Initiate resumable upload
  curl -s "${BASE_URL}/upload/v1beta/files" \
    -H "x-goog-api-key: ${GEMINI_API_KEY}" \
    -D "${header_file}" \
    -H "X-Goog-Upload-Protocol: resumable" \
    -H "X-Goog-Upload-Command: start" \
    -H "X-Goog-Upload-Header-Content-Length: ${num_bytes}" \
    -H "X-Goog-Upload-Header-Content-Type: ${mime_type}" \
    -H "Content-Type: application/json" \
    -d "{\"file\": {\"display_name\": \"${display_name}\"}}" > /dev/null

  local upload_url
  upload_url=$(grep -i "x-goog-upload-url: " "${header_file}" | cut -d" " -f2 | tr -d "\r")

  if [[ -z "$upload_url" ]]; then
    echo "Error: Failed to get upload URL for ${display_name}" >&2
    return 1
  fi

  # Step 2: Upload the file bytes
  curl -s "${upload_url}" \
    -H "Content-Length: ${num_bytes}" \
    -H "X-Goog-Upload-Offset: 0" \
    -H "X-Goog-Upload-Command: upload, finalize" \
    --data-binary "@${file_path}"
}

# Wait for a file to reach ACTIVE state
# Args: $1=file_name (e.g. "files/abc123")
wait_for_file() {
  local file_name="$1"
  local max_attempts=60
  local attempt=0

  while [[ $attempt -lt $max_attempts ]]; do
    local info
    # file_name is already "files/abc123", so use it directly in the path
    info=$(curl -s "${BASE_URL}/v1beta/${file_name}" \
      -H "x-goog-api-key: ${GEMINI_API_KEY}")
    local state
    state=$(echo "$info" | jq -r '.state // empty')

    if [[ "$state" == "ACTIVE" ]]; then
      echo "  File ${file_name} is ACTIVE" >&2
      return 0
    elif [[ "$state" == "FAILED" ]]; then
      echo "Error: File processing failed: ${file_name}" >&2
      echo "  Response: $(echo "$info" | jq -c '.')" >&2
      return 1
    fi

    # Still PROCESSING or unknown state — keep waiting
    attempt=$((attempt + 1))
    echo "  Waiting for ${file_name}... (state: ${state:-unknown}, attempt ${attempt}/${max_attempts})" >&2
    sleep 3
  done

  echo "Error: Timed out waiting for file ${file_name} to become ACTIVE" >&2
  return 1
}

# Delete a file from Gemini
# Args: $1=file_name
delete_file() {
  local file_name="$1"
  curl -s --request "DELETE" "${BASE_URL}/v1beta/${file_name}" \
    -H "x-goog-api-key: ${GEMINI_API_KEY}" > /dev/null 2>&1 || true
}

# Keep planning artifacts outside the installed plugin, including on failed calls.
response_dir=${ECLIPTIC_RESPONSE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/ecliptic/responses}
mkdir -p -- "$response_dir"
response_dir=$(CDPATH= cd -- "$response_dir" && pwd -P)
run_dir=$(mktemp -d "$response_dir/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")

# Upload or reuse files
if [[ "$REUSE_MODE" == true ]]; then
  echo "Reusing previously uploaded files..." >&2
else
  VIDEO_MIME=$(get_mime_type "$VIDEO_PATH")
  AUDIO_MIME=$(get_mime_type "$AUDIO_PATH")

  # Upload both files
  echo "Uploading video to Gemini..." >&2
  VIDEO_INFO=$(upload_file "$VIDEO_PATH" "video" "$VIDEO_MIME")
  VIDEO_NAME=$(echo "$VIDEO_INFO" | jq -r '.file.name')
  VIDEO_URI=$(echo "$VIDEO_INFO" | jq -r '.file.uri')
  echo "  video uploaded: ${VIDEO_NAME} (${VIDEO_MIME})" >&2

  echo "Uploading audio to Gemini..." >&2
  AUDIO_INFO=$(upload_file "$AUDIO_PATH" "audio" "$AUDIO_MIME")
  AUDIO_NAME=$(echo "$AUDIO_INFO" | jq -r '.file.name')
  AUDIO_URI=$(echo "$AUDIO_INFO" | jq -r '.file.uri')
  echo "  audio uploaded: ${AUDIO_NAME} (${AUDIO_MIME})" >&2

  if [[ -z "$VIDEO_NAME" || "$VIDEO_NAME" == "null" || -z "$AUDIO_NAME" || "$AUDIO_NAME" == "null" ]]; then
    echo "Error: File upload failed" >&2
    exit 1
  fi

  # Wait for processing
  echo "Waiting for Gemini to process files..." >&2
  wait_for_file "$VIDEO_NAME"
  wait_for_file "$AUDIO_NAME"
fi

# Build the prompt
if [[ -z "$USER_PROMPT" ]]; then
  USER_PROMPT="Create an engaging edit that syncs perfectly with the music"
fi

# Build the Interactions API request. Static editing expertise goes in
# system_instruction; the per-run content (files + user's vision) is the input.
SYSTEM_TEXT="You are an expert video editor with years of experience creating viral edits, music videos, and trailers.

Your job is to create an edit that:

TIMING & RHYTHM:
- Cut ON the beat - not near it, ON it. Every cut should feel intentional.
- Match cut frequency to music energy: fast sections = rapid cuts, slow sections = longer holds
- Use the music's structure (verses, chorus, drops) to guide your pacing
- Land major cuts on downbeats, snare hits, or bass drops

VISUAL STORYTELLING:
- Build energy - start slower, build to climax moments
- Contrast is key: follow a wide shot with a close-up, static with motion
- Choose clips that have inherent motion, emotion, or visual interest
- Avoid cutting mid-action - let movements complete or cut at peak action

CLIP SELECTION:
- Pick the BEST moments - not just any moments that fit
- Favor clips with clear subjects, good lighting, interesting composition
- Match visual energy to audio energy (intense music = intense visuals)

OUTPUT REQUIREMENTS:
- audio_start: where to begin in the audio track, as minutes:seconds with optional milliseconds (e.g. \"01:15.250\")
- audio_duration: how long the edit should be in seconds (interpret from user's request, or pick the best section)
- clips: each with video_start (e.g. \"02:30.375\") and duration (seconds) that sync to the music
- CRITICAL: clip durations MUST sum to exactly audio_duration
- CRITICAL: Preserve subsecond source positions for quick cuts. Give durations in seconds.

Return the edit plan."

USER_TEXT="Watch this video carefully. Listen to this audio track. Feel the rhythm, the energy, the emotion.

USER'S VISION: ${USER_PROMPT}"

# Build request body
REQUEST_BODY=$(jq -n \
  --arg model "$MODEL" \
  --arg system_text "$SYSTEM_TEXT" \
  --arg user_text "$USER_TEXT" \
  --arg video_uri "$VIDEO_URI" \
  --arg video_mime "$VIDEO_MIME" \
  --arg audio_uri "$AUDIO_URI" \
  --arg audio_mime "$AUDIO_MIME" \
  --arg fps "$VIDEO_FPS" \
  --arg resolution "$VIDEO_RESOLUTION" \
  --arg thinking "$THINKING_LEVEL" \
  '{
    "model": $model,
    "system_instruction": $system_text,
    "input": [
      ({"type": "video", "uri": $video_uri, "mime_type": $video_mime}
        + (if $fps != "" then {processing: {type: "static", fps: ($fps | tonumber)}} else {} end)
        + (if $resolution != "" then {"resolution": $resolution} else {} end)),
      {"type": "audio", "uri": $audio_uri, "mime_type": $audio_mime},
      {"type": "text", "text": $user_text}
    ],
    "store": false,
    "response_format": {
      "type": "text",
      "mime_type": "application/json",
      "schema": {
        "type": "object",
        "properties": {
          "audio_start": {
            "type": "string",
            "description": "Start time in the audio track as MM:SS with optional fractional seconds (e.g. 01:15.250)"
          },
          "audio_duration": {
            "type": "number",
            "description": "Total duration of the edit (seconds)"
          },
          "clips": {
            "type": "array",
            "description": "Video clips to use, in order. Durations should sum to audio_duration.",
            "items": {
              "type": "object",
              "properties": {
                "video_start": {
                  "type": "string",
                  "description": "Start time in the source video as MM:SS with optional fractional seconds (e.g. 02:30.375)"
                },
                "duration": {
                  "type": "number",
                  "description": "Duration of this clip (seconds)"
                },
                "description": {
                  "type": "string",
                  "description": "Brief description of why this clip was chosen"
                }
              },
              "required": ["video_start", "duration"]
            }
          },
          "reasoning": {
            "type": "string",
            "description": "Brief explanation of the edit choices"
          }
        },
        "required": ["audio_start", "audio_duration", "clips"]
      }
    }
  }
  + (if $thinking != "" then {"generation_config": {"thinking_level": $thinking}} else {} end)')

echo "Generating edit plan..." >&2

response_file="$run_dir/response.json"
: > "$response_file"
printf 'ECLIPTIC_RESPONSE=%s\n' "$response_file" >&2
curl_exit=0
http_status=$(curl -sS --max-time 600 "${BASE_URL}/v1/interactions" \
  -H "x-goog-api-key: ${GEMINI_API_KEY}" \
  -H "Content-Type: application/json" \
  -X POST -d "$REQUEST_BODY" \
  -o "$response_file" -w '%{http_code}') || curl_exit=$?

# Cleanup or preserve uploaded files. Default is preserve (48h TTL).
if [[ "$REUSE_MODE" == false ]]; then
  if [[ "$CLEANUP" == true ]]; then
    echo "Cleaning up Gemini files..." >&2
    delete_file "$VIDEO_NAME" &
    delete_file "$AUDIO_NAME" &
    wait
  else
    ECLIPTIC_JSON=$(jq -n -c \
      --arg video_name "$VIDEO_NAME" --arg video_uri "$VIDEO_URI" --arg video_mime "$VIDEO_MIME" \
      --arg audio_name "$AUDIO_NAME" --arg audio_uri "$AUDIO_URI" --arg audio_mime "$AUDIO_MIME" \
      '{video_name: $video_name, video_uri: $video_uri, video_mime: $video_mime, audio_name: $audio_name, audio_uri: $audio_uri, audio_mime: $audio_mime}')
    echo "ECLIPTIC_FILES=${ECLIPTIC_JSON}" >&2
    echo "Files kept for reuse (48h TTL). Reuse with --video-uri/--audio-uri." >&2
    scripts_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
    printf 'Delete now: bash %q %q %q\n' "$scripts_dir/cleanup-gemini-files.sh" "$VIDEO_NAME" "$AUDIO_NAME" >&2
  fi
fi

if [[ "$curl_exit" != 0 ]]; then
  echo "Gemini transfer failed (curl $curl_exit). Any received bytes are in $response_file" >&2
  exit "$curl_exit"
fi

if [[ "$http_status" != 2?? ]]; then
  message=$(jq -r 'if type == "array" then .[0] else . end | .error.message // empty' "$response_file" 2>/dev/null) || message=""
  echo "Gemini HTTP $http_status${message:+: $message}" >&2
  exit 1
fi

status=$(jq -er '.status | strings' "$response_file") || {
  echo "Missing Gemini interaction status. Inspect $response_file" >&2
  exit 1
}
echo "Gemini interaction status: $status" >&2
if [[ "$status" != completed ]]; then
  exit 1
fi

# Join the final model output, skipping thoughts and discarding text before a tool call.
if ! plan=$(jq -e '
  reduce .steps[] as $step ([];
    if $step.type == "model_output" then . + [$step.content[] | select(.type == "text") | .text]
    elif $step.type == "thought" then .
    else [] end)
  | join("") | fromjson | select(type == "object")
' "$response_file"); then
  echo "Could not extract a JSON edit plan. Inspect $response_file to recover it." >&2
  exit 1
fi

printf '%s\n' "$plan" > "$run_dir/plan.json"
echo "Editable plan: $run_dir/plan.json" >&2
jq -r '(.clips | arrays | length) as $count |
  "Edit plan: \($count) clips, \(.audio_duration)s duration",
  (.reasoning | strings | select(length > 0) | "Reasoning: \(.)")
' "$run_dir/plan.json" >&2
cat "$run_dir/plan.json"
