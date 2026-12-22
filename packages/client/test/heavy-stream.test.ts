/** A film too heavy for the usual number of downloads (lib/heavyStream). */
import { HEAVY_SLOTS, MOST_AT_ONCE, heavyPartsBeside, mbpsNeeded } from "../src/lib/heavyStream";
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
const all = (beside: number | null) => (beside === null ? null : MAX_PARTS + beside * (HEAVY_SLOTS - 1));

console.log("\n— what a film needs —");
check("Dune: Part One in 4K, 12 MB for every second and a half", mbpsNeeded(film(12, 1.5), 30), 64);
check("  from anywhere in it", mbpsNeeded(film(12, 1.5), 60.7), 64);
check("the minute that is coming, not what has been", mbpsNeeded([...film(12, 1.5, 20), ...film(3, 4, 50).map((s) => ({ ...s, start: s.start + 30 }))], 30), 6);
check("no sizes in the playlist: not known", mbpsNeeded([{ start: 0, duration: 4, bytes: null }], 0), null);
check("past the end: not known", mbpsNeeded(film(12, 1.5, 4), 60), null);

console.log("\n— how many downloads —");
check("Dune: as many as may be, over what it plays at", all(heavyPartsBeside(64, false)), MOST_AT_ONCE);
check("  half as much again as its bitrate, for one not so heavy", all(heavyPartsBeside(45, false)), 64);
check("  never fewer than the usual forty", all(heavyPartsBeside(28, false)), 40);
check("Avengers Assemble at 10 Mbps, and a Blu-ray at 25: as before", [heavyPartsBeside(10.3, false), heavyPartsBeside(25, false)], [null, null]);
check("a lighter minute of a heavy film: still, until it is a good deal lighter", [heavyPartsBeside(24, true) !== null, heavyPartsBeside(21, true)], [true, null]);
check("a playlist with no sizes: as before", heavyPartsBeside(null, true), null);
check("never more than a connection carries", [40, 64, 90, 120, 400].every((m) => all(heavyPartsBeside(m, false))! <= MOST_AT_ONCE), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
