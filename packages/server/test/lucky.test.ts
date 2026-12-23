/**
 * "I'm Feeling Lucky": what the button plays from, one title at a time out of
 * all of them, and where it starts: a show from the episode whoever pressed it
 * is on, or its first, and a movie from where they left it. Against a Plex of
 * a few titles, with one that is gone, a show without episodes, and one with
 * specials.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lucky-"));
process.env.PLEX_TOKEN = "test-token";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

type Item = Record<string, unknown> & { ratingKey: string; type: string; title: string };
const movie = (ratingKey: string, title: string): Item => ({ ratingKey, title, type: "movie", year: 1990, duration: 6_000_000, thumb: `/library/metadata/${ratingKey}/thumb/1` });
const show = (ratingKey: string, title: string): Item => ({ ratingKey, title, type: "show", year: 2000 });
const season = (ratingKey: string, of: Item, index: number): Item => ({ ratingKey, title: index ? `Season ${index}` : "Specials", type: "season", index, parentRatingKey: of.ratingKey });
const episode = (ratingKey: string, of: Item, inSeason: Item, index: number): Item => ({
  ratingKey, title: `Episode ${index}`, type: "episode", index, duration: 1_440_000, parentIndex: inSeason.index, parentRatingKey: inSeason.ratingKey,
  parentTitle: inSeason.title, grandparentRatingKey: of.ratingKey, grandparentTitle: of.title,
  Media: [{ id: Number(ratingKey), Part: [{ id: Number(ratingKey), file: `/tv/${ratingKey}.mkv` }] }],
});
const movies = [movie("101", "Heat"), movie("102", "Ronin"), movie("103", "Collateral")];
const night = show("200", "Night Shows");
const empty = show("300", "Nothing Yet");
const nightSeasons = [season("210", night, 0), season("212", night, 2), season("211", night, 1)];
const episodes: Record<string, Item[]> = {
  "210": [episode("2101", night, nightSeasons[0]!, 1)],
  "211": [episode("2112", night, nightSeasons[2]!, 2), episode("2111", night, nightSeasons[2]!, 1)],
  "212": [episode("2121", night, nightSeasons[1]!, 1)],
};
const all: Record<string, Item> = Object.fromEntries([...movies, night, empty, ...nightSeasons, ...Object.values(episodes).flat()].map((i) => [i.ratingKey, i]));
const sections: Record<string, { type: string; title: string; items: Item[] }> = {
  "1": { type: "movie", title: "Movies", items: movies }, "2": { type: "show", title: "TV", items: [night] },
  "3": { type: "artist", title: "Music", items: [] }, "4": { type: "show", title: "Unfinished", items: [empty] },
};
const collections: Record<string, Item[]> = { "900": [movies[0]!, night], "901": [movies[0]!, movies[2]!], "902": [nightSeasons[2]!] };
let down = false;
const asked: string[] = [];
const plex = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://plex");
  asked.push(url.pathname);
  const send = (body: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ MediaContainer: body })); };
  const gone = () => { res.writeHead(404); res.end("<html>Not Found</html>"); };
  if (down) { res.writeHead(503); res.end(); return; }
  if (url.pathname === "/library/sections") return send({ Directory: Object.entries(sections).map(([key, s]) => ({ key, type: s.type, title: s.title })) });
  if (url.pathname === "/:/prefs") return send({ Setting: [{ id: "LibraryVideoPlayedThreshold", value: 90 }] });
  if (url.pathname === "/hubs/search") {
    const q = url.searchParams.get("query")!.toLowerCase();
    const of = (type: string) => ({ type, Metadata: Object.values(all).filter((i) => i.type === type && i.title.toLowerCase().includes(q)) });
    return send({ Hub: [of("episode"), of("show"), of("movie"), { type: "actor", Directory: [{ tag: "Ronin Actor" }] }] });
  }
  let m = /^\/library\/sections\/(\d+)\/(all|collections)$/.exec(url.pathname);
  if (m?.[2] === "collections") return send(m[1] === "1" ? { Metadata: [{ ratingKey: "900", title: "Mixed", childCount: "2" }, { ratingKey: "901", title: "Crime", childCount: "1" }] } : {});
  if (m) {
    const list = sections[m[1]!]!.items;
    const at = (name: string, or: number) => Number(url.searchParams.get(name) ?? req.headers[name.toLowerCase()] ?? or);
    const [start, size] = [at("X-Plex-Container-Start", 0), at("X-Plex-Container-Size", 50)];
    return send({ totalSize: list.length, size: list.slice(start, start + size).length, Metadata: list.slice(start, start + size) });
  }
  m = /^\/library\/collections\/(\d+)\/children$/.exec(url.pathname);
  if (m) return collections[m[1]!] ? send({ Metadata: collections[m[1]!] }) : gone();
  m = /^\/library\/metadata\/(\d+)\/(children|allLeaves)$/.exec(url.pathname);
  if (m) {
    if (m[2] === "allLeaves") return send({ Metadata: m[1] === "200" ? ["210", "211", "212"].flatMap((s) => [...episodes[s]!].sort((a, b) => Number(a.index) - Number(b.index))) : [] });
    return send({ Metadata: m[1] === "200" ? nightSeasons : episodes[m[1]!] ?? [] });
  }
  m = /^\/library\/metadata\/([\d,]+)$/.exec(url.pathname);
  const found = m ? m[1]!.split(",").map((k) => all[k]).filter(Boolean) : [];
  return found.length ? send({ Metadata: found }) : gone();
});
await new Promise<void>((r) => plex.listen(0, "127.0.0.1", r));
process.env.PLEX_URL = `http://127.0.0.1:${(plex.address() as AddressInfo).port}`;

const express = (await import("express")).default;
const { luckyNow, pickLucky, forgetLuckyForTests } = await import("../src/services/lucky.js");
const luckyRoutes = (await import("../src/routes/lucky.js")).default;
const { createSession, requireAuth, closeSessionDb } = await import("../src/middleware/auth.js");
const history = await import("../src/services/watch-history.js");
const { plexChoices } = await import("../src/admin/choices.js");
const { settingDef, readSetting, shownSetting } = await import("../src/services/settings-schema.js");

console.log("— whether there is a button, and what it plays from —");
const now = (LUCKY_PLAYS?: string, more: Record<string, string> = {}) => luckyNow({ LUCKY_BUTTON: "1", ...(LUCKY_PLAYS && { LUCKY_PLAYS }), ...more });
check("off until it is turned on", [luckyNow({}), luckyNow({ LUCKY_BUTTON: "0" }), luckyNow({ LUCKY_BUTTON: "" })], [null, null, null]);
check("on: from everything, unless it says otherwise", [now(), now("shows"), now("nonsense")], [{ from: "all", keys: [] }, { from: "shows", keys: [] }, { from: "all", keys: [] }]);
check("from a list with nothing on it there is none", [now("libraries"), now("collections", { LUCKY_COLLECTIONS: "" }), now("titles", { LUCKY_LIBRARIES: "1" })], [null, null, null]);
check("  and from one with something there is", now("titles", { LUCKY_TITLES: "101,102" }), { from: "titles", keys: ["101", "102"] });

console.log("— which title —");
let n = 0;
/** Chance, falling on `at` (0 to 1) first and somewhere else each time after. */
const chance = (at: number) => () => { const now_ = at; at = (at + 0.381966) % 1; return now_; };
/** A pick by somebody new, so that nobody has had one before. */
const pick = async (from: string, keys: string[] = [], at = 0, user = `u${n++}`) => {
  const got = await pickLucky(user, { from: from as "all", keys }, chance(at));
  return got && [got.item.ratingKey, got.positionMs];
};
const every = async (from: string, keys: string[] = [], steps = 40) =>
  [...new Set((await Promise.all(Array.from({ length: steps }, (_, i) => pick(from, keys, i / steps)))).map((p) => p && p[0]))].sort();
