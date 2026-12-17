/**
 * The rule that nobody in a room is shown the same seconds twice.
 *
 * The room's clock is the host's playhead. When the host's picture freezes,
 * everybody else plays on and ends up ahead of it — and the sync used to send
 * them back to it, up to nine seconds at a time, several times a minute on a
 * struggling host. Somebody ahead of the room now stops where they are and
 * picks up when the room gets there. Only a seek sends anybody back, because
 * that is somebody choosing to rewatch.
 */

/**
 * How far ahead of the room a follower may be and still wait for it.
 *
 * A freeze leaves people a few seconds ahead. This far ahead is the room
 * having gone somewhere else without a seek, and the room is followed.
 */
export const MAX_WAIT_FOR_ROOM_S = 30;

/** Whether a follower this far ahead of the room waits for it rather than going back. */
export function waitsForRoom(aheadS: number): boolean {
  return aheadS > 0 && aheadS <= MAX_WAIT_FOR_ROOM_S;
}

/** A lead on the room shorter than this isn't worth starting late for. */
export const LATE_START_MIN_S = 0.05;

/**
 * How long a paused follower holds before playing when the room starts again:
 * its lead on the room, so it plays on from where it is just as the room gets
 * there; 0 to play at once. Up to `upToS` — past it the follower waits for the
 * room in the open (waitsForRoom).
 *
 * The lead is what a pause costs: the host's picture stops as it presses
 * pause, everybody else's when the word reaches them, a quarter of a second
 * on. Started with the host, a follower kept that lead, and every pause added
 * another: on 11 December, four pauses in a minute left the viewer 0.28, 0.55,
 * 0.84 and 1.12 s ahead of the host. Holding the moment longer while paused
 * shows nothing, and nothing is played twice or passed over.
 */
export function lateStartS(aheadS: number, upToS: number): number {
  return aheadS >= LATE_START_MIN_S && aheadS <= upToS ? aheadS : 0;
}

/**
 * What a follower stopped at `hereS` does about a room at `roomS`: keep
 * waiting, play on because the room has arrived (within `toleranceS`), or
 * follow the room because it is too far behind to be waited for.
 */
export function roomWaitOutcome(hereS: number, roomS: number, toleranceS: number): "wait" | "play" | "follow" {
  if (roomS >= hereS - toleranceS) return "play";
  if (hereS - roomS > MAX_WAIT_FOR_ROOM_S) return "follow";
  return "wait";
}

/** Where a follower was when its stream was torn down, ahead of the room. */
export interface AheadAtRebuild {
  ratingKey: string;
  atS: number;
  /** Where the room was at the time. */
  roomAtS: number;
}

/**
 * Where a rebuilt stream starts for a follower that was ahead of the room
 * when the old one went, or null to land on the room's clock as usual.
 *
 * Following a host whose transcode froze and was restarted is the usual way
 * here: the restart begins where the host froze, which is exactly the part
 * everybody else has already watched.
 */
export function resumeAheadAt(
  carried: AheadAtRebuild | null,
  now: {
    ratingKey: string;
    roomRatingKey: string | null;
    roomS: number;
    /** Where the new stream's segments begin. */
    streamStartS: number;
    /** Closer than this to the room isn't worth a jump of its own. */
    toleranceS: number;
    /** A room this far behind where it was has been sent back: a seek. */
    seekedBackS: number;
  },
): number | null {
  if (!carried) return null;
  if (carried.ratingKey !== now.ratingKey || now.roomRatingKey !== carried.ratingKey) return null;
  if (now.roomS < carried.roomAtS - now.seekedBackS) return null;
  const aheadS = carried.atS - now.roomS;
  if (aheadS <= now.toleranceS || !waitsForRoom(aheadS)) return null;
  if (carried.atS < now.streamStartS) return null;
  return carried.atS;
}

/**
 * Where a player that has just shown its first frames after joining moves to,
 * to make up what starting cost it — or null to stay put.
 *
 * Only ever forward, and no further than it has buffered: past that it would
 * be seeking into a segment it hasn't got. A room behind is waited for by the
 * ordinary sync, never gone back to.
 */
export function settleForward(
  hereS: number,
  bufferedAheadS: number,
  roomS: number,
  toleranceS: number,
): number | null {
  const reachable = Math.min(roomS, hereS + bufferedAheadS - 0.5);
  return reachable - hereS > toleranceS ? reachable : null;
}

/**
 * How far past the room a follower that has fallen behind it goes, to wait
 * there for it: as long as its last segment took to come in, half as long
 * again and a second more, so the part it lands in is in before the room
 * gets there — between 3 and 20 seconds, 6 with nothing to go on.
 */
export function catchUpLeadS(lastSegmentMs: number | null): number {
  const s = lastSegmentMs === null || !(lastSegmentMs > 0) ? 6 : (lastSegmentMs / 1000) * 1.5 + 1;
  return Math.round(Math.min(20, Math.max(3, s)) * 10) / 10;
}

