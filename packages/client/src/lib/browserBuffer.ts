/**
 * How much of a stream the browser's own buffer is given, by size.
 *
 * Chrome holds about 150 MB of video whatever a page asks, and refuses the
 * next segment past it. Held to seconds, a player finds that out by being
 * refused, every few seconds on a film heavy enough: Dune in 4K (ratingKey
 * 20151) runs at 60 to 85 Mbps, which is 19 s of it. And a refusal costs more
 * than another try. Making room for the one it refuses, Chrome drops a second
 * or so from the middle of what is ahead, a hole in the picture; and hls.js
 * forgets the piece before the refused one, asks for it again, and its group
 * was loaded over the picture there (heldAlready in lib/keyframeGroups). On
 * 19 December that was eleven groups in two minutes, 132 to 236 frames shown
 * of every 240, a stop, and a picture that stood still and went back. The
 * first ten seconds, from before it filled, showed every frame.
 * test/heavy-copy.html plays a stream laid out as Dune's is, both ways.
 *
 * So the player goes by what fits: the segments' sizes, which a copy's
 * playlist gives, from where the buffer starts to where it would run past the
 * room there is. What is further ahead waits in the segment loader's memory,
 * where a skip finds it as before.
 */

import { safeBackCutS } from "./bufferTrim";
import { keyframeGroups } from "./keyframeGroups";

/** What Chrome and Firefox hold of video, bytes, less a little for what a
 *  segment takes beside its own size: 150 MB each. */
export const BROWSER_BUFFER_BYTES = 140_000_000;
/** The least it is taken to hold, however little it held when it refused:
 *  Chrome on a phone short of memory holds 30 MB. */
export const LEAST_BUFFER_BYTES = 24_000_000;
/** Of what it held when it refused a segment, how much it is given after. */
const REFUSED_SHARE = 0.92;
/** What of the room may be behind the playhead before more of it is cut than
 *  the back window asks: what is ahead matters more. */
export const BEHIND_SHARE = 0.4;

/** How far short of the segment that doesn't fit hls.js is stopped, seconds,
 *  or half the segment before it if that is less, so that one is still asked
 *  for. The limit is looked at once a second and counted from the playhead: a
 *  moment after, five hundredths short of it, hls.js had come within it and
 *  asked for the segment anyway, was refused, and asked again. */
const SHORT_OF_IT_S = 1.25;

/** Refused with this much ahead or more, seconds, a stream whose segments'
 *  sizes aren't known fills the buffer at about that much. */
const FILLED_AHEAD_S = 30;

export interface SizedSegment {
  start: number;
  duration: number;
  /** Its size, bytes; null when the playlist doesn't say. */
  bytes: number | null;
}

/** The bytes between `fromS` and `toS`, a segment part way in by its share of it. Null when a size isn't known. */
export function bytesBetween(segments: ReadonlyArray<SizedSegment>, fromS: number, toS: number): number | null {
  let sum = 0;
  for (const s of segments) {
    const end = s.start + s.duration;
    if (end <= fromS || s.duration <= 0) continue;
    if (s.start >= toS) break;
    if (s.bytes === null) return null;
    sum += s.bytes * ((Math.min(end, toS) - Math.max(s.start, fromS)) / s.duration);
  }
  return sum;
}

/**
 * How far ahead of `nowS` the buffer is filled, seconds: hls.js is asked for
 * no segment that starts further ahead (its maxBufferLength), so this is a
 * little short of where the first one that wouldn't fit starts. `heldFromS` is where the buffer
 * starts, whose bytes up to the playhead take room too. The one after the
 * playhead's own is always asked for, or the picture would run out waiting for
 * room. Null when the sizes aren't known: by seconds then, as before.
 */
export function fitsAheadS(
  segments: ReadonlyArray<SizedSegment> | null | undefined,
  nowS: number,
  heldFromS: number,
  roomBytes: number,
): number | null {
  if (!segments?.length) return null;
  let sum = 0;
  let after = 0;
  let any = false;
  let before = 0;
  for (const s of segments) {
    const end = s.start + s.duration;
    if (end <= heldFromS + 0.01) continue;
    any = true;
    if (s.bytes === null) return null;
    sum += s.bytes;
    if (s.start > nowS) {
      after++;
      if (sum > roomBytes && after > 1) return Math.max(0.5, s.start - nowS - Math.min(SHORT_OF_IT_S, before / 2));
    }
    before = s.duration;
  }
  return any ? Infinity : null;
}

/** The room the buffer is taken to have after it refused a segment with `heldBytes` in it. */
export function roomAfterRefusal(roomBytes: number, heldBytes: number | null): number {
  if (heldBytes === null) return roomBytes;
  return Math.min(roomBytes, Math.max(LEAST_BUFFER_BYTES, heldBytes * REFUSED_SHARE));
}

/** The parts of hls.js this reaches: its events and its two limits. */
interface BufferingHls {
  config: { maxBufferLength: number; maxMaxBufferLength: number };
  on(event: "hlsError", fn: (event: string, data: { details?: string; fatal?: boolean }) => void): void;
  on(event: "hlsFragBuffered" | "hlsLevelLoaded" | "hlsDestroying", fn: () => void): void;
  trigger(event: never, data: never): unknown;
}

