/**
 * The summary over the access settings says what the server would do
 * (packages/server/src/services/guild-access.ts): for every way the limits can
 * stand, somebody is named where somebody may start the activity, and
 * "Nobody" where nobody may. And which settings the page shows for it.
 */
import { applies, whoCanStart, withChoices } from "../admin/who";
import type { SettingField } from "../admin/types";
import { mayOpen, openToAll, readAccess } from "../../server/src/services/guild-access";
import { changeHours, changeRules, hoursText, hoursWrong, readHours, readRules, rulesText } from "../admin/rules";
import { SETTINGS, serverUserLists, serverUsersText, shownSetting } from "../../server/src/services/settings-schema";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}
const [HERE, OTHER] = ["111111111111111111", "222222222222222222"];
const [A, B, C] = ["500000000000000001", "500000000000000002", "500000000000000003"];
const given = (v: Record<string, string>) => (n: string) => v[n] ?? "";
const names: Record<string, string> = { [HERE]: "Film Club", [OTHER]: "Late Shows", "333333333333333333": "Third" };
const text = (v: Record<string, string>) => whoCanStart(given(v), (id) => names[id] ?? null).map((r) => `${r.where}: ${r.who}${r.fix ? ` (${r.fix})` : ""}`);

check("nothing limited", text({ LIMIT_SERVERS: "off", PERSONAL_CHATS: "everyone", ALLOWED_GUILD_IDS: HERE }),
  ["Any Discord server: Everyone in the server", "Personal chats: Everyone"]);
check("servers limited, one person in every server", text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: `${HERE},${OTHER}`, ANY_SERVER_USER_IDS: A, PERSONAL_CHATS: "members", PERSONAL_CHAT_USER_IDS: A }),
  ["Film Club and Late Shows: Everyone in the server", "All other servers: 1 user, for up to 72 hours at a time", "Personal chats: Members of the allowed servers, and 1 user, for up to 24 hours at a time once others join"]);
check("each server on its own: one everybody's, one its users', somebody on two lists counted once",
  text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: `${HERE},${OTHER}`, SERVER_USER_IDS: `${OTHER}:${A},${B}`, ANY_SERVER_USER_IDS: A, PERSONAL_CHATS: "off", ALLOWED_USER_SESSION_HOURS: "1" }),
  ["Film Club: Everyone in the server", "Late Shows: 2 users", "All other servers: 1 user, for up to 1 hour at a time", "Personal chats: No one"]);
check("one limited, with every server allowed", text({ LIMIT_SERVERS: "off", SERVER_USER_IDS: `${OTHER}:${B}`, PERSONAL_CHATS: "everyone" }),
  ["Late Shows: 1 user", "All other Discord servers: Everyone in the server", "Personal chats: Everyone"]);
check("limits with empty lists: no one, and what to do about it", text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: HERE, SERVER_USER_IDS: `${HERE}:`, PERSONAL_CHATS: "users" }),
  ["Film Club: No one (Add a user to its list, or select Everyone.)", "All other servers: No one", "Personal chats: No one (Add a user to the personal chats list.)"]);
check("  a server limited to nobody while every server is allowed: there is no Everyone to select", text({ LIMIT_SERVERS: "off", SERVER_USER_IDS: `${OTHER}:`, PERSONAL_CHATS: "everyone" })[0], "Late Shows: No one (Add a user to its list, or remove the restriction.)");
check("only certain people, wherever they are: said as that, with nothing to put right", text({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: `${A},${B}`, PERSONAL_CHATS: "off" }),
  ["Any Discord server: 2 users, for up to 72 hours at a time", "Personal chats: No one"]);
check("somebody with a server of their own besides: named, and nobody else's",
  text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: HERE, USER_SERVER_IDS: `${A}:${OTHER}`, PERSONAL_CHATS: "off" }),
  ["Film Club: Everyone in the server", "Late Shows: 1 user, for up to 72 hours at a time", "All other servers: No one", "Personal chats: No one"]);
check("  in a server limited to others, counted with them", text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: HERE, SERVER_USER_IDS: `${HERE}:${B}`, USER_SERVER_IDS: `${A}:${HERE}`, PERSONAL_CHATS: "off" })[0], "Film Club: 2 users");
check("  no server allowed", text({ LIMIT_SERVERS: "on", PERSONAL_CHATS: "off" })[0], "Allowed servers: No one (Add a server, or disable the restriction by server.)");
check("  a server's users stay unsaid while it isn't an allowed one", text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: HERE, SERVER_USER_IDS: `${OTHER}:${A}`, PERSONAL_CHATS: "off" }),
  ["Film Club: Everyone in the server", "All other servers: No one", "Personal chats: No one"]);

