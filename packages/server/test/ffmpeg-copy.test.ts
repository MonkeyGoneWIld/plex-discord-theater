/**
 * The ffmpeg engine's copies (PLAYBACK_ENGINE=ffmpeg), through the routes as a
 * player sees them: real ffmpeg, films made for the test, and a fake Plex that
 * records everything it is asked — so a copy can be shown never to ask Plex to
 * transcode anything, and what ffmpeg can't copy yet to go to Plex as before.
 * Its re-encodes too, a PGS subtitle burned in among them: one written here,
 * a white box, looked for in the picture where it should and shouldn't be.
 * And text subtitles read out of the file by ffmpeg rather than by Plex, what
 * Plex is told plays (ffmpeg/plex-report.ts), and what the upload budget is
 * told of each stream (routes/qbt-manager.ts).
 *
 * Skipped where there is no ffmpeg.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { matroskaWithSubtitles } from "./mkv-fixture.js";
import type { PgsSource } from "../src/services/ffmpeg/picture-subtitles.js";

if (spawnSync("ffmpeg", ["-hide_banner", "-version"]).status !== 0) {
  console.log("ffmpeg-copy: skipped, no ffmpeg on PATH");
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpeg-copy-"));
process.env.THUMB_CACHE_DIR = tmp;
process.env.PLEX_TOKEN = "test-token";
process.env.LOG_TO_FILE = "0";
process.env.DIRECT_STREAM = "1";
process.env.SUBTITLE_PREFETCH = "0";
process.env.PLAYBACK_ENGINE = "ffmpeg";
// Small, so the pause ahead of the watcher shows inside a 60 s film: it
// stops past 36 s and carries on once the watcher is within 18 s of that.
// Unset, runs go on to the end of the film: checked on its own below.
process.env.FFMPEG_LOOKAHEAD = "36";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Films ────────────────────────────────────────────────────────

/** 60 s at 640×360, a keyframe every 2 s, with the audio given, in H.264 or HEVC. */
function film(name: string, audio: string[], video = "libx264"): string {
  const file = path.join(tmp, name);
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "60", "-map", "0:v", "-map", "1:a", "-c:v", video, "-preset", "ultrafast", "-g", "48",
    ...(video === "libx265" ? ["-x265-params", "log-level=none"] : []),
    "-pix_fmt", "yuv420p", ...audio, file]);
  if (r.status !== 0) throw new Error(`couldn't make ${name}: ${r.stderr}`);
  return file;
}
const AAC_FILM = film("aac.mkv", ["-c:a", "aac", "-ac", "2"]);
const AC3_FILM = film("ac3.mkv", ["-c:a", "ac3", "-ac", "6"]);
const HEVC_FILM = film("hevc.mkv", ["-c:a", "aac", "-ac", "2"], "libx265");
/** AC3, a keyframe every 4 s, and B-frames: ffmpeg's seek to 32 s lands on the one at 28. */
const LATE_SOUND_FILM = film("late-sound.mkv", ["-bf", "2", "-g", "96", "-keyint_min", "96", "-sc_threshold", "0",
  "-c:a", "ac3", "-ac", "6"]);
/** A keyframe at 0 and 30 s only, as ratingKey 20578 opened on 4 November: in AAC (MPEG-TS), and Opus (fMP4). */
const SPARSE_FILM = film("sparse.mkv", ["-bf", "2", "-g", "720", "-keyint_min", "720", "-sc_threshold", "0",
  "-c:a", "aac", "-ac", "2"]);
const SPARSE_OPUS_FILM = film("sparse-opus.mkv", ["-bf", "2", "-g", "720", "-keyint_min", "720", "-sc_threshold", "0",
  "-c:a", "libopus", "-b:a", "96k"]);

/**
 * A PGS subtitle (.sup) of white boxes: each shown from `from` to `to`
 * seconds at [x, y, w, h] on a W×H canvas — an epoch-start display set, and
 * an empty one to clear it, as a Blu-ray's are.
 */
function pgs(W: number, H: number, shown: Array<{ from: number; to: number; box: [number, number, number, number] }>): Buffer {
  const out: Buffer[] = [];
  const seg = (pts: number, type: number, body: number[]) => {
    const head = Buffer.alloc(13);
    head.write("PG", 0, "latin1");
    head.writeUInt32BE(Math.round(pts * 90_000), 2);
    head.writeUInt32BE(0, 6);
    head.writeUInt8(type, 10);
    head.writeUInt16BE(body.length, 11);
    out.push(head, Buffer.from(body));
  };
  const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
  shown.forEach(({ from, to, box: [x, y, w, h] }, n) => {
    const window = [1, 0, ...u16(x), ...u16(y), ...u16(w), ...u16(h)];
    seg(from, 0x16, [...u16(W), ...u16(H), 0x10, ...u16(n * 2), 0x80, 0, 0, 1, ...u16(0), 0, 0, ...u16(x), ...u16(y)]);
    seg(from, 0x17, window);
    seg(from, 0x14, [0, 0, 1, 235, 128, 128, 255]);
    // Each line: w pixels of colour 1, then the end of the line.
    const rle: number[] = [];
    for (let i = 0; i < h; i++) rle.push(0, 0xc0 | ((w >> 8) & 0x3f), w & 0xff, 1, 0, 0);
    const len = rle.length + 4;
    seg(from, 0x15, [...u16(0), 0, 0xc0, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff, ...u16(w), ...u16(h), ...rle]);
    seg(from, 0x80, []);
    seg(to, 0x16, [...u16(W), ...u16(H), 0x10, ...u16(n * 2 + 1), 0, 0, 0, 0]);
    seg(to, 0x17, window);
    seg(to, 0x80, []);
  });
  return Buffer.concat(out);
}
const BOX: [number, number, number, number] = [220, 280, 200, 40];
const SUP = path.join(tmp, "boxes.sup");
fs.writeFileSync(SUP, pgs(640, 360, [{ from: 0.5, to: 5, box: BOX }, { from: 32, to: 40, box: BOX }]));
const SRT = "1\n00:00:02,000 --> 00:00:04,500\nHello there\n\n2\n00:00:40,000 --> 00:00:42,000\nHalfway\n";
const ASS = [
  "[Script Info]", "ScriptType: v4.00+", "PlayResX: 640", "PlayResY: 360", "",
  "[V4+ Styles]",
  "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
  "Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1", "",
  "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,0:00:03.00,0:00:05.00,Default,,0,0,0,,Konnichiwa",
  "Dialogue: 0,0:00:41.00,0:00:43.00,Default,,0,0,0,,Mata ne", "",
].join("\n");
fs.writeFileSync(path.join(tmp, "lines.srt"), SRT);
fs.writeFileSync(path.join(tmp, "lines.ass"), ASS);
const TEXT_FILM = path.join(tmp, "text.mkv");
{
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", AAC_FILM,
    "-i", path.join(tmp, "lines.srt"), "-i", path.join(tmp, "lines.ass"),
    "-map", "0", "-map", "1", "-map", "2", "-c", "copy", TEXT_FILM]);
  if (r.status !== 0) throw new Error(`couldn't make text.mkv: ${r.stderr}`);
}
const PGS_FILM = path.join(tmp, "pgs.mkv");
{
  // -copyts: ffmpeg would otherwise start the subtitle's clock at its first picture.
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-copyts", "-i", AAC_FILM, "-i", SUP,
    "-map", "0", "-map", "1", "-c", "copy", PGS_FILM]);
  if (r.status !== 0) throw new Error(`couldn't make pgs.mkv: ${r.stderr}`);
}
/**
 * The film's clock starts at its first packet: since ffmpeg 6, AAC_FILM's
 * sound, 21 ms early for its priming, so each line is that much later on it.
 */
const PGS_START = Number(String(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=start_time", "-of", "csv=p=0",
  PGS_FILM]).stdout).trim()) || 0;
const onClock = (...s: number[]) => s.map((t) => Number((t - PGS_START).toFixed(3)));
/**
 * Closed captions in the picture, as broadcast H.264 carries them (ATSC A/53
 * in each frame's SEI, EIA-608 pop-on): "HI" from 2 to 4 s, "OK" from 6 to
 * 7 s. With the SRT as a track of its own, and AAC_FILM's sound.
 */
const CC_FILM = path.join(tmp, "captions.mkv");
/** Closed captions with not a line in them: every frame carries the caption
 *  channel, all padding, as The Savages' (4129) do. */
const EMPTY_CC_FILM = path.join(tmp, "captions-empty.mkv");
{
  const FPS = 30;
  /** A pair of EIA-608 bytes, each with odd parity. */
  const pair = (...two: number[]) => two.map((b) => {
    let bits = 0;
    for (let v = b; v; v >>= 1) bits += v & 1;
    return b | (bits % 2 === 0 ? 0x80 : 0);
  });
  const RCL = pair(0x14, 0x20), PAC = pair(0x14, 0x70), EOC = pair(0x14, 0x2f), EDM = pair(0x14, 0x2c);
  const text = (s: string) => pair(s.charCodeAt(0), s.charCodeAt(1));
  /** A film whose frames carry these pairs, and padding in all the others. */
  const captionsFilm = (film: string, byFrame: Map<number, number[]>) => {
    const raw = film.replace(/\.mkv$/, ".h264");
    let r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=64x36:rate=${FPS}:duration=60`,
      "-c:v", "libx264", "-preset", "ultrafast", "-bf", "0", "-g", String(FPS), "-f", "h264", raw]);
    if (r.status !== 0) throw new Error(`couldn't make ${path.basename(raw)}: ${r.stderr}`);
    const es = fs.readFileSync(raw);
    const starts: number[] = [];
    for (let i = 0; i + 3 < es.length; i++) {
      if (es[i] === 0 && es[i + 1] === 0 && es[i + 2] === 1) {
        starts.push(i > 0 && es[i - 1] === 0 ? i - 1 : i);
        i += 2;
      }
    }
    // Before each frame's slice, an SEI with that frame's pair (or nothing: 0x80 0x80).
    const out: Buffer[] = [];
    let frame = 0;
    starts.forEach((s, n) => {
      const nal = es.subarray(s, starts[n + 1] ?? es.length);
      const type = nal[nal[2] === 1 ? 3 : 4] & 0x1f;
      if (type === 1 || type === 5) {
        const cc = byFrame.get(frame++) ?? [0x80, 0x80];
        const payload = [0xb5, 0x00, 0x31, ...Buffer.from("GA94"), 0x03, 0xc1, 0xff, 0xfc, cc[0], cc[1], 0xff];
        out.push(Buffer.from([0, 0, 0, 1, 0x06, 0x04, payload.length, ...payload, 0x80]));
      }
      out.push(nal);
    });
    fs.writeFileSync(raw, Buffer.concat(out));
    r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-framerate", String(FPS), "-i", raw, "-i", AAC_FILM,
      "-i", path.join(tmp, "lines.srt"), "-map", "0:v", "-map", "1:a", "-map", "2", "-c", "copy", film]);
    if (r.status !== 0) throw new Error(`couldn't make ${path.basename(film)}: ${r.stderr}`);
  };
  captionsFilm(CC_FILM, new Map<number, number[]>([
    [30, RCL], [31, PAC], [32, text("HI")], [60, EOC], [120, EDM],
    [150, RCL], [151, PAC], [152, text("OK")], [180, EOC], [210, EDM],
  ]));
  captionsFilm(EMPTY_CC_FILM, new Map());
}
/** Black, with the SRT and the ASS in it: what is burned in shows. */
const BLACK_FILM = path.join(tmp, "black.mkv");
{
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=black:s=640x360:r=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-i", path.join(tmp, "lines.srt"), "-i", path.join(tmp, "lines.ass"),
    "-t", "60", "-map", "0:v", "-map", "1:a", "-map", "2", "-map", "3", "-c:v", "libx264", "-preset", "ultrafast", "-g", "48",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", "copy", BLACK_FILM]);
  if (r.status !== 0) throw new Error(`couldn't make black.mkv: ${r.stderr}`);
}
/** A film in a folder of its own, with an English PGS and an English SRT
 *  beside it, and a French SRT that isn't the one asked for. */
const SIDECAR_DIR = path.join(tmp, "Sidecar Film (2001)");
fs.mkdirSync(SIDECAR_DIR);
const SIDECAR_FILM = path.join(SIDECAR_DIR, "Sidecar Film (2001).mkv");
fs.copyFileSync(path.join(tmp, "black.mkv"), SIDECAR_FILM);
fs.copyFileSync(SUP, path.join(SIDECAR_DIR, "Sidecar Film (2001).en.sup"));
fs.writeFileSync(path.join(SIDECAR_DIR, "Sidecar Film (2001).en.srt"), SRT);
fs.writeFileSync(path.join(SIDECAR_DIR, "Sidecar Film (2001).fr.srt"), "1\n00:00:01,000 --> 00:00:02,000\nBonjour\n");
const BROKEN_FILM = path.join(tmp, "broken.mkv");
fs.writeFileSync(BROKEN_FILM, Buffer.alloc(200_000, 7));
/** AV1 with Opus, a keyframe every 2 s: copied only in fragmented MP4. By
 *  the engine's ffmpeg, which has an AV1 encoder where the one on PATH may not. */
const AV1_FILM = path.join(tmp, "av1.mkv");
{
  const r = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "60", "-map", "0:v", "-map", "1:a", "-c:v", "libsvtav1", "-preset", "12", "-g", "48", "-pix_fmt", "yuv420p",
    "-c:a", "libopus", "-b:a", "96k", AV1_FILM]);
  if (r.status !== 0) throw new Error(`couldn't make av1.mkv: ${r.stderr}`);
}
const FLAC_FILM = film("flac.mkv", ["-c:a", "flac", "-ac", "2"]);
const EAC3_FILM = film("eac3.mkv", ["-c:a", "eac3", "-ac", "6", "-b:a", "384k"]);
/** PCM 7.1, standing in for TrueHD and DTS-HD MA 7.1, which no browser plays either. */
const PCM71_FILM = film("pcm71.mkv", ["-c:a", "pcm_s16le", "-ac", "8"]);
const PCM_FILM = film("pcm.mkv", ["-c:a", "pcm_s16le", "-ac", "2"]);
/** HDR10 as x265 makes it: its mastering display (4,000 nits) and light
 *  level (1,608) in SEI, in its frames and in hvcC, as Avengers: Endgame's are. */
const HDR10_FILM = path.join(tmp, "hdr10.mkv");
{
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "20", "-map", "0:v", "-map", "1:a", "-c:v", "libx265", "-preset", "ultrafast", "-g", "48",
    "-x265-params", "log-level=none:hdr10=1:repeat-headers=1:" +
      "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(40000000,50):max-cll=1608,400",
    "-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc",
    "-c:a", "aac", "-ac", "2", HDR10_FILM]);
  if (r.status !== 0) throw new Error(`couldn't make hdr10.mkv: ${r.stderr}`);
}

// ── Plex ─────────────────────────────────────────────────────────

/** ratingKey → the file, and how Plex describes it. */
const titles: Record<string, { file: string; plexPath: string; codec: string; width: number; height: number;
  audio: string; channels: number; audioKbps?: number; hdr?: Record<string, unknown>; slow?: boolean; size?: number;
  subs?: Array<Record<string, unknown>>; in4K?: boolean }> = {
  1: { file: AAC_FILM, plexPath: AAC_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2 },
  2: { file: AC3_FILM, plexPath: AC3_FILM, codec: "h264", width: 640, height: 360, audio: "ac3", channels: 6 },
  // HEVC, for a player nobody has said decodes it.
  3: { file: HEVC_FILM, plexPath: HEVC_FILM, codec: "hevc", width: 640, height: 360, audio: "aac", channels: 2 },
  // 4K: shown at 1080p, which is a re-encode.
  4: { file: AAC_FILM, plexPath: AAC_FILM, codec: "h264", width: 3840, height: 2160, audio: "aac", channels: 2 },
  // Not mounted here: read through Plex's file endpoint.
  5: { file: AAC_FILM, plexPath: "/nowhere/film.mkv", codec: "h264", width: 640, height: 360, audio: "aac", channels: 2 },
  // Not a film at all: ffmpeg fails.
  6: { file: BROKEN_FILM, plexPath: BROKEN_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2 },
  // Dolby Vision profile 5: tone-mapped on OpenCL only, which isn't here.
  7: { file: AAC_FILM, plexPath: AAC_FILM, codec: "hevc", width: 640, height: 360, audio: "aac", channels: 2,
    hdr: { DOVIPresent: true, DOVIProfile: 5, colorTrc: "smpte2084" } },
  // Read through Plex at ten times the speed it plays, as a disk far slower
  // than a real one: so a run's pause can be seen before it reaches the end.
  8: { file: AAC_FILM, plexPath: "/nowhere/slow.mkv", codec: "h264", width: 640, height: 360, audio: "aac", channels: 2,
    slow: true },
  // With the PGS subtitle (stream 21, the file's third) in it, and nothing
  // else: its tracks line up with Plex's, so it is read through the index.
  9: { file: PGS_FILM, plexPath: PGS_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2, subs: [
    { id: 21, streamType: 3, index: 2, codec: "pgs", language: "English", languageCode: "eng" },
  ] },
  // With an SRT and an ASS subtitle in it.
  10: { file: TEXT_FILM, plexPath: TEXT_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2, subs: [
    { id: 31, streamType: 3, index: 2, codec: "srt", language: "English", languageCode: "eng" },
    { id: 32, streamType: 3, index: 3, codec: "ass", language: "Japanese", languageCode: "jpn" },
  ] },
  // Plex has it as AC3 where the file has AAC: replaced since Plex read it,
  // at the same size.
  11: { file: AAC_FILM, plexPath: AAC_FILM, codec: "h264", width: 640, height: 360, audio: "ac3", channels: 6 },
  // And a file whose size isn't what Plex last read.
  12: { file: AAC_FILM, plexPath: AAC_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2,
    size: fs.statSync(AAC_FILM).size + 1 },
  // Black, with its SRT (41) and ASS (42) to burn in.
  13: { file: BLACK_FILM, plexPath: BLACK_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2, subs: [
    { id: 41, streamType: 3, index: 2, codec: "srt", language: "English", languageCode: "eng" },
    { id: 42, streamType: 3, index: 3, codec: "ass", language: "Japanese", languageCode: "jpn" },
  ] },
  // Black, with sidecars: a PGS (51) and an SRT (52), which Plex can't send.
  14: { file: SIDECAR_FILM, plexPath: SIDECAR_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2, subs: [
    { id: 51, streamType: 3, codec: "pgs", key: "/library/streams/51", language: "English", languageCode: "eng", languageTag: "en" },
    { id: 52, streamType: 3, codec: "srt", key: "/library/streams/52", language: "English", languageCode: "eng", languageTag: "en" },
  ] },
  // The text film again, under other stream ids: read ahead, both in one pass.
  15: { file: TEXT_FILM, plexPath: TEXT_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2, subs: [
    { id: 61, streamType: 3, index: 2, codec: "srt", language: "English", languageCode: "eng" },
    { id: 62, streamType: 3, index: 3, codec: "ass", language: "Japanese", languageCode: "jpn" },
  ] },
  16: { file: LATE_SOUND_FILM, plexPath: LATE_SOUND_FILM, codec: "h264", width: 640, height: 360, audio: "ac3", channels: 6 },
  17: { file: AV1_FILM, plexPath: AV1_FILM, codec: "av1", width: 640, height: 360, audio: "opus", channels: 2 },
  18: { file: FLAC_FILM, plexPath: FLAC_FILM, codec: "h264", width: 640, height: 360, audio: "flac", channels: 2 },
  19: { file: EAC3_FILM, plexPath: EAC3_FILM, codec: "h264", width: 640, height: 360, audio: "eac3", channels: 6 },
  // PCM at what Plex says of it: 48 kHz, 16 bits, a channel each.
  20: { file: PCM71_FILM, plexPath: PCM71_FILM, codec: "h264", width: 640, height: 360, audio: "pcm", channels: 8, audioKbps: 6144 },
  21: { file: PCM_FILM, plexPath: PCM_FILM, codec: "h264", width: 640, height: 360, audio: "pcm", channels: 2, audioKbps: 1536 },
  // Closed captions in the picture (81), which Plex lists at the picture's
  // place, and an SRT track (82).
  22: { file: CC_FILM, plexPath: CC_FILM, codec: "h264", width: 64, height: 36, audio: "aac", channels: 2, subs: [
    { id: 81, streamType: 3, index: 0, codec: "eia_608", language: "English", languageCode: "eng" },
    { id: 82, streamType: 3, index: 2, codec: "srt", language: "English", languageCode: "eng" },
  ] },
  23: { file: HDR10_FILM, plexPath: HDR10_FILM, codec: "hevc", width: 640, height: 360, audio: "aac", channels: 2,
    hdr: { bitDepth: 10, colorPrimaries: "bt2020", colorTrc: "smpte2084", colorSpace: "bt2020nc" } },
  // Closed captions with nothing in them (91).
  24: { file: EMPTY_CC_FILM, plexPath: EMPTY_CC_FILM, codec: "h264", width: 64, height: 36, audio: "aac", channels: 2, subs: [
    { id: 91, streamType: 3, index: 0, codec: "eia_608", language: "English", languageCode: "eng" },
  ] },
  25: { file: SPARSE_FILM, plexPath: SPARSE_FILM, codec: "h264", width: 640, height: 360, audio: "aac", channels: 2 },
  26: { file: SPARSE_OPUS_FILM, plexPath: SPARSE_OPUS_FILM, codec: "h264", width: 640, height: 360, audio: "opus", channels: 2 },
};

