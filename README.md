# skills

[![skills.sh](https://skills.sh/b/ecliptic-ai/skills)](https://skills.sh/ecliptic-ai/skills)

Two plugins from [Ecliptic-AI](https://github.com/ecliptic-ai) for making beat-synced video edits in Codex and Claude Code. Give either one a video and a music track. Gemini analyzes the footage, your agent can adjust the cuts, and FFmpeg renders the edit.

## Plugins

| Plugin | How your agent works with the edit |
| :----- | :---------- |
| [Cadence](./plugins/cadence/README.md) | Calls MCP tools to measure beats with librosa, load an edit plan, adjust clips on a timeline, and render. |
| [Ecliptic](./plugins/ecliptic/skills/beat-sync-video-editing/SKILL.md) | Runs shell scripts to get a JSON cut list from Gemini, edits that file directly, and renders it with FFmpeg. |

## Install in Codex

Register the marketplace, then install either or both plugins.

```sh
codex plugin marketplace add ecliptic-ai/skills
codex plugin add cadence@skills
codex plugin add ecliptic@skills
```

For local development, use `codex plugin marketplace add "$PWD"` from the repository root as the first command.

Start Codex with `GEMINI_API_KEY` exported. Set `GEMINI_MODEL` to choose a model. In a new thread, select `$cadence:make-montage` or `$ecliptic:beat-sync-video-editing` and give it the video path, music path, and edit you want.

## Install in Claude Code

```text
/plugin marketplace add ecliptic-ai/skills
/plugin install cadence@skills
/plugin install ecliptic@skills
```

- **Cadence** — Set `gemini_api_key` in its plugin options, then run `/cadence:make-montage footage.mp4 song.mp3`.
- **Ecliptic** — Start Claude Code with `GEMINI_API_KEY` exported. Give `/ecliptic:generate-edit` the files and your edit brief.

```text
/ecliptic:generate-edit footage.mp4 song.mp3 make a 30-second montage with quick cuts
```

See [Claude Code’s plugin guide](https://code.claude.com/docs/en/plugins/install) for install scopes and updates.

## Install the instructions with skills.sh

Use the plugin marketplace above for the bundled Cadence MCP server or Ecliptic scripts.

```sh
npx skills add https://github.com/ecliptic-ai/skills
npx skills add https://github.com/ecliptic-ai/skills --skill beat-sync-video-editing
npx skills add https://github.com/ecliptic-ai/skills --skill make-montage
```

## License

[MIT](LICENSE)