const membersOf = (lists: string, more: Record<string, string> = {}) => text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: `${HERE},${OTHER}`, SERVER_USER_IDS: lists, PERSONAL_CHATS: "members", ...more }).at(-1);
check("personal chats for members, of a server with users of its own: only those who can start it there", [membersOf(`${HERE}:${A}`), membersOf(`${HERE}:;${OTHER}:`), membersOf(`${HERE}:;${OTHER}:`, { ANY_SERVER_USER_IDS: A })],
  ["Personal chats: Members of the allowed servers who can start it there, for up to 24 hours at a time once others join", "Personal chats: No one (Add a user to a server's list, or change the personal chat access.)", "Personal chats: Members of the allowed servers who can start it there, for up to 24 hours at a time once others join"]);

let wrong: string[] = [];
let ways = 0;
const THIRD = "333333333333333333";
for (const servers of ["on", "off"]) for (const guilds of ["", HERE, `${HERE},${OTHER}`]) for (const lists of ["", `${HERE}:`, `${HERE}:${B}`, `${HERE}:;${OTHER}:${B}`]) for (const every of ["", A]) for (const besides of ["", `${B}:`, `${B}:${OTHER}`, `${C}:${HERE},${THIRD}`])
  for (const chats of ["off", "everyone", "members", "users"]) for (const inChats of ["", C]) {
    const v = { LIMIT_SERVERS: servers, ALLOWED_GUILD_IDS: guilds, SERVER_USER_IDS: lists, ANY_SERVER_USER_IDS: every, USER_SERVER_IDS: besides, PERSONAL_CHATS: chats, PERSONAL_CHAT_USER_IDS: inChats };
    const access = readAccess((n) => (v as Record<string, string>)[n]);
    const said = whoCanStart(given(v), (id) => names[id] ?? null);
    const all = (guild: string | null) => openToAll(guild, access);
    const may = (guild: string | null) => all(guild) || [A, B, C].some((id) => mayOpen(id, guild, guilds.split(",").filter(Boolean), access));
    // What the summary says of each server: by its name where it is named, or as one of the others.
    const rowOf = (server: string) => said.find((r) => r.where.split(" and ").includes(names[server]!)) ?? said.find((r) => r.place === "other") ?? said.find((r) => r.place === "open" && /other|Any/.test(r.where))!;
    for (const server of [HERE, OTHER, THIRD]) {
      ways++;
      const row = rowOf(server);
      const is = all(server) ? "everyone" : may(server) ? "some" : "no one";
      const says = /^Everyone/.test(row.who) ? "everyone" : /^No one/.test(row.who) ? "no one" : "some";
      if (is !== says) wrong.push(`${JSON.stringify(v)} ${server}: ${says}, is ${is}`);
    }
    ways++;
    if (/^No one/.test(said.at(-1)!.who) === may(null)) wrong.push(`${JSON.stringify(v)} chats: ${said.at(-1)!.who}`);
  }
check(`the same as the server decides, in ${ways} cases`, wrong.slice(0, 3), []);

// The page's own reading of the servers' lists comes to the same as the server's.
{
  const value = `${HERE}:${A},${B};${OTHER}:`;
  check("the servers' lists: read and written as the server does", [rulesText(readRules(value)), serverUsersText(serverUserLists(value))], [value, value]);
  check("  added to one, taken off another, one opened, one never limited", rulesText(changeRules(readRules(value), { [HERE]: { add: [C, A], remove: [B] }, [OTHER]: { limit: false }, [THIRD]: { remove: [A] } })), `${HERE}:${A},${C}`);
  check("  the same text in whichever order they were added", [rulesText(readRules(`${OTHER}:;${HERE}:${A}`)), serverUsersText(serverUserLists(`${OTHER}:;${HERE}:${A}`))], [`${HERE}:${A};${OTHER}:`, `${HERE}:${A};${OTHER}:`]);
}