const asked: string[] = [];
/** What each decision asked of Plex offered to play (X-Plex-Client-Profile-Extra). */
const profiles: string[] = [];
/** Whether Plex's transcoder answers a start, for the checks on what is
 *  said of a stream ffmpeg left to it: otherwise a start fails. */
let plexStarts = false;
/** Timeline reports, as Plex had them. */
const timelines: Array<{ q: Record<string, string>; h: Record<string, string> }> = [];
const plex = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://plex");
  asked.push(url.pathname);
  if (url.pathname === "/:/timeline" && req.method === "POST") {
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (k.startsWith("x-plex-") && k !== "x-plex-token") h[k] = String(v);
    const { "X-Plex-Token": _token, ...q } = Object.fromEntries(url.searchParams);
    timelines.push({ q, h });
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end("{}");
  }
  const send = (body: unknown) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ MediaContainer: body }));
  };
  // Who it is, for the upload budget's snapshot (routes/qbt-manager.ts).
  if (url.pathname === "/") return send({ machineIdentifier: "test-plex" });
  const meta = url.pathname.match(/^\/library\/metadata\/(\d+)$/);
  if (meta && titles[meta[1]]) {
    const t = titles[meta[1]];
    return send({ Metadata: [{
      ratingKey: meta[1], title: `Film ${meta[1]}`, type: "movie", duration: 60_000,
      // A 4K copy of it, which Plex lists first and the activity last.
      Media: [...(t.in4K ? [{ id: 2, container: "mkv", width: 3840, height: 2160, videoCodec: t.codec, bitrate: 50_000,
        Part: [{ id: 9_000 + Number(meta[1]), key: `/library/parts/${meta[1]}/1/file.mkv`, file: t.plexPath,
          size: t.size ?? fs.statSync(t.file).size, Stream: [
            { id: 31, streamType: 1, index: 0, codec: t.codec, bitDepth: 8 },
            { id: 32, streamType: 2, index: 1, codec: t.audio, channels: t.channels, bitrate: 160, selected: true },
          ] }] }] : []), { id: 1, container: "mkv", width: t.width, height: t.height, videoCodec: t.codec, bitrate: 2000,
        Part: [{ id: Number(meta[1]), key: `/library/parts/${meta[1]}/1/file.mkv`, file: t.plexPath,
          size: t.size ?? fs.statSync(t.file).size, Stream: [
            { id: 11, streamType: 1, index: 0, codec: t.codec, bitDepth: 8, ...t.hdr },
            { id: 12, streamType: 2, index: 1, codec: t.audio, channels: t.channels, bitrate: t.audioKbps ?? 160, selected: true },
            // A picture subtitle, which can only be burned in: in film 9, listed
            // only in the rest. And a text one, listed only.
            ...(t.subs ?? [
              { id: 21, streamType: 3, index: 2, codec: "pgs", language: "English", languageCode: "eng" },
              { id: 22, streamType: 3, index: 3, codec: "srt", language: "French", languageCode: "fra" },
            ]),
          ] }] }],
    }] });
  }
  // No previews: none of these films has had Plex's made.
  if (/^\/library\/parts\/\d+\/indexes\/sd$/.test(url.pathname)) return res.writeHead(404).end();
  // The file itself, with byte ranges, as Plex serves it.
  const part = url.pathname.match(/^\/library\/parts\/(\d+)\/1\/file\.mkv$/);
  if (part && titles[part[1]]) {
    const data = fs.readFileSync(titles[part[1]].file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ""));
    const from = range ? Number(range[1]) : 0;
    const to = range && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
    res.writeHead(range ? 206 : 200, {
      "Content-Type": "video/x-matroska", "Accept-Ranges": "bytes", "Content-Length": String(to - from + 1),
      ...(range ? { "Content-Range": `bytes ${from}-${to}/${data.length}` } : {}),
    });
    const body = data.subarray(from, to + 1);
    if (!titles[part[1]].slow) return res.end(body);
    const chunk = Math.ceil(data.length / 60 * 10 / 20); // 10× the film's pace, 20 writes a second
    let sent = 0;
    const timer = setInterval(() => {
      res.write(body.subarray(sent, sent += chunk));
      if (sent >= body.length) { clearInterval(timer); res.end(); }
    }, 50);
    res.on("close", () => clearInterval(timer));
    return;
  }
  // Plex's transcoder isn't really here: a start that reaches it fails, or
  // is answered with a playlist of nothing, re-encoded.
  if (plexStarts && url.pathname === "/video/:/transcode/universal/decision") {
    profiles.push(String(req.headers["x-plex-client-profile-extra"] ?? ""));
    return send({ Metadata: [{ Media: [{ Part: [{ Stream: [{ streamType: 1, codec: "h264", decision: "transcode" }] }] }] }] });
  }
  if (plexStarts && url.pathname === "/video/:/transcode/universal/start.m3u8") {
    res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
    return res.end(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=640x360
session/${crypto.randomUUID()}/base/index.m3u8
`);
  }
  res.writeHead(500).end();
});
await new Promise<void>((r) => plex.listen(0, "127.0.0.1", r));
process.env.PLEX_URL = `http://127.0.0.1:${(plex.address() as AddressInfo).port}`;

// ── The routes ───────────────────────────────────────────────────

const plexRoutes = await import("../src/routes/plex.js");
const { videoSpan } = await import("../src/services/ts-timestamps.js");
plexRoutes.allowStartsWithoutRoom();
const express = (await import("express")).default;
const app = express();
app.use(express.json());
app.use("/api/plex", plexRoutes.default);
const api = http.createServer(app);
await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

const transcodeAsked = () => asked.filter((p) => p.startsWith("/video/:/transcode"));
const variantOf = (master: string) => master.split("\n").find((l) => l && !l.startsWith("#"))!;
const keyOf = (uri: string) => decodeURIComponent(uri).match(/session\/([0-9a-f-]{36})\//)?.[1] ?? null;
const notesOf = (master: string) => Object.fromEntries([...master.matchAll(/DATA-ID="com\.pdt\.(\w+)",VALUE="([^"]*)"/g)]
  .map((m) => [m[1], m[2]]));
function entries(playlist: string): Array<{ duration: number; uri: string }> {
  const out: Array<{ duration: number; uri: string }> = [];
  const lines = playlist.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#EXTINF:([\d.]+),/);
    if (!m) continue;
    let j = i + 1;
    if (lines[j] === "#EXT-X-GAP") continue;
    out.push({ duration: Number(m[1]), uri: lines[j] });
    j++;
  }
  return out;
}
async function master(ratingKey: string, sid: string, query = "") {
  const r = await fetch(`${origin}/api/plex/hls/${ratingKey}/${sid}/master.m3u8${query}`);
  return { status: r.status, text: await r.text() };
}

console.log("\n— what a copy is judged on —");
{
  const { planCopy } = await import("../src/services/ffmpeg/plan.js");
  const version = (video: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
    container: "mkv", width: 1920, height: 1080, partKey: "/library/parts/1/1/file.mkv", file: "/data/media/f.mkv",
    streams: [{ id: 11, streamType: 1, index: 0, codec: "hevc", bitDepth: 10, ...video },
      { id: 12, streamType: 2, index: 1, codec: "eac3", channels: 6, default: true },
      { id: 13, streamType: 2, index: 2, codec: "aac", channels: 2 }],
    ...more,
  });
  const why = (v: ReturnType<typeof version>, hevcOk = true, audioStreamId: number | null = null, hdrOk = true) => {
    const p = planCopy(v, { audioStreamId, hevcOk, hdrOk });
    return p.ok ? "copy" : p.why;
  };
  check("HDR10 HEVC, for a player that decodes it on a screen that shows HDR, is copied as it is",
    why(version({ colorTrc: "smpte2084" })), "copy");
  check("so is Dolby Vision 8.1, whose HDR10 picture is underneath",
    why(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 1 })), "copy");
  {
    const { copyNeeds, copyArgs } = await import("../src/services/ffmpeg/plan.js");
    const labelled = (v: ReturnType<typeof version>, more: Record<string, unknown> = {}) => {
      const p = planCopy(v, { audioStreamId: null, hevcOk: true, hdrOk: false, sdrPeakNits: 300, ...more });
      return p.ok ? [p.sdrPeakNits, p.fmp4] : p.why;
    };
    check("for a screen in SDR, HDR10 HEVC is copied labelled 300 nits for the browser to map, in fMP4, and so are Dolby Vision 8.1 and 7", [
      labelled(version({ colorTrc: "smpte2084" })),
      labelled(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 1 })),
      labelled(version({ DOVIPresent: true, DOVIProfile: 7, colorTrc: "smpte2084" })),
    ], [[300, true], [300, true], [300, true]]);
    check("  but not HLG, which has no peak to label, Dolby Vision 8.4, which is HLG, or HDR10 in AV1", [
      labelled(version({ colorTrc: "arib-std-b67" })),
      labelled(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 4 })),
      labelled(version({ codec: "av1", colorTrc: "smpte2084" }), { av1Ok: true }),
    ], ["HLG for a screen in SDR", "DV P8.4 for a screen in SDR", "HDR10 for a screen in SDR"]);
    const hdr10 = planCopy(version({ colorTrc: "smpte2084" }), { audioStreamId: null, hevcOk: true, hdrOk: false, sdrPeakNits: 300 });
    const args = hdr10.ok ? copyArgs(hdr10, ["-i", "f.mkv"], 0, 60).join(" ") : "";
    check("  needing HEVC in 10 bits, not a screen that shows HDR, its frames' HDR SEI left out",
      [hdr10.ok && copyNeeds(hdr10), args.includes("-c:v copy -tag:v hvc1 -bsf:v filter_units=remove_types=39"),
        args.includes("-hls_segment_type fmp4")], [["hevc", "tenBit"], true, true]);
    const shown = planCopy(version({ colorTrc: "smpte2084" }), { audioStreamId: null, hevcOk: true, hdrOk: true, sdrPeakNits: 300 });
    check("  on a screen that shows HDR, the same stream: labelled for each screen, its init its own (hdr-init.ts)",
      shown.ok && [shown.sdrPeakNits, shown.fmp4, copyArgs(shown, ["-i", "f.mkv"], 0, 60).join(" ") === args], [300, true, true]);
  }
  check("neither is copied for a screen in SDR with FFMPEG_HDR_ON_SDR=server: the server tone-maps them", [
    why(version({ colorTrc: "smpte2084" }), true, null, false),
    why(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 1 }), true, null, false),
  ], ["HDR10 for a screen in SDR", "DV P8.1 for a screen in SDR"]);
  check("SDR is, and Dolby Vision 8.2, SDR underneath", [
    why(version({}), true, null, false),
    why(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 2 }), true, null, false),
  ], ["copy", "copy"]);
  {
    const { copyNeeds } = await import("../src/services/ffmpeg/plan.js");
    const hdrCopy = planCopy(version({ colorTrc: "smpte2084" }), { audioStreamId: null, hevcOk: true, hdrOk: true });
    const sdrCopy = planCopy(version({}), { audioStreamId: null, hevcOk: true, hdrOk: true });
    check("an HDR copy not labelled for each screen needs a screen that shows HDR, an SDR one doesn't; both 10 bits",
      [hdrCopy.ok && copyNeeds(hdrCopy), sdrCopy.ok && copyNeeds(sdrCopy)], [["hevc", "hdr", "tenBit"], ["hevc", "tenBit"]]);
  }
  check("but not profile 5, which has none",
    why(version({ DOVIPresent: true, DOVIProfile: 5 })), "Dolby Vision P5: tone mapping needed");
  check("nor HEVC for a player that can't decode it", why(version({}), false), "HEVC: not decoded by this player");
  check("nor 10-bit H.264", why(version({ codec: "h264" })), "10-bit H.264: not decoded by Discord's player");
  check("nor what MPEG-TS can't carry from an AVI", why(version({}, { container: "avi" })), "AVI container not supported");
  const chosen = planCopy(version({}), { audioStreamId: 13, hevcOk: true });
  check("the track asked for is the one taken, and AAC is copied",
    chosen.ok && [chosen.audio?.id, chosen.audioCopy], [13, true]);
  const dflt = planCopy(version({}), { audioStreamId: null, hevcOk: true });
  check("with none asked for, the file's default, converted", dflt.ok && [dflt.audio?.id, dflt.audioCopy], [12, false]);
  check("a track the file hasn't is no copy", why(version({}), true, 99), "no audio track 99");
  check("nor 1080i H.264, which Chrome can't decode (Cunk on Shakespeare)",
    why(version({ codec: "h264", bitDepth: 8, scanType: "interlaced" })), "Interlaced H.264");
  check("but HEVC marked interlaced is (His Dark Materials)", why(version({ scanType: "interlaced" })), "copy");
  const stereo = planCopy(version({}, { streams: [{ id: 11, streamType: 1, index: 0, codec: "hevc", bitDepth: 10 },
    { id: 12, streamType: 2, index: 1, codec: "ac3", channels: 2, default: true }] }), { audioStreamId: null, hevcOk: true, audioChannels: 6 });
  check("stereo stays stereo when surround becomes 5.1", stereo.ok && stereo.audioOut, { codec: "aac", channels: 2, kbps: 256 });
}

console.log("\n— a copy from the start —");
const sid = crypto.randomUUID();
let firstKey: string | null = null;
{
  asked.length = 0;
  const m = await master("1", sid);
  check("the master playlist comes back", m.status, 200);
  const notes = notesOf(m.text);
  check("made by ffmpeg, the video copied, the AAC copied",
    [notes.engine, notes.video, notes.audio], ["ffmpeg", "copy", "copy"]);
  check("and Plex was never asked to transcode", transcodeAsked(), []);
  const variant = variantOf(m.text);
  firstKey = keyOf(variant);
  check("the player is pointed back here, at a key of the engine's", [variant.startsWith("/api/plex/hls/seg?p="), !!firstKey], [true, true]);

  const playlist = await (await fetch(origin + variant)).text();
  check("the playlist is the measured kind", playlist.includes("#EXT-X-PLAYLIST-TYPE:EVENT"), true);
  check("it starts at the start", /#EXT-X-START:TIME-OFFSET=0\.0\d\d,PRECISE=YES/.test(playlist), true);
  const list = entries(playlist);
  check("with segments listed, their sizes in their URLs", list.length > 0 && list.every((e) => /&n=\d+$/.test(e.uri)), true);
  const first = list[0];
  const res = await fetch(origin + first.uri);
  const bytes = Buffer.from(await res.arrayBuffer());
  check("a segment is served as MPEG-TS", [res.status, res.headers.get("content-type")], [200, "video/MP2T"]);
  check("all of it", bytes.length, Number(first.uri.match(/&n=(\d+)$/)![1]));
  const span = videoSpan(bytes)!;
  check("its timestamps are the film's own plus Plex's 10 s: it opens at 10", Math.abs(span.start - 10) < 0.1, true);
  check("with sound in it", span.audioStart !== null, true);
  const ranged = await fetch(origin + first.uri, { headers: { Range: "bytes=100-199" } });
  check("a byte range of one is served too", [ranged.status, (await ranged.arrayBuffer()).byteLength], [206, 100]);
  const part = await fetch(`${origin}${first.uri}&part=1&parts=2`);
  check("and one of its parts", Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(Math.floor(bytes.length / 2))), true);
  check("still nothing asked of Plex's transcoder", transcodeAsked(), []);
}

{
  const variant = variantOf((await master("1", sid)).text);
  check("asked again without an offset, the running stream is the answer", keyOf(variant), firstKey);
}

