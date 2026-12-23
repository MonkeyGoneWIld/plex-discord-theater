/**
 * Settings changed while people watch (21 December): a stream under way goes
 * on, nobody inside is turned away by a change that isn't about them, whoever
 * is affected is told, and the dashboard says so before it is saved. Real
 * rooms over real sockets, Discord's signatures made here, and two Plex
 * servers to move between.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-live-"));
const HOME = "111111111111111111";
const AWAY = "222222222222222222";
const OWNER = "500000000000000001";
const GUEST = "500000000000000002";
const LATE = "500000000000000003";

/** A Plex server that says who it is, and has one transcode's segments. */
async function plexServer(id: string, streams: string[]) {
  const asked: string[] = [];
  let down = false;
  let refuse = "";
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    asked.push(url.pathname);
    if (down) { req.socket.destroy(); return; }
    if (refuse && url.searchParams.get("X-Plex-Token") === refuse) { res.writeHead(401).end(); return; }
    const m = /\/session\/([^/]+)\//.exec(url.pathname);
    if (m) { res.writeHead(streams.includes(m[1]!) ? 200 : 404).end(`${id}`); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ MediaContainer: { machineIdentifier: id, friendlyName: id, version: "1.40.0" } }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, asked, streams, set down(v: boolean) { down = v; }, set refuse(t: string) { refuse = t; }, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const first = await plexServer("library-one", ["film", "gone", "moved"]);
const same = await plexServer("library-one", ["gone", "moved"]);
const other = await plexServer("library-two", []);

/** Where nothing listens. */
const nobody = await (async () => { const s = await plexServer("closed", []); s.close(); return s.url; })();

const discordKey = (n: number) => {
  const pair = crypto.generateKeyPairSync("ed25519");
  return { app: `90000000000000000${n}`, hex: pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex"), key: pair.privateKey };
};
const app1 = discordKey(1);
const app2 = discordKey(2);
process.env.THUMB_CACHE_DIR = dir;
process.env.LOG_TO_FILE = "0";
process.env.PLEX_URL = first.url;
process.env.PLEX_TOKEN = "token-one";
process.env.DISCORD_CLIENT_ID = app1.app;
process.env.DISCORD_CLIENT_SECRET = "not a real one";
process.env.DISCORD_PUBLIC_KEY = app1.hex;
process.env.REDIRECT_URI = "https://theater.example.com";

const { saveSettings, readGiven } = await import("../src/services/settings-store.js");
const { settingsEffects } = await import("../src/services/settings-effects.js");
const { default: express } = await import("express");
const { default: discordRoutes, closeInstanceDb } = await import("../src/routes/discord.js");
const { createSession, requireAuth } = await import("../src/middleware/auth.js");
const { loadProxyAuthKey, proxyAuth } = await import("../src/middleware/proxy-auth.js");
const { attachWebSocketServer, closeWebSocketServer, roomsEndedBy } = await import("../src/services/sync.js");
const { accessNow, readAccess } = await import("../src/services/guild-access.js");
const { plexFetchSegment } = await import("../src/services/plex.js");
const { lookAtPlexServer, onOtherPlexServer } = await import("../src/services/plex-server.js");
const { titleRules } = await import("../src/services/title-rules.js");
const { WebSocket } = await import("ws");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Saved, as the dashboard would once it has been confirmed. */
const set = (s: Record<string, string>) => {
  const r = saveSettings(s);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
};
const wouldDo = async (s: Record<string, string>) => {
  const r = readGiven(s);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return settingsEffects(r.next, (id) => (id === AWAY ? "Film Club" : null));
};

await loadProxyAuthKey();
const app = express();
app.use(express.json());
app.use(proxyAuth);
app.use("/api", discordRoutes);
app.get("/api/plex/library", requireAuth, (_req, res) => { res.json({ ok: true }); });
const server = http.createServer(app);
attachWebSocketServer(server);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The headers Discord's proxy puts on a request from inside an application. */
const signed = (by: typeof app1, userId: string) => {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ application_id: by.app, user_id: userId, created_at: now, expires_at: now + 600 }));
  return { "x-signature-ed25519": crypto.sign(null, payload, by.key).toString("hex"), "x-signature-timestamp": String(now), "x-discord-proxy-payload": payload.toString("base64") };
};
const library = async (token: string, headers: Record<string, string> = {}) =>
  (await fetch(`${origin}/api/plex/library`, { headers: { authorization: `Bearer ${token}`, ...headers } })).status;

