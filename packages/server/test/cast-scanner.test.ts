/**
 * "Cast in this scene", the scan (services/cast/scanner.ts): where the viewers
 * are comes first, two rooms take turns, a title is looked at once, and what
 * was put right by hand stays right, in the next episode as well; and with the
 * film itself to read, that takes the previews' place a stretch at a time, for
 * as long as somebody watches. Against a small Plex whose preview "pictures"
 * say who is in them, and a stand-in for the process that finds faces.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { deserialize, serialize } from "node:v8";
import type { Fix, ScanResult, Who } from "../src/services/cast/title-scan.js";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cast-"));
process.env.PLEX_TOKEN = "test-token";
delete process.env.TMDB_API_KEY;
delete process.env.TVDB_API_KEY;
delete process.env.PLAYBACK_ENGINE;
process.env.CAST_IN_SCENE = "1";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
async function until(what: () => unknown, ms = 5000): Promise<boolean> {
  for (const from = Date.now(); Date.now() - from < ms;) { if (await what()) return true; await pause(5); }
  return false;
}

/** Whose photo is taken from the side. */
const turned = new Set<string>();
/** Everybody a direction of their own; the same one, a little different each time. */
const PEOPLE = ["Ann", "Bob", "Cid", "Dee", "Guest"];
const direction = (who: string) => { const v = new Float32Array(128); v[PEOPLE.indexOf(who) + 1] = 1; return v; };

// ── Plex ──
/** Who is in each picture, one every two seconds. */
const every2s = (seconds: number, who: (s: number) => string[]) => Array.from({ length: seconds / 2 }, (_, i) => who(i * 2));
const pictures: Record<string, string[][]> = {
  "11": every2s(1200, (s) => (s < 300 ? ["Ann"] : s < 900 ? ["Ann", "Bob"] : ["Cid"])),
  "12": every2s(1200, () => ["Dee"]),
  "15": every2s(1200, () => ["Ann"]),
  "16": every2s(1200, () => ["Guest"]),
  "21": every2s(600, (s) => (s < 200 ? ["Ann", "Guest"] : ["Bob"])),
  "22": every2s(600, () => ["Guest"]),
};
const role = (tag: string, r: string) => ({ tag, role: r, thumb: `/people/${tag}.jpg` });
const title = (ratingKey: string, partId: number, more: object) => ({
  ratingKey, type: "movie", title: `Film ${ratingKey}`, duration: 1_200_000, librarySectionID: 1,
  Role: [role("Ann", "A"), role("Bob", "B"), role("Cid", "C"), role("Dee", "D")], Media: [{ Part: [{ id: partId, indexes: "sd", size: 1000 }] }], ...more,
});
const items: Record<string, object> = {
  "1": title("1", 11, {}),
  "2": title("2", 12, {}),
  "3": title("3", 13, {}),
  "4": title("4", 14, { type: "clip" }),
  "5": title("5", 15, { Genre: [{ tag: "Adventure" }, { tag: "Animation" }] }),
  "6": title("6", 16, {}),
  "7": title("7", 17, { type: "episode", title: "The Journey's End", grandparentRatingKey: "8", index: 3, parentIndex: 1, Role: undefined }),
  "8": { ratingKey: "8", type: "show", title: "Frieren", Genre: [{ tag: "Animation" }], Guid: [{ id: "tvdb://424536" }] },
  "9": { ratingKey: "9", type: "show", title: "A Show", Role: [role("Ann", "A"), role("Bob", "B")] },
  "91": title("91", 21, { type: "episode", title: "One", grandparentRatingKey: "9", index: 1, parentIndex: 1, duration: 600_000, Role: [role("Dee", "Visitor")] }),
  "92": title("92", 22, { type: "episode", title: "Two", grandparentRatingKey: "9", index: 2, parentIndex: 1, duration: 600_000, Role: undefined }),
};
function bif(all: string[][]): Buffer {
  const jpegs = all.map((who) => Buffer.from(JSON.stringify(who)));
  const head = Buffer.alloc(64 + (jpegs.length + 1) * 8);
  Buffer.from([0x89, 0x42, 0x49, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32LE(jpegs.length, 12);
  head.writeUInt32LE(1000, 16);
  let at = head.length;
  jpegs.forEach((j, i) => { head.writeUInt32LE(i * 2, 64 + i * 8); head.writeUInt32LE(at, 68 + i * 8); at += j.length; });
  head.writeUInt32LE(at, 68 + jpegs.length * 8);
  return Buffer.concat([head, ...jpegs]);
}
const asked: string[] = [];
const plex = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://plex");
  asked.push(url.pathname);
  const meta = /^\/library\/metadata\/(\d+)$/.exec(url.pathname);
  if (meta) {
    const item = items[meta[1]!];
    res.writeHead(item ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ MediaContainer: { Metadata: item ? [item] : [] } }));
    return;
  }
  const part = /^\/library\/parts\/(\d+)\/indexes\/sd$/.exec(url.pathname);
  if (part && pictures[part[1]!]) { res.end(bif(pictures[part[1]!]!)); return; }
  if (url.pathname === "/photo/:/transcode") { res.end(url.searchParams.get("url")); return; }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((r) => { plex.listen(0, "127.0.0.1", r); });
