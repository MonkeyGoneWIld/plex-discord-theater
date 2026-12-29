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
const { CAST_EVENT, CAST_KEY, castDetails, castFromRoom, castHealth, castHost, castSession, castShown, castFound, castNow, castSummary, listedAt, nothingKept, sceneAt, setCastShown, voiceOf } = await import("../src/lib/castInScene");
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
  credited: 3,
  cast: [[0, [[60, 120], [300, 420]]], [2, [[100, 130]]]] as Array<[number, Array<[number, number]>]>,
  covered: [[0, 600], [1200, 1800]] as Array<[number, number]>,
  film: [[60, 420]] as Array<[number, number]>,
};
const progress = { pictures: 300, share: 0.1666, ms: 7_000, firstMs: 2_400, completeMs: null, kept: false, source: "film" as const };
const status = (over: Partial<CastStatus> = {}): CastStatus => ({ ratingKey: "1", state: "scanning", why: null, progress, data, at: 1000, ...over });

console.log("— who is in the scene —");
check("in the order of the credits", sceneAt(data, 110), { known: true, people: [0, 2] });
check("from the first second to just before the last", [sceneAt(data, 60).people, sceneAt(data, 120).people], [[0], [2]]);
check("a scene with nobody known", sceneAt(data, 200), { known: true, people: [] });
check("one that hasn't been looked at", sceneAt(data, 900), { known: false, people: [] });
check("before the first answer", sceneAt(null, 5), { known: false, people: [] });

