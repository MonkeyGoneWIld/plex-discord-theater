/**
 * The "Buffering a lot?" hint (lib/bufferingOffer): offered only when a
 * player plainly can't keep its buffer and won't without a lower quality, and
 * taken down soon after the buffering stops.
 */
import { addSample, connectionKbps, dropOlderThan, offerLower, SAMPLE_BUCKET_MS, shortWhileHeld, starvedNow, takeOfferDown, type PlayerNow } from "../src/lib/bufferingOffer";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const S = 1000;
/** The seconds of stalls lasting `lengths` seconds, `gapS` apart, ending at `end`. */
function stalls(lengths: number[], gapS: number, end: number): number[] {
  const at: number[] = [];
  let t = end - (lengths.reduce((a, b) => a + b, 0) + gapS * (lengths.length - 1)) * S;
  for (const n of lengths) {
    for (let i = 0; i < n; i++) at.push(t + i * S);
    t += (n + gapS) * S;
  }
  return at;
}
const playing: PlayerNow = {
  isHost: false, hostHoldingRoom: false, roomPlaying: true, paused: false, seeking: false,
  bufferAheadS: 9, readyState: 4, waitingOutStall: false, loading: false, heldShort: false,
};

console.log("\n— a stalled second —");
// 4 November, 20:32: a viewer took over a stream while the room waited for its
// host, kept the host's "the room waits for me" from it, and every second it
// played after counted as a stall: offered a lower quality every 12 s.
check("a viewer playing, with the room's wait for its host left over, isn't stalled",
  starvedNow({ ...playing, hostHoldingRoom: true }), false);
check("the host whose picture holds the room is", starvedNow({ ...playing, isHost: true, hostHoldingRoom: true }), true);
check("nothing in hand and nothing to show is", starvedNow({ ...playing, bufferAheadS: 0.1, readyState: 2 }), true);
check("a pause counts neither way", starvedNow({ ...playing, paused: true }), null);
const waitingPast = { ...playing, paused: true, seeking: true, bufferAheadS: 0, readyState: 1 };
check("a wait past the room for the data a stall wanted is, seeking and paused",
  starvedNow({ ...waitingPast, waitingOutStall: true }), true);
check("and with its picture in, still waiting for the room",
  starvedNow({ ...waitingPast, waitingOutStall: true, seeking: false, bufferAheadS: 6, readyState: 4 }), true);
check("not a wait past the room on joining", starvedNow(waitingPast), null);
check("not with the room paused", starvedNow({ ...waitingPast, waitingOutStall: true, roomPlaying: false }), null);
// 22 December, 18:57:44, a 64 Mbps film: the room held for its host, and the
// viewer beside it stopped with 2.4 s in hand.
const held = { ...playing, paused: true, bufferAheadS: 2.4 };
check("a viewer stopped for its host, short itself, is", starvedNow({ ...held, heldShort: true }), true);
const inHold = { picture: true, ready: false, bufferAheadS: 2.4, ended: false };
check("  with its picture in and 2.4 s in hand, or none and nothing", [shortWhileHeld(inHold), shortWhileHeld({ ...inHold, picture: false, bufferAheadS: 0.1 })], [true, true]);
check("  not with enough to go on by the host's rule", shortWhileHeld({ ...inHold, ready: true, bufferAheadS: 6 }), false);
check("  nor with 15 s, as far as it may fetch beside a host with little", shortWhileHeld({ ...inHold, bufferAheadS: 15 }), false);
check("  nor a decoder stuck with the buffer in front of it, or the film's end", [shortWhileHeld({ ...inHold, picture: false, bufferAheadS: 9 }), shortWhileHeld({ ...inHold, ended: true, bufferAheadS: 0 })], [false, false]);
check("one with enough in hand only waits for its host", starvedNow({ ...held, bufferAheadS: 9 }), null);
check("nor with the room paused", starvedNow({ ...held, heldShort: true, roomPlaying: false }), null);
// Three offers to hosts, 15 to 22 December, were made of nothing but skips.
check("a host holding the room for its own skip, or a stream's first picture, is loading",
  starvedNow({ ...playing, isHost: true, hostHoldingRoom: true, loading: true }), null);
check("and a viewer the same", starvedNow({ ...held, heldShort: true, loading: true }), null);