check("any movie: each of them, and nothing else", await every("movies"), ["101", "102", "103"]);
check("everything: movies and shows, a show at its first episode", await every("all"), ["101", "102", "103", "2111"]);
check("  the last of them, where chance falls at the very end", await pick("movies", [], 0.999999), ["103", 0]);
check("any show: the one without episodes is passed over", await every("shows"), ["2111"]);
check("some libraries: only theirs", await every("libraries", ["1"]), ["101", "102", "103"]);
check("a library that is gone: nothing", await pick("libraries", ["77"]), null);
check("some collections: what is in any of them, once each", await every("collections", ["900", "901"]), ["101", "103", "2111"]);
check("  one of them gone from Plex leaves the other", await every("collections", ["999", "901"]), ["101", "103"]);
check("a collection of a season: its first episode", await pick("collections", ["902"]), ["2111", 0]);
check("titles picked one by one", await every("titles", ["102", "200"]), ["102", "2111"]);
check("  one alone is always that one", [await pick("titles", ["102"], 0, "same"), await pick("titles", ["102"], 0, "same"), await pick("titles", ["102"], 0.9, "same")], [["102", 0], ["102", 0], ["102", 0]]);
check("  one gone from Plex: another of them", await every("titles", ["555", "103"]), ["103"]);
check("  all of them gone: nothing", await pick("titles", ["555", "556"]), null);
{
  const got: string[] = [];
  for (let i = 0; i < 6; i++) got.push(String((await pick("movies", [], 0.4, "again"))?.[0]));
  check("not the same one twice in a row, though chance falls on it", got.every((g, i) => i === 0 || g !== got[i - 1]), true);
  const two: string[] = [];
  for (let i = 0; i < 4; i++) two.push(String((await pick("titles", ["101", "102"], 0, "turns"))?.[0]));
  check("  of two titles, one and then the other", two, ["101", "102", "101", "102"]);
}

