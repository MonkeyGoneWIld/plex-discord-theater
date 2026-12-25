/**
 * Who opened the activity, and what came of it (25 December): somebody who
 * watched nothing, somebody turned away and with which words, somebody whose
 * page met an error, and whoever asked for the server's own address outside
 * Discord. Over HTTP as they come, and the dashboard's list of them.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";

const ALLOWED = "111111111111111111";
const OTHER = "222222222222222222";
const CHANNEL = "333333333333333333";
const APP = "999999999999999999";
process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "visits-"));
process.env.LOG_TO_FILE = "0";
process.env.ALLOWED_GUILD_IDS = ALLOWED;
process.env.DISCORD_PROXY_AUTH = "require";
Object.assign(process.env, { DISCORD_CLIENT_ID: APP, DISCORD_CLIENT_SECRET: "a-secret-never-kept", REDIRECT_URI: "https://theater.example.com" });

const { default: express } = await import("express");
const { saveSettings } = await import("../src/services/settings-store.js");
const { noteVisits, saysDiscord, visitReport, withVisitId } = await import("../src/services/visits.js");
const { proxyAuth, setProxyAuthKeyForTests } = await import("../src/middleware/proxy-auth.js");
const { requireAuth } = await import("../src/middleware/auth.js");
const { default: discordRoutes, setOpeningWaitForTests } = await import("../src/routes/discord.js");
const { answerFailures } = await import("../src/services/async-routes.js");
const { setAdminHooks } = await import("../src/services/admin-hooks.js");
const { Recorder } = await import("../src/admin/recorder.js");
const { exportFile } = await import("../src/admin/export.js");
type Visit = ReturnType<InstanceType<typeof Recorder>["visitList"]>[number];
setOpeningWaitForTests(50);

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── Discord, stood in for ──────────────────────────────────────────
const PEOPLE: Record<string, { id: string; username: string; guilds: Array<{ id: string; name: string }> }> = {
  sam: { id: "500000000000000001", username: "sam", guilds: [{ id: ALLOWED, name: "Film Club" }] },
  noor: { id: "500000000000000002", username: "noor", guilds: [{ id: OTHER, name: "Weekend Watchers" }] },
  ivy: { id: "500000000000000003", username: "ivy", guilds: [{ id: ALLOWED, name: "Film Club" }, { id: OTHER, name: "Weekend Watchers" }] },
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const at = String(url instanceof Request ? url.url : url);
  if (!at.startsWith("https://discord.com/")) return realFetch(url, init);
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (at.endsWith("/oauth2/token")) {
    const who = new URLSearchParams(String(init!.body)).get("code")!.replace("code-", "");
    return PEOPLE[who] ? answer({ access_token: `discord-access-${who}` }) : answer({ error: "invalid_grant" }, 400);
  }
  const who = PEOPLE[String((init!.headers as Record<string, string>).Authorization).replace("Bearer discord-access-", "")]!;
  return answer(at.endsWith("/guilds") ? who.guilds : { id: who.id, username: who.username });
}) as typeof fetch;

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
setProxyAuthKeyForTests((publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("hex"));
/** As Discord's proxy sends it on: signed, for this person, there. */
function through(who: keyof typeof PEOPLE | null, guild: string | null, channel = CHANNEL): Record<string, string> {
  const now = Math.floor(Date.now() / 1000);
  const bytes = Buffer.from(JSON.stringify({ created_at: now, expires_at: now + 300, application_id: APP, ...(who ? { user_id: PEOPLE[who]!.id } : {}), guild_id: guild, channel_id: channel }));
  return { ...PROXY, "x-discord-proxy-payload": bytes.toString("base64"), "x-signature-timestamp": String(now), "x-signature-ed25519": crypto.sign(null, bytes, privateKey).toString("hex") };
}
const PROXY = { "cf-worker": "discordsays.com", "x-forwarded-for": "172.71.0.9", "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) discord/1.0.9275 Chrome/152.0.0.0 Electron/42.4.0" };
const stranger = (ip: string, agent = "curl/8.17.0", more: Record<string, string> = {}) => ({ "x-forwarded-for": ip, "user-agent": agent, ...more });