console.log("\n— when it is offered —");
const now = 10_000_000;
// 22 December, 21:55:53: 24 s in one piece, at 5 Mbps of 24.7.
check("for one long stall, on a connection plainly short of the stream", offerLower(stalls([13], 0, now), now, 24693, 5000), true);
check("not for one on a connection that nearly carries it", offerLower(stalls([15], 0, now), now, 20000, 19000), false);
check("nor for one with nothing measured", offerLower(stalls([15], 0, now), now, 20000, null), false);
check("not for two short ones", offerLower(stalls([3, 3], 30, now), now, 20000, 8000), false);
check("not for a few short ones, under 12 s in all", offerLower(stalls([2, 2, 2, 2, 2], 20, now), now, 20000, 8000), false);
// 5 November, Pirates of the Caribbean: 26 s over two stretches before it
// came, 43 s after the stalls began.
check("for two that come back, 12 s in all", offerLower(stalls([6, 6], 15, now), now, 24693, 10500), true);
check("for stalls that keep coming, on a connection short of the stream",
  offerLower(stalls([7, 7, 7], 30, now), now, 20000, 8000), true);
check("and with nothing measured, on the stalls alone", offerLower(stalls([7, 7, 7], 30, now), now, 20000, null), true);
check("not when the connection carries more than the stream: the stalls are something else",
  offerLower(stalls([7, 7, 7], 30, now), now, 11686, 21657), false);

console.log("\n— 12 Angry Men, 5 November, the laptop —");
// Its own HEVC stream, 19953 kbps, came in at 8 to 15 Mbps. From the log, in
// seconds after 01:49:46: stalls while playing, and the waits past the room
// each stall went on to (the second-long seek after a wait counts neither way).
{
  const stalled: Array<[number, number]> = [[3.2, 4.8], [60.3, 61.1], [64.1, 65.4], [73.2, 73.4],
    [76.4, 77.4], [86.4, 86.5], [92.5, 93.9], [132.3, 132.7], [150.7, 151.5], [154.6, 155.7]];
  const waits: Array<[number, number]> = [[4.8, 18.5], [65.4, 69.7], [93.9, 99.7], [155.7, 159.7], [161.2, 177.7]];
  const seeking: Array<[number, number]> = [[69.7, 70.5], [159.7, 161.2]];
  const inside = (spans: Array<[number, number]>, t: number) => spans.some(([a, b]) => t >= a && t < b);
  const t0 = 20_000_000;
  const seconds: number[] = [];
  let offeredAt: number | null = null;
  for (let t = 0; t <= 180; t++) {
    const now = t0 + t * S;
    const state: PlayerNow = inside(waits, t) ? { ...waitingPast, waitingOutStall: true }
      : inside(seeking, t) ? { ...playing, seeking: true, bufferAheadS: 0, readyState: 1 }
      : inside(stalled, t) ? { ...playing, bufferAheadS: 0.06, readyState: 2 }
      : { ...playing, bufferAheadS: 3 };
    if (starvedNow(state) !== true) continue;
    seconds.push(now);
    if (offeredAt === null && offerLower(seconds, now, 19953, 12600)) offeredAt = t;
  }
  check("five stalls and their waits, 3 minutes: offered", offeredAt !== null, true);
  check("in its first, 15 s long at 63% of the stream (a minute in, until 22 December)", offeredAt !== null && offeredAt <= 18, true);
}

console.log("\n— host and viewer both short of a 64 Mbps film, 22 December —");
// The viewer's side, in seconds: held with the room for the host, and short
// itself for the first of it. It was asked nothing in ten minutes.
{
  const holds: Array<[number, number, number]> = [[8, 20, 28], [92, 105, 121], [178, 192, 210]]; // from, short until, room goes on
  const run = (viewer: boolean) => {
    const seconds: number[] = [];
    for (let t = 0; t <= 240; t++) {
      const hold = holds.find(([a, , b]) => t >= a && t < b);
      const state: PlayerNow = !hold ? { ...playing, isHost: !viewer, bufferAheadS: 3 }
        : viewer ? { ...held, heldShort: t < hold[1] }
        : { ...held, isHost: true, hostHoldingRoom: true };
      if (starvedNow(state) !== true) continue;
      seconds.push(now + t * S);
      if (offerLower(seconds, now + t * S, 63800, 33000)) return t;
    }
    return null;
  };
  check("both are asked, in the first hold", [run(false), run(true)], [19, 19]);
  const waits = Array.from({ length: 30 }, (_, i) => starvedNow({ ...held, heldShort: i < 2 })).filter(Boolean).length;
  check("a viewer short for 2 s of a hold isn't near it (17 December)", waits, 2);
}

