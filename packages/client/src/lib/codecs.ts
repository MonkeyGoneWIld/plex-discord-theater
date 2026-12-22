/**
 * What this player decodes beyond H.264 and AAC in MPEG-TS, which every one
 * does: HEVC (hevc.ts), and AV1, Opus, FLAC, AC3 and EAC3 in fragmented MP4 as
 * the ffmpeg engine copies them — asked of Media Source Extensions, as hls.js
 * feeds them. AC3 and EAC3 are Edge's and Safari's, and Chromium's where the
 * system decodes them.
 * Told to the room on joining (the server's PlayerCaps): each stream is made
 * for what its driver decodes, and whoever on it can't play that is put on a
 * stream of their own, never the room on a lesser one.
 *
 * The browser's yes is believed until a stream that used the codec fails to
 * decode here; that is remembered on this device (markUnplayable) and the room
 * told (the "caps" message), which moves this player onto a stream it can play.
 *
 * MSE only, as hevc.ts: without it the player falls back to native HLS, and
 * gets what everyone can play.
 */
import { markActive, markFailed, type MarkWhy } from "./codecMarks";
import { tenBitTranscoded } from "./tenBit";
import { canPlayHevcTranscode, isHevcCodec } from "./hevc";
import { logEvent } from "./log";

export type Cap = "hevc" | "av1" | "opus" | "flac" | "ac3" | "eac3" | "tenBit" | "uhd" | "hi10" | "vp9" | "surround";

export interface Caps {
  hevc: boolean;
  av1: boolean;
  opus: boolean;
  flac: boolean;
  ac3: boolean;
  eac3: boolean;
  /**
   * AV1 decoded by the GPU, so a re-encode may be made in AV1 for this player.
   * Known once the browser has answered (mediaCapabilities, asked at load); no
   * until then. And `av1` is said only with it: a laptop decoding AV1 in
   * software dropped a third of Deadpool's frames on 29 October, sharing a
   * stream re-encoded in AV1 for a desktop that decodes it on its GPU.
   */
  av1Encode: boolean;
  /**
   * The screen is showing HDR now, so an HDR film is sent as it is (the
   * server's plan.ts PlayerCaps.hdr). Windows runs an HDR monitor in SDR
   * unless HDR is switched on, and doesn't switch it for a browser as video
   * players do; in SDR, the browser maps HDR down with SDR white at 203 nits,
   * about a stop darker than Plex, and brightening that picture afterwards
   * breaks dark scenes into bands (28 October). The server maps it from the
   * film's 10 bits instead, as Plex does. Taken back when the screen stops
   * showing HDR (useSync).
   */
  hdr: boolean;
  /**
   * A 10-bit picture is sent as it is (the server's plan.ts PlayerCaps.tenBit).
   * Said unless this viewer has 10 bits made 8 for them (tenBit.ts). Until
   * 21 December the browser's guess, or frames dropped, took it back unasked.
   */
  tenBit: boolean;
  /**
   * A picture above 1080p plays smoothly (the server's plan.ts PlayerCaps.uhd):
   * a 4K file is sent at its own size. Said unless this device dropped frames
   * on one before (Player.tsx), or the browser says 4K doesn't decode
   * smoothly here where 1080p does (smoothness).
   */
  uhd: boolean;
  /**
   * 10-bit H.264 (High 10) is decoded (the server's PlayerCaps.hi10), and
   * this viewer hasn't asked for 8 bits (tenBit.ts). Chromium decodes it in
   * software.
   */
  hi10: boolean;
  /** VP9 in fMP4, 8 and 10 bits (the server's PlayerCaps.vp9). */
  vp9: boolean;
  /**
   * AAC above stereo — 5.1, as a surround track is converted — is decoded
   * (the server's PlayerCaps.surround). Not on Android: the AYN Thor's WebView
   * (Chrome 109) decoded none of it on three streams on 14 December, where Opus
   * 5.1 and 7.1 played on four on 11 December. Media Source says yes to AAC
   * whatever its channels, so it can't be asked. Said no, this player gets the
   * same picture with Opus 5.1, or stereo, of its own.
   */
  surround: boolean;
}

/** Android's players, whose AAC above stereo is silent on some (Caps.surround). */
export function surroundAacDoubtful(ua: string): boolean {
  return /Android/i.test(ua);
}