console.log("\n— a seek past what is there —");
{
  // Here, before FFMPEG_LOOKAHEAD is unset below and the run from the start goes on to the end:
  // one that has reached it serves the seek from what it made.
  const m = await master("1", sid, "?offset=31");
  const variant = variantOf(m.text);
  const key = keyOf(variant);
  check("an offset starts a run of its own", !!key && key !== firstKey, true);
  const playlist = await (await fetch(origin + variant)).text();
  check("the playlist begins where the player asked", playlist.includes("#EXT-X-START:TIME-OFFSET=31.000,PRECISE=YES"), true);
  if (process.platform === "win32") {
    // Where the run from the start went on to the end: the seek is served from it (see below).
    console.log("  (no SIGSTOP on Windows: the run from the start has reached the end, so it isn't a new run here)");
  } else {
    check("with gaps up to the keyframe before it", /#EXT-X-GAP/.test(playlist), true);
    const first = entries(playlist)[0];
    const bytes = Buffer.from(await (await fetch(origin + first.uri)).arrayBuffer());
    const span = videoSpan(bytes)!;
    check("whose picture opens on the keyframe at 30 s (40 on the copy's clock)", Math.abs(span.start - 40) < 0.1, true);
    // Jellyfin's ffmpeg counted the start twice with -segment_time: 30 s to 64 s here.
    check("and is a segment long, not the stretch since the start", span.end - span.start <= 6, true);
  }
  const old = await fetch(`${origin}/api/plex/hls/seg?p=${encodeURIComponent(`/video/:/transcode/universal/session/${firstKey}/base/index.m3u8`)}`);
  check("the run it replaced is gone (410), not asked of Plex", [old.status, transcodeAsked()], [410, []]);
}

console.log("\n— ahead of the watcher, and no further —");
{
  const slow = crypto.randomUUID();
  const variant = variantOf((await master("8", slow)).text);
  const edge = (text: string) => entries(text).reduce((s, e) => s + e.duration, 0);
  const playlist = async () => (await fetch(origin + variant)).text();
  let now = await playlist();
  for (let i = 0; i < 40 && edge(now) < 32 && !now.includes("#EXT-X-ENDLIST"); i++) {
    await sleep(250);
    now = await playlist();
  }
  if (process.platform === "win32") {
    console.log("  (no SIGSTOP on Windows: the pause isn't checked here)");
  } else {
    await sleep(1500);
    const a = await playlist();
    await sleep(1000);
    const b = await playlist();
    // Stopped once a segment ends past 36 s; the playlist lists up to the one before.
    check("with the watcher at 0 it stops about 36 s in, short of the end",
      [edge(a) >= 32 && edge(a) < 48, edge(b) === edge(a), b.includes("#EXT-X-ENDLIST")], [true, true, false]);
  }
  const ping = await fetch(`${origin}/api/plex/hls/ping/${slow}?time=50000&playing=1`);
  check("a ping is answered without asking Plex", [ping.status, transcodeAsked()], [200, []]);
  let ended = "";
  for (let i = 0; i < 60 && !ended.includes("#EXT-X-ENDLIST"); i++) {
    await sleep(250);
    ended = await playlist();
  }
  check("once the watcher is at 50 s it carries on to the end of the film", ended.includes("#EXT-X-ENDLIST"), true);
  check("which the playlist reaches, at its true length", Math.abs(edge(ended) - 60) < 0.2, true);
  await fetch(`${origin}/api/plex/hls/session/${slow}?reason=test`, { method: "DELETE" });
}

console.log("\n— the whole film, with FFMPEG_LOOKAHEAD unset —");
{
  delete process.env.FFMPEG_LOOKAHEAD;
  const whole = crypto.randomUUID();
  const variant = variantOf((await master("8", whole)).text);
  const edge = (text: string) => entries(text).reduce((s, e) => s + e.duration, 0);
  let now = "";
  for (let i = 0; i < 60 && !now.includes("#EXT-X-ENDLIST"); i++) {
    await sleep(250);
    now = await (await fetch(origin + variant)).text();
  }
  check("with the watcher at 0 it goes on to the end of the film all the same",
    [now.includes("#EXT-X-ENDLIST"), Math.abs(edge(now) - 60) < 0.2], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${whole}?reason=test`, { method: "DELETE" });
  process.env.FFMPEG_LOOKAHEAD = "36";
}

console.log("\n— audio that isn't AAC —");
{
  const m = await master("2", crypto.randomUUID());
  const notes = notesOf(m.text);
  check("is converted, and the player told so", [notes.engine, notes.audio, notes.audioFrom, notes.audioTo],
    ["ffmpeg", "transcode", "AC3 5.1", "AAC 5.1"]);
  const variant = variantOf(m.text);
  const first = entries(await (await fetch(origin + variant)).text())[0];
  const span = videoSpan(Buffer.from(await (await fetch(origin + first.uri)).arrayBuffer()))!;
  check("and is in the segments", span.audioStart !== null, true);
  const seg = path.join(tmp, "surround.ts");
  const list = entries(await (await fetch(origin + variant)).text());
  fs.writeFileSync(seg, Buffer.from(await (await fetch(origin + list[0].uri)).arrayBuffer()));
  const channels = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels",
    "-of", "csv=p=0", seg], { encoding: "utf8" }).stdout.trim().split(/\s+/)[0];
  check("as AAC 5.1 at 448 kbps", [notes.audioKbps, channels], ["448", "6"]);
  process.env.FFMPEG_AUDIO_CHANNELS = "2";
  const stereo = notesOf((await master("2", crypto.randomUUID())).text);
  check("and with FFMPEG_AUDIO_CHANNELS=2, as AAC stereo, as Plex makes it", [stereo.audioTo, stereo.audioKbps], ["AAC Stereo", "256"]);
  delete process.env.FFMPEG_AUDIO_CHANNELS;
  // 1917 on 22 October: its first segment had no sound, and the friend's player failed on the next.
  const late = variantOf((await master("16", crypto.randomUUID(), "?offset=32")).text);
  const opening = entries(await (await fetch(origin + late)).text())[0];
  const at = videoSpan(Buffer.from(await (await fetch(origin + opening.uri)).arrayBuffer()))!;
  check("from a seek that lands a keyframe early, the first segment has sound from its picture on",
    [Math.round((at.start - 10) * 10) / 10, at.audioStart !== null && Math.abs(at.audioStart - at.start) < 0.5], [28, true]);
}

console.log("\n— AV1 and Opus, and FLAC, copied in fragmented MP4 for a player that decodes them —");
{
  const { initTracks, mp4Span } = await import("../src/services/mp4-timestamps.js");
  const none = { hevc: false, av1: false, opus: false, flac: false, ac3: false, eac3: false, hdr: false, av1Encode: false };
  plexRoutes.capsForTests({ ...none, av1: true, opus: true, flac: true });
  const mapOf = (playlist: string) => playlist.match(/^#EXT-X-MAP:URI="([^"]+)"/m)?.[1] ?? null;
  const copied = async (ratingKey: string) => {
    const sid = crypto.randomUUID();
    asked.length = 0;
    const m = await master(ratingKey, sid);
    const variant = variantOf(m.text);
    let playlist = "";
    for (let i = 0; i < 40 && entries(playlist).length === 0; i++) {
      playlist = await (await fetch(origin + variant)).text();
      if (entries(playlist).length === 0) await sleep(250);
    }
    return { sid, notes: notesOf(m.text), playlist };
  };

  const av1 = await copied("17");
  check("AV1 with Opus is copied by ffmpeg, both as they are", [av1.notes.engine, av1.notes.video, av1.notes.audio],
    ["ffmpeg", "copy", "copy"]);
  check("and Plex was never asked to transcode", transcodeAsked(), []);
  check("the stream says it needs AV1 and Opus", plexRoutes.sessionNeeds(av1.sid), ["av1", "opus"]);
  check("its playlist is version 7, with an init segment",
    [av1.playlist.includes("#EXT-X-VERSION:7"), !!mapOf(av1.playlist)], [true, true]);
  const list = entries(av1.playlist);
  check("and fMP4 segments, their sizes in their URLs", list.length > 0 && list.every((e) => /\.m4s/.test(decodeURIComponent(e.uri)) && /&n=\d+$/.test(e.uri)), true);
  const initRes = await fetch(origin + mapOf(av1.playlist)!);
  const init = Buffer.from(await initRes.arrayBuffer());
  check("the init is served as MP4, all of it",
    [initRes.status, initRes.headers.get("content-type"), init.subarray(4, 8).toString("latin1"), init.length],
    [200, "video/mp4", "ftyp", Number(mapOf(av1.playlist)!.match(/&n=(\d+)$/)![1])]);
  const segRes = await fetch(origin + list[0].uri);
  const seg = Buffer.from(await segRes.arrayBuffer());
  check("a segment as MP4, kept by caches like a .ts", [segRes.headers.get("content-type"), segRes.headers.get("cache-control")],
    ["video/mp4", "public, max-age=300, immutable"]);
  const span = mp4Span(initTracks(init), seg);
  check("its timestamps the film's own plus Plex's 10 s: it opens at 10, with sound",
    [!!span && Math.abs(span.start - 10) < 0.1, span?.audioStart !== null && span?.audioStart !== undefined], [true, true]);
  const whole = path.join(tmp, "av1-first.mp4");
  fs.writeFileSync(whole, Buffer.concat([init, seg]));
  const codecs = spawnSync(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", whole],
    { encoding: "utf8" }).stdout.trim().split(/\s+/);
  check("AV1 and Opus in it, as a browser's MSE takes them", codecs, ["av1", "opus"]);
  await fetch(`${origin}/api/plex/hls/session/${av1.sid}?reason=test`, { method: "DELETE" });

  const flac = await copied("18");
  check("H.264 with FLAC: both copied, FLAC needed", [flac.notes.video, flac.notes.audio, plexRoutes.sessionNeeds(flac.sid)],
    ["copy", "copy", ["flac"]]);
  check("in fMP4 too", [!!mapOf(flac.playlist), entries(flac.playlist).every((e) => /\.m4s/.test(decodeURIComponent(e.uri)))],
    [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${flac.sid}?reason=test`, { method: "DELETE" });

  plexRoutes.capsForTests({ ...none, eac3: true });
  const eac3 = await copied("19");
  check("H.264 with EAC3 5.1, for a player that decodes EAC3: both copied, EAC3 needed, in fMP4",
    [eac3.notes.video, eac3.notes.audio, eac3.notes.audioFrom, plexRoutes.sessionNeeds(eac3.sid), !!mapOf(eac3.playlist)],
    ["copy", "copy", "EAC3 5.1", ["eac3"], true]);
  {
    const list = entries(eac3.playlist);
    const init = Buffer.from(await (await fetch(origin + mapOf(eac3.playlist)!)).arrayBuffer());
    const seg = Buffer.from(await (await fetch(origin + list[0].uri)).arrayBuffer());
    const whole = path.join(tmp, "eac3-first.mp4");
    fs.writeFileSync(whole, Buffer.concat([init, seg]));
    const probe = spawnSync(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-select_streams", "a",
      "-show_entries", "stream=codec_name,codec_tag_string,channels", "-of", "csv=p=0", whole], { encoding: "utf8" }).stdout.trim()
      .replace(/,+$/, "");
    check("its sound EAC3 5.1, tagged ec-3 as MSE takes it", probe, "eac3,ec-3,6");
  }
  await fetch(`${origin}/api/plex/hls/session/${eac3.sid}?reason=test`, { method: "DELETE" });
  plexRoutes.capsForTests(none);
  const noEac3 = await copied("19");
  check("for a player that can't, made AAC 5.1, and saying that is why rather than \"Unsupported codec\"",
    [noEac3.notes.video, noEac3.notes.audio, noEac3.notes.audioTo, noEac3.notes.audioReason],
    ["copy", "transcode", "AAC 5.1", "EAC3: not decoded by this player"]);
  await fetch(`${origin}/api/plex/hls/session/${noEac3.sid}?reason=test`, { method: "DELETE" });

  /** The sound of a stream's first segment: codec, MP4 tag, channels. */
  const soundOf = async (c: { playlist: string }, name: string) => {
    const init = Buffer.from(await (await fetch(origin + mapOf(c.playlist)!)).arrayBuffer());
    const seg = Buffer.from(await (await fetch(origin + entries(c.playlist)[0].uri)).arrayBuffer());
    const whole = path.join(tmp, name);
    fs.writeFileSync(whole, Buffer.concat([init, seg]));
    return spawnSync(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-select_streams", "a",
      "-show_entries", "stream=codec_name,codec_tag_string,channels", "-of", "csv=p=0", whole], { encoding: "utf8" }).stdout.trim()
      .replace(/,+$/, "");
  };
  plexRoutes.capsForTests({ ...none, opus: true });
  const opus71 = await copied("20");
  check("7.1 no browser plays, for a player that decodes Opus: the picture copied, the sound Opus 7.1 rather than AAC 5.1, Opus needed, in fMP4",
    [opus71.notes.video, opus71.notes.audio, opus71.notes.audioTo, plexRoutes.sessionNeeds(opus71.sid), !!mapOf(opus71.playlist)],
    ["copy", "transcode", "Opus 7.1", ["opus"], true]);
  check("its sound Opus, all eight channels, as MSE takes it", await soundOf(opus71, "opus71-first.mp4"), "opus,Opus,8");
  await fetch(`${origin}/api/plex/hls/session/${opus71.sid}?reason=test`, { method: "DELETE" });
  plexRoutes.capsForTests(none);
  const aac51 = await copied("20");
  check("for a player that doesn't, AAC 5.1 in MPEG-TS, and whoever decodes Opus given a copy with it",
    [aac51.notes.audioTo, !!mapOf(aac51.playlist), plexRoutes.sessionWithheld(aac51.sid)], ["AAC 5.1", false, ["opus"]]);
  await fetch(`${origin}/api/plex/hls/session/${aac51.sid}?reason=test`, { method: "DELETE" });
  plexRoutes.capsForTests({ ...none, flac: true });
  const pcm = await copied("21");
  check("PCM stereo, for a player that decodes FLAC: made FLAC, the same sound, FLAC needed, in fMP4",
    [pcm.notes.video, pcm.notes.audio, pcm.notes.audioTo, plexRoutes.sessionNeeds(pcm.sid), !!mapOf(pcm.playlist)],
    ["copy", "transcode", "FLAC Stereo", ["flac"], true]);
  check("its sound FLAC, stereo, as MSE takes it", await soundOf(pcm, "pcm-first.mp4"), "flac,fLaC,2");
  await fetch(`${origin}/api/plex/hls/session/${pcm.sid}?reason=test`, { method: "DELETE" });

  const held = await copied("17");
  check("for a player that decodes neither, AV1 is re-encoded and Opus made AAC, in MPEG-TS",
    [held.notes.video, held.notes.audio, !!mapOf(held.playlist)], ["transcode", "transcode", false]);
  check("what it couldn't have said, so whoever can is given the copy",
    [plexRoutes.sessionWithheld(held.sid), plexRoutes.sessionNeeds(held.sid)], [["av1", "opus"], []]);
  await fetch(`${origin}/api/plex/hls/session/${held.sid}?reason=test`, { method: "DELETE" });

  // With Plex making the streams, nothing of an AV1 file is made here, and
  // Plex is offered H.264 alone for it: its re-encode of The 'Burbs to HEVC
  // on 28 October was flickering purple boxes. Nothing here needs ffmpeg, a
  // GPU or the media mounted.
  process.env.PLAYBACK_ENGINE = "plex";
  plexRoutes.capsForTests({ ...none, av1: true, opus: true, hevc: true });
  asked.length = 0;
  profiles.length = 0;
  plexStarts = true;
  const plexMade = crypto.randomUUID();
  const plexAv1 = await master("17", plexMade);
  plexStarts = false;
  check("with Plex making the streams, an AV1 file is Plex's, even for a player that decodes AV1 and HEVC",
    [plexAv1.text.includes("com.pdt.engine"), transcodeAsked().includes("/video/:/transcode/universal/decision")], [false, true]);
  // Every decision asked for it: the copy first asked for, and Plex's
  // re-encode after.
  check("  and Plex is offered H.264 alone for it",
    [...new Set(profiles.map((p) => p.match(/videoCodec=([a-z0-9,]+)/)?.[1]))], ["h264"]);
  await fetch(`${origin}/api/plex/hls/session/${plexMade}?reason=test`, { method: "DELETE" });
  // And for a subtitle it burns in: Plex's HEVC with a PGS laid over on the
  // GPU was a black picture (Avengers: Endgame, 28 October).
  profiles.length = 0;
  plexStarts = true;
  const plexBurned = crypto.randomUUID();
  await master("9", plexBurned, "?subtitles=burn&subtitleStreamID=21");
  const burnedProfiles = profiles.splice(0);
  const plexPlain = crypto.randomUUID();
  await master("9", plexPlain);
  plexStarts = false;
  check("  as it is for a subtitle burned in, where the same film without one is offered HEVC",
    [[...new Set(burnedProfiles.map((p) => p.match(/videoCodec=([a-z0-9,]+)/)?.[1]))], profiles.length > 0 && profiles.every((p) => /videoCodec=hevc/.test(p))],
    [["h264"], true]);
  for (const id of [plexBurned, plexPlain]) await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  // Its details were read with Plex making the streams, its PGS track one
  // Plex burns in. With ffmpeg making them again, they are read again rather
  // than answered from what was saved: Avengers: Endgame's, saved while bot 2
  // ran the Plex engine on 28 October, had its PGS burned in on ffmpeg.
  type Pgs = { versions: Array<{ subtitleTracks: Array<{ id: number; external?: boolean; picture?: boolean }> }> };
  const pgsOf = (meta: unknown) => {
    const t = (meta as Pgs | null)?.versions[0].subtitleTracks.find((s) => s.id === 21);
    return [t?.external, t?.picture];
  };
  const plexSaved = await plexRoutes.buildMeta("9");
  check("  its details, read with Plex making the streams, leave its PGS to Plex to burn in", pgsOf(plexSaved), [false, undefined]);
  process.env.PLAYBACK_ENGINE = "ffmpeg";
  check("  and with ffmpeg making them, the player draws it, though they were in memory", pgsOf(await plexRoutes.buildMeta("9")), [true, true]);
  const { writeDetailCache } = await import("../src/services/detail-cache.js");
  plexRoutes.invalidateTitleDetailCaches("9");
  writeDetailCache("meta", "9", plexSaved);
  check("  and when they were saved on disk only, as after a redeploy", pgsOf(await plexRoutes.buildMeta("9")), [true, true]);
  plexRoutes.capsForTests(none);
}

console.log("\n— HDR10 labelled for each screen: one stream for screens in SDR and HDR —");
{
  const { hdrOnSdrNits } = await import("../src/services/ffmpeg/config.js");
  const { labelInitForSdr } = await import("../src/services/ffmpeg/hdr-init.js");
  const nits = (on: string | undefined, n: string | undefined) => {
    if (on === undefined) delete process.env.FFMPEG_HDR_ON_SDR; else process.env.FFMPEG_HDR_ON_SDR = on;
    if (n === undefined) delete process.env.FFMPEG_HDR_ON_SDR_NITS; else process.env.FFMPEG_HDR_ON_SDR_NITS = n;
    const got = hdrOnSdrNits();
    delete process.env.FFMPEG_HDR_ON_SDR;
    delete process.env.FFMPEG_HDR_ON_SDR_NITS;
    return got;
  };
  check("labelled 200 nits unless FFMPEG_HDR_ON_SDR_NITS says, 100 to 1,000; FFMPEG_HDR_ON_SDR=server for the server's tone map",
    [nits(undefined, undefined), nits("browser", "600"), nits(undefined, "5000"), nits(undefined, "50"), nits(undefined, "x"), nits("server", "600")],
    [200, 600, 1000, 100, 200, null]);

  const none = { hevc: false, av1: false, opus: false, flac: false, ac3: false, eac3: false, hdr: false, tenBit: false, av1Encode: false };
  const mapOf = (playlist: string) => playlist.match(/^#EXT-X-MAP:URI="([^"]+)"/m)?.[1] ?? null;
  const copied = async (ratingKey: string) => {
    const sid = crypto.randomUUID();
    const m = await master(ratingKey, sid);
    const variant = variantOf(m.text);
    let playlist = "";
    for (let i = 0; i < 40 && entries(playlist).length === 0; i++) {
      playlist = await (await fetch(origin + variant)).text();
      if (entries(playlist).length === 0) await sleep(250);
    }
    return { sid, notes: notesOf(m.text), playlist };
  };
  /** Every peak the stream and its first frames say, from mdcv and clli or SEI. */
  const peaks = (file: string) => {
    const out = spawnSync(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_frames",
      "-read_intervals", "%+#5", "-show_entries", "stream_side_data:frame_side_data", "-of", "json", file], { encoding: "utf8" }).stdout;
    return {
      luminance: [...new Set([...out.matchAll(/"max_luminance": "(\d+)\/10000"/g)].map((m) => Number(m[1]) / 10_000))],
      content: [...new Set([...out.matchAll(/"max_content": (\d+)/g)].map((m) => Number(m[1])))],
    };
  };

  plexRoutes.capsForTests({ ...none, hevc: true, tenBit: true });
  const sdr = await copied("23");
  check("for a player that decodes HEVC on a screen in SDR, the HEVC is copied as it is, in fMP4, mapped at 200 nits",
    [sdr.notes.video, !!mapOf(sdr.playlist), sdr.notes.range, sdr.notes.perScreen], ["copy", true, "HDR10 (mapped at 200 nits)", "1"]);
  check("  needing HEVC in 10 bits and nothing of the screen: one stream for screens in SDR and HDR",
    [plexRoutes.sessionNeeds(sdr.sid), plexRoutes.sessionWithheld(sdr.sid)], [["hevc", "tenBit"], []]);
  const initRes = await fetch(origin + mapOf(sdr.playlist)!);
  const init = Buffer.from(await initRes.arrayBuffer());
  check("  its init served whole, as labelled", [initRes.status, init.length], [200, Number(mapOf(sdr.playlist)!.match(/&n=(\d+)$/)![1])]);
  const seg = Buffer.from(await (await fetch(origin + entries(sdr.playlist)[0].uri)).arrayBuffer());
  const whole = path.join(tmp, "hdr10-labelled.mp4");
  fs.writeFileSync(whole, Buffer.concat([init, seg]));
  check("  the stream says 200 nits, brightest and mastered, and nothing says the film's 4,000 or 1,608",
    peaks(whole), { luminance: [200], content: [200] });
  // x265's own SEI, beside its HDR SEI, is in the film's hvcC.
  check("  hvcC's SEI left out of the init, which was in the film's",
    [fs.readFileSync(HDR10_FILM).includes("x265 (build"), init.includes("x265 (build")], [true, false]);
  check("  and it decodes", spawnSync("ffmpeg", ["-v", "error", "-i", whole, "-f", "null", "-"]).status, 0);
  const hdrInitRes = await fetch(origin + mapOf(sdr.playlist)! + "&screen=hdr");
  const hdrInit = Buffer.from(await hdrInitRes.arrayBuffer());
  const wholeHdr = path.join(tmp, "hdr10-for-hdr.mp4");
  fs.writeFileSync(wholeHdr, Buffer.concat([hdrInit, seg]));
  check("  asked for a screen in HDR, the same segments with an init of its own saying the film's 4,000 and 1,608",
    [hdrInitRes.status, hdrInit.equals(init), peaks(wholeHdr)], [200, false, { luminance: [4000], content: [1608] }]);
  check("  and that decodes too", spawnSync("ffmpeg", ["-v", "error", "-i", wholeHdr, "-f", "null", "-"]).status, 0);
  check("  asked for a screen in SDR, or by a player that doesn't say, the labelled one",
    [Buffer.from(await (await fetch(origin + mapOf(sdr.playlist)! + "&screen=sdr")).arrayBuffer()).equals(init), init.length > 0], [true, true]);
  check("labelled again it is the same, its boxes replaced rather than added to",
    Buffer.from(labelInitForSdr(init, 200) ?? []).equals(init), true);
  check("and something with no HEVC in it isn't labelled", labelInitForSdr(Buffer.from("not an mp4 at all"), 300), null);
  await fetch(`${origin}/api/plex/hls/session/${sdr.sid}?reason=test`, { method: "DELETE" });

  plexRoutes.capsForTests({ ...none, hevc: true, hdr: true, tenBit: true });
  const hdr = await copied("23");
  check("on a screen that shows HDR it is the same stream, labelled for each screen, needing nothing of the screen",
    [hdr.notes.video, !!mapOf(hdr.playlist), hdr.notes.perScreen, plexRoutes.sessionNeeds(hdr.sid)], ["copy", true, "1", ["hevc", "tenBit"]]);
  await fetch(`${origin}/api/plex/hls/session/${hdr.sid}?reason=test`, { method: "DELETE" });

  process.env.FFMPEG_HDR_ON_SDR = "server";
  plexRoutes.capsForTests({ ...none, hevc: true });
  const sid = crypto.randomUUID();
  asked.length = 0;
  plexStarts = true;
  const server = notesOf((await master("23", sid)).text);
  plexStarts = false;
  // Tone-mapped by tonemapx, which jellyfin-ffmpeg has and this one hasn't:
  // left to Plex, as a re-encode that doesn't start is.
  check("with FFMPEG_HDR_ON_SDR=server, not copied for a screen in SDR but tone-mapped, here by Plex",
    [server.video === "copy", transcodeAsked().includes("/video/:/transcode/universal/decision")], [false, true]);
  await fetch(`${origin}/api/plex/hls/session/${sid}?reason=test`, { method: "DELETE" });
  delete process.env.FFMPEG_HDR_ON_SDR;
  plexRoutes.capsForTests(none);
}

