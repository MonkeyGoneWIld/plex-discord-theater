/**
 * A pause everybody stops on together, on one frame.
 *
 * A pause reaches the other players through Discord's proxy a trip after it
 * is pressed, and they play on meanwhile: on 17 December at 23:23:51 UTC the
 * host's pause reached the viewer 257 ms after the host's picture stopped,
 * and the viewer was 0.25 s past the host's frame. Going back to it after
 * that shows the picture move backwards, whether by a cut or a fade (the
 * user, 17 December: the fade "is really bad actually, not acceptable").
 *
 * So the pause is set a trip ahead instead: the host's picture plays on to a
 * frame the room's word gets to everybody before, and every player stops on
 * it as it comes to it. Nothing goes back, nothing is played twice, and
 * nothing is skipped. The server says how far ahead (`pauseLeadMs`, with
 * each "clock"): the host's way to it and the furthest watching player's way
 * from it, and a little to spare.
 */

/** Within this of the room's frame, a player is on it: half a frame at 24 fps. */
export const ON_FRAME_S = 0.02;
/**
 * Further from the room's frame than this, a player stops where it is rather
 * than playing on to it: the furthest a pause is set ahead (the server's
 * PAUSE_LEAD_MAX_MS) and a player's ordinary lag behind the room, with room.
 */
export const RUN_ON_MAX_S = 1.5;
/** A frame at 24 fps, till a player has seen two of its own frames go by. */
export const DEFAULT_FRAME_S = 1 / 24;

/** Seconds a player playing at `currentS` plays on to stop on `atS`, or null to stop at once. */
export function runOnToS(currentS: number, atS: number): number | null {
  if (!(atS > 0) || !Number.isFinite(currentS)) return null;
  const ahead = atS - currentS;
  return ahead > ON_FRAME_S && ahead <= RUN_ON_MAX_S ? ahead : null;
}

/**
 * Whether the frame just shown, starting at `frameAtS`, is the last before
 * the next would pass `atS`: the frame the room stops on, or one already
 * past it if the frame for it was dropped.
 */
export function stopsOnThisFrame(frameAtS: number, frameS: number, atS: number): boolean {
  return frameAtS + frameS > atS + 0.0005;
}

/** One frame's length, from two frames shown one after the other, or what it was. */
export function frameLength(lastAtS: number | null, nowAtS: number, wasS: number): number {
  if (lastAtS === null) return wasS;
  const d = nowAtS - lastAtS;
  // One frame apart, not two: with a frame dropped between them, a frame
  // read as two would stop the picture a frame early.
  return d > 0.008 && d < 0.07 ? d : wasS;
}

/** Where the host's pause is set: `leadMs` on from its picture, or right there with nobody else to wait for. */
export function hostPauseAtS(currentS: number, leadMs: number | null, rate = 1): number {
  if (leadMs === null || !(leadMs > 0)) return currentS;
  return currentS + (leadMs / 1000) * (rate > 0 ? rate : 1);
}