/** Marked on this device as one it couldn't play, and not lapsed (codecMarks.ts). */
const failedHere = (cap: Cap): boolean => markActive(cap);

function mediaSource(): { isTypeSupported(type: string): boolean } | null {
  const w = window as unknown as {
    MediaSource?: { isTypeSupported(type: string): boolean };
    ManagedMediaSource?: { isTypeSupported(type: string): boolean };
  };
  return w.MediaSource ?? w.ManagedMediaSource ?? null;
}

/** AV1 Main at level 4.1 — 1080p at up to 60 fps, which is all a copy is — in 8 and 10 bits. */
const AV1_CODECS = ["av01.0.09M.08", "av01.0.09M.10"];

function supports(type: string): boolean {
  try {
    return mediaSource()?.isTypeSupported(type) ?? false;
  } catch {
    return false;
  }
}

let av1Smooth = false;
/** 10-bit H.264 at 1080p, as the browser says: supported. Whether it is smooth is in the log only. */
let hi10Decodes = false;
let hi10Smooth = false;
/** High 10 at level 4.0, 1080p; VP9 profiles 0 and 2 (8 and 10 bits). */
const HI10_CODEC = "avc1.6E0028";
const VP9_CODECS = ["vp09.00.40.08", "vp09.02.40.10"];
/**
 * What the browser says of 1080p at 24 fps in each picture, asked once at
 * load, well before the room is joined. Chromium keeps a record of how every
 * codec, size and frame rate has played on this device — the frames it
 * dropped, and whether the GPU decoded them — and answers "smooth" from it.
 *
 * HEVC is only kept back when the lighter picture is smooth where it isn't: a page held to 15 frames a second drops frames
 * whatever it plays (frameDrops.ts), and its record says so of H.264 too.
 */
const smoothness: {
  h264: boolean | null; hevc: boolean | null; tenBit: boolean | null; uhdH264: boolean | null; uhdHevc: boolean | null;
} = { h264: null, hevc: null, tenBit: null, uhdH264: null, uhdHevc: null };
try {
  const mc = (navigator as Navigator & { mediaCapabilities?: MediaCapabilities }).mediaCapabilities;
  const ask = (codec: string, bitrate: number, width = 1920, height = 1080) => mc?.decodingInfo({
    type: "media-source",
    video: { contentType: `video/mp4; codecs="${codec}"`, width, height, bitrate, framerate: 24 },
  }) ?? Promise.reject(new Error("no mediaCapabilities"));
  // 4K: unsupported where 1080p is supported is as good as not smooth.
  void Promise.all([ask("avc1.640033", 40_000_000, 3840, 2160), ask("hvc1.2.4.L153.90", 40_000_000, 3840, 2160)])
    .then(([h264, hevc]) => {
      smoothness.uhdH264 = h264.supported && h264.smooth;
      smoothness.uhdHevc = hevc.supported && hevc.smooth;
      logEvent("Codecs", "the browser's record of smooth playback here, 4K at 24 fps", {
        h264: smoothness.uhdH264, hevcTenBit: smoothness.uhdHevc,
      });
    }, () => {});
  void ask(AV1_CODECS[0], 6_000_000).then((info) => { av1Smooth = info.supported && info.smooth && info.powerEfficient; }, () => {});
  void ask(HI10_CODEC, 8_000_000).then((info) => { hi10Decodes = info.supported; hi10Smooth = info.supported && info.smooth; }, () => {});
  void Promise.all([ask("avc1.640028", 8_000_000), ask("hvc1.1.6.L120.90", 8_000_000), ask("hvc1.2.4.L120.90", 8_000_000)])
    .then(([h264, hevc, tenBit]) => {
      smoothness.h264 = h264.supported ? h264.smooth : null;
      smoothness.hevc = hevc.supported ? hevc.smooth : null;
      smoothness.tenBit = tenBit.supported ? tenBit.smooth : null;
      logEvent("Codecs", "the browser's record of smooth playback here, 1080p at 24 fps", {
        h264: smoothness.h264 ?? "unsupported", hevc: smoothness.hevc ?? "unsupported", hevcTenBit: smoothness.tenBit ?? "unsupported",
        av1: av1Smooth, h264TenBit: hi10Smooth,
      });
    }, () => {});
} catch {
  // No mediaCapabilities: no AV1 re-encodes for this player, and nothing
  // known ahead of the frames it drops.
}

