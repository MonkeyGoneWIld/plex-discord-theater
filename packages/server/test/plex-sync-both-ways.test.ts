/**
 * A linked account kept the same here and in Plex, scenario by scenario,
 * against a stand-in Plex that keeps what an account has seen the way Plex
 * does: a view count, a resume point and when it was last viewed for each
 * title, play events beside them, and its own Continue Watching list.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plex-sync-both-ways-"));
process.env.THUMB_CACHE_DIR = dir;
process.env.PLEX_URL = "http://plex.test";
process.env.PLEX_TOKEN = "server-token";
process.env.DISCORD_CLIENT_SECRET = "secret";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

// ─── The clock ──────────────────────────────────────────────────
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const later = (minutes: number) => { skew += minutes * 60_000; };
const seconds = () => Math.floor(Date.now() / 1000);

// Minutes from now are never waited for: they are kept, and run when asked.
const waiting: Array<{ minutes: number; run: () => void; id: object }> = [];
const realTimeout = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;
globalThis.setTimeout = ((run: () => void, ms = 0, ...args: unknown[]) => {
  if (ms < 60_000) return realTimeout(run, ms, ...args as []);
  const id = { unref: () => id };
  waiting.push({ minutes: ms / 60_000, run, id });
  return id;
}) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id: object) => {
  const i = waiting.findIndex((w) => w.id === id);
  if (i >= 0) waiting.splice(i, 1); else realClear(id as never);
}) as unknown as typeof clearTimeout;
const runWaiting = async () => { for (const w of waiting.splice(0)) { later(w.minutes); w.run(); } await new Promise((r) => realTimeout(r, 60)); };

// ─── Plex ───────────────────────────────────────────────────────
const RUNTIME = 6_000_000; // 100 minutes
interface Title { key: string; type: "movie" | "episode"; section: string; title: string; show?: string; season?: number; index?: number }
const titles = new Map<string, Title>();
const film = (key: string, section = "1") => titles.set(key, { key, type: "movie", section, title: `Film ${key}` });
for (const k of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) film(k);
film("77", "9"); // a library this account has and the bot doesn't
for (let i = 1; i <= 6; i++) titles.set(`50${i}`, { key: `50${i}`, type: "episode", section: "2", title: `Episode ${i}`, show: "500", season: 1, index: i });

interface Seen { count: number; offset: number; at: number }
class Account {
  seen = new Map<string, Seen>();
  hidden = new Map<string, number>();
  events: Array<{ ratingKey: string; viewedAt: number }> = [];
  of(key: string): Seen {
    let s = this.seen.get(key);
    if (!s) this.seen.set(key, s = { count: 0, offset: 0, at: 0 });
    return s;
  }
  /** Marked watched; a real play leaves an event as well. */
  watch(key: string, played = false) {
    const s = this.of(key);
    s.count++; s.offset = 0; s.at = seconds();
    if (played) this.events.push({ ratingKey: key, viewedAt: s.at });
  }
  unwatch(key: string) { this.seen.delete(key); }
  resume(key: string, ms: number) {
    const s = this.of(key);
    // Plex keeps no resume point in the first minute.
    s.offset = ms >= 60_000 ? ms : 0;
    s.at = seconds();
    this.hidden.delete(key);
  }
  /** Its Continue Watching: films in progress, and for each show the episode in progress or the next. */
  list(): Array<{ t: Title; at: number }> {
    const out: Array<{ t: Title; at: number }> = [];
    const shows = new Map<string, { t: Title; s: Seen }>();
    for (const [key, s] of this.seen) {
      const t = titles.get(key);
      if (!t || (!s.count && !s.offset)) continue;
      if (t.type === "movie") { if (s.offset && !this.hidden.has(key)) out.push({ t, at: s.at }); continue; }
      const old = shows.get(t.show!);
      if (!old || old.s.at < s.at || (old.s.at === s.at && old.t.index! < t.index!)) shows.set(t.show!, { t, s });
    }
    for (const { t, s } of shows.values()) {
      const next = s.offset ? t : [...titles.values()].find((x) => x.show === t.show && x.index! > t.index! && !this.seen.get(x.key)?.count);
      if (next && !this.hidden.has(next.key)) out.push({ t: next, at: s.at });
    }
    return out.sort((a, b) => b.at - a.at);
  }
}
const accounts = new Map<string, Account>(["ann", "bo", "cy", "di", "ed", "owner"].map((n) => [n, new Account()]));
const tokens = new Map<string, string>([["server-token", "owner"], ["ann-server", "ann"], ["bo-server", "bo"], ["cy-server", "cy"], ["di-server", "di"], ["ed-server", "ed"]]);
let plexDown = false;
let plexTv: "up" | "down" | "signed out" = "up";
/** Requests that change something in Plex. */
let sent: string[] = [];
const describe = (t: Title, s?: Seen) => ({
  ratingKey: t.key, type: t.type, title: t.title, duration: RUNTIME, librarySectionID: Number(t.section), updatedAt: 1_600_000_000,
  ...(t.show && { grandparentRatingKey: t.show, grandparentTitle: `Show ${t.show}`, parentRatingKey: `${t.show}9`, parentIndex: t.season, index: t.index }),
  ...(s?.count && { viewCount: s.count }), ...(s?.offset && { viewOffset: s.offset }), ...(s?.at && { lastViewedAt: s.at }),
});
const list = (Metadata: unknown[], more = {}) => Response.json({ MediaContainer: { size: Metadata.length, Metadata, ...more } });

