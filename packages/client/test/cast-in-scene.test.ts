/**
 * "Cast in this scene" in the player (lib/castInScene): who is listed at a
 * moment of the film, what Stats for nerds says of it while it is worked out,
 * and the viewer's own switch.
 */
const store = new Map<string, string>();
const events: string[] = [];
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
  window: { dispatchEvent: (e: Event) => { events.push(e.type); return true; }, addEventListener() {}, removeEventListener() {} },
});
const { CAST_EVENT, CAST_KEY, castDetails, castHealth, castShown, castSummary, onlyFullCast, sceneAt, setCastShown } = await import("../src/lib/castInScene");
type CastStatus = import("../src/lib/castInScene").CastStatus;

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const person = (name: string) => ({ name, role: null, thumb: null });
const data = {
  people: ["Ann", "Bob", "Cid"].map(person),
  cast: [[0, [[60, 120], [300, 420]]], [2, [[100, 130]]]] as Array<[number, Array<[number, number]>]>,
  unknown: [[[110, 115]]] as Array<Array<[number, number]>>,
  covered: [[0, 600], [1200, 1800]] as Array<[number, number]>,
};
const progress = { pictures: 300, of: 1800, ms: 7_000, firstMs: 2_400, completeMs: null, kept: false, source: "plex" as const };
const status = (over: Partial<CastStatus> = {}): CastStatus => ({ ratingKey: "1", state: "scanning", why: null, progress, data, at: 1000, ...over });

console.log("— who is in the scene —");
check("in the order of the credits", sceneAt(data, 110), { known: true, people: [0, 2], unknown: 1 });
check("from the first second to just before the last", [sceneAt(data, 60).people, sceneAt(data, 120).people], [[0], [2]]);
check("a scene with nobody known", sceneAt(data, 200), { known: true, people: [], unknown: 0 });
check("one that hasn't been looked at", sceneAt(data, 900), { known: false, people: [], unknown: 0 });
check("before the first answer", sceneAt(null, 5), { known: false, people: [], unknown: 0 });

console.log("\n— Stats for nerds —");
check("while it is worked out", castSummary(status(), 110), "2 in this scene · scanning");
check("nobody there", castSummary(status(), 200), "None in this scene · scanning");
check("not there yet", castSummary(status(), 900), "Current scene pending · scanning");
check("all of it", castSummary(status({ state: "ready" }), 110), "2 in this scene · complete");
check("nothing to go by", castSummary(status({ state: "unavailable", why: "no-pictures" }), 110), "Not available");
check("coloured as the other rows: blue, green, red for a failure, plain where there is none",
  [castHealth(status()), castHealth(status({ state: "ready" })), castHealth(status({ state: "unavailable", why: "failed" })), castHealth(status({ state: "unavailable", why: "no-cast" }))],
  ["info", "ok", "bad", "none"]);
{
  const rows = castDetails(status(), 110, 3600, 3_500);
  check("the time goes on between answers", rows[0], ["Status", "Scanning · 300 of 1,800 frames · 9.5 s"]);
  check("what is covered, as for a subtitle", rows[1]![0], "Coverage");
  check("when the first names were known", rows.find(([l]) => l === "First names")![1], "2.4 s");
  check("this scene", rows.find(([l]) => l === "This scene")![1], "2 recognized · 1 not recognized");
  check("of everyone credited", rows.find(([l]) => l === "Recognized")![1], "2 of 3 credited");
  check("done: how long it took", castDetails(status({ state: "ready", progress: { ...progress, pictures: 1800, completeMs: 28_100 } }), 110, 3600)[0], ["Status", "Complete · 1,800 frames · 28.1 s"]);
  check("kept from before", castDetails(status({ state: "ready", progress: { ...progress, pictures: 1800, kept: true, firstMs: null } }), 110, 3600)[0], ["Status", "Loaded from an earlier session · 1,800 frames"]);
  check("why there is none", castDetails(status({ state: "unavailable", why: "no-pictures" }), 0, null), [["Reason", "Plex has no preview thumbnails for this title"]]);
}

console.log("\n— only the whole cast to show —");
check("while it is still coming, no", onlyFullCast(status({ data: { ...data, cast: [] } })), false);
check("nobody recognized all through: a cartoon", onlyFullCast(status({ state: "ready", data: { ...data, cast: [] } })), true);
check("no previews", onlyFullCast(status({ state: "unavailable", why: "no-pictures" })), true);

console.log("\n— the viewer's own setting —");
check("on unless turned off", castShown(), true);
setCastShown(false);
check("off, kept, and said to a player that is up", [castShown(), store.get(CAST_KEY), events], [false, "off", [CAST_EVENT]]);
setCastShown(true);
check("on again, with nothing left behind", [castShown(), store.has(CAST_KEY)], [true, false]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
