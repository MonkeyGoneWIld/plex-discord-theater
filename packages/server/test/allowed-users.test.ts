/**
 * Who may start the activity, place by place (22 December). In a server: only
 * in the ones on their list, where they are limited, and in each of them
 * everybody or only the people on that server's own; and people allowed in
 * every server beside that.
 * In a personal chat: nobody, everybody, members of the allowed servers, or
 * only the people on its list. Whoever is there may join what somebody who may
 * has started, and carry on, with them or without, until everyone has left; in
 * a server off the list, or a personal chat shared with somebody who may not
 * start it there, it also ends after 72 hours, and everyone in it is
 * told so. All of it is changed while running.
 */
import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "allowed-users-"));
const LISTED = "111111111111111111";
const OTHER = "222222222222222222";
const VIP = "500000000000000001";
const MEMBER = "500000000000000002";
const GUEST = "500000000000000003";
const FRIEND = "500000000000000004";
process.env.THUMB_CACHE_DIR = dir;
process.env.LOG_TO_FILE = "0";
process.env.ALLOWED_GUILD_IDS = LISTED;
process.env.ANY_SERVER_USER_IDS = VIP;
process.env.PERSONAL_CHATS = "users";
process.env.PERSONAL_CHAT_USER_IDS = VIP;

const { saveSettings } = await import("../src/services/settings-store.js");
const { default: express } = await import("express");
const { default: discordRoutes, closeInstanceDb, instanceHosts, setOpeningWaitForTests } = await import("../src/routes/discord.js");
const { createSession, requireAuth } = await import("../src/middleware/auth.js");
const { EMPTY_FOR_MS, endEmptyInstances, instanceEndsAt, instanceState, loadOpenInstances, seenInstance } = await import("../src/services/open-instances.js");
const { limitMsIn, mayOpen, readAccess } = await import("../src/services/guild-access.js");
const { attachWebSocketServer, checkRoomsAccess, closeWebSocketServer, roomsEndedBy } = await import("../src/services/sync.js");
const { setAdminHooks } = await import("../src/services/admin-hooks.js");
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