console.log("\n— a file that isn't mounted here —");
{
  asked.length = 0;
  const m = await master("5", crypto.randomUUID());
  check("is still copied by ffmpeg", notesOf(m.text).engine, "ffmpeg");
  check("reading the file through Plex's file endpoint, not its transcoder",
    [asked.includes("/library/parts/5/1/file.mkv"), transcodeAsked()], [true, []]);
}

console.log("\n— what a re-encode is made of —");
{
  const { planEncode, encodeArgs, encodeTargetKbps } = await import("../src/services/ffmpeg/plan.js");
  const version = (video: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
    container: "mkv", width: 1920, height: 1080, partKey: "/library/parts/1/1/file.mkv", file: "/data/media/f.mkv",
    streams: [{ id: 11, streamType: 1, index: 0, codec: "hevc", bitDepth: 10, colorPrimaries: "bt709", colorTrc: "bt709",
      colorSpace: "bt709", colorRange: "tv", ...video },
      { id: 12, streamType: 2, index: 1, codec: "eac3", channels: 6, default: true }],
    ...more,
  });
  const ask = { audioStreamId: null, hevcOk: true, hardware: "qsv" as "qsv" | "software", kbps: 8000, peakKbps: 8000,
    maxWidth: 1920, maxHeight: 1080, keepHdr: true, hdrOk: true };
  const plan = (v: ReturnType<typeof version>, more: Partial<Parameters<typeof planEncode>[1]> = {}) =>
    planEncode(v, { ...ask, ...more });
  const hdr10 = plan(version({ colorPrimaries: "bt2020", colorTrc: "smpte2084", colorSpace: "bt2020nc" }));
  check("HDR10 for an HEVC player on a screen that shows HDR stays HDR, in HEVC Main10",
    hdr10.ok && [hdr10.codec, hdr10.hdrTrc], ["hevc", "smpte2084"]);
  const hdrArgs = hdr10.ok ? encodeArgs(hdr10, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ") : "";
  check("  labelled HDR10 on the output, decoded and scaled on the GPU in 10 bits",
    [hdrArgs.includes("-color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc"),
      hdrArgs.includes("-hwaccel vaapi"), hdrArgs.includes("scale_vaapi=w=1920:h=1080:format=p010"),
      hdrArgs.includes("-c:v hevc_qsv -low_power 1 -profile:v main10")], [true, true, true, true]);
  check("  VBR, never CBR: the peak a little over a target equal to it",
    hdrArgs.includes("-b:v 8000k -maxrate 8001k -bufsize 16002k"), true);
  check("  its target for the upload budget, the video's and the EAC3's as AAC at 256 kbps",
    hdr10.ok && encodeTargetKbps(hdr10), 8256);
  const hlg = plan(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 4, colorTrc: "arib-std-b67" }));
  check("Dolby Vision 8.4 is kept as the HLG underneath", hlg.ok && hlg.hdrTrc, "arib-std-b67");
  const why = (p: ReturnType<typeof plan>) => (p.ok ? "encode" : p.why);
  const tonemapped = (p: ReturnType<typeof plan>) => p.ok && [p.codec, p.hdrTrc, p.tonemap?.via, p.tonemap?.dovi];
  check("HDR10 for an H.264 player is tone-mapped to H.264, on QSV's video engine without OpenCL",
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hevcOk: false })), ["h264", null, "vpp", false]);
  check("  and on OpenCL where it works",
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hevcOk: false, tonemapper: "opencl" })), ["h264", null, "opencl", false]);
  check("for an HEVC player on a screen in SDR, tone-mapped on the GPU into HEVC Main10, SDR", [
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hdrOk: false })),
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hdrOk: false, tonemapper: "opencl" })),
  ], [["hevc", null, "vpp", false], ["hevc", null, "opencl", false]]);
  const sdrScreen = plan(version({ colorPrimaries: "bt2020", colorTrc: "smpte2084", colorSpace: "bt2020nc" }),
    { hdrOk: false, tonemapper: "opencl" });
  const sdrScreenArgs = sdrScreen.ok ? encodeArgs(sdrScreen, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ") : "";
  check("  10 bits from the decoder to the encoder: OpenCL's bt2390 at 0.5, out as P010, labelled BT.709", [
    sdrScreenArgs.includes("-vf scale_vaapi=w=1920:h=1080:format=p010,hwmap=derive_device=opencl:mode=read," +
      "tonemap_opencl=tonemap=bt2390:param=0.5:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=p010," +
      "hwmap=derive_device=vaapi:mode=write:reverse=1,format=vaapi,hwmap=derive_device=qsv,format=qsv"),
    sdrScreenArgs.includes("-c:v hevc_qsv -low_power 1 -profile:v main10"),
    sdrScreenArgs.includes("-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv"),
  ], [true, true, true]);
  // Run 29: tonemap_opencl puts 1.0 in place of a setting it doesn't keep, and
  // mobius at 1.0 turned everything above 203 nits black.
  const { tonemapCurve } = await import("../src/services/ffmpeg/plan.js");
  const curves = ["reinhard", "mobius", "hable", "bt2390", "linear", "gamma", "clip"];
  check("  OpenCL is given a setting only with a curve that keeps it, reinhard's or bt2390's",
    curves.filter((c) => tonemapCurve(c, "opencl").param !== undefined)
      .every((c) => ["reinhard", "bt2390"].includes(tonemapCurve(c, "opencl").algo)), true);
  check("  and never mobius's, while tonemapx, which keeps it, has mobius at 0.5",
    [tonemapCurve("mobius", "opencl").algo, tonemapCurve("mobius", "software")], ["bt2390", { algo: "mobius", param: 0.5 }]);
  const sdrVpp = plan(version({ colorTrc: "smpte2084" }), { hdrOk: false });
  check("  or QSV's video engine's, out as P010",
    sdrVpp.ok && encodeArgs(sdrVpp, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ").includes(
      "hwmap=derive_device=qsv,format=qsv,vpp_qsv=tonemap=1:format=p010"), true);
  check("so is HDR with FFMPEG_HDR_REENCODE=tonemap, on any screen",
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { keepHdr: false })), ["hevc", null, "vpp", false]);
  const labelledHdr = plan(version({ colorPrimaries: "bt2020", colorTrc: "smpte2084", colorSpace: "bt2020nc" }),
    { hdrOk: false, sdrPeakNits: 300, tonemapper: "opencl" });
  check("unless FFMPEG_HDR_ON_SDR is server: then HDR10 for an HEVC player on a screen in SDR stays HDR, labelled 300 nits, in fMP4",
    labelledHdr.ok && [labelledHdr.codec, labelledHdr.hdrTrc, labelledHdr.tonemap, labelledHdr.sdrPeakNits, labelledHdr.fmp4],
    ["hevc", "smpte2084", null, 300, true]);
  const labelledArgs = labelledHdr.ok ? encodeArgs(labelledHdr, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ") : "";
  check("  labelled HDR10 on the output, its HDR SEI left out, nothing tone-mapped",
    [labelledArgs.includes("-color_trc smpte2084"), labelledArgs.includes("-tag:v hvc1 -bsf:v filter_units=remove_types=39"),
      labelledArgs.includes("tonemap"), labelledArgs.includes("-hls_segment_type fmp4")], [true, true, false, true]);
  check("  but tone-mapped as before for an H.264 player, with FFMPEG_HDR_REENCODE=tonemap, and for HLG", [
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hdrOk: false, sdrPeakNits: 300, hevcOk: false })),
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hdrOk: false, sdrPeakNits: 300, keepHdr: false })),
    tonemapped(plan(version({ colorTrc: "arib-std-b67" }), { hdrOk: false, sdrPeakNits: 300 })),
  ], [["h264", null, "vpp", false], ["hevc", null, "vpp", false], ["hevc", null, "vpp", false]]);
  check("  and on a screen that shows HDR, kept unlabelled",
    hdr10.ok && [hdr10.sdrPeakNits, hdr10.fmp4, hdrArgs.includes("-bsf:v")], [null, false, false]);
  const dv82 = plan(version({ DOVIPresent: true, DOVIProfile: 8, DOVIBLCompatID: 2 }), { hdrOk: false });
  check("Dolby Vision 8.2 is re-encoded as the SDR it is underneath, not tone-mapped",
    dv82.ok && [dv82.codec, dv82.hdrTrc, dv82.tonemap], ["hevc", null, null]);
  check("and on the CPU when the GPU doesn't decode it",
    tonemapped(plan(version({ colorTrc: "smpte2084" }), { hevcOk: false, gpuDecode: false })), ["h264", null, "software", false]);
  check("Dolby Vision 5 is tone-mapped with its own metadata, on OpenCL",
    tonemapped(plan(version({ DOVIPresent: true, DOVIProfile: 5 }), { tonemapper: "opencl" })), ["hevc", null, "opencl", true]);
  check("  and left to Plex without it",
    why(plan(version({ DOVIPresent: true, DOVIProfile: 5 }))), "Dolby Vision P5 needs OpenCL tone mapping");
  check("  or decoded on the CPU",
    why(plan(version({ DOVIPresent: true, DOVIProfile: 5 }), { tonemapper: "opencl", gpuDecode: false })),
    "Dolby Vision P5 needs OpenCL tone mapping");
  const p5 = plan(version({ DOVIPresent: true, DOVIProfile: 5, colorPrimaries: "bt2020", colorTrc: "smpte2084", colorSpace: "bt2020nc" }),
    { tonemapper: "opencl" });
  const p5Args = p5.ok ? encodeArgs(p5, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ") : "";
  check("  by Phase 0's chain: OpenCL from VAAPI, its Dolby Vision applied, back to QSV, labelled BT.709", [
    p5Args.includes("-init_hw_device qsv=qs@va -init_hw_device opencl=ocl@va -filter_hw_device qs"),
    p5Args.includes("-vf scale_vaapi=w=1920:h=1080:format=p010,hwmap=derive_device=opencl:mode=read," +
      "tonemap_opencl=tonemap=bt2390:param=0.5:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=p010:apply_dovi=1," +
      "hwmap=derive_device=vaapi:mode=write:reverse=1,format=vaapi,hwmap=derive_device=qsv,format=qsv"),
    p5Args.includes("-c:v hevc_qsv"),
    p5Args.includes("-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv"),
  ], [true, true, true, true]);
  const vpp = plan(version({ colorTrc: "smpte2084" }), { hevcOk: false });
  check("  QSV's video engine after the GPU's scale",
    vpp.ok && encodeArgs(vpp, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ").includes(
      "scale_vaapi=w=1920:h=1080:format=p010,hwmap=derive_device=qsv,format=qsv,vpp_qsv=tonemap=1:format=nv12"), true);
  const soft = plan(version({ colorTrc: "smpte2084" }), { hardware: "software", tonemapAlgo: "mobius" });
  check("  and tonemapx on the CPU, into H.264, by FFMPEG_TONEMAP's curve",
    soft.ok && soft.codec, "h264");
  check("  with mobius at 0.5, as Plex's app for Windows shows HDR on a screen in SDR",
    soft.ok && encodeArgs(soft, ["-i", "f.mkv"], 0, 60, "").join(" ").includes(
      "scale=1920:1080,format=yuv420p10le,tonemapx=tonemap=mobius:param=0.5:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=nv12,format=yuv420p"),
    true);
  const cpu = plan(version({ codec: "h264", bitDepth: 8 }), { hardware: "software" });
  check("on the CPU it is H.264", cpu.ok && cpu.codec, "h264");
  const anamorphic = plan(version({ codec: "mpeg2video", bitDepth: 8, anamorphic: true, pixelAspectRatio: "4:3" },
    { width: 1440, height: 1080 }));
  check("1440×1080 at 4:3 pixels becomes square 1920×1080, decoded on the GPU",
    anamorphic.ok && [anamorphic.width, anamorphic.height, anamorphic.gpuDecode], [1920, 1080, true]);
  check("4K fits 1080p, and the 4 Mbps level 720p",
    [plan(version({}, { width: 3840, height: 2160 })), plan(version({}), { maxWidth: 1280, maxHeight: 720 })]
      .map((p) => p.ok && `${p.width}x${p.height}`), ["1920x1080", "1280x720"]);
  const vc1 = plan(version({ codec: "vc1", bitDepth: 8, scanType: "interlaced", colorPrimaries: undefined,
    colorTrc: undefined, colorSpace: undefined, colorRange: undefined }, { width: 720, height: 480 }));
  check("VC-1 is decoded on the CPU, deinterlaced, its missing labels filled as NTSC's",
    vc1.ok && [vc1.gpuDecode, vc1.interlaced, vc1.color.fill],
    [false, true, "setparams=color_primaries=smpte170m:color_trc=smpte170m:colorspace=smpte170m:range=tv"]);
  const pal = plan(version({ codec: "mpeg2video", bitDepth: 8, frameRate: 25, colorPrimaries: undefined,
    colorTrc: undefined, colorSpace: undefined, colorRange: undefined }, { width: 720, height: 576 }));
  check("a PAL DVD's labels filled by names Jellyfin's ffmpeg 8 knows (no gamma28)", pal.ok && pal.color.fill,
    "setparams=color_primaries=bt470bg:color_trc=bt470bg:colorspace=bt470bg:range=tv");
  check("  and labelled on the output by the encoder's name for it",
    pal.ok && encodeArgs(pal, ["-i", "f.mkv"], 0, 60, "").join(" ").includes("-color_trc gamma28"), true);
  const vc1Args = vc1.ok ? encodeArgs(vc1, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ") : "";
  check("  and handed to the GPU after the CPU's filters, in 8 bits as the film is: HEVC Main",
    [vc1Args.includes(
      "-vf setparams=color_primaries=smpte170m:color_trc=smpte170m:colorspace=smpte170m:range=tv," +
      "bwdif=mode=send_frame,scale=720:480,format=nv12,hwupload=extra_hw_frames=64,format=qsv"),
    vc1Args.includes("-profile:v main ")], [true, true]);
  {
    const ten = plan(version({}));
    const eight = plan(version({ bitDepth: 8, profile: "main" }));
    check("a 10-bit film re-encoded to HEVC is Main10; an 8-bit one Main, as Plex's HEVC is",
      [ten.ok && ten.tenBit, eight.ok && eight.tenBit], [true, false]);
    const dropped = plan(version({}), { tenBitOk: false });
    check("  and for a player that drops frames on 10 bits, Main, in SDR", dropped.ok && [dropped.tenBit, dropped.hdrTrc], [false, null]);
  }

  const subs = (more: Record<string, unknown> = {}) => ({ ...version({ colorTrc: "smpte2084", colorPrimaries: "bt2020", colorSpace: "bt2020nc" }),
    ...more });
  const withSubs = (v: ReturnType<typeof version>) => ({ ...v, streams: [...v.streams,
    { id: 21, streamType: 3, index: 2, codec: "pgs", language: "English" },
    { id: 22, streamType: 3, index: 3, codec: "srt" },
    { id: 23, streamType: 3, codec: "pgs", key: "/library/streams/23" }] });
  const burned = plan(withSubs(subs()), { burn: 21, tonemapper: "opencl" });
  check("a PGS subtitle on HDR10, for an HEVC player, is burned into tone-mapped H.264",
    burned.ok && [burned.codec, burned.hdrTrc, burned.tonemap?.via, burned.burn?.sub.index], ["h264", null, "opencl", 2]);
  const burnArgs = burned.ok ? encodeArgs(burned, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128") : [];
  const graph = burnArgs[burnArgs.indexOf("-filter_complex") + 1] ?? "";
  check("  the picture brought down from OpenCL, the subtitle fitted to the frame, overlaid, and back up to QSV", graph,
    "[0:0]scale_vaapi=w=1920:h=1080:format=p010,hwmap=derive_device=opencl:mode=read," +
    "tonemap_opencl=tonemap=bt2390:param=0.5:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=nv12,hwdownload,format=nv12[pic];" +
    "[0:2]scale=1920:1080:force_original_aspect_ratio=decrease[sub];" +
    "[pic][sub]overlay=x=(main_w-overlay_w)/2:y=(main_h-overlay_h)/2:eof_action=pass,hwupload=extra_hw_frames=64,format=qsv[v]");
  check("  mapped from the graph, with no -vf", [burnArgs.join(" ").includes("-map [v] -map 0:1"), burnArgs.includes("-vf")], [true, false]);
  check("  on a Blu-ray's canvas, given up front", burnArgs.join(" ").includes("-canvas_size 1920x1080 -i f.mkv"), true);
  const sdr = plan(withSubs(version({})), { burn: 21 });
  check("on SDR HEVC, for an HEVC player, H.264 too, from the GPU's scale",
    sdr.ok && [sdr.codec, sdr.tonemap, encodeArgs(sdr, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ")
      .includes("[0:0]scale_vaapi=w=1920:h=1080:format=nv12,hwdownload,format=nv12[pic]")], ["h264", null, true]);
  const dvd = plan(withSubs(version({ codec: "mpeg2video", bitDepth: 8, anamorphic: true, pixelAspectRatio: "32:27" },
    { width: 720, height: 480 })), { burn: 21, hardware: "software" });
  const dvdGraph = dvd.ok ? encodeArgs(dvd, ["-i", "f.mkv"], 0, 60, "").join(" ") : "";
  check("an anamorphic DVD's subtitle is stretched with its picture, on the CPU, on the canvas it comes with",
    [dvd.ok && dvd.burn?.stretch, dvdGraph.includes("[0:2]scale=854:480[sub]"), dvdGraph.includes(",format=yuv420p[v]"),
      dvdGraph.includes("-canvas_size")], [true, true, true, false]);
  check("a text subtitle burned in, with no text of it to draw from, is Plex's",
    why(plan(withSubs(version({})), { burn: 22 })), "a srt subtitle burned in, with no text of it to draw from");
  check("so is a picture subtitle in a file of its own, not found on the mount",
    why(plan(withSubs(version({})), { burn: 23 })), "a picture subtitle beside the film, not found on the mount");

  // NVIDIA's and VAAPI's chains (FFMPEG_HWACCEL=nvenc, vaapi): checked on a
  // real NVENC on 20 October, and VAAPI's are QSV's without the QSV.
  const nv = plan(version({}), { hardware: "nvenc", hevcOk: true });
  const nvArgs = nv.ok ? encodeArgs(nv, ["-i", "f.mkv"], 0, 60, "0").join(" ") : "";
  check("NVENC: decoded and scaled by CUDA, HEVC by its encoder at its middle preset", [
    nvArgs.includes("-init_hw_device cuda=cu:0 -filter_hw_device cu -hwaccel cuda -hwaccel_output_format cuda"),
    nvArgs.includes("-vf scale_cuda=w=1920:h=1080:format=p010"),
    nvArgs.includes("-c:v hevc_nvenc -preset p4 -tune hq -profile:v main10 -rc vbr"),
    nvArgs.includes("-forced-idr 1"),
  ], [true, true, true, true]);
  const nvHdr = plan(version({ colorTrc: "smpte2084" }), { hardware: "nvenc", hevcOk: false, preset: "fast" });
  check("  HDR for an H.264 player brought down and tone-mapped on the CPU, FFMPEG_PRESET=fast as p3",
    nvHdr.ok && [nvHdr.tonemap?.via, encodeArgs(nvHdr, ["-i", "f.mkv"], 0, 60, "0").join(" ").includes(
      "scale_cuda=w=1920:h=1080:format=p010,hwdownload,format=p010le,tonemapx=tonemap=mobius:param=0.5"), nvHdr.preset],
    ["software", true, "p3"]);
  const va = plan(version({ codec: "vc1", bitDepth: 8, colorPrimaries: undefined, colorTrc: undefined, colorSpace: undefined,
    colorRange: undefined }, { width: 1920, height: 1080 }), { hardware: "vaapi", hevcOk: false, lowPower: true });
  const vaArgs = va.ok ? encodeArgs(va, ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ") : "";
  check("VAAPI: what the GPU can't decode uploaded from the CPU, its low-power H.264 encoder, VBR", [
    vaArgs.includes("-init_hw_device vaapi=va:/dev/dri/renderD128 -filter_hw_device va"),
    vaArgs.includes(",format=nv12,hwupload,format=vaapi"),
    vaArgs.includes("-c:v h264_vaapi -low_power 1 -profile:v high -rc_mode VBR"),
    vaArgs.includes("-hwaccel "),
  ], [true, true, true, false]);

  // What a re-encode is made at (sourceMatchedKbps): on 18 October all of it
  // was 12 Mbps.
  const matched = (codec: string, kbps: number, width: number, height: number, more: Record<string, unknown> = {}) => {
    const p = plan(version({ codec, bitDepth: 8, bitrate: kbps }, { width, height }), { kbps: 12000, peakKbps: 20000, hevcOk: false, ...more });
    return p.ok ? [p.kbps, p.peakKbps] : p.why;
  };
  check("Steins;Gate's 3 Mbps HEVC at 1080p is H.264 at 4.8 Mbps, its peak as far above", matched("hevc", 3000, 1920, 1080), [4800, 8000]);
  check("Airplane II's 6.8 Mbps HEVC is H.264 at 10.9 Mbps, under the level's 12", matched("hevc", 6818, 1920, 1080), [10909, 18182]);
  check("  and HEVC at the 1080p floor for an HEVC player", matched("hevc", 3000, 1920, 1080, { hevcOk: true }), [4000, 6667]);
  check("Hell's Kitchen's 673 kbps 320×240 MPEG-4 at the floor for its size", matched("msmpeg4v3", 673, 320, 240), [1500, 2500]);
  check("a 4K 60 Mbps HEVC at 1080p at the level's 12 Mbps", matched("hevc", 60000, 3840, 2160), [12000, 20000]);
  check("and an MPEG-2 DVD at what an H.264 needs of its 6 Mbps", matched("mpeg2video", 6000, 720, 480), [3000, 5000]);
  const surround = plan(version({}), { audioChannels: 6 });
  check("EAC3 5.1 becomes AAC 5.1 at 448 kbps", surround.ok && [surround.audioOut, encodeArgs(surround,
    ["-i", "f.mkv"], 0, 60, "/dev/dri/renderD128").join(" ").includes("-c:a aac -ac 6 -b:a 448k")],
    [{ codec: "aac", channels: 6, kbps: 448 }, true]);
}

/** A playlist's entries once it lists `n`: an encode lists them as it goes. */
async function listed(variant: string, n: number) {
  for (let i = 0; ; i++) {
    const list = entries(await (await fetch(origin + variant)).text());
    if (list.length >= n || i >= 40) return list;
    await sleep(250);
  }
}

/**
 * The first of a run's segments that opens at or after `s` seconds into it.
 * An upstream ffmpeg counts the listed cuts from zero, not from the first
 * packet as Jellyfin's does, so it also cuts at x264's scene-change keyframes:
 * where a burned-in line appears, say. The run's segments are more, not fewer.
 */
function opening(list: Array<{ duration: number; uri: string }>, s: number) {
  let at = 0;
  for (const e of list) {
    if (at > s - 0.1) return e;
    at += e.duration;
  }
  return list[list.length - 1];
}

console.log("\n— a re-encode —");
{
  asked.length = 0;
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const m = await master("3", ids[0]);
  const notes = notesOf(m.text);
  check("HEVC for a player nobody said decodes it is re-encoded by ffmpeg, saying why, and on what",
    [notes.engine, notes.video, notes.reason, notes.encoder],
    ["ffmpeg", "transcode", "HEVC: not decoded by this player", "CPU (x264) · CPU decode"]);
  check("  at what H.264 needs for its 2 Mbps HEVC", notes.kbps, "3200");
  check("  and Plex was never asked to transcode", transcodeAsked(), []);
  // Four segments of 2.97 to 3.01 s: just under 12 by their durations.
  const firstList = entries(await (await fetch(origin + variantOf(m.text))).text());
  check("  its first playlist lists 12 s, not the next segment or two",
    firstList.reduce((s, e) => s + e.duration, 0) >= 11.5, true);
  const list = await listed(variantOf(m.text), 3);
  check("  in 3 s segments", list.slice(0, 3).map((e) => Math.round(e.duration * 10) / 10), [3, 3, 3]);
  const m4 = await master("4", ids[1]);
  check("a 4K file is re-encoded at 1080p", [notesOf(m4.text).engine, /RESOLUTION=1920x1080/.test(m4.text)], ["ffmpeg", true]);
  // Both of the CPU's encode slots, which the seek below needs one of.
  for (const id of ids) await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
}
{
  const m = await master("3", crypto.randomUUID(), "?offset=31");
  const list = await listed(variantOf(m.text), 2);
  const starts: number[] = [];
  for (const e of list.slice(0, 2)) {
    starts.push(Math.round(videoSpan(Buffer.from(await (await fetch(origin + e.uri)).arrayBuffer()))!.start * 10) / 10);
  }
  check("a seek's re-encode opens where it was asked (41 on the clock), its keyframes 3 s on", starts, [41, 44]);
}
{
  process.env.FFMPEG_MAX_ENCODES = "1";
  // The runs above reach the film's end first: an ended run holds no slot.
  await sleep(4000);
  const keep = crypto.randomUUID();
  const first = await master("3", keep);
  asked.length = 0;
  plexStarts = true;
  const onPlex = crypto.randomUUID();
  const second = await master("4", onPlex);
  plexStarts = false;
  await fetch(`${origin}/api/plex/hls/session/${onPlex}?reason=test`, { method: "DELETE" });
  check("with FFMPEG_MAX_ENCODES taken, the next re-encode goes to Plex",
    [notesOf(first.text).engine, transcodeAsked().includes("/video/:/transcode/universal/decision")], ["ffmpeg", true]);
  check("  and nothing of the engine's is handed out for it", second.text.includes("com.pdt.engine"), false);
  check("  Stats for nerds is told why", notesOf(second.text).fallback, "encode slots full (1/1)");
  delete process.env.FFMPEG_MAX_ENCODES;
  await fetch(`${origin}/api/plex/hls/session/${keep}?reason=test`, { method: "DELETE" });
}

console.log("\n— what a run started mid-film skipped, made once it reaches the end —");
{
  // Hot Fuzz on 21 October: resumed 30 minutes in, a seek back started ffmpeg again.
  const engine: { ffmpegBeforeState?: (id: string) => string } = await import("../src/services/ffmpeg/engine.js");
  delete process.env.FFMPEG_LOOKAHEAD;
  for (const [rk, what] of [["1", "a copy"], ["3", "a re-encode"]] as const) {
    const id = crypto.randomUUID();
    const started = variantOf((await master(rk, id, "?offset=31")).text);
    let now = "";
    for (let i = 0; i < 120 && !now.includes("#EXT-X-ENDLIST"); i++) {
      await sleep(250);
      now = await (await fetch(origin + started)).text();
    }
    // A re-encode's waits for an encode slot, looked for every 15 s.
    let state = engine.ffmpegBeforeState?.(id) ?? "none";
    for (let i = 0; i < 160 && (state === "none" || state === "making"); i++) {
      await sleep(250);
      state = engine.ffmpegBeforeState?.(id) ?? "none";
    }
    check(`${what} from 31 s, once at the end of the film, makes the film before it`, state, "made");
    const m = await master(rk, id, "?offset=5");
    const variant = variantOf(m.text);
    const playlist = await (await fetch(origin + variant)).text();
    check("  a seek back to 5 s is served from that: a key of its own, listed whole and ended, no gap",
      [!!keyOf(variant) && keyOf(variant) !== keyOf(started), playlist.includes("#EXT-X-GAP"), playlist.includes("#EXT-X-ENDLIST"),
        playlist.includes("#EXT-X-START:TIME-OFFSET=5.000,PRECISE=YES")], [true, false, true, true]);
    check("  every segment a length above zero", playlist.includes("#EXTINF:-") || playlist.includes("#EXTINF:0.000,"), false);
    const list = entries(playlist);
    const made = list.filter((e) => /\/base\/b\d+\.ts/.test(decodeURIComponent(e.uri))).length;
    check("  what was made before, then the run's own",
      made > 0 && made < list.length && list.every((e, i) => /\/base\/b\d+\.ts/.test(decodeURIComponent(e.uri)) === i < made), true);
    if (made > 0 && made < list.length) {
      const span = async (uri: string) => videoSpan(Buffer.from(await (await fetch(origin + uri)).arrayBuffer()))!;
      const [first, seamA, seamB] = [await span(list[0].uri), await span(list[made - 1].uri), await span(list[made].uri)];
      check("  from the start of the film (10 on the clock) to its end",
        [Math.abs(first.start - 10) < 0.1, Math.abs(list.reduce((s, e) => s + e.duration, 0) - 60) < 0.2], [true, true]);
      // A copy cut by its decode order may hold a frame or two of the run's first.
      const over = Math.round((seamA.end - seamB.start) * 1000) / 1000;
      check("  meeting where the run started: no hole, nothing twice but a frame or two",
        [Math.round(seamB.start * 10) / 10, over >= -0.01 && over <= 0.15 ? "meets" : over], [rk === "1" ? 40 : 41, "meets"]);
    }
    const old = await fetch(`${origin}/api/plex/hls/seg?p=${encodeURIComponent(`/video/:/transcode/universal/session/${keyOf(started)}/base/index.m3u8`)}`);
    check("  the key it was under is gone (410)", old.status, 410);
    await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  }

  // 1917 and Hot Fuzz on 22 October: a seek to before where the stream began
  // asks for a new session (Player.tsx), and the one made whole went unused.
  // The player stops its old session first when nobody else is on it.
  for (const [rk, what, stopFirst] of [["1", "a copy", false], ["3", "a re-encode", false], ["1", "a copy", true]] as const) {
    const was = crypto.randomUUID();
    const started = variantOf((await master(rk, was, "?offset=31")).text);
    let state = engine.ffmpegBeforeState?.(was) ?? "none";
    for (let i = 0; i < 240 && state !== "made" && !state.startsWith("failed"); i++) {
      await sleep(250);
      state = engine.ffmpegBeforeState?.(was) ?? "none";
    }
    if (stopFirst) await fetch(`${origin}/api/plex/hls/session/${was}?reason=test`, { method: "DELETE" });
    plexRoutes.replaceStreamsForTests?.(() => [was]);
    const id = crypto.randomUUID();
    const variant = variantOf((await master(rk, id, "?offset=5")).text);
    plexRoutes.replaceStreamsForTests?.(() => []);
    const playlist = await (await fetch(origin + variant)).text();
    const made = entries(playlist).filter((e) => /\/base\/b\d+\.ts/.test(decodeURIComponent(e.uri))).length;
    check(`${what}${stopFirst ? ", its old session stopped first," : ""} sought back to 5 s under a new session: served from what the old one made`,
      [!!keyOf(variant) && keyOf(variant) !== keyOf(started), playlist.includes("#EXT-X-GAP"), playlist.includes("#EXT-X-ENDLIST"),
        playlist.includes("#EXT-X-START:TIME-OFFSET=5.000,PRECISE=YES"), made > 0, engine.ffmpegBeforeState?.(id)],
      [true, false, true, true, true, "made"]);
    if (!stopFirst) {
      await fetch(`${origin}/api/plex/hls/session/${was}?reason=test`, { method: "DELETE" });
      check("  the old session's stop, after, leaves it be", (await fetch(origin + variant)).status, 200);
    }
    const old = await fetch(`${origin}/api/plex/hls/seg?p=${encodeURIComponent(`/video/:/transcode/universal/session/${keyOf(started)}/base/index.m3u8`)}`);
    check("  the old key is gone (410)", old.status, 410);
    await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  }
  process.env.FFMPEG_LOOKAHEAD = "36";
  {
    // Discord's pop-out reloads the page: its stream is stopped, and asked for
    // again under a new session straight after. One still being made — held
    // FFMPEG_LOOKAHEAD ahead of nobody watching — is taken over, ffmpeg and
    // all: Project Hail Mary's (run 23) began again from nothing.
    const was = crypto.randomUUID();
    const started = variantOf((await master("3", was)).text);
    const had = await listed(started, 3);
    await fetch(`${origin}/api/plex/hls/session/${was}?reason=pop-out`, { method: "DELETE" });
    check("a re-encode still being made, its page popped out: its old key is gone (410)", (await fetch(origin + started)).status, 410);
    plexRoutes.replaceStreamsForTests?.(() => [was]);
    const id = crypto.randomUUID();
    const variant = variantOf((await master("3", id, "?offset=6")).text);
    plexRoutes.replaceStreamsForTests?.(() => []);
    const playlist = await (await fetch(origin + variant)).text();
    check("  the new page's session takes over what it made, from 6 s",
      [!!keyOf(variant) && keyOf(variant) !== keyOf(started), entries(playlist).length >= had.length,
        playlist.includes("#EXT-X-START:TIME-OFFSET=6.000,PRECISE=YES")],
      [true, true, true]);
    await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  }
}

console.log("\n— what is still Plex's —");
for (const [rk, why, said] of [
  ["7", "Dolby Vision profile 5 without OpenCL", "Dolby Vision P5 needs OpenCL tone mapping"],
  ["6", "a file ffmpeg can't read", null],
  ["11", "a file whose tracks aren't what Plex has", "tracks differ from Plex's: stream #1 is aac in the file, ac3 to Plex"],
  ["12", "a file whose size isn't what Plex last read", "the file on disk isn't the one Plex last read"],
] as const) {
  asked.length = 0;
  plexStarts = true;
  const id = crypto.randomUUID();
  const m = await master(rk, id);
  plexStarts = false;
  check(`${why} goes to Plex`, transcodeAsked().includes("/video/:/transcode/universal/decision"), true);
  check(`  and nothing of the engine's is handed out for it`, m.text.includes("com.pdt.engine"), false);
  if (said) check("  Stats for nerds is told why", notesOf(m.text).fallback, said);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
}
{
  process.env.FFMPEG_FALLBACK_TO_PLEX = "off";
  asked.length = 0;
  const m = await master("12", crypto.randomUUID());
  check("with FFMPEG_FALLBACK_TO_PLEX=off it fails to start instead, Plex never asked",
    [m.status, transcodeAsked().includes("/video/:/transcode/universal/decision")], [502, false]);
  delete process.env.FFMPEG_FALLBACK_TO_PLEX;
}
{
  asked.length = 0;
  plexStarts = true;
  const id = crypto.randomUUID();
  const m = await master("1", id, "?subtitles=burn&subtitleStreamID=22");
  plexStarts = false;
  check("a text subtitle burned in whose text can't be had goes to Plex, saying so",
    [transcodeAsked().includes("/video/:/transcode/universal/decision"), notesOf(m.text).fallback],
    [true, "the subtitle's text isn't read out yet"]);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  // Its text is read out meanwhile, for the next start: through Plex here,
  // which the fake refuses. Done before what follows counts Plex's requests.
  const { embeddedSubtitleState } = await import("../src/services/embedded-subtitles.js");
  for (let i = 0; i < 40 && embeddedSubtitleState("22")?.state !== "unreadable"; i++) await sleep(250);
  check("  and its text is read out meanwhile, for the next start", embeddedSubtitleState("22")?.state, "unreadable");
  asked.length = 0;
  process.env.PLAYBACK_ENGINE = "plex";
  await master("1", crypto.randomUUID());
  check("and with PLAYBACK_ENGINE=plex, everything does", transcodeAsked().includes("/video/:/transcode/universal/decision"), true);
  process.env.PLAYBACK_ENGINE = "ffmpeg";
}

console.log("\n— a PGS subtitle burned in —");
/** How bright the picture is where the box goes, 0–255, at the first frame of a segment. */
async function brightness(uri: string) {
  const file = path.join(tmp, `seg-${crypto.randomUUID()}.ts`);
  fs.writeFileSync(file, Buffer.from(await (await fetch(origin + uri)).arrayBuffer()));
  const [x, y, w, h] = BOX;
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-i", file, "-frames:v", "1",
    "-vf", `crop=${w - 40}:${h - 16}:${x + 20}:${y + 8},format=gray`, "-f", "rawvideo", "pipe:1"]);
  const px = r.stdout as Buffer;
  return px.length ? Math.round(px.reduce((a, b) => a + b, 0) / px.length) : -1;
}
{
  asked.length = 0;
  const id = crypto.randomUUID();
  const m = await master("9", id, "?subtitles=burn&subtitleStreamID=21");
  const notes = notesOf(m.text);
  check("is re-encoded by ffmpeg, saying why", [notes.engine, notes.video, notes.reason],
    // Asked for only when the player couldn't draw it.
    ["ffmpeg", "transcode", "Subtitle burn-in (PGS)"]);
  check("  and Plex was never asked to transcode", transcodeAsked(), []);
  const list = await listed(variantOf(m.text), 5);
  const shown = await brightness(opening(list, 3).uri);
  const gone = await brightness(opening(list, 6).uri);
  check(`  the box is in the picture while it is shown (3 s: ${shown}), and gone once it isn't (6 s: ${gone})`,
    [shown > 200, gone >= 0 && gone < 200], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
}
{
  const id = crypto.randomUUID();
  const m = await master("9", id, "?subtitles=burn&subtitleStreamID=21&offset=31");
  const list = await listed(variantOf(m.text), 2);
  const before = await brightness(list[0].uri);
  const after = await brightness(list[1].uri);
  check(`  after a seek to 31 s, on time: not yet at 31 s (${before}), there at 34 s (${after})`,
    [before >= 0 && before < 200, after > 200], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
}

console.log("\n— a PGS subtitle the player draws —");
/** When each display set in a .sup starts, in seconds. */
function supTimes(buf: Buffer): number[] {
  const out: number[] = [];
  for (let at = 0; at + 13 <= buf.length; at += 13 + buf.readUInt16BE(at + 11)) {
    if (buf.toString("latin1", at, at + 2) !== "PG") return [-1];
    if (buf[at + 10] === 0x16) out.push(Math.round(buf.readUInt32BE(at + 2) / 90) / 1000);
  }
  return out;
}
{
  // What the cuts say of how they were made.
  const said: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { said.push(a.join(" ")); log(...a); };
  const meta = await (await fetch(`${origin}/api/plex/meta/9`)).json() as
    { versions?: Array<{ subtitleTracks: Array<{ id: number; external?: boolean; picture?: boolean }> }> };
  const t = meta.versions?.[0].subtitleTracks.find((s) => s.id === 21);
  check("a PGS track is one the player draws, as pictures", [t?.external, t?.picture], [true, true]);
  check("  and isn't read as text", (await fetch(`${origin}/api/plex/subtitles/21?ratingKey=9&mediaIndex=0`)).status, 404);
  type Status = { pieces: Array<{ id: number; fromS: number; bytes: number; done: boolean }>; done: boolean; failed: string | null };
  let status: Status | null = null;
  for (let i = 0; i < 80 && !status?.done && !status?.failed; i++) {
    status = await (await fetch(`${origin}/api/plex/pgs/21?ratingKey=9&mediaIndex=0&at=3`)).json() as Status;
    if (!status.done) await sleep(250);
  }
  check("  cut out of the film whole, from the start for a player near it, then handed out as made",
    [status?.done, status?.failed, status?.pieces.map((p) => [p.id, p.fromS]), typeof status?.v], [true, null, [[1000, 0]], "string"]);
  const whole = Buffer.from(await (await fetch(`${origin}/api/plex/pgs/21/1000?ratingKey=9&mediaIndex=0&from=0`)).arrayBuffer());
  check("  every line on the film's clock", supTimes(whole), onClock(0.5, 5, 32, 40));
  check("  read through the film's index, not by ffmpeg reading the film",
    said.some((l) => l.includes("a picture subtitle cut out of the film for players to draw") && l.includes("by=index")), true);
  const cutPiece = Buffer.from(await (await fetch(`${origin}/api/plex/pgs/21/0?ratingKey=9&mediaIndex=0&from=0`)).arrayBuffer());
  check("  the cut's own piece still there for a player part way through it", cutPiece.equals(whole), true);
  const rest = Buffer.from(await (await fetch(`${origin}/api/plex/pgs/21/0?ratingKey=9&mediaIndex=0&from=100`)).arrayBuffer());
  check("  and read on from where a player left off", [rest.length, rest.equals(whole.subarray(100))], [whole.length - 100, true]);
  check("  kept, for the next to ask", fs.readdirSync(path.join(tmp, "subtitles-pgs")).filter((n) => n.endsWith(".sup")).length, 1);
  const { forgetPgs, pgsArgs, pgsPieceBytesForTests, joinPgsPiecesForTests, reachOf, pgsStatus } =
    await import("../src/services/ffmpeg/picture-subtitles.js");
  forgetPgs();
  const again = await (await fetch(`${origin}/api/plex/pgs/21?ratingKey=9&mediaIndex=0&at=40`)).json() as Status;
  check("  which is the kept one, at once", [again.done, again.pieces.map((p) => p.bytes)], [true, [whole.length]]);
  const kept = await fetch(`${origin}/api/plex/pgs/21/1000?ratingKey=9&mediaIndex=0&from=0&v=${encodeURIComponent(again.v!)}`,
    { headers: { "accept-encoding": "gzip" } });
  const keptBytes = Buffer.from(await kept.arrayBuffer());
  check("  asked for by its v, kept by the browser, and gzipped",
    [kept.headers.get("cache-control"), whole.length <= 1024 || kept.headers.get("content-encoding") === "gzip", keptBytes.equals(whole)],
    ["private, max-age=2592000, immutable", true, true]);
  check("  not without it", (await fetch(`${origin}/api/plex/pgs/21/1000?ratingKey=9&mediaIndex=0&from=0`)).headers.get("cache-control"),
    "no-store");
  // In pieces small enough that each line starts one.
  pgsPieceBytesForTests(1);
  forgetPgs();
  const parts = await (await fetch(`${origin}/api/plex/pgs/21?ratingKey=9&mediaIndex=0&at=33`)).json() as
    Status & { pieces: Array<{ toS: number | null }> };
  // Its lines go up at 0.5 and 32 s, each cleared after (5, 40 s): a piece each, with its clear.
  check("  a made one in pieces, each from a line drawn afresh to the next",
    parts.pieces.map((p) => [p.id, p.fromS, p.toS]), [[1000, 0, ...onClock(32)], [1001, ...onClock(32), null]]);
  const each = await Promise.all(parts.pieces.map(async (p) =>
    Buffer.from(await (await fetch(`${origin}/api/plex/pgs/21/${p.id}?ratingKey=9&mediaIndex=0&from=0`)).arrayBuffer())));
  check("  the pieces are the file, a line each", [Buffer.concat(each).equals(whole), each.map(supTimes)],
    [true, [onClock(0.5, 5), onClock(32, 40)]]);
  pgsPieceBytesForTests(1024 * 1024);
  forgetPgs();
  // Pieces from a place: the rest of the film from it, and the start up to past it.
  let reached: number | null = null;
  const cut = (fromS: number, toS: number | null) => {
    const out = path.join(tmp, `piece-${fromS}-${toS}.sup`);
    const r = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", pgsArgs(["-i", PGS_FILM], 2, fromS, toS, out),
      { maxBuffer: 64 * 1024 * 1024 });
    reached = reachOf(String(r.stderr));
    return r.status === 0 ? supTimes(fs.readFileSync(out)) : [String(r.stderr).trim().slice(-300)];
  };
  check("  a piece from 30 s has what is after it, on the film's clock", cut(30, null), onClock(32, 40));
  check("  and says how far into the film it read: to the end", reached !== null && reached > 40, true);
  check("  one from the start to 35 s, what is before", cut(0, 35), onClock(0.5, 5, 32));
  check("  the two made one, each line once, in order",
    supTimes(joinPgsPiecesForTests([fs.readFileSync(path.join(tmp, "piece-30-null.sup")), fs.readFileSync(path.join(tmp, "piece-0-35.sup"))])),
    onClock(0.5, 5, 32, 40));
  cut(0, null);
  const ffCut = fs.readFileSync(path.join(tmp, "piece-0-null.sup"));
  check("  the index's cut is ffmpeg's, byte for byte", ffCut.equals(whole), true);
  {
    // Ten minutes read at 60 times the film's speed: a skip to 500 s while the
    // cut is near the start stops it where it had read to, cuts from just
    // before 500 s to the end, then fills in between (run 23: Project Hail
    // Mary's skips waited on a cut reading the remux from the start).
    const long = path.join(tmp, "pgs-long.mkv");
    const sup = path.join(tmp, "long.sup");
    fs.writeFileSync(sup, pgs(640, 360, [{ from: 0.5, to: 5, box: BOX }, { from: 300, to: 305, box: BOX }, { from: 590, to: 595, box: BOX }]));
    const made = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-copyts", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=5:duration=600",
      "-i", sup, "-map", "0", "-map", "1", "-c:v", "libx264", "-preset", "ultrafast", "-g", "50", "-c:s", "copy", long]);
    if (made.status !== 0) throw new Error(`couldn't make pgs-long.mkv: ${made.stderr}`);
    forgetPgs();
    const source = async () => ({ kind: "film" as const, input: ["-readrate", "60", "-i", long], index: 1 });
    type Seen = { id: number; fromS: number; toS: number | null; done: boolean; reachedS?: number | null };
    let s = pgsStatus("long-1", source, 0);
    for (let i = 0; i < 40 && !((s.pieces[0] as Seen | undefined)?.reachedS); i++) {
      await sleep(100);
      s = pgsStatus("long-1", source, 0);
    }
    const before = (s.pieces[0] as Seen).reachedS ?? null;
    check("  a cut being read says how far it has got", before !== null && before > 0 && before < 400, true);
    const seen: Seen[][] = [];
    for (let i = 0; i < 300 && !s.done && !s.failed; i++) {
      s = pgsStatus("long-1", source, 500);
      seen.push(s.pieces as Seen[]);
      if (!s.done) await sleep(100);
    }
    const cutPieces = seen.filter((p) => p.length && p[0].id < 1000).pop() ?? [];
    const first = cutPieces[0];
    check("  a skip past it stops it where it had read to",
      [first?.done, first?.toS !== null && first!.toS! < 440], [true, true]);
    check("  and cuts from just before the skip first, then what is left",
      cutPieces.slice(1).map((p) => [p.fromS, p.toS === null ? "end" : "to"]), [[470, "end"], [Math.max(0, first.toS! - 5), "to"]]);
    check("  until it is all there", [s.done, s.failed], [true, null]);
    check("  every line once, in order",
      supTimes(fs.readFileSync(path.join(tmp, "subtitles-pgs", "long-1.sup"))), [0.5, 5, 300, 305, 590, 595]);
    forgetPgs();
  }
  {
    // Read through the film's index, as cutFromIndex does: each display set's
    // block, as a Matroska file has it, made a .sup's.
    const { supOfBlock, compositionsOf, displaySets, pgsIndexOf } = await import("../src/services/ffmpeg/picture-subtitles.js");
    const sup = fs.readFileSync(SUP);
    const sets = displaySets(sup);
    const blocks = sets.map((s) => {
      const parts: Buffer[] = [];
      for (let at = s.at; at < s.end; at += 13 + sup.readUInt16BE(at + 11)) parts.push(sup.subarray(at + 10, at + 13 + sup.readUInt16BE(at + 11)));
      return Buffer.concat(parts);
    });
    // As a film's cut has it: DTS the same as PTS, where pgs() writes 0.
    const asCut = Buffer.from(sup);
    for (let at = 0; at + 13 <= asCut.length; at += 13 + asCut.readUInt16BE(at + 11)) asCut.writeUInt32BE(asCut.readUInt32BE(at + 2), at + 6);
    check("a display set's block is made a .sup's, as ffmpeg cuts a film's",
      Buffer.concat(blocks.map((b, i) => supOfBlock(b, sets[i].pts)!)).equals(asCut), true);
    check("  its composition numbers, one more each set", blocks.map((b) => compositionsOf(b)), [[0, 0], [1, 1], [2, 2], [3, 3]]);
    check("  and a block that isn't whole display sets is none",
      [supOfBlock(blocks[0].subarray(0, blocks[0].length - 3), 0.5), supOfBlock(blocks[0].subarray(3), 0.5),
        supOfBlock(blocks[0].subarray(0, 20), 0.5)], [null, null, null]);
    const streams = [{ id: 21, codec: "pgs", index: 2 }];
    const indexed = await pgsIndexOf(PGS_FILM, PGS_FILM, null, streams, 21, PGS_START);
    check("a PGS track's display sets are where the film's index says, on the film's clock",
      [indexed?.at, (await indexed?.read(0, 4))?.map((b, i) => !!b && Buffer.from(b).equals(blocks[i]))],
      [onClock(0.5, 5, 32, 40), [true, true, true, true]]);
    check("  less a later start, as a cut's clock has it",
      (await pgsIndexOf(PGS_FILM, `${PGS_FILM}#late`, null, streams, 21, 0.5))?.at, [0, 4.5, 31.5, 39.5]);
    check("  lined up with Plex's streams with closed captions among them",
      (await pgsIndexOf(PGS_FILM, `${PGS_FILM}#cc`, null, [{ id: 20, codec: "eia_608", index: 0 }, ...streams], 21, 0))?.at.length, 4);
    check("  and not when Plex lists a subtitle the file doesn't have",
      await pgsIndexOf(PGS_FILM, `${PGS_FILM}#more`, null, [...streams, { id: 22, codec: "srt", index: 3 }], 21, 0), null);
    const packed = path.join(tmp, "pgs-zlib.mkv");
    fs.writeFileSync(packed, matroskaWithSubtitles({ durationS: 60, tracks: [{ codec: "S_HDMV/PGS", zlib: true,
      lines: sets.map((s, i) => ({ start: s.pts, end: sets[i + 1]?.pts ?? s.pts + 1, text: "", bytes: blocks[i] })) }] }));
    const fromPacked = await pgsIndexOf(packed, packed, null, [{ id: 21, codec: "pgs", index: 1 }], 21, 0);
    check("  packed with zlib, as old mkvmerge did: unpacked",
      (await fromPacked?.read(0, 4))?.map((b, i) => !!b && Buffer.from(b).equals(blocks[i])), [true, true, true, true]);

    const settle = async (key: string, source: () => Promise<PgsSource | null>) => {
      let s = pgsStatus(key, source, 0);
      for (let i = 0; i < 100 && !s.done && !s.failed; i++) {
        await sleep(100);
        s = pgsStatus(key, source, 0);
      }
      return s;
    };
    const madeOf = (key: string) => fs.readFileSync(path.join(tmp, "subtitles-pgs", `${key}.sup`));
    forgetPgs();
    const alone = await settle("index-1", async () => ({ kind: "film", input: ["-i", path.join(tmp, "not-there.mkv")], index: 2, indexed }));
    check("a cut through the index alone, ffmpeg never reading the film, is ffmpeg's cut",
      [alone.done, alone.failed, alone.done && madeOf("index-1").equals(ffCut)], [true, null, true]);
    forgetPgs();
    const holed = {
      at: indexed!.at,
      read: async (from: number, to: number) => (await indexed!.read(from, to))?.map((b, k) => from + k === 2 ? null : b) ?? null,
    };
    const missed = await settle("index-2", async () => ({ kind: "film", input: ["-i", PGS_FILM], index: 2, indexed: holed }));
    check("  a display set that isn't where the index says: ffmpeg cuts on from it, every line once",
      [missed.done, missed.failed, missed.done && supTimes(madeOf("index-2")),
        said.some((l) => l.includes("key=index-2") && l.includes("couldn't be read through the film's index")),
        said.some((l) => l.includes("key=index-2") && l.includes("by=index+ffmpeg"))],
      [true, null, onClock(0.5, 5, 32, 40), true, true]);
    forgetPgs();
    const skipped = {
      at: indexed!.at.filter((_, i) => i !== 1),
      read: async (from: number, to: number) => {
        const all = await indexed!.read(0, 4);
        return all && [all[0], all[2], all[3]].slice(from, to);
      },
    };
    const gapped = await settle("index-3", async () => ({ kind: "film", input: ["-i", PGS_FILM], index: 2, indexed: skipped }));
    check("  one the index leaves out: ffmpeg cuts from the last set before it, every line once",
      [gapped.done, gapped.failed, gapped.done && supTimes(madeOf("index-3"))], [true, null, onClock(0.5, 5, 32, 40)]);
    forgetPgs();
  }
  console.log = log;
  {
    // A page looked at has its picture subtitle cut ahead, nobody playing it.
    for (const n of fs.readdirSync(path.join(tmp, "subtitles-pgs"))) fs.rmSync(path.join(tmp, "subtitles-pgs", n), { recursive: true, force: true });
    forgetPgs();
    process.env.SUBTITLE_PREFETCH = "1";
    await fetch(`${origin}/api/plex/subtitles/prefetch`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratingKey: "9", mediaIndex: 0, first: 21, scope: "first" }),
    });
    process.env.SUBTITLE_PREFETCH = "0";
    let made = 0;
    for (let i = 0; i < 80 && made === 0; i++) {
      made = fs.readdirSync(path.join(tmp, "subtitles-pgs")).filter((n) => n.endsWith(".sup")).length;
      if (made === 0) await sleep(250);
    }
    check("a picture subtitle a page would start with is cut ahead, kept for when it plays", made, 1);
  }
  check("a PGS file beside the film is the file it is", await (async () => {
    asked.length = 0;
    let s: Status | null = null;
    for (let i = 0; i < 40 && !s?.done && !s?.failed; i++) {
      s = await (await fetch(`${origin}/api/plex/pgs/51?ratingKey=14&mediaIndex=0&at=0`)).json() as Status;
      if (!s.done) await sleep(100);
    }
    const bytes = Buffer.from(await (await fetch(`${origin}/api/plex/pgs/51/1000?ratingKey=14&mediaIndex=0&from=0`)).arrayBuffer());
    return [s?.done, bytes.equals(fs.readFileSync(SUP)), asked.includes("/library/streams/51")];
  })(), [true, true, false]);
  check("a text subtitle has no pictures to cut", (await fetch(`${origin}/api/plex/pgs/22?ratingKey=1&mediaIndex=0`)).status, 404);
}