let n = 0;
async function enter(userId: string, guildId: string, where?: string) {
  const channelId = `33333333333333${3000 + (where ? Number(where) : ++n)}`;
  const instanceId = `i-${where ?? n}-gc-${guildId}-${channelId}`;
  const token = createSession(userId, [guildId]);
  await fetch(`${origin}/api/register`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ instanceId, guildId, channelId, userId }) });
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${token}`);
  const seen: Array<Record<string, unknown>> = [];
  let closed: number | null = null;
  ws.on("message", (d) => seen.push(JSON.parse(String(d))));
  ws.on("close", (code) => { closed = code; });
  await new Promise<void>((r, j) => { ws.once("open", () => r()); ws.once("error", j); });
  ws.send(JSON.stringify({ type: "join", sessionToken: token, instanceId, userId, username: `u${userId.slice(-1)}` }));
  for (let i = 0; i < 80 && !seen.some((m) => m.type === "state"); i++) await sleep(25);
  ws.send(JSON.stringify({ type: "watching", value: true }));
  return { token, ws, seen, id: String(where ?? n), closed: () => closed, last: (type: string) => seen.filter((m) => m.type === type).at(-1) ?? null, send: (m: object) => ws.send(JSON.stringify(m)) };
}
const play = (p: Awaited<ReturnType<typeof enter>>, ratingKey: string) =>
  p.send({ type: "play", ratingKey, title: "A film", subtitles: false, hlsSessionId: crypto.randomUUID(), position: 0, sessionOffset: 0, audioStreamId: 0, subtitleStreamId: 0 });

const host = await enter(OWNER, AWAY);
const guest = await enter(GUEST, AWAY, host.id);
play(host, "100");
await sleep(150);
check("two people watching a film", [host.last("state")?.isHost ?? true, guest.closed(), await library(guest.token)], [true, null, 200]);
await lookAtPlexServer();

console.log("\n— streaming and engine settings —");
check("nothing to ask about: they are for the streams started after", await wouldDo({
  VIDEO_BITRATE_KBPS: "8", DIRECT_STREAM: "off", HEVC_TRANSCODE: "off", DIRECT_STREAM_MEMORY_MB: "512", TRANSCODE_CACHE_MB: "256",
  STYLED_SUBTITLES: "off", PLAYBACK_ENGINE: "ffmpeg", TMDB_API_KEY: "x", WARM_CACHE: "off", THUMB_CACHE_MAX_SIZE: "1", LOG_RETENTION_DAYS: "3", DEBUG: "on",
}), []);
const messages = guest.seen.length;
set({ PLAYBACK_ENGINE: "ffmpeg", VIDEO_BITRATE_KBPS: "8", DIRECT_STREAM: "off", TRANSCODE_CACHE_MB: "256", DIRECT_STREAM_MEMORY_MB: "512" });
await sleep(100);
check("  and nobody notices", [host.closed(), guest.closed(), guest.seen.slice(messages).filter((m) => ["stop", "play", "seek", "access-ended"].includes(String(m.type)))], [null, null, []]);
check("the engine turned on: the film started on Plex stays by Plex's rules, others don't", [titleRules("100").pictures, titleRules("150").pictures], [false, true]);
play(host, "150");
await sleep(100);
set({ FFMPEG_PGS: "off", FFMPEG_SUBTITLES: "off" });
check("picture subtitles and captions turned off: the film being watched keeps its own, others don't have them",
  [titleRules("150"), titleRules("200")], [{ engine: true, fromFile: true, pictures: true }, { engine: true, fromFile: false, pictures: false }]);
set({ PLAYBACK_ENGINE: "plex" });
check("  the engine with them", [titleRules("150").engine, titleRules("200").engine], [true, false]);
play(host, "200");
await sleep(100);
check("  until the room moves on", [titleRules("150").pictures, titleRules("200").pictures], [false, false]);

console.log("\n— the Plex address and token —");
const seg = async (stream: string) => {
  try { const r = await plexFetchSegment(`/video/:/transcode/universal/session/${stream}/base/00001.ts`); return r.ok ? await r.text() : r.status; } catch { return "no answer"; }
};
check("streams started on the first address", [await seg("film"), await seg("gone"), await seg("moved")], ["library-one", "library-one", "library-one"]);
check("an address that doesn't answer is asked about", await wouldDo({ PLEX_URL: nobody }),
  ["Plex refused the connection. Check the address and port. Nobody will be able to browse or start a title until this is corrected."]);
check("the same server at another address isn't", await wouldDo({ PLEX_URL: same.url }), []);
set({ PLEX_URL: same.url });
await sleep(150);
const before = first.asked.length;
check("  a stream under way keeps the address it began on", [await seg("film"), first.asked.length - before], ["library-one", 1]);
check("  and nobody was told anything", [guest.last("notice"), guest.closed()], [null, null]);
const at2 = same.asked.length;
check("  a new one starts on the new address", [await seg("new"), same.asked.length - at2], [404, 1]);
first.refuse = "token-one";
set({ PLEX_TOKEN: "token-two" });
check("  its token given up there: it goes on at the new address", [await seg("gone"), same.asked.at(-1)?.includes("/gone/")], ["library-one", true]);
first.down = true;
check("  and so does one whose old address is gone", [await seg("moved"), await seg("moved")], ["library-one", "library-one"]);
await sleep(150);
check("another server altogether is asked about", await wouldDo({ PLEX_URL: other.url }),
  ["This is a different Plex server. 1 session now playing will stop and return to the library, with a message that it has changed."]);
let cleared = 0;
onOtherPlexServer(() => { cleared++; });
host.send({ type: "queue-add", item: { ratingKey: "300", title: "Next", type: "movie" } });
await sleep(60);
set({ PLEX_URL: other.url });
await sleep(250);
check("  both are back in the library, told why, and still in the room",
  [host, guest].map((p) => [!!p.last("stop"), p.last("notice")?.text, (p.last("queue-updated")?.queue as unknown[] | undefined)?.length ?? 0, p.closed()]),
  Array.from({ length: 2 }, () => [true, "The media library has changed. Please choose a title to continue watching.", 0, null]));
check("  what was kept of the old library is let go, once", cleared, 1);
play(host, "100");
await sleep(100);
check("  and they can go on with a title of the new one", guest.last("play")?.ratingKey ?? guest.last("state")?.ratingKey, "100");

console.log("\n— the Discord application, and requests through Discord —");
check("signed for the application, in", await library(guest.token, signed(app1, GUEST)), 200);
check("a new application is asked about", (await wouldDo({ DISCORD_CLIENT_ID: app2.app })).at(-1),
  "2 people are using the activity and can continue. After leaving, they will need to open it through the new application.");
set({ DISCORD_CLIENT_ID: app2.app, DISCORD_PUBLIC_KEY: app2.hex });
const between = await library(guest.token, signed(app1, GUEST));
await sleep(100);
check("  those inside go on, signed for the old one, while the new key is fetched and after", [between, await library(guest.token, signed(app1, GUEST))], [200, 200]);
const stray = await fetch(`${origin}/api/token`, { method: "POST", headers: { "content-type": "application/json", ...signed(app1, LATE) }, body: JSON.stringify({ code: "x" }) });
check("  nobody new comes in by the old one", stray.status, 401);
check("  and the new one's are taken", await library(createSession(LATE, [AWAY]), signed(app2, LATE)), 200);
check("  still not for somebody else", await library(guest.token, signed(app1, LATE)), 401);
const outside = createSession(LATE, [AWAY]);
set({ DISCORD_PROXY_AUTH: "on" });
check("requests through Discord required: who is inside goes on, signed or not", [await library(host.token), await library(guest.token, signed(app1, GUEST))], [200, 200]);
check("  a session of somebody who isn't doesn't, unsigned", await library(outside), 401);
const again = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${host.token}`);
check("  and their player can connect again", await new Promise((r) => { again.once("open", () => r("open")); again.once("error", () => r("refused")); }), "open");
again.close();
set({ DISCORD_PROXY_AUTH: "off" });