const app = express();
app.use(express.json());
app.use("/api", discordRoutes);
app.get("/api/plex/library", requireAuth, (_req, res) => { res.json({ ok: true }); });
const server = http.createServer(app);
attachWebSocketServer(server);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const ask = async (token: string, url: string, body?: unknown) => {
  const res = await fetch(`${origin}${url}`, { method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const json = (await res.json()) as { code?: string; error?: string };
  return { status: res.status, code: json.code ?? null, error: json.error ?? null };
};
// Each in a channel of its own: one channel has one activity.
const inServer = (n: number, guild: string) => ({ instanceId: `i-${n}-gc-${guild}-${333333333333333000 + n * 1000}`, guildId: guild, channelId: String(333333333333333000 + n * 1000) });
const inChat = (n: number) => ({ instanceId: `i-${n}-pc-${444444444444444000 + n * 1000}`, guildId: null, channelId: String(444444444444444000 + n * 1000) });
/** Signs in, and asks to be let in where the activity is. */
async function arrive(userId: string, guilds: string[], where: { instanceId: string; guildId: string | null; channelId: string }) {
  const token = createSession(userId, guilds);
  const r = await ask(token, "/api/register", { ...where, userId });
  return { token, status: r.status, code: r.code, error: r.error, library: (await ask(token, "/api/plex/library")).status };
}
async function watch(token: string, userId: string, instanceId: string) {
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${token}`);
  const seen: Array<Record<string, unknown>> = [];
  let closed: number | null = null;
  ws.on("message", (d) => seen.push(JSON.parse(String(d))));
  ws.on("close", (code) => { closed = code; });
  await new Promise<void>((r, j) => { ws.once("open", () => r()); ws.once("error", j); });
  ws.send(JSON.stringify({ type: "join", sessionToken: token, instanceId, userId, username: userId.slice(-1) }));
  for (let i = 0; i < 80 && !seen.some((m) => m.type === "state"); i++) await sleep(25);
  return { ws, seen, closed: () => closed, ended: () => seen.find((m) => m.type === "access-ended") ?? null };
}
/** As if it had been started, or last been in, so long ago. */
function backdate(instanceId: string, column: "opened_at" | "seen_at" | "guest_since", byMs: number, now = Date.now()) {
  const db = new Database(path.join(dir, "open-instances.sqlite"));
  db.prepare(`UPDATE open_instances SET ${column} = ${column} - ? WHERE instance_id = ?`).run(byMs, instanceId);
  db.close();
  loadOpenInstances(now);
}
const HOUR = 3_600_000;
/** Since when somebody has been in it who may not start it there. */
function guestSince(instanceId: string): number | null {
  const db = new Database(path.join(dir, "open-instances.sqlite"), { readonly: true });
  try { return (db.prepare("SELECT guest_since AS g FROM open_instances WHERE instance_id = ?").get(instanceId) as { g: number | null }).g; } finally { db.close(); }
}

/** What the dashboard is told of who was turned away. */
const away: Array<[string, string | null | undefined]> = [];
const letIn: Array<[string, string | null]> = [];
setAdminHooks({ refused: (e) => { away.push([e.userId, e.guildId]); }, letIn: (e) => { letIn.push([e.userId, e.guildId]); } });

console.log("— a server that isn't on the list —");
const a = inServer(1, OTHER);
let t0 = Date.now();
const alone = await arrive(GUEST, [OTHER], a);
check("somebody without access can't start it there", [alone.status, alone.code, alone.library], [403, "guild-not-permitted", 403]);
check("  and is told so once whoever started it has had time to", Date.now() - t0 > 4_000, true);
const vip = await arrive(VIP, [OTHER], a);
check("somebody allowed in every server can", [vip.status, vip.library], [200, 200]);
const guest = await arrive(GUEST, [OTHER], a);
check("  and anyone there can then join", [guest.status, guest.library], [200, 200]);
check("  not from outside that server", (await arrive(FRIEND, [LISTED], a)).status, 403);
check("  the dashboard hears of the one turned away, and nothing of a server somebody isn't in", away, [[GUEST, OTHER]]);
check("    and that they were let in after all", letIn, [[VIP, OTHER], [GUEST, OTHER]]);
check("  nor another activity in it", (await ask(guest.token, "/api/register", { ...inServer(2, OTHER), userId: GUEST })).status, 403);
// Opened together, the guest's page can be first.
const b = inServer(3, OTHER);
const [early] = await Promise.all([arrive(GUEST, [OTHER], b), sleep(600).then(() => arrive(VIP, [OTHER], b))]);
check("a guest whose page is quicker than theirs waits for it", early.status, 200);
setOpeningWaitForTests(250);

const w1 = await watch(vip.token, VIP, a.instanceId);
const w2 = await watch(guest.token, GUEST, a.instanceId);
w1.ws.close();
await sleep(100);
checkRoomsAccess();
await sleep(50);
check("the one who started it leaves: the others carry on", [w2.closed(), (await ask(guest.token, "/api/plex/library")).status], [null, 200]);
check("  and someone new can still join", (await arrive(FRIEND, [OTHER], a)).status, 200);

console.log("\n— 72 hours —");
backdate(a.instanceId, "opened_at", 71 * HOUR);
checkRoomsAccess();
await sleep(50);
check("71 hours in: still going", [instanceState(a.instanceId), w2.closed()], ["open", null]);
check("  with an hour left, for the dashboard", Math.round((instanceEndsAt(a.instanceId)! - Date.now()) / 60_000), 60);
backdate(a.instanceId, "opened_at", HOUR);
checkRoomsAccess();
await sleep(100);
check("72: everyone in it is told, and let go with a code that says not to come back",
  [w2.ended()?.code, /timed out after 72 hours/.test(String(w2.ended()?.message)) && /restart/.test(String(w2.ended()?.message)), w2.closed()], ["session-timed-out", true, 4403]);
const after = await ask(guest.token, "/api/access");
check("  a page that was away hears the same", [after.status, after.code], [403, "session-timed-out"]);
check("  joining it again doesn't bring it back", (await arrive(FRIEND, [OTHER], a)).code, "session-timed-out");
check("  an allowed user starting it does, for everyone", [(await arrive(VIP, [OTHER], a)).status, (await arrive(GUEST, [OTHER], a)).status, instanceState(a.instanceId)], [200, 200, "open"]);
const l = inServer(4, LISTED);
const m = await arrive(MEMBER, [LISTED], l);
check("in an allowed server there is no limit: nothing is even counted", [m.status, instanceState(l.instanceId)], [200, null]);
check("  and there is no time left to show", instanceEndsAt(l.instanceId), null);

console.log("\n— everyone gone —");
backdate(a.instanceId, "seen_at", 0);
check("empty for less than ten minutes: a reload, an update", instanceState(a.instanceId, Date.now() + EMPTY_FOR_MS - 5_000), "open");
check("  for longer: over", instanceState(a.instanceId, Date.now() + EMPTY_FOR_MS + 1_000), "left");
check("  and whoever comes back has no way in", (await arrive(GUEST, [OTHER], a)).code, "session-ended");
backdate(b.instanceId, "seen_at", 3 * HOUR);
check("time the server was down isn't time everyone was gone", instanceState(b.instanceId), "open");
{
  // Left by everybody, and nobody asked about it again: its next start has another id.
  const gone = inServer(5, OTHER);
  await arrive(VIP, [OTHER], gone);
  endEmptyInstances(Date.now() + EMPTY_FOR_MS + 1_000);
  loadOpenInstances();
  check("one nobody asked about again is over too, and stays so through a restart",
    [instanceState(gone.instanceId), (await arrive(GUEST, [OTHER], gone)).code], ["left", "session-ended"]);
  // The rest of these are about the other one, which was as empty.
  await arrive(VIP, [OTHER], b);
}
{
  // The user taken off a list kept in the compose file: the server is started again with it.
  const theirs = inServer(6, OTHER);
  await arrive(VIP, [OTHER], theirs);
  const code = `const o = await import(${JSON.stringify(new URL("../src/services/open-instances.ts", import.meta.url).href)});
    console.log("OUT" + o.instanceState(${JSON.stringify(theirs.instanceId)}, Date.now()));`;
  const file = path.join(dir, "restarted.mts");
  fs.writeFileSync(file, code);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "allowed-users-restarted-"));
  const db = new Database(path.join(dir, "open-instances.sqlite"));
  await db.backup(path.join(other, "open-instances.sqlite"));
  db.close();
  const { stdout: text } = await promisify(execFile)(process.execPath, [path.resolve(import.meta.dirname, "../../../node_modules/tsx/dist/cli.mjs"), file],
    { encoding: "utf8", env: { ...process.env, THUMB_CACHE_DIR: other, ANY_SERVER_USER_IDS: MEMBER } });
  check("the user who opened it taken off in compose: over once the server is back",
    [instanceState(theirs.instanceId), text.split("OUT")[1]?.trim()], ["open", "access"]);
  fs.rmSync(other, { recursive: true, force: true });
}

console.log("\n— personal chats —");
const c = inChat(10);
check("for selected users: a member of an allowed server can't start it there", (await arrive(MEMBER, [LISTED], c)).code, "user-not-permitted");
check("  one of them can, and the other can then join",
  [(await arrive(VIP, [], c)).status, (await arrive(GUEST, [], c)).status], [200, 200]);
backdate(c.instanceId, "opened_at", 100 * HOUR);
check("  with no limit on how long, while only those who may start it are there", instanceState(c.instanceId), "open");
{
  // Shared with people who may not start it there: a limit of its own, a day unless set (25 December).
  const shared = inChat(130);
  const v = await arrive(VIP, [], shared);
  const wv = await watch(v.token, VIP, shared.instanceId);
  backdate(shared.instanceId, "opened_at", 100 * HOUR);
  checkRoomsAccess();
  check("shared in a personal chat: alone in it, no time counts", [guestSince(shared.instanceId), instanceState(shared.instanceId)], [null, "open"]);
  const g1 = await arrive(GUEST, [], shared);
  const wg = await watch(g1.token, GUEST, shared.instanceId);
  checkRoomsAccess();
  check("  it counts from when a guest is there, not from its start", [typeof guestSince(shared.instanceId), instanceState(shared.instanceId)], ["number", "open"]);
  backdate(shared.instanceId, "guest_since", 23 * HOUR);
  checkRoomsAccess();
  await sleep(50);
  check("  23 hours of that: still going", [instanceState(shared.instanceId), wg.closed()], ["open", null]);
  check("  a guest away for less than ten minutes hasn't gone: the time goes on", (seenInstance(shared.instanceId, Date.now() + EMPTY_FOR_MS - 5_000, true), Date.now() - guestSince(shared.instanceId)! > 22 * HOUR), true);
  backdate(shared.instanceId, "guest_since", 24 * HOUR);
  checkRoomsAccess();
  await sleep(100);
  check("  24: it ends for everybody, in words of its own", [wv.ended()?.code, wg.ended()?.message, wv.closed(), wg.closed()],
    ["session-timed-out", "This session timed out after 24 hours, the limit in personal chats. An authorized user must restart the activity to continue.", 4403, 4403]);
  check("  a guest can't bring it back, and somebody allowed can", [(await arrive(GUEST, [], shared)).code, (await arrive(VIP, [], shared)).status, instanceState(shared.instanceId), guestSince(shared.instanceId)],
    ["session-timed-out", 200, "open", null]);

  const two = inChat(131);
  await arrive(VIP, [], two);
  const t0 = Date.now();
  seenInstance(two.instanceId, t0, true);
  backdate(two.instanceId, "guest_since", 80 * HOUR);
  const later = t0 + EMPTY_FOR_MS + 1_000;
  // backdate() reads the file again: seen since then by somebody allowed only.
  seenInstance(two.instanceId, later, false);
  check("  the guests gone for good: no limit again", instanceState(two.instanceId, later), "open");
  seenInstance(two.instanceId, later + 5_000, true);
  check("  and the next one there begins another time", [guestSince(two.instanceId), instanceState(two.instanceId, later + 6_000)], [later + 5_000, "open"]);
}
saveSettings({ PERSONAL_CHATS: "members" });
const d = inChat(11);
check("for members of the allowed servers: one can start it, and their friend join",
  [(await arrive(MEMBER, [LISTED], d)).status, (await arrive(GUEST, [OTHER], d)).status], [200, 200]);
check("  somebody with no access to anything still can't", (await arrive(GUEST, [OTHER], inChat(12))).code, "user-not-permitted");
const friend = await arrive(FRIEND, [], d);
const w3 = await watch(friend.token, FRIEND, d.instanceId);
saveSettings({ PERSONAL_CHATS: "users" });
await sleep(100);
check("back to selected users while they watch: it ends there and then", [w3.ended()?.code, w3.closed()], ["access-ended", 4403]);
check("  the selected user's carries on", instanceState(c.instanceId), "open");

console.log("\n— a limit for each: servers, users, personal chats —");
{
  const words = (hours: number, where: string) => `This session timed out after ${hours} hour${hours === 1 ? "" : "s"}, the limit in ${where}. An authorized user must restart the activity to continue.`;
  // The same allowed server, for one user of its own: no limit unless it is given one.
  saveSettings({ SERVER_USER_IDS: `${LISTED}:${MEMBER}` });
  const own = inServer(140, LISTED);
  const w = await watch((await arrive(MEMBER, [LISTED], own)).token, MEMBER, own.instanceId);
  backdate(own.instanceId, "opened_at", 500 * HOUR);
  checkRoomsAccess();
  check("a server with users of its own has no limit of itself", [limitMsIn(LISTED), instanceState(own.instanceId)], [null, "open"]);
  check("  saving one wouldn't end what has run longer: its time starts then", roomsEndedBy(readAccess((n) => (n === "SERVER_SESSION_HOURS" ? `${LISTED}:12` : process.env[n]))).length, 0);
  saveSettings({ SERVER_SESSION_HOURS: `${LISTED}:12` });
  await sleep(50);
  check("  nor does it", [limitMsIn(LISTED)! / HOUR, instanceState(own.instanceId), w.closed()], [12, "open", null]);
  backdate(own.instanceId, "opened_at", 13 * HOUR);
  checkRoomsAccess();
  await sleep(100);
  check("  12 hours after that, it ends, with its own number", [w.ended()?.message, w.closed()], [words(12, "this server"), 4403]);
  check("  neither of the other two is changed by it", [limitMsIn(OTHER)! / HOUR, limitMsIn(null)! / HOUR], [72, 24]);
  check("  somebody with additional access there has the server's, not their own", mayOpen(VIP, LISTED, []) !== null && limitMsIn(LISTED) === 12 * HOUR, true);
  saveSettings({ SERVER_SESSION_HOURS: "" });
  check("  taken away again, nothing is said to have timed out", instanceState(own.instanceId), null);
  saveSettings({ SERVER_SESSION_HOURS: `${LISTED}:12`, SERVER_USER_IDS: "" });
  check("everybody's again, it has none, whatever is still saved for it", limitMsIn(LISTED), null);

  saveSettings({ SERVER_SESSION_HOURS: "", ALLOWED_USER_SESSION_HOURS: "48", PERSONAL_CHAT_SESSION_HOURS: "6" });
  check("users' and personal chats', each set on its own", [limitMsIn(OTHER)! / HOUR, limitMsIn(null)! / HOUR], [48, 6]);
  saveSettings({ ALLOWED_USER_SESSION_HOURS: "off", PERSONAL_CHAT_SESSION_HOURS: "off" });
  const long = inServer(141, OTHER);
  await arrive(VIP, [OTHER], long);
  backdate(long.instanceId, "opened_at", 1_000 * HOUR);
  const chat = inChat(142);
  await arrive(VIP, [], chat);
  seenInstance(chat.instanceId, Date.now(), true);
  backdate(chat.instanceId, "guest_since", 1_000 * HOUR);
  check("either can be turned off", [limitMsIn(OTHER), limitMsIn(null), instanceState(long.instanceId), instanceState(chat.instanceId)], [null, null, "open", "open"]);
  saveSettings({ ALLOWED_USER_SESSION_HOURS: "", PERSONAL_CHAT_SESSION_HOURS: "" });
  check("  and on again, with the time from then", [instanceState(long.instanceId), instanceState(chat.instanceId), limitMsIn(OTHER)! / HOUR, limitMsIn(null)! / HOUR], ["open", "open", 72, 24]);
  check("a number less than one, or no number: what it is unless set", ["ALLOWED_USER_SESSION_HOURS", "PERSONAL_CHAT_SESSION_HOURS"].map((k) => { const { limits } = readAccess((n) => (n === k ? "soon" : "")); return [limits.user! / HOUR, limits.chat! / HOUR]; }), [[72, 24], [72, 24]]);
}

console.log("\n— the lists, changed while it runs —");
const g = await arrive(GUEST, [OTHER], b);
const w4 = await watch(g.token, GUEST, b.instanceId);
saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}` });
backdate(b.instanceId, "opened_at", 100 * HOUR);
checkRoomsAccess();
await sleep(50);
check("the server is added: no limit on it from then on", [instanceState(b.instanceId), w4.closed()], ["open", null]);
saveSettings({ ALLOWED_GUILD_IDS: LISTED, ANY_SERVER_USER_IDS: "" });
await sleep(100);
check("it and the user are taken off: what they had open ends", [w4.ended()?.code, w4.closed()], ["access-ended", 4403]);
check("  and nobody else's", (await ask(m.token, "/api/plex/library")).status, 200);
saveSettings({ ALLOWED_GUILD_IDS: "", PERSONAL_CHAT_USER_IDS: "" });
check("every list empty while they are limited: nobody, rather than everybody", [(await arrive(MEMBER, [LISTED], inServer(18, LISTED))).status, (await arrive(VIP, [LISTED], inChat(19))).status], [403, 403]);
saveSettings({ LIMIT_SERVERS: "off", ALLOWED_GUILD_IDS: LISTED, PERSONAL_CHATS: "everyone" });
check("the limits turned off, a list kept: anyone, anywhere", [(await arrive(GUEST, [OTHER], inServer(20, OTHER))).status, (await arrive(GUEST, null as never, inChat(21))).status], [200, 200]);
{
  // While anyone may, nobody asks whether somebody is in the server they name.
  const claims = await arrive(GUEST, [OTHER], inServer(30, LISTED));
  const member = await arrive(MEMBER, [LISTED], inServer(31, LISTED));
  const theirs = inChat(32);
  const strangers = inChat(33);
  const m1 = await watch((await arrive(MEMBER, [LISTED], theirs)).token, MEMBER, theirs.instanceId);
  const s1 = await watch((await arrive(GUEST, [OTHER], strangers)).token, GUEST, strangers.instanceId);
  const next = readAccess((n) => ({ LIMIT_SERVERS: "1", ALLOWED_GUILD_IDS: LISTED, PERSONAL_CHATS: "members" })[n]);
  check("with the limit back on, a chat with a member of an allowed server in it would go on, and one without would end",
    roomsEndedBy(next).filter((r) => r.guildId === null).length, 1);
  saveSettings({ LIMIT_SERVERS: "on", PERSONAL_CHATS: "members" });
  await sleep(100);
  check("  and so they do", [m1.closed(), s1.closed()], [null, 4403]);
  check("  a member let in before is still in; somebody who only named the server isn't",
    [(await ask(member.token, "/api/plex/library")).status, (await ask(claims.token, "/api/plex/library")).status], [200, 403]);
  for (const w of [m1, s1]) w.ws.terminate();
  saveSettings({ LIMIT_SERVERS: "off", PERSONAL_CHATS: "everyone" });
}
const chatBefore = await arrive(GUEST, [OTHER], inChat(24));
const serverBefore = await arrive(MEMBER, [OTHER], inServer(25, OTHER));
saveSettings({ PERSONAL_CHATS: "off" });
check("  but for personal chats, when they are turned off", (await arrive(GUEST, [OTHER], inChat(22))).status, 403);
check("  and whoever signed in from one before, whose page would open it again; a server's goes on",
  [chatBefore.status, (await ask(chatBefore.token, "/api/plex/library")).status, (await ask(serverBefore.token, "/api/plex/library")).status], [200, 403, 200]);
// Registrations are dropped after a day unused; a party going on longer lost
// its own, and whoever reconnected to it was refused.
const p = inServer(23, OTHER);
const long = await arrive(GUEST, [OTHER], p);
const w5 = await watch(long.token, GUEST, p.instanceId);
instanceHosts.get(p.instanceId)!.createdAt -= 25 * HOUR;
checkRoomsAccess();
await arrive(FRIEND, [OTHER], inServer(24, OTHER));
check("a party of more than a day keeps its registration while someone is in it", [instanceHosts.has(p.instanceId), w5.closed()], [true, null]);

/** The servers' own lists of users, as the setting has them. */
const only = (lists: Record<string, string>) => Object.entries(lists).map(([server, users]) => `${server}:${users}`).join(";");
const THIRD = "777777777777777777";

console.log("\n— only some people, each server on its own —");
{
  // The question that brought this (22 December): the servers' list filled in, the people's empty, and everybody let in.
  saveSettings({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: `${LISTED},${THIRD}`, SERVER_USER_IDS: only({ [LISTED]: "" }), ANY_SERVER_USER_IDS: "", PERSONAL_CHATS: "off" });
  const none = await arrive(MEMBER, [LISTED], inServer(50, LISTED));
  check("a server limited to users with nobody listed: nobody can start it there", [none.status, none.code, none.library], [403, "user-not-permitted", 403]);
  check("  and the other allowed server is everybody's still", (await arrive(MEMBER, [THIRD], inServer(49, THIRD))).status, 200);
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: MEMBER, [THIRD]: FRIEND }) });
  const here = inServer(51, LISTED);
  const other = await arrive(FRIEND, [LISTED], here);
  check("somebody else in it can't start it, on another server's list or not", [other.status, other.code], [403, "user-not-permitted"]);
  const m1 = await arrive(MEMBER, [LISTED], here);
  check("  a user on its list can, and the other can then join", [m1.status, (await arrive(FRIEND, [LISTED], here)).status], [200, 200]);
  check("  each list is for its own server only",
    [(await arrive(MEMBER, [THIRD], inServer(48, THIRD))).code, (await arrive(FRIEND, [THIRD], inServer(47, THIRD))).status], ["user-not-permitted", 200]);
  backdate(here.instanceId, "opened_at", 100 * HOUR);
  check("  with no limit on how long: the server is an allowed one", instanceState(here.instanceId), "open");
  check("  not in a server that isn't on the list", (await arrive(MEMBER, [OTHER], inServer(52, OTHER))).code, "guild-not-permitted");
  saveSettings({ ANY_SERVER_USER_IDS: VIP });
  check("  somebody allowed in every server can start it in both kinds",
    [(await arrive(VIP, [LISTED], inServer(53, LISTED))).status, (await arrive(VIP, [OTHER], inServer(54, OTHER))).status], [200, 200]);
  check("  and none of them in a personal chat, which is its own", [(await arrive(VIP, [LISTED], inChat(55))).status, (await arrive(MEMBER, [LISTED], inChat(56))).status], [403, 403]);

  // Limited while people watch.
  saveSettings({ SERVER_USER_IDS: "" });
  const [with_, without, next_] = [inServer(57, LISTED), inServer(58, LISTED), inServer(46, THIRD)];
  const w1 = await watch((await arrive(FRIEND, [LISTED], with_)).token, FRIEND, with_.instanceId);
  const w2 = await watch((await arrive(MEMBER, [LISTED], with_)).token, MEMBER, with_.instanceId);
  const w3 = await watch((await arrive(GUEST, [LISTED], without)).token, GUEST, without.instanceId);
  const w4 = await watch((await arrive(GUEST, [THIRD], next_)).token, GUEST, next_.instanceId);
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: MEMBER }) });
  await sleep(100);
  check("a server limited while people watch: a room with a listed user in it goes on, one without ends, and another server's goes on",
    [w1.closed(), w2.closed(), w3.closed(), w3.ended()?.code, w4.closed()], [null, null, 4403, "access-ended", null]);
  check("  told what has changed", w3.ended()?.message, "Access to this activity in this server is now limited to selected users. An authorized user must start it again.");
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: FRIEND }) });
  await sleep(100);
  check("the user who counted as starting it taken off the server's list: it goes on where another in it is listed", [w1.closed(), w2.closed()], [null, null]);
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: "" }), ANY_SERVER_USER_IDS: "" });
  await sleep(100);
  check("  and ends once nobody in it is, told whose access that was", [w1.closed(), w2.ended()?.message],
    [4403, "The user who started this session no longer has access in this server. Please contact the owner to request access."]);
  for (const w of [w1, w2, w3, w4]) w.ws.terminate();

  // One server limited, and none left out.
  saveSettings({ LIMIT_SERVERS: "off", SERVER_USER_IDS: only({ [OTHER]: MEMBER }), ANY_SERVER_USER_IDS: VIP });
  check("every server allowed, one limited to its users: they can start it there, nobody else can, and anybody can elsewhere",
    [(await arrive(MEMBER, [OTHER], inServer(59, OTHER))).status, (await arrive(FRIEND, [OTHER], inServer(60, OTHER))).code, (await arrive(FRIEND, [THIRD], inServer(45, THIRD))).status], [200, "user-not-permitted", 200]);
  check("  who was allowed in every server still is: a limit turned off takes nothing away", (await arrive(VIP, [OTHER], inServer(61, OTHER))).status, 200);
  const anywhere = inServer(62, OTHER);
  await arrive(MEMBER, [OTHER], anywhere);
  backdate(anywhere.instanceId, "opened_at", 100 * HOUR);
  check("  and there is no time limit: no server is off the list", instanceState(anywhere.instanceId), "open");
  check("  joining it still takes being in that server", (await arrive(FRIEND, [LISTED], anywhere)).status, 403);
}