let linking = "ann";
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const method = (init?.method ?? "GET").toUpperCase();
  const head = new Headers(init?.headers);
  if (url.hostname !== "plex.test") {
    if (plexTv === "down") throw new TypeError("fetch failed");
    if (url.pathname === "/api/v2/pins") return Response.json({ id: 1, code: "c" });
    if (url.pathname.startsWith("/api/v2/pins/")) return Response.json({ authToken: `${linking}-account` });
    if (plexTv === "signed out") return new Response("", { status: 401 });
    const who = (head.get("X-Plex-Token") ?? "").split("-")[0];
    if (url.pathname === "/api/v2/user") return Response.json({ id: `id-${who}`, username: who });
    if (url.pathname === "/api/v2/resources") {
      const token = [...tokens].find(([t, n]) => n === who && t !== "server-token")?.[0];
      return Response.json([{ provides: "server", clientIdentifier: "machine", accessToken: token }]);
    }
    return new Response("", { status: 404 });
  }
  if (plexDown) throw new TypeError("fetch failed");
  const token = url.searchParams.get("X-Plex-Token")!;
  const who = tokens.get(token);
  if (!who) return new Response("<html>401 Unauthorized</html>", { status: 401 });
  const acct = accounts.get(who)!;
  const q = (k: string) => url.searchParams.get(k);
  const p = url.pathname;
  const start = Number(q("X-Plex-Container-Start") ?? 0);
  const size = Number(q("X-Plex-Container-Size") ?? 1e9);
  if (p === "/identity") return Response.json({ MediaContainer: { machineIdentifier: "machine" } });
  if (p === "/:/prefs") return Response.json({ MediaContainer: { Setting: [] } });
  if (p === "/library/sections") {
    return Response.json({ MediaContainer: { Directory: [{ key: "1", type: "movie" }, { key: "2", type: "show" }, ...(who === "owner" ? [] : [{ key: "9", type: "movie" }])] } });
  }
  const section = /^\/library\/sections\/(\d+)\/all$/.exec(p)?.[1];
  if (section) {
    const all = [...titles.values()].filter((t) => t.section === section)
      .map((t) => describe(t, acct.seen.get(t.key))).sort((a, b) => (b.lastViewedAt ?? 0) - (a.lastViewedAt ?? 0));
    return list(all.slice(start, start + size), { totalSize: all.length });
  }
  if (p === "/status/sessions/history/all") {
    return list(acct.events.map((e) => ({ ...e, duration: RUNTIME, historyKey: "/status/sessions/history/1" })).reverse().slice(start, start + size));
  }
  if (p === "/hubs/continueWatching/items") return list(acct.list().map(({ t, at }) => ({ ...describe(t, acct.seen.get(t.key)), lastViewedAt: at })).slice(start, start + size));
  if (p === "/hubs") return Response.json({ MediaContainer: { Hub: [{ hubIdentifier: "home.continue", Metadata: acct.list().map(({ t, at }) => ({ ...describe(t, acct.seen.get(t.key)), lastViewedAt: at })) }] } });
  const leaves = /^\/library\/metadata\/(\d+)\/(?:allLeaves|children)$/.exec(p)?.[1];
  if (leaves) return list([...titles.values()].filter((t) => t.show && leaves.startsWith(t.show)).map((t) => describe(t, acct.seen.get(t.key))));
  const keys = /^\/library\/metadata\/([\d,]+)$/.exec(p)?.[1]?.split(",");
  if (keys) {
    if (keys[0] === "500") return list([{ ratingKey: "500", type: "show", title: "Show 500" }]);
    const found = keys.map((k) => titles.get(k)).filter((t): t is Title => !!t && (who !== "owner" || t.section !== "9"));
    return found.length ? list(found.map((t) => describe(t, acct.seen.get(t.key)))) : new Response("404 Not Found", { status: 404 });
  }
  const key = q("key") ?? q("ratingKey") ?? "";
  const each = key === "500" ? [...titles.values()].filter((t) => t.show === "500").map((t) => t.key) : [key];
  sent.push(`${p.split("/").pop()} ${key}${q("time") ? ` ${q("time")}` : ""}`);
  if (!titles.has(each[0])) return new Response("404 Not Found", { status: 404 });
  if (p === "/:/scrobble") { each.forEach((k) => acct.watch(k)); return new Response(""); }
  if (p === "/:/unscrobble") { each.forEach((k) => acct.unwatch(k)); return new Response(""); }
  if (p === "/:/progress") {
    if (Number(q("time")) <= 0) return new Response("", { status: 400 });
    acct.resume(key, Number(q("time")));
    return new Response("");
  }
  if (p === "/actions/removeFromContinueWatching" && method === "PUT") { acct.hidden.set(key, seconds()); return new Response(""); }
  return new Response("not mocked", { status: 404 });
};

