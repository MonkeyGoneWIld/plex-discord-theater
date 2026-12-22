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
 * many downloads as its bitrate asks for, however little is in hand: with
 * less than a film plays at coming in, the next segment on its own only
 * empties the buffer more slowly. Anything lighter is fetched as before.
 *
 * As many, all the time (partsShare). The first way of it gave the needed
 * segment its thirty-two and the two after it twenty-six each, and as a
 * segment ran out of parts to ask for, the places its last ones left stood
 * empty until the whole of it was in: 84 allowed, and 45 to 69 Mbps in Dune
 * the same evening, where 84 at the 1 Mbps each runs at (0.9 to 1.2 in 166
 * segments) would be more. Now a place goes to the first segment, in the
 * order the picture needs them, that has a part left to ask for.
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
/** Segments at once: the needed one, those that have the rest of the places, and one to go on with as they run out of parts. */
export const HEAVY_SLOTS = 5;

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

/**
 * The same from where the picture is, or, with none yet (null), from the
 * first segment listed: a start and a skip that needs a stream of its own had
 * their first segment in before the film was known to be heavy, about six
 * seconds of each skip in Dune on 22 December. `fromS` past what the playlist
 * lists is not known here either.
 */
export function mbpsComing(segments: ReadonlyArray<ComingSegment>, fromS: number | null): number | null {
  if (fromS !== null) return mbpsNeeded(segments, fromS);
  return segments.length ? mbpsNeeded(segments, segments[0].start) : null;
}

/** How many downloads at once for a stream needing `mbps`: null for one fetched the usual way. */
export function heavyAtOnce(mbps: number | null, wasHeavy: boolean): number | null {
  if (mbps === null || mbps < (wasHeavy ? HEAVY_UNTIL_MBPS : HEAVY_FROM_MBPS)) return null;
  return Math.max(MAX_PARTS + PARTS_AT_ONCE_BESIDE, Math.min(MOST_AT_ONCE, Math.ceil(mbps * DOWNLOADS_PER_MBPS)));
}

export interface UnderWay {
  url: string;
  /** Its parts coming in, and those not yet asked for. */
  running: number;
  waiting: number;
}

/**
 * How many of the parts of `url` may come in at once, of `atOnce` for all of
 * `segments`, those under way in the order the picture needs them: what it
 * has, and the free places the ones before it have no use for. Never none:
 * a segment under way is always coming in.
 */
export function partsShare(segments: ReadonlyArray<UnderWay>, url: string, atOnce: number): number {
  let free = atOnce;
  for (const s of segments) free -= s.running;
  for (const s of segments) {
    if (s.url === url) return Math.max(1, s.running + Math.max(0, free));
    free -= s.waiting;
  }
  return 1;
}
