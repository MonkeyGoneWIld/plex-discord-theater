/**
 * 10-bit video on a device that struggles with it (lib/tenBit): the viewer's
 * choice, the question, and how certain it has to be that 10 bits are why.
 */
const kept = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k), clear: () => kept.clear(), key: () => null, length: 0,
} as Storage;
const told: string[] = [];
(globalThis as unknown as { window: unknown }).window = {
  dispatchEvent: (e: Event) => { told.push(e.type); return true; }, matchMedia: () => ({ matches: false }),
  MediaSource: { isTypeSupported: () => true },
};
const { cantKeepUp, nextDropRun } = await import("../src/lib/frameDrops");
const { DepthWatch, TEN_BIT_TICKS, declineTenBit, depthRecord, eightBitOf, mayAskTenBit, setTenBitTranscoded, tenBitCause, tenBitTranscoded } =
  await import("../src/lib/tenBit");
const { playerCaps } = await import("../src/lib/codecs");
type DropTick = import("../src/lib/frameDrops").DropTick;

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}
const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 21);
const HD = 1920 * 1080;
/** Two seconds of a film at 24 frames a second, `dropped` of its 48 frames dropped, the page painting at 60. */
const tick = (i: number, dropped: number, painted = 120): DropTick => ({ shown: 48 - dropped, dropped, painted, seconds: 2, at: i * 2, clean: true });
const watch = (depth: 8 | 10, dropped: number, ticks: number, at = now, painted = 120) => {
  const w = new DepthWatch(depth);
  for (let i = 0; i < ticks; i++) w.tick(tick(i, dropped, painted), HD, at);
};
const gpu = { supported: true, smooth: true, powerEfficient: true };
const cpu = { supported: true, smooth: true, powerEfficient: false };
const rough = { supported: true, smooth: false, powerEfficient: true };
const cause = (o: Partial<Parameters<typeof tenBitCause>[0]>) => tenBitCause({ rate: HD * 24, record: depthRecord(), ten: gpu, eight: gpu, now, ...o });

console.log("— nothing is decided for the viewer —");
check("10 bits are sent as they are to start with", [tenBitTranscoded(), playerCaps().tenBit], [false, true]);
let run: DropTick[] = [];
for (let i = 0; i < 14; i++) run = nextDropRun(run, tick(i, 6), TEN_BIT_TICKS);
check("28 seconds of dropped frames aren't enough to ask", cantKeepUp(run, TEN_BIT_TICKS), false);
run = nextDropRun(run, tick(14, 6), TEN_BIT_TICKS);
check("  30 are", cantKeepUp(run, TEN_BIT_TICKS), true);
check("  and one good stretch among them starts it again", nextDropRun(run, tick(15, 0), TEN_BIT_TICKS).length, 0);
let held: DropTick[] = [];
for (let i = 0; i < 40; i++) held = nextDropRun(held, tick(i, 18, 30), TEN_BIT_TICKS);
check("  a page held to 15 frames a second says nothing of the decoder", held.length, 0);