// ─── An installation from before a line of history said whether Plex has it ──
const DAY = 86_400_000;
{
  const secret = crypto.createHash("sha256").update("plex-account-link:secret").digest();
  const lock = (text: string) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", secret, iv);
    const out = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), out.toString("base64url")].join(":");
  };
  const h = new Database(path.join(dir, "watch-history.sqlite"));
  h.exec(`CREATE TABLE watch_history (user_id TEXT NOT NULL, rating_key TEXT NOT NULL, position_ms INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
    watched INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL, type TEXT NOT NULL, thumb TEXT, show_thumb TEXT, show_title TEXT, parent_title TEXT,
    parent_index INTEGER, item_index INTEGER, year INTEGER, parent_rating_key TEXT, grandparent_rating_key TEXT, dismissed INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, rating_key))`);
  const line = h.prepare("INSERT INTO watch_history (user_id, rating_key, position_ms, duration_ms, watched, title, type, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'movie', ?)");
  const watched = (user: string, key: string, daysAgo: number) => line.run(user, key, RUNTIME, RUNTIME, 1, `Film ${key}`, Date.now() - daysAgo * DAY);
  for (const user of ["signed in", "signed out", "never linked"]) { watched(user, "1", 5); watched(user, "2", 5); watched(user, "3", 0.5); }
  h.close();
  const a = new Database(path.join(dir, "plex-accounts.sqlite"));
  a.exec(`CREATE TABLE plex_accounts (user_id TEXT PRIMARY KEY, token_encrypted TEXT NOT NULL, server_token_encrypted TEXT, plex_user_id TEXT NOT NULL,
    username TEXT NOT NULL, email TEXT, thumb TEXT, linked_at INTEGER NOT NULL, last_sync_at INTEGER, last_sync_error TEXT, history_sync_version INTEGER NOT NULL DEFAULT 1)`);
  const link = a.prepare("INSERT INTO plex_accounts (user_id, token_encrypted, server_token_encrypted, plex_user_id, username, linked_at, last_sync_at) VALUES (?, ?, ?, ?, ?, 1, ?)");
  link.run("signed in", lock("cy-account"), lock("cy-server"), "id-cy", "cy", Date.now() - DAY);
  link.run("signed out", lock("di-account"), null, "id-di", "di", Date.now() - DAY);
  a.close();
  // In Plex only the second is still watched: the others were removed there, or never got there.
  for (const who of ["cy", "di"]) accounts.get(who)!.seen.set("2", { count: 1, offset: 0, at: seconds() - 5 * 86_400 });
}

const server = await import("../src/services/plex-accounts.js");
const history = await import("../src/services/watch-history.js");
const continueOf: (userId: string, limit?: number) => Promise<Array<{ ratingKey: string; positionMs: number }>> =
  (server as Record<string, never>)["getContinueWatchingFor"] ?? history.getContinueWatching;
const dismiss: (userId: string, key: string) => Promise<void> =
  (server as Record<string, never>)["dismissContinueWatching"] ?? history.dismissFromContinueWatching;
