/**
 * What a device found it couldn't play (lib/codecMarks): dated, lapsing,
 * longer when it comes back soon, cleared by the viewer or the server. On 15
 * December three of four viewers sat on an 8-bit re-encode for "frames
 * dropped" marks made once, under rougher judging, and kept for ever.
 */
const kept = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k), clear: () => kept.clear(), key: () => null, length: 0,
} as Storage;
const { MARK_LASTS_MS, clearCodecMarks, codecMarks, forgetMarksBefore, markActive, markFailed, markLastsMs } = await import("../src/lib/codecMarks");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const DAY = 86_400_000;
const t0 = Date.UTC(2026, 11, 1);

console.log("— marks from before they were dated —");
kept.set("pdt:codec-failed:tenBit", "1");
kept.set("pdt:hevc-failed", "1");
check("an undated 10-bit mark is tried again", markActive("tenBit", t0), false);
check("  and an undated HEVC one", markActive("hevc", t0), false);
check("  and both are gone from storage", [kept.has("pdt:codec-failed:tenBit"), kept.has("pdt:hevc-failed")], [false, false]);

console.log("\n— a mark lasts, then lapses —");
markFailed("av1", "dropped frames", t0);
check("marked: kept off it", markActive("av1", t0 + DAY), true);
check("  shown with when and why", codecMarks(t0 + DAY), [{ cap: "av1", at: t0, until: t0 + MARK_LASTS_MS, why: "dropped frames" }]);
check("  lapses after two weeks", markActive("av1", t0 + 14 * DAY + 1), false);
markFailed("av1", "dropped frames", t0 + 15 * DAY);
check("marked again soon after: twice as long", codecMarks(t0 + 15 * DAY)[0].until - (t0 + 15 * DAY), 2 * MARK_LASTS_MS);
check("  never past 90 days however often", markLastsMs(9), 90 * DAY);
markFailed("hevc", "decode error", t0 + 200 * DAY);
check("marked long after: a first mark again", codecMarks(t0 + 200 * DAY).find((m) => m.cap === "hevc")?.until, t0 + 200 * DAY + MARK_LASTS_MS);

console.log("\n— cleared by the viewer, or by the server for every device —");
markFailed("uhd", "dropped frames", t0 + 200 * DAY);
check("the viewer clears them: what it was kept off", clearCodecMarks(t0 + 201 * DAY).sort(), ["hevc", "uhd"]);
check("  nothing left", codecMarks(t0 + 201 * DAY), []);
markFailed("av1", "dropped frames", t0 + 300 * DAY);
markFailed("vp9", "picture stuck", t0 + 305 * DAY);
check("the server cleared marks at day 302: the one before is tried again", forgetMarksBefore(t0 + 302 * DAY, t0 + 306 * DAY), ["av1"]);
check("  the one after stands", codecMarks(t0 + 306 * DAY).map((m) => m.cap), ["vp9"]);
check("  the same reset heard again does nothing", forgetMarksBefore(t0 + 302 * DAY, t0 + 306 * DAY), []);
markFailed("av1", "dropped frames", t0 + 307 * DAY);
check("  marked again after the reset: a first mark", codecMarks(t0 + 307 * DAY).find((m) => m.cap === "av1")?.until, t0 + 307 * DAY + MARK_LASTS_MS);

console.log("\n— 10 bits, given up only by the viewer (21 December) —");
kept.set("pdt:codec-failed:tenBit", JSON.stringify({ at: t0, strikes: 2, why: "dropped frames" }));
kept.set("pdt:codec-failed:hi10", JSON.stringify({ at: t0, strikes: 1 }));
check("a mark made for dropping frames of 10 bits is let go", [markActive("tenBit", t0 + DAY), markActive("hi10", t0 + DAY), kept.has("pdt:codec-failed:tenBit")], [false, false, false]);
markFailed("hi10", "decode error", t0 + 400 * DAY);
check("  one that wouldn't decode at all stands", markActive("hi10", t0 + 401 * DAY), true);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