/**
 * Whether a page has nothing of its title to tell its place by: no picture in
 * the element (`readyState` under HAVE_CURRENT_DATA), and nothing played here
 * (`lastGoodS`, the last place it played at, 0). A host's place is then the
 * room's — see the player's hostPositionForRoom.
 */
export function heldNothingYet(video: { readyState: number } | null | undefined, lastGoodS: number): boolean {
  return !(video && video.readyState >= 2) && !(lastGoodS > 0);
}

/** Less of its segment than this past a landing, and it is a sliver — see landingFor. */
export const LAND_MIN_LEFT_S = 3;
/**
 * How far past its own place in a segment hls.js still counts a seek as in
 * it (its maxFragLookUpTolerance, set to this in the player). A segment it is
 * fetching is called off by a seek only past its end by more than this.
 */
export const HLS_LOOKUP_TOLERANCE_S = 0.25;
/**
 * How far into the next segment a landing moved there goes, so that it is
 * that segment the player fetches, not the end of the one before it — and far
 * enough that hls.js calls off its fetch of the one before (past
 * HLS_LOOKUP_TOLERANCE_S). At 0.1 s in it didn't: on 4 November fqddsy3m,
 * joining Rain Man, landed 0.1 s into seg 2 with seg 1 coming in; seg 1 came
 * in all the same, 4.1 MB at 06:20:00.19, and only then seg 2, in 1.8 s, 0.44
 * s after the room had got to the landing. A landing counts on its segment
 * being fetched from the moment it lands.
 */
export const LAND_INTO_SEGMENT_S = HLS_LOOKUP_TOLERANCE_S + 0.05;

/**
 * Where a follower going a little past the room lands: at `targetS`, unless
 * that leaves only a sliver of its segment to play — less than three seconds
 * of it, and less than half — when it lands at the start of the next segment
 * instead, if that is no further than `limitS`. A segment is fetched whole,
 * so a landing at the end of one fetched all of it for a moment of picture,
 * and stopped for the next: the test page's host, back from a pop-out,
 * landed 0.82 seconds from the end of a four-second segment, played them,
 * and stopped for two.
 */
export function landingFor(
  targetS: number,
  segments: ReadonlyArray<{ start: number; duration: number }> | null | undefined,
  limitS: number,
  nextInTime = false,
): number {
  // A landing worked out from the speed (landingBySizeOf's `checked`) has
  // the segment after it coming before the room gets there: nothing to stop
  // for, and the next segment's start only made it wait. On 16 December a
  // viewer back on its own audio track, its segments coming at 600 Mbps,
  // landed 1.7 s before its segment's end, was moved 3 s past the room, and
  // sat out "Catching up to host · 3 s" (harness "Messages").
  if (nextInTime) return targetS;
  if (!segments?.length) return targetS;
  const i = segments.findIndex((s) => targetS >= s.start && targetS < s.start + s.duration);
  if (i < 0 || i + 1 >= segments.length) return targetS;
  const here = segments[i];
  const leftS = here.start + here.duration - targetS;
  if (leftS >= LAND_MIN_LEFT_S || leftS >= here.duration / 2) return targetS;
  const landS = segments[i + 1].start + LAND_INTO_SEGMENT_S;
  return landS <= limitS ? landS : targetS;
}

/** How far past where it lands a follower looks for a segment that would come too late — see landingBySize. */
export const LAND_LOOK_AHEAD_S = 20;
/** The share of the speed segments came at that a landing counts on, and the seconds it keeps to spare. */
const LAND_SPEED_MARGIN = 0.8;
const LAND_SPARE_S = 1;

/**
 * Whether a follower landing at `fromS`, with picture held from there to
 * `heldEndS`, plays on without stopping: each segment after what is held,
 * fetched one after another from now at `bytesPerS` less a fifth, in
 * LAND_SPARE_S before the picture gets to it, over the LAND_LOOK_AHEAD_S
 * past the landing — the care landingBySize takes past the room, taken at
 * the room. False with nothing held there, or no sizes or speed to go by.
 *
 * Short of the three seconds a start asks for (copyStart enoughToStart), a
 * catch-up used to go past the room however fast the rest would come. On 11
 * December a viewer following the host onto a burned-in subtitle had 2.5 s
 * of picture past the room in hand and its next segment a tenth of a second
 * away; it went 2.8 s past the room, missed those 2.8 s of film, and waited
 * there two seconds with its picture in.
 */