console.log("\n— host requests —");
await sleep(60);
host.send({ type: "activity-away", away: true });
guest.send({ type: "host-request" });
await sleep(120);
check("asked for", (guest.last("host-request")?.active as { requesterId?: string } | null)?.requesterId, GUEST);
set({ HOST_REQUESTS: "off" });
await sleep(60);
check("  turned off: the request ends, and both players hear it", [host, guest].map((p) => [p.last("host-request")?.on, p.last("host-request")?.active]), [[false, null], [false, null]]);
set({ HOST_REQUESTS: "on" });
await sleep(60);
check("  and on again: it can be asked again", guest.last("host-request")?.on, true);

console.log("\n— the lists —");
const elsewhere = await enter(LATE, HOME);
const asIs = () => roomsEndedBy(accessNow()).length;
check("open to everyone: no room would end by itself", asIs(), 0);
check("the owner adds themselves as the first allowed user: their room goes on, the other would end",
  await wouldDo({ LIMIT_USERS: "on", ALLOWED_USER_IDS: OWNER }),
  [`1 session in use by 1 person will end: server ${HOME}. Everyone there will be told that access has ended.`,
    "After this change, only the users you listed can start the activity in a server. Everyone can start it in personal chats."]);
check("allowed in every server, with the other server on the list: nobody's would",
  await wouldDo({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: OWNER, ALLOWED_GUILD_IDS: HOME }),
  ["After this change, the activity can only be started in the servers you listed. The users allowed in every server can also start it, in any server. Everyone can start it in personal chats."]);
