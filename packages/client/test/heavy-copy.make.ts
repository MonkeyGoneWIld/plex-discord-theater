// The stream test/heavy-copy.html plays: a film as heavy as Dune's 4K copy and
// laid out like it — 10-bit HEVC at 75 Mbps, a keyframe every second and at each
// change of scene, segments cut at the first past 4 s — cut into pieces by the
// bot's own code. Made once, in about a minute:
//   npx tsx packages/client/test/heavy-copy.make.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { splitSegment } from "../../server/src/services/ffmpeg/split-segment.js";
import { initTracks, mp4Span } from "../../server/src/services/mp4-timestamps.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), ".heavy-stream");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const LENGTH_S = 72;
// The same irregular keyframes each time.
// Dune's own, from 1:18:32, in frames.
const gaps = [24, 24, 18, 24, 24, 24, 24, 8, 24, 24, 16, 24, 24, 24, 5, 24, 24, 24, 24, 24, 24, 24, 24, 24, 2, 24, 24, 5, 24, 24, 24, 6, 24, 24, 9, 24, 24, 20, 24, 24, 11, 24, 24, 22, 24];
const keys: string[] = [];
for (let f = 0, i = 0; f < LENGTH_S * 24; f += gaps[i++ % gaps.length]) keys.push(((f * 1001) / 24000).toFixed(4));
const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24000/1001,noise=alls=22:allf=t,format=yuv420p10le",
  "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", String(LENGTH_S),
  "-c:v", "libx265", "-preset", "ultrafast", "-b:v", "72M", "-maxrate", "85M", "-bufsize", "85M", "-tag:v", "hvc1",
  "-x265-params", "log-level=error:open-gop=0:bframes=4:b-pyramid=1:keyint=250:min-keyint=1:scenecut=0", "-force_key_frames", keys.join(","),
  "-c:a", "aac", "-b:a", "128k", "-output_ts_offset", "10",
  "-f", "hls", "-hls_segment_type", "fmp4", "-hls_time", "3.9375", "-hls_list_size", "0",
  "-hls_fmp4_init_filename", "init.mp4", "-hls_segment_filename", "%05d.m4s",
  "-hls_segment_options", "movflags=+frag_discont+negative_cts_offsets:use_editlist=0", "index.m3u8"], { cwd: dir, stdio: "inherit" });
if (r.status !== 0) { console.error("ffmpeg failed — is it on the PATH?"); process.exit(1); }

const tracks = initTracks(fs.readFileSync(path.join(dir, "init.mp4")));
if (!tracks) throw new Error("its init can't be read");
const out = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-TARGETDURATION:5", "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:VOD", '#EXT-X-MAP:URI="init.mp4"'];
const spans: Array<{ name: string; start: number; bytes: number }> = [];
let end = 0;
for (const name of fs.readdirSync(dir).filter((f) => /^\d{5}\.m4s$/.test(f)).sort()) {
  const data = fs.readFileSync(path.join(dir, name));
  const pieces = splitSegment(data, tracks) ?? [data];
  pieces.forEach((piece, i) => {
    const as = pieces.length > 1 ? name.replace(".m4s", `a${String.fromCharCode(97 + i)}.m4s`) : name;
    fs.writeFileSync(path.join(dir, as), piece);
    const span = mp4Span(tracks, piece)!;
    spans.push({ name: as, start: span.start, bytes: piece.length });
    end = span.end;
  });
  if (pieces.length > 1) fs.rmSync(path.join(dir, name));
}
spans.forEach((s, i) => out.push(`#EXTINF:${((spans[i + 1]?.start ?? end) - s.start).toFixed(5)},`, `${s.name}?n=${s.bytes}`));
out.push("#EXT-X-ENDLIST");
fs.writeFileSync(path.join(dir, "index.m3u8"), out.join("\n") + "\n");
console.log(`${spans.length} pieces, ${(spans.reduce((n, s) => n + s.bytes, 0) / 1e6).toFixed(0)} MB, ${(end - spans[0].start).toFixed(1)} s`);