export function playsOnFromHeld(
  fromS: number,
  heldEndS: number,
  segments: ReadonlyArray<{ start: number; duration: number; bytes: number | null; cached?: boolean }> | null | undefined,
  bytesPerS: number | null,
): boolean {
  if (!(heldEndS > fromS) || !segments?.length || !bytesPerS || bytesPerS <= 0) return false;
  const speed = bytesPerS * LAND_SPEED_MARGIN;
  let doneS = 0;
  for (const seg of segments) {
    // Held, or behind the landing.
    if (seg.start + seg.duration <= heldEndS + 0.05) continue;
    if (seg.start > fromS + LAND_LOOK_AHEAD_S) break;
    if (!seg.cached) {
      if (!seg.bytes || seg.bytes <= 0) return false;
      doneS += seg.bytes / speed;
    }
    // When the picture gets to it, played on from the landing.
    if (doneS + LAND_SPARE_S > Math.max(seg.start, heldEndS) - fromS) return false;
  }
  return true;
}

/**
 * Where a follower going past the room lands, by the sizes of the segments it
 * will play: at `targetS`, or further past the room `roomS` — no further than
 * `limitS` — if, fetched one after another from now at `bytesPerS` (less a
 * fifth), the segment it lands in or one in the LAND_LOOK_AHEAD_S after it
 * would come in after the room got to it, and the picture with it. The lead
 * before went by the time the last segment took, whatever its size: on 13
 * October a page back from a pop-out landed 3.7 s past the room, the last
 * page's last segment having taken 1.8 s, where the segment it landed in was
 * 26 MB and took 9.5 s; the room went by it, and it was jumped ahead twice.
 *
 * A segment after the one it lands in is needed when the room gets to it,
 * wherever before it the landing is, so a heavy one is only ever got past by
 * landing beyond it, at the start of the next. Unchanged with no speed to go
 * by, or no sizes; and where nothing within the limit would do, as far past
 * the room as the segment it lands in needs alone (catchUpLeadS).
 *
 * A segment `cached` — out of the browser's cache, as a page back from a
 * pop-out finds the page before's (lib/segmentParts inBrowserCache) — comes
 * in no time, so a landing on what is cached can be the room's own place, a
 * second past it. On 14 October three pages back had their next 30 to 40
 * seconds there and landed 3, 7 and 11 seconds past the room all the same,
 * by the speed of the bot, and waited that long for it with the picture in.
 * With no speed to go by, one that isn't cached is taken to come too late.
 *
 * With the sizes and a speed to go by, the search starts at the room itself,
 * not at `targetS` — the guess (catchUpLeadS) for when there is no telling,
 * which only ever moved the landing further. On 17 October a viewer whose
 * first segment took 16 s was sent the guess's most, 20 s past the room, and
 * sat out all 20; what it landed in needed 18 of them, and on a faster
 * connection a few would have done.
 *
 * A `firstGo` — a player whose picture has just come in, after joining or a
 * skip, that hasn't stopped since — goes by the speed as it came, needs only
 * the segment after the one it lands in to come in time, and lands no further
 * than FIRST_GO_MAX_LEAD_S past the room. The care is for a player that has
 * stopped again after landing, whose connection is shown not to keep up.
 */
export function landingBySize(
  targetS: number,
  roomS: number,
  segments: ReadonlyArray<{ start: number; duration: number; bytes: number | null; cached?: boolean; leadInBytes?: number | null }> | null | undefined,
  bytesPerS: number | null,
  limitS: number,
  firstGo = false,
): number {
  return landingBySizeOf(targetS, roomS, segments, bytesPerS, limitS, firstGo).atS;
}

/**
 * landingBySize, and whether the landing was worked out from the sizes and
 * the speed (`checked`): the segments after it, the next at least, then
 * known to come before the room gets to them — see landingFor.
 */