console.log("— where it starts —");
await history.recordProgress("host", "2111", 1_430, { force: true });
check("a show whose first episode they finished: the next one", await pick("titles", ["200"], 0, "host"), ["2112", 0]);
await history.recordProgress("host", "2112", 700, { force: true });
check("  half way through one: there", await pick("titles", ["200"], 0, "host"), ["2112", 700_000]);
check("  somebody else, who hasn't seen it: the first of season 1, not the specials", await pick("titles", ["200"], 0, "guest"), ["2111", 0]);
await history.recordProgress("host", "2112", 1_430, { force: true });
check("  season 1 finished: the first of season 2", await pick("titles", ["200"], 0, "host"), ["2121", 0]);
await history.recordProgress("host", "2121", 1_430, { force: true });
check("  all of it watched: from the start again", await pick("titles", ["200"], 0, "host"), ["2111", 0]);
await history.recordProgress("host", "101", 3_000, { force: true });
await history.recordProgress("host", "102", 5_990, { force: true });
await history.recordProgress("host", "103", 20, { force: true });
check("a movie left half way: there; one watched, or barely begun: its start", [await pick("titles", ["101"], 0, "host"), await pick("titles", ["102"], 0, "host"), await pick("titles", ["103"], 0, "host")],
  [["101", 3_000_000], ["102", 0], ["103", 0]]);
await history.recordProgress("late", "2112", 700, { force: true });
delete all["2112"];
check("the episode they were in is gone from Plex: the next there is", await pick("titles", ["200"], 0, "late"), ["2121", 0]);
{
  // Replaced, and under another key.
  const again = episode("2119", night, nightSeasons[2]!, 2);
  all["2119"] = again;
  episodes["211"] = [again, episodes["211"]![1]!];
  history.forgetEpisodesForTests();
  check("  or the same one under the key it has now, from where they were", await pick("titles", ["200"], 0, "late"), ["2119", 700_000]);
  await history.recordProgress("done", "2119", 1_430, { force: true });
  delete all["2119"];
  episodes["211"] = [episodes["211"]![1]!];
  history.forgetEpisodesForTests();
  check("  one they had finished is gone: the one after it, not the first", await pick("titles", ["200"], 0, "done"), ["2121", 0]);
}
await history.recordProgress("brief", "2111", 45, { force: true });
check("45 seconds into an episode: there, as its page's button would", await pick("titles", ["200"], 0, "brief"), ["2111", 45_000]);
{
  const few = Array.from({ length: 4 }, (_, i) => episode(`22${i + 1}0`, night, nightSeasons[1]!, i + 1));
  for (const e of few) all[e.ratingKey] = e;
  episodes["212"] = few;
  collections["903"] = [nightSeasons[1]!];
  await history.recordProgress("inside", "2230", 700, { force: true });
  check("a season of a collection: the episode they are in, though those before it were never seen here", await pick("collections", ["903"], 0, "inside"), ["2230", 700_000]);
  await history.recordProgress("inside", "2230", 1_430, { force: true });
  check("  and once that is watched, the one after it", await pick("collections", ["903"], 0, "inside"), ["2240", 0]);
}

console.log("— libraries that change, and fairness —");
{
  await pick("movies");
  const had = sections["1"]!.items;
  sections["1"]!.items = had.slice(0, 1);
  check("a library that shrank since it was counted: drawn again, not nothing", await pick("movies", [], 0.9), ["101", 0]);
  sections["1"]!.items = Array.from({ length: 4 }, (_, i) => movie(`40${i}`, `Movie ${i}`));
  for (const m of sections["1"]!.items) all[m.ratingKey] = m;
  forgetLuckyForTests();
  // The same numbers each time, for the same answer.
  let x = 12345;
  const dice = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const count: Record<string, number> = {};
  let twice = 0;
  let before = "";
  for (let i = 0; i < 2000; i++) {
    const key = (await pickLucky("roller", { from: "movies", keys: [] }, dice))!.item.ratingKey;
    count[key] = (count[key] ?? 0) + 1;
    if (key === before) twice++;
    before = key;
  }
  const shares = Object.values(count).map((c) => c / 2000);
  check("four movies, 2,000 presses: a quarter each, and hardly ever one twice in a row", [shares.length, shares.every((s) => s > 0.21 && s < 0.29), twice <= 4], [4, true, true]);
  sections["1"]!.items = had;
  forgetLuckyForTests();
}