const row = (user: string, key: string) => { const e = history.getProgress(user, key); return e ? (e.watched ? "watched" : `at ${Math.round(e.positionMs / 60_000)} min`) : "nothing"; };
const inPlex = (who: string, key: string) => { const s = accounts.get(who)!.seen.get(key); return s?.offset ? `at ${Math.round(s.offset / 60_000)} min` : s?.count ? "watched" : "nothing"; };
const home = async (user: string) => (await continueOf(user)).map((e) => `${e.ratingKey}${e.positionMs ? ` ${Math.round(e.positionMs / 60_000)}` : ""}`);
const link = async (user: string, who: string) => { linking = who; await server.startPlexAccountLink(user); await server.pollPlexAccountLink(user); };
/** Watched here, up to a minute, as the room's heartbeat says it: saved, then sent. */
const play = async (user: string, key: string, minute: number, force = true) => {
  const entry = await history.recordProgress(user, key, minute * 60, { force });
  if (entry) await server.pushProgressToPlex(user, entry, force).catch(() => {});
};
/** The Activity opened again. Gives what was sent to Plex by it. */
const open = async (user = "u") => {
  sent = [];
  try { await server.syncPlexAccount(user); } catch { /* the page says so */ }
  return sent;
};
const ann = accounts.get("ann")!;

console.log("— updated from a version before this —");
check("linked, and watched here since the last sync, but removed in Plex: nothing is sent", await open("signed in"), []);
check("  it is as in Plex", ["1", "2", "3"].map((k) => row("signed in", k)), ["nothing", "watched", "nothing"]);
await link("signed out", "di");
check("signed out since then: linked again, only what came after the last sync is sent", await open("signed out"), ["scrobble 3"]);
check("  the rest is as in Plex", ["1", "2", "3"].map((k) => row("signed out", k)), ["nothing", "watched", "watched"]);
await link("never linked", "ed");
check("never linked: all of it is new to Plex", (await open("never linked")).sort(), ["scrobble 1", "scrobble 2", "scrobble 3"]);

console.log("— opened again, nothing done here meanwhile —");
await link("u", "ann");
await open();
later(1);
await play("u", "1", 40);
await play("u", "1", 99);
await server.setPlexItemWatched("u", "2", true);
later(24 * 60);
check("nothing is sent to Plex", await open(), []);
check("  and nothing changed on either side", [row("u", "1"), row("u", "2"), inPlex("ann", "1"), inPlex("ann", "2")], ["watched", "watched", "watched", "watched"]);

console.log("— removed from watched in Plex, while the Activity is closed —");
await server.setPlexItemWatched("u", "3", true);
await play("u", "4", 99);
later(24 * 60);
ann.unwatch("3");
ann.unwatch("4");
check("nothing is sent to Plex", await open(), []);
check("  it stays removed in Plex", [inPlex("ann", "3"), inPlex("ann", "4")], ["nothing", "nothing"]);
check("  and is removed here", [row("u", "3"), row("u", "4")], ["nothing", "nothing"]);
later(60);
ann.watch("5", true);
await open();
check("one played on a television is watched here", row("u", "5"), "watched");
later(1);
ann.unwatch("5");
await open();
check("  removed in Plex a minute later, its play event is no reason to bring it back", row("u", "5"), "nothing");

console.log("— removed in Plex: Continue Watching —");
await play("u", "6", 30);
await play("u", "501", 99);
check("a film in progress and a show's next episode are there", (await home("u")).sort(), ["502", "6 30"]);
later(60);
ann.unwatch("6");
ann.unwatch("501");
check("removed in Plex, they are gone at once", await home("u"), []);
await open();
check("  and stay gone", [await home("u"), row("u", "6"), row("u", "501")], [[], "nothing", "nothing"]);
await play("u", "6", 30);
later(1);
ann.hidden.set("6", seconds());
check("removed from Continue Watching in Plex, it isn't there either", await home("u"), []);
await open();
check("  though it can still be resumed, as in Plex", [row("u", "6"), await home("u")], ["at 30 min", []]);
later(1);
await play("u", "6", 35);
check("  watched further, it is back", await home("u"), ["6 35"]);
later(1);
await dismiss("u", "6");
check("removed from it here, it is removed in Plex", [ann.list().length, await home("u")], [0, []]);
later(1);
ann.resume("6", 50 * 60_000);
check("  gone on with in Plex, it is back in both", await home("u"), ["6 50"]);
await play("u", "501", 99);
await dismiss("u", "502");
check("a show's next episode too", [ann.list().map((x) => x.t.key), await home("u")], [["6"], ["6 50"]]);

