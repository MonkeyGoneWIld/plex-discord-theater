/**
 * Whether the bot was added to a Discord server or is only used there, and
 * since when (25 December): what Discord's answers mean, and what happened in
 * a server before and after it was added. Discord is stood in for, answering
 * as it was seen to: an empty list of commands where the application was
 * added, "Missing Access" (50001) for any other server.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "server-installs-"));
process.env.THUMB_CACHE_DIR = dir;
process.env.LOG_TO_FILE = "0";
process.env.DISCORD_PROXY_AUTH = "";
Object.assign(process.env, { DISCORD_CLIENT_ID: "999999999999999999", DISCORD_CLIENT_SECRET: "a-secret" });
delete process.env.DISCORD_BOT_TOKEN;

const { askAdded, listServers } = await import("../src/services/server-installs.js");
const { saveSettings } = await import("../src/services/settings-store.js");
const { Recorder } = await import("../src/admin/recorder.js");
const { exportFile } = await import("../src/admin/export.js");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const settle = () => new Promise((r) => setTimeout(r, 20));

const [HERE, THERE, NEW] = ["111111111111111111", "222222222222222222", "333333333333333333"];
const JOINED = Date.UTC(2026, 10, 3, 12);
const asked: string[] = [];
let answer = (_path: string, _auth: string): [number, unknown] => [500, {}];
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const at = new URL(String(url instanceof Request ? url.url : url)).pathname.replace("/api/v10", "");
  asked.push(at);
  const [status, body] = answer(at, new Headers(init?.headers).get("authorization") ?? "");
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

console.log("— what Discord says —");
{
  const discord = (p: string, auth: string): [number, unknown] =>
    p === "/oauth2/token" ? [200, { access_token: "app-token", expires_in: 604_800, scope: "applications.commands.update" }]
      : p === "/users/@me" ? [200, { id: "777" }]
        : p === `/guilds/${HERE}/members/777` ? [200, { joined_at: new Date(JOINED).toISOString() }]
          : auth !== "Bearer app-token" ? [401, { code: 0 }]
            : p.includes(HERE) ? [200, []] : p.includes(NEW) ? [404, { code: 10004, message: "Unknown Guild" }] : [403, { code: 50001, message: "Missing Access" }];
  answer = discord;
  check("one it was added to, one it wasn't, and one Discord says something else of: only what is certain is said", [await askAdded(HERE), await askAdded(THERE), await askAdded(NEW)],
    [{ added: true, at: null }, { added: false, at: null }, null]);
  check("  its own token is asked for once", asked.filter((p) => p === "/oauth2/token").length, 1);
  saveSettings({ DISCORD_BOT_TOKEN: "bot-token" });
  check("with a bot token, Discord says since when too", [await askAdded(HERE), await askAdded(THERE)], [{ added: true, at: JOINED }, { added: false, at: null }]);
  const all = Array.from({ length: 201 }, (_, i) => ({ id: String(100000000000000000n + BigInt(i)), name: `Server ${i}`, approximate_member_count: i }));
  answer = (p, auth) => (p === "/users/@me/guilds" && auth === "Bot bot-token" ? [200, asked.filter((x) => x === p).length === 1 ? all.slice(0, 200) : all.slice(200)] : discord(p, auth));
  const listed = await listServers();
  check("  and lists every server it is in, a page at a time", [listed?.length, listed?.[200]], [201, { id: "100000000000000200", name: "Server 200", members: 200 }]);
  answer = () => [401, { code: 0 }];
  check("  a token it no longer takes: nothing is said, rather than none", await listServers(), null);
  answer = (p, auth) => (p.endsWith("/commands") ? [429, { retry_after: 60 }] : discord(p, auth));
  const before = asked.length;
  check("told to wait: nothing is said, and Discord isn't asked again until then", [await askAdded(HERE), asked.length - before, await askAdded(HERE), asked.length - before], [null, 1, null, 1]);
}

console.log("\n— before and after —");
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 18);
let now = T0;
const added = new Map<string, { added: boolean; at: number | null } | null>();
const looks: string[] = [];
/** What Discord lists, with a bot token; null without. */
let list: Array<{ id: string; name: string; members: number | null }> | null = null;
const rooms: Array<Record<string, unknown>> = [];
const file = path.join(dir, "admin.sqlite");
const recorder = new Recorder({
  dbPath: file, now: () => now, system: () => null, source: () => ({ at: now, totals: {}, rooms } as never), instances: () => new Map(),
  askAdded: async (g) => { looks.push(g); return added.get(g) ?? null; }, listServers: async () => list,
});
/** Somebody opens it in a server, and comes in. */
const opens = async (user: string, guildId: string | null, room: string, at = now) => {
  const e = { via: "signed" as const, visitId: `${room}-${user}-${at}`, userId: user, username: `user${user}`, guildId, channelId: "444", roomId: room, status: 200, code: null, message: null, ip: null, country: null, agent: null, path: null };
  recorder.visit({ ...e, at, step: "page", guildId: undefined as never, roomId: null });
  recorder.visit({ ...e, at: at + 2_000, step: "join" });
  await settle();
};
/** Something was watched there, as the recorder keeps it. */
const plays = (guildId: string | null, room: string, at: number) => {
  const db = new Database(file);
  db.prepare("INSERT INTO plays (room_id, rating_key, title, guild_id, channel_id, started_at, updated_at, ended_at) VALUES (?, '1', 'A film', ?, '444', ?, ?, ?)").run(room, guildId, at, at + HOUR, at + HOUR);
  db.close();
};
const said = () => recorder.visitList({ limit: 50 }).map((v) => recorder.botAdded(v.guildId, v.at));

