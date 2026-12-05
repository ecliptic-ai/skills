# Ecliptic

Ecliptic turns a source video and a music track into a beat-synced MP4. Tell your agent which moments to feature and how fast to cut. Ecliptic uploads the two files to Google’s Gemini Files API and sends Gemini your edit brief. Your agent can adjust Gemini’s proposed cuts before FFmpeg renders the edit on your computer.

## Install and make an edit

Install Bash, curl, jq, and FFmpeg. Export `GEMINI_API_KEY` in the shell you use to start Codex or Claude Code.

**Codex**

```sh
codex plugin marketplace add ecliptic-ai/skills
codex plugin add ecliptic@skills
```

In a new thread, try `$ecliptic:beat-sync-video-editing Cut footage.mp4 to song.mp3. Make a 30-second montage with quick cuts on the chorus.`

**Claude Code**

```text
/plugin marketplace add ecliptic-ai/skills
/plugin install ecliptic@skills
/ecliptic:generate-edit footage.mp4 song.mp3 make a 30-second montage with quick cuts on the chorus
```

## Revise an edit

The planner saves Gemini’s reply as `response.json` and the editable cut list as `plan.json`. Ask your agent to shorten a shot, reorder two clips, or choose another passage of the song. It can edit the saved plan and render again locally. For example, “Keep the chorus, but hold the opening shot for two beats.”

Set `ECLIPTIC_RESPONSE_DIR` to choose where the planner saves each run. The [editing skill](skills/beat-sync-video-editing/SKILL.md) covers the plan format, rendering commands, and how to delete uploaded media.
