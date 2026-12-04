/**
 * The room server's clock, as near as this device can tell.
 *
 * A device's own clock can be well off: on 4 November the PC that ran Part F
 * was 22 to 25 seconds slow (every log line it sent was stamped that far
 * behind the server's, and an internet clock agreed with the server), while
 * the phone in the same room was within a second. Discord shows an
 * activity's timer from the timestamps it is sent, so the PC's presence
 * timer was that far off for everyone else. Timestamps meant for other
 * devices are taken from here instead.
 *
 * Read two ways. The server stamps what it sends with its time; each stamp
 * is that time less however long the message took to arrive, so the
 * latest-looking of the last few is the nearest — still early by the way
 * here. And by round trip (the "clock" message): the server's time, asked
 * for and back with the asking's own stamp, sits in the middle of the trip,
 * and the shortest of the last few trips is the truest. Once there is one,
 * it is the clock: a room held within 0.15 s of its host can't be read a
 * tenth of a second early (3 December).
 */

const SAMPLES = 8;
const samples: number[] = [];
let offsetMs = 0;

const TRIPS = 8;
const trips: Array<{ rttMs: number; offsetMs: number }> = [];

/** A message stamped `serverMs` by the server arrived at `localMs`. */
export function noteServerTime(serverMs: number, localMs = Date.now()): void {
  if (!Number.isFinite(serverMs) || !Number.isFinite(localMs)) return;
  samples.push(serverMs - localMs);
  if (samples.length > SAMPLES) samples.shift();
  offsetMs = Math.max(...samples);
}

/** The server said `serverMs` to a "clock" asked at `sentMs` and heard at
 *  `heardMs`, both by this device's clock. */
export function noteRoundTrip(sentMs: number, serverMs: number, heardMs = Date.now()): void {
  const rttMs = heardMs - sentMs;
  if (!Number.isFinite(serverMs) || !Number.isFinite(rttMs) || rttMs < 0 || rttMs > 10_000) return;
  trips.push({ rttMs, offsetMs: serverMs - (sentMs + heardMs) / 2 });
  if (trips.length > TRIPS) trips.shift();
}

/** The shortest recent trip's offset, or the stamps' while there is none. */
function currentOffsetMs(): number {
  if (trips.length === 0) return offsetMs;
  let best = trips[0];
  for (const trip of trips) if (trip.rttMs < best.rttMs) best = trip;
  return best.offsetMs;
}

/** Whether the server has said its time yet: until it has, serverNow is this device's own clock. */
export function serverClockKnown(): boolean {
  return samples.length > 0 || trips.length > 0;
}

/** Whether the clock has been read by round trip, to within half the shortest trip. */
export function serverClockByRoundTrip(): boolean {
  return trips.length > 0;
}

/** The shortest recent round trip, ms; null before any. */
export function shortestRoundTripMs(): number | null {
  return trips.length ? Math.min(...trips.map((trip) => trip.rttMs)) : null;
}

/** The server's time now; this device's own until the server has said. */
export function serverNow(localMs = Date.now()): number {
  return localMs + currentOffsetMs();
}

/**
 * When, by this device's clock, the server's `serverMs` was: a heartbeat the
 * server relayed then is placed there rather than at its arrival, so the way
 * here is counted (roomPositionNow). Its arrival when the clock isn't read by
 * round trip, or the answer is out of all reason.
 */
export function localTimeOf(serverMs: number, localMs = Date.now()): number {
  if (!serverClockByRoundTrip() || !Number.isFinite(serverMs)) return localMs;
  const ago = serverNow(localMs) - serverMs;
  return ago >= 0 && ago <= 5_000 ? localMs - ago : localMs;
}

/** For tests: forget every reading. */
export function resetServerClock(): void {
  samples.length = 0;
  trips.length = 0;
  offsetMs = 0;
}
