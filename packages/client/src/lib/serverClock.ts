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
 *
 * Either clock can be set while a room plays: Windows' time service set the
 * test PC's forward by 1.0 to 1.3 s every hour and a half or two on 15
 * December. A trip read before is then wrong by the step, and the shortest
 * of the last few trips stayed the reading for up to two minutes: a host
 * stamped every heartbeat 1.19 s early, the server carried the room on that
 * much ahead of it, and a viewer played 1.1 s ahead of the host until the
 * check ended. So every trip is kept against this device's steady clock
 * (performance.now), which no setting moves, and a step of this device's
 * clock is taken off what it said; one that can't agree with a newer one,
 * within half of each trip, was read before the server's clock (or one this
 * browser hadn't caught up with yet) was set, and goes; an older one counts
 * for less as it ages; and the server is asked every five seconds, not
 * fifteen (useSync).
 */

const SAMPLES = 8;
/** The stamps' offsets, each with clockSetMs as it was heard — see offsetNow. */
const samples: Array<{ offsetMs: number; setMs: number }> = [];

const TRIPS = 8;
/** Each trip: how long it took, the server's clock less this device's then,
 *  clockSetMs then, and when it came by the steady clock. */
const trips: Array<{ rttMs: number; offsetMs: number; setMs: number; atMs: number }> = [];

/**
 * This device's clock less its steady one (performance.now): it moves only
 * when the device's clock is set, by hand or by its time service — and then
 * by just the step, which is taken off what each trip said (offsetNow). It
 * used to drop the trips over a second's step, and kept them through any
 * smaller one, a second off.
 */
function clockSetMs(): number {
  return Date.now() - performance.now();
}
/** Under this, a change in clockSetMs is the two clocks' own steps, not a setting. */
const CLOCK_JITTER_MS = 5;
/**
 * Over this, it isn't a time service's step: a device asleep, whose steady
 * clock stood (a Mac's does) while its clock went on, or a clock set by hand
 * a long way. What was read before is dropped, and until the next trip
 * (useSync asks every five seconds, its timer going as the device wakes) messages are
 * placed at their arrival.
 */
const CLOCK_STEP_MAX_MS = 5_000;
/** What a reading says the server's clock less this device's is now, the device's clock set since or not. */
function offsetNow(reading: { offsetMs: number; setMs: number }): number {
  const stepMs = reading.setMs - clockSetMs();
  return reading.offsetMs + (Math.abs(stepMs) > CLOCK_JITTER_MS ? stepMs : 0);
}
/** Drops the readings from before a step too far to take off (CLOCK_STEP_MAX_MS). */
function forgetIfSetFar(): void {
  const now = clockSetMs();
  for (const list of [trips, samples] as Array<Array<{ setMs: number }>>) {
    for (let i = list.length - 1; i >= 0; i--) if (Math.abs(list[i].setMs - now) > CLOCK_STEP_MAX_MS) list.splice(i, 1);
  }
}
/** Two trips are both true only if they agree within half of each; this much more for the clocks' own steps. */
const AGREE_MS = 10;
/**
 * How much less an older trip counts, ms a second of its age: as far as this
 * device's steady clock and the server's can run apart. The test PC's lost
 * 29 s a day, a third of a millisecond a second.
 */
const AGEING_MS_PER_S = 0.5;

/** A message stamped `serverMs` by the server arrived at `localMs`. */
export function noteServerTime(serverMs: number, localMs = Date.now()): void {
  if (!Number.isFinite(serverMs) || !Number.isFinite(localMs)) return;
  forgetIfSetFar();
  samples.push({ offsetMs: serverMs - localMs, setMs: clockSetMs() });
  if (samples.length > SAMPLES) samples.shift();
}

/** The latest-looking stamp's offset, the device's clock set since or not; 0 before any. */
function stampsOffsetMs(): number {
  forgetIfSetFar();
  return samples.length ? Math.max(...samples.map(offsetNow)) : 0;
}

/** The server said `serverMs` to a "clock" asked at `sentMs` and heard at
 *  `heardMs`, both by this device's clock. */
export function noteRoundTrip(sentMs: number, serverMs: number, heardMs = Date.now()): void {
  const rttMs = heardMs - sentMs;
  if (!Number.isFinite(serverMs) || !Number.isFinite(rttMs) || rttMs < 0 || rttMs > 10_000) return;
  forgetIfSetFar();
  const trip = { rttMs, offsetMs: serverMs - (sentMs + heardMs) / 2, setMs: clockSetMs(), atMs: performance.now() };
  // One older that can't agree with it was read before a clock was set.
  for (let i = trips.length - 1; i >= 0; i--) {
    if (Math.abs(offsetNow(trips[i]) - trip.offsetMs) > (trips[i].rttMs + rttMs) / 2 + AGREE_MS) trips.splice(i, 1);
  }
  trips.push(trip);
  if (trips.length > TRIPS) trips.shift();
}