console.log("— asked for by the page —");
const app = express();
app.use(express.json());
app.use("/api/lucky", requireAuth, luckyRoutes);
const api = http.createServer(app);
await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/lucky`;
const token = createSession("host", []);
const ask = async (method: string, t: string | null = token) => {
  const res = await fetch(base, { method, headers: t ? { Authorization: `Bearer ${t}` } : {} });
  return [res.status, (await res.json()) as Record<string, any>] as const;
};
check("signed out: neither", [(await ask("GET", null))[0], (await ask("POST", null))[0]], [401, 401]);
check("off: said so, and nothing is given", [(await ask("GET"))[1], (await ask("POST")).map((x) => (typeof x === "object" ? x.code : x))], [{ on: false }, [404, "lucky-off"]]);
Object.assign(process.env, { LUCKY_BUTTON: "1", LUCKY_PLAYS: "titles", LUCKY_TITLES: "101" });
check("on, from the moment it is saved", (await ask("GET"))[1], { on: true });
const [status, given] = await ask("POST");
check("  and a title as the library's own cards have it, with where to start", [status, given.item.ratingKey, given.item.title, given.item.type, given.item.thumb, given.positionMs],
  [200, "101", "Heat", "movie", "/api/plex/thumb/library/metadata/101/thumb/1", 3_000_000]);
process.env.LUCKY_TITLES = "555";
check("nothing to play", (await ask("POST")).map((x) => (typeof x === "object" ? [x.code, x.error] : x)), [404, ["lucky-nothing", "No title is available to play. Please try again later."]]);
down = true;
for (const [plays, list] of [["titles", "101"], ["movies", ""], ["collections", ""]]) {
  Object.assign(process.env, { LUCKY_PLAYS: plays, LUCKY_TITLES: list, LUCKY_COLLECTIONS: "900" });
  forgetLuckyForTests();
  check(`Plex down (${plays}): that it couldn't, not that there is nothing`, (await ask("POST")).map((x) => (typeof x === "object" ? x.code : x)), [502, "lucky-failed"]);
}
down = false;
process.env.LUCKY_PLAYS = "movies";
check("  and back: as before", (await ask("POST"))[0], 200);

console.log("— chosen in the settings —");
const choices = plexChoices();
const names = (l: Array<{ key: string; name: string; detail: string }>) => l.map((c) => [c.key, c.name, c.detail].join("|"));
check("libraries of movies and shows, not music", names(await choices.search("library", "")), ["1|Movies|Movies", "2|TV|TV shows", "4|Unfinished|TV shows"]);
check("collections by name, with where they are and how many", names(await choices.search("collection", "")), ["901|Crime|Movies · 1 title", "900|Mixed|Movies · 2 titles"]);
check("  searched", names(await choices.search("collection", "cri")), ["901|Crime|Movies · 1 title"]);
check("titles: movies and shows, not episodes or people", [names(await choices.search("title", "ni")), names(await choices.search("title", "r"))], [["200|Night Shows|2000 · TV show", "102|Ronin|1990 · Movie"], []]);
check("the names of the ones chosen, less any that are gone", [names(await choices.named("title", ["103", "555", "200"])).sort(), await choices.named("title", ["555"]), names(await choices.named("collection", ["900"]))],
  [["103|Collateral|1990 · Movie", "200|Night Shows|2000 · TV show"], [], ["900|Mixed|Movies · 2 titles"]]);
const titles = settingDef("LUCKY_TITLES")!;
check("saved as their keys, once each", [readSetting(titles, "101, 102,101"), shownSetting(titles, "101 102"), readSetting(titles, "Heat")], [{ value: "101,102" }, "101,102", { error: "Choose from the list" }]);
check("  and more than 500 are refused", readSetting(titles, Array.from({ length: 501 }, (_, i) => i + 1).join(",")), { error: "Up to 500 can be selected" });

api.close();
plex.close();
history.closeHistoryDb();
closeSessionDb();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