process.env.PLEX_URL = `http://127.0.0.1:${(plex.address() as AddressInfo).port}`;

const { CastScanner } = await import("../src/services/cast/scanner.js");
const { CastStore } = await import("../src/services/cast/store.js");
const { TitleScan } = await import("../src/services/cast/title-scan.js");

// ── What finds faces ──
const looked = (who: string[]) => ({
  look: null, lit: null,
  faces: who.map((w, i) => ({ face: { box: { x: 0.2 + i * 0.4, y: 0.2, w: 0.1, h: 0.2 }, vector: direction(w), quality: 0.8, aside: 0 } as never, jpeg: Buffer.from(w) })),
});
/** In the anime: Frieren all along, Fern from the fifth minute, and somebody of nobody's. */
const CHARACTERS = ["frieren", "fern", "stark"];
const drawing = (c: number) => { const v = new Float32Array(768); v[c * 3 + 1] = 1; v[600] = 0.35; return v.map((x) => x / Math.hypot(1, 0.35)); };
const drawnThere = (s: number) => ({
  look: null, lit: null,
  faces: [0, ...(s >= 300 ? [1] : []), ...(s < 60 ? [100] : [])].map((c, i) => ({ face: { box: { x: 0.1 + i * 0.3, y: 0.2, w: 0.1, h: 0.2 }, vector: drawing(c), quality: 1, aside: 0 } as never, jpeg: Buffer.from("drawn") })),
});
/** Who is in the film itself: the previews of title 6 know none of them. */
const inFilm = (s: number) => (s < 600 ? ["Ann", "Bob"] : ["Cid"]);
class Finder {
  /** Which title and which minute, in the order they were looked at. */
  readonly order: string[] = [];
  readonly scans = new Map<string, InstanceType<typeof TitleScan>>();
  open = true;
  dieAt = -1;
  constructor(readonly gone: () => void) {}
  photos(list: Array<{ url: string; bytes: Uint8Array }>) {
    return Promise.resolve(new Map(list.map(({ url, bytes }) => {
      const who = PEOPLE.find((p) => Buffer.from(bytes).toString().includes(p));
      return [url, who ? { vector: direction(who), aside: turned.has(who) ? 0.9 : 0 } : null];
    })));
  }
  /** Whom it was given last. */
  who: Who | null = null;
  /** Pictures of characters: each a direction of its own as well. */
  drawings(list: Array<{ url: string; bytes: Uint8Array }>) {
    return Promise.resolve(new Map(list.map(({ url, bytes }) => { const c = CHARACTERS.findIndex((n) => Buffer.from(bytes).toString().includes(n)); return [url, c < 0 ? [] : [drawing(c)]]; })));
  }
  title(key: string, who: Who, fixes: Fix[], stepS: number, endS: number, had: Uint8Array | null) {
    this.who = who;
    const scan = new TitleScan({ who, fixes, stepS, endS });
    if (had) scan.load(deserialize(had));
    this.scans.set(key, scan);
    return Promise.resolve();
  }
  save(key: string) { const scan = this.scans.get(key); return Promise.resolve(scan ? serialize(scan.save()) : null); }
  /** Which stretch of the film, in the order they were read; from here on it can't be. */
  readonly read: number[] = [];
  unreadable = false;
  cast(key: string, who: Who, fixes: Fix[]) { this.who = who; this.scans.get(key)?.recast(who, fixes); }
  forget(key: string) { this.scans.delete(key); }
  stop() { this.scans.clear(); }
  async film(key: string, _film: unknown, fromS: number, lengthS: number, sort: boolean) {
    while (!this.open) await pause(2);
    await pause(1);
    if (this.unreadable) return { ms: 1, pictures: 0, why: "No such file", result: null };
    for (let s = fromS; s < fromS + lengthS; s += 10) this.read.push(s);
    const scan = this.scans.get(key)!;
    for (let n = 0; n < lengthS * 2; n++) scan.addFilm(fromS, n, this.who?.drawn ? drawnThere(fromS + n / 2) : looked(inFilm(fromS + n / 2)));
    scan.filmed(fromS, fromS + lengthS);
    return { ms: 1, pictures: lengthS * 2, why: null, result: sort ? scan.result(false) : null };
  }
  async previews(key: string, list: Array<{ n: number; bytes: Uint8Array }>, how: { sort: boolean; done: boolean }): Promise<{ ms: number; pictures: number; why: string | null; result: ScanResult | null }> {
    while (!this.open) await pause(2);
    await pause(1);
    if (this.order.length === this.dieAt) { this.dieAt = -1; this.scans.clear(); this.gone(); throw new Error("the face process stopped: SIGSEGV"); }
    if (list.length) this.order.push(`${key.split(":")[0]}@${(list[0]!.n * 4) / 60}`);
    const scan = this.scans.get(key)!;
    for (const p of list) {
      scan.addPreview(p.n, looked(JSON.parse(Buffer.from(p.bytes).toString()) as string[]));
    }
    return { ms: 1, pictures: list.length, why: null, result: how.sort || how.done ? scan.result(how.done) : null };
  }
}
const store = new CastStore(":memory:");
let finder!: Finder;
let film: object | null = null;
const fresh = (kept = store) => new CastScanner(kept, (gone) => (finder = new Finder(gone)) as never, () => Promise.resolve(film) as never);
const listed = (a: Awaited<ReturnType<InstanceType<typeof CastScanner>["answer"]>>, at: number) =>
  (a?.data?.cast ?? []).filter(([, spans]) => spans.some(([f, t]) => at >= f && at < t)).map(([p]) => a!.data!.people[p]!.name);