console.log("— done in Plex, for here —");
later(60);
ann.watch("7");
ann.resume("8", 20 * 60_000);
await open();
check("marked watched and in progress there, the same here", [row("u", "7"), row("u", "8")], ["watched", "at 20 min"]);
later(60);
ann.resume("8", 70 * 60_000);
await open();
check("  further on there, further on here", row("u", "8"), "at 70 min");
later(60);
ann.resume("8", 10 * 60_000);
check("  and back again, nothing sent", [await open(), row("u", "8")], [[], "at 10 min"]);
ann.watch("77");
await open();
check("a title from a library the bot doesn't have isn't taken over", row("u", "77"), "nothing");
check("  a next episode nobody has played isn't history", history.getHistory("u").items.filter((e) => e.positionMs === 0).length, 0);

console.log("— a title's own page —");
later(60);
ann.unwatch("7");
check("opened, it is as in Plex: no longer watched", [(await server.getPlexItemWatchedState("u", "7")).watched, row("u", "7")], [false, "nothing"]);
ann.resume("7", 25 * 60_000);
await server.getPlexItemWatchedState("u", "7");
check("  and in progress there is in progress here", row("u", "7"), "at 25 min");

console.log("— watched here —");
later(60);
sent = [];
for (let m = 96; m < 100; m += 0.5) { await play("u", "9", m); later(0.5); }
check("through the credits, Plex is told once", [sent.filter((s) => s === "scrobble 9").length, ann.seen.get("9")?.count], [1, 1]);
later(60);
sent = [];
await play("u", "9", 0.3);
await play("u", "9", 0.6);
check("started again for half a minute, it is still watched in both", [row("u", "9"), inPlex("ann", "9"), sent], ["watched", "watched", []]);
await play("u", "9", 5);
check("  five minutes in, it is being watched again", [row("u", "9"), inPlex("ann", "9")], ["at 5 min", "at 5 min"]);
await server.setPlexItemWatched("u", "9", true);
await server.setPlexItemWatched("u", "9", false);
later(1);
await open();
check("marked unwatched here, it stays unwatched in both", [row("u", "9"), inPlex("ann", "9")], ["nothing", "nothing"]);
await play("u", "8", 0);
later(1);
let error = "";
await server.syncPlexAccount("u").catch((e: Error) => { error = e.message; });
check("back at its very start, which Plex takes no resume point for, the sync goes on", error, "");

console.log("— Plex doesn't answer —");
later(60);
await play("u", "2", 40);
await play("u", "3", 0.5);
plexDown = true;
await play("u", "2", 99);
await play("u", "3", 45);
plexDown = false;
check("finished meanwhile, Plex doesn't know", [inPlex("ann", "2"), inPlex("ann", "3")], ["at 40 min", "nothing"]);
later(1);
const caught = await open();
check("  it is told once it answers again, of these and nothing else", [caught.sort(), inPlex("ann", "2"), inPlex("ann", "3")], [["progress 3 2700000", "scrobble 2"], "watched", "at 45 min"]);
check("  and only once", await open(), []);
plexDown = true;
await play("u", "3", 50);
plexDown = false;
later(5);
ann.resume("3", 80 * 60_000);
later(5);
check("gone on with in Plex after that, Plex's is the newer", [await open(), row("u", "3")], [[], "at 80 min"]);
const before = history.getHistory("u").total;
plexDown = true;
await open();
check("a sync that can't read Plex removes nothing", history.getHistory("u").total, before);
check("  and Continue Watching is there from here", (await home("u")).includes("3 80"), true);
plexDown = false;

console.log("— Plex away as something ends, and nobody opens the Activity again —");
later(60);
plexDown = true;
await play("u", "2", 45);
await play("u", "2", 46);
check("tried again a minute later, once", waiting.map((w) => w.minutes), [1]);
await runWaiting();
check("  still away: five minutes after that", [waiting.map((w) => w.minutes), inPlex("ann", "2")], [[5], "watched"]);
plexDown = false;
sent = [];
await runWaiting();
check("  back again, it is told, and that is the end of it", [sent, inPlex("ann", "2"), waiting.length], [["progress 2 2760000"], "at 46 min", 0]);

