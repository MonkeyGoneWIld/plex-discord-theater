/**
 * Telling the room's answer to this player's own pause, resume or play apart
 * from a reply to something it said before it.
 *
 * The room numbers every change of play state (its transport revision). A
 * player that pauses, resumes or starts something takes the new state at
 * once, and the room answers with a revision past the one the player knew.
 * A reply already on its way — the answer to a host heartbeat sent a moment
 * before the press — carries the old number and the old state. Taken, it
 * undid the press: on 11 December the host resumed Dorohedoro at 32.40 s, a
 * heartbeat sent 180 ms earlier came back saying "paused", the host let go of
 * its hold on the picture, and the room ran without it. Everyone else started
 * at once; the host sat paused for 4.8 s until its next heartbeat was turned
 * away as stale, and the viewer then stood still for 5 s to let it catch up.
 */

/** What this player last told the room about playing, and when. */
export interface SentTransport {
  playing: boolean;
  /** The room's revision when it was sent; undefined if none was known yet. */
  revision: number | undefined;
  at: number;
}

/**
 * What to do with a "transport-state" from the room, given what this player
 * last sent: "answer" when it is the room's word after that (or nothing is
 * pending), "stale" when it is a reply from before it that says otherwise and
 * is to be left alone. Only for `graceMs` after sending: a press the room
 * never answered can't hold the player's idea of the room for longer.
 */
export function transportReply(
  sent: SentTransport | null,
  revision: number | undefined,
  playing: boolean,
  now: number,
  graceMs: number,
): "answer" | "stale" {
  if (!sent || revision === undefined) return "answer";
  if (sent.revision === undefined || revision > sent.revision) return "answer";
  if (playing === sent.playing) return "answer";
  return now - sent.at < graceMs ? "stale" : "answer";
}

/** Whether a reply ends the wait for the room's answer to what was sent. */
export function answersSent(sent: SentTransport | null, revision: number | undefined): boolean {
  if (!sent || revision === undefined) return false;
  return sent.revision === undefined || revision > sent.revision;
}