check("a list with its switch left off keeps nobody out, and nothing is asked", await wouldDo({ ALLOWED_USER_IDS: OWNER, ALLOWED_GUILD_IDS: HOME }), []);
check("a limit turned on with nobody listed: said to keep everybody out, and what to add",
  [(await wouldDo({ LIMIT_USERS: "on" })).at(-1), (await wouldDo({ LIMIT_SERVERS: "on", LIMIT_USERS: "on", PERSONAL_CHATS: "users" })).at(-1), await wouldDo({ PERSONAL_CHATS: "users" })],
  ["Nobody will be able to start the activity in Discord servers until you add a user.", "Nobody will be able to start the activity until you add a server and a user.",
    ["Nobody will be able to start the activity in personal chats until you add a user."]]);
check("  the exceptions, and who may in personal chats, are said with it",
  [await wouldDo({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: OWNER, PERSONAL_CHATS: "users", PERSONAL_CHAT_USER_IDS: OWNER }).then((s) => s.at(-1)),
    await wouldDo({ LIMIT_SERVERS: "on", LIMIT_USERS: "on", ALLOWED_GUILD_IDS: HOME, ALLOWED_USER_IDS: OWNER, PERSONAL_CHATS: "members" }).then((s) => s.at(-1))],
  ["After this change, only the users allowed in every server can start the activity in a server. The users you selected can start it in personal chats.",
    "After this change, only the users you listed can start the activity, in the servers you listed. Members of the allowed servers can start it in personal chats."]);
check("  and personal chats turned off says nothing more: that is what was asked for", await wouldDo({ PERSONAL_CHATS: "off" }), []);
set({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: OWNER, ALLOWED_GUILD_IDS: HOME });
check("personal chats stay as the page showed them when a limit is turned on", process.env.PERSONAL_CHATS, "everyone");
await sleep(120);
check("  saved: everyone is still in", [host.closed(), guest.closed(), elsewhere.closed(), await library(guest.token), await library(elsewhere.token)], [null, null, null, 200, 200]);
check("taking the owner off the list again is asked about, by the server's name", await wouldDo({ ANY_SERVER_USER_IDS: "" }),
  ["1 session in use by 2 people will end: Film Club. Everyone there will be told that access has ended."]);
check("a new time limit isn't: neither has been open for an hour", await wouldDo({ ALLOWED_USER_SESSION_HOURS: "1" }), []);
check("  what is said beforehand is what then happens", roomsEndedBy(readAccess((k) => (k === "ALLOWED_GUILD_IDS" ? HOME : ""))).map((r) => r.guildId), [AWAY]);
set({ ANY_SERVER_USER_IDS: "" });
await sleep(120);
check("  saved: both are told and let go, the other server's go on",
  [host.last("access-ended")?.code, guest.last("access-ended")?.code, host.closed(), guest.closed(), elsewhere.last("access-ended"), elsewhere.closed()],
  ["guild-not-permitted", "guild-not-permitted", 4403, 4403, null, null]);

elsewhere.ws.close();
await sleep(100);
closeWebSocketServer();
closeInstanceDb();
server.closeAllConnections();
server.close();
for (const p of [first, same, other]) p.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