export interface KeepWithin {
  /** The playlist's segments as they stand, pieces and all. */
  fragments: () => ReadonlyArray<{ start: number; duration: number; url: string }> | null | undefined;
  /** A segment's size from its URL; null when it isn't there. */
  bytesOf: (url: string) => number | null;
  /** The back window, seconds: what has been watched that is kept while there is room. */
  backS: () => number;
  /** The most ever held ahead, seconds. */
  mostS: number;
  /** Told of the first refusal, with what was done. */
  onRefused?: (d: { aheadS: number; nowHoldsS: number; roomMB: number | null }) => void;
}

/**
 * Keep the browser's buffer within the room it has. Filled by what fits
 * (fitsAheadS), what has been watched cut sooner on a stream so heavy that the
 * back window would take the room of what is ahead. Should the browser refuse
 * a segment all the same, the room is taken for that much less from then on,
 * and what was watched goes at once. Where the playlist gives no sizes, by
 * seconds, as before: held to a little under what was in it when it refused.
 */
export function keepWithinBuffer(hls: BufferingHls, video: () => HTMLVideoElement | null, o: KeepWithin): void {
  let roomBytes = BROWSER_BUFFER_BYTES;
  let mostS = o.mostS;
  let told = false;
  /** Held back for one outsized segment, until it is in: see below. */
  let squeezed = false;
  let sizedFor: unknown = null;
  let sized: SizedSegment[] | null = null;
  const segments = (): SizedSegment[] | null => {
    const frags = o.fragments();
    if (!frags?.length) return null;
    // The list is a new one with each reload of the playlist, and grown in place never.
    if (frags !== sizedFor || sized?.length !== frags.length) {
      sizedFor = frags;
      sized = frags.map((f) => ({ start: f.start, duration: f.duration, bytes: o.bytesOf(f.url) }));
    }
    return sized;
  };
  const hold = (s: number) => {
    if (hls.config.maxBufferLength === s && hls.config.maxMaxBufferLength === s) return;
    hls.config.maxBufferLength = s;
    hls.config.maxMaxBufferLength = s;
  };
  const range = (v: HTMLVideoElement) => {
    const b = v.buffered;
    return b.length ? { start: b.start(0), end: b.end(b.length - 1) } : null;
  };
  /** Cut what has been watched, back to `wantS`, as far as is safe
   *  (lib/bufferTrim): where the buffer starts once it is, or null. The cut
   *  waits its turn with what is being appended, and is done before the next. */
  const cut = (v: HTMLVideoElement, wantS: number): number | null => {
    const held = range(v);
    const frags = o.fragments();
    if (!held || !frags) return null;
    const behind = safeBackCutS(keyframeGroups(frags), v.currentTime, wantS);
    if (behind !== null && held.start < behind - 0.5) {
      hls.trigger("hlsBufferFlushing" as never, { startOffset: 0, endOffset: behind, type: null } as never);
      return behind;
    }
    return null;
  };
  const update = () => {
    const v = video();
    const list = v && segments();
    if (!v || !list) return;
    const now = v.currentTime;
    const held = range(v);
    let from = held ? Math.min(held.start, now) : now;
    const behind = bytesBetween(list, from, now);
    if (behind !== null && behind > roomBytes * BEHIND_SHARE && !v.seeking) from = cut(v, now - Math.min(1, o.backS())) ?? from;
    const fits = fitsAheadS(list, now, from, roomBytes);
    if (fits !== null) hold(Math.min(mostS, fits));
    else if (!squeezed) hold(mostS);
  };
  hls.on("hlsError", (_e, d) => {
    if (d.fatal || d.details !== "bufferFullError") return;
    const v = video();
    if (!v) return;
    const list = segments();
    const held = range(v);
    const now = v.currentTime;
    const aheadS = held ? Math.max(0, held.end - now) : 0;
    const bytes = held && list ? bytesBetween(list, held.start, held.end) : null;
    if (bytes !== null) {
      roomBytes = roomAfterRefusal(roomBytes, bytes);
      cut(v, now - Math.min(1, o.backS()));
      update();
    } else if (aheadS >= FILLED_AHEAD_S) {
      // Refused with a good deal ahead: this stream fills it at about that much.
      cut(v, now - o.backS());
      mostS = Math.min(mostS, Math.max(FILLED_AHEAD_S, Math.floor(aheadS * 0.9)));
      hold(mostS);
    } else {
      // With little: one outsized segment, of thirty seconds and 100 MB, say.
      // Held back until that one is in.
      cut(v, now - Math.min(1, o.backS()));
      squeezed = true;
      hold(Math.max(5, Math.floor(aheadS * 0.75)));
    }
    if (!told) {
      told = true;
      o.onRefused?.({ aheadS, nowHoldsS: hls.config.maxBufferLength, roomMB: bytes === null ? null : Math.round(roomBytes / 1e6) });
    }
  });
  hls.on("hlsFragBuffered", () => {
    squeezed = false;
    update();
  });
  hls.on("hlsLevelLoaded", update);
  // As the picture plays, what has been watched leaves and the next fits.
  const timer = setInterval(update, 1_000);
  hls.on("hlsDestroying", () => clearInterval(timer));
}
