# Cadence MCP server

Cadence serves montage tools over stdio. For plugin installation and prerequisites, see the [Cadence guide](../README.md).

Run these commands from `plugins/cadence/server/`.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
```

Claude Code and Codex launch the committed `dist/index.js` bundle. For a local source map, run `bun run build --sourcemap`. Run `bun run build` before committing the bundle.

Tests use temporary cache directories. To compare a rendered montage against the final plan you imported, run the alignment test.

```sh
CADENCE_TEST_PLAN=/path/to/edited-plan.json CADENCE_TEST_OUTPUT=/path/to/montage.mp4 bun run test test/alignment.test.ts
```

The test reads the source video path from the plan. Set `CADENCE_TEST_VIDEO` if you moved the video. For older fixtures, `CADENCE_TEST_PLAN_LOG` accepts a summary pointing to the final plan or a log containing the applied plan.