// ─── The bot's port, in the order index.ts has it ───────────────────
const app = express();
app.set("trust proxy", 1);
app.use(noteVisits);
app.post("/api/visit", ...visitReport);
app.use(proxyAuth);
app.use(express.json());
app.get("/api/health", (_req, res) => { res.json({ ok: true }); });
app.use("/api", discordRoutes);
app.get("/api/plex/library", requireAuth, (_req, res) => { res.json({ ok: true }); });
app.get("*", (req, res) => { if (req.path.startsWith("/api/")) res.status(404).json({ error: "Not found" }); else res.type("html").send(withVisitId("<html><head></head></html>", res)); });
app.use(answerFailures);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** What people do in the rooms, as the recorder sees it: nothing until said. */
let rooms: unknown[] = [];
const dbPath = path.join(process.env.THUMB_CACHE_DIR, "admin.sqlite");
let rec = new Recorder({ dbPath, source: (at) => ({ at, totals: {}, rooms }) as never, instances: () => new Map(), system: () => null });
setAdminHooks(rec);

async function get(url: string, headers: Record<string, string>) {
  const res = await fetch(origin + url, { headers });
  const text = await res.text();
  return { status: res.status, text, visit: /name="theater-visit" content="([^"]+)"/.exec(text)?.[1] ?? null };
}
async function post(url: string, headers: Record<string, string>, body: unknown, token?: string) {
  const res = await fetch(origin + url, { method: "POST", headers: { ...headers, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, ...(text ? JSON.parse(text) as { code?: string; error?: string; session_token?: string } : {}) };
}
/** Opens the activity as the page does: loads it, signs in, and asks to be let in. */
async function open(who: keyof typeof PEOPLE, guild: string, n = 1, upTo: "page" | "sign-in" | "join" = "join") {
  const headers = through(who, guild);
  const page = await get("/", headers);
  const q = `?visit=${page.visit}`;
  if (upTo === "page") return { page, headers, q };
  const signedIn = await post(`/api/token${q}`, headers, { code: `code-${who}`, instanceId: `i-${n}-gc-${guild}-${CHANNEL}`, guildId: guild });
  if (upTo === "sign-in" || signedIn.status !== 200) return { page, headers, q, signedIn };
  const join = () => post(`/api/register${q}`, headers, { instanceId: `i-${n}-gc-${guild}-${CHANNEL}`, userId: PEOPLE[who]!.id, guildId: guild, channelId: CHANNEL }, signedIn.session_token);
  return { page, headers, q, signedIn, join, joined: await join() };
}
const list = async (o: Record<string, unknown> = {}) => { await sleep(20); return rec.visitList(o); };
const short = (v: Visit) => [v.username, v.result, v.guildId, v.code];

console.log("\n— coming in through Discord —");
{
  const { page, joined, signedIn, headers } = await open("sam", ALLOWED);
  check("the page has an id of its own, and they get in", [page.status, !!page.visit, joined?.status], [200, true, 200]);
  let v = await list();
  check("one visit: who, where, and nothing watched", v.map(short), [["sam", "idle", ALLOWED, null]]);
  check("  its channel, client, and no address: it is Discord's proxy's", [v[0]!.channelId, v[0]!.agent?.includes("discord/1.0.9275"), v[0]!.ip, v[0]!.direct], [CHANNEL, true, null, false]);
  check("  the server's name is kept", rec.guildName(ALLOWED), "Film Club");
  await open("sam", ALLOWED);
  await get("/api/plex/library", { ...headers, authorization: `Bearer ${signedIn!.session_token}` });
  v = await list();
  check("the page loading again goes on with the same visit", v.length, 1);

  // In the room, with something playing.
  const client = { userId: PEOPLE.sam!.id, username: "sam", connected: true, watching: true, role: "host", variantKey: null, subtitleStreamId: 0, quality: 0, away: false, device: null, caps: [] };
  const room = (ratingKey: string | null) => ({ id: `i-1-gc-${ALLOWED}-${CHANNEL}`, ratingKey, title: ratingKey ? "Paprika" : null, positionS: 10, playing: !!ratingKey, waiting: false,
    clients: [client], streams: [], discord: { guildId: ALLOWED, channelId: CHANNEL, hostUserId: PEOPLE.sam!.id, startedAt: Date.now() } });
  const t0 = Date.now();
  rooms = [room(null)];
  rec.tick(t0 + 2_000);
  check("in a room with nothing playing: here now, nothing watched", (await list()).map((x) => [x.result, x.here]), [["idle", true]]);
  rooms = [room("80002")];
  for (let i = 2; i < 6; i++) rec.tick(t0 + i * 2_000);
  rooms = [];
  rec.tick(t0 + 12_000);
  v = await list();
  check("having watched something, it says what", v.map((x) => [x.result, x.titles.map((t) => t.title), x.watchedS >= 4]), [["watched", ["Paprika"], true]]);
  check("  and how long they stayed: until they were last seen", v[0]!.lastAt, t0 + 10_000);
}

console.log("\n— turned away —");
{
  const { signedIn, joined, page } = await open("noor", OTHER);
  check("in a server that isn't allowed: the page loads, and signing in says why", [page.status, signedIn!.status, signedIn!.code, joined === undefined], [200, 403, "guild-not-permitted", true]);
  let [v] = await list();
  check("the visit has who it was, which server, and the words they were given",
    [v!.username, v!.result, v!.guildId, rec.guildName(OTHER), v!.message === signedIn!.error, v!.message?.startsWith("This Discord server is not authorized")], ["noor", "refused", OTHER, "Weekend Watchers", true, true]);

  // In an allowed server too, so it is joining that turns them away.
  const ivy = await open("ivy", OTHER, 2);
  check("somebody in an allowed server too is signed in, and turned away as they join", [ivy.signedIn!.status, ivy.joined!.status, ivy.joined!.code], [200, 403, "guild-not-permitted"]);
  await ivy.join!();
  await ivy.join!();
  [v] = await list();
  check("  trying again is the same visit, told three times", [short(v!), v!.tries, (await list({ user: PEOPLE.ivy!.id })).length], [["ivy", "refused", OTHER, "guild-not-permitted"], 3, 1]);
  check("  and nobody turned away is among the users", rec.people().map((p) => p.username), ["sam"]);

  // Somebody who may starts it: the same visit gets in after all.
  saveSettings({ ANY_SERVER_USER_IDS: PEOPLE.ivy!.id });
  check("allowed since, they get in", (await ivy.join!()).status, 200);
  [v] = await list();
  check("  the visit got in, and still says they were turned away at first", [v!.result, v!.tries, v!.saidAt! <= v!.enteredAt!, v!.code], ["idle", 3, true, "guild-not-permitted"]);
  rec.visit({ at: Date.now() + 5, step: "ended", via: "discord", visitId: null, userId: PEOPLE.ivy!.id, username: "ivy", guildId: OTHER, channelId: null, roomId: "x", status: 403,
    code: "access-ended", message: "This Discord server no longer has access to this activity.", ip: null, country: null, agent: null, path: null });
  [v] = await list();
  check("put out while they were in: it stays a visit that got in, with what they were told", [v!.result, v!.code, v!.saidAt! > v!.enteredAt!], ["idle", "access-ended", true]);
  saveSettings({ ANY_SERVER_USER_IDS: "" });
}

console.log("\n— errors, and leaving before they were in —");
{
  const headers = through("sam", ALLOWED, "444444444444444444");
  const page = await get("/", headers);
  const bad = await post(`/api/token?visit=${page.visit}`, headers, { code: "code-nobody" });
  let [v] = await list();
  check("Discord not taking the sign-in: an error, in the words they saw", [bad.status, short(v!), v!.message], [400, ["sam", "failed", ALLOWED, null], "Token exchange failed"]);

  const gone = await get("/", through("noor", ALLOWED));
  [v] = await list();
  check("a page that never signed in: not completed, and who by Discord's own word", [gone.status, short(v!), v!.signedIn], [200, ["noor", "unfinished", ALLOWED, null], false]);
  check("something only the page knows is taken from it", (await post("/api/visit", PROXY, { visit: gone.visit, message: "Unable to connect: OAuth2 authorization was cancelled" })).status, 204);
  [v] = await list();
  check("  and shown as the error it was", [v!.result, v!.message], ["failed", "Unable to connect: OAuth2 authorization was cancelled"]);
  const before = (await list({ limit: 500 })).length;
  await post("/api/visit", PROXY, { visit: crypto.randomUUID(), message: "made up" });
  await post("/api/visit", PROXY, { visit: { a: 1 }, message: 5 });
  await post("/api/visit", PROXY, { visit: gone.visit, message: "x".repeat(5_000) });
  for (let i = 0; i < 8; i++) await post("/api/visit", PROXY, { visit: gone.visit, message: `again ${i}` });
  [v] = await list();
  check("  not from a page this server didn't send, nor without end", [(await list({ limit: 500 })).length === before, v!.message, v!.tries], [true, "again 3", 5]);
}

console.log("\n— not through Discord —");
{
  const blocked = await get("/", stranger("203.0.113.7", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0", { "cf-ipcountry": "CA" }));
  await get("/assets/index-abc.js", stranger("203.0.113.7"));
  await get("/api/plex/library", stranger("203.0.113.7"));
  await get("/wp-login.php?secret=never-kept", stranger("203.0.113.7"));
  let [v] = await list({ result: "outside" });
  check("a browser at the server's own address: turned away, by address, country and client", [blocked.status, v!.result, v!.ip, v!.country, v!.agent?.includes("Firefox/162.0"), v!.served],
    [401, "outside", "203.0.113.7", "CA", true, false]);
  check("  all it asked for is one visit, without what was in the addresses", [v!.requests, v!.paths], [4, ["/", "/api/plex/library", "/wp-login.php"]]);
  check("  and what it was told", [v!.code, v!.message], ["not-through-discord", "This activity can only be opened in Discord. Please start it from a Discord server or chat."]);
  await get("/", stranger("198.51.100.4"));
  await post("/api/token", stranger("198.51.100.4"), { code: "code-sam" });
  check("another address is another", (await list({ result: "outside" })).map((x) => [x.ip, x.requests]), [["198.51.100.4", 2], ["203.0.113.7", 4]]);
  const forged = { ...through("sam", ALLOWED), "x-signature-ed25519": "00".repeat(64), "cf-worker": "somebody-else.example", "x-forwarded-for": "198.51.100.9" };
  await get("/", forged);
  [v] = await list({ result: "outside" });
  check("a forged signature is nobody's visit but the address's", [v!.ip, v!.code, v!.userId], ["198.51.100.9", "not-verified", null]);
  const n = (await list({ limit: 500 })).length;
  await get("/api/health", stranger("203.0.113.99"));
  await get("/api/integrations/qbt-manager/streams", stranger("203.0.113.99"));
  await get("/api/presence/artwork/x", stranger("203.0.113.99"));
  await get("/", {});
  check("the health probe, Discord's picture proxy, the qBittorrent manager and this machine are nobody's visit", (await list({ limit: 500 })).length, n);

  saveSettings({ DISCORD_PROXY_AUTH: "off" });
  const sent = await get("/", stranger("192.0.2.20"));
  await post("/api/visit", stranger("192.0.2.20"), { visit: sent.visit, message: "Unable to connect: frame_id query param is not defined" });
  [v] = await list({ result: "outside" });
  check("with Proxy Authentication off the page is sent, and the visit says so, with what it then showed", [sent.status, v!.ip, v!.served, v!.message], [200, "192.0.2.20", true, "Unable to connect: frame_id query param is not defined"]);
  // Unsigned but Discord's: nobody's until it signs in.
  const page = await get("/", { ...PROXY });
  [v] = await list();
  check("without a signature a page through Discord is still Discord's, and nobody's yet", [v!.result, v!.userId, v!.direct], ["unfinished", null, false]);
  await post(`/api/token?visit=${page.visit}`, PROXY, { code: "code-ivy", instanceId: `i-9-gc-${ALLOWED}-${CHANNEL}`, guildId: ALLOWED });
  [v] = await list();
  check("  until it signs in", [v!.username, v!.signedIn, v!.guildId], ["ivy", true, ALLOWED]);
  check("a server they aren't in, as the page claims it, isn't shown as theirs", await (async () => {
    const p = await get("/", { ...PROXY });
    await post(`/api/token?visit=${p.visit}`, PROXY, { code: "code-sam", instanceId: `i-9-gc-${OTHER}-${CHANNEL}`, guildId: OTHER });
    return (await list())[0]!.guildId;
  })(), null);
  saveSettings({ DISCORD_PROXY_AUTH: "require" });
  check("what says it is Discord's", [saysDiscord({ "cf-worker": "discordsays.com" }), saysDiscord({ origin: `https://${APP}.discordsays.com` }), saysDiscord({ origin: "https://discordsays.com.example" }), saysDiscord({ referer: "not an address" }), saysDiscord({})],
    [true, true, false, false, false]);
}

console.log("\n— the list —");
{
  const all = await list({ limit: 500 });
  const counts = rec.visitCounts();
  check("counted by what came of them, all of them", Object.values(counts.results).reduce((a, b) => a + b, 0), all.length);
  check("the menus have the servers and the users", [counts.servers.map((s) => s.guildId).sort(), counts.users.map((u) => u.username).sort()], [[ALLOWED, OTHER], ["ivy", "noor", "sam"]]);
  check("by server, user and result together", [(await list({ guild: OTHER, result: "refused" })).map((v) => v.username), (await list({ user: PEOPLE.sam!.id, result: "watched" })).length], [["noor"], 1]);
  check("searched by name, by message, by address and by a server's name", [(await list({ q: "noor" })).length > 0, (await list({ q: "cancelled" })).length, (await list({ q: "203.0.113" })).length, (await list({ q: "weekend", result: "refused" })).length], [true, 0, 1, 1]);
  check("  a wildcard is only a character", (await list({ q: "%" })).length, 0);
  check("a page at a time", [(await list({ limit: 2 })).length, (await list({ limit: 2, before: all[1]!.id }))[0]!.id], [2, all[2]!.id]);
  check("only since, only until", [(await list({ since: Date.now() + 60_000 })).length, (await list({ until: 1_000 })).length], [0, 0]);
  let csv = "";
  for await (const part of exportFile(rec, "visits", "csv", null, { result: "refused" } as never)) csv += part;
  check("as a file, of what is shown", [csv.split("\r\n").filter(Boolean).length, csv.includes("noor"), csv.includes("203.0.113.7")], [2, true, false]);
}

console.log("\n— as time goes by —");
{
  let t = Date.now() + 86_400_000;
  const step = (o: Record<string, unknown>) => rec.visit({ at: t, step: "page", via: "signed", visitId: null, userId: "700000000000000001", username: "kit", guildId: ALLOWED, channelId: CHANNEL, roomId: null,
    status: 200, code: null, message: null, ip: null, country: null, agent: null, path: "/", ...o } as never);
  const mine = () => rec.visitList({ user: "700000000000000001" });
  step({ visitId: "p1" });
  step({ visitId: "p1", step: "join", roomId: "R-A" });
  t += 5 * 60_000;
  step({ visitId: "p2" });
  step({ visitId: "p2", step: "join", roomId: "R-B" });
  check("another activity in the same channel soon after is another visit", mine().map((v) => v.roomId), ["R-B", "R-A"]);
  check("  and the first isn't said to have lasted until then", mine()[1]!.lastAt < t, true);
  t += 11 * 60_000;
  step({ visitId: "p3" });
  check("back after more than ten minutes: another visit", mine().length, 3);
  // Each address outside, however many there are, keeps the file no larger than so many.
  for (let i = 0; i < 5_200; i++) step({ step: "request", via: "direct", userId: null, username: null, guildId: undefined, ip: `2001:db8:${(i >> 8).toString(16)}:${(i & 255).toString(16)}::1`, status: 401, path: "/" });
  const outside = rec.visitCounts().results.outside;
  check("scanners don't fill the disk", outside >= 5_000 && outside <= 5_050, true);
  check("  and one network of IPv6 addresses is one visitor", (() => {
    const n = rec.visitCounts().results.outside;
    for (let i = 1; i < 40; i++) step({ step: "request", via: "direct", userId: null, username: null, ip: `2001:db8:ffff:1::${i}`, status: 401, path: "/" });
    return rec.visitCounts().results.outside - n;
  })(), 1);
}

console.log("\n— the file —");
{
  const summary = rec.summary();
  const cutoff = Date.now() + 3_600_000;
  const preview = rec.trimPreview(cutoff);
  check("removing old history says how many visits go", [preview.visits > 0, preview.visits < summary.visits], [true, true]);
  rec.trim(cutoff);
  check("  and they go", [rec.visitList({ until: cutoff, limit: 500 }).length, rec.summary().visits], [0, summary.visits - preview.visits]);
  rec.close();
  const bytes = fs.readFileSync(dbPath).toString("latin1");
  check("no code, token or secret is ever written", ["code-sam", "discord-access", "a-secret-never-kept", "never-kept"].filter((s) => bytes.includes(s)), []);

  // A history from before visits: who joined is known from it.
  const old = new Database(path.join(process.env.THUMB_CACHE_DIR!, "old.sqlite"));
  new Recorder({ dbPath: old.name, source: () => ({ at: 0, totals: {}, rooms: [] }) as never, instances: () => new Map(), system: () => null }).close();
  old.exec("DROP TABLE visits");
  old.pragma("user_version = 2");
  old.prepare("INSERT INTO usage (at, kind, room_id, user_id, username, guild_id, channel_id) VALUES (1000, 'launch', 'R', '1', 'a', NULL, '5'), (2000, 'join', 'R', '1', 'a', NULL, '5'), (3000, 'join', 'R', '2', 'b', '9', '5')").run();
  old.prepare("INSERT INTO plays (id, room_id, rating_key, title, started_at, updated_at, ended_at) VALUES (1, 'R', '7', 'Perfect Blue', 4000, 9000, 9000)").run();
  old.prepare("INSERT INTO play_viewers (play_id, user_id, first_seen, last_seen, watched_s) VALUES (1, '1', 4000, 9000, 5), (1, '2', 4000, 5000, 0)").run();
  old.close();
  const again = () => {
    rec = new Recorder({ dbPath: old.name, source: () => ({ at: 0, totals: {}, rooms: [] }) as never, instances: () => new Map(), system: () => null });
    const v = rec.visitList().map((x) => [x.username, x.result, x.personal, x.lastAt, x.titles.map((p) => p.title)]);
    rec.close();
    return v;
  };
  const was = [["b", "idle", false, 5000, []], ["a", "watched", true, 9000, ["Perfect Blue"]]];
  check("the joins of an older history are visits, with what was watched", again(), was);
  check("  once", again(), was);
}

setAdminHooks(null);
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