console.log("\n— what the connection brings in —");
{
  // Pirates of the Caribbean, 5 November: 10.5 Mbps over three minutes, in
  // ten-second stretches of 2 to 23, the last 8 s of them at 7.9.
  const t0 = 30_000_000;
  const samples: Array<[number, number]> = [];
  const earlierBytes = (10_500_000 * 180 - 7_900_000 * 8) / 172 / 8;
  for (let t = 0; t < 172; t++) samples.push([t0 + t * S, earlierBytes]);
  for (let t = 172; t < 180; t++) samples.push([t0 + t * S, 7_900_000 / 8]);
  check("over the last three minutes, not the last 8 s", connectionKbps(samples, t0 + 180 * S, t0 - 60 * S), 10500);
  const young: Array<[number, number]> = [];
  for (let t = 0; t < 30; t++) young.push([t0 + t * S, 12_000_000 / 8]);
  check("a stream 30 s old, over its 30 s", connectionKbps(young, t0 + 30 * S, t0), 12000);
  const old: Array<[number, number]> = [[t0, 50_000_000], [t0 + 200 * S, 1_000_000]];
  connectionKbps(old, t0 + 200 * S, t0 - 600 * S);
  check("what came in over three minutes ago is dropped", old.length, 1);
}

console.log("\n— when it goes —");
const seen = 20 * S;
check("8 s after the last stall, with 6 s in hand", takeOfferDown(now - 8 * S, now, 6, seen), true);
check("not 3 s after one, with little in hand", takeOfferDown(now - 3 * S, now, 4, seen), false);
check("at once, with 16 s in hand and the film going", takeOfferDown(now - 2 * S, now, 16, seen), true);
check("not while the film stands still, however much is in hand", takeOfferDown(now, now, 40, seen), false);
check("not with nothing in hand, however long since", takeOfferDown(now - 60 * S, now, 1, seen), false);
// 22 December, 19:49:44: gone 4 s after it came, with 15.7 s in hand.
check("not before it has been on a screen for 10 s", [takeOfferDown(now - 4 * S, now, 15.7, 4 * S), takeOfferDown(now - 10 * S, now, 15.7, 10 * S)], [false, true]);
check("unseen for three minutes without a stall, it goes", takeOfferDown(now - 180 * S, now, 30, 0), true);

console.log("\n— chunks recorded by the quarter second (12 December: a 4K page held still for 53 s) —");
{
  const t0 = 1_000_000;
  // Three minutes of 4K in 32 parts: 400 chunks a second of 13 KB, about 42 Mbps.
  const byChunk: Array<[number, number]> = [];
  const byBucket: Array<[number, number]> = [];
  for (let i = 0; i < 180 * 400; i++) {
    const at = t0 + Math.floor(i * 2.5);
    byChunk.push([at, 13_125]);
    addSample(byBucket, at, 13_125);
  }
  check("at most one entry a quarter second", byBucket.length <= Math.ceil((180 * S) / SAMPLE_BUCKET_MS), true);
  check("and no bytes lost", byBucket.reduce((n, [, b]) => n + b, 0), byChunk.reduce((n, [, b]) => n + b, 0));
  const now = t0 + 180 * S;
  const a = connectionKbps(byChunk.slice(), now, t0 - 600 * S);
  const b = connectionKbps(byBucket, now, t0 - 600 * S);
  check("the same speed, near enough (within 0.5%)", a !== null && b !== null && Math.abs(a - b) / a < 0.005, true);
  check("about 42 Mbps", b !== null && Math.abs(b - 42_000) < 500, true);
  const back: Array<[number, number]> = [[t0 + 1000, 5]];
  addSample(back, t0, 7);
  check("a chunk stamped before the last: its own entry", back.length, 2);
}

console.log("\n— old entries dropped all at once —");
{
  const t0 = 5_000_000;
  const big: Array<[number, number]> = [];
  // A burst of 600 thousand chunks, all past the window now, then 10 recent.
  for (let i = 0; i < 600_000; i++) big.push([t0 + (i % 1000), 1]);
  for (let i = 0; i < 10; i++) big.push([t0 + 400_000 + i, 1]);
  const from = performance.now();
  dropOlderThan(big, t0 + 400_100, 180_000);
  const ms = performance.now() - from;
  check("only the recent ten left", big.length, 10);
  check(`in well under a second (${ms.toFixed(0)} ms)`, ms < 250, true);
  const kept: Array<[number, number]> = [[100, 1], [200, 1], [300, 1]];
  dropOlderThan(kept, 300, 150);
  check("an entry exactly at the window's edge stays", kept.map(([t]) => t), [200, 300]);
  const none: Array<[number, number]> = [];
  dropOlderThan(none, 1, 1);
  check("nothing to drop: nothing", none.length, 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