// The list itself: an answer a second, the film going on with it. Who goes in the first seconds, with the film read barely ahead, stays for a moment (27 December).
const answerOf = (read: number, ...cast: Array<[string, number, number]>): CastStatus => status({
  progress: { ...progress, source: "film" }, data: { people: cast.map(([n]) => person(n)), credited: 9, cast: cast.map(([, a, b], i): [number, Array<[number, number]>] => [i, [[a, b]]]), covered: [[0, 7200]], film: [[0, read]] },
});
/** As the player looks: a few times a second, from where it last was unless that was a skip. */
const listOf = (kept: ReturnType<typeof nothingKept>, s: CastStatus, at: number, clock: number) => {
  const since = kept.now ? clock - kept.now / 1000 : 0;
  if (Math.abs(at - kept.at - since) < 0.01) for (let ago = since - 0.4; ago > 0; ago -= 0.4) listedAt(s, at - ago, (clock - ago) * 1000, kept);
  return listedAt(s, at, clock * 1000, kept).people.map((p) => p.name).join();
};
{
  const kept = nothingKept();
  const [ada, bo, cy]: Array<[string, number, number]> = [["Ada", 0, 105], ["Bo", 0, 300], ["Cy", 0, 300]];
  check("the film read barely ahead: who goes stays a moment, where they were", [
    listOf(kept, answerOf(110, ada, bo, cy), 100, 1), listOf(kept, answerOf(110, ada, bo, cy), 106, 7), listOf(kept, answerOf(120, bo, cy), 108, 9),
  ], ["Ada,Bo,Cy", "Ada,Bo,Cy", "Ada,Bo,Cy"]);
  check("and is gone for good after that", [listOf(kept, answerOf(130, bo, cy), 111, 12), listOf(kept, answerOf(140, bo, cy), 112, 13)], ["Bo,Cy", "Bo,Cy"]);
  check("found again meanwhile: there all along", [listOf(kept, answerOf(140, ["Ada", 113, 115], bo, cy), 114, 15), listOf(kept, answerOf(140, ["Ada", 113, 115], bo, cy), 116, 17), listOf(kept, answerOf(150, ["Ada", 113, 140], bo, cy), 118, 19)], ["Ada,Bo,Cy", "Ada,Bo,Cy", "Ada,Bo,Cy"]);
  check("somebody new above them: each in their place in the credits", listOf(kept, answerOf(170, ["Zoe", 0, 300], ["Ada", 900, 950], bo, cy), 120, 21), "Zoe,Ada,Bo,Cy");
  check("and in the same place once they are found again", listOf(kept, answerOf(170, ["Zoe", 0, 300], ["Ada", 113, 140], bo, cy), 121, 22), "Zoe,Ada,Bo,Cy");
}
{
  const kept = nothingKept();
  const s = answerOf(400, ["Ada", 0, 105], ["Bo", 0, 300]);
  check("the scan is ahead: they go with their scene", [listOf(kept, s, 104, 1), listOf(kept, s, 105.2, 2.2)], ["Ada,Bo", "Bo"]);
  const near = answerOf(110, ["Ada", 0, 105], ["Bo", 0, 300], ["Cy", 900, 1000]);
  check("skipped somewhere else: nobody from before", [listOf(kept, near, 104, 10), listOf(kept, near, 950, 10.4), listOf(kept, near, 20, 10.8)], ["Ada,Bo", "Cy", "Ada,Bo"]);
  check("all of it is in: nobody is kept", [listOf(kept, { ...near, state: "ready" }, 104, 95), listOf(kept, { ...near, state: "ready" }, 105.4, 96.4)], ["Ada,Bo", "Bo"]);
}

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
  check("how far it is", rows[0], ["Status", "Scanning · 16% · 300 frames"]);
  check("the time goes on between answers", castDetails(status({ state: "starting" }), 110, 3600, 3_500)[0], ["Status", "Starting · 9.5 s"]);
  check("what is covered, as for a subtitle: of the film itself, where that is what is read",
    [rows[1], castDetails(status({ progress: { ...progress, source: "plex" } }), 110, 3600)[1]], [["Coverage", "1:00–7:00 · 10%"], ["Coverage", "0:00–10:00 · 33%"]]);
  check("where it is read from", rows.at(-1), ["Source", "Video file"]);
  check("when the first names were known", rows.find(([l]) => l === "First names")![1], "2.4 s");
  check("this scene", rows.find(([l]) => l === "This scene")![1], "2 recognized");
  check("of everyone credited", rows.find(([l]) => l === "Recognized")![1], "2 of 3 credited");
  check("done: how long it took", castDetails(status({ state: "ready", progress: { ...progress, pictures: 1800, completeMs: 28_100 } }), 110, 3600)[0], ["Status", "Complete · 1,800 frames · 28.1 s"]);
  check("or minutes", castDetails(status({ state: "ready", progress: { ...progress, pictures: 17_160, completeMs: 552_000 } }), 110, 3600)[0], ["Status", "Complete · 17,160 frames · 9 min"]);
  check("kept from before", castDetails(status({ state: "ready", progress: { ...progress, pictures: 1800, kept: true, firstMs: null } }), 110, 3600)[0], ["Status", "Loaded from an earlier session · 1,800 frames"]);
  check("why there is none", castDetails(status({ state: "unavailable", why: "no-pictures" }), 0, null), [["Reason", "Plex has no preview thumbnails for this title"]]);
}

console.log("\n— whether the player has an icon for it —");
check("once somebody was recognized, scanning or not", [castFound(status()), castFound(status({ state: "ready" }))], [true, true]);
check("not before", [castFound(null), castFound(status({ data: null })), castFound(status({ data: { ...data, cast: [] } }))], [false, false, false]);
check("nor for a cartoon, or without previews", castFound(status({ state: "unavailable", why: "animated", data: { people: [], credited: 0, cast: [], covered: [], film: [] } })), false);

console.log("\n— how it stands, on its tab in the player's settings —");
check("not asked yet: as good as being worked out", castNow(null, false), "Identifying the actors…");
check("being worked out, and once there is a name", [castNow(status({ state: "starting", data: null }), false), castNow(status(), false)], ["Identifying the actors…", "Icon in the top right corner"]);
check("why there won't be an icon", [
  castNow(status({ state: "unavailable", why: "animated", data: { people: [], credited: 0, cast: [], covered: [], film: [] } }), false),
  castNow(status({ state: "unavailable", why: "no-pictures", data: { people: [], credited: 0, cast: [], covered: [], film: [] } }), false),
  castNow(status({ state: "unavailable", why: "failed", data: null }), false),
  castNow(status({ state: "ready", data: { ...data, cast: [] } }), false),
  castNow(null, true),
], ["Available for anime, not for other animation", "Plex has no preview thumbnails for this title", "This title could not be scanned", "No actors recognized in this title", "Not enabled for this library"]);