console.log("\n— a text subtitle burned in, and one beside the film —");
/** The brightest pixel where a subtitle is drawn, 0–255, at a segment's first frame. */
async function brightest(uri: string, crop = "400:90:120:260") {
  const file = path.join(tmp, `seg-${crypto.randomUUID()}.ts`);
  fs.writeFileSync(file, Buffer.from(await (await fetch(origin + uri)).arrayBuffer()));
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-i", file, "-frames:v", "1",
    "-vf", `crop=${crop},format=gray`, "-f", "rawvideo", "pipe:1"]);
  const px = r.stdout as Buffer;
  return px.length ? px.reduce((a, b) => Math.max(a, b), 0) : -1;
}
{
  // Read out by ffmpeg first, as the player would have.
  for (let i = 0; i < 40; i++) {
    const a = await (await fetch(`${origin}/api/plex/subtitles/41?ratingKey=13&mediaIndex=0`)).json() as { complete?: boolean };
    if (a.complete) break;
    await sleep(250);
  }
  asked.length = 0;
  const id = crypto.randomUUID();
  const m = await master("13", id, "?subtitles=burn&subtitleStreamID=41");
  check("an SRT whose text was read is burned in by ffmpeg, not Plex",
    [notesOf(m.text).engine, notesOf(m.text).video, transcodeAsked()], ["ffmpeg", "transcode", []]);
  const list = await listed(variantOf(m.text), 5);
  // "Hello there" is up from 2 to 4.5 s: on at 3, off at 6.
  const on = await brightest(opening(list, 3).uri);
  const off = await brightest(opening(list, 6).uri);
  check(`  its line is in the picture while it is up (3 s: ${on}), and gone after (6 s: ${off})`, [on > 180, off >= 0 && off < 60], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  const seek = crypto.randomUUID();
  const later = await master("13", seek, "?subtitles=burn&subtitleStreamID=41&offset=38");
  const after = await listed(variantOf(later.text), 2);
  // "Halfway", 40 to 42 s.
  const before = await brightest(after[0].uri);
  const there = await brightest(after[1].uri);
  check(`  after a seek to 38 s, on time: not at 38 s (${before}), there at 41 s (${there})`, [before >= 0 && before < 60, there > 180], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${seek}?reason=test`, { method: "DELETE" });
}
{
  // The ASS, never read: its text comes out of the mkv's index, the first time.
  asked.length = 0;
  const second = crypto.randomUUID();
  const again = await master("13", second, "?subtitles=burn&subtitleStreamID=42");
  check("an ASS never read is burned in by ffmpeg from the mkv's index, Plex never asked",
    [notesOf(again.text).engine, transcodeAsked()], ["ffmpeg", []]);
  const list = await listed(variantOf(again.text), 2);
  // "Konnichiwa", 3 to 5 s.
  const on = await brightest(list[1].uri);
  check(`  drawn by libass (3 s: ${on})`, on > 180, true);
  await fetch(`${origin}/api/plex/hls/session/${second}?reason=test`, { method: "DELETE" });
}
{
  asked.length = 0;
  const id = crypto.randomUUID();
  const m = await master("14", id, "?subtitles=burn&subtitleStreamID=51");
  check("a PGS beside the film is found on the mount and burned in by ffmpeg",
    [notesOf(m.text).engine, transcodeAsked()], ["ffmpeg", []]);
  const list = await listed(variantOf(m.text), 5);
  const shown = await brightness(opening(list, 3).uri);
  const gone = await brightness(opening(list, 6).uri);
  check(`  the box shown at 3 s (${shown}), gone at 6 s (${gone})`, [shown > 200, gone >= 0 && gone < 200], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  const seek = crypto.randomUUID();
  const later = await master("14", seek, "?subtitles=burn&subtitleStreamID=51&offset=31");
  const after = await listed(variantOf(later.text), 2);
  const before = await brightness(after[0].uri);
  const there = await brightness(after[1].uri);
  check(`  on the film's clock after a seek: not at 31 s (${before}), there at 34 s (${there})`,
    [before >= 0 && before < 200, there > 200], [true, true]);
  await fetch(`${origin}/api/plex/hls/session/${seek}?reason=test`, { method: "DELETE" });
}
{
  asked.length = 0;
  const a = await (await fetch(`${origin}/api/plex/subtitles/52?ratingKey=14&mediaIndex=0`)).json() as
    { cues?: Array<{ start: number; text: string }> };
  check("an SRT beside the film is read off the mount, its French neighbour not taken for it",
    [a.cues?.map((c) => [c.start, c.text]), asked.includes("/library/streams/52")], [[[2, "Hello there"], [40, "Halfway"]], false]);
}
{
  // An ASS track's fonts come out of the film under names of their own.
  const { prepareBurn } = await import("../src/services/ffmpeg/burn-files.js");
  const { probe } = await import("../src/services/ffmpeg/probe.js");
  const font = path.join(tmp, "Fake Sans.ttf");
  fs.writeFileSync(font, Buffer.from("not really a font"));
  const withFont = path.join(tmp, "with-font.mkv");
  spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", TEXT_FILM, "-map", "0", "-c", "copy",
    "-attach", font, "-metadata:s:t", "mimetype=font/ttf", "-metadata:s:t", "filename=../../escaped.ttf", withFont]);
  const input = ["-protocol_whitelist", "file", "-i", withFont];
  const made = await prepareBurn("fonts-test", {
    sub: { id: 32, streamType: 3, index: 3, codec: "ass" }, kind: "text", film: withFont, input, probed: await probe(input),
    storedText: () => ASS, indexText: async () => null, sidecarBytes: async () => null, startOf: async () => null,
  });
  check("an ASS track's font comes out of the film beside its text, not where its name points",
    made.ok && [path.basename(made.file), made.fonts && fs.readdirSync(made.fonts), made.fonts &&
      fs.readFileSync(path.join(made.fonts, "0.ttf"), "utf8"), fs.existsSync(path.join(tmp, "..", "escaped.ttf"))],
    ["subtitle.ass", ["0.ttf"], "not really a font", false]);
}