const fields = SETTINGS.map((s) => ({ ...s, value: shownSetting(s, "") })) as unknown as SettingField[];
const shown = (v: Record<string, string>) => {
  const valueOf = (n: string) => v[n] ?? fields.find((s) => s.name === n)?.value ?? "";
  return fields.filter((s) => s.group === "access" && s.section !== "Host and security" && applies(s, (n) => fields.find((x) => x.name === n), valueOf)).map((s) => s.name);
};
const access = (v: Record<string, string>) => shown(v).filter((n) => /^(LIMIT|ALLOWED|SERVER|ANY|USER|PERSONAL)/.test(n));
check("with nothing limited, only what limits is shown", access({}), ["LIMIT_SERVERS", "SERVER_USER_IDS", "PERSONAL_CHATS"]);
check("  the limit brings its list; the time limit comes with somebody it is for, and goes with the limit",
  [access({ LIMIT_SERVERS: "on" }), access({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: A }).includes("ALLOWED_USER_SESSION_HOURS"), access({ ANY_SERVER_USER_IDS: A }).includes("ALLOWED_USER_SESSION_HOURS")],
  [["LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "SERVER_USER_IDS", "ANY_SERVER_USER_IDS", "USER_SERVER_IDS", "PERSONAL_CHATS"], true, false]);
check("  with somebody in some servers as well", access({ LIMIT_SERVERS: "on", USER_SERVER_IDS: `${A}:${OTHER}` }).includes("ALLOWED_USER_SESSION_HOURS"), true);
check("  the exceptions come with either; the servers' list stays while personal chats go by it",
  [access({ SERVER_USER_IDS: `${HERE}:` }), access({ PERSONAL_CHATS: "members" })],
  [["LIMIT_SERVERS", "SERVER_USER_IDS", "SERVER_SESSION_HOURS", "ANY_SERVER_USER_IDS", "USER_SERVER_IDS", "PERSONAL_CHATS"], ["LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "SERVER_USER_IDS", "PERSONAL_CHATS", "PERSONAL_CHAT_USER_IDS", "PERSONAL_CHAT_SESSION_HOURS"]]);
check("  personal chats have a limit of their own, where they aren't everybody's", [access({ PERSONAL_CHATS: "users" }), access({ PERSONAL_CHATS: "off" })].map((x) => [x.includes("PERSONAL_CHAT_SESSION_HOURS"), x.includes("ALLOWED_USER_SESSION_HOURS")]), [[true, false], [false, false]]);
const inChats = (hours: string) => text({ PERSONAL_CHATS: "users", PERSONAL_CHAT_USER_IDS: `${A},${B}`, ALLOWED_USER_SESSION_HOURS: "5", PERSONAL_CHAT_SESSION_HOURS: hours }).at(-1);
check("personal chats for selected users: how long, once others are there; or without a limit", [inChats("48"), inChats("off")], ["Personal chats: 2 users, for up to 48 hours at a time once others join", "Personal chats: 2 users"]);
{
  const own = (hours: string, lists = `${HERE}:${A}`) => text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: `${HERE},${OTHER}`, SERVER_USER_IDS: lists, SERVER_SESSION_HOURS: hours, ANY_SERVER_USER_IDS: "", PERSONAL_CHATS: "off" });
  check("a server's own limit is said of it, and there is none until it is given one", [own("")[1], own(`${HERE}:24`)[1], own(`${HERE}:1`)[1]], ["Film Club: 1 user", "Film Club: 1 user, for up to 24 hours at a time", "Film Club: 1 user, for up to 1 hour at a time"]);
  check("  one saved for a server that is everybody's isn't", own(`${OTHER}:24`)[0], "Late Shows: Everyone in the server");
  check("  of several: how many have one", [own(`${HERE}:24`, `${HERE}:${A};${OTHER}:${B}`)[0], own(`${HERE}:24;${OTHER}:6`, `${HERE}:${A};${OTHER}:${B}`)[0]], ["Film Club and Late Shows: The users selected for each server, with a time limit in 1 of them", "Film Club and Late Shows: The users selected for each server, with a time limit in each"]);
  check("users with additional access, without a limit", text({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: A, ALLOWED_USER_SESSION_HOURS: "off", PERSONAL_CHATS: "off" })[0], "Any Discord server: 1 user");
}
{
  const hours = readHours(`${HERE}:24;${OTHER}:6`);
  check("the servers' limits, changed from another page", [hoursText(changeHours(hours, { [HERE]: { hours: 12 } })), hoursText(changeHours(hours, { [HERE]: { hours: null } })), hoursText(changeHours(hours, { [OTHER]: { limit: false } })), hoursText(changeHours(hours, { [HERE]: { add: [A] } }))],
    [`${HERE}:12;${OTHER}:6`, `${OTHER}:6`, `${HERE}:24`, `${HERE}:24;${OTHER}:6`]);
  check("  what isn't a number of hours is said before it is saved", ["", "0", "721", "1.5", "a", "1", "720"].map(hoursWrong), [true, true, true, true, true, false, false]);
}
const chats = fields.find((s) => s.name === "PERSONAL_CHATS")!;
const choices = (v: Record<string, string>) => withChoices(chats, given(v)).choices!.map((c) => c.value);
check("members of the allowed servers can be chosen where servers are limited, and is shown where it was",
  [choices({}).includes("members"), choices({ LIMIT_SERVERS: "on" }).includes("members"), choices({ PERSONAL_CHATS: "members" }).includes("members")], [false, true, true]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