check("of anime, characters", [castNow(status({ state: "starting", data: null, anime: true }), false), castNow(status({ state: "ready", anime: true, data: { ...data, cast: [] } }), false), castDetails(status({ anime: true }), 110, 3600).find(([k]) => k === "Recognized")![1].endsWith("characters")], ["Identifying the characters…", "No characters recognized in this title", true]);
const character = { name: "Fern", role: null, thumb: null, voices: { ja: "Kana Ichinose", en: "Jill Harris" } };
check("their voice in the language that is playing; the original one for any other", ["jpn", "ja", "eng", "en", "ger", null].map((l) => voiceOf(character, l)), ["Kana Ichinose", "Kana Ichinose", "Jill Harris", "Jill Harris", "Kana Ichinose", "Kana Ichinose"]);
check("the one there is, or none", [voiceOf({ ...character, voices: { ja: "Kana Ichinose", en: null } }, "eng"), voiceOf({ ...character, voices: { ja: null, en: "Jill Harris" } }, "jpn"), voiceOf({ ...character, voices: { ja: null, en: null } }, "jpn"), voiceOf({ name: "Ann", role: null, thumb: null }, "jpn")], ["Kana Ichinose", "Jill Harris", null, null]);

console.log("\n— the viewer's own setting —");
check("off before the session is known", castShown(), false);
castSession("one");
check("off until they turn it on", castShown(), false);
events.length = 0;
setCastShown(true);
check("on, kept for this session, and said to a player that is up", [castShown(), JSON.parse(store.get(CAST_KEY)!), events], [true, { s: "one", own: true, room: null }, [CAST_EVENT]]);
castSession("one");
check("the same session again, after a pop-out: still on", castShown(), true);
castSession("two");
check("everyone left, and another one began: off, with nothing left behind", [castShown(), store.has(CAST_KEY)], [false, false]);
store.set(CAST_KEY, JSON.stringify({ s: "two", own: true, room: null }));
castSession("three");
castSession("two");
check("one from long ago doesn't come back", castShown(), false);
setCastShown(true);
setCastShown(false);
check("turned off again, with nothing left behind", [castShown(), store.has(CAST_KEY)], [false, false]);

console.log("\n— set by the host, for everybody —");
const toRoom: boolean[] = [];
castSession("viewer");
castFromRoom(null, true);
check("nothing set by the host: off", castShown(), false);
castFromRoom({ on: true, at: 100 }, false);
check("the host turns it on: on here too, and kept over a reload", [castShown(), JSON.parse(store.get(CAST_KEY)!).room], [true, { on: true, at: 100 }]);
setCastShown(false);
check("off for this viewer alone, and nobody else is told", [castShown(), toRoom.length], [false, 0]);
castFromRoom({ on: true, at: 100 }, true);
check("back after a lost connection: still off for them", castShown(), false);
castFromRoom({ on: false, at: 200 }, false);
castFromRoom({ on: true, at: 300 }, false);
check("the host turns it on once more: on for everybody again", castShown(), true);
castFromRoom({ on: false, at: 400 }, false);
check("and off for everybody", castShown(), false);
castSession("late");
castFromRoom({ on: true, at: 500 }, true);
check("somebody who joins later has it on", castShown(), true);
castSession("host");
castFromRoom(null, true);
castHost((on) => toRoom.push(on));
check("becoming the host says nothing by itself", toRoom, []);
setCastShown(true);
check("what the host sets goes to the room", [castShown(), toRoom], [true, [true]]);
castFromRoom({ on: true, at: 600 }, false);
check("and what comes back is it", [castShown(), toRoom.length], [true, 1]);
castFromRoom(null, true);
check("the server started again and has forgotten: told once more", [castShown(), toRoom], [true, [true, true]]);
castFromRoom({ on: true, at: 700 }, false);
setCastShown(false);
castFromRoom({ on: true, at: 700 }, true);
check("set while the connection was lost: said when it is back", [castShown(), toRoom.at(-1)], [false, false]);
castHost(null);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