export function landingBySizeOf(
  targetS: number,
  roomS: number,
  segments: ReadonlyArray<{ start: number; duration: number; bytes: number | null; cached?: boolean; leadInBytes?: number | null }> | null | undefined,
  bytesPerS: number | null,
  limitS: number,
  firstGo = false,
): { atS: number; checked: boolean } {
  const guess = (atS: number) => ({ atS, checked: false });
  if (firstGo) {
    limitS = firstGoLimitS(limitS, roomS);
    targetS = Math.min(targetS, limitS);
  }
  if (!segments?.length) return guess(targetS);
  const speed = bytesPerS && bytesPerS > 0 ? bytesPerS * (firstGo ? 1 : LAND_SPEED_MARGIN) : null;
  /** Seconds a segment takes to come in, fetched now; null when there is no telling. */
  const ownS = (s: { bytes: number | null; cached?: boolean }): number | null =>
    s.cached ? 0 : speed && s.bytes && s.bytes > 0 ? s.bytes / speed : null;
  /**
   * The same for the segment a landing is in, which can only be played from
   * once the pieces before it in its group have come too, if it is a piece of
   * a copy's long segment (lib/keyframeGroups leadInBytes).
   */
  const takesS = (s: { bytes: number | null; cached?: boolean; leadInBytes?: number | null }): number | null => {
    const own = ownS(s);
    if (own === null || s.leadInBytes === undefined || s.leadInBytes === 0) return own;
    return speed && s.leadInBytes !== null ? own + s.leadInBytes / speed : null;
  };
  const segmentAt = (t: number) => segments.findIndex((s) => t >= s.start && t < s.start + s.duration);
  const nearS = roomS + LAND_SPARE_S;
  const near = nearS < targetS ? segmentAt(nearS) : -1;
  const startS = near >= 0 && takesS(segments[near]) !== null ? nearS : targetS;
  const first = segmentAt(startS);
  if (first < 0 || takesS(segments[first]) === null) return guess(targetS);
  for (let i = first; i < segments.length; i++) {
    const seg = segments[i];
    const fromS = i === first ? startS : seg.start + LAND_INTO_SEGMENT_S;
    if (fromS > limitS) break;
    const inS = takesS(seg);
    if (inS === null) break;
    // The ones after it, each needed when the room gets to it.
    let doneS = inS;
    let fits = true;
    for (let j = i + 1; j < segments.length && segments[j].start < fromS + LAND_LOOK_AHEAD_S && !(firstGo && j > i + 1); j++) {
      const s = ownS(segments[j]);
      if (s === null) {
        // A size not known goes as it always did; a speed not known can't
        // say an uncached segment will come in time.
        if (!speed && !segments[j].cached) fits = false;
        break;
      }
      doneS += s;
      if (doneS > segments[j].start - roomS - LAND_SPARE_S) { fits = false; break; }
    }
    if (!fits) continue;
    // And the one it lands in, by the time the room gets to the landing —
    // and far enough into it that it is that one the player fetches.
    const landS = Math.max(fromS, roomS + inS + LAND_SPARE_S, seg.start + LAND_INTO_SEGMENT_S);
    if (landS < seg.start + seg.duration && landS <= Math.max(limitS, seg.start + LAND_INTO_SEGMENT_S)) return { atS: landS, checked: true };
  }
  const firstSeg = segments[first];
  const alone = roomS + catchUpLeadS(
    !firstSeg.cached && bytesPerS && firstSeg.bytes ? ((firstSeg.bytes + (firstSeg.leadInBytes ?? 0)) / bytesPerS) * 1000 : null,
  );
  return guess(clearOfSegmentStart(Math.max(targetS, Math.min(alone, limitS)), segments));
}

/**
 * `t`, or LAND_INTO_SEGMENT_S into the segment it falls in if it is nearer
 * that segment's start: a landing there leaves hls.js fetching the segment
 * before, if it was, as the place is within its lookup tolerance of that
 * one's end — Rain Man's join on 4 November (LAND_INTO_SEGMENT_S). A landing
 * moved to the next segment went that far into it; one worked out from the
 * speed, the room's place and a second to spare could fall anywhere in its
 * segment, its first moments too, and the segment before came first, on the
 * one download a landing leaves.
 */
export function clearOfSegmentStart(
  t: number,
  segments: ReadonlyArray<{ start: number; duration: number }> | null | undefined,
): number {
  const seg = segments?.find((s) => t >= s.start && t < s.start + s.duration);
  return seg && t < seg.start + LAND_INTO_SEGMENT_S ? seg.start + LAND_INTO_SEGMENT_S : t;
}

/**
 * The furthest past the room a player whose picture has just come in, after
 * joining or a skip, goes to wait for it: a first go (landingBySize). On
 * 4 November four went 14 to 20 s past the room and had their picture in 2 to
 * 8 s, then sat on "Catching up to host" for the rest: on main ixvgp8mo went
 * 14.3 s past and had its picture in 2.3, and unhdosjp 16.4 and 6.3; on bot 2
 * yo52s4nx 19.4 and 8.0; and on 2 November 6wovzu6q 20 and 4.3. Each went by
 * its first segment's speed. That segment came while the others in the room
 * were still filling their buffers at full speed, before they eased off for
 * it, and ixvgp8mo's spent 1.7 of its 3.8 s waiting for the bot's first
 * answer. ixvgp8mo's next segments came at 7 and 31 Mbps against the 4.3 it
 * went by, and unhdosjp's at 12, 7 and 10 against 6.7. The longest any join
 * took to get its picture was 8 s, on a PC running three Discord clients. One
 * that comes too late stops, and lands again with the care of a second go.
 */
export const FIRST_GO_MAX_LEAD_S = 8;

/** The limit `limitS` of a first go's landing, `roomS` the room's place: FIRST_GO_MAX_LEAD_S past it at most. */
export function firstGoLimitS(limitS: number, roomS: number): number {
  return Math.min(limitS, roomS + FIRST_GO_MAX_LEAD_S);
}

/**
 * How long after a stream's first picture a stop of it is a first go too —
 * no further than FIRST_GO_MAX_LEAD_S past the room. On 7 November two
 * viewers of Avatar Aang stopped for want of data 23 s after its stream
 * began and landed 20.0 and 18.9 s past the room, sitting that long on the
 * loading screen. A stop again after that one goes further if it must
 * (secondGoLanding).
 */
export const EARLY_STOP_MS = 60_000;

