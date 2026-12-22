/**
 * How a viewer closes a small gap to the room: by playing a little faster or
 * slower, which nobody sees, instead of seeking, which everybody does.
 *
 * Every change of speed can be heard, though. At any speed but 1 the browser
 * stretches the sound to keep its pitch, and it starts and stops doing that
 * with each change. Until 4 November a viewer was nudged whenever it was more
 * than 0.35 s from the room, at a speed worked out again on every heartbeat.
 * The room's heartbeat is always a little old when it arrives, so a viewer in
 * step with the host reads a few tenths of a second ahead. On main on
 * 4 November the two viewers in from the start of the film sat at 0.29 to
 * 0.44 s ahead and went to 0.99 and back to 1 from the first heartbeat on, and
 * a viewer heard the sound go strange on joining.
 *
 * Since 3 December the room is read to within hundredths: the server's
 * clock by round trip (lib/serverClock), the host's heartbeat counted on
 * from when it was sent and a viewer's from when the server sent it on
 * (roomPositionNow). The nudge plays only while the film is quiet
 * (lib/quietSound), so no speed is heard: it keeps one speed while a gap of
 * more than half a second closes, then eases to 3% for the last stretch.
 *
 * Until 22 December a nudge started past 0.15 s and ran until within 0.05 s,
 * and a viewer that landed 0.08 s off stayed so: a third of 6,256 readings in
 * steady play were 0.05 to 0.15 s from the room, for minutes at a time, 45 at
 * the longest. It starts past 0.05 s now, at the user's request, and closes
 * the gap whole. Two things keep so small a one from starting nudge after
 * nudge. It has to be there at three heartbeats in a row: the reading moves
 * 0.01 s between two of them (95 in 100), but now and then one is off on its
 * own. And a nudge ends itself as it gets to the room (nudgeDone, looked at
 * by quietSound as it plays) rather than at the next heartbeat: they are five
 * seconds apart, in which 3% is 0.15 s, and it would run past the room and
 * come back, over and over, for as long as a scene is quiet.
 */

/**
 * Within this of the room a viewer has landed in step: what a skip, a join or
 * a wait goes by, where closer would take a seek or a stop, which is seen
 * (Player SYNC_TOLERANCE_S). Past it, a nudge starts at the first reading.
 */
export const IN_STEP_S = 0.15;
/** Further than this from the room at NUDGE_START_BEATS heartbeats in a row, a nudge starts. */
export const NUDGE_START_S = 0.05;
export const NUDGE_START_BEATS = 3;
/** Once nudging, it stops this close to the room. */
export const NUDGE_DONE_S = 0.01;
/** Largest speed change: 8% closes 4 s in under a minute. */
export const MAX_RATE_ADJUST = 0.08;
/** Smallest: 3% closes 0.05 s in 1.7 s of quiet, where a nudge scaled to so
 *  small a gap would hardly move it before the sound came back: of ten
 *  seconds in a film, 1.3 are quiet (median, 15 to 22 December). */
export const MIN_RATE_ADJUST = 0.03;
/** Under this gap a running nudge eases to the speed the gap calls for. */
export const NUDGE_EASE_S = 0.5;
/** The gap at which the nudge reaches MAX_RATE_ADJUST; past it a seek takes over. */
export const NUDGE_FULL_SCALE_S = 4;
/** Never start speeding up into a buffer thinner than this: catching up is what drains it. */
export const NUDGE_MIN_BUFFER_S = 6;
/** A catch-up under way keeps going down to this much buffer, so a buffer
 *  hovering at 6 s doesn't start and stop one on every heartbeat. */
export const NUDGE_KEEP_BUFFER_S = 3;

/**
 * How many heartbeats in a row have found the viewer past NUDGE_START_S on the
 * same side, this one included: positive ahead of the room, negative behind,
 * from `before`, what it was at the last.
 */
export function apartBeats(aheadS: number, before: number): number {
  if (!(Math.abs(aheadS) > NUDGE_START_S)) return 0;
  const side = aheadS > 0 ? 1 : -1;
  return before * side > 0 ? before + side : side;
}

/** Whether a nudge at `rate` has got to the room, or past it. */
export function nudgeDone(aheadS: number, rate: number): boolean {
  return (rate < 1 ? aheadS : -aheadS) <= NUDGE_DONE_S;
}

/**
 * The speed to play at, `aheadS` ahead of the room (behind it when negative),
 * playing at `rate` now with `bufferAheadS` loaded in front of the playhead,
 * `beats` heartbeats in a row having found it apart (apartBeats). 1 when
 * there's nothing to close, or nothing to catch up into.
 */
export function nudgedRate(aheadS: number, rate: number, bufferAheadS: number, beats = 0): number {
  const gap = Math.abs(aheadS);
  const slowing = aheadS > 0;
  // Already nudging this way: a nudge the other way is a new one.
  const nudging = rate !== 1 && (rate < 1) === slowing;
  if (!(gap > (nudging ? NUDGE_DONE_S : Math.abs(beats) >= NUDGE_START_BEATS ? NUDGE_START_S : IN_STEP_S))) return 1;
  if (!slowing && !(bufferAheadS >= (nudging ? NUDGE_KEEP_BUFFER_S : NUDGE_MIN_BUFFER_S))) return 1;
  const adjust = Math.max(MIN_RATE_ADJUST, MAX_RATE_ADJUST * Math.min(1, gap / NUDGE_FULL_SCALE_S));
  const target = Math.round((1 + (slowing ? -1 : 1) * adjust) * 1000) / 1000;
  // Held at its speed while a gap of more than half a second closes,
  // stronger only once it has grown; then eased to the last stretch's speed,
  // so it doesn't run past the room.
  if (nudging && gap > NUDGE_EASE_S && Math.abs(target - 1) < Math.abs(rate - 1) + 0.005) return rate;
  if (nudging && Math.abs(target - rate) < 0.0005) return rate;
  return target;
}
