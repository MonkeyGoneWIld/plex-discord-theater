/**
 * More downloads at once for a film too heavy for the usual number.
 *
 * Each download through Discord's proxy runs at about 1 Mbps, 0.7 to 2,
 * whatever runs beside it, so what a player gets is how many it has under way:
 * all thirty-two parts of the segment the picture needs next, and eight of one
 * beside it once there is picture enough in hand (Player's partsAtOnce). That
 * is 33 to 40 Mbps. Dune: Part One in 4K needs 64. On 22 December it had 27 to
 * 46 on a connection that carried 60 to 81 for two players together, ran dry
 * about every fifty seconds, and stopped the room for twenty to forty each
 * time. In 14,774 readings of the week before, no player on its own had ever
 * had more than 50.
 *
 * So a film that needs about as much as one segment's parts bring in has as
 * many downloads as its bitrate asks for, in up to three segments, however
 * little is in hand: with less than a film plays at coming in, the next
 * segment on its own only empties the buffer more slowly. The one the picture
 * needs next still has all of its parts first. Anything lighter is fetched as
 * before.
 */
import { MAX_PARTS, PARTS_AT_ONCE_BESIDE } from "./segmentParts";

/** Needing this much, Mbps, a stream is fetched so; until it needs less than the second. */
export const HEAVY_FROM_MBPS = 28;
export const HEAVY_UNTIL_MBPS = 22;
/** How much of what is coming that is judged by, seconds: heavy scenes come and go. */
export const HEAVY_LOOK_S = 60;
/** Downloads for every Mbps the film needs: one, and what fills the buffer and makes up for the slow ones. */
const DOWNLOADS_PER_MBPS = 1.4;
/** The most at once. A connection to the proxy carries a hundred requests, and the playlist, the pictures and the subtitles need some. */
export const MOST_AT_ONCE = 84;
/** Segments at once. */
export const HEAVY_SLOTS = 3;

export interface ComingSegment {
  start: number;
  duration: number;
  /** Its size, bytes; null when the playlist doesn't say. */
  bytes: number | null;
}

/** What the stream needs over the next HEAVY_LOOK_S from `fromS`, Mbps; null when the playlist gives no sizes. */
export function mbpsNeeded(segments: ReadonlyArray<ComingSegment>, fromS: number): number | null {
  let bytes = 0;
  let seconds = 0;
  for (const s of segments) {
    if (s.start + s.duration <= fromS || s.duration <= 0) continue;
    if (s.start >= fromS + HEAVY_LOOK_S) break;
    if (s.bytes === null) return null;
    bytes += s.bytes;
    seconds += s.duration;
  }
  return seconds > 0 ? (bytes * 8) / 1e6 / seconds : null;
}

/** How many parts of each segment beside the needed one download at once, for a stream needing `mbps`: null for one fetched the usual way. */
export function heavyPartsBeside(mbps: number | null, wasHeavy: boolean): number | null {
  if (mbps === null || mbps < (wasHeavy ? HEAVY_UNTIL_MBPS : HEAVY_FROM_MBPS)) return null;
  const all = Math.min(MOST_AT_ONCE, Math.ceil(mbps * DOWNLOADS_PER_MBPS));
  return Math.ceil(Math.max(PARTS_AT_ONCE_BESIDE, all - MAX_PARTS) / (HEAVY_SLOTS - 1));
}