console.log("\n— Discord not saying which servers somebody is in —");
{
  const unknown = null as never;
  check("a user on a server's list is asked to try again: whether they are still in it isn't known", (await arrive(MEMBER, unknown, inServer(70, OTHER))).code, "membership-unverified");
  check("  nobody else gets in by it", (await arrive(FRIEND, unknown, inServer(70, OTHER))).code, "membership-unverified");
  saveSettings({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: "" });
  check("servers limited: a member can't be told from anybody, and is asked to try again", (await arrive(MEMBER, unknown, inServer(71, LISTED))).code, "membership-unverified");
  const sure = async (where: { instanceId: string; guildId: string | null; channelId: string }) => { const r = await arrive(VIP, unknown, where); return [r.status, r.library]; };
  check("  somebody allowed in every server gets in all the same, and to the library", [await sure(inServer(72, LISTED)), await sure(inServer(73, OTHER))], [[200, 200], [200, 200]]);
  saveSettings({ LIMIT_SERVERS: "off", PERSONAL_CHATS: "users", PERSONAL_CHAT_USER_IDS: VIP });
  check("only personal chats limited: servers go on as they were, and it isn't asked about", (await arrive(FRIEND, unknown, inServer(74, OTHER))).status, 200);
  check("  a chat can't be passed off as a server", (await ask(createSession(FRIEND, null), "/api/register", { instanceId: "i-75-pc-444444444444519000", guildId: OTHER, channelId: null, userId: FRIEND })).status, 403);
  check("  and is only for its list", [(await arrive(FRIEND, [], inChat(76))).code, (await arrive(VIP, [], inChat(77))).status], ["user-not-permitted", 200]);
}

