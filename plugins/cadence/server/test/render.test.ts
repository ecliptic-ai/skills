import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderFinal } from "../src/render/ffmpeg.js";
import { addClip, get, reset, setAudio } from "../src/timeline.js";

describe("renderFinal", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadence-render-"));
  const media = join(dir, "source.mp4");
  const output = join(dir, "output.mp4");
  const delayedVideo = join(dir, "delayed-video.mp4");
  const delayedAudio = join(dir, "delayed-audio.mp4");

  beforeAll(() => {
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=s=16x16:r=25:d=2",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=2", media,
    ]);
    execFileSync("ffmpeg", [
      "-v", "error", "-itsoffset", "2", "-i", media, "-i", media,
      "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", delayedVideo,
    ]);
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=s=16x16:r=25:d=4",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=2",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=0.25",
      "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0", "-filter:a:0", "asetpts=PTS+2/TB", delayedAudio,
    ]);
  });
  beforeEach(() => reset());
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("refuses gapped geometry before overwriting the output even with stale issues", async () => {
    addClip(media, 0, 1, 0);
    addClip(media, 1, 2, 2);
    setAudio(media, 0, 3);
    writeFileSync(output, "existing output");
    await expect(renderFinal({ ...get(), issues: [] }, output)).rejects.toThrow(/gap/i);
    expect(readFileSync(output, "utf8")).toBe("existing output");
  });

  it("renders contiguous clips and returns the measured duration within the rounding tolerance", async () => {
    addClip(media, 0, 1, 0);
    addClip(media, 1, 2, 1.01);
    setAudio(media, 0, 2.02);
    const result = await renderFinal(get(), output);
    const actual = execFileSync("ffprobe", [
      "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration",
      "-of", "csv=p=0", output,
    ], { encoding: "utf8" });
    expect(result.durationS).toBe(Number(actual.trim()));
    expect(result.durationS).toBeCloseTo(2, 4);
    expect(result.outputBytes).toBeGreaterThan(0);
  });

  it("rejects an encode with no video frames", async () => {
    addClip(media, 0.005, 0.015, 0);
    setAudio(media, 0, 0.01);
    await expect(renderFinal(get(), output)).rejects.toThrow(/video|empty|no packets|EOF/i);
  });

  it.each([[delayedVideo, media], [media, delayedAudio]])(
    "trims one second relative to the selected streams' origins (%s, %s)",
    async (video, audio) => {
      addClip(video, 0.5, 1.5, 0);
      setAudio(audio, 0.5, 1);
      await renderFinal(get(), output);
      const streams = execFileSync("ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", output,
      ], { encoding: "utf8" });
      expect(JSON.parse(streams).streams).toEqual([
        { codec_type: "video", duration: "1.000000" },
        { codec_type: "audio", duration: "1.000000" },
      ]);
    },
  );

  it("preserves the shorter audio selection for an overlong contiguous edit", async () => {
    addClip(media, 0, 2, 0);
    setAudio(media, 0.5, 1);
    const result = await renderFinal(get(), output);
    expect(result.durationS).toBeCloseTo(1, 1);
  });
});