added.set(HERE, { added: false, at: null });
await opens("1", HERE, "a");
plays(HERE, "a", now + 60_000);
check("used where it wasn't added: said of the visit that found it so, as of when it was opened", said(), [false]);
await opens("2", null, "chat");
check("  a personal chat isn't asked about, and says nothing", [looks, said()], [[HERE], [null, false]]);

now = T0 + 5 * HOUR;
added.set(HERE, { added: true, at: null });
await opens("1", HERE, "b");
plays(HERE, "b", now + 60_000);
check("added since: what came before stays as it was", said(), [true, null, false]);
check("  the sessions too, by when they started", recorder.history({}).map((p) => recorder.botAdded(p.guildId, p.startedAt)), [true, false]);
check("  either can be asked for, and a personal chat is neither", ["yes", "no", "unknown", "yes,no", undefined].map((v) => [recorder.visitList({ added: v }).length, recorder.historyCount({ added: v })]), [[1, 1], [1, 1], [0, 0], [2, 2], [3, 2]]);
now += HOUR;
await opens("2", HERE, "b");
check("  no change is written twice", recorder.placeNames().installs[HERE]!.map(([at, is, since]) => [(at - T0) / HOUR, is, since === null ? null : (since - T0) / HOUR]), [[0, 0, null], [5, 1, 0]]);
added.set(HERE, { added: false, at: null });
now += HOUR;
await opens("2", HERE, "c");
added.set(HERE, null);
now += HOUR;
await opens("2", HERE, "d");
check("removed again: known, and Discord not answering changes nothing", [recorder.botAdded(HERE, now), recorder.placeNames().installs[HERE]!.length], [false, 3]);
{
  const installs = recorder.places().find((g) => g.guildId === HERE);
  // Places come from launches and joins of the history; here there are sessions of it alone.
  check("the server's page: each time with it and without, newest first, and what there was in each", installs!.installs.map((p) => [p.added, p.from && (p.from - T0) / HOUR, p.to && (p.to - T0) / HOUR, p.visits, p.sessions]),
    [[false, 7, null, 2, 0], [true, 5, 7, 2, 1], [false, 0, 5, 1, 1]]);
}

console.log("\n— from before it was recorded —");
plays(THERE, "old", T0 - 24 * HOUR);
added.set(THERE, { added: true, at: null });
await opens("3", THERE, "e");
check("added when first looked at: since when isn't known, and what is older says so", [recorder.botAdded(THERE, now), recorder.botAdded(THERE, T0 - 24 * HOUR)], [true, null]);
check("  its page has them apart", recorder.places().find((g) => g.guildId === THERE)!.installs.map((p) => [p.added, p.since, p.visits, p.sessions]), [[true, null, 1, 0], [null, null, 0, 1]]);
check("  and they can be asked for", recorder.historyCount({ added: "unknown" }), 1);
now += HOUR;
added.set(THERE, { added: true, at: T0 - 12 * HOUR });
await opens("3", THERE, "f");
check("a bot token entered later: Discord says since when, and what is older is before it", [recorder.botAdded(THERE, T0 - 24 * HOUR), recorder.botAdded(THERE, T0 - 11 * HOUR), recorder.placeNames().installs[THERE]!.length], [false, true, 2]);
added.set(NEW, { added: true, at: T0 - 48 * HOUR });
await opens("4", NEW, "g");
check("  one first looked at with it: the same", recorder.placeNames().installs[NEW], [[0, 0, null], [T0 - 48 * HOUR, 1, T0 - 48 * HOUR]]);

console.log("\n— every server it is added to, for the list on the page —");
check("without a bot token: the ones somebody has opened it in and it is added to", [recorder.addedServers().complete, recorder.addedServers().servers.map((s) => [s.guildId, s.members]).sort()], [false, [[THERE, null], [NEW, null]]]);
{
  const QUIET = "555555555555555555";
  list = [{ id: THERE, name: "There", members: 12 }, { id: QUIET, name: "Quiet", members: 3 }];
  // As every ten minutes, with nobody having opened anything there.
  await (recorder as unknown as { installs: { listed(): Promise<void> } }).installs.listed();
  const { complete, servers } = recorder.addedServers();
  const quiet = servers.find((s) => s.guildId === QUIET);
  check("with one: those nobody has used as well, by name", [complete, quiet, recorder.guildName(QUIET)], [true, { guildId: QUIET, members: 3, from: now, since: null }, "Quiet"]);
  check("  and how many people are in each", servers.find((s) => s.guildId === THERE)?.members, 12);
}

console.log("\n— as a file —");
const text = async (kind: "history" | "visits") => { let s = ""; for await (const part of exportFile(recorder, kind, "csv", null)) s += part; return s.trim().split("\r\n").map((l) => l.split(",").at(-1)); };
check("the exported lists have it in a column of its own", [await text("history"), (await text("visits")).slice(0, 3)], [["bot_added", "no", "yes", "no"], ["bot_added", "yes", "yes"]]);

const before = looks.length;
recorder.close();
await settle();
check("closed: nothing more is looked at", looks.length, before);

try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows: other databases in it are still open */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
