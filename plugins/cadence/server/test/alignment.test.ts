// Supply the exact seconds-based plan imported for this render and its output.
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { execa } from "execa";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readPlanFile } from "../src/sensors/reason.js";

const planPath = process.env.CADENCE_TEST_PLAN;
const legacyLog = process.env.CADENCE_TEST_PLAN_LOG;
const output = process.env.CADENCE_TEST_OUTPUT;
const sourceOverride = process.env.CADENCE_TEST_VIDEO;
const SSIM_THRESHOLD = 0.85;

async function fixtureClips() {
  if (planPath) return (await readPlanFile(planPath)).clips;
  if (!legacyLog) throw new Error("Supply CADENCE_TEST_PLAN with the plan used to render the montage.");
  // Older summaries point to the editable proposal. Earlier logs embedded the applied plan.
  const summary = JSON.parse(await readFile(legacyLog, "utf8"));
  const path = summary.result?.planPath;
  return (await readPlanFile(path ? resolve(dirname(legacyLog), path) : legacyLog)).clips;
}

async function extractFrame(videoPath: string, timestampS: number, outPath: string): Promise<void> {
  // Use the same video stream and time origin as the renderer.
  await execa("ffmpeg", [
    "-v", "error",
    "-y",
    "-i", videoPath,
    "-map", "0:v:0",
    "-vf", `setpts=PTS-STARTPTS,trim=start=${timestampS.toFixed(3)},setpts=PTS-STARTPTS`,
    "-frames:v", "1",
    outPath,
  ]);
}

async function computeSSIM(refPath: string, testPath: string): Promise<number> {
  const { stderr } = await execa(
    "ffmpeg",
    ["-v", "info", "-i", refPath, "-i", testPath, "-lavfi", "ssim=-", "-f", "null", "-"],
    { reject: false },
  );
  const m = stderr.match(/All:(\d+\.\d+)/);
  if (!m) throw new Error(`could not parse SSIM from ffmpeg stderr:\n${stderr}`);
  return parseFloat(m[1]);
}

describe("frame alignment against the imported plan", async () => {
  if (!output || !(planPath || legacyLog)) {
    it.skip("requires an imported plan and rendered output", () => {});
    return;
  }
  const clips = await fixtureClips();
  let workDir: string;
  beforeAll(async () => { workDir = await mkdtemp(join(tmpdir(), "cadence-align-")); });
  afterAll(async () => { await rm(workDir, { recursive: true, force: true }); });

  for (const [index, clip] of clips.entries()) {
    it(`clip ${index}: ${clip.description}`, async () => {
      const duration = clip.sourceEndS - clip.sourceStartS;
      const sourceTime = clip.anchor?.sourceTimestampS ?? clip.sourceStartS + duration / 2;
      const timelineTime = clip.anchor?.beatS ?? clip.positionS + duration / 2;
      // For an anchor on a cut, sample just inside its own clip on both tracks.
      const margin = Math.min(0.05, duration / 2);
      const interior = Math.max(clip.sourceStartS + margin, Math.min(sourceTime, clip.sourceEndS - margin));
      const shift = interior - sourceTime;
      const outFrame = join(workDir, `out-${index}.png`);
      const srcFrame = join(workDir, `src-${index}.png`);
      await Promise.all([
        extractFrame(output, timelineTime + shift, outFrame),
        extractFrame(sourceOverride || clip.sourcePath, interior, srcFrame),
      ]);
      const ssim = await computeSSIM(srcFrame, outFrame);
      expect(ssim, `source ${interior}s, timeline ${timelineTime + shift}s`).toBeGreaterThanOrEqual(SSIM_THRESHOLD);
    });
  }
});
