#!/usr/bin/env bash
set -euo pipefail

# List files currently uploaded to the Gemini Files API for this API key.
# Requires: curl, jq, GEMINI_API_KEY environment variable
#
# Usage:
#   bash list-gemini-files.sh
#
# Output (stdout): JSON array of files, newest first, each with name,
# display_name, mime_type, size_bytes, state, create_time, expiration_time,
# and uri. Use it to recover file names/URIs when the ECLIPTIC_FILES line
# is lost, or to audit uploads before their 48h TTL clears them.

BASE_URL="https://generativelanguage.googleapis.com"

if [[ -z "${GEMINI_API_KEY:-}" ]]; then
  echo "Error: GEMINI_API_KEY environment variable is required" >&2
  exit 1
fi

ALL="[]"
PAGE_TOKEN=""
while :; do
  RESPONSE=$(curl -s --max-time 60 "${BASE_URL}/v1beta/files?pageSize=100${PAGE_TOKEN:+&pageToken=${PAGE_TOKEN}}" \
    -H "x-goog-api-key: ${GEMINI_API_KEY}")

  if echo "$RESPONSE" | jq -e 'type == "object" and has("error")' > /dev/null 2>&1; then
    echo "Error: $(echo "$RESPONSE" | jq -r '.error.message')" >&2
    exit 1
  fi

  ALL=$(jq -n --argjson acc "$ALL" --argjson page "$(echo "$RESPONSE" | jq '.files // []')" '$acc + $page')
  PAGE_TOKEN=$(echo "$RESPONSE" | jq -r '.nextPageToken // empty')
  [[ -z "$PAGE_TOKEN" ]] && break
done

echo "$(echo "$ALL" | jq 'length') file(s) uploaded" >&2
echo "$ALL" | jq 'map({name, display_name: .displayName, mime_type: .mimeType, size_bytes: .sizeBytes, state, create_time: .createTime, expiration_time: .expirationTime, uri}) | sort_by(.create_time) | reverse'