/** The truest recent trip's offset — the shortest, the older counting for
 *  less — or the stamps' while there is none. */
function currentOffsetMs(): number {
  forgetIfSetFar();
  if (trips.length === 0) return stampsOffsetMs();
  const now = performance.now();
  let best = trips[0];
  let bestScore = Infinity;
  for (const trip of trips) {
    const score = trip.rttMs / 2 + (Math.max(0, now - trip.atMs) / 1000) * AGEING_MS_PER_S;
    if (score < bestScore) { best = trip; bestScore = score; }
  }
  return offsetNow(best);
}

/** Whether the server has said its time yet: until it has, serverNow is this device's own clock. */
export function serverClockKnown(): boolean {
  return samples.length > 0 || trips.length > 0;
}

/** Whether the clock has been read by round trip, to within half the shortest trip. */
export function serverClockByRoundTrip(): boolean {
  forgetIfSetFar();
  return trips.length > 0;
}

/** The shortest recent round trip, ms; null before any. */
export function shortestRoundTripMs(): number | null {
  forgetIfSetFar();
  return trips.length ? Math.min(...trips.map((trip) => trip.rttMs)) : null;
}

/** The server's time now; this device's own until the server has said. */
export function serverNow(localMs = Date.now()): number {
  return localMs + currentOffsetMs();
}

/**
 * The longest a message from the server can have taken to come and still be
 * placed when it was sent (localTimeOf): as long as the room's clock is
 * carried on from a report at all (roomPositionNow's thirty seconds).
 */
export const LATE_MESSAGE_MAX_MS = 30_000;

/**
 * When, by this device's clock, the server's `serverMs` was: a heartbeat the
 * server relayed then is placed there rather than at its arrival, so the way
 * here is counted (roomPositionNow). However late it came, up to
 * LATE_MESSAGE_MAX_MS: past that, its arrival less that much, so the caller
 * can see it is too old to say where the room is now (messageTooOld). Its
 * arrival when the clock isn't read by round trip, or when it would have been
 * sent after it came.
 *
 * Late is ordinary under load. On 11 December a viewer of a 42 Mbps copy
 * heard a heartbeat 5.9 s after the server sent it, its connection full of
 * segments. Placed at its arrival, as anything over 5 s was, it said the room
 * was 5.9 s behind where it was; the viewer stopped to wait for it, and was
 * 2.8 s behind the host when the next heartbeat set it right.
 */
export function localTimeOf(serverMs: number, localMs = Date.now()): number {
  if (!serverClockByRoundTrip() || !Number.isFinite(serverMs)) return localMs;
  const ago = serverNow(localMs) - serverMs;
  if (!(ago >= 0)) return localMs;
  return localMs - Math.min(ago, LATE_MESSAGE_MAX_MS + 1);
}

/**
 * When, by this device's clock, the room started from a word the server sent
 * at `serverMs` — "the room runs", a resume, a seek: when the server sent it
 * (localTimeOf), however long it took to come. The host started then, give or
 * take its own way to the server, which is short next to a far viewer's: it
 * starts as it tells the room, or as it hears a co-host's word. It used to be
 * placed half this player's shortest trip later, as if the host's way were as
 * long as this player's: a viewer 180 ms and more away read every start 0.2 to
 * 0.3 s late and played that far behind the host until the heartbeats said so
 * (harness "Viewers far away", 12 December). One held up on the way for
 * seconds, as a heartbeat was on 11 December, still says the room has been
 * running that long, rather than that it has just begun.
 */
export function localStartOf(serverMs: number, localMs = Date.now()): number {
  return Math.min(localMs, localTimeOf(serverMs, localMs));
}

/** The furthest ahead a start the server dated is placed (localTimeOfStart): its HOST_TRIP_MAX_MS. */
export const START_AHEAD_MAX_MS = 1_000;

/**
 * When, by this device's clock, the room starts by a start the server dated
 * (`startsAt`): when the host's picture does, its way from the server after
 * the word — services/sync.ts hostStartsAt. Ahead of now, for a player nearer
 * the server than the host, by at most START_AHEAD_MAX_MS: the room stands
 * till then (roomPositionNow). Behind, as localTimeOf places it. As
 * localStartOf, at the arrival, while the clock isn't read by round trip.
 */
export function localTimeOfStart(startsAtMs: number, localMs = Date.now()): number {
  if (!serverClockByRoundTrip() || !Number.isFinite(startsAtMs)) return localMs;
  const ago = serverNow(localMs) - startsAtMs;
  return localMs - Math.max(-START_AHEAD_MAX_MS, Math.min(ago, LATE_MESSAGE_MAX_MS + 1));
}

/** Whether a message placed at `placedMs` (localTimeOf) is too old to say where the room is now. */
export function messageTooOld(placedMs: number, localMs = Date.now()): boolean {
  return localMs - placedMs > LATE_MESSAGE_MAX_MS;
}

/** For tests: forget every reading. */
export function resetServerClock(): void {
  samples.length = 0;
  trips.length = 0;
}
