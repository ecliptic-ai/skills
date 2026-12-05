import { execa } from "execa";
import { stat } from "node:fs/promises";

type StreamKind = "audio" | "video";
const lastProbe = new Map<StreamKind, { path: string; stamp: string; result: Awaited<ReturnType<typeof readStream>> }>();

async function fileStamp(path: string): Promise<string | undefined> {
  // Let ffprobe handle URLs, pipes and errors for paths that cannot be statted.
  const info = await stat(path, { bigint: true }).catch(() => undefined);
  if (info?.isFile()) return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

/** Probe the track selected by Cadence's renderer. Container duration can include other tracks. */
export async function probeStream(path: string, kind: StreamKind) {
  const stamp = await fileStamp(path);
  const cached = lastProbe.get(kind);
  if (stamp && cached?.path === path && cached.stamp === stamp) return cached.result;
  const result = await readStream(path, kind);
  if (stamp) {
    if (await fileStamp(path) !== stamp) throw new Error(`The ${kind} file changed while probing ${path}`);
    lastProbe.set(kind, { path, stamp, result });
  }
  return result;
}

async function readStream(path: string, kind: StreamKind) {
  const selector = kind === "video" ? "v:0" : "a:0";
  const probe = await execa("ffprobe", [
    "-v", "error", "-select_streams", selector,
    "-show_entries", "stream=time_base,start_time,duration,width,height,r_frame_rate,codec_name:stream_tags=DURATION:format=duration,nb_streams",
    "-of", "json", path,
  ], { reject: false });
  if (probe.failed) throw new Error(`Cannot probe ${kind} file ${path}: ${probe.stderr || probe.shortMessage}`);
  const { streams, format } = JSON.parse(probe.stdout);
  const stream = streams?.[0];
  if (!stream) throw new Error(`No ${kind} stream in ${path}`);

  const durationS = Number(stream.duration);
  if (Number.isFinite(durationS) && durationS > 0) return { stream, durationS };
  // Matroska's DURATION tag can include the delay before the first packet.
  // Use packet timestamps for those tracks to measure their length.
  const tagged = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(stream.tags?.DURATION ?? "");
  const startsAtZero = Number(stream.start_time) === 0;
  if (tagged && startsAtZero) {
    const seconds = Number(tagged[1]) * 3600 + Number(tagged[2]) * 60 + Number(tagged[3]);
    if (Number.isFinite(seconds) && seconds > 0) return { stream, durationS: seconds };
  }
  if (kind === "audio" && startsAtZero && format?.nb_streams === 1) {
    const seconds = Number(format.duration);
    if (Number.isFinite(seconds) && seconds > 0) return { stream, durationS: seconds };
  }

  // Streaming muxers can omit duration metadata. Scan this track's packet
  // timestamps without decoding or buffering the entire packet list.
  const packets = execa("ffprobe", [
    "-v", "error", "-select_streams", selector,
    "-show_entries", "packet=pts,duration", "-of", "csv=p=0", path,
  ], { buffer: false });
  let firstPts = Infinity;
  let endPts = -Infinity;
  let totalPacketTicks = 0;
  for await (const line of packets) {
    const [pts, duration] = line.split(",");
    const start = Number.parseInt(pts, 10);
    const ticks = Number.parseInt(duration, 10);
    totalPacketTicks += ticks;
    if (!Number.isFinite(start)) continue;
    firstPts = Math.min(firstPts, start);
    endPts = Math.max(endPts, start + (Number.isFinite(ticks) ? ticks : 0));
  }
  await packets;
  // Elementary streams can supply packet lengths without any presentation timestamps.
  const durationTicks = Number.isFinite(firstPts) ? endPts - firstPts : totalPacketTicks;
  const [num, den] = String(stream.time_base).split("/").map(Number);
  const packetDurationS = durationTicks * num / den;
  if (Number.isFinite(packetDurationS) && packetDurationS > 0) return { stream, durationS: packetDurationS };
  throw new Error(`Cannot determine ${kind} stream duration for ${path}`);
}
