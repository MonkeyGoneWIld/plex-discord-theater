/**
 * The "Buffering a lot?" hint: when a player's stalls say its connection
 * can't carry the stream, so a lower quality is offered (lib/quality,
 * lowerQualityFor), and when it has caught up again and the hint goes.
 *
 * The player asks once a second, while the room plays. Every player goes by
 * its own seconds, host and viewers alike, and is asked for itself: a lower
 * quality is a stream of its own, and moves nobody else.
 */

/** Stalls further back than this are forgotten. */
export const OFFER_WINDOW_MS = 180_000;
/**
 * Offered for stalls that come back: this many, apart, within the window, and
 * this many seconds stalled in all. Until 4 November 12 s of any kind within
 * two minutes offered it, a join's or a seek's wait included; then 20 s over
 * three stalls, and on 5 November Pirates of the Caribbean stalled for 43 s
 * before it came.
 *
 * Or for one stall as long, on a connection plainly short of the stream
 * (PLAINLY_SHORT). A join, a skip and a new stream's loading no longer count
 * at all (`loading`), which is what the second stall was asked for: on 17 and
 * 22 December two viewers sat 24 s in one piece without enough picture, at 20
 * Mbps of 68 and 5 of 25, and were asked nothing.
 */
export const OFFER_STALLS = 2;
export const OFFER_STARVED_S = 12;
export const PLAINLY_SHORT = 0.8;
/** Seconds stalled further apart than this are separate stalls. */
const SAME_STALL_GAP_MS = 2_000;
/**
 * A connection carrying this much more than the stream needs is not why it
 * stalls, and a lower quality won't help: on 4 November a viewer bringing in
 * 14 to 24 Mbps for an 11.7 Mbps stream was offered 10 Mbps four times.
 */
export const CARRIES_MARGIN = 1.2;
/** The hint goes once this long has passed since the last stall, with
 *  CALM_BUFFER_S in hand — or at once, with HEALTHY_BUFFER_S in hand. It was
 *  20 s and 10 s, or 30 s in hand, and stayed up long after it was over. */
export const CALM_MS = 8_000;
export const CALM_BUFFER_S = 5;
export const HEALTHY_BUFFER_S = 15;
/** But not before it was on a screen this long, to be read and answered: of
 *  15 of them, 15 to 22 December, six were gone within 13 s, one in 4. */
export const LEAST_SEEN_MS = 10_000;

/** This player, this second. */
export interface PlayerNow {
  isHost: boolean;
  /** What this player last told the room as its host: its picture isn't
   *  moving, so the room waits for it. */
  hostHoldingRoom: boolean;
  roomPlaying: boolean;
  paused: boolean;
  seeking: boolean;
  bufferAheadS: number;
  readyState: number;
  /** A viewer whose picture stopped for want of data, gone past the room to
   *  wait there for it (Player's catchUpAfterStop), and waiting still. */
  waitingOutStall: boolean;
  /** This stream has shown no picture yet, or a skip's is still coming. */
  loading: boolean;
  /** A viewer stopped with the room while the room waits for its host, and
   *  short of what it needs in hand itself (Player's readyToGo). */
  heldShort: boolean;
}

/**
 * Whether the picture is stopped this second for want of data; null when the
 * second counts neither way (paused, seeking, the room not playing). A host
 * short of picture holds the whole room, its own video paused with
 * everybody's: buffering too — Firefox, hosting on 24 October, held the room
 * 21 s and was offered nothing.
 *
 * So is a viewer waiting, paused and seeking, past the room for the data its
 * picture stopped for: on 5 November a laptop on 12 Angry Men, short of a
 * 20 Mbps stream, stopped five times in three minutes and waited 44 s that
 * way. Only the second or so before each wait counted, and it was never
 * offered.
 *
 * And so is a viewer stopped with the room for its host while it is short
 * itself. With both of them short, the host runs out first and stops the
 * room, and only the host's seconds counted: of 15 to 22 December, all four
 * hosts in trouble were asked and one viewer of five. On 22 December, on a
 * 64 Mbps film at 29 to 39, the host was asked four times and the viewer
 * beside it never, short for 149 s of the 267 it stood still. A viewer with
 * enough in hand only waits for its host, and that is not buffering.
 *
 * A stream's first picture and a skip's are loading, for a host too: three of
 * its 14 offers in those days were made of nothing else.
 */
export function starvedNow(p: PlayerNow): boolean | null {
  if (p.loading) return null;
  if (p.roomPlaying && (p.waitingOutStall || (!p.isHost && p.heldShort))) return true;
  // The host's only: a viewer that took over a stream while the room waited
  // for its host kept the word, and every second it played after counted.
  const holdingRoom = p.isHost && p.hostHoldingRoom && !p.seeking;
  if (!holdingRoom && (!p.roomPlaying || p.paused || p.seeking)) return null;
  return holdingRoom || (p.bufferAheadS < 0.5 && p.readyState < 3);
}

/** Under this in hand, with no picture to go on from, a player is short. More, and it is a decoder that has lost its place. */
const HELD_SHORT_S = 3;