console.log("\n— text subtitles read by ffmpeg, out of the file —");
{
  asked.length = 0;
  type Answer = { cues?: Array<{ start: number; end: number; text: string }>; complete?: boolean };
  const read = async (id: number) => {
    let a: Answer = {};
    for (let i = 0; i < 40 && !a.complete; i++) {
      if (i) await sleep(250);
      a = await (await fetch(`${origin}/api/plex/subtitles/${id}?ratingKey=10&mediaIndex=0`)).json() as Answer;
    }
    return a;
  };
  const srt = await read(31);
  check("an SRT track is read whole", [srt.complete, srt.cues?.map((c) => [c.start, c.end, c.text])],
    [true, [[2, 4.5, "Hello there"], [40, 42, "Halfway"]]]);
  const ass = await read(32);
  check("so is an ASS one", [ass.complete, ass.cues?.map((c) => [c.start, c.end, c.text])],
    [true, [[3, 5, "Konnichiwa"], [41, 43, "Mata ne"]]]);
  check("with nothing asked of Plex's subtitle reader, nor a track selected on the item",
    asked.filter((p) => p.startsWith("/subtitles") || /^\/library\/parts\/\d+$/.test(p)), []);
}

console.log("\n— closed captions, read out of the picture —");
{
  const { subtitleReadArgs } = await import("../src/services/embedded-subtitles.js");
  const { parseSubtitles } = await import("../src/services/subtitles.js");
  const { readIndex, fileRanges, subtitleTrackFor } = await import("../src/services/mkv-subtitles.js");
  type Tracks = { versions?: Array<{ subtitleTracks: Array<{ id: number; external?: boolean; picture?: boolean }> }> };
  const track = async (id: number) => ((await (await fetch(`${origin}/api/plex/meta/22?fresh=1`)).json()) as Tracks)
    .versions?.[0].subtitleTracks.find((t) => t.id === id);
  process.env.PLAYBACK_ENGINE = "plex";
  check("closed captions, with PLAYBACK_ENGINE=plex, are Plex's to burn in", (await track(81))?.external, false);
  process.env.PLAYBACK_ENGINE = "ffmpeg";
  const cc = await track(81);
  check("  and with ffmpeg, drawn by the player as text", [cc?.external, cc?.picture], [true, undefined]);
  type Answer = { cues?: Array<{ start: number; end: number; text: string }>; complete?: boolean };
  let a: Answer = {};
  for (let i = 0; i < 60 && !a.complete; i++) {
    if (i) await sleep(250);
    a = await (await fetch(`${origin}/api/plex/subtitles/81?ratingKey=22&mediaIndex=0`)).json() as Answer;
  }
  check("  read out of the picture by ffmpeg, on the film's clock, where subtitles sit",
    [a.complete, a.cues?.map((c) => [c.start, c.end, c.text]), a.cues?.map((c) => (c as { top?: boolean }).top ?? false)],
    [true, [[2, 4, "HI"], [6, 7, "OK"]], [false, false]]);
  // The Savages' (4129) on 3 November: captions with nothing in them were
  // taken as unreadable, and the player asked Plex to burn them in.
  let empty: Answer & { status?: number } = {};
  for (let i = 0; i < 60 && !empty.complete && empty.status !== 404; i++) {
    if (i) await sleep(250);
    const res = await fetch(`${origin}/api/plex/subtitles/91?ratingKey=24&mediaIndex=0`);
    empty = { ...(res.ok ? await res.json() as Answer : {}), status: res.status };
  }
  check("  with nothing in them, read to the end: a subtitle of no lines, not an unreadable one",
    [empty.status, empty.complete, empty.cues], [200, true, []]);
  const cues =(srt: string) => parseSubtitles(srt)?.cues.map((c) => [c.start, c.end, c.text]) ?? srt.trim().slice(-200);
  const run = (sub: { file: string; startS: number }, from: number) => {
    const r = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", subtitleReadArgs({ ...sub, index: 0, codec: "eia_608" }, from, [], []));
    return r.status === 0 ? String(r.stdout) : String(r.stderr);
  };
  check("  from a place, what is after it", cues(run({ file: CC_FILM, startS: 0 }, 4.5)), [[6, 7, "OK"]]);
  const odd = path.join(tmp, "It's a [Captioned], Film; 1.mkv");
  fs.copyFileSync(CC_FILM, odd);
  check("  out of a file named anything", cues(run({ file: odd, startS: 0 }, 0)), [[2, 4, "HI"], [6, 7, "OK"]]);
  const late = path.join(tmp, "captions-late.mkv");
  spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", CC_FILM, "-c", "copy", "-output_ts_offset", "10", late]);
  check("  and one that starts late, less its start", cues(run({ file: late, startS: 10 }, 0)), [[2, 4, "HI"], [6, 7, "OK"]]);
  const index = await readIndex(fileRanges(CC_FILM));
  const plexStreams = [{ id: 81, codec: "eia_608", index: 0 }, { id: 82, codec: "srt", index: 2 }];
  check("  not a track of the file's: its subtitle tracks still line up with Plex's (173175, 21 October)",
    [index && subtitleTrackFor(index, plexStreams, 82)?.codec, index && subtitleTrackFor(index, plexStreams, 81)],
    ["S_TEXT/UTF8", null]);
}
{
  const { prefetchEmbeddedSubtitles, embeddedSubtitleState } = await import("../src/services/embedded-subtitles.js");
  const said: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { said.push(a.join(" ")); log(...a); };
  const read = (id: number, index: number, codec: string) => ({
    streamId: String(id), ratingKey: "15", mediaIndex: 0, withTrackSelected: <T>(start: () => Promise<T>) => start(),
    fromFile: { file: TEXT_FILM, index, codec },
  });
  prefetchEmbeddedSubtitles([read(61, 2, "srt"), read(62, 3, "ass")]);
  for (let i = 0; i < 40 && !["61", "62"].every((id) => embeddedSubtitleState(id)?.state === "ready"); i++) await sleep(250);
  console.log = log;
  const cues = (id: string) => {
    const st = embeddedSubtitleState(id);
    return st?.state === "ready" ? st.cues.map((c) => c.text) : st?.state ?? null;
  };
  check("two of a film's subtitles read ahead are both read", [cues("61"), cues("62")],
    [["Hello there", "Halfway"], ["Konnichiwa", "Mata ne"]]);
  check("  in one pass of ffmpeg through the film",
    said.filter((l) => l.includes("ffmpeg is reading an embedded subtitle out of the file")).length, 1);
}