console.log("\n— certain that it is the 10 bits —");
check("nothing known of 8 bits here, and the GPU decodes both: not certain", cause({}), { sure: false, why: "nothing says 8 bits do better" });
check("the browser says nothing: not certain", cause({ ten: null, eight: null }).sure, false);
check("the GPU decodes 8 bits and not 10: certain", cause({ ten: cpu }), { sure: true, why: "the GPU decodes 8 bits and not 10" });
check("  it decodes neither: not that", cause({ ten: cpu, eight: cpu }).sure, false);
check("the browser has seen 8 bits run smoothly here, and 10 not: certain", cause({ ten: rough }).sure, true);
watch(8, 0, 15);
check("half a minute of 8 bits played well here: certain", cause({}), { sure: true, why: "8-bit plays well here" });
check("  of a picture this large, not of a smaller one", cause({ rate: 3840 * 2160 * 24 }).sure, false);
watch(8, 0, 15, now + 500);
{
  // The same film again in a wide frame, 1920x800: it says less, and takes back nothing.
  const w = new DepthWatch(8);
  for (let i = 0; i < 15; i++) w.tick(tick(i, 0), 1920 * 800, now + 600);
}
check("  a smaller picture played well since takes nothing back", [cause({}).sure, cause({ rate: 1920 * 800 * 24 }).sure, depthRecord()[8]?.smooth.length], [true, true, 2]);
check("  and lately", cause({ now: now + 15 * DAY }).sure, false);
watch(8, 6, 4, now + 1000);
check("8 bits have dropped frames here since: it isn't the bits, whatever the browser says", [cause({}).sure, cause({ ten: cpu }).sure], [false, false]);
// 29 October: a laptop that dropped frames of everything at times, and played the same 10 bits well at others.
{
  // Three days ago 8 bits dropped here, and since then a wide 1080p film played well: no larger than that is known.
  kept.clear();
  watch(8, 6, 4, now - 3 * DAY);
  const w = new DepthWatch(8);
  for (let i = 0; i < 15; i++) w.tick(tick(i, 0), 1920 * 800, now - DAY);
  check("8 bits dropped once, and have played well since, if smaller: the GPU's word counts again", cause({ ten: cpu }), { sure: true, why: "the GPU decodes 8 bits and not 10" });
  check("  and of that size, they play well", cause({ rate: 1920 * 800 * 24 }), { sure: true, why: "8-bit plays well here" });
  // Played well at full size, then dropped, then well at a smaller size.
  kept.clear();
  watch(8, 0, 15, now - 5 * DAY);
  watch(8, 6, 4, now - 3 * DAY);
  const s = new DepthWatch(8);
  for (let i = 0; i < 15; i++) s.tick(tick(i, 0), 1920 * 800, now - DAY);
  check("  what played well before it dropped says nothing any more", cause({}).sure, false);
}
kept.clear();
watch(10, 0, 15, now - 3 * DAY);
watch(8, 0, 15);
check("10 bits have played well here lately: something else is wrong today", cause({ ten: cpu }), { sure: false, why: "10-bit has played well here" });
kept.clear();
kept.set("pdt:bit-depth-record", JSON.stringify({ 10: { smoothAt: now - DAY, rate: HD * 24, droppedAt: 0 } }));
check("  as it was written down before 22 December, too", cause({ ten: cpu }).sure, false);
kept.clear();
watch(8, 0, 14);
check("less than half a minute says nothing", depthRecord(), {});

console.log("\n— the question, and the answer —");
check("may be asked", mayAskTenBit(now), true);
declineTenBit(now);
check("  said no: not for a week", [mayAskTenBit(now + DAY), mayAskTenBit(now + 7 * DAY - 1), mayAskTenBit(now + 7 * DAY)], [false, false, true]);
told.length = 0;
setTenBitTranscoded(true);
check("said yes: 10 bits are no longer this player's, H.264's included, and the room is told", [playerCaps().tenBit, playerCaps().hi10, told], [false, false, ["pdt:ten-bit-changed"]]);
check("  nor asked again", mayAskTenBit(now + 30 * DAY), false);
setTenBitTranscoded(false);
check("turned off in Settings: as it was, and may be asked again", [playerCaps().tenBit, tenBitTranscoded(), mayAskTenBit(now + 1), told.length], [true, false, true, 2].map((v) => v));

console.log("\n— the same picture in 8 bits —");
check("HEVC Main 10 beside Main, High 10 beside High, each at its level",
  ["hvc1.2.4.L150.90", "hev1.2.4.H153.B0", "avc1.6E0028", "avc1.640028", "av01.0.09M.10"].map(eightBitOf),
  ["hvc1.1.6.L150.90", "hvc1.1.6.H153.90", "avc1.640028", null, null]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
