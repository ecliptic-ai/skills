# skills
[![skills.sh](https://skills.sh/b/ecliptic-ai/skills)](https://skills.sh/ecliptic-ai/skills)

A video editing plugin marketplace for Codex and Claude Code from [Ecliptic-AI](https://github.com/ecliptic-ai).

## Plugins

| Plugin | Description |
| :----- | :---------- |
| [`cadence`](./plugins/cadence) | AI-augmented video splicing framework — sensors, shared timeline, renderer. TypeScript MCP server with a Python librosa sidecar for beat detection. |
| [`ecliptic`](./plugins/ecliptic) | AI-powered beat-synced video editing using Gemini and FFmpeg. |

## Install in Codex

Run these commands from the root of this checkout. Install either or both plugins.

```sh
codex plugin marketplace add "$PWD"
codex plugin add cadence@skills
codex plugin add ecliptic@skills
```

For a published version, register the GitHub marketplace with `codex plugin marketplace add ecliptic-ai/skills`.

Set `GEMINI_API_KEY` in the environment that starts Codex to enable Gemini video analysis. Set `GEMINI_MODEL` there to choose a model. In a new thread, select `$cadence:make-montage` or `$ecliptic:beat-sync-video-editing` and give it the video and music paths. Cadence also exposes local tools such as `video-metadata` and `render-final`.

## Install in Claude Code

```sh
/plugin marketplace add ecliptic-ai/skills
/plugin install cadence@skills
/plugin install ecliptic@skills
```

See [Discover and install plugins](https://code.claude.com/docs/en/discover-plugins) for scopes and management commands.

### Install the instructions with skills.sh

Use the plugin marketplace above for the bundled Cadence MCP server or Ecliptic scripts.

```sh
npx skills add https://github.com/ecliptic-ai/skills
npx skills add https://github.com/ecliptic-ai/skills --skill beat-sync-video-editing
npx skills add https://github.com/ecliptic-ai/skills --skill make-montage
```
