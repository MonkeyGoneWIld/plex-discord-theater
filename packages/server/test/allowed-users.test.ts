/**
 * The second list, of people (21 December): someone on ALLOWED_USER_IDS may
 * start the activity in any server or personal chat, and whoever is there may
 * then join it and carry on, with them or without, until everyone has left.
 * In a server that isn't on the first list it also ends after 72 hours, and
 * everyone in it is told so. ALLOW_PERSONAL_CHATS lets members of the allowed
 * servers start it in personal chats too. All of it is changed while running.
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
process.env.ALLOWED_USER_IDS = VIP;

const { saveSettings } = await import("../src/services/settings-store.js");
const { default: express } = await import("express");
const { default: discordRoutes, closeInstanceDb, instanceHosts } = await import("../src/routes/discord.js");
const { createSession, requireAuth } = await import("../src/middleware/auth.js");
const { EMPTY_FOR_MS, endEmptyInstances, instanceState, loadOpenInstances } = await import("../src/services/open-instances.js");
const { readAccess } = await import("../src/services/guild-access.js");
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
  return { token, status: r.status, code: r.code, library: (await ask(token, "/api/plex/library")).status };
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
function backdate(instanceId: string, column: "opened_at" | "seen_at", byMs: number, now = Date.now()) {
  const db = new Database(path.join(dir, "open-instances.sqlite"));
  db.prepare(`UPDATE open_instances SET ${column} = ${column} - ? WHERE instance_id = ?`).run(byMs, instanceId);
  db.close();
  loadOpenInstances(now);
}
const HOUR = 3_600_000;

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
check("an allowed user can", [vip.status, vip.library], [200, 200]);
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

console.log("\n— everyone gone —");
backdate(a.instanceId, "seen_at", 0);
check("empty for less than ten minutes: a reload, an update", instanceState(a.instanceId, Date.now() + EMPTY_FOR_MS - 5_000), "open");
check("  for longer: over", instanceState(a.instanceId, Date.now() + EMPTY_FOR_MS + 1_000), "left");
check("  and whoever comes back has no way in", (await arrive(GUEST, [OTHER], a)).code, "guild-not-permitted");
backdate(b.instanceId, "seen_at", 3 * HOUR);
check("time the server was down isn't time everyone was gone", instanceState(b.instanceId), "open");
{
  // Left by everybody, and nobody asked about it again: its next start has another id.
  const gone = inServer(5, OTHER);
  await arrive(VIP, [OTHER], gone);
  endEmptyInstances(Date.now() + EMPTY_FOR_MS + 1_000);
  loadOpenInstances();
  check("one nobody asked about again is over too, and stays so through a restart",
    [instanceState(gone.instanceId), (await arrive(GUEST, [OTHER], gone)).code], ["left", "guild-not-permitted"]);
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
    { encoding: "utf8", env: { ...process.env, THUMB_CACHE_DIR: other, ALLOWED_USER_IDS: MEMBER } });
  check("the user who opened it taken off in compose: over once the server is back",
    [instanceState(theirs.instanceId), text.split("OUT")[1]?.trim()], ["open", "access"]);
  fs.rmSync(other, { recursive: true, force: true });
}

console.log("\n— personal chats —");
const c = inChat(10);
check("off, with a list: a member of an allowed server can't start it there", (await arrive(MEMBER, [LISTED], c)).code, "dm-not-permitted");
check("  an allowed user can, and the other can then join",
  [(await arrive(VIP, [], c)).status, (await arrive(GUEST, [], c)).status], [200, 200]);
backdate(c.instanceId, "opened_at", 100 * HOUR);
check("  with no limit on how long", instanceState(c.instanceId), "open");
saveSettings({ ALLOW_PERSONAL_CHATS: "on" });
const d = inChat(11);
check("on: a member of an allowed server can start it, and their friend join",
  [(await arrive(MEMBER, [LISTED], d)).status, (await arrive(GUEST, [OTHER], d)).status], [200, 200]);
check("  somebody with no access to anything still can't", (await arrive(GUEST, [OTHER], inChat(12))).code, "dm-not-permitted");
const friend = await arrive(FRIEND, [], d);
const w3 = await watch(friend.token, FRIEND, d.instanceId);
saveSettings({ ALLOW_PERSONAL_CHATS: "off" });
await sleep(100);
check("turned off while they watch: it ends there and then", [w3.ended()?.code, w3.closed()], ["dm-not-permitted", 4403]);
check("  the allowed user's carries on", instanceState(c.instanceId), "open");

console.log("\n— the lists, changed while it runs —");
const g = await arrive(GUEST, [OTHER], b);
const w4 = await watch(g.token, GUEST, b.instanceId);
saveSettings({ ALLOWED_GUILD_IDS: `${LISTED},${OTHER}` });
backdate(b.instanceId, "opened_at", 100 * HOUR);
checkRoomsAccess();
await sleep(50);
check("the server is added: no limit on it from then on", [instanceState(b.instanceId), w4.closed()], ["open", null]);
saveSettings({ ALLOWED_GUILD_IDS: LISTED, ALLOWED_USER_IDS: "" });
await sleep(100);
check("it and the user are taken off: what they had open ends", [w4.ended()?.code, w4.closed()], ["guild-not-permitted", 4403]);
check("  and nobody else's", (await ask(m.token, "/api/plex/library")).status, 200);
saveSettings({ ALLOWED_GUILD_IDS: "", ALLOW_PERSONAL_CHATS: "" });
check("both lists empty while access is limited: nobody, rather than everybody", [(await arrive(MEMBER, [LISTED], inServer(18, LISTED))).status, (await arrive(VIP, [LISTED], inChat(19))).status], [403, 403]);
saveSettings({ ACCESS_LISTS: "off", ALLOWED_GUILD_IDS: LISTED });
check("the limit turned off, a list kept: anyone, anywhere", [(await arrive(GUEST, [OTHER], inServer(20, OTHER))).status, (await arrive(GUEST, null as never, inChat(21))).status], [200, 200]);
{
  // While anyone may, nobody asks whether somebody is in the server they name.
  const claims = await arrive(GUEST, [OTHER], inServer(30, LISTED));
  const member = await arrive(MEMBER, [LISTED], inServer(31, LISTED));
  const theirs = inChat(32);
  const strangers = inChat(33);
  const m1 = await watch((await arrive(MEMBER, [LISTED], theirs)).token, MEMBER, theirs.instanceId);
  const s1 = await watch((await arrive(GUEST, [OTHER], strangers)).token, GUEST, strangers.instanceId);
  saveSettings({ ALLOW_PERSONAL_CHATS: "on" });
  const next = readAccess((n) => ({ ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: LISTED, ALLOW_PERSONAL_CHATS: "1" })[n]);
  check("with the limit back on, a chat with a member of an allowed server in it would go on, and one without would end",
    roomsEndedBy(next).filter((r) => r.guildId === null).length, 1);
  saveSettings({ ACCESS_LISTS: "on" });
  await sleep(100);
  check("  and so they do", [m1.closed(), s1.closed()], [null, 4403]);
  check("  a member let in before is still in; somebody who only named the server isn't",
    [(await ask(member.token, "/api/plex/library")).status, (await ask(claims.token, "/api/plex/library")).status], [200, 403]);
  for (const w of [m1, s1]) w.ws.terminate();
  saveSettings({ ACCESS_LISTS: "off" });
}
saveSettings({ ALLOW_PERSONAL_CHATS: "off" });
check("  but for personal chats, when they are turned off", (await arrive(GUEST, [OTHER], inChat(22))).status, 403);
// Registrations are dropped after a day unused; a party going on longer lost
// its own, and whoever reconnected to it was refused.
const p = inServer(23, OTHER);
const long = await arrive(GUEST, [OTHER], p);
const w5 = await watch(long.token, GUEST, p.instanceId);
instanceHosts.get(p.instanceId)!.createdAt -= 25 * HOUR;
checkRoomsAccess();
await arrive(FRIEND, [OTHER], inServer(24, OTHER));
check("a party of more than a day keeps its registration while someone is in it", [instanceHosts.has(p.instanceId), w5.closed()], [true, null]);

console.log("\n— turned away at sign-in, and where from —");
{
  // Servers only: nothing can be open anywhere else, so it ends at sign-in.
  saveSettings({ ACCESS_LISTS: "on", ALLOWED_GUILD_IDS: LISTED, ALLOWED_USER_IDS: "", ALLOW_PERSONAL_CHATS: "off" });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://discord.com/")) return real(input, init);
    return Response.json(url.endsWith("/token") ? { access_token: "made-up" } : url.endsWith("/guilds") ? [{ id: OTHER, name: "Other" }] : { id: GUEST, username: "sam" });
  }) as typeof fetch;
  const signIn = async (from: object) => {
    away.length = 0;
    const res = await real(`${origin}/api/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "x", ...from }) });
    return [res.status, away.map(([, where]) => where ?? (where === null ? "personal chat" : "not known"))];
  };
  check("in a server Discord says they are in", await signIn(inServer(40, OTHER)), [403, [OTHER]]);
  check("  not one they only say they are", await signIn(inServer(41, "555555555555555555")), [403, ["not known"]]);
  check("  in a personal chat", await signIn(inChat(42)), [403, ["personal chat"]]);
  check("  a page from before it said where", await signIn({}), [403, ["not known"]]);
  globalThis.fetch = real;
}

for (const w of [w1, w2, w3, w4, w5]) w.ws.terminate();
closeWebSocketServer();
server.close();
closeInstanceDb();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
