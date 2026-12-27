/**
 * "Cast in this scene", the scan (services/cast/scanner.ts): where the viewers
 * are comes first, two rooms take turns, a title is looked at once, and what
 * was put right by hand stays right, in the next episode as well. Against a
 * small Plex whose preview "pictures" say who is in them, and a stand-in for
 * the process that finds faces.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Portrait } from "../src/services/cast/grouping.js";
import type { Fix, ScanResult } from "../src/services/cast/title-scan.js";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cast-"));
process.env.PLEX_TOKEN = "test-token";
delete process.env.TMDB_API_KEY;
delete process.env.TVDB_API_KEY;
delete process.env.PLAYBACK_ENGINE;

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

/** Everybody a direction of their own; the same one, a little different each time. */
const PEOPLE = ["Ann", "Bob", "Cid", "Dee", "Guest"];
const direction = (who: string) => { const v = new Float32Array(128); v[PEOPLE.indexOf(who) + 1] = 1; return v; };

// ── Plex ──
/** Who is in each picture, one every two seconds. */
const film = (seconds: number, who: (s: number) => string[]) => Array.from({ length: seconds / 2 }, (_, i) => who(i * 2));
const pictures: Record<string, string[][]> = {
  "11": film(1200, (s) => (s < 300 ? ["Ann"] : s < 900 ? ["Ann", "Bob"] : ["Cid"])),
  "12": film(1200, () => ["Dee"]),
  "21": film(600, (s) => (s < 200 ? ["Ann", "Guest"] : ["Bob"])),
  "22": film(600, () => ["Guest"]),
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
      return [url, who ? direction(who) : null];
    })));
  }
  title(key: string, cast: Portrait[], fixes: Fix[], stepS: number, endS: number) { this.scans.set(key, new TitleScan({ cast, fixes, stepS, endS })); return Promise.resolve(); }
  cast(key: string, cast: Portrait[], fixes: Fix[]) { this.scans.get(key)?.recast(cast, fixes); }
  forget(key: string) { this.scans.delete(key); }
  stop() { this.scans.clear(); }
  async pictures(key: string, list: Array<{ n: number; bytes: Uint8Array }>, how: { sort: boolean; done: boolean }): Promise<{ ms: number; result: ScanResult | null }> {
    while (!this.open) await pause(2);
    await pause(1);
    if (this.order.length === this.dieAt) { this.dieAt = -1; this.scans.clear(); this.gone(); throw new Error("the face process stopped: SIGSEGV"); }
    if (list.length) this.order.push(`${key.split(":")[0]}@${(list[0]!.n * 4) / 60}`);
    const scan = this.scans.get(key)!;
    for (const p of list) {
      const who = JSON.parse(Buffer.from(p.bytes).toString()) as string[];
      scan.add(p.n, who.map((w, i) => ({ box: { x: 0.2 + i * 0.4, y: 0.2, w: 0.1, h: 0.2 }, vector: direction(w), quality: 0.8, aside: 0 }) as never), null);
    }
    return { ms: 1, result: how.sort || how.done ? scan.result(how.done) : null };
  }
}
const store = new CastStore(":memory:");
let finder!: Finder;
const fresh = (kept = store) => new CastScanner(kept, (gone) => (finder = new Finder(gone)) as never);
const listed = (a: Awaited<ReturnType<InstanceType<typeof CastScanner>["answer"]>>, at: number) =>
  (a?.data?.cast ?? []).filter(([, spans]) => spans.some(([f, t]) => at >= f && at < t)).map(([p]) => a!.data!.people[p]!.name);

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

console.log("— and after that —");
scanner.drop();
scanner = fresh();
{
  const files = asked.filter((p) => p.endsWith("/indexes/sd")).length;
  await ask("1", 30);
  check("there at the first answers", await until(async () => (await ask("1", 30))!.state === "ready", 500), true);
  const kept = (await ask("1", 30))!;
  check("kept, and the same", [kept.progress.kept, listed(kept, 600)], [true, ["Ann", "Bob"]]);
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
  check("its own cast first, then the show's", one.data!.people.map((p) => p.name), ["Dee", "Ann", "Bob"]);
  check("those it knows", [listed(one, 100), listed(one, 400)], [["Ann"], ["Bob"]]);
  check("somebody there it doesn't", one.data!.unknown.length, 1);
  const row = store.row(21)!;
  const stranger = row.scan.found.findIndex((f) => !f.shown);
  check("a name that isn't in the cast is turned down", scanner.fix(21, stranger, "Nobody Known"), null);
  check("and a face that isn't there", scanner.fix(21, 99, "Dee"), null);
  // The guest is Dee under make-up.
  scanner.fix(21, stranger, "Dee");
  check("put right, for whoever is watching as well", listed((await ask("91"))!, 100), ["Dee", "Ann"]);
  await ask("92", 0);
  await until(async () => (await ask("92", 0))!.state === "ready");
  check("the next episode doesn't credit her", (await ask("92", 0))!.data!.people.map((p) => p.name), ["Ann", "Bob"]);
  check("and in it she stays without a name", (await ask("92", 0))!.data!.cast, []);
  const again = store.row(21)!.scan.found.findIndex((f) => f.shown && store.row(21)!.scan.members[f.person!]!.name === "Dee");
  scanner.fix(21, again, null);
  check("nobody of the cast after all", [listed((await ask("91"))!, 100), (await ask("91"))!.data!.unknown.length], [["Ann"], 0]);
  check("and forgotten as a look of hers", store.looksOf("Dee").filter((l) => l[5]! > 0.5).length, 0);
}

console.log("— where there is nothing to go on —");
{
  const none = async (key: string) => { await ask(key, 0); await until(async () => (await ask(key, 0))!.state === "unavailable"); const a = (await ask(key, 0))!; return [a.state, a.why, a.data!.people.length]; };
  check("no previews in Plex: the cast alone", await none("3"), ["unavailable", "no-pictures", 4]);
  check("not a movie or an episode", (await none("4")).slice(0, 2), ["unavailable", "no-cast"]);
  check("a title that is gone", await ask("404", 0), null);
  process.env.CAST_LIBRARIES = "7";
  check("a library that wasn't chosen", await ask("1", 0), null);
  process.env.CAST_LIBRARIES = "7,1";
  check("one that was", !!(await ask("1", 0)), true);
  delete process.env.CAST_LIBRARIES;
  process.env.CAST_IN_SCENE = "0";
  check("turned off", await ask("1", 0), null);
  delete process.env.CAST_IN_SCENE;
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
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
