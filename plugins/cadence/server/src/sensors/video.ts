/**
 * Video measurement sensors. ffprobe for metadata, ffmpeg for frame extraction.
 */
import { probeStream } from "./stream.js";

export type VideoMetadata = {
  durationS: number;
  fps: number;
  width: number;
  height: number;
  codec: string;
};

export async function getMetadata(videoPath: string): Promise<VideoMetadata> {
  const { stream, durationS } = await probeStream(videoPath, "video");
  const [num, den] = String(stream.r_frame_rate).split("/").map(Number);
  return {
    durationS,
    fps: den ? num / den : num,
    width: stream.width,
    height: stream.height,
    codec: stream.codec_name,
  };
}