console.log("\n— stopping —");
{
  const variant = variantOf((await master("1", sid)).text);
  const first = entries(await (await fetch(origin + variant)).text())[0];
  asked.length = 0;
  const del = await fetch(`${origin}/api/plex/hls/session/${sid}?reason=test`, { method: "DELETE" });
  check("the stream stops without a word to Plex", [del.status, asked], [200, []]);
  check("its playlist is gone", (await fetch(origin + variant)).status, 410);
  check("and its segments", (await fetch(origin + first.uri)).status, 410);
  // Made whole, Before and all, it is kept 15 s for a new session of its driver's (takeOver).
  const filesLeft = () => fs.existsSync(path.join(tmp, "stream-cache", "ffmpeg", sid))
    ? fs.readdirSync(path.join(tmp, "stream-cache", "ffmpeg", sid)) : [];
  let left = filesLeft();
  for (let i = 0; i < 100 && left.length > 0; i++) {
    await sleep(250);
    left = filesLeft();
  }
  check("and so are its files, within 15 s", left, []);
  asked.length = 0;
  await fetch(`${origin}/api/plex/hls/session/${sid}?reason=again`, { method: "DELETE" });
  await fetch(`${origin}/api/plex/hls/ping/${sid}?time=5000`).catch(() => null);
  check("stopped again, or pinged, it is still nothing to tell Plex", asked, []);
}

console.log("\n— Plex's Now Playing —");
{
  const report = await import("../src/services/ffmpeg/plex-report.js");
  const A = crypto.randomUUID();
  const B = crypto.randomUUID();
  let now: Array<{ key: string; sessionId: string; ratingKey: string; positionS: number; state: "playing" | "paused" | "buffering" }> = [];
  report.reportFrom(() => now, plexRoutes.durationFor);
  const at = (ms: number, streams: typeof now) => { now = streams; return report.plexReportTick(1_000_000 + ms); };
  const stream = (sessionId: string, positionS: number, state: "playing" | "paused" | "buffering" = "playing") =>
    [{ key: "room:0:0:1", sessionId, ratingKey: "1", positionS, state }];
  timelines.length = 0;

  await at(0, stream(A, 12.5));
  check("a stream is reported at once", timelines.map((t) => t.q), [{
    ratingKey: "1", key: "/library/metadata/1", state: "playing", time: "12500", duration: "60000",
    identifier: "com.plexapp.plugins.library",
  }]);
  const h = timelines[0]?.h ?? {};
  check("on a player of its own, named for Plex",
    [h["x-plex-client-identifier"], h["x-plex-session-identifier"], h["x-plex-product"], h["x-plex-device-name"]],
    [`plex-discord-theater-${A}`, A, "Plex Discord Theater", "Discord Theater"]);
  await at(1_000, stream(A, 13.5));
  await at(9_000, stream(A, 21.5));
  check("then not again while it plays on as the clock says", timelines.length, 1);
  await at(10_000, stream(A, 22.5));
  check("until ten seconds have gone", timelines.map((t) => [t.q.state, t.q.time]).slice(1), [["playing", "22500"]]);
  await at(11_000, stream(B, 40));
  check("a seek, on its new session, at once and on the same player",
    timelines.slice(2).map((t) => [t.q.state, t.q.time, t.h["x-plex-client-identifier"]]),
    [["playing", "40000", `plex-discord-theater-${A}`]]);
  await at(12_000, stream(B, 41, "paused"));
  await at(13_000, stream(B, 41, "buffering"));
  check("a pause and a wait for somebody's picture, at once",
    timelines.slice(3).map((t) => [t.q.state, t.q.time]), [["paused", "41000"], ["buffering", "41000"]]);
  await at(14_000, []);
  await at(25_000, []);
  check("gone, not stopped yet: a seek's restart is back sooner", timelines.length, 5);
  await at(29_000, []);
  check("gone fifteen seconds, stopped where it was",
    timelines.slice(5).map((t) => [t.q.state, t.q.time, t.h["x-plex-client-identifier"]]),
    [["stopped", "41000", `plex-discord-theater-${A}`]]);

  timelines.length = 0;
  process.env.FFMPEG_REPORT_TO_PLEX = "0";
  await at(40_000, stream(crypto.randomUUID(), 5));
  await at(60_000, []);
  check("FFMPEG_REPORT_TO_PLEX=0 tells Plex nothing", timelines.length, 0);
  delete process.env.FFMPEG_REPORT_TO_PLEX;
}

console.log("\n— Plex's Now Playing, of a film there in 1080p and 4K —");
{
  const report = await import("../src/services/ffmpeg/plex-report.js");
  titles["70"] = { ...titles["1"], in4K: true };
  const streams: Record<string, string> = { "the copy the activity starts on, its 1080p one": "", "the 4K one, picked": "?mediaIndex=0", "the 4K one by its sound, as a new host asks": "?audioStreamID=32" };
  const named: unknown[] = [];
  for (const query of Object.values(streams)) {
    const sid = crypto.randomUUID();
    await master("70", sid, query);
    named.push(await plexRoutes.fileOfSession("70", sid));
    await fetch(`${origin}/api/plex/hls/session/${sid}?reason=test`, { method: "DELETE" });
  }
  check(Object.keys(streams).join("; "), named, [1, 0, 0]);
  const only = crypto.randomUUID();
  await master("1", only);
  check("a film with one file has none to name", await plexRoutes.fileOfSession("1", only), null);
  await fetch(`${origin}/api/plex/hls/session/${only}?reason=test`, { method: "DELETE" });

  const sid = crypto.randomUUID();
  await master("70", sid);
  let now = [{ key: "room:70", sessionId: sid, ratingKey: "70", positionS: 3, state: "playing" as const }];
  report.reportFrom(() => now, plexRoutes.durationFor, plexRoutes.fileOfSession);
  asked.length = timelines.length = 0;
  await report.plexReportTick(9_000_000);
  check("Plex is told the file, then that it plays",
    [asked.filter((a) => /decision|timeline/.test(a)), timelines.map((t) => t.q.state)],
    [["/video/:/transcode/universal/decision", "/:/timeline"], ["playing"]]);
  await fetch(`${origin}/api/plex/hls/session/${sid}?reason=test`, { method: "DELETE" });
  now = [];
  await report.plexReportTick(9_020_000);
  delete titles["70"];
  // Nothing of these left to write to the log, which the next checks count.
  const { stopAllFfmpegSessions } = await import("../src/services/ffmpeg/engine.js");
  stopAllFfmpegSessions("these checks are over");
  await new Promise((r) => setTimeout(r, 1_000));
}

console.log("\n— a render node that wasn't there at startup —");
{
  const { detectHardware, recheckHardware } = await import("../src/services/ffmpeg/config.js");
  // A stand-in for /dev/dri/renderD128: QSV won't encode on it, but that it
  // was looked for again is what this is about.
  const node = path.join(tmp, "renderD128");
  process.env.FFMPEG_HWACCEL_DEVICE = node;
  // Empty, as the compose files leave it: auto, which looks for the GPU.
  process.env.FFMPEG_HWACCEL = "";
  const first = await detectHardware();
  delete process.env.FFMPEG_HWACCEL;
  check("missing, the CPU, saying what /dev/dri has and that it looks again",
    [first.hardware, first.note.startsWith(`CPU (no ${node}; /dev/dri has: `), first.note.includes("looked for again")], ["software", true, true]);
  const said: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { said.push(a.join(" ")); };
  try {
    await recheckHardware();
    const stillMissing = said.length;
    fs.writeFileSync(node, "");
    await Promise.all([recheckHardware(), recheckHardware()]);
    const once = said.length;
    await recheckHardware();
    console.log = log;
    check("not looked at again while it's still missing", stillMissing, 0);
    check("once it's there, looked at again, once, however many re-encodes ask",
      [once, said[0]?.startsWith(`[Config] ${node} is here now; re-encodes on `)], [1, true]);
    check("  and not again after", said.length, 1);
  } finally {
    console.log = log;
    delete process.env.FFMPEG_HWACCEL_DEVICE;
  }
}

console.log("\n— what of the GPU a re-encode used, by the kernel's count —");
{
  const { parseFdinfo, gpuUse } = await import("../src/services/ffmpeg/gpu-use.js");
  const i915 = (videoNs: number, renderNs: number) => [
    "pos:\t0", "flags:\t02100002", "drm-driver:\ti915", "drm-client-id:\t18", "drm-pdev:\t0000:00:02.0",
    `drm-engine-render:\t${renderNs} ns`, "drm-engine-copy:\t0 ns", `drm-engine-video:\t${videoNs} ns`,
    "drm-engine-capacity-video:\t2", "drm-engine-video-enhance:\t0 ns",
  ].join("\n");
  const xe = (vcs: number, total: number) => [
    "drm-driver:\txe", "drm-client-id:\t42", "drm-cycles-rcs:\t0", `drm-total-cycles-rcs:\t${total}`,
    `drm-cycles-vcs:\t${vcs}`, `drm-total-cycles-vcs:\t${total}`, "drm-engine-capacity-vcs:\t2",
  ].join("\n");
  const sample = (at: number, text: string) => {
    const f = parseFdinfo(text)!;
    return { at, cpuS: null, readBytes: null, devices: ["/dev/dri/renderD128"], driver: f.driver, engines: f.engines };
  };
  check("i915: busy ns over the time between, by the engines there are of it",
    gpuUse(sample(0, i915(0, 0)), sample(10_000, i915(9e9, 1e9))),
    "video 45%, render 10%, copy 0%, video-enhance 0% over 10 s (i915, /dev/dri/renderD128)");
  check("xe: busy cycles over the GPU's cycles meanwhile, by its class names as i915's",
    gpuUse(sample(0, xe(0, 1000)), sample(5_000, xe(1600, 2000))), "video 80%, render 0% over 5 s (xe, /dev/dri/renderD128)");
  check("a file that isn't a DRM client is no count", parseFdinfo("pos:\t0\nflags:\t02\n"), null);
  check("nothing of the GPU open: the CPU did it",
    gpuUse(null, { at: 1, cpuS: null, readBytes: null, devices: [], driver: null, engines: {} }), "none: ffmpeg had no GPU open, so the CPU did the work");
}