console.log("— straight out of the player —");
{
  later(60);
  ann.seen.clear(); ann.hidden.clear(); await open();
  await play("u", "501", 40);
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => { if (String(input).includes("/:/")) await new Promise((r) => setTimeout(r, 80)); return real(input, init); };
  const entry = await history.recordProgress("u", "501", 99 * 60, { force: true });
  const telling = server.pushProgressToPlex("u", entry!, true);
  check("an episode just finished, its next one is offered while Plex is still being told", await home("u"), ["502"]);
  await telling;
  globalThis.fetch = real;
  plexDown = true;
  await play("u", "502", 40);
  plexDown = false;
  await play("u", "502", 41);
  plexDown = true;
  await play("u", "502", 99);
  plexDown = false;
  check("  and when Plex couldn't be told", await home("u"), ["503"]);
  await open();
  check("  the same once it has been", await home("u"), ["503"]);
  waiting.length = 0;
}

console.log("— while a sync is reading —");
{
  later(60);
  await play("u", "1", 30);
  const real = globalThis.fetch;
  let during: (() => Promise<void>) | null = async () => { await server.setPlexItemWatched("u", "7", false); await play("u", "1", 55); await play("u", "4", 20); };
  globalThis.fetch = async (input, init) => {
    const res = await real(input, init);
    if (during && String(input).includes("/library/sections/1/all")) { const go = during; during = null; await go(); }
    return res;
  };
  await open();
  globalThis.fetch = real;
  check("what is done here meanwhile isn't undone", [row("u", "7"), row("u", "1"), row("u", "4")], ["nothing", "at 55 min", "at 20 min"]);
  await open();
  check("  nor by the next one", [row("u", "7"), row("u", "1"), row("u", "4"), inPlex("ann", "1")], ["nothing", "at 55 min", "at 20 min", "at 55 min"]);
}

console.log("— linking —");
const bo = accounts.get("bo")!;
bo.watch("1"); bo.watch("2"); bo.resume("3", 15 * 60_000);
later(24 * 60);
for (const [k, m] of [["1", 20], ["4", 99], ["5", 50], ["7", 30]] as const) await play("v", k, m);
await dismiss("v", "7");
check("before it, nothing goes to anyone's account", [inPlex("bo", "4"), inPlex("owner", "4")], ["nothing", "nothing"]);
await link("v", "bo");
await open("v");
check("both are brought together: what was watched here goes there", [inPlex("bo", "4"), inPlex("bo", "5")], ["watched", "at 50 min"]);
check("  what was watched there comes here", [row("v", "2"), row("v", "3")], ["watched", "at 15 min"]);
check("  what was taken off Continue Watching here is off it there", [inPlex("bo", "7"), bo.list().map((x) => x.t.key).sort()], ["at 30 min", ["1", "3", "5"]]);
check("  and a film seen long ago in Plex keeps its count", [bo.seen.get("1")?.count, inPlex("bo", "1"), row("v", "1")], [1, "at 20 min", "at 20 min"]);
server.unlinkPlexAccount("v");
later(60);
bo.unwatch("4");
bo.watch("5");
await play("v", "6", 45);
await link("v", "bo");
check("unlinked and linked again: only what is new here is sent", await open("v"), ["progress 6 2700000"]);
check("  and what was removed in Plex stays removed", [row("v", "4"), row("v", "5"), inPlex("bo", "4")], ["nothing", "watched", "nothing"]);

console.log("— a file replaced, or a title removed from Plex —");
later(60);
await play("u", "8", 99);
titles.delete("8");
later(60);
check("its history stays here, and nothing is sent", [await open(), row("u", "8")], [[], "watched"]);

console.log("— the sign-in —");
tokens.delete("ann-server");
tokens.set("ann-new", "ann");
later(60);
ann.watch("4");
await open();
check("a new key for the server is fetched by itself", [server.getPlexAccountStatus("u").linked, server.getPlexAccountStatus("u").lastSyncError, row("u", "4")], [true, null, "watched"]);
plexTv = "down";
later(60);
ann.unwatch("4");
await open();
check("without plex.tv, it still syncs with the server", row("u", "4"), "nothing");
plexTv = "signed out";
const kept = history.getHistory("u").total;
// A server that lets its own network in without a sign-in answers as its owner.
tokens.set("ann-new", "owner");
accounts.get("owner")!.watch("9");
await open();
check("signed out on plex.tv: said so, and nobody else's history taken over",
  [server.getPlexAccountStatus("u").linked, row("u", "9"), history.getHistory("u").total === kept], [false, "nothing", true]);

server.closePlexAccountsDb();

history.closeHistoryDb();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
