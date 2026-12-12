/**
 * The room's snapshot against this player's own word on what plays.
 *
 * A connection's first answer from the room is a snapshot of it ("state", the
 * answer to its join). Anything this player says of what plays on that
 * connection before the snapshot comes back — a play, pause, resume, seek or
 * stop — the room heard after it had answered the join, so the snapshot is the
 * room from before that word, and taken as the room it undoes it here.
 *
 * On 11 December a host's stream was in 18 ms after its page opened: its
 * "play" went out first, the snapshot of the empty room came back after it,
 * and the host, sure nothing was playing, never said its picture was ready.
 * The room waited for it for good (harness "New joiner, fast").
 */

/** What a player says of what plays, where and whether. */
const SAYS_WHAT_PLAYS = new Set(["play", "pause", "resume", "seek", "stop"]);

export class SnapshotFence {
  private due = false;
  private said = false;

  /** A new connection: its snapshot is to come, and nothing said on it yet. */
  opened(): void {
    this.due = true;
    this.said = false;
  }

  /** Something sent on the connection. */
  sent(type: string | undefined): void {
    if (this.due && type !== undefined && SAYS_WHAT_PLAYS.has(type)) this.said = true;
  }

  /**
   * The snapshot is in: whether this player said what plays on this connection
   * before it came, in which case what plays is kept as this player said.
   */
  arrived(): boolean {
    const said = this.said;
    this.due = false;
    this.said = false;
    return said;
  }
}

/** The parts of the room a player's own word on what plays decides. */
export const OWN_WORD_FIELDS = [
  "ratingKey", "title", "subtitles", "playing", "position", "positionAt",
  "hostWaiting", "hostSwitching", "hlsSessionId", "sessionOffset", "variant",
] as const;

/**
 * The room as the snapshot has it (`next`), with what plays, where and whether
 * kept as this player had it (`prev`) when it said so before the snapshot came.
 */
export function keepOwnWord<T extends Record<(typeof OWN_WORD_FIELDS)[number], unknown>>(
  next: T,
  prev: T,
  saidFirst: boolean,
): T {
  if (!saidFirst) return next;
  const kept = { ...next };
  for (const field of OWN_WORD_FIELDS) kept[field] = prev[field];
  return kept;
}