console.log("\n— coming back, and limits changed under way —");
{
  const unknown = null as never;
  saveSettings({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: only({ [LISTED]: MEMBER }), ANY_SERVER_USER_IDS: "", PERSONAL_CHATS: "off" });
  const mine = inServer(80, LISTED);
  const [m1, g1] = [await arrive(MEMBER, [LISTED], mine), await arrive(GUEST, [LISTED], mine)];
  const over = Date.now() + EMPTY_FOR_MS + 1_000;
  endEmptyInstances(over);
  check("empty for more than ten minutes: over, and a guest who comes back is refused", [instanceState(mine.instanceId), (await ask(g1.token, "/api/plex/library")).code], ["left", "session-ended"]);
  check("  the listed user whose phone was locked comes back to it without starting it again", [(await ask(m1.token, "/api/access")).status, instanceState(mine.instanceId)], [200, "open"]);
  check("  and the guest can then join", (await ask(g1.token, "/api/plex/library")).status, 200);

  saveSettings({ SERVER_USER_IDS: "" });
  const between = await arrive(MEMBER, [LISTED], inServer(81, LISTED));
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: MEMBER }) });
  check("limited while their socket is between two: a listed user is still in", (await ask(between.token, "/api/access")).status, 200);

  // Named the server while nobody asked, and Discord says they aren't in it.
  saveSettings({ LIMIT_SERVERS: "off", SERVER_USER_IDS: "", PERSONAL_CHATS: "everyone" });
  const shared = inServer(82, LISTED);
  const claims = await arrive(GUEST, [OTHER], shared);
  const w = await watch((await arrive(MEMBER, [LISTED], shared)).token, MEMBER, shared.instanceId);
  saveSettings({ LIMIT_SERVERS: "on" });
  const one = (await ask(claims.token, "/api/plex/library")).status;
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: MEMBER }) });
  await sleep(100);
  check("servers limited: somebody who only named the server is out, and a second limit doesn't let them back in",
    [one, (await ask(claims.token, "/api/plex/library")).status, w.closed()], [403, 403, null]);
  w.ws.terminate();

  // How long it may run in a server off the list counts from when it is off the list.
  saveSettings({ LIMIT_SERVERS: "off", SERVER_USER_IDS: only({ [OTHER]: MEMBER }) });
  const days = inServer(83, OTHER);
  const w2 = await watch((await arrive(MEMBER, [OTHER], days)).token, MEMBER, days.instanceId);
  backdate(days.instanceId, "opened_at", 100 * HOUR);
  const next = readAccess((n) => ({ LIMIT_SERVERS: "1", ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: only({ [OTHER]: MEMBER }), ANY_SERVER_USER_IDS: MEMBER })[n]);
  check("its server taken off the list after days: it wouldn't end", roomsEndedBy(next), []);
  saveSettings({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: MEMBER });
  await sleep(100);
  check("  and doesn't, its time starting then", [w2.closed(), instanceState(days.instanceId), instanceState(days.instanceId, Date.now() + 73 * HOUR)], [null, "open", "timeout"]);
  saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}` });
  check("  timed out, and the server then allowed: whoever may start it there carries on, with nothing said of the time",
    [instanceState(days.instanceId), w2.closed(), w2.ended()], ["open", null, null]);
  w2.ws.terminate();

  // Personal chats for members, somebody listed as well.
  saveSettings({ ALLOWED_GUILD_IDS: LISTED, ANY_SERVER_USER_IDS: "", PERSONAL_CHATS: "members", PERSONAL_CHAT_USER_IDS: MEMBER });
  const chat = inChat(84);
  await arrive(MEMBER, [LISTED], chat);
  const w3 = await watch((await arrive(GUEST, [], chat)).token, GUEST, chat.instanceId);
  saveSettings({ PERSONAL_CHAT_USER_IDS: "" });
  await sleep(100);
  check("a member taken off the list of people: what they started in a chat goes on, as they are still a member", [w3.closed(), instanceState(chat.instanceId)], [null, "open"]);
  w3.ws.terminate();
  away.length = 0;
  const asked = await arrive(MEMBER, unknown, inChat(85));
  check("Discord not saying which servers a member is in: asked to try again, not to ask for access", [asked.code, away], ["membership-unverified", []]);
  // A server with users of its own: its other members are nobody in a chat either (23 December).
  saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}`, SERVER_USER_IDS: only({ [LISTED]: MEMBER }) });
  check("a server for selected users: only they can start one in a chat, not its other members",
    [(await arrive(MEMBER, [LISTED], inChat(88))).status, (await arrive(GUEST, [LISTED], inChat(89))).code], [200, "user-not-permitted"]);
  check("  a member of a server that is everybody's can", (await arrive(GUEST, [LISTED, OTHER], inChat(90))).status, 200);
  check("  whoever may start it in every server can, as a member", await (async () => {
    saveSettings({ ANY_SERVER_USER_IDS: VIP });
    return [(await arrive(VIP, [LISTED], inChat(91))).status, (await arrive(VIP, ["999999999999999999"], inChat(92))).code];
  })(), [200, "user-not-permitted"]);
  saveSettings({ ANY_SERVER_USER_IDS: "" });
  const lent = inChat(93);
  const w5 = await watch((await arrive(MEMBER, [LISTED], lent)).token, MEMBER, lent.instanceId);
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: VIP }) });
  await sleep(100);
  check("  taken off the server's list: what they started in a chat ends too", [w5.ended()?.code, w5.closed()], ["access-ended", 4403]);
  saveSettings({ ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: `${LISTED}:` });
  check("  a list with nobody on it: nobody in chats, and it says so", (await arrive(MEMBER, [LISTED], inChat(94))).code, "user-not-permitted");
  saveSettings({ LIMIT_SERVERS: "off", SERVER_USER_IDS: "" });
  check("servers not limited: members of the allowed servers are still that, and nobody else",
    [(await arrive(MEMBER, [LISTED], inChat(86))).status, (await arrive(GUEST, [OTHER], inChat(87))).status], [200, 403]);

}