/** Whether the browser's record keeps a picture back: not smooth where the lighter one is. */
const rougherThan = (picture: boolean | null, lighter: boolean | null) => picture === false && lighter === true;

/** What this player decodes, as the room is told on joining. */
export function playerCaps(): Caps {
  const av1 = !failedHere("av1") && AV1_CODECS.every((c) => supports(`video/mp4; codecs="${c}"`)) && av1Smooth;
  const hevc = canPlayHevcTranscode() && !rougherThan(smoothness.hevc, smoothness.h264);
  return {
    hevc,
    av1,
    opus: !failedHere("opus") && supports('audio/mp4; codecs="opus"'),
    flac: !failedHere("flac") && supports('audio/mp4; codecs="flac"'),
    ac3: !failedHere("ac3") && supports('audio/mp4; codecs="ac-3"'),
    eac3: !failedHere("eac3") && supports('audio/mp4; codecs="ec-3"'),
    av1Encode: av1,
    hdr: hdrScreen(),
    tenBit: !failedHere("tenBit") && !tenBitTranscoded(),
    uhd: !failedHere("uhd") && !rougherThan(smoothness.uhdH264, smoothness.h264) &&
      !(hevc && rougherThan(smoothness.uhdHevc, smoothness.hevc)),
    hi10: !failedHere("hi10") && !tenBitTranscoded() && supports(`video/mp4; codecs="${HI10_CODEC}"`) && hi10Decodes,
    vp9: !failedHere("vp9") && VP9_CODECS.every((c) => supports(`video/mp4; codecs="${c}"`)),
    surround: !failedHere("surround") && !surroundAacDoubtful(typeof navigator === "undefined" ? "" : navigator.userAgent),
  };
}

/** Whether the screen is showing HDR now — see Caps. */
export function hdrScreen(): boolean {
  return hdrScreenQuery()?.matches ?? false;
}

/** The query that says whether the screen shows HDR; null where there is none. */
export function hdrScreenQuery(): MediaQueryList | null {
  try {
    return window.matchMedia("(dynamic-range: high)");
  } catch {
    return null;
  }
}

/** The frames' own transfer: PQ or HLG for HDR, as the browser decoded them.
 *  Null when it can't be read (no frame yet, or no VideoFrame here). */
export function frameTransfer(video: HTMLVideoElement): "pq" | "hlg" | "sdr" | null {
  if (typeof VideoFrame === "undefined" || video.readyState < 2) return null;
  try {
    const frame = new VideoFrame(video);
    // "pq" and "hlg" are newer than TypeScript's list of them.
    const transfer: string | null = frame.colorSpace.transfer;
    frame.close();
    if (!transfer) return null;
    return transfer === "pq" || transfer === "hlg" ? transfer : "sdr";
  } catch {
    return null;
  }
}

/** What a stream uses beyond H.264 and AAC, from the codecs hls.js found in it. */
export function capsUsed(video: string | null | undefined, audio: string | null | undefined): Cap[] {
  const used: Cap[] = [];
  if (isHevcCodec(video)) used.push("hevc");
  if (/^av01/i.test(video ?? "")) used.push("av1");
  if (/^vp0?9/i.test(video ?? "")) used.push("vp9");
  if (/^avc[13]\.6e/i.test(video ?? "")) used.push("hi10");
  if (/^opus/i.test(audio ?? "")) used.push("opus");
  if (/^(flac|fLaC)/i.test(audio ?? "")) used.push("flac");
  if (/^(ac-3|mp4a\.a5)/i.test(audio ?? "")) used.push("ac3");
  if (/^(ec-3|mp4a\.a6)/i.test(audio ?? "")) used.push("eac3");
  return used;
}

/** This device said it decodes these and then didn't, or fell behind decoding
 *  them (Player.tsx pictureCapRef). Believed until the mark lapses (codecMarks.ts). */
export function markUnplayable(caps: readonly Cap[], why?: MarkWhy): void {
  for (const cap of caps) markFailed(cap, why);
}