/** What the dashboard is told: each player asking, and each step it took. */
const { setAdminHooks } = await import("../src/services/admin-hooks.js");
const told = { uses: [] as Array<Record<string, unknown>>, steps: [] as Array<Record<string, unknown>> };
setAdminHooks({ castUse: (e) => { told.uses.push({ ...e }); }, processing: (e) => { told.steps.push({ ...e }); } });

console.log("— the first time a title is played —");
let scanner = fresh();
finder.open = false;
const ask = (ratingKey: string, at?: number, since?: string, viewer = "v1") => scanner.answer({ ratingKey, partId: null, viewer, ...(at === undefined ? {} : { at }), ...(since ? { since } : {}) });
{
  const first = await ask("1", 620);
  check("answered at once, with the cast", [first!.state, first!.progress.kept], ["starting", false]);
  await until(async () => (await ask("1", 620))!.state === "scanning");
  finder.open = true;
  await until(() => finder.order.length >= 3);
  check("the scan starts where they are, and goes on ahead of them", finder.order.slice(0, 2), ["11@10", "11@11"]);
  // They skip to the end.
  finder.open = false;
  await pause(20);
  const before = finder.order.length;
  await ask("1", 1100);
  finder.open = true;
  await until(() => finder.order.length >= before + 3);
  check("a skip moves it there", finder.order.slice(before, before + 3).includes("11@18"), true);
  await until(async () => (await ask("1", 1100))!.progress.pictures > 200);
  const middle = (await ask("1", 1100))!;
  const same = (await ask("1", 1100, middle.sig))!;
  check("nothing sent again that hasn't changed", same.sig === middle.sig ? same.data === undefined : true, true);
  check("done", await until(async () => (await ask("1", 1100))!.state === "ready"), true);
  const all = (await ask("1", 1100))!;
  check("all of it is covered", all.data!.covered, [[0, 1200]]);
  check("who is where", [listed(all, 100), listed(all, 600), listed(all, 1100)], [["Ann"], ["Ann", "Bob"], ["Cid"]]);
  check("somebody credited who never comes on isn't listed", all.data!.cast.map(([p]) => all.data!.people[p]!.name), ["Ann", "Bob", "Cid"]);
  check("every minute once", [finder.order.length, new Set(finder.order).size], [20, 20]);
  check("with how long it took", [all.progress.firstMs !== null, all.progress.completeMs !== null, all.progress.source], [true, true, "plex"]);
}

