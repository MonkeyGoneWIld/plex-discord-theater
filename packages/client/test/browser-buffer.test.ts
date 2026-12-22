/**
 * The browser's buffer filled by what fits in it (lib/browserBuffer), sized as
 * Dune's 4K copy is: 24 to 45 MB for every four seconds, in pieces of about
 * 12 MB. What it does to the frames shown is checked in the browser, on a
 * stream laid out the same (test/heavy-copy.html).
 */
import {
  BROWSER_BUFFER_BYTES, LEAST_BUFFER_BYTES, bytesBetween, fitsAheadS, keepWithinBuffer, roomAfterRefusal,
} from "../src/lib/browserBuffer";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const MB = 1e6;
const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

// Forty pieces of 1.5 s and 12 MB: 64 Mbps.
const heavy = Array.from({ length: 40 }, (_, i) => ({ start: i * 1.5, duration: 1.5, bytes: 12 * MB }));
// And a stream of 12 Mbps, 6 MB for every 4 s.
const light = Array.from({ length: 100 }, (_, i) => ({ start: i * 4, duration: 4, bytes: 6 * MB }));

console.log("\n— what fits —");
check("bytes between two places, a segment part way in by its share", bytesBetween(heavy, 0.75, 3.75), 24 * MB);
check("  unknown when a size is", bytesBetween([{ start: 0, duration: 4, bytes: null }], 0, 4), null);
check("a stream as heavy as Dune: eleven pieces from where the buffer starts, not two minutes",
  round1(fitsAheadS(heavy, 6, 3, 140 * MB)), round1(3 + 11 * 1.5 - 6 - 0.05));
check("  with nothing kept behind, more of it ahead", round1(fitsAheadS(heavy, 6, 6, 140 * MB)), round1(11 * 1.5 - 0.05));
check("an ordinary stream: no limit but the usual one", fitsAheadS(light.slice(0, 20), 4, 0, 140 * MB), Infinity);
check("the next one is always asked for, however big", fitsAheadS([
  { start: 0, duration: 10, bytes: 100 * MB }, { start: 10, duration: 10, bytes: 100 * MB }, { start: 20, duration: 10, bytes: 100 * MB },
], 5, 0, 140 * MB), 14.95);
check("no sizes in the playlist: by seconds, as before", fitsAheadS([{ start: 0, duration: 4, bytes: null }], 1, 0, 140 * MB), null);
check("refused with 100 MB held: a little under that from then on", roomAfterRefusal(140 * MB, 100 * MB), 92 * MB);
check("  never under what the smallest phone holds", roomAfterRefusal(140 * MB, 5 * MB), LEAST_BUFFER_BYTES);
check("  and never more than before", roomAfterRefusal(50 * MB, 100 * MB), 50 * MB);

console.log("\n— held to it as it plays —");
{
  const held = { from: 0, to: 9 };
  const video = {
    currentTime: 1, seeking: false,
    buffered: { get length() { return 1; }, start: () => held.from, end: () => held.to },
  };
  const handlers = new Map<string, Array<(e: string, d: unknown) => void>>();
  const flushed: number[] = [];
  const hls = {
    config: { maxBufferLength: 120, maxMaxBufferLength: 120 },
    on: (event: string, fn: (e: string, d: unknown) => void) => handlers.set(event, [...(handlers.get(event) ?? []), fn]),
    trigger: (_e: string, d: { endOffset: number }) => { flushed.push(d.endOffset); held.from = d.endOffset; },
  };
  const say = (event: string, d: unknown = {}) => handlers.get(event)?.forEach((f) => f(event, d));
  const told: Array<{ aheadS: number; roomMB: number | null }> = [];
  let sizes = true;
  keepWithinBuffer(hls as never, () => video as never, {
    fragments: () => heavy.map((s, i) => ({ ...s, url: `/x/${i}.m4s` })), bytesOf: () => (sizes ? 12 * MB : null),
    backS: () => 5, mostS: 120, onRefused: (d) => told.push(d),
  });
  say("hlsLevelLoaded");
  check("before anything is refused, hls.js is held to what fits", round1(hls.config.maxBufferLength), round1(11 * 1.5 - 1 - 0.05));
  held.to = 16.5;
  video.currentTime = 9.2;
  say("hlsFragBuffered");
  check("over two fifths of it already watched: cut to a second behind, by whole pieces", flushed, [7.5]);
  check("  and what is ahead gets the room", round1(hls.config.maxBufferLength), round1(7.5 + 11 * 1.5 - 9.2 - 0.05));
  held.to = 18;
  say("hlsError", { details: "bufferFullError" });
  check("refused all the same, with 84 MB held: held to a little under it, and said once",
    [round1(hls.config.maxBufferLength), told.length, told[0]?.roomMB], [round1(7.5 + 6 * 1.5 - 9.2 - 0.05), 1, 77]);
  say("hlsError", { details: "bufferFullError" });
  check("  once", told.length, 1);
  say("hlsDestroying");
  sizes = false;
}
{
  // An older server's playlist, with no sizes.
  const hls = {
    config: { maxBufferLength: 120, maxMaxBufferLength: 120 },
    handlers: new Map<string, (e: string, d: unknown) => void>(),
    on(event: string, fn: (e: string, d: unknown) => void) { this.handlers.set(event, fn); },
    trigger() {},
  };
  const video = { currentTime: 10, seeking: false, buffered: { length: 1, start: () => 8, end: () => 60 } };
  keepWithinBuffer(hls as never, () => video as never, {
    fragments: () => heavy.map((s) => ({ ...s, url: "/x" })), bytesOf: () => null, backS: () => 5, mostS: 120,
  });
  hls.handlers.get("hlsError")!("hlsError", { details: "bufferFullError" });
  check("no sizes, refused 50 s ahead: held to 45 s for good", hls.config.maxBufferLength, 45);
  hls.handlers.get("hlsFragBuffered")!("hlsFragBuffered", {});
  check("  still, once one is in", hls.config.maxBufferLength, 45);
  video.buffered.end = () => 22;
  hls.handlers.get("hlsError")!("hlsError", { details: "bufferFullError" });
  check("refused with 12 s ahead, one big one: held back to three quarters of it", hls.config.maxBufferLength, 9);
  hls.handlers.get("hlsFragBuffered")!("hlsFragBuffered", {});
  check("  until it is in", hls.config.maxBufferLength, 45);
  hls.handlers.get("hlsDestroying")!("hlsDestroying", {});
}
check("the room it starts from is under Chrome's 150 MB", BROWSER_BUFFER_BYTES < 150 * MB, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
