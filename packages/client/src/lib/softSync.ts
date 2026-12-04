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
 * (lib/quietSound), so no speed is heard, and every viewer is held within
 * 0.15 s of the room: a nudge starts past that, keeps one speed while a gap
 * of more than half a second closes, then eases to 3% for the last stretch
 * and runs until within 0.05 s.
 */

/** Further than this from the room, a nudge starts. */
export const NUDGE_START_S = 0.15;
/** Once nudging, it stops this close to the room. */
export const NUDGE_DONE_S = 0.05;
/** Largest speed change: 8% closes 4 s in under a minute. */
export const MAX_RATE_ADJUST = 0.08;
/** Smallest: 3% closes a tenth of a second in 3.3 s of quiet, where a nudge
 *  scaled to so small a gap would hardly move it before the sound came back. */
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
 * The speed to play at, `aheadS` ahead of the room (behind it when negative),
 * playing at `rate` now with `bufferAheadS` loaded in front of the playhead.
 * 1 when there's nothing to close, or nothing to catch up into.
 */
export function nudgedRate(aheadS: number, rate: number, bufferAheadS: number): number {
  const gap = Math.abs(aheadS);
  const slowing = aheadS > 0;
  // Already nudging this way: a nudge the other way is a new one.
  const nudging = rate !== 1 && (rate < 1) === slowing;
  if (!(gap > (nudging ? NUDGE_DONE_S : NUDGE_START_S))) return 1;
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