{
  const last = told.uses.at(-1)!;
  check("the dashboard is told who asked, of which title, and how far it is", [last.userId, last.ratingKey, last.state, last.share, last.keptAt, last.named, last.credited, last.anime], ["v1", "1", "ready", 1, null, 3, 4, false]);
  check("  and what it took: the first names, and all of it, each once", [told.steps.map((s) => [s.kind, s.ok, s.ratingKey]), told.steps.every((s) => (s.ms as number) >= 0)], [[["cast names", true, "1"], ["cast scan", true, "1"]], true]);
}

console.log("— and after that —");
scanner.drop();
scanner = fresh();
{
  const files = asked.filter((p) => p.endsWith("/indexes/sd")).length;
  await ask("1", 30);
  check("there at the first answers", await until(async () => (await ask("1", 30))!.state === "ready", 500), true);
  const kept = (await ask("1", 30))!;
  check("kept, and the same", [kept.progress.kept, listed(kept, 600)], [true, ["Ann", "Bob"]]);
  check("  which the dashboard is told, with when that was, and no step of work", [typeof told.uses.at(-1)!.keptAt, told.steps.length], ["number", 2]);
  check("nothing looked at again", [asked.filter((p) => p.endsWith("/indexes/sd")).length - files, finder.order.length], [0, 0]);
  (items["1"] as { Media: Array<{ Part: Array<{ size: number }> }> }).Media[0]!.Part[0]!.size = 2000;
  scanner.drop();
  await ask("1", 30);
  check("another file of it is looked at afresh", await until(async () => finder.order.length > 0 && !(await ask("1", 30))!.progress.kept), true);
  await until(async () => (await ask("1", 30))!.state === "ready");
}

console.log("— two rooms —");
{
  scanner.drop();
  store.forgetTitle(11);
  finder.order.length = 0;
  finder.open = false;
  await ask("1", 0);
  await ask("2", 0, undefined, "v2");
  // The one after this, which nobody is watching yet.
  await ask("91");
  await until(async () => (await ask("1", 0))!.state === "scanning" && (await ask("2", 0, undefined, "v2"))!.state === "scanning" && (await ask("91"))!.state === "scanning");
  finder.open = true;
  await until(() => finder.order.length >= 40);
  const [a, b] = [finder.order.slice(0, 8).filter((o) => o.startsWith("11@")).length, finder.order.slice(0, 8).filter((o) => o.startsWith("12@")).length];
  check("take turns", [a, b], [4, 4]);
  check("the next episode waits for both", finder.order.slice(0, 40).some((o) => o.startsWith("21@")), false);
  check("and is looked at then", await until(async () => (await ask("91"))!.state === "ready"), true);
}