/** Whether a stop, the first since a catch-up (`again` false), `shownAtMs` the stream's first picture, is a first go. */
export function stopIsFirstGo(again: boolean, shownAtMs: number, nowMs: number): boolean {
  return !again && shownAtMs > 0 && nowMs - shownAtMs < EARLY_STOP_MS;
}

/**
 * The furthest past the room a second go goes — a player that stopped again
 * after landing past it (landingBytesPerS `again`) — unless the segment there
 * needs longer than that to come in. It goes by the speed of the last few
 * seconds, and slower than the stream, all of the next 20 s coming in time
 * (LAND_LOOK_AHEAD_S) put it far past the room: on 6 November ax0ywjio, on
 * the 12 Mbps copy of 20578 just after taking that quality, went by 9.2 Mbps
 * and landed 22.8 s past the room. Its picture there came in 2.3 s, the next
 * segments at 16.8 Mbps, and it sat 20.3 s on the loading screen with its
 * picture in. One whose connection is that slow stops again, and lands again.
 */
export const SECOND_GO_MAX_LEAD_S = 12;

/**
 * Where a second go lands: `landS`, landingBySize's, if it is no further than
 * SECOND_GO_MAX_LEAD_S past the room `roomS`. Else at the start of the
 * segment that limit falls in, or as far into it as that segment needs to come
 * in, at `bytesPerS` less a fifth, before the room gets there; and if it needs
 * longer than the limit, as far as it needs, never past `landS`. With no
 * speed or size to go by, at the limit.
 */
export function secondGoLanding(
  landS: number,
  roomS: number,
  segments: ReadonlyArray<{ start: number; duration: number; bytes: number | null; cached?: boolean; leadInBytes?: number | null }> | null | undefined,
  bytesPerS: number | null,
): number {
  const capS = roomS + SECOND_GO_MAX_LEAD_S;
  if (landS <= capS) return landS;
  const seg = segments?.find((s) => capS >= s.start && capS < s.start + s.duration);
  if (!seg) return capS;
  const speed = bytesPerS && bytesPerS > 0 ? bytesPerS * LAND_SPEED_MARGIN : null;
  const needS = seg.cached ? roomS + LAND_SPARE_S
    : speed && seg.bytes && seg.bytes > 0 ? roomS + (seg.bytes + (seg.leadInBytes ?? 0)) / speed + LAND_SPARE_S
    : null;
  if (needS === null) return capS;
  if (needS > capS) return Math.min(landS, needS);
  return Math.max(seg.start + LAND_INTO_SEGMENT_S, needS);
}

/**
 * A segment's download time, `ms`, less its wait for the bot's first answer,
 * `firstByteMs`: the time its bytes took, which is the connection's speed. The
 * wait is the bot's, and each segment after waits a fraction of it.
 */
export function transferMs(ms: number, firstByteMs: number | undefined): number {
  return firstByteMs !== undefined && firstByteMs > 0 && firstByteMs < ms ? ms - firstByteMs : ms;
}

/** How far back a segment from the bot counts towards a landing's speed, and the least of one that does — see landingBytesPerS. */
export const LAND_FASTEST_WITHIN_MS = 60_000;
export const LAND_FASTEST_MIN_BYTES = 1_000_000;

/**
 * The speed a landing past the room goes by (landingBySize), bytes a second:
 * how fast things came in over the last few seconds, `windowBytesPerS` — or
 * the fastest of the segments of a megabyte or more that came from the bot in
 * the last minute, `segments`, if that is faster.
 *
 * The last few seconds before a stop are, as often as not, the start of a
 * stream or of a skip: both players asking the bot for their first segments at
 * once, and the bot starting the stream. It is not the connection. On 21
 * October a viewer on 20176 skipped to 45:23 got its segments at 19, 18, 10
 * and 5 Mbps, stopped, and went 20.6 s past the room by the last of them; the
 * next two came at 17.5, and it sat 18 s with its picture in. Half the
 * landings that day were like it: 11 to 18 s spent waiting with the picture
 * in, past film the viewer never saw.
 *
 * Not on a second go (`again`): a viewer that stopped again having landed by
 * the fastest has a connection slower than that now, and goes by the window.
 */
export function landingBytesPerS(
  windowBytesPerS: number | null,
  segments: ReadonlyArray<{ at: number; bytes: number; ms: number }>,
  nowMs: number,
  again = false,
): number | null {
  if (again) return windowBytesPerS;
  let fastest: number | null = null;
  for (const s of segments) {
    if (nowMs - s.at > LAND_FASTEST_WITHIN_MS || s.bytes < LAND_FASTEST_MIN_BYTES || !(s.ms > 0)) continue;
    const bps = (s.bytes * 1000) / s.ms;
    if (fastest === null || bps > fastest) fastest = bps;
  }
  if (fastest === null) return windowBytesPerS;
  return windowBytesPerS !== null && windowBytesPerS > fastest ? windowBytesPerS : fastest;
}

