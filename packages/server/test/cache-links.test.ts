/**
 * Which Cloudflare locations share Discord's cache, found out from what it
 * answers (services/cache-links.ts). On 21 December Montreal and Toronto did,
 * and Dallas and Manchester beside them didn't; on 20 December Toronto and
 * Tokyo didn't.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cache-links-"));
process.env.LOG_TO_FILE = "0";
const { noteSegmentFetch, resetCacheLinks, sharesCache, writeCacheLinks } = await import("../src/services/cache-links.js");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}
let now = Date.now();
/** A segment had, `ago` ms ago, in a fifth of a second; from the cache or not. */
const had = (sn: number, userId: string, colo: string, ago: number, hit: boolean, tookMs = 200, session = "s") =>
  noteSegmentFetch(session, sn, { userId, colo, from: now - ago - tookMs, till: now - ago, bytes: 1e6, hitBytes: hit ? 1e6 : 0 }, now);
const together = (a: string, b: string) => sharesCache(a, b, now);

check("a location shares with itself, and nothing is known of others", [together("YYZ", "YYZ"), together("YUL", "YYZ")], ["yes", "unknown"]);
for (const sn of [1, 2]) { had(sn, "a", "YUL", 3000, false); had(sn, "b", "YYZ", 1000, true); }
check("two segments aren't enough to say", together("YUL", "YYZ"), "unknown");
had(3, "b", "YYZ", 3000, false);
had(3, "a", "YUL", 1000, true);
check("three from the cache that only the other had fetched, either way round: they share", [together("YUL", "YYZ"), together("YYZ", "YUL")], ["yes", "yes"]);

for (const sn of [4, 5, 6]) {
  had(sn, "a", "YUL", 5000, false);
  had(sn, "c", "DFW", 2000, false);
  had(sn, "b", "YYZ", 1000, true);
}
check("one the bot had to send again though the other had it: they don't", together("DFW", "YUL"), "no");
check("  and a hit with both before it is laid to the one known to share, not to the other", [together("YUL", "YYZ"), together("DFW", "YYZ")], ["yes", "no"]);
for (const sn of [7, 8, 9]) { had(sn, "f", "YOW", 5000, false); had(sn, "a", "YUL", 1000, true); }
check("one that shares with Montreal shares with Toronto, and not with Dallas, without being seen beside either",
  [together("YOW", "YYZ"), together("YOW", "DFW")], ["yes", "no"]);

for (const sn of [10, 11, 12, 13]) { had(sn, "a", "LHR", 1000, false, 2000); had(sn, "b", "MAN", 1000, false, 2000); }
check("fetched side by side, neither from the cache: says nothing", together("LHR", "MAN"), "unknown");
for (const sn of [20, 21, 22, 23]) { had(sn, "a", "LHR", 5000, false); had(sn, "d", "MAN", 4000, true); had(sn, "e", "MAN", 1000, true); }
check("a hit behind one at its own location says nothing more of the others", together("LHR", "MAN"), "yes");
for (const sn of [30, 31, 32, 33]) { had(sn, "a", "SIN", 280_000, false); had(sn, "b", "HKG", 1000, false); }
check("one had longer ago than the cache keeps it: says nothing", together("SIN", "HKG"), "unknown");
for (const sn of [40, 41, 42, 43]) had(sn, "a", "SIN", 5000, false, 200, "s1"), had(sn, "b", "HKG", 1000, false, 200, "s2");
check("nor does another stream's", together("SIN", "HKG"), "unknown");
noteSegmentFetch("s", 50, { userId: "a", colo: "nowhere", from: now, till: now, bytes: 1, hitBytes: 1 }, now);
check("a location that isn't one is no location", together("nowhere", "SIN"), "unknown");

// Cloudflare moves them about: what is true now counts, not what was.
for (let sn = 100; sn < 130; sn++) { had(sn, "a", "YUL", 3000, false); had(sn, "b", "YYZ", 1000, false); }
check("found to share, and then not for a while: they don't any more", together("YUL", "YYZ"), "no");

writeCacheLinks();
resetCacheLinks(true);
check("kept over a restart", [together("LHR", "MAN"), together("DFW", "YUL")], ["yes", "no"]);
now += 15 * 86_400_000;
check("  and found out again after two weeks", together("LHR", "MAN"), "unknown");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