console.log("— episodes, and putting a name right —");
{
  const one = (await ask("91"))!;
  check("its own cast first, then the show's", [store.row(21)!.scan.members.map((p) => p.name), one.data!.credited], [["Dee", "Ann", "Bob"], 3]);
  check("those it knows", [listed(one, 100), listed(one, 400)], [["Ann"], ["Bob"]]);
  const row = store.row(21)!;
  check("somebody there it doesn't", row.scan.found.filter((f) => !f.shown).length, 1);
  check("with pictures of them for the dashboard", [store.face(21, 0, 0)!.toString().length > 2, store.face(21, 0, 99)], [true, null]);
  const stranger = row.scan.found.findIndex((f) => !f.shown);
  check("a name that isn't in the cast is turned down", scanner.fix(21, stranger, "Nobody Known"), null);
  check("and a face that isn't there", scanner.fix(21, 99, "Dee"), null);
  // The guest is Dee under make-up.
  scanner.fix(21, stranger, "Dee");
  check("put right, for whoever is watching as well", listed((await ask("91"))!, 100), ["Dee", "Ann"]);
  await ask("92", 0);
  await until(async () => (await ask("92", 0))!.state === "unavailable");
  check("the next episode doesn't credit her", store.row(22)!.scan.members.map((p) => p.name), ["Ann", "Bob"]);
  check("and in it she stays without a name: there is nobody to show", [(await ask("92", 0))!.data!.cast, (await ask("92", 0))!.why], [[], "no-cast"]);
  const again = store.row(21)!.scan.found.findIndex((f) => f.shown && store.row(21)!.scan.members[f.person!]!.name === "Dee");
  scanner.fix(21, again, null);
  check("nobody of the cast after all", listed((await ask("91"))!, 100), ["Ann"]);
  check("and forgotten as a look of hers", store.looksOf("Dee").filter((l) => l[5]! > 0.5).length, 0);
}

console.log("— where there is nothing to go on —");
{
  const none = async (key: string) => { await ask(key, 0); await until(async () => (await ask(key, 0))!.state === "unavailable"); const a = (await ask(key, 0))!; return [a.state, a.why, a.data!.cast.length]; };
  const looks = finder.order.length;
  check("no previews in Plex, and no film to read", await none("3"), ["unavailable", "no-pictures", 0]);
  check("not a movie or an episode", await none("4"), ["unavailable", "no-cast", 0]);
  check("a cartoon", await none("5"), ["unavailable", "animated", 0]);
  check("none of which was looked at", finder.order.length, looks);
  check("nobody recognized all through", await none("6"), ["unavailable", "no-cast", 0]);
  check("a title that is gone", await ask("404", 0), null);
  process.env.CAST_LIBRARIES = "7";
  check("a library that wasn't chosen", await ask("1", 0), null);
  process.env.CAST_LIBRARIES = "7,1";
  check("one that was", !!(await ask("1", 0)), true);
  delete process.env.CAST_LIBRARIES;
  process.env.CAST_IN_SCENE = "0";
  check("turned off", await ask("1", 0), null);
  delete process.env.CAST_IN_SCENE;
  check("  and off where nobody has said: it has to be turned on", await ask("1", 0), null);
  process.env.CAST_IN_SCENE = "on";
  check("  turned on, in a word of a compose file", !!(await ask("1", 0)), true);
  process.env.CAST_IN_SCENE = "1";
}

console.log("— a photo from the side —");
{
  // Dee's one photo is a profile: it names her where she is seen as clearly, as a still would, and the others as before.
  turned.add("Dee");
  const s3 = new CastStore(":memory:");
  const had = finder;
  const other = fresh(s3);
  finder = had;
  const got = async () => (await other.answer({ ratingKey: "1", partId: null, viewer: "v", at: 0 }))!;
  await until(async () => (await got()).state === "ready");
  check("changes nothing for anybody else", [listed(await got(), 100), listed(await got(), 600)], [["Ann"], ["Ann", "Bob"]]);
  check("and is kept with its angle", s3.photo("/people/Dee.jpg")!.aside, 0.9);
  other.close();
  turned.clear();
}

