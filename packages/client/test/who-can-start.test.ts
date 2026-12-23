/**
 * The summary over the access settings says what the server would do
 * (packages/server/src/services/guild-access.ts): for every way the limits can
 * stand, somebody is named where somebody may start the activity, and
 * "Nobody" where nobody may. And which settings the page shows for it.
 */
import { applies, whoCanStart, withChoices } from "../admin/who";
import type { SettingField } from "../admin/types";
import { mayOpen, openToAll, readAccess } from "../../server/src/services/guild-access";
import { SETTINGS, shownSetting } from "../../server/src/services/settings-schema";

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
const text = (v: Record<string, string>) => whoCanStart(given(v)).map((r) => `${r.where}: ${r.who}${r.fix ? ` (${r.fix})` : ""}`);

check("nothing limited", text({ LIMIT_SERVERS: "off", LIMIT_USERS: "off", PERSONAL_CHATS: "everyone", ALLOWED_GUILD_IDS: HERE }),
  ["Any Discord server: Everyone in the server", "Personal chats: Everyone"]);
check("servers limited, one person in every server", text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: `${HERE},${OTHER}`, LIMIT_USERS: "off", ANY_SERVER_USER_IDS: A, PERSONAL_CHATS: "members", PERSONAL_CHAT_USER_IDS: A }),
  ["The 2 allowed servers: Everyone in the server", "All other servers: 1 user, for up to 72 hours at a time", "Personal chats: Members of the allowed servers, and 1 user"]);
check("both, somebody on two lists counted once", text({ LIMIT_SERVERS: "on", ALLOWED_GUILD_IDS: HERE, LIMIT_USERS: "on", ALLOWED_USER_IDS: `${A},${B}`, ANY_SERVER_USER_IDS: A, PERSONAL_CHATS: "off", ALLOWED_USER_SESSION_HOURS: "1" }),
  ["The allowed server: 2 users", "All other servers: 1 user, for up to 1 hour at a time", "Personal chats: Nobody"]);
check("limits with empty lists: nobody, and what to do about it", text({ LIMIT_SERVERS: "off", LIMIT_USERS: "on", PERSONAL_CHATS: "users" }),
  ["Any Discord server: Nobody (Add a user, or turn off Limit users.)", "Personal chats: Nobody (Add a user under personal chats.)"]);

let wrong: string[] = [];
let ways = 0;
for (const servers of ["on", "off"]) for (const guilds of ["", HERE]) for (const users of ["on", "off"]) for (const people of ["", B]) for (const every of ["", A])
  for (const chats of ["off", "everyone", "members", "users"]) for (const inChats of ["", C]) {
    const v = { LIMIT_SERVERS: servers, ALLOWED_GUILD_IDS: guilds, LIMIT_USERS: users, ALLOWED_USER_IDS: people, ANY_SERVER_USER_IDS: every, PERSONAL_CHATS: chats, PERSONAL_CHAT_USER_IDS: inChats };
    const access = readAccess((n) => (v as Record<string, string>)[n]);
    const said = whoCanStart(given(v));
    const may = (guild: string | null) => openToAll(guild, access) || [A, B, C].some((id) => mayOpen(id, guild, guilds ? [guilds] : [], access));
    const is = { server: servers === "on" ? !!guilds && may(HERE) : may(HERE), other: may(OTHER), chat: may(null) };
    for (const r of said) {
      ways++;
      if (!/^(Nobody|No servers)/.test(r.who) !== is[r.place]) wrong.push(`${JSON.stringify(v)} ${r.where}: ${r.who}`);
    }
  }
check(`the same as the server decides, in ${ways} cases`, wrong.slice(0, 3), []);

const fields = SETTINGS.map((s) => ({ ...s, value: shownSetting(s, "") })) as unknown as SettingField[];
const shown = (v: Record<string, string>) => {
  const valueOf = (n: string) => v[n] ?? fields.find((s) => s.name === n)?.value ?? "";
  return fields.filter((s) => s.group === "access" && s.section !== "Host and security" && applies(s, (n) => fields.find((x) => x.name === n), valueOf)).map((s) => s.name);
};
const access = (v: Record<string, string>) => shown(v).filter((n) => /^(LIMIT|ALLOWED|ANY|PERSONAL)/.test(n));
check("with nothing limited, only the switches are shown", access({}), ["LIMIT_SERVERS", "LIMIT_USERS", "PERSONAL_CHATS"]);
check("  a limit brings its list; the time limit comes with somebody it is for, and goes with the limit",
  [access({ LIMIT_SERVERS: "on" }), access({ LIMIT_SERVERS: "on", ANY_SERVER_USER_IDS: A }).includes("ALLOWED_USER_SESSION_HOURS"), access({ ANY_SERVER_USER_IDS: A }).includes("ALLOWED_USER_SESSION_HOURS")],
  [["LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "LIMIT_USERS", "ANY_SERVER_USER_IDS", "PERSONAL_CHATS"], true, false]);
check("  the exceptions come with either limit; the servers' list stays while personal chats go by it",
  [access({ LIMIT_USERS: "on" }), access({ PERSONAL_CHATS: "members" })],
  [["LIMIT_SERVERS", "LIMIT_USERS", "ALLOWED_USER_IDS", "ANY_SERVER_USER_IDS", "PERSONAL_CHATS"], ["LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "LIMIT_USERS", "PERSONAL_CHATS", "PERSONAL_CHAT_USER_IDS"]]);
const chats = fields.find((s) => s.name === "PERSONAL_CHATS")!;
const choices = (v: Record<string, string>) => withChoices(chats, given(v)).choices!.map((c) => c.value);
check("members of the allowed servers can be chosen where servers are limited, and is shown where it was",
  [choices({}).includes("members"), choices({ LIMIT_SERVERS: "on" }).includes("members"), choices({ PERSONAL_CHATS: "members" }).includes("members")], [false, true, true]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
