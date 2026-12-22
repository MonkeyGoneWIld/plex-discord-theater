/** A film too heavy for the usual number of downloads (lib/heavyStream). */
import { MOST_AT_ONCE, heavyAtOnce, mbpsComing, mbpsNeeded, partsShare } from "../src/lib/heavyStream";
import { MAX_PARTS } from "../src/lib/segmentParts";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const MB = 1e6;
const film = (mb: number, s: number, n = 100) => Array.from({ length: n }, (_, i) => ({ start: i * s, duration: s, bytes: mb * MB }));

console.log("\n— what a film needs —");
check("Dune: Part One in 4K, 12 MB for every second and a half", mbpsNeeded(film(12, 1.5), 30), 64);
check("  from anywhere in it", mbpsNeeded(film(12, 1.5), 60.7), 64);
check("the minute that is coming, not what has been", mbpsNeeded([...film(12, 1.5, 20), ...film(3, 4, 50).map((s) => ({ ...s, start: s.start + 30 }))], 30), 6);
check("no sizes in the playlist: not known", mbpsNeeded([{ start: 0, duration: 4, bytes: null }], 0), null);
check("past the end: not known", mbpsNeeded(film(12, 1.5, 4), 60), null);
check("no picture yet, a stream from where a skip went: its first minute", mbpsComing(film(12, 1.5).map((s) => ({ ...s, start: s.start + 7499 })), null), 64);
check("  with a picture, from there", mbpsComing([...film(12, 1.5, 20), ...film(3, 4, 50).map((s) => ({ ...s, start: s.start + 30 }))], 30), 6);
check("  nothing listed: not known", mbpsComing([], null), null);

console.log("\n— how many downloads —");
check("Dune: as many as may be, over what it plays at", heavyAtOnce(64, false), MOST_AT_ONCE);
check("  half as much again as its bitrate, for one not so heavy", heavyAtOnce(45, false), 63);
check("  never fewer than the usual forty", heavyAtOnce(28, false), 40);
check("Avengers Assemble at 10 Mbps, and a Blu-ray at 25: as before", [heavyAtOnce(10.3, false), heavyAtOnce(25, false)], [null, null]);
check("a lighter minute of a heavy film: still, until it is a good deal lighter", [heavyAtOnce(24, true) !== null, heavyAtOnce(21, true)], [true, null]);
check("a playlist with no sizes: as before", heavyAtOnce(null, true), null);
check("never more than a connection carries", [40, 64, 90, 120, 400].every((m) => heavyAtOnce(m, false)! <= MOST_AT_ONCE), true);

console.log("\n— whose places they are —");
/** Dune's segments, 32 parts each: those with places to fill take them in order until nobody would start another. */
function fill(segments: Array<{ url: string; running: number; waiting: number }>, atOnce: number): number[] {
  for (let more = true; more;) {
    more = false;
    // The furthest ahead asks first: the order they ask in is nobody's to choose.
    for (const s of [...segments].reverse()) {
      while (s.waiting > 0 && s.running < partsShare(segments, s.url, atOnce)) { s.running++; s.waiting--; more = true; }
    }
  }
  return segments.map((s) => s.running);
}
const fresh = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `s${i}`, running: 0, waiting: MAX_PARTS }));
check("all 84 in use, the soonest needed first, and one for each under way", fill(fresh(5), 84), [32, 32, 18, 1, 1]);
{
  const s = fresh(5);
  fill(s, 84);
  // The needed one nearly in: its last five parts coming, none left to ask for.
  s[0]!.running = 5;
  check("  a segment on its last parts: the places it leaves are the next ones'", fill(s, 84), [5, 32, 32, 14, 1]);
  check("  and never fewer in use than may be", s.reduce((n, x) => n + x.running, 0) >= 84, true);
}
check("a place that comes free is the first one's with a part left to ask for, not the one's it was",
  [partsShare([{ url: "a", running: 30, waiting: 2 }, { url: "b", running: 53, waiting: 10 }], "b", 84), partsShare([{ url: "a", running: 30, waiting: 2 }, { url: "b", running: 53, waiting: 10 }], "a", 84)], [53, 31]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