console.log("— anime —");
{
  // AniList, the list of what is which there, and the collection, as they answer.
  const asks: number[] = [];
  const npy = (rows: Float32Array[]) => {
    const head = `{'descr': '<f4', 'fortran_order': False, 'shape': (${rows.length}, 768), }`.padEnd(117) + "\n";
    const start = Buffer.from([0x93, ...Buffer.from("NUMPY"), 1, 0, head.length & 255, head.length >> 8]);
    return Buffer.concat([start, Buffer.from(head), ...rows.map((r) => Buffer.from(r.buffer, r.byteOffset, r.byteLength))]);
  };
  const real = globalThis.fetch;
  const character = (id: number, full: string, main: boolean, ja: string, en: string | null) => ({ role: main ? "MAIN" : "SUPPORTING", node: { id, name: { full, alternative: [] }, image: { large: `https://pictures.test/${full.toLowerCase()}.png` } }, ja: [{ name: { full: ja } }], en: en ? [{ name: { full: en } }] : [] });
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const json = (v: unknown) => Promise.resolve(new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } }));
    if (url.includes("anime-list-mini")) return json([{ anilist_id: 154587, type: "TV", tvdb_id: 424536, season: { tvdb: 1 } }, { anilist_id: 5, type: "TV", tvdb_id: 1 }]);
    if (url.includes("graphql.anilist.co")) {
      const { page } = (JSON.parse(String(init!.body)) as { variables: { page: number } }).variables;
      asks.push(page);
      return json({ data: { Media: { title: { romaji: "Sousou no Frieren", english: "Frieren" }, characters: { pageInfo: { hasNextPage: page === 1 }, edges: page === 1 ? [character(1, "Frieren", true, "Atsumi Tanezaki", "Mallorie Rodak"), character(2, "Fern", true, "Kana Ichinose", null)] : [character(3, "Stark", false, "Chiaki Kobayashi", null)] } } } });
    }
    if (url.includes("characters.json")) return json([["fb", "frieren", "frieren", "sousou_no_frieren"], ["aa", "stark_sousou_no_frieren", "stark_(sousou_no_frieren)", "sousou_no_frieren"], ["cc", "fern_plant", "fern_(plant)", "plants"]].map(([hprefix, short_tag, tag, copyright]) => ({ hprefix, short_tag, tag, copyright })));
    if (url.includes("feat.npy")) return Promise.resolve(new Response(npy(Array.from({ length: 5 }, () => drawing(url.includes("stark") ? 2 : 0).map((x) => x * 9)))));
    if (url.includes("pictures.test")) return Promise.resolve(new Response(url));
    return real(input as never, init);
  }) as typeof fetch;
  film = {};
  const s5 = new CastStore(":memory:");
  scanner = fresh(s5);
  await scanner.prepare("7", "v1");
  check("on its page: the characters are asked for, and what they look like read", [asks, s5.drawn("https://pictures.test/fern.png")!.length, finder.read.length], [[1, 2], 1, 0]);
  await ask("7", 10);
  check("recognized by the drawings", await until(async () => (await ask("7", 10))!.state === "ready", 9000), true);
  const a = (await ask("7", 10))!;
  check("its characters, with their voices", [a.anime, a.data!.people.map((p) => [p.name, p.voices?.ja, p.voices?.en]), a.data!.credited], [true, [["Frieren", "Atsumi Tanezaki", "Mallorie Rodak"], ["Fern", "Kana Ichinose", null]], 3]);
  check("each when they are there, and a stranger isn't one of them", [listed(a, 30), listed(a, 200), listed(a, 700)], [["Frieren"], ["Frieren"], ["Frieren", "Fern"]]);
  check("no previews are waited for", [finder.order.length, a.progress.source], [0, "film"]);
  check("the collection's looks of those it has: not of a plant", finder.who!.drawn!.map((d) => [d.looks.length, d.looks[0] ? Math.round(Math.hypot(...d.looks[0]) * 100) / 100 : 0]), [[5, 1], [0, 0], [5, 1]]);
  check("and nothing asked twice", asks, [1, 2]);
  const stranger = s5.row(17)!.scan.found.findIndex((f) => !f.shown);
  scanner.fix(17, stranger, "Stark");
  check("one put right by hand, for this show and nothing else", [listed((await ask("7", 10))!, 30), s5.looksOf("Stark").length], [["Frieren", "Stark"], 0]);
  scanner.drop();
  scanner = fresh(s5);
  await ask("7", 10);
  await until(async () => (await ask("7", 10))!.state === "ready");
  check("kept, and still anime", [(await ask("7", 10))!.progress.kept, (await ask("7", 10))!.anime], [true, true]);
  await ask("5", 0);
  await until(async () => (await ask("5", 0))!.state === "unavailable");
  check("what is drawn and no anime isn't looked at", (await ask("5", 0))!.why, "animated");
  scanner.close();
  globalThis.fetch = real;
  film = null;
  scanner = fresh();
}