console.log("\n— what somebody kept out is told —");
{
  const told = async (userId: string, guilds: string[] | null, where: ReturnType<typeof inServer> | ReturnType<typeof inChat>) => {
    const r = await arrive(userId, guilds as string[], where);
    return [r.code, r.error];
  };
  saveSettings({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: only({ [LISTED]: MEMBER }), ANY_SERVER_USER_IDS: "", PERSONAL_CHATS: "off", PERSONAL_CHAT_USER_IDS: "" });
  check("the server isn't allowed", await told(GUEST, [OTHER], inServer(100, OTHER)),
    ["guild-not-permitted", "This Discord server is not authorized to use this activity. Please contact the owner to request access."]);
  check("the server is, and they aren't on its list", await told(GUEST, [LISTED], inServer(101, LISTED)),
    ["user-not-permitted", "You are not on this server's list of users who can start this activity. You can join once an authorized user starts it, or contact the owner to request access."]);
  check("personal chats are off", await told(GUEST, [LISTED], inChat(102)),
    ["dm-not-permitted", "This activity is not available in direct messages or group calls. Please start it from an authorized Discord server."]);
  check("Discord doesn't show them in the server", await told(GUEST, [OTHER], inServer(103, LISTED)),
    ["membership-unverified", "Discord could not confirm that you are in this server. Please close the activity and start it again."]);
  check("Discord didn't say which servers they are in", await told(GUEST, null, inServer(104, LISTED)),
    ["membership-unverified", "Discord could not confirm which servers you belong to. Please close the activity and start it again."]);
  const over = inServer(105, LISTED);
  await arrive(MEMBER, [LISTED], over);
  endEmptyInstances(Date.now() + EMPTY_FOR_MS + 1_000);
  check("it ended when everybody left", await told(GUEST, [LISTED], over),
    ["session-ended", "This session ended after everyone left. You can join again once an authorized user restarts it."]);
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: "" }) });
  check("the server is allowed, and nobody is on its list", await told(MEMBER, [LISTED], inServer(106, LISTED)),
    ["user-not-permitted", "No users are authorized to start this activity in this server yet. Please contact the owner to request access."]);
  check("  nor is anything said of joining one that ended there", (await told(GUEST, [LISTED], over))[0], "user-not-permitted");
  saveSettings({ ANY_SERVER_USER_IDS: VIP });
  check("the server isn't allowed, and somebody may start it there", await told(GUEST, [OTHER], inServer(107, OTHER)),
    ["guild-not-permitted", "This Discord server is not authorized to use this activity. You can join once an authorized user starts it, or contact the owner to request access."]);
  saveSettings({ PERSONAL_CHATS: "users", PERSONAL_CHAT_USER_IDS: VIP });
  check("a personal chat, for selected users", await told(GUEST, [LISTED], inChat(108)),
    ["user-not-permitted", "You are not on the list of users who can start this activity in personal chats. You can join once an authorized user starts it."]);
  const chat = inChat(109);
  await arrive(VIP, [], chat);
  const w = await watch((await arrive(GUEST, [], chat)).token, GUEST, chat.instanceId);
  saveSettings({ PERSONAL_CHAT_USER_IDS: "" });
  await sleep(100);
  check("  whoever started it taken off the list while they watch", [w.ended()?.code, w.ended()?.message],
    ["access-ended", "The user who started this session no longer has access in personal chats. Please contact the owner to request access."]);
  check("  nobody listed", await told(GUEST, [LISTED], inChat(110)),
    ["user-not-permitted", "No users are authorized to start this activity in personal chats yet. Please start it from an authorized Discord server."]);
  const lists = process.env.SERVER_USER_IDS ?? "";
  saveSettings({ PERSONAL_CHATS: "members", SERVER_USER_IDS: "" });
  check("a personal chat, for members of the allowed servers", await told(GUEST, [OTHER], inChat(111)),
    ["user-not-permitted", "Only members of an authorized Discord server can start this activity in personal chats. You can join once one of them starts it."]);
  saveSettings({ SERVER_USER_IDS: only({ [LISTED]: MEMBER }) });
  check("  one of them with users of its own: the ones who may start it there", (await told(GUEST, [LISTED], inChat(121)))[1],
    "Only users who can start this activity in an authorized Discord server can start it in personal chats. You can join once one of them starts it.");
  const members = inChat(112);
  const w2 = await watch((await arrive(MEMBER, [LISTED], members)).token, MEMBER, members.instanceId);
  saveSettings({ PERSONAL_CHATS: "off", SERVER_USER_IDS: lists });
  await sleep(100);
  check("  turned off while they watch", w2.ended()?.message, "This activity is no longer available in personal chats. Please start it from an authorized Discord server.");
  const away_ = inServer(113, OTHER);
  await arrive(VIP, [OTHER], away_);
  const w3 = await watch((await arrive(GUEST, [OTHER], away_)).token, GUEST, away_.instanceId);
  saveSettings({ ANY_SERVER_USER_IDS: MEMBER });
  await sleep(100);
  check("in a server that never was allowed, whoever started it taken off the list: said of them, not of the server", w3.ended()?.message,
    "The user who started this session no longer has access in this server. An authorized user must start it again.");
  check("  the same to somebody who comes back to it", (await told(GUEST, [OTHER], away_))[1], "The user who started this session no longer has access in this server. An authorized user must start it again.");
  saveSettings({ ANY_SERVER_USER_IDS: `${MEMBER},${VIP}` });
  check("  and once they are on it again, only how they can join", (await told(GUEST, [OTHER], away_))[0], "guild-not-permitted");
  // A server taken off the list while they watch.
  saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}`, SERVER_USER_IDS: only({ [OTHER]: MEMBER }), ANY_SERVER_USER_IDS: "" });
  const off = inServer(115, OTHER);
  const w4 = await watch((await arrive(MEMBER, [OTHER], off)).token, MEMBER, off.instanceId);
  saveSettings({ ALLOWED_GUILD_IDS: LISTED });
  await sleep(100);
  check("the server taken off the list while they watch", w4.ended()?.message, "This Discord server no longer has access to this activity. Please contact the owner to request access.");

  // Servers selected for some users: the server isn't said to be closed, and they aren't told only that another isn't one of theirs.
  saveSettings({ SERVER_USER_IDS: "", USER_SERVER_IDS: only({ [VIP]: OTHER }) });
  check("the server isn't allowed, and was selected for somebody", await told(GUEST, [OTHER], inServer(130, OTHER)),
    ["user-not-permitted", "Only selected users can start this activity in this server. You can join once one of them starts it, or contact the owner to request access."]);
  check("  that somebody, in a server that wasn't", await told(VIP, [THIRD], inServer(131, THIRD)),
    ["user-not-permitted", "Your access to this activity does not include this server. Please start it in a server where you have access, or contact the owner."]);
  check("  anybody else there", (await told(GUEST, [THIRD], inServer(131, THIRD)))[1], "This Discord server is not authorized to use this activity. Please contact the owner to request access.");
  saveSettings({ ANY_SERVER_USER_IDS: MEMBER });
  check("  where somebody else may start it, that they can join", (await told(VIP, [THIRD], inServer(131, THIRD)))[1],
    "Your access to this activity does not include this server. You can join once an authorized user starts it, or contact the owner to request access.");
  const selected = inServer(132, OTHER);
  await arrive(VIP, [OTHER], selected);
  const w7 = await watch((await arrive(GUEST, [OTHER], selected)).token, GUEST, selected.instanceId);
  saveSettings({ ANY_SERVER_USER_IDS: "", USER_SERVER_IDS: "" });
  await sleep(100);
  check("  the server taken from whoever started it, while they watch", w7.ended()?.message, "The user who started this session no longer has access in this server. Please contact the owner to request access.");
  saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}`, USER_SERVER_IDS: only({ [VIP]: OTHER }) });
  const openThere = inServer(133, OTHER);
  const w8 = await watch((await arrive(GUEST, [OTHER], openThere)).token, GUEST, openThere.instanceId);
  saveSettings({ ALLOWED_GUILD_IDS: LISTED });
  await sleep(100);
  check("  the server taken off the list while they watch, and selected users keep it", [w8.ended()?.code, w8.ended()?.message],
    ["access-ended", "Access to this activity in this server is now limited to selected users. An authorized user must start it again."]);
  for (const x of [w7, w8]) x.ws.terminate();
  saveSettings({ USER_SERVER_IDS: "" });

  // Members and people on the list, both.
  saveSettings({ PERSONAL_CHATS: "members", PERSONAL_CHAT_USER_IDS: VIP });
  check("a personal chat for members and selected users: both are said", (await told(GUEST, [OTHER], inChat(116)))[1],
    "Only members of an authorized Discord server and selected users can start this activity in personal chats. You can join once one of them starts it.");
  saveSettings({ PERSONAL_CHATS: "everyone" });
  const everybodys = inChat(117);
  const w5 = await watch((await arrive(GUEST, [OTHER], everybodys)).token, GUEST, everybodys.instanceId);
  saveSettings({ PERSONAL_CHATS: "members", PERSONAL_CHAT_USER_IDS: "" });
  await sleep(100);
  check("  everybody's until now", w5.ended()?.message, "Access to this activity in personal chats is now limited to members of authorized Discord servers. An authorized user must start it again.");

  // How one ended is nothing to do with it once anybody may use it again.
  saveSettings({ ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: "", ANY_SERVER_USER_IDS: VIP, PERSONAL_CHATS: "off" });
  const long_ = inServer(118, OTHER);
  await arrive(VIP, [OTHER], long_);
  backdate(long_.instanceId, "opened_at", 100 * HOUR);
  check("timed out in a server that isn't allowed", (await told(GUEST, [OTHER], long_))[0], "session-timed-out");
  saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}` });
  const w6 = await watch((await arrive(GUEST, [OTHER], long_)).token, GUEST, long_.instanceId);
  saveSettings({ SERVER_USER_IDS: only({ [OTHER]: MEMBER }) });
  await sleep(100);
  check("  the server allowed since, used, and then limited: told of the limit, not that everyone had left", w6.ended()?.message,
    "Access to this activity in this server is now limited to selected users. An authorized user must start it again.");
  saveSettings({ ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: only({ [LISTED]: MEMBER }), ANY_SERVER_USER_IDS: "" });

  // On the list, and Discord not showing them there: that is what keeps them out.
  check("a user on the list whom Discord doesn't show in the server isn't told they aren't on it", (await told(MEMBER, [OTHER], inServer(119, LISTED)))[0], "membership-unverified");
  saveSettings({ PERSONAL_CHATS: "users", PERSONAL_CHAT_USER_IDS: MEMBER });
  const misplaced = await ask(createSession(MEMBER, []), "/api/register", { instanceId: inServer(120, OTHER).instanceId, guildId: null, channelId: null, userId: MEMBER });
  check("  nor in a personal chat", [misplaced.code, misplaced.error], ["membership-unverified", "Discord could not confirm that you are in this chat. Please close the activity and start it again."]);
  saveSettings({ PERSONAL_CHATS: "off" });
  for (const x of [w4, w5, w6]) x.ws.terminate();
  saveSettings({ LIMIT_SERVERS: "off" });
  check("servers not limited: nobody is sent to an authorized one", (await told(GUEST, [OTHER], inChat(114)))[1], "This activity is not available in direct messages or group calls. Please start it from a Discord server.");
  for (const x of [w, w2, w3]) x.ws.terminate();
}

console.log("\n— every way the limits can stand —");
{
  const rows: string[] = [];
  for (const servers of ["0", "1"]) for (const users of ["", only({ [LISTED]: MEMBER })]) for (const chats of ["off", "everyone", "members", "users"]) {
    const a = readAccess((n) => ({ LIMIT_SERVERS: servers, ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: users,
      ANY_SERVER_USER_IDS: VIP, PERSONAL_CHATS: chats, PERSONAL_CHAT_USER_IDS: FRIEND })[n]);
    const who = (guild: string | null) => ([["member", MEMBER, [LISTED]], ["vip", VIP, [OTHER]], ["friend", FRIEND, [OTHER]], ["guest", GUEST, [LISTED]]] as const)
      .filter(([, id, inThem]) => mayOpen(id, guild, inThem, a)).map(([name]) => name).join(" ") || "nobody";
    rows.push(`${servers}${users ? 1 : 0} ${chats}: ${who(LISTED)} | ${who(OTHER)} | ${who(null)}`);
  }
  const all = "member vip friend guest";
  check("in the allowed server, limited to its users or not | in another | in a personal chat", rows, [
    `00 off: ${all} | ${all} | nobody`, `00 everyone: ${all} | ${all} | ${all}`, `00 members: ${all} | ${all} | member friend guest`, `00 users: ${all} | ${all} | friend`,
    `01 off: member vip | ${all} | nobody`, `01 everyone: member vip | ${all} | ${all}`, `01 members: member vip | ${all} | member friend`, `01 users: member vip | ${all} | friend`,
    `10 off: ${all} | vip | nobody`, `10 everyone: ${all} | vip | ${all}`, `10 members: ${all} | vip | member friend guest`, `10 users: ${all} | vip | friend`,
    `11 off: member vip | vip | nobody`, `11 everyone: member vip | vip | ${all}`, `11 members: member vip | vip | member friend`, `11 users: member vip | vip | friend`,
  ]);
}

console.log("\n— somebody allowed in some servers besides —");
{
  // Whatever stands, giving one person a server adds them there, and changes nothing for anybody else, anywhere.
  const changed: string[] = [];
  for (const servers of ["0", "1"]) for (const users of ["", only({ [LISTED]: MEMBER }), only({ [LISTED]: "" })]) for (const vip of ["", VIP]) for (const chats of ["off", "everyone", "members", "users"]) {
    const v: Record<string, string> = { LIMIT_SERVERS: servers, ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: users, ANY_SERVER_USER_IDS: vip, PERSONAL_CHATS: chats, PERSONAL_CHAT_USER_IDS: MEMBER };
    const [was, now] = [readAccess((n) => v[n]), readAccess((n) => ({ ...v, USER_SERVER_IDS: `${FRIEND}:${OTHER},${LISTED}` })[n])];
    for (const who of [VIP, MEMBER, GUEST, FRIEND]) for (const where of [LISTED, OTHER, THIRD, null]) {
      const [before, after] = [!!mayOpen(who, where, [LISTED], was), !!mayOpen(who, where, [LISTED], now)];
      // As a member who may start it in the allowed server, they may in a personal chat that goes by it.
      const given = who === FRIEND && (where === OTHER || where === LISTED || (where === null && chats === "members"));
      if (after !== (before || given)) changed.push(`${JSON.stringify(v)} ${who} ${where}: ${before} to ${after}`);
    }
  }
  check("they may there, and nobody loses or gains anything else", changed.slice(0, 3), []);

  saveSettings({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: "", ANY_SERVER_USER_IDS: "", USER_SERVER_IDS: `${FRIEND}:${OTHER}`, PERSONAL_CHATS: "off" });
  const may = async (who: string, where: string, n: number) => (await arrive(who, [LISTED, OTHER, THIRD], inServer(n, where))).status;
  check("starting it: in the server they were given, not in another that isn't allowed, and nobody else in theirs",
    [await may(FRIEND, OTHER, 200), await may(FRIEND, THIRD, 201), await may(GUEST, OTHER, 202)], [200, 403, 403]);
  check("  and joining what they started is open to the others there", await may(GUEST, OTHER, 200), 200);
  saveSettings({ USER_SERVER_IDS: "" });
}

console.log("\n— turned away at sign-in, and where from —");
{
  // Servers only: nothing can be open anywhere else, so it ends at sign-in.
  saveSettings({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: LISTED, SERVER_USER_IDS: "", ANY_SERVER_USER_IDS: "", PERSONAL_CHATS: "off" });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://discord.com/")) return real(input, init);
    return Response.json(url.endsWith("/token") ? { access_token: "made-up" } : url.endsWith("/guilds") ? [{ id: OTHER, name: "Other" }] : { id: GUEST, username: "sam" });
  }) as typeof fetch;
  let said: string | null = null;
  let words: string | null = null;
  const signIn = async (from: object) => {
    away.length = 0;
    const res = await real(`${origin}/api/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "x", ...from }) });
    const body = (await res.json()) as { code?: string; error?: string };
    [said, words] = [body.code ?? null, body.error ?? null];
    return [res.status, away.map(([, where]) => where ?? (where === null ? "personal chat" : "not known"))];
  };
  check("in a server Discord says they are in", await signIn(inServer(40, OTHER)), [403, [OTHER]]);
  check("  not one they only say they are", await signIn(inServer(41, "555555555555555555")), [403, ["not known"]]);
  check("  in a personal chat, and told so", [await signIn(inChat(42)), said], [[403, ["personal chat"]], "dm-not-permitted"]);
  check("  a page from before it said where: told about the servers they are in, not this one", [await signIn({}), words],
    [[403, ["not known"]], "You are not a member of a Discord server that is authorized to use this activity. Please contact the owner to request access."]);
  globalThis.fetch = real;
}

for (const w of [w1, w2, w3, w4, w5]) w.ws.terminate();
closeWebSocketServer();
server.close();
closeInstanceDb();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
