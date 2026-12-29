/**
 * The admin page's server (admin/server.ts): signing in, nothing had without
 * it, the rooms it shows live and why each stream is what it is, the logs and
 * settings, and the secrets it never shows.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "admin-test-"));
process.env.LOG_TO_FILE = "0";
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-logs-"));
process.env.LOG_DIR = logDir;
const PASSWORD = "correct horse battery";
const PLEX_TOKEN = "plex-token-never-shown-1234";
process.env.PLEX_TOKEN = PLEX_TOKEN;
process.env.PLEX_URL = "http://plexuser:plexpass@127.0.0.1:9/?X-Plex-Token=url-token-never-shown";
process.env.ALLOWED_GUILD_IDS = "";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

fs.writeFileSync(path.join(logDir, "theater-2026-11-10.log"), [
  "2026-11-10T23:12:18.639Z [PlexReport] showing a stream in Plex's Now Playing session=644e8377 ratingKey=58859",
  "2026-11-10T23:12:19.000Z [WARN] [HLS] Stop refused — others are still on this stream session=eec5874e",
  "2026-11-10T23:12:20.000Z [ERROR] [FFmpeg] run failed session=3552164a url=http://plex/x?X-Plex-Token=leaked-in-a-log",
  "2026-11-10T23:12:21.000Z [Auth] header Authorization: Bearer abc.def.ghi",
  "2026-11-10T23:12:22.000Z [client:pv5xdvgb] [Buffer] stall ended stalledMs=840",
  "a line from something else",
].join("\n") + "\n");
fs.writeFileSync(path.join(logDir, "notes.txt"), "not a log\n");

// As index.ts has it: the settings before anything that reads them.
await import("../src/services/settings-store.js");
const { AdminPassword } = await import("../src/admin/password.js");
const { ADMIN_PORT_DEFAULT, createAdminApp, startAdminServer } = await import("../src/admin/server.js");
const { AdminSessions, cookieName, cookieToken } = await import("../src/admin/auth.js");
const { summaryOf } = await import("../src/admin/data.js");
const { rememberStreamNotes } = await import("../src/services/stream-notes.js");
const { attachWebSocketServer, closeWebSocketServer } = await import("../src/services/sync.js");
const { createSession } = await import("../src/middleware/auth.js");
const { instanceHosts } = await import("../src/routes/discord.js");
const { WebSocket } = await import("ws");

const emptyDist = fs.mkdtempSync(path.join(os.tmpdir(), "admin-dist-"));
const said: string[] = [];
const password = new AdminPassword(process.env.THUMB_CACHE_DIR, (text) => said.push(text), PASSWORD);
const app = createAdminApp({ password, distDir: emptyDist, loginsPer15Min: 6, liveEveryMs: 50 });
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const login = (password: string) => fetch(`${origin}/api/login`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }),
});

console.log("\n— nothing without signing in —");
for (const p of ["/api/overview", "/api/live", "/api/logs", "/api/logs/files", "/api/settings", "/api/config", "/api/history", "/api/history/1", "/api/usage", "/api/visits",
  "/api/requests", "/api/people", "/api/people/111", "/api/places", "/api/names", "/api/caches", "/api/cast", "/api/cast/1", "/api/cast/1/face/0/0", "/api/graphs", "/api/history-file",
  "/api/export/history.csv", "/api/export/admin.sqlite", "/api/titles?keys=1", "/api/poster/1"]) {
  const res = await fetch(origin + p);
  check(`${p}: 401`, [res.status, ((await res.json()) as { error?: string }).error], [401, "Sign in first"]);
}
const unsignedTrim = await fetch(`${origin}/api/history-file/trim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{\"days\":1}" });
check("/api/history-file/trim: 401", unsignedTrim.status, 401);
const wrong = await login("not it");
check("a wrong password: 401 and no cookie", [wrong.status, wrong.headers.get("set-cookie")], [401, null]);
const port = new URL(origin).port;
const forged = await fetch(`${origin}/api/overview`, { headers: { Cookie: `pdt_admin_${port}=${"a".repeat(64)}` } });
check("a cookie it never gave: 401", forged.status, 401);

console.log("\n— signing in —");
const right = await login(PASSWORD);
const setCookie = right.headers.get("set-cookie") ?? "";
check("the password: 200, an HttpOnly, SameSite=Strict session cookie named for the port, not Secure over plain HTTP",
  [right.status, new RegExp(`^pdt_admin_${port}=[0-9a-f]{64};`).test(setCookie), /HttpOnly/.test(setCookie), /SameSite=Strict/.test(setCookie),
    /Secure/.test(setCookie)],
  [200, true, true, true, false]);
check("  kept for 400 days, as long as a browser keeps one", /Max-Age=34560000(;|$)/.test(setCookie), true);
const cookie = setCookie.split(";")[0];
const get = (p: string) => fetch(origin + p, { headers: { Cookie: cookie } });
const sessionNow = await get("/api/session");
check("  and the page knows it is signed in, and opening it renews the cookie",
  [await sessionNow.json(), (sessionNow.headers.get("set-cookie") ?? "").split(";")[0], /Max-Age=34560000/.test(sessionNow.headers.get("set-cookie") ?? "")],
  [{ signedIn: true, setup: false, minPassword: 12, unfinished: true, missing: true, lost: false, cast: false }, cookie, true]);
const unsignedSession = await fetch(`${origin}/api/session`);
check("  signed out, no cookie is set", [await unsignedSession.json(), unsignedSession.headers.get("set-cookie")], [{ signedIn: false, setup: false, minPassword: 12, unfinished: false, missing: false, lost: false, cast: false }, null]);
const noHistory = await get("/api/history");
check("  without a recorder, no history, and it says so", [noHistory.status, await noHistory.json()], [503, { error: "History recording is off: no writable data folder" }]);
check("  nor graphs, files or the history file",
  [(await get("/api/graphs")).status, (await get("/api/export/history.csv")).status, (await get("/api/history-file")).status], [503, 503, 503]);
// The caches page works without the history: a seek-bar preview on disk.
fs.mkdirSync(path.join(process.env.THUMB_CACHE_DIR, "previews"), { recursive: true });
fs.writeFileSync(path.join(process.env.THUMB_CACHE_DIR, "previews", "4021-320-i2.bif"), Buffer.alloc(1234));
type Caches = { caches: Array<{ id: string; bytes: number; items: number; list: Array<{ name: string; bytes: number }> }>; discord: unknown };
const caches = (await (await get("/api/caches")).json()) as Caches;
const previews = caches.caches.find((c) => c.id === "previews");
check("  the caches, without the history: each one, and what it holds",
  [caches.caches.map((c) => c.id), previews?.items, previews?.bytes, previews?.list.map((i) => i.name), caches.discord],
  [["stream", "ffmpeg", "art", "details", "subtitles", "pgs", "previews", "cast", "fonts"], 1, 1234, ["4021-320-i2.bif"], null]);
const noStore = (await get("/api/overview")).headers.get("cache-control");
check("  the API's answers are never cached", noStore, "no-store");

console.log("\n— a room, live —");
// A room as the Activity makes one: its host, a viewer, a stream whose
// playlist said it is re-encoded and why.
attachWebSocketServer(server);
const roomId = `admin-${crypto.randomUUID()}`;
instanceHosts.set(roomId, { hostUserId: "111", guildId: "999000", channelId: "888000", createdAt: 1_700_000_000_000 });
const sockets: InstanceType<typeof WebSocket>[] = [];
async function join(userId: string, username: string) {
  const token = createSession(userId, null);
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${token}`);
  sockets.push(ws);
  const seen: Array<{ type: string }> = [];
  ws.on("message", (d) => seen.push(JSON.parse(String(d))));
  await new Promise<void>((r, j) => { ws.once("open", () => r()); ws.once("error", j); });
  ws.send(JSON.stringify({ type: "join", sessionToken: token, instanceId: roomId, userId, username }));
  for (let i = 0; i < 80 && !seen.some((m) => m.type === "state"); i++) await sleep(25);
  return (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
}
const host = await join("111", "alex");
const sid = crypto.randomUUID();
rememberStreamNotes(sid, {
  engine: "ffmpeg", video: "transcode", reason: "10-bit picture: frames dropped on this player",
  kbps: 4000, audio: "transcode", audioReason: "AC3 isn't played here", range: null,
});
host({ type: "watching", value: true });
host({ type: "play", ratingKey: "58860", title: "Ghost Stories", subtitles: false, hlsSessionId: sid,
  position: 0, sessionOffset: 0, audioStreamId: 0, subtitleStreamId: 0 });
const viewer = await join("222", "robin");
viewer({ type: "watching", value: true });
type Overview = {
  totals: Record<string, number>;
  rooms: Array<{
    id: string; title: string | null; discord: Record<string, unknown>;
    clients: Array<{ userId: string; username: string; role: string; watching: boolean }>;
    streams: Array<{ hlsSessionId: string; decision: string; reason: string; summary: string; viewers: string[]; isHostStream: boolean; notes: Record<string, unknown> }>;
  }>;
};
let room: Overview["rooms"][number] | undefined;
for (let i = 0; i < 80; i++) {
  const o = (await (await get("/api/overview")).json()) as Overview;
  room = o.rooms.find((r) => r.id === roomId);
  if (room?.streams[0]?.viewers.length === 2) break;
  await sleep(25);
}
check("the room: its title, and where in Discord it is",
  [room?.title, room?.discord.guildId, room?.discord.channelId, room?.discord.hostUserId],
  ["Ghost Stories", "999000", "888000", "111"]);
check("  who is in it, by name, Discord id and role",
  room?.clients.map((c) => [c.username, c.userId, c.role, c.watching]),
  [["alex", "111", "host", true], ["robin", "222", "viewer", true]]);
const s = room?.streams[0];
check("  its stream: re-encoded, why, and who watches it",
  [s?.hlsSessionId, s?.decision, s?.reason, s?.viewers, s?.isHostStream],
  [sid, "transcode", "10-bit picture: frames dropped on this player", ["111", "222"], true]);
check("  in one line, the audio too",
  s?.summary, "Transcode: 10-bit picture: frames dropped on this player; audio converted (AC3 isn't played here)");
check("  the playlist's notes for the details, an empty one left out",
  [s?.notes.kbps, "range" in (s?.notes ?? {})], [4000, false]);
check("  its bitrate: the playlist's, until it has been measured, never the server's target",
  [s?.kbps, s?.kbpsSource], [4000, "playlist"]);
check("a copy, in one line", [summaryOf({ video: "copy" }), summaryOf({ video: "copy", audio: "transcode", audioReason: "AC3" })],
  ["Direct play", "Direct stream: audio converted (AC3)"]);
check("a stream whose playlist isn't made yet", summaryOf({}), "Starting: details pending");

const live = await fetch(`${origin}/api/live`, { headers: { Cookie: cookie } });
const reader = live.body!.getReader();
let text = "";
const started = Date.now();
while (Date.now() - started < 3000 && (text.match(/^data: /gm) ?? []).length < 2) {
  const { value, done } = await reader.read();
  if (done) break;
  text += new TextDecoder().decode(value);
}
await reader.cancel();
const events = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as Overview);
check("the live feed: an event stream, the rooms again and again",
  [live.headers.get("content-type"), events.length >= 2, events[0]?.rooms.some((r) => r.id === roomId)],
  ["text/event-stream", true, true]);

console.log("\n— the history, from the live room —");
{
  const { Recorder } = await import("../src/admin/recorder.js");
  const recorder = new Recorder({ dbPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "admin-hist-")), "admin.sqlite") });
  // Posters and running times, as Plex would give them.
  const titles = {
    info: async (k: string) => (k === "58860" ? { ratingKey: k, type: "episode", title: "The Red Paper", show: "Ghost Stories", season: 1, episode: 2,
      year: null, durationS: 1440, poster: true, tracks: {} } : null),
    poster: async (k: string) => (k === "58860" ? { type: "image/png", body: Buffer.from([1, 2, 3]) } : null),
  };
  // What Seerr says of a requested title now: declined since.
  const requestState = async (type: string, id: number) => (type === "movie" && id === 129 ? { mediaStatus: 1, requestStatus: 3 } : null);
  const withHistory = http.createServer(createAdminApp({ password, distDir: emptyDist, recorder, titles, requestState }));
  await new Promise<void>((r) => withHistory.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${(withHistory.address() as AddressInfo).port}`;
  const c = ((await fetch(`${at}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }) })).headers.get("set-cookie") ?? "").split(";")[0];
  const hget = (p: string) => fetch(at + p, { headers: { Cookie: c } });
  recorder.tick();
  recorder.tick(Date.now() + 2_000);
  type Plays = { plays: Array<{ id: number; title: string; guildId: string; names: string[]; streams: number; reencoded: number }> };
  const plays = (await (await hget("/api/history")).json()) as Plays;
  const p0 = plays.plays[0];
  check("the room's play, as it goes: where, who, its streams",
    [p0?.title, p0?.guildId, p0?.names, p0?.streams, p0?.reencoded], ["Ghost Stories", "999000", ["alex", "robin"], 1, 1]);
  type Play = { viewers: Array<{ username: string; watchedS: number }>; streams: Array<{ decision: string; reason: string }>; events: Array<{ kind: string }> };
  const one = (await (await hget(`/api/history/${p0?.id}`)).json()) as Play;
  check("  the whole of it: each viewer, each stream and why", [one.viewers.map((v) => v.username), one.streams.map((s) => [s.decision, s.reason])],
    [["alex", "robin"], [["transcode", "10-bit picture: frames dropped on this player"]]]);
  check("  a play there isn't", [(await hget("/api/history/999999")).status, (await hget("/api/history/abc")).status], [404, 404]);
  type Live = { rooms: Array<{ id: string; playId: number | null; clients: Array<{ userId: string; data?: { watchedS: number } }> }> };
  const liveRoom = ((await (await hget("/api/overview")).json()) as Live).rooms.find((r) => r.id === roomId);
  check("  the Now playing page: each viewer's play so far",
    [liveRoom?.playId === p0?.id, liveRoom?.clients.map((cl) => [cl.userId, typeof cl.data?.watchedS])],
    [true, [["111", "number"], ["222", "number"]]]);
  check("  and the room's delivery, for its graph", Array.isArray((liveRoom as unknown as { flow?: { points: unknown[] } })?.flow?.points), true);
  type Titles = { titles: Record<string, { show: string; durationS: number } | null> };
  const info = (await (await hget("/api/titles?keys=58860,99,abc,58860")).json()) as Titles;
  check("a title's poster and running time, by Plex item; what isn't an item is left out",
    [Object.keys(info.titles).sort(), info.titles["58860"]?.show, info.titles["58860"]?.durationS, info.titles["99"]],
    [["58860", "99"], "Ghost Stories", 1440, null]);
  const poster = await hget("/api/poster/58860");
  check("  its poster: the picture, kept by the browser for a day",
    [poster.status, poster.headers.get("content-type"), poster.headers.get("cache-control"), (await poster.arrayBuffer()).byteLength],
    [200, "image/png", "private, max-age=86400", 3]);
  check("  none for a title without one, or what isn't an item", [(await hget("/api/poster/99")).status, (await hget("/api/poster/abc")).status], [404, 404]);
  const usage = (await (await hget("/api/usage")).json()) as { usage: Array<{ kind: string; userId: string; guildId: string }> };
  const visits = (await (await hget("/api/visits")).json()) as { visits: Array<{ userId: string; result: string; guildId: string }>; results: Record<string, number> };
  check("  and each of them is a visit", [visits.visits.map((v) => [v.userId, v.guildId]).sort(), Object.values(visits.results).reduce((a, b) => a + b, 0)], [[["111", "999000"], ["222", "999000"]], 2]);
  check("  who came, where", usage.usage.map((u) => [u.kind, u.userId, u.guildId]).sort(), [["join", "111", "999000"], ["join", "222", "999000"]]);
  check("  and title requests, none yet", await (await hget("/api/requests")).json(), { requests: [] });
  type People = { people: Array<{ userId: string; username: string; plays: number; hosted: number }> };
  check("  everybody seen", ((await (await hget("/api/people")).json()) as People).people.map((p) => [p.userId, p.username, p.plays, p.hosted]).sort(),
    [["111", "alex", 1, 1], ["222", "robin", 1, 0]]);
  type Person = { person: { username: string }; plays: Array<{ title: string; role: string }>; places: Array<{ guildId: string; channelId: string }> };
  const person = (await (await hget("/api/people/222")).json()) as Person;
  check("  one person: what they watched, where",
    [person.person.username, person.plays.map((p) => [p.title, p.role]), person.places.map((p) => [p.guildId, p.channelId])],
    ["robin", [["Ghost Stories", "viewer"]], [["999000", "888000"]]]);
  check("  nobody by an ID never seen, or one that isn't an ID",
    [(await hget("/api/people/404")).status, (await hget("/api/people/abc")).status], [404, 404]);
  type Places = { guilds: Array<{ guildId: string; channels: Array<{ channelId: string; joins: number; plays: number }> }> };
  check("  each server and channel",
    ((await (await hget("/api/places")).json()) as Places).guilds.map((g) => [g.guildId, g.channels.map((ch) => [ch.channelId, ch.joins, ch.plays])]),
    [["999000", [["888000", 2, 1]]]]);
  type Cached = { discord: { all: { plays: number } } | null };
  check("  and the caches, with what Discord's cache handed players", ((await (await hget("/api/caches")).json()) as Cached).discord?.all.plays, 1);

  console.log("\n— graphs, files, the history file —");
  type G = { days: number; daily: unknown[]; totals: { plays: number; people: number; reencodes: number } };
  const graphs = (await (await hget("/api/graphs?days=7")).json()) as G;
  check("graphs: a week by day, and its totals", [graphs.days, graphs.daily.length, graphs.totals.plays, graphs.totals.people, graphs.totals.reencodes],
    [7, 7, 1, 2, 1]);
  check("  a period it can't use: 30 days", ((await (await hget("/api/graphs?days=soon")).json()) as G).days, 30);
  type GP = { lastHours: number | null; bucket: string; from: number; to: number };
  const byHours = (await (await hget("/api/graphs?hours=6")).json()) as GP;
  const fromTo = (await (await hget(`/api/graphs?from=${Date.UTC(2026, 8, 21)}&to=${Date.UTC(2026, 9, 2)}`)).json()) as GP;
  check("  the last so many hours, or 21 September to 1 October: as asked",
    [byHours.lastHours, byHours.bucket, byHours.to - byHours.from, fromTo.lastHours, fromTo.bucket, fromTo.from, fromTo.to],
    [6, "hour", 6 * 3_600_000, null, "day", Date.UTC(2026, 8, 21), Date.UTC(2026, 9, 2)]);
  check("  and the names of the servers and channels it knows", await (await hget("/api/names")).json(), { guilds: {}, channels: {}, channelTypes: {}, installs: {} });
  const csv = await hget("/api/export/history.csv");
  const csvBytes = Buffer.from(await csv.arrayBuffer());
  const csvLines = csvBytes.toString("utf8").replace(/^\uFEFF/, "").split("\r\n");
  check("the history as CSV: a file to save, UTF-8 with its mark, a line a play",
    [csv.status, csv.headers.get("content-type"), /^attachment; filename="theater-history-\d{8}-\d{4}\.csv"$/.test(csv.headers.get("content-disposition") ?? ""),
      csvBytes.subarray(0, 3).toString("hex"), csvLines[0].split(",").slice(0, 4), csvLines.length],
    [200, "text/csv; charset=utf-8", true, "efbbbf", ["id", "started_utc", "ended_utc", "title"], 3]);
  check("  each play's title, where, who", [csvLines[1].split(",")[3], csvLines[1].split(",")[5], csvLines[1].split(",")[11]],
    ["Ghost Stories", "999000", "alex; robin"]);
  const none = (await (await hget("/api/export/history.csv?q=nobody")).text()).split("\r\n");
  check("  honouring the list's search", none.length, 2);
  type J = { search: string | null; truncated: boolean; plays: Array<{ title: string; viewers: unknown[]; streams: Array<{ decision: string }>; events: unknown[] }> };
  const hj = (await (await hget("/api/export/history.json")).json()) as J;
  check("the history as JSON: each play whole, its viewers, streams and lines",
    [hj.search, hj.truncated, hj.plays.map((p) => [p.title, p.viewers.length, p.streams.map((s) => s.decision), p.events.length > 0])],
    [null, false, [["Ghost Stories", 2, ["transcode"], true]]]);
  check("  people, and launches and joins, too",
    [((await (await hget("/api/export/people.json")).json()) as { people: unknown[] }).people.length,
      (await (await hget("/api/export/usage.csv")).text()).split("\r\n").filter(Boolean).length],
    [2, 3]);
  recorder.request({ at: Date.now(), userId: "222", mediaType: "movie", tmdbId: 129, seasons: null, outcome: "failed", status: 500,
    error: "=HYPERLINK(\"http://evil.test\",\"x\")" });
  const rq = (await (await hget("/api/export/requests.csv")).text()).split("\r\n")[1];
  check("  text a spreadsheet would run as a formula stays text", rq.endsWith(`"'=HYPERLINK(""http://evil.test"",""x"")"`), true);
  type Asked = { requests: Array<{ tmdbId: number; current: unknown }> };
  check("a request, with what Seerr says of it now: declined since it was made",
    ((await (await hget("/api/requests")).json()) as Asked).requests.map((r) => [r.tmdbId, r.current]),
    [[129, { mediaStatus: 1, requestStatus: 3 }]]);
  check("  and on the person's page",
    ((await (await hget("/api/people/222")).json()) as Asked).requests.map((r) => r.current), [{ mediaStatus: 1, requestStatus: 3 }]);
  check("  a file it doesn't make",
    [(await hget("/api/export/nope.csv")).status, (await hget("/api/export/history.xml")).status, await (await hget("/api/export/history")).json()],
    [404, 404, { error: "Export not found" }]);
  const copy = await hget("/api/export/admin.sqlite");
  const copyBytes = Buffer.from(await copy.arrayBuffer());
  check("the whole history file, to save",
    [copy.status, copy.headers.get("content-type"), /filename="theater-admin-\d{8}-\d{4}\.sqlite"/.test(copy.headers.get("content-disposition") ?? ""),
      copyBytes.subarray(0, 15).toString("latin1")],
    [200, "application/vnd.sqlite3", true, "SQLite format 3"]);
  type F = { summary: { plays: number; open: number; requests: number; bytes: number }; trim: { before: number; plays: number; requests: number } | null };
  const file = (await (await hget("/api/history-file")).json()) as F;
  check("the history file: what it holds", [file.summary.plays, file.summary.open, file.summary.requests, file.summary.bytes > 0, file.trim],
    [1, 1, 1, true, null]);
  const askedAt = Date.now();
  const preview = ((await (await hget("/api/history-file?days=1")).json()) as F).trim;
  check("  and what removing what's older than a day would remove: none of it",
    [preview && Math.abs(preview.before - (askedAt - 86_400_000)) < 5_000, { ...preview, before: 0 }],
    [true, { before: 0, plays: 0, events: 0, usage: 0, visits: 0, requests: 0, people: 0 }]);
  const post = (body: string) => fetch(`${at}/api/history-file/trim`, { method: "POST", headers: { Cookie: c, "Content-Type": "application/json" }, body });
  const bad = await Promise.all(["{}", "{\"days\":0}", "{\"days\":\"x\"}", "{\"days\":1.5}", "{\"days\":4000}"].map(post));
  check("removing old history: only with how many days to keep, 1 to 3650",
    [bad.map((r) => r.status), ((await bad[0].json()) as { error: string }).error], [[400, 400, 400, 400, 400], "Say how many days to keep: 1 to 3650"]);
  const logged = console.log;
  const lines: string[] = [];
  console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
  const removed = await post("{\"days\":1}");
  console.log = logged;
  const r = (await removed.json()) as { plays: number; bytesBefore: number; bytesAfter: number };
  check("  it removes what's older, keeps what is going on, and logs it",
    [removed.status, r.plays, r.bytesBefore > 0, ((await (await hget("/api/history-file")).json()) as F).summary.plays,
      lines.some((l) => l.startsWith("[Admin] History older than 1 days removed: 0 plays"))],
    [200, 0, true, 1, true]);
  withHistory.close();
  recorder.close();
}

console.log("\n— logs —");
const files = (await (await get("/api/logs/files")).json()) as { files: Array<{ name: string }> };
check("only the bot's own log files are listed", files.files.map((f) => f.name), ["theater-2026-11-10.log"]);
type Logs = { lines: Array<{ level: string; tag: string | null; text: string; at: string | null }>; matched: number; scanned: number };
const all = (await (await get("/api/logs?file=theater-2026-11-10.log")).json()) as Logs;
check("every line, its level and tag read off it, a player's its own tag", all.lines.map((l) => [l.level, l.tag, l.client]),
  [["info", "PlexReport", null], ["warn", "HLS", null], ["error", "FFmpeg", null], ["info", "Auth", null],
    ["info", "Buffer", "pv5xdvgb"], ["info", null, null]]);
check("  a token in a line is never shown", [JSON.stringify(all).includes("leaked-in-a-log"), JSON.stringify(all).includes("abc.def.ghi")], [false, false]);
const warn = (await (await get("/api/logs?level=warn")).json()) as Logs;
check("warnings and errors: the newest file by default", warn.lines.map((l) => l.tag), ["HLS", "FFmpeg"]);
const found = (await (await get("/api/logs?q=EEC5874E")).json()) as Logs;
check("a search, whatever the case", [found.matched, found.scanned, found.lines[0]?.tag], [1, 6, "HLS"]);
const tagged = (await (await get("/api/logs?tag=plexreport")).json()) as Logs;
check("by tag", tagged.lines.map((l) => l.text.slice(0, 7)), ["showing"]);
const last = (await (await get("/api/logs?limit=2")).json()) as Logs;
check("the last few lines", last.lines.map((l) => l.tag), ["Buffer", null]);
for (const bad of ["../../../etc/passwd", "notes.txt", "theater-2026-11-10.log/../x", "..%2Fnotes.txt"]) {
  const res = await get(`/api/logs?file=${encodeURIComponent(bad)}`);
  check(`no file but the bot's logs: ${bad}`, res.status, 404);
}

console.log("\n— settings —");
const settingsText = await (await get("/api/settings")).text();
const settings = JSON.parse(settingsText) as { system: Record<string, unknown> };
const configText = await (await get("/api/config")).text();
type Config = { groups: Array<{ id: string; settings: Array<{ name: string; value: string; set: boolean; type: string; compose: string | null }> }>;
  missing: string[]; container: Array<{ name: string; value: string | null }> };
const named = (c: Config, n: string) => c.groups.flatMap((g) => g.settings).find((x) => x.name === n);
const config = JSON.parse(configText) as Config;
check("keys and addresses are shown in full, for the admin to check which are used",
  [named(config, "PLEX_TOKEN")?.value, named(config, "TMDB_API_KEY")?.value, named(config, "PLEX_URL")?.value], [PLEX_TOKEN, "", process.env.PLEX_URL]);
check("  only to someone signed in", await (async () => { const r = await fetch(`${origin}/api/config`); return [r.status, (await r.text()).includes(PLEX_TOKEN)]; })(), [401, false]);
check("  the dashboard's password is never shown, and System has none of them",
  [configText.includes(PASSWORD), ...[PASSWORD, PLEX_TOKEN, "plexpass", "url-token-never-shown"].map((v) => settingsText.includes(v))], [false, false, false, false, false]);
check("  what is still to be filled in", config.missing, ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "REDIRECT_URI"]);
const send = async (url: string, body: unknown, c = cookie) => {
  const r = await fetch(`${origin}${url}`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: c }, body: JSON.stringify(body) });
  return { status: r.status, cookie: r.headers.get("set-cookie"), body: await r.json() as Record<string, unknown> };
};
check("changing them needs signing in", (await send("/api/config", { settings: { LOG_RETENTION_DAYS: "9" } }, "")).status, 401);
const bad = await send("/api/config", { settings: { LOG_RETENTION_DAYS: "9", VIDEO_BITRATE_KBPS: "lots", PATH: "x" } });
check("  all or nothing, with what is wrong with each", [bad.status, bad.body.errors, process.env.LOG_RETENTION_DAYS ?? null],
  [400, { VIDEO_BITRATE_KBPS: "Enter a number", PATH: "This setting is not known" }, null]);
const saved = await send("/api/config", { settings: { LOG_RETENTION_DAYS: "9", VIDEO_BITRATE_KBPS: "12.5", PLEX_URL: named(config, "PLEX_URL")!.value } });
check("  in force at once, in the units the code reads; an address sent back as shown is left as it is",
  [saved.status, saved.body.changed, process.env.LOG_RETENTION_DAYS, process.env.VIDEO_BITRATE_KBPS, process.env.PLEX_URL?.includes("plexpass")],
  [200, ["VIDEO_BITRATE_KBPS", "LOG_RETENTION_DAYS"], "9", "12500", true]);
check("  what it answers with shows them", named(saved.body.config as Config, "VIDEO_BITRATE_KBPS")?.value, "12.5");
const many = Array.from({ length: 400 }, (_, i) => String(900000000000000000n + BigInt(i))).join(",");
const [KIT, CLUB, GROUP] = ["402115789012345678", "999000111000000001", "777000222000000001"];
const asks = await send("/api/config", { settings: { SERVER_USER_IDS: `${CLUB}:` } });
check("  one that keeps people out says so first, and nothing is saved until that is answered",
  [asks.status, asks.body.confirm, process.env.SERVER_USER_IDS ?? null], [409, [`No one will be able to start the activity in server ${CLUB} until you add a user to its list.`], null]);
check("  a list of 400 users is taken", (await send("/api/config", { settings: { LIMIT_SERVERS: "on", SERVER_USER_IDS: `${CLUB}:${many}` }, confirmed: true })).status, 200);
await send("/api/config", { settings: { SERVER_USER_IDS: "" }, confirmed: true });

console.log("\n— who may use it, from beside a user or a server —");
type Lists = { servers: string[] | null; serverUsers: Record<string, string[]>; everyServer: string[] | null; personal: string[] | null; personalChats: string; turnedAway: Array<{ userId: string }> };
const change = async (body: object, as?: string) => {
  const r = await (as === undefined ? send("/api/access", body) : send("/api/access", body, as));
  return { status: r.status, lists: r.body as unknown as Lists, confirm: r.body.confirm as string[] | undefined };
};
const put = (id: string, lists: object, as?: string) => change({ id, lists }, as);
check("with the lists emptied they are still limits; personal chats aren't one", (({ servers, serverUsers, everyServer, personal }) => [servers, serverUsers, everyServer, personal])(await (await get("/api/access")).json() as Lists), [[], {}, [], null]);
{
  const give = async (userServers: object) => { const r = await change({ userServers }); return [r.status, (r.lists as unknown as { userServers?: object }).userServers, process.env.USER_SERVER_IDS ?? null]; };
  check("a user is given a server besides", await give({ [KIT]: { add: [CLUB] } }), [200, { [KIT]: [CLUB] }, `${KIT}:${CLUB}`]);
  check("  and another; one taken away leaves the other", [await give({ [KIT]: { add: [GROUP] } }), await give({ [KIT]: { remove: [CLUB] } })],
    [[200, { [KIT]: [CLUB, GROUP] }, `${KIT}:${CLUB},${GROUP}`], [200, { [KIT]: [GROUP] }, `${KIT}:${GROUP}`]]);
  check("  what isn't an ID is refused", (await change({ userServers: { [KIT]: { add: ["everything"] } } })).status, 400);
  check("  the last one taken away is asked about, as no one could start it in any then; and they are off the list",
    [(await change({ userServers: { [KIT]: { remove: [GROUP] } } })).status, (await change({ userServers: { [KIT]: { remove: [GROUP] } }, confirmed: true })).status, process.env.USER_SERVER_IDS ?? null], [409, 200, null]);
}
check("a server is allowed", [(await put(CLUB, { servers: true })).lists.servers, process.env.ALLOWED_GUILD_IDS], [[CLUB], CLUB]);
check("  twice is once", (await put(CLUB, { servers: true })).lists.servers, [CLUB]);
check("  and a user in every server", (await put(KIT, { everyServer: true })).lists.everyServer, [KIT]);
const two = await change({ serverUsers: { [CLUB]: { add: [KIT, "500000000000000001"] }, [GROUP]: { add: [KIT] } } });
check("users are added to the lists of several servers at once, which limits them", two.lists.serverUsers, { [GROUP]: [KIT], [CLUB]: [KIT, "500000000000000001"] });
check("  taken off several, one that has no list staying everybody's",
  (await change({ serverUsers: { [CLUB]: { remove: [KIT] }, [GROUP]: { remove: [KIT] }, "555000333000000001": { remove: [KIT] } } })).lists.serverUsers, { [GROUP]: [], [CLUB]: ["500000000000000001"] });
check("  one is everybody's again, and another limited with nobody on its list yet",
  (await change({ serverUsers: { [CLUB]: { limit: false }, "555000333000000001": { limit: true } } })).lists.serverUsers, { "555000333000000001": [], [GROUP]: [] });
await change({ serverUsers: { [GROUP]: { limit: false }, "555000333000000001": { limit: false } } });
{
  // How long a session may run in a server with users of its own, changed beside it.
  const hoursOf = async (serverUsers: Record<string, unknown>) => { const r = await change({ serverUsers }); return r.status === 200 ? (r.lists as unknown as { serverHours: Record<string, number> }).serverHours : r.status; };
  check("a server's own time limit: none, given one with its users, changed on its own, and taken away",
    [await hoursOf({ [CLUB]: { limit: true, add: [KIT] } }), await hoursOf({ [CLUB]: { hours: 24 } }), process.env.SERVER_SESSION_HOURS, await hoursOf({ [CLUB]: { hours: 6 } }), await hoursOf({ [CLUB]: { add: ["500000000000000001"] } }), await hoursOf({ [CLUB]: { hours: null } })],
    [{}, { [CLUB]: 24 }, `${CLUB}:24`, { [CLUB]: 6 }, { [CLUB]: 6 }, {}]);
  check("  gone once it is everybody's", [await hoursOf({ [CLUB]: { hours: 24 } }), await hoursOf({ [CLUB]: { limit: false } })], [{ [CLUB]: 24 }, {}]);
  check("  only whole hours, from 1 to 720", [await hoursOf({ [CLUB]: { hours: 0 } }), await hoursOf({ [CLUB]: { hours: 721 } }), await hoursOf({ [CLUB]: { hours: 1.5 } }), await hoursOf({ [CLUB]: { hours: "24" } })], [400, 400, 400, 400]);
  const saved = async (v: string) => { const r = await send("/api/config", { settings: { SERVER_SESSION_HOURS: v }, confirmed: true }); return r.status === 200 ? process.env.SERVER_SESSION_HOURS ?? "" : r.body.errors?.SERVER_SESSION_HOURS; };
  check("  from the settings page: kept in one order, and said what is wrong with it",
    [await saved(`${GROUP}:6; ${CLUB}:24`), await saved(`${CLUB}:0`), await saved(`${CLUB}:`), await saved("7:24"), await saved("")],
    [[`${CLUB}:24`, `${GROUP}:6`].sort().join(";"), "Enter a time limit from 1 to 720 hours for each server", "Enter a time limit from 1 to 720 hours for each server", "7 is not a Discord ID. An ID is 17 to 20 digits", ""]);
}
{
  // Twenty people in a hundred servers: some 50 KB, where a request had 4.
  const people = Array.from({ length: 20 }, (_, i) => String(500000000000000000n + BigInt(i)));
  const servers = Array.from({ length: 100 }, (_, i) => String(600000000000000000n + BigInt(i)));
  const all = await change({ serverUsers: Object.fromEntries(servers.map((s) => [s, { add: people }])) });
  check("  twenty people in a hundred servers at once", [all.status, Object.keys(all.lists.serverUsers).length, all.lists.serverUsers[servers[99]!]?.length], [200, 100, 20]);
  check("    saved from the settings page as well", (await send("/api/config", { settings: { SERVER_USER_IDS: process.env.SERVER_USER_IDS } })).status, 200);
  await change({ serverUsers: Object.fromEntries(servers.map((s) => [s, { limit: false }])) });
}
const beside = await put(CLUB, { servers: false });
await put(CLUB, { servers: true });
await put(KIT, { everyServer: false });
const lastOne = await put(CLUB, { servers: false });
check("  the last server is asked about once nobody may start it in every one: no one could in any, then", [beside.status, lastOne.status, lastOne.confirm, process.env.ALLOWED_GUILD_IDS],
  [200, 409, ["No one will be able to start the activity in Discord servers until you allow a server."], CLUB]);
check("  only a Discord ID, a list there is and is in use, and somebody signed in",
  [(await put("1,2", { servers: true })).status, (await put(CLUB, { constructor: true })).status, (await put(CLUB, {})).status, (await put(KIT, { personal: true })).status,
    (await change({ serverUsers: { [CLUB]: { add: ["7"] } } })).status, (await change({ serverUsers: { nowhere: { limit: true } } })).status, (await change({ serverUsers: { [CLUB]: { limit: "yes" } } })).status,
    (await put(CLUB, { servers: true }, "")).status],
  [400, 400, 400, 400, 400, 400, 400, 401]);
await send("/api/config", { settings: { LIMIT_SERVERS: "off" }, confirmed: true });
check("not limited: there is nothing to allow, and the list is kept", [(await put(CLUB, { servers: true })).status, process.env.ALLOWED_GUILD_IDS], [400, CLUB]);
await send("/api/config", { settings: { ALLOWED_GUILD_IDS: "", ANY_SERVER_USER_IDS: "" }, confirmed: true });

check("trying a service: one that isn't there is said, one that isn't known is refused",
  [(await send("/api/config/check", { check: "plex" })).body.ok, (await send("/api/config/check", { check: "constructor" })).status], [false, 404]);
check("  the system: its Node.js and uptime", [settings.system.node, typeof settings.system.uptimeS], [process.version, "number"]);

console.log("\n— the page —");
const page = await fetch(`${origin}/`);
check("not built: says so", [page.status, (await page.text()).includes("has not been built")], [503, true]);
const unknown = await get("/api/nothing");
check("an API path that isn't one: 404", unknown.status, 404);
const built = fs.mkdtempSync(path.join(os.tmpdir(), "admin-built-"));
fs.writeFileSync(path.join(built, "index.html"), "<!doctype html><title>Theater admin</title>");
const builtServer = http.createServer(createAdminApp({ password, distDir: built }));
await new Promise<void>((r) => builtServer.listen(0, "127.0.0.1", r));
const builtOrigin = `http://127.0.0.1:${(builtServer.address() as AddressInfo).port}`;
const deep = await fetch(`${builtOrigin}/logs`);
check("built: the page at any path, framed by nobody",
  [deep.status, (await deep.text()).includes("Theater admin"), deep.headers.get("x-frame-options"),
    /frame-ancestors 'none'/.test(deep.headers.get("content-security-policy") ?? "")],
  [200, true, "SAMEORIGIN", true]);
builtServer.close();

console.log("\n— signing out, sessions ending, guessing —");
const out = await fetch(`${origin}/api/logout`, { method: "POST", headers: { Cookie: cookie } });
check("signing out clears the cookie", /Max-Age=0/.test(out.headers.get("set-cookie") ?? ""), true);
check("  and the session is gone", (await get("/api/overview")).status, 401);
// 17 November: sessions were in memory for 12 hours, so the dashboard
// asked for the password after every restart and every evening.
const sessions = new AdminSessions(() => password.sessionKey());
const t = sessions.create();
const tampered = t.slice(0, 63) + (t[63] === "0" ? "1" : "0");
check("a session holds after a restart, as long as the password is the same, and never runs out",
  [sessions.valid(t), new AdminSessions(() => new AdminPassword(process.env.THUMB_CACHE_DIR!, () => {}, undefined).sessionKey()).valid(t),
    new AdminSessions(() => "another key").valid(t),
    sessions.valid(tampered), sessions.valid("a".repeat(64)), sessions.valid(null), /^[0-9a-f]{64}$/.test(t), t === sessions.create()],
  [true, true, false, false, false, false, true, false]);
sessions.revoke(t);
check("  signing out ends it", sessions.valid(t), false);
const req = (c: string, host = "192.168.1.25:3060") => ({ headers: { cookie: c, host } }) as Parameters<typeof cookieToken>[0];
check("a cookie is read only as one of its own tokens",
  [cookieToken(req(`a=1; pdt_admin_3060=${"b".repeat(64)}`)), cookieToken(req("pdt_admin_3060=../../x")), cookieToken(req(""))],
  ["b".repeat(64), null, null]);
// Two bots' dashboards on one machine, on 3060 and 3050: a browser keeps
// cookies by host, so with one name each sign-in replaced the other's.
const both = `pdt_admin_3050=${"c".repeat(64)}; pdt_admin_3060=${"d".repeat(64)}; pdt_admin=${"e".repeat(64)}`;
check("  each port's dashboard reads its own cookie, and not the one every port shared before",
  [cookieName(req("", "192.168.1.25:3060")), cookieName(req("", "nas.local")), cookieToken(req(both, "192.168.1.25:3050")),
    cookieToken(req(both, "192.168.1.25:3060")), cookieToken(req(`pdt_admin=${"e".repeat(64)}`))],
  ["pdt_admin_3060", "pdt_admin_80", "c".repeat(64), "d".repeat(64), null]);
// 6 a window: 1 wrong and 1 right above, then these.
const tries: number[] = [];
for (let i = 0; i < 5; i++) tries.push((await login("guess")).status);
check("sign-in attempts are limited", tries, [401, 401, 401, 401, 429]);

console.log("\n— the password —");
// Another dashboard, new: a limit of its own, and nothing set.
const newDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-new-"));
const log: string[] = [];
let clock = 1_000_000;
const fresh = new AdminPassword(newDir, (text) => log.push(text), undefined, () => clock);
fresh.offerSetup("http://localhost:3730");
const freshServer = http.createServer(createAdminApp({ password: fresh, distDir: emptyDist }));
await new Promise<void>((r) => freshServer.listen(0, "127.0.0.1", r));
const freshOrigin = `http://127.0.0.1:${(freshServer.address() as AddressInfo).port}`;
const ask = async (url: string, body?: unknown, c = "") => {
  const r = await fetch(`${freshOrigin}${url}`, body === undefined ? { headers: { Cookie: c } }
    : { method: "POST", headers: { "Content-Type": "application/json", Cookie: c }, body: JSON.stringify(body) });
  return { status: r.status, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0]!, body: await r.json() as Record<string, unknown> };
};
const codeIn = (text: string) => /[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/.exec(text)?.[0] ?? "";
const setup = codeIn(log[0] ?? "");
check("a new dashboard has none, and says so without giving the code", (await ask("/api/session")).body,
  { signedIn: false, setup: true, minPassword: 12, unfinished: false, missing: false, lost: false, cast: false });
check("  no password lets anyone in, nor an empty one", [(await ask("/api/login", { password: "" })).status, (await ask("/api/login", {})).status], [401, 401]);
check("  it takes the code from the log, and a long enough password",
  [(await ask("/api/password/set", { code: "AAAA-BBBB-CCCC", password: "a long password" })).body.error, (await ask("/api/password/set", { code: setup, password: "short" })).body.error],
  ["The code is incorrect", "Use at least 12 characters"]);
const first = await ask("/api/password/set", { code: setup.toLowerCase().replace(/-/g, " "), password: "the first password" });
check("  set, and signed in with it; the code works once",
  [first.status, (await ask("/api/overview", undefined, first.cookie)).status, (await ask("/api/password/set", { code: setup, password: "somebody else's" })).status], [200, 200, 400]);
const onDisk = fs.readFileSync(path.join(newDir, "admin-auth.json"), "utf8");
check("  kept as a hash", [onDisk.includes("the first password"), new AdminPassword(newDir, () => {}, undefined).right("the first password")], [false, true]);
const changed = await ask("/api/password/change", { current: "the first password", password: "the second password" }, first.cookie);
check("changed with the current one: this browser stays, every other is signed out",
  [changed.status, (await ask("/api/overview", undefined, changed.cookie)).status, (await ask("/api/overview", undefined, first.cookie)).status, fresh.right("the first password")],
  [200, 200, 401, false]);
check("  not with a wrong one, nor signed out", [fresh.change({ current: "the first password", password: "the third password" }).ok,
  (await ask("/api/password/change", { current: "the second password", password: "the third password" })).status], [false, 401]);
freshServer.close();
log.length = 0;
fresh.offerRecovery();
const recovery = codeIn(log[0] ?? "");
const codeFile = path.join(newDir, "dashboard-recovery-code.txt");
check("forgotten: a code in the log and in the data folder", [recovery !== "", fs.readFileSync(codeFile, "utf8").includes(recovery)], [true, true]);
clock += 15 * 60_000 + 1;
check("  good for 15 minutes", fresh.setWithCode({ code: recovery, password: "too late for this" }).ok, false);
fresh.offerRecovery();
const second = codeIn(log[1] ?? "");
for (let i = 0; i < 10; i++) fresh.setWithCode({ code: "AAAA-AAAA-AAAA", password: "guessing at it" });
check("  and for ten guesses", [second !== recovery, fresh.setWithCode({ code: second, password: "guessed too often" }).ok], [true, false]);
fresh.offerRecovery();
check("  one asked for again replaces it, and the file goes with it",
  [fresh.setWithCode({ code: codeIn(log[2] ?? ""), password: "the recovered one" }).ok, fresh.right("the recovered one"), fs.existsSync(codeFile)], [true, true, false]);
const again = () => new AdminPassword(newDir, () => {}, "from the compose file");
check("ADMIN_PASSWORD: taken in once, and not over one set later",
  [again().right("from the compose file"), (() => { const p = again(); p.change({ current: "from the compose file", password: "newer than compose" }); return again().right("newer than compose"); })(),
    new AdminPassword(newDir, () => {}, "another in compose").right("another in compose")], [true, true, true]);

console.log("\n— starting it —");
process.env.ADMIN_PORT = "off";
check("off with ADMIN_PORT=off", startAdminServer(3000), null);
process.env.ADMIN_PASSWORD = PASSWORD;
process.env.ADMIN_PORT = "3000";
check("off on the Activity's own port", startAdminServer(3000), null);
// A port nothing has, as ADMIN_PORT.
const probe = http.createServer();
await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
const free = (probe.address() as AddressInfo).port;
await new Promise((r) => probe.close(r));
process.env.ADMIN_PORT = String(free);
process.env.ADMIN_HOST = "127.0.0.1";
const { adminHooks } = await import("../src/services/admin-hooks.js");
const started2 = startAdminServer(3000);
for (let i = 0; i < 40 && !started2?.server.listening; i++) await sleep(25);
const asked = await fetch(`http://127.0.0.1:${free}/api/session`).then((r) => r.json()).catch(() => null);
check("  on a port of its own otherwise, ADMIN_PORT", [started2?.server.listening, asked], [true, { signedIn: false, setup: false, minPassword: 12, unfinished: false, missing: false, lost: false, cast: false }]);
check("  recording its history into admin.sqlite, beside the other databases",
  [started2?.recorder !== null, adminHooks.on, fs.existsSync(path.join(process.env.THUMB_CACHE_DIR!, "admin.sqlite"))], [true, true, true]);
const unsigned = await fetch(`http://127.0.0.1:${free}/api/history`);
check("  which needs signing in too", unsigned.status, 401);
started2?.close();
check("  and stops recording when it stops", adminHooks.on, false);
const { numberSetting } = await import("../src/services/env-settings.js");
process.env.ADMIN_PORT = "0";
check("  3730 unless ADMIN_PORT is a port", numberSetting("ADMIN_PORT", ADMIN_PORT_DEFAULT, 1), 3730);

for (const ws of sockets) ws.terminate();
closeWebSocketServer();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