/**
 * Whether a viewer stopped with the room for its host is short of data
 * itself: `picture` for a picture in to go on from, and `ready` for enough in
 * hand behind it by the host's own rule (Player's readyToGo). Not with
 * HEALTHY_BUFFER_S in hand, whatever that rule asks for after a few stops:
 * beside a host with little, a player is let fetch no further (lib/evenShare),
 * and would be short for as long as it waited, on any connection.
 */
export function shortWhileHeld(p: { picture: boolean; ready: boolean; bufferAheadS: number; ended: boolean }): boolean {
  if (p.ended || p.bufferAheadS >= HEALTHY_BUFFER_S) return false;
  return p.picture ? !p.ready : p.bufferAheadS < HELD_SHORT_S;
}

/**
 * Whether to offer a lower quality, from the seconds this player was stalled
 * (`starvedAt`, oldest first, within OFFER_WINDOW_MS) and what is arriving
 * against what the stream needs, kbps (null for not known).
 */
export function offerLower(
  starvedAt: number[],
  now: number,
  streamKbps: number | null,
  arrivingKbps: number | null,
): boolean {
  const recent = starvedAt.filter((t) => now - t < OFFER_WINDOW_MS);
  if (recent.length < OFFER_STARVED_S) return false;
  let separate = 1;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i] - recent[i - 1] > SAME_STALL_GAP_MS) separate++;
  }
  const plainlyShort = streamKbps !== null && arrivingKbps !== null && arrivingKbps < streamKbps * PLAINLY_SHORT;
  if (separate < OFFER_STALLS && !plainlyShort) return false;
  // Not measured, it goes by the stalls alone.
  if (streamKbps !== null && arrivingKbps !== null && arrivingKbps >= streamKbps * CARRIES_MARGIN) return false;
  return true;
}

/** Under this long a stream has too little behind it to say much. */
const LEAST_MEASURED_MS = 8_000;

/**
 * What this player's connection has brought in, kbps: all it downloaded over
 * the window, or since its stream started if that's sooner, from `samples`
 * as [when (ms), bytes]; null with nothing. Old entries are dropped as it
 * goes. The last 8 s alone swing too far — on 5 November, at 2 to 23 Mbps
 * in ten-second stretches, they read 7.9 Mbps on a connection that had
 * brought in 10.5 over three minutes, and 4 Mbps was suggested.
 */
export function connectionKbps(samples: Array<[number, number]>, nowMs: number, streamSinceMs: number): number | null {
  dropOlderThan(samples, nowMs, OFFER_WINDOW_MS);
  if (samples.length === 0) return null;
  const spanMs = Math.max(LEAST_MEASURED_MS, Math.min(OFFER_WINDOW_MS, nowMs - streamSinceMs));
  const bytes = samples.reduce((n, [, b]) => n + b, 0);
  return Math.round((bytes * 8) / spanMs);
}

/**
 * Downloads come in as chunks, hundreds a second in 4K with 32 parts at
 * once; recorded one entry a chunk, three minutes of them were tens of
 * thousands, and more after a skip at full speed. They are recorded by the
 * quarter second instead: at most 720 entries in the window.
 */
export const SAMPLE_BUCKET_MS = 250;

/** A chunk of `bytes` downloaded at `atMs`, into the quarter second it came in. */
export function addSample(samples: Array<[number, number]>, atMs: number, bytes: number): void {
  const last = samples[samples.length - 1];
  if (last && atMs >= last[0] && atMs - last[0] < SAMPLE_BUCKET_MS) last[1] += bytes;
  else samples.push([atMs, bytes]);
}

/**
 * Drop the entries more than `windowMs` before `nowMs`, all at once. Dropped
 * one at a time with shift, a list past about sixteen thousand entries moved
 * itself whole for each: on 12 December, in Discord, a 4K viewer's page held
 * still for 3 s, then 35 and 53, letting go of a burst of chunks once a
 * second (lib/timerWatch named this check).
 */
export function dropOlderThan(samples: Array<[number, number]>, nowMs: number, windowMs: number): void {
  let i = 0;
  while (i < samples.length && nowMs - samples[i][0] > windowMs) i++;
  if (i > 0) samples.splice(0, i);
}

/**
 * Whether the hint, up, should go: the buffering that raised it is over.
 * `stillAt` is when this player last stood still with the room's film meant
 * to run, short of data or not: a buffer that fills while nothing plays from
 * it shows nothing about the connection. `seenMs` is how long the hint has
 * been on a screen; after OFFER_WINDOW_MS without a stall it goes unseen.
 */
export function takeOfferDown(stillAt: number, now: number, bufferAheadS: number, seenMs: number): boolean {
  if (now - stillAt < SAME_STALL_GAP_MS) return false;
  if (seenMs < LEAST_SEEN_MS && now - stillAt < OFFER_WINDOW_MS) return false;
  const calm = now - stillAt >= CALM_MS && bufferAheadS >= CALM_BUFFER_S;
  return calm || bufferAheadS >= HEALTHY_BUFFER_S;
}
