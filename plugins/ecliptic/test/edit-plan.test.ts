import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const scripts = resolve(import.meta.dir, "../scripts");
const plan = {
  audio_start: "00:01.25", audio_duration: 0.5,
  clips: [{ video_start: "01:02.375", duration: 0.5 }],
};
let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ecliptic test-")));
  writeFileSync(join(dir, "curl"), `#!/usr/bin/env bash
set -eu
out=/dev/stdout
report=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--output) out="$2"; shift 2 ;;
    -w|--write-out) report=true; shift 2 ;;
    -d) printf '%s' "$2" > request; shift 2 ;;
    https://*) printf '%s' "$1" > url; shift ;;
    *) shift ;;
  esac
done
cat fixture > "$out"
if [[ "$report" == true ]]; then printf '%s' "$HTTP_STATUS"; fi
exit "$CURL_EXIT"
`, { mode: 0o700 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function interaction(status: string, content = JSON.stringify(plan)) {
  return JSON.stringify({ status, steps: [{ type: "model_output", content: [{ type: "text", text: content }] }] });
}

function run(body: string, env: Record<string, string> = {}) {
  writeFileSync(join(dir, "fixture"), body);
  return spawnSync("bash", [join(scripts, "gemini-edit-plan.sh"),
    "--video-uri", "fixture:video", "--video-mime", "video/mp4",
    "--audio-uri", "fixture:audio", "--audio-mime", "audio/mpeg"], {
    cwd: dir, encoding: "utf8",
    env: { PATH: dir + ":" + process.env.PATH, HOME: dir, GEMINI_API_KEY: "fixture",
      HTTP_STATUS: "200", CURL_EXIT: "0", ...env },
  });
}

function responsePath(stderr: string) {
  const path = stderr.match(/^ECLIPTIC_RESPONSE=(.+)$/m)?.[1];
  expect(path).toBeDefined();
  return path!;
}

test("each call keeps its original response and emits an editable plan", () => {
  const raw = interaction("completed") + "\n\n";
  const first = run(raw);
  const second = run(raw);
  expect(first.status).toBe(0);
  expect(JSON.parse(first.stdout)).toEqual(plan);
  expect(responsePath(first.stderr)).not.toBe(responsePath(second.stderr));
  expect(readFileSync(responsePath(first.stderr), "utf8")).toBe(raw);
  expect(JSON.parse(readFileSync(resolve(responsePath(first.stderr), "../plan.json"), "utf8"))).toEqual(plan);
  expect(JSON.parse(readFileSync(join(dir, "request"), "utf8")).input[0].processing).toBeUndefined();
});

test.each([
  ["incomplete", interaction("incomplete"), "200", "0", "incomplete"],
  ["invalid plan", interaction("completed", "broken".repeat(200)), "200", "0", "JSON"],
  ["API error", JSON.stringify({error: {message: "invalid option"}}), "400", "0", "invalid option"],
  ["interrupted transfer", '{"stat', "200", "18", "18"],
  ["malformed response", "<html>upstream error</html>", "502", "0", "502"],
])("retains the full body on %s and leaves stdout empty", (_label, raw, http, exit, diagnostic) => {
  const result = run(raw, { HTTP_STATUS: http, CURL_EXIT: exit, ECLIPTIC_RESPONSE_DIR: join(dir, "responses") });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(diagnostic);
  const path = responsePath(result.stderr);
  expect(path.startsWith(join(dir, "responses") + "/")).toBe(true);
  expect(readFileSync(path, "utf8")).toBe(raw);
});

test("extracts the final plan across model output steps", () => {
  const json = JSON.stringify(plan);
  const output = (text: string) => ({type: "model_output", content: [{type: "text", text}]});
  const raw = JSON.stringify({ status: "completed", steps: [
    output("Earlier text"), {type: "function_result"}, output(json.slice(0, 10)),
    {type: "thought"}, output(json.slice(10)),
  ] });
  const result = run(raw);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(plan);
});

test.each(["0.5", "5", "24"])("sends %s FPS as video processing on stable Interactions", fps => {
  const result = run(interaction("completed"), {
    GEMINI_VIDEO_FPS: fps, GEMINI_MODEL: "gemini-4-hydrogen", GEMINI_THINKING_LEVEL: "xhigh",
  });
  expect(result.status).toBe(0);
  expect(readFileSync(join(dir, "url"), "utf8")).toEndWith("/v1/interactions");
  const request = JSON.parse(readFileSync(join(dir, "request"), "utf8"));
  expect(request.input[0].processing).toEqual({ type: "static", fps: Number(fps) });
  expect(request.generation_config.thinking_level).toBe("xhigh");
});

test.each(["0", "24.1", "-1", "fast"])("rejects invalid FPS %s", fps => {
  const result = run(interaction("completed"), { GEMINI_VIDEO_FPS: fps });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("GEMINI_VIDEO_FPS");
});

test.each([
  ["01:02.375", "62.375"], ["00:02", "2.000"], [2.5, "2.500"],
])("preserves source time %s through validation and filter construction", (start, seconds) => {
  const input = JSON.stringify({ ...plan, clips: [{ video_start: start, duration: 0.5 }] });
  const validate = spawnSync("bash", [join(scripts, "validate-plan.sh")], { input, encoding: "utf8" });
  expect(validate.status).toBe(0);
  const filter = spawnSync("bash", [join(scripts, "build-filter.sh")], { input, encoding: "utf8" });
  const { fullFilter } = JSON.parse(filter.stdout);
  expect(fullFilter).toContain(`[0:v]trim=start=${seconds}:`);
  expect(fullFilter).toContain("[1:a]atrim=start=1.250:");
});