/**
 * Whether a segment that came in `bytes` in `ms` came out of the browser's
 * cache — faster than any player's connection to the bot — and so says
 * nothing of how fast the next will come. A page back from a pop-out finds the
 * last page's segments there (lib/segmentParts).
 */
export function cameFromCache(bytes: number, ms: number): boolean {
  return bytes > 0 && (bytes * 8) / Math.max(1, ms) / 1000 > CACHE_MBPS;
}
/** Faster than this, a segment came out of the cache — see cameFromCache. */
const CACHE_MBPS = 200;

/** Where the last segment's download time is kept across a reload. */
const LAST_SEGMENT_KEY = "pdt:lastSegmentMs";
/** How long it is worth anything: a connection changes. */
const LAST_SEGMENT_FOR_MS = 10 * 60_000;

/**
 * Keep how long this player's last segment took, for the page that replaces
 * this one — Discord's pop-out reloads the activity, and the new page knew
 * nothing of the connection: casey popped out on 12 October and landed six
 * seconds ahead of the room, where a 29 MB segment needed 5.6 to come.
 */
export function rememberSegmentMs(ms: number, now = Date.now(), bytesPerS: number | null = null): void {
  try {
    localStorage.setItem(LAST_SEGMENT_KEY, JSON.stringify({
      ms: Math.round(ms), at: now, ...(bytesPerS && bytesPerS > 0 ? { bps: Math.round(bytesPerS) } : {}),
    }));
  } catch {
    // Storage unavailable: the next page guesses, as it did.
  }
}

/** The last segment's download time from a page before this one, if recent. */
export function recentSegmentMs(now = Date.now()): number | null {
  try {
    const kept = JSON.parse(localStorage.getItem(LAST_SEGMENT_KEY) ?? "null") as { ms?: number; at?: number } | null;
    if (!kept || !(Number(kept.ms) > 0) || !(now - Number(kept.at) < LAST_SEGMENT_FOR_MS)) return null;
    return Number(kept.ms);
  } catch {
    return null;
  }
}

/** How fast segments came in, bytes a second, on a page before this one, if recent — see landingBySize. */
export function recentSegmentBytesPerS(now = Date.now()): number | null {
  try {
    const kept = JSON.parse(localStorage.getItem(LAST_SEGMENT_KEY) ?? "null") as { bps?: number; at?: number } | null;
    if (!kept || !(Number(kept.bps) > 0) || !(now - Number(kept.at) < LAST_SEGMENT_FOR_MS)) return null;
    return Number(kept.bps);
  } catch {
    return null;
  }
}

/**
 * How far past the room a follower catching up with it aims, so that it is
 * there when the room is: its own seek takes time, as long as it takes this
 * device to decode its way from the keyframe before the place to the place —
 * the longest of its last few seeks to picture it already had. On 23 October
 * casey's picture came in after a skip in The Punisher once the room had
 * gone on; it went to where the room was, took three seconds to get there,
 * found the room gone on again, went again, and took two more: seven seconds
 * of the episode jumped over and twelve without a picture. Catch-up seeks
 * from 21 to 23 October took from a tenth of a second to three.
 */
export function seekLeadS(seeksMs: readonly number[]): number {
  const recent = seeksMs.slice(-SEEKS_KEPT);
  if (recent.length === 0) return SEEK_LEAD_UNKNOWN_S;
  return Math.min(MAX_SEEK_LEAD_S, Math.max(...recent) / 1000);
}
/** Seeks that seekLeadS goes by, the latest. */
const SEEKS_KEPT = 3;
/**
 * Before this device has seeked to picture it had: none, and where the room
 * is, as before — most devices seek in a fifth of a second, and a second's
 * aim past the room would be a second's frozen picture to them. Its first
 * seek is kept, on the device, for every one after.
 */
export const SEEK_LEAD_UNKNOWN_S = 0;
/** Longer than this, a seek waited on more than the decoder. */
export const MAX_SEEK_LEAD_S = 4;
/** Where they are kept: the device's decoder is the same on the next page. */
const SEEKS_KEY = "pdt:seekMs";

/** This device's last few seeks to picture it had, milliseconds, oldest first. */
export function recentSeeksMs(): number[] {
  try {
    const kept = JSON.parse(localStorage.getItem(SEEKS_KEY) ?? "[]") as unknown;
    return Array.isArray(kept) ? kept.filter((ms): ms is number => typeof ms === "number" && ms >= 0).slice(-SEEKS_KEPT) : [];
  } catch {
    return [];
  }
}

/**
 * How long this device usually takes to find a picture it holds after a
 * skip, ms: the middle of the seeks kept (SEEKS_KEPT), so one slow one among
 * quick ones doesn't count; null before it has any. Said to the server with
 * each "clock", which dates a start after a skip for it (services/sync.ts
 * startAllowance).
 */
