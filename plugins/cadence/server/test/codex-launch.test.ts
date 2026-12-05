import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

it("serves local tools before Python and Gemini are configured, including after a failed beat call", async () => {
  const data = await mkdtemp(join(tmpdir(), "cadence-codex-"));
  const client = new Client({ name: "cadence-test", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../codex.mjs", import.meta.url))],
    cwd: data,
    env: { PLUGIN_DATA: data, PATH: data },
    stderr: "pipe",
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("audio-detect-beats");
    const beats = await client.callTool({ name: "audio-detect-beats", arguments: { audioPath: join(data, "click.wav") } });
    expect(beats.isError).toBe(true);
    const timeline = await client.callTool({ name: "timeline-list-issues", arguments: {} });
    expect(timeline.content).toEqual([{ type: "text", text: JSON.stringify({ issues: [] }) }]);
  } finally {
    await client.close();
    await rm(data, { recursive: true, force: true });
  }
});