// Last, since rooms start the reporter's own timer, every second on the real
// clock: the Now Playing checks above keep a clock of their own, and the
// render node's count what is logged.
console.log("\n— what the upload budget is told of each stream (qbt-manager snapshot) —");
{
  const { attachWebSocketServer, closeWebSocketServer, getQbtManagerStreams } = await import("../src/services/sync.js");
  const { createSession } = await import("../src/middleware/auth.js");
  const { instanceHosts } = await import("../src/routes/discord.js");
  const { default: qbtRoutes } = await import("../src/routes/qbt-manager.js");
  const { ffmpegBandwidth } = await import("../src/services/ffmpeg/engine.js");
  const { START_KBPS, START_S } = await import("../src/services/stream-bandwidth.js");
  /** A time past the start of any stream started so far. */
  const pastStart = () => Date.now() + START_S * 1000;
  const { WebSocket } = await import("ws");
  type Stream = Record<string, unknown>;
  process.env.QBT_MANAGER_API_KEY = "qbt-test-key";
  // Nothing reported until a check below says so.
  process.env.FFMPEG_REPORT_TO_PLEX = "0";
  app.use("/api/integrations/qbt-manager", qbtRoutes);
  attachWebSocketServer(api);
  const sockets: InstanceType<typeof WebSocket>[] = [];

  /** A room with its host in it, who plays what it is told to. */
  async function room() {
    const id = `qbt-${crypto.randomUUID()}`;
    const userId = `${id}-host`;
    instanceHosts.set(id, { hostUserId: userId, guildId: null, channelId: null, createdAt: Date.now() });
    const token = createSession(userId, null);
    const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${token}`);
    sockets.push(ws);
    const seen: Stream[] = [];
    ws.on("message", (d) => seen.push(JSON.parse(String(d))));
    await new Promise<void>((r, j) => { ws.once("open", () => r()); ws.once("error", j); });
    ws.send(JSON.stringify({ type: "join", sessionToken: token, instanceId: id, userId, username: "host" }));
    for (let i = 0; i < 80 && !seen.some((m) => m.type === "state"); i++) await sleep(25);
    return {
      id,
      play: (ratingKey: string, hlsSessionId: string, positionS: number, offsetS = positionS) => ws.send(JSON.stringify({
        type: "play", ratingKey, title: `Film ${ratingKey}`, subtitles: false, hlsSessionId,
        position: positionS, sessionOffset: offsetS, audioStreamId: 0, subtitleStreamId: 0,
      })),
      /** Its player's stop of a session, as the host's: nobody else's is heeded while the host watches it. */
      stop: (hlsSessionId: string) => fetch(`${origin}/api/plex/hls/session/${hlsSessionId}?reason=test`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      }),
    };
  }
  /** A viewer in room `id`, who says what it is told to. */
  async function viewerIn(id: string) {
    const userId = `${id}-viewer`;
    const token = createSession(userId, null);
    const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${token}`);
    sockets.push(ws);
    const seen: Stream[] = [];
    ws.on("message", (d) => seen.push(JSON.parse(String(d))));
    await new Promise<void>((r, j) => { ws.once("open", () => r()); ws.once("error", j); });
    ws.send(JSON.stringify({ type: "join", sessionToken: token, instanceId: id, userId, username: "viewer" }));
    for (let i = 0; i < 80 && !seen.some((m) => m.type === "state"); i++) await sleep(25);
    return { send: (m: Record<string, unknown>) => ws.send(JSON.stringify(m)) };
  }
  /** The room's stream on `sid` once `ready` says so, as the manager is sent it. */
  async function streamOn(sid: string, ready: (s: Stream) => boolean = () => true): Promise<Stream | undefined> {
    for (let i = 0; i < 80; i++) {
      const s = getQbtManagerStreams().find((x) => x.hls_session_id === sid) as Stream | undefined;
      if (s && ready(s)) break;
      await sleep(50);
    }
    const res = await fetch(`${origin}/api/integrations/qbt-manager/state`, { headers: { Authorization: "Bearer qbt-test-key" } });
    return ((await res.json()) as { streams: Stream[] }).streams.find((x) => x.hls_session_id === sid);
  }
  /** A run's playlist once it has `edgeS` listed, or has ended. */
  async function madeTo(variant: string, edgeS: number) {
    let text = "";
    for (let i = 0; i < 80; i++) {
      text = await (await fetch(origin + variant)).text();
      if (text.includes("#EXT-X-ENDLIST") || entries(text).reduce((s, e) => s + e.duration, 0) >= edgeS) break;
      await sleep(100);
    }
    return text;
  }

  // A copy from the start, made to 32 s or more ahead of a room at 0 s.
  const a = await room();
  const A = crypto.randomUUID();
  const copy = await master("1", A);
  await madeTo(variantOf(copy.text), 32);
  a.play("1", A, 0);
  const measured = await streamOn(A);
  check("a copy, however much of it is made, is given one figure, said to be ffmpeg's: START_KBPS at least while it starts",
    [measured?.engine, measured?.bandwidth_source, measured?.bandwidth_kbps], ["ffmpeg", "target", Math.max(Number(notesOf(copy.text).kbps), START_KBPS)]);
  check("  the file's average once its start is over",
    ffmpegBandwidth(A, pastStart()), { kbps: Number(notesOf(copy.text).kbps), source: "target" });
  check("  with FFMPEG_REPORT_TO_PLEX=0, no player in Plex for it", measured?.plex_client_id, null);

  timelines.length = 0;
  delete process.env.FFMPEG_REPORT_TO_PLEX;
  const reportedAs = () => timelines.find((t) => t.q.ratingKey === "1")?.h["x-plex-client-identifier"];
  for (let i = 0; i < 60 && !reportedAs(); i++) await sleep(50);
  const reported = await streamOn(A, (s) => s.plex_client_id !== null);
  check("reported to Plex, the player it is reported as: Plex's row of it",
    [reported?.plex_client_id, reportedAs()], [`plex-discord-theater-${A}`, `plex-discord-theater-${A}`]);

  // A seek by a host alone on its variant: its player stops the session before
  // it asks for the next, and the room is on the stopped one until it hears of
  // that, while Plex still lists the reporter's row.
  await a.stop(A);
  const between = await streamOn(A);
  check("  between a seek's stop and its new session: still ffmpeg's, on that player, with no bandwidth to give",
    [between?.engine, between?.plex_client_id, !!between && "bandwidth_kbps" in between, !!between && "bandwidth_source" in between],
    ["ffmpeg", `plex-discord-theater-${A}`, false, false]);

  // The new session on the same variant, which Plex goes on knowing by the first.
  const B = crypto.randomUUID();
  await master("1", B, "?offset=20");
  a.play("1", B, 20);
  const sought = await streamOn(B);
  check("  and after a seek, on its new session, still the first session's",
    [sought?.engine, sought?.plex_client_id], ["ffmpeg", `plex-discord-theater-${A}`]);

  // Reported already, and then not: the reporter still holds the stream, but tells Plex nothing.
  process.env.FFMPEG_REPORT_TO_PLEX = "0";
  const unreported = await streamOn(B);
  check("  FFMPEG_REPORT_TO_PLEX=0 set after it was reported: no player in Plex for it any more",
    [unreported?.engine, unreported?.plex_client_id], ["ffmpeg", null]);
  // Stopped, with no player in Plex for it — reporting off, as once the
  // reporter has let it go — it is nothing of ffmpeg's to the manager.
  await a.stop(B);
  const gone = await streamOn(B);
  check("  stopped, with no player in Plex for it: none of it, as a stream of Plex's",
    [!!gone, ["engine", "plex_client_id", "bandwidth_kbps", "bandwidth_source"].filter((k) => !!gone && k in gone)], [true, []]);
  delete process.env.FFMPEG_REPORT_TO_PLEX;

  // Near the end of the film, on a run made from its start: 60 s made, 20 s
  // of it past the room, which is all that counts.
  const nearEnd = await room();
  const C = crypto.randomUUID();
  const late = await master("1", C);
  // Its driver's ping, from 40 s: so it carries on past LEAD_S to the end.
  await fetch(`${origin}/api/plex/hls/ping/${C}?time=40000&playing=1`);
  await madeTo(variantOf(late.text), 60);
  nearEnd.play("1", C, 40, 0);
  const lateCopy = await streamOn(C);
  check("  near the end of the film, the same: the file's average",
    [lateCopy?.bandwidth_source, lateCopy?.bandwidth_kbps, ffmpegBandwidth(C, pastStart())?.kbps],
    ["target", Math.max(Number(notesOf(late.text).kbps), START_KBPS), Number(notesOf(late.text).kbps)]);

  const encoding = await room();
  const D = crypto.randomUUID();
  const encode = await master("3", D, "?offset=40");
  encoding.play("3", D, 40);
  const lateEncode = await streamOn(D);
  check("a re-encode's target is its video's and its sound's: the AAC copied, at Plex's 160 kbps",
    [notesOf(encode.text).video, lateEncode?.bandwidth_source, lateEncode?.bandwidth_kbps, ffmpegBandwidth(D, pastStart())?.kbps],
    ["transcode", "target", Math.max(Number(notesOf(encode.text).kbps) + 160, START_KBPS), Number(notesOf(encode.text).kbps) + 160]);

  // One of Plex's: a session no run of the engine's makes.
  const plexRoom = await room();
  const E = crypto.randomUUID();
  plexRoom.play("1", E, 0);
  const plexStream = await streamOn(E);
  check("a stream of Plex's carries none of it: schema 1 as it always was", Object.keys(plexStream ?? {}).sort(), [
    "hls_session_id", "host_heartbeat_age_seconds", "plex_transcode_key", "rating_key", "room_id", "state",
    "state_age_seconds", "state_revision", "variant_id", "viewer_count",
  ]);

  // A room on two streams of one title: the host's, and a viewer's own on
  // other tracks, as a player that can't decode the host's 10-bit picture
  // gets one (Ghost Stories, 10 November). Plex listed the title twice.
  const two = await room();
  const F = crypto.randomUUID();
  await master("1", F);
  two.play("1", F, 0);
  await streamOn(F, (s) => s.plex_client_id !== null);
  const viewer = await viewerIn(two.id);
  viewer.send({ type: "watching", value: true });
  viewer.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 0 });
  const G = crypto.randomUUID();
  await master("1", G);
  viewer.send({ type: "variant-session", hlsSessionId: G, sessionOffset: 0 });
  const own = await streamOn(G, (s) => s.engine === "ffmpeg" && s.plex_client_id !== null);
  // Three of the reporter's looks, a second apart, with both streams up.
  await sleep(3_000);
  const players = new Set(timelines.filter((t) => t.q.ratingKey === "1")
    .map((t) => t.h["x-plex-client-identifier"])
    .filter((c) => c === `plex-discord-theater-${F}` || c === `plex-discord-theater-${G}`));
  const hosts = await streamOn(F);
  check("a room on two streams of a title is one row in Plex's Now Playing, on the first stream's player",
    [own?.variant_id !== hosts?.variant_id, [...players]], [true, [`plex-discord-theater-${F}`]]);
  check("  and the manager is told that row for each of them",
    [hosts?.plex_client_id, own?.plex_client_id], [`plex-discord-theater-${F}`, `plex-discord-theater-${F}`]);

  for (const ws of sockets) ws.terminate();
  closeWebSocketServer();
  for (const id of [A, B, C, D, F, G]) await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
}

console.log("\n— previews made by ffmpeg, keyframes off the mount, segments kept in memory —");
{
  const { fileKeyframes } = await import("../src/services/keyframes.js");
  asked.length = 0;
  check("the keyframe check reads a film on the mount, not through Plex",
    [await fileKeyframes("/library/parts/77/1/file.mkv", 77, titles["1"].file), asked.includes("/library/parts/77/1/file.mkv")],
    ["idr", false]);
}
{
  const { hotSegmentStats } = await import("../src/services/ffmpeg/hot-segments.js");
  const { directStreamCacheDir } = await import("../src/services/direct-stream.js");
  const before = hotSegmentStats().segments;
  const id = crypto.randomUUID();
  const m = await master("1", id);
  const list = await listed(variantOf(m.text), 3);
  const kept = hotSegmentStats().segments;
  check("a run's segments are kept in memory as they are made", kept - before >= 3, true);
  const first = Buffer.from(await (await fetch(origin + list[0].uri)).arrayBuffer());
  // Its files gone from disk, what is in memory is still sent.
  const dir = path.join(directStreamCacheDir(), "ffmpeg", id, keyOf(list[0].uri)!);
  for (const name of fs.readdirSync(dir)) {
    try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* being written */ }
  }
  const again = await fetch(origin + list[0].uri);
  const second = Buffer.from(await again.arrayBuffer());
  check("  and sent from there", [again.status, second.equals(first), first.length > 0], [200, true, true]);
  await fetch(`${origin}/api/plex/hls/session/${id}?reason=test`, { method: "DELETE" });
  // A run still being made goes on 15 s for its driver's next session (a
  // pop-out's reload), its segments with it: they go when it does.
  for (let i = 0; i < 200 && hotSegmentStats().segments >= kept; i++) await sleep(100);
  check("  and let go when the run ends", hotSegmentStats().segments < kept, true);
}
{
  const meta = await (await fetch(`${origin}/api/plex/meta/1`)).json() as { previewThumbs?: boolean; versions?: Array<{ previewThumbs: boolean }> };
  check("previews are offered for a film Plex has none for", [meta.previewThumbs, meta.versions?.[0]?.previewThumbs], [true, true]);
  const pass0 = await fetch(`${origin}/api/plex/preview/1/index?progressive=2&pass=0`);
  const head = Buffer.from(await pass0.arrayBuffer());
  check("  the first pass comes once ffmpeg has made them",
    [pass0.status, pass0.headers.get("content-type")], [200, "application/x-plex-preview-v2"]);
  // A keyframe every 2 s from 0 to 58, the last held to the end: 0 to 60.
  check("  31 frames, two seconds apart", [head.readUInt32LE(4 + 12), head.readUInt32LE(4 + 16)], [31, 2_000]);
  // For a player short of video: the same pass, spread over the time it asks for.
  const pass3 = async (over: string) => {
    const from = performance.now();
    const res = await fetch(`${origin}/api/plex/preview/1/index?progressive=2&pass=3${over}`);
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()), ms: performance.now() - from };
  };
  const [plain, spread] = [await pass3(""), await pass3("&over=2")];
  check("  a pass spread over two seconds is the same pass, and takes them",
    [spread.status, spread.body.equals(plain.body), spread.ms >= 1_500 && spread.ms < 5_000, plain.ms < 1_500], [200, true, true, true]);
  check("  over what isn't a time is refused", [(await pass3("&over=500")).status, (await pass3("&over=-1")).status, (await pass3("&over=x")).status], [400, 400, 400]);
  const whole = Buffer.from(await (await fetch(`${origin}/api/plex/preview/1/index`)).arrayBuffer());
  const count = whole.readUInt32LE(12);
  const frames = Array.from({ length: count }, (_, i) =>
    whole.subarray(whole.readUInt32LE(64 + i * 8 + 4), whole.readUInt32LE(64 + (i + 1) * 8 + 4)));
  check("  every frame a JPEG, each keyframe's its own picture",
    [frames.every((f) => f[0] === 0xff && f[1] === 0xd8 && f[f.length - 2] === 0xff && f[f.length - 1] === 0xd9),
      new Set(frames.map((f) => f.toString("base64"))).size], [true, 30]);
  check("  kept for next time", fs.existsSync(path.join(tmp, "previews", `1-${fs.statSync(titles["1"].file).size}-i2.bif`)), true);
  // Plex's length far past the file's: stopped where the film ends — a frame
  // for each two seconds of it: 30 for a minute exactly, as ffmpeg 7 makes
  // AC3_FILM, 31 where the ffmpeg that made it ran it on past 60 s.
  const { makePreview } = await import("../src/services/ffmpeg/previews.js");
  const long = await makePreview({ partId: 9001, fileSize: 1, film: titles["2"].file, durationS: 3600, hdr: false });
  const ac3S = Number(String(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
    AC3_FILM]).stdout).trim());
  check("  a film Plex thinks an hour long gets its own minute's frames",
    long ? fs.readFileSync(long).readUInt32LE(12) : null, Math.ceil(ac3S / 2 - 0.001));
  process.env.FFMPEG_PREVIEWS = "off";
  const off = await fetch(`${origin}/api/plex/preview/2/index`);
  await off.arrayBuffer();
  const offMeta = await (await fetch(`${origin}/api/plex/meta/2`)).json() as { previewThumbs?: boolean };
  check("with FFMPEG_PREVIEWS=off, none are made or offered", [off.status, offMeta.previewThumbs], [404, false]);
  delete process.env.FFMPEG_PREVIEWS;
}

console.log("\n— a film half a minute between keyframes —");
{
  // On 4 November ratingKey 20578's copy opened with one 97.6 MB segment of
  // 28.9 s, which players took 20 and 32 s to have whole before showing anything.
  // A segment is cut by size (split-segment.ts): 4 MB pieces, from 6 MB. This
  // film is a few MB a minute, so they're scaled to it — a piece about 4 s of
  // it, and a segment of 6 s' worth or more cut.
  const engine = await import("../src/services/ffmpeg/engine.js");
  const perS = fs.statSync(SPARSE_FILM).size / 60;
  engine.splitSizesForTests({ pieceBytes: Math.round(perS * 4), splitOverBytes: Math.round(perS * 6) });
  const none ={ hevc: false, av1: false, opus: false, flac: false, ac3: false, eac3: false, hdr: false, av1Encode: false };
  plexRoutes.capsForTests({ ...none, opus: true });
  const mapOf = (playlist: string) => playlist.match(/^#EXT-X-MAP:URI="([^"]+)"/m)?.[1] ?? null;
  /** A copy's playlist once it lists the first 30 s, the run's pause past 36 s letting it. */
  const listing = async (ratingKey: string, query = "") => {
    const variant = variantOf((await master(ratingKey, crypto.randomUUID(), query)).text);
    let playlist = "";
    for (let i = 0; i < 60; i++) {
      playlist = await (await fetch(origin + variant)).text();
      if (entries(playlist).reduce((s, e) => s + e.duration, 0) >= 29) break;
      await sleep(250);
    }
    return playlist;
  };
  const bytesOf = async (uri: string) => Buffer.from(await (await fetch(origin + uri)).arrayBuffer());
  const pieces = (list: Array<{ duration: number }>) => list.map((e) => e.duration <= 5);

  for (const [rk, kind] of [["25", "MPEG-TS"], ["26", "fMP4"]] as const) {
    const playlist = await listing(rk);
    const list = entries(playlist).filter((e) => !e.uri.includes("gap"));
    const opening = list.slice(0, list.findIndex((e, i) => list.slice(0, i + 1).reduce((s, x) => s + x.duration, 0) >= 29) + 1);
    check(`${kind}: its first 30 s listed as pieces of 5 s or less, not one segment`,
      [opening.length >= 6, pieces(opening)], [true, opening.map(() => true)]);
    const got = await Promise.all(opening.map((e) => bytesOf(e.uri)));
    check("  every piece served, as big as its URL says",
      got.map((b, i) => b.length === Number(opening[i].uri.match(/&n=(\d+)$/)?.[1])), opening.map(() => true));
    const joined = path.join(tmp, `sparse-${rk}.${kind === "fMP4" ? "mp4" : "ts"}`);
    fs.writeFileSync(joined, Buffer.concat([...(kind === "fMP4" ? [await bytesOf(mapOf(playlist)!)] : []), ...got]));
    const decoded = spawnSync("ffmpeg", ["-v", "error", "-i", joined, "-map", "0:v", "-f", "null", "-"], { encoding: "latin1" });
    // The first line: MPEG-TS lists the stream again under its program.
    const frames = Number(String(spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-count_packets",
      "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", joined]).stdout).trim().split(/\r?\n/)[0]);
    const listedS = opening.reduce((s, e) => s + e.duration, 0);
    check("  played one after another from the first, the picture decodes, a frame for every 1/24 s listed",
      [decoded.status, decoded.stderr.trim(), Math.abs(frames - listedS * 24) <= 3 ? "all" : `${frames} for ${listedS} s`], [0, "", "all"]);
  }
  const resumed = entries(await listing("25", "?offset=21")).filter((e) => !e.uri.includes("gap"));
  check("started 21 s in: the piece it starts in opens on the keyframe before, and the rest are short",
    [resumed[0]?.duration >= 21, pieces(resumed.slice(1, 3))], [true, [true, true]]);
  engine.splitSizesForTests({});
}

api.close();
plex.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* still open on Windows */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