console.log("— the process that finds faces stops —");
{
  scanner.drop();
  store.forgetTitle(12);
  finder.order.length = 0;
  finder.dieAt = 7;
  await ask("2", 0);
  check("it is started again, and the title finished", await until(async () => (await ask("2", 0))!.state === "ready"), true);
  check("with everyone in it", listed((await ask("2", 0))!, 600), ["Dee"]);
  check("and what it had is looked at again", finder.order.length, 27);
}

console.log("— the film itself —");
{
  film = {};
  const s4 = new CastStore(":memory:");
  scanner = fresh(s4);
  finder.open = false;
  await ask("6", 610);
  await until(async () => (await ask("6", 610))!.state === "scanning");
  finder.open = true;
  await until(() => finder.read.length >= 4);
  check("the previews of where they are first, then the film from there", [finder.order[0], finder.read[0], finder.read.slice(0, 4).sort()], ["16@10", 610, [600, 610, 620, 630]]);
  await until(async () => listed((await ask("6", 610))!, 610).length > 0);
  check("somebody the previews didn't know", listed((await ask("6", 610))!, 610), ["Cid"]);
  finder.open = false;
  await pause(20);
  const so = (await ask("6", 610))!;
  check("both are told: how far the film is read, and what is known at all", [so.progress.source, so.progress.share > 0 && so.progress.share < 1, so.data!.film.some(([f, t]) => f <= 610 && t > 610), so.data!.covered.length > 0], ["film", true, true, true]);

  // Everybody leaves.
  const { now } = Date;
  finder.open = true;
  await until(() => finder.order.length >= 20);
  Date.now = () => now() + 90_000;
  await pause(60);
  await pause(400);
  const read = finder.read.length;
  await pause(60);
  check("nobody is watching: the film is read no further", [finder.read.length, read < 120], [read, true]);
  await scanner.tidy();
  check("what there is of it is kept", [s4.unfinished(16, 1000)!.film.filter(Boolean).length, scanner.now().length, s4.title(16, 1000)], [read, 0, null]);
  Date.now = now;
  const had = new Set(finder.read);
  await ask("6", 0);
  check("there again as soon as somebody is back", await until(async () => listed((await ask("6", 0))!, 700).length > 0, 1000), true);
  check("and gone on from there", await until(async () => (await ask("6", 0))!.state === "ready"), true);
  check("every stretch once", [finder.read.length, new Set(finder.read).size, had.size < 120], [120, 120, true]);
  const all = (await ask("6", 0))!;
  check("who is where", [listed(all, 100), listed(all, 900), all.data!.film, all.progress.source], [["Ann", "Bob"], ["Cid"], [[0, 1200]], "film"]);
  check("and nothing is left lying about", s4.unfinished(16, 1000), null);

  // What was only looked at in previews is looked at again now that there is a film.
  finder.unreadable = true;
  film = null;
  await ask("1", 0);
  await until(async () => (await ask("1", 0))!.state === "ready");
  film = {};
  scanner.drop();
  await ask("1", 0);
  check("a film that can't be read: its previews, then", await until(async () => { const a = (await ask("1", 0))!; return a.state === "ready" && a.progress.source === "plex"; }, 9000), true);
  // One without previews.
  finder.unreadable = false;
  await ask("3", 0);
  check("no previews, but the film", await until(async () => (await ask("3", 0))!.state === "ready"), true);
  scanner.close();
  film = null;
}

console.log("— read ahead, on a title's page —");
{
  const s2 = new CastStore(":memory:");
  scanner = fresh(s2);
  await scanner.prepare("1", "v1");
  check("everyone's photo is read, and nothing of the film", [["Ann", "Bob", "Cid", "Dee"].every((p) => s2.photo(`/people/${p}.jpg`)), finder.order.length], [true, 0]);
  scanner.close();
}
store.close();
plex.close();
console.log("— what the scan's own process is given —");
{
  const { ownEnv } = await import("../src/services/cast/face-process.js");
  process.env.PLEX_TOKEN ??= "a token";
  const env = ownEnv();
  check("ONNX Runtime reports nothing to Microsoft, and no key or token goes along", [env.ORT_DISABLE_TELEMETRY, env.PLEX_TOKEN ?? null], ["1", null]);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