export function usualFindMs(seeksMs: readonly number[]): number | null {
  const recent = [...seeksMs.slice(-SEEKS_KEPT)].sort((a, b) => a - b);
  return recent.length ? recent[Math.floor((recent.length - 1) / 2)] : null;
}

/** Add one, and keep the latest; what seekLeadS goes by after it. */
export function rememberSeekMs(seeksMs: readonly number[], ms: number): number[] {
  const next = [...seeksMs, Math.round(ms)].slice(-SEEKS_KEPT);
  try {
    localStorage.setItem(SEEKS_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: this page still goes by them.
  }
  return next;
}

/** A seek to picture already here this long or longer: the device decodes its way to a place slowly. */
export const SLOW_SEEK_MS = 1_000;

/**
 * Whether this device's seeks are slow (SLOW_SEEK_MS): one of its last few,
 * or the one it is still on, `inFlightMs` along.
 */
export function seeksSlow(seeksMs: readonly number[], inFlightMs = 0): boolean {
  return inFlightMs >= SLOW_SEEK_MS || seeksMs.slice(-SEEKS_KEPT).some((ms) => ms >= SLOW_SEEK_MS);
}

/**
 * How far into a segment a landing on its keyframe goes: the listed start can
 * be a little before the first frame (32:29.70 against 32:29.82 on 23
 * October), and a landing a hair before it decodes the whole segment before.
 */
export const KEYFRAME_INTO_S = 0.25;
/** The longest a slow seeker waits on a keyframe for the room; further, and it seeks where the room will be (seekLeadS). */
export const MAX_KEYFRAME_WAIT_S = 8;

/**
 * Where a follower whose seeks are slow (seeksSlow) catches up with the room:
 * just into the first segment that starts past it, to wait there — or null
 * when none starts within MAX_KEYFRAME_WAIT_S.
 *
 * Every segment starts on a keyframe — a copy is cut at the film's own, an
 * encode forces one at each — and a seek decodes from the keyframe before the
 * place to the place. On casey's computer that goes at about the film's own
 * speed: catch-ups four seconds into a segment took over three on 23 and 24
 * October, the room had gone on when they landed, and it went again — three
 * jumps in seven seconds coming back to The Punisher at 22:52, two after a
 * skip to 5:36 with eight seconds of frozen picture. No aim past the room
 * mends that, as the further it aims the more there is to decode. Onto a
 * keyframe there is next to nothing.
 */
export function keyframeLanding(
  roomS: number,
  segments: ReadonlyArray<{ start: number; duration: number; gap?: boolean }> | null | undefined,
): number | null {
  const next = segments?.find((s) => !s.gap && s.start + KEYFRAME_INTO_S > roomS);
  if (!next || next.start - roomS > MAX_KEYFRAME_WAIT_S) return null;
  return next.start + KEYFRAME_INTO_S;
}

/** Closer than this to its segment's start, a seek says nothing of the decoder — see seekTimed. */
const KEYFRAME_NEAR_S = 0.5;

/**
 * Whether a seek to picture already here goes towards seeksSlow: not one
 * landed on a keyframe (keyframeLanding), which is quick on any device, and a
 * few of which would leave the slow ones out of the last few kept.
 * `fromKeyS`: how far into its segment it went, or null when not known.
 */
export function seekTimed(fromKeyS: number | null): boolean {
  return fromKeyS === null || fromKeyS >= KEYFRAME_NEAR_S;
}

/**
 * A seek to picture in the browser's buffer, timed: how long it took, and how
 * far into its keyframe group it went (null when not known). Only those: one
 * into what the segment loader holds waits on its hand-over too, and one into
 * nothing on a download. On 16 December a viewer's seek into what its loader
 * held took 1.0 s, was taken for its decoder, and every catch-up after went
 * to the next keyframe, up to 5.9 s past the room, and stood there.
 */
export interface TimedSeek {
  ms: number;
  fromKeyS: number | null;
}
/** Where they are kept, as the plain times are (recentSeeksMs). */
const SEEK_COSTS_KEY = "pdt:seekCosts";

/** This device's last few timed seeks, with how far into their groups they went, oldest first. */
export function recentSeekCosts(): TimedSeek[] {
  try {
    const kept = JSON.parse(localStorage.getItem(SEEK_COSTS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(kept)) return [];
    return kept
      .filter((x): x is TimedSeek => !!x && typeof x === "object" && typeof (x as TimedSeek).ms === "number" && (x as TimedSeek).ms >= 0 &&
        ((x as TimedSeek).fromKeyS === null || typeof (x as TimedSeek).fromKeyS === "number"))
      .slice(-SEEKS_KEPT);
  } catch {
    return [];
  }
}

/** Add one, and keep the latest. */
export function rememberSeekCost(seeks: readonly TimedSeek[], ms: number, fromKeyS: number | null): TimedSeek[] {
  const next = [...seeks, { ms: Math.round(ms), fromKeyS: fromKeyS === null ? null : Number(fromKeyS.toFixed(2)) }].slice(-SEEKS_KEPT);
  try {
    localStorage.setItem(SEEK_COSTS_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: this page still goes by them.
  }
  return next;
}

/** What any seek costs besides decoding: one onto a keyframe took 7 to 42 ms in Discord on 16 December. */
export const SEEK_OVERHEAD_S = 0.05;

/**
 * Seconds this device takes to decode a second of film, from the keyframe on:
 * the most its last few timed seeks say, from those that went far enough
 * into their group to say anything (KEYFRAME_NEAR_S). Null when none did.
 * A keyframe inside the group, nearer the place than its start, makes a seek
 * read cheaper than it is; the most of a few is the safe one to go by.
 */
export function decodeCostPerS(seeks: readonly TimedSeek[]): number | null {
  const costs = seeks
    .slice(-SEEKS_KEPT)
    .filter((x) => x.fromKeyS !== null && x.fromKeyS >= KEYFRAME_NEAR_S)
    .map((x) => Math.max(0, x.ms / 1000 - SEEK_OVERHEAD_S) / (x.fromKeyS as number));
  return costs.length ? Math.max(...costs) : null;
}

/** Decoding slower than this, seconds per second of film, no aim past the room gets there before it: onto a keyframe. */
export const MAX_AIMED_COST_PER_S = 0.8;
/** How much more than the decode is reckoned to take a catch-up allows, and a little besides. */
const AIM_MARGIN = 1.25;
const AIM_PAD_S = 0.05;

/**
 * Where a follower behind the room goes inside what it holds, so that its
 * picture is there when the room is — by how fast this device decodes
 * (decodeCostPerS) and how far into its keyframe group the place is: a seek
 * decodes from the group's keyframe to the place, and the further past the
 * room it aims the more there is to decode. So far past the room that the
 * decode is done before the room gets there — or just onto the next keyframe,
 * where there is next to nothing to decode, if that comes sooner. In one
 * move: on 16 December, in Discord, a viewer whose seeks went at about eight
 * times the film's speed aimed by how long its last seek took, at a place
 * deeper into the group, came in behind again, and moved again — two and
 * three moves after a skip, 1 s and more without its picture moving. Null when
 * the place's group isn't known, or neither lands within reach.
 */
export function aimedCatchUp(
  roomS: number,
  groups: ReadonlyArray<{ start: number; duration: number; gap?: boolean }> | null | undefined,
  costPerS: number,
): { atS: number; onKey: boolean } | null {
  if (!groups || !(costPerS >= 0)) return null;
  const group = groups.find((g) => !g.gap && roomS >= g.start - 0.05 && roomS < g.start + g.duration);
  if (!group) return null;
  const next = groups.find((g) => !g.gap && g.start > roomS + 0.05);
  const intoS = Math.max(0, roomS - group.start);
  let aimed: number | null = null;
  if (costPerS < MAX_AIMED_COST_PER_S) {
    const leadS = ((SEEK_OVERHEAD_S + costPerS * intoS) / (1 - costPerS)) * AIM_MARGIN + AIM_PAD_S;
    if (leadS <= MAX_SEEK_LEAD_S && (!next || roomS + leadS < next.start)) aimed = roomS + leadS;
  }
  let onKey: number | null = null;
  if (next && next.start - roomS <= MAX_KEYFRAME_WAIT_S) {
    const atS = next.start + KEYFRAME_INTO_S;
    const needS = (SEEK_OVERHEAD_S + costPerS * KEYFRAME_INTO_S) * AIM_MARGIN + AIM_PAD_S;
    if (atS - roomS >= needS) onKey = atS;
  }
  if (aimed !== null && (onKey === null || aimed <= onKey)) return { atS: aimed, onKey: false };
  if (onKey !== null) return { atS: onKey, onKey: true };
  return null;
}

/**
 * play() for a window a browser may not let start before something in it is
 * clicked (NotAllowedError). Refused with sound, it starts without
 * (`soundHeldBack`), which most browsers allow. Refused even without — the
 * Firefox pop-out on 4 November at 09:58, which sat paused behind "Loading…"
 * for 45 s until play was pressed — it says so (`refused`), for the page to
 * ask for the click. Either way the refusal still reaches whoever called.
 */
export function playAskingWhenRefused<T extends { muted: boolean }>(
  play: (this: T) => Promise<void>,
  on: { soundHeldBack: () => void; refused: () => void },
): (this: T) => Promise<void> {
  const refusal = (err: unknown) => (err as { name?: string } | null)?.name === "NotAllowedError";
  return function (this: T): Promise<void> {
    return play.call(this).catch((err: unknown) => {
      if (!refusal(err)) throw err;
      if (this.muted) {
        on.refused();
        throw err;
      }
      this.muted = true;
      on.soundHeldBack();
      return play.call(this).catch((again: unknown) => {
        if (refusal(again)) on.refused();
        throw again;
      });
    });
  };
}
