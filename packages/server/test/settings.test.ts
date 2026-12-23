/**
 * The settings, kept in the data folder and changed while the server runs
 * (services/settings-store.ts, settings-schema.ts, live-settings.ts).
 *
 * Each start of the server is a process of its own here, as it is in life:
 * the store reads its file and the environment once, as it is loaded.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

const root = path.resolve(import.meta.dirname, "../../..");
const tsx = path.join(root, "node_modules/tsx/dist/cli.mjs");
const store = JSON.stringify(new URL("../src/services/settings-store.ts", import.meta.url).href);
/** A server started with `env` over the data folder `dir`: what `code` makes of it. */
function start(dir: string, env: Record<string, string>, code: string): unknown {
  const file = path.join(dir, `start-${Math.random().toString(36).slice(2)}.mts`);
  fs.writeFileSync(file, `const s = await import(${store});
const view = (n: string) => s.settingsPage().groups.flatMap((g: any) => g.settings).find((x: any) => x.name === n);
const out = await (async () => { ${code} })();
console.log("OUT" + JSON.stringify(out ?? null));`);
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  const text = execFileSync(process.execPath, [tsx, file], { cwd: root, encoding: "utf8",
    env: { ...(PATH && { PATH }), ...(SystemRoot && { SystemRoot }), ...(TEMP && { TEMP }), ...(TMP && { TMP }), THUMB_CACHE_DIR: dir, ...env } as NodeJS.ProcessEnv });
  fs.rmSync(file);
  return JSON.parse(text.split("OUT")[1]!);
}
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "settings-"));
const saved = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { values: Record<string, string>; edited: string[] };

console.log("— from the compose file —");
const dir = folder();
start(dir, { PLEX_URL: "http://plex:32400", LOG_RETENTION_DAYS: "14", THUMB_CACHE_MAX_MB: "2048", PORT: "3000" }, "");
check("what compose gives is saved, and the container's own settings are not",
  saved(dir).values, { LOG_RETENTION_DAYS: "14", PLEX_URL: "http://plex:32400", THUMB_CACHE_MAX_SIZE: "2048M" });
check("  so the lines can be removed", start(dir, {}, "return [process.env.PLEX_URL, process.env.LOG_RETENTION_DAYS, view('PLEX_URL').compose]"),
  ["http://plex:32400", "14", null]);
check("  or changed, while the dashboard hasn't been used for them",
  start(dir, { LOG_RETENTION_DAYS: "21" }, "return [process.env.LOG_RETENTION_DAYS, view('LOG_RETENTION_DAYS').compose]"), ["21", "used"]);

console.log("\n— from the dashboard —");
check("saved, in force at once, and whoever worked something out from it told, once for a save",
  start(dir, { LOG_RETENTION_DAYS: "21" }, `
    const { liveSettings, onSettings } = await import(${JSON.stringify(new URL("../src/services/live-settings.ts", import.meta.url).href)});
    let kbps = 0, told = 0;
    liveSettings(["VIDEO_BITRATE_KBPS"], () => { kbps = Number(process.env.VIDEO_BITRATE_KBPS ?? 20000); });
    onSettings(["LOG_RETENTION_DAYS", "VIDEO_BITRATE_KBPS"], () => { told++; });
    const was = kbps;
    const r = s.saveSettings({ LOG_RETENTION_DAYS: "3", VIDEO_BITRATE_KBPS: "8" });
    return [was, r, kbps, told, process.env.LOG_RETENTION_DAYS];`),
  [20000, { ok: true, changed: ["VIDEO_BITRATE_KBPS", "LOG_RETENTION_DAYS"] }, 8000, 1, "3"]);
check("  it wins over compose from then on, and the page says so",
  start(dir, { LOG_RETENTION_DAYS: "21" }, "return [process.env.LOG_RETENTION_DAYS, view('LOG_RETENTION_DAYS').compose]"), ["3", "overridden"]);
check("  cleared there it stays cleared, whatever compose has",
  [start(dir, { LOG_RETENTION_DAYS: "21" }, "return s.saveSettings({ LOG_RETENTION_DAYS: '' })"),
    start(dir, { LOG_RETENTION_DAYS: "21" }, "return process.env.LOG_RETENTION_DAYS ?? null")], [{ ok: true, changed: ["LOG_RETENTION_DAYS"] }, null]);
check("  one of them wrong: none is saved, and each says what is",
  start(dir, {}, "return [s.saveSettings({ PLEX_URL: 'plex', ALLOWED_USER_IDS: '123', REDIRECT_URI: 'http://a.example', TMDB_API_KEY: 'k' }), process.env.TMDB_API_KEY ?? null]"),
  [{ ok: false, errors: { PLEX_URL: "Enter a full address, such as http://192.168.1.10:32400",
    ALLOWED_USER_IDS: "123 is not a Discord ID. An ID is 17 to 20 digits", REDIRECT_URI: "The address must start with https" } }, null]);
check("  a required one can't be emptied", start(dir, {}, "return s.saveSettings({ PLEX_URL: ' ' })"), { ok: false, errors: { PLEX_URL: "This setting is required" } });
check("a key is shown as it is, for the admin to check which one is used",
  start(dir, { PLEX_TOKEN: "the-token" }, "return [view('PLEX_TOKEN').value, view('PLEX_TOKEN').set]"), ["the-token", true]);

const quiet = folder();
check("log files turned on with the server started without them: written from then on, and not after they are turned off",
  start(quiet, { LOG_TO_FILE: "0", LOG_DIR: path.join(quiet, "logs") }, `
    const { closeLogger } = await import(${JSON.stringify(new URL("../src/services/logger.ts", import.meta.url).href)});
    const fs = await import("node:fs");
    console.log("before");
    s.saveSettings({ LOG_TO_FILE: "on" });
    console.log("while on");
    s.saveSettings({ LOG_TO_FILE: "off" });
    console.log("after");
    closeLogger();
    const text = fs.readdirSync(process.env.LOG_DIR).map((f) => fs.readFileSync(process.env.LOG_DIR + "/" + f, "utf8")).join("");
    return ["before", "while on", "after"].map((w) => text.includes(w));`), [false, true, false]);

console.log("\n— what must outlast a change —");
const linked = folder();
start(linked, { DISCORD_CLIENT_SECRET: "the old secret" }, "");
check("a new Discord secret keeps the old one as the key of the linked Plex accounts",
  start(linked, {}, "s.saveSettings({ DISCORD_CLIENT_SECRET: 'the new secret' }); return [process.env.DISCORD_CLIENT_SECRET, process.env.PLEX_LINK_SECRET]"),
  ["the new secret", "the old secret"]);
const elsewhere = folder();
start(elsewhere, { DISCORD_CLIENT_SECRET: "the old secret" }, "");
check("  and so does one changed in compose", start(elsewhere, { DISCORD_CLIENT_SECRET: "another" }, "return process.env.PLEX_LINK_SECRET"), "the old secret");

console.log("\n— a list of who is allowed, from before it had a switch —");
const listed = folder();
const LIST = "100000000000000001";
const access = "return [process.env.LIMIT_SERVERS ?? null, process.env.ALLOWED_GUILD_IDS ?? null, process.env.PERSONAL_CHATS ?? null]";
check("given by compose: it stays in force, and says so from then on, with personal chats off as they were", start(listed, { ALLOWED_GUILD_IDS: LIST }, access), ["1", LIST, "off"]);
check("  the last one taken off it: still limited, not open to everybody", start(listed, {}, `s.saveSettings({ ALLOWED_GUILD_IDS: "" }); ${access}`), ["1", null, "off"]);
check("  turned off in the dashboard: the list is kept, and stays off through a restart with compose giving it",
  [start(listed, {}, `s.saveSettings({ ALLOWED_GUILD_IDS: "${LIST}", LIMIT_SERVERS: "off" }); ${access}`), start(listed, { ALLOWED_GUILD_IDS: LIST }, access)], [["0", LIST, "off"], ["0", LIST, "off"]]);
check("a new server has none of it: open to everyone", start(folder(), {}, access), [null, null, null]);
const later = folder();
check("  and stays open with names put on a list, till its switch is turned on, through a restart too",
  [start(later, {}, `s.saveSettings({ ALLOWED_GUILD_IDS: "${LIST}" }); ${access}`), start(later, {}, access)], [["0", LIST, null], ["0", LIST, null]]);
check("  a limit turned on leaves personal chats as the page had them", start(later, {}, `s.saveSettings({ LIMIT_SERVERS: "on" }); ${access}`), ["1", LIST, "everyone"]);
check("compose may give each of them, in its own words for off",
  start(folder(), { ALLOWED_USER_IDS: LIST, PERSONAL_CHATS: "false" }, "return [process.env.LIMIT_SERVERS ?? null, process.env.LIMIT_USERS, process.env.PERSONAL_CHATS, s.settingsPage().groups.find((g) => g.id === 'access').settings.find((x) => x.name === 'PERSONAL_CHATS').value]"),
  [null, "1", "off", "off"]);

console.log("\n— the one switch for both lists there was for a day —");
{
  const [GUILD, PERSON] = ["100000000000000001", "500000000000000001"];
  const NAMES = ["LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "ANY_SERVER_USER_IDS", "LIMIT_USERS", "ALLOWED_USER_IDS", "PERSONAL_CHATS", "PERSONAL_CHAT_USER_IDS"];
  const now = `return [${NAMES.map((n) => `process.env.${n} ?? null`).join(", ")}, process.env.ACCESS_LISTS ?? null]`;
  const from = (values: Record<string, string>, env: Record<string, string> = {}, edited: string[] = []) => {
    const dir = folder();
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ version: 1, values, edited }));
    const first = start(dir, env, now);
    return [first, JSON.stringify(start(dir, env, now)) === JSON.stringify(first)];
  };
  check("on, with both lists and personal chats: the people in every server and in chats, members in chats, nobody else limited",
    from({ ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: GUILD, ALLOWED_USER_IDS: PERSON, ALLOW_PERSONAL_CHATS: "1" }, {}, ["ALLOWED_GUILD_IDS", "ALLOWED_USER_IDS"]),
    [["1", GUILD, PERSON, "0", null, "members", PERSON, null], true]);
  check("  personal chats off: only for the people listed, as it was", from({ ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: GUILD, ALLOWED_USER_IDS: PERSON, ALLOW_PERSONAL_CHATS: "0" })[0], ["1", GUILD, PERSON, "0", null, "users", PERSON, null]);
  check("  nobody listed: off", from({ ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: GUILD })[0], ["1", GUILD, null, "0", null, "off", null, null]);
  check("  off: open to everyone, the lists kept", from({ ACCESS_LISTS: "0", ALLOWED_GUILD_IDS: GUILD, ALLOWED_USER_IDS: PERSON })[0], ["0", GUILD, null, "0", PERSON, "everyone", null, null]);
  check("  from the day before that, with no switch in it: the same", from({ ALLOWED_GUILD_IDS: GUILD, ALLOWED_USER_IDS: PERSON }), [["1", GUILD, PERSON, "0", null, "users", PERSON, null], true]);
  const both = { ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: GUILD, ALLOWED_USER_IDS: PERSON };
  check("  what was changed in the dashboard goes before what compose gives by the old names",
    [from({ ...both, ALLOW_PERSONAL_CHATS: "0" }, { ACCESS_LISTS: "0", ALLOW_PERSONAL_CHATS: "1" }, ["ACCESS_LISTS", "ALLOW_PERSONAL_CHATS"])[0],
      from({ ...both, ACCESS_LISTS: "0" }, { ACCESS_LISTS: "1" }, ["ACCESS_LISTS"])[0]],
    [["1", GUILD, PERSON, "0", null, "users", PERSON, null], ["0", GUILD, null, "0", PERSON, "everyone", null, null]]);
  check("  what compose gives by the new names stands",
    [from({ ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: GUILD }, { LIMIT_USERS: "1", ALLOWED_USER_IDS: PERSON })[0],
      from(both, { LIMIT_SERVERS: "1" })[0], from({ ...both, ACCESS_LISTS: "0" }, { PERSONAL_CHATS: "everyone" })[0]],
    [["1", GUILD, null, "1", PERSON, "off", null, null], ["1", GUILD, PERSON, "0", null, "users", PERSON, null], ["0", GUILD, null, "0", PERSON, "everyone", null, null]]);
  check("  a compose file that still gives the old names changes nothing back",
    from({ ACCESS_LISTS: "1", ALLOWED_GUILD_IDS: GUILD, ALLOWED_USER_IDS: PERSON, ALLOW_PERSONAL_CHATS: "1" }, { ALLOW_PERSONAL_CHATS: "1", ALLOWED_USER_IDS: PERSON }),
    [["1", GUILD, PERSON, "0", null, "members", PERSON, null], true]);
}

console.log("\n— a file that can't be read —");
const broken = folder();
const LISTED = "100000000000000001";
const settings = path.join(broken, "settings.json");
start(broken, { PLEX_URL: "http://plex:32400" }, `s.saveSettings({ ALLOWED_GUILD_IDS: "${LISTED}" })`);
const whole = fs.readFileSync(settings, "utf8");
check("a copy is kept beside it, as it was last saved", fs.readFileSync(path.join(broken, "settings.copy.json"), "utf8") === whole, true);
const tell = "return [process.env.ALLOWED_GUILD_IDS ?? null, process.env.PLEX_URL ?? null, s.settingsLost()]";
for (const [what, text] of [["cut short", whole.slice(0, 40)], ["empty", ""], ["zeros after a power cut", "\0".repeat(200)], ["null", "null"], ["a list", "[]"], ["its values gone", '{"version":1}']] as const) {
  fs.writeFileSync(settings, text);
  check(`${what}: the copy is used, who is allowed with it, and written back`,
    [start(broken, {}, tell), fs.readFileSync(settings, "utf8") === whole], [[LISTED, "http://plex:32400", false], true]);
}
check("  what was in it is kept to be looked at",
  fs.readdirSync(broken).filter((f) => f.startsWith("settings.json.unreadable-")).some((f) => fs.readFileSync(path.join(broken, f), "utf8") === whole.slice(0, 40)), true);
fs.writeFileSync(settings, `\uFEFF${whole.replace("http://plex:32400", "http://other:32400")}`);
check("changed by hand, in an editor that puts a mark at the start: read as it is",
  start(broken, {}, tell), [LISTED, "http://other:32400", false]);
const both = () => { for (const f of [settings, path.join(broken, "settings.copy.json")]) fs.writeFileSync(f, "{ not json"); };
both();
check("neither can be read: what compose gives, and the activity waits for the owner",
  start(broken, { PLEX_URL: "http://plex:32400" }, "return [process.env.PLEX_URL, process.env.ALLOWED_GUILD_IDS ?? null, s.settingsLost(), s.settingsPage().lost]"),
  ["http://plex:32400", null, true, true]);
check("  through another restart, and a change to one of them",
  [start(broken, {}, "return s.settingsLost()"), start(broken, {}, `return [s.saveSettings({ ALLOWED_GUILD_IDS: "${LISTED}" }), s.settingsLost()]`), start(broken, {}, "return s.settingsLost()")],
  [true, [{ ok: true, changed: ["LIMIT_SERVERS", "ALLOWED_GUILD_IDS"] }, true], true]);
check("  until they are confirmed, once and for all",
  [start(broken, {}, "return [s.saveSettings({}, true), s.settingsLost()]"), start(broken, {}, tell)],
  [[{ ok: true, changed: [] }, false], [LISTED, "http://plex:32400", false]]);
check("  confirming what was never lost changes nothing", start(broken, {}, "return s.saveSettings({}, true)"), { ok: true, changed: [] });
// One the disk gives an error for: it can't be read, nor copied. A folder of its name stands in for it.
const setAside = () => fs.readdirSync(broken).filter((f) => f.startsWith("settings.json.unreadable-") && fs.statSync(path.join(broken, f)).isDirectory());
fs.rmSync(settings);
fs.mkdirSync(settings);
fs.writeFileSync(path.join(settings, "kept"), "what was in it");
check("one that can't even be copied is moved aside whole, and the copy used",
  [start(broken, {}, tell), fs.statSync(settings).isFile(), setAside().map((d) => fs.readFileSync(path.join(broken, d, "kept"), "utf8"))],
  [[LISTED, "http://plex:32400", false], true, ["what was in it"]]);
fs.rmSync(settings);
check("taken away on purpose, to start over: a new server, whatever the copy says", start(broken, {}, tell), [null, null, false]);

console.log("\n— each setting —");
const { SETTINGS, SETTING_GROUPS, readSetting, settingDef, shownSetting } = await import("../src/services/settings-schema.js");
const round = (name: string, env: string) => {
  const def = settingDef(name)!;
  const shown = shownSetting(def, env);
  return [shown, readSetting(def, shown)];
};
check("in the units a person would use, and back",
  [round("DIRECT_STREAM_MAX_KBPS", "150000"), round("THUMB_CACHE_TTL_MS", "7776000000"), round("WARM_CACHE_INTERVAL_MIN", "90"), round("THUMB_CACHE_MAX_SIZE", "512M"), round("WARM_CACHE_MAX_ITEMS", "ALL")],
  [["150", { value: "150000" }], ["90", { value: "7776000000" }], ["1.5", { value: "90" }], ["0.5", { value: "0.5G" }], ["all", { value: "all" }]]);
check("a switch as the code reads it: off by a word, and by its own word when saved",
  [round("HOST_REQUESTS", "false"), round("DISCORD_PROXY_AUTH", "require"), round("DISCORD_PROXY_AUTH", ""), round("DEBUG", "0")],
  [["off", { value: "off" }], ["on", { value: "require" }], ["off", { value: "" }], ["off", { value: "0" }]]);
const words = folder();
check("a word from compose that its reader wouldn't know is put in force as its reader's own",
  start(words, { DIRECT_STREAM: "off", DEBUG: "true", HOST_REQUESTS: "false", LOG_TO_FILE: "no" },
    "return ['DIRECT_STREAM', 'DEBUG', 'HOST_REQUESTS', 'LOG_TO_FILE'].map((n) => [process.env[n], view(n).value])"),
  [["0", "off"], ["1", "on"], ["off", "off"], ["0", "off"]]);
check("every one is in a group, once, with something to say for itself in a few sentences",
  [SETTINGS.filter((s) => !SETTING_GROUPS.some((g) => g.id === s.group)).map((s) => s.name), SETTINGS.length - new Set(SETTINGS.map((s) => s.name)).size,
    SETTINGS.filter((s) => s.help.length < 20 || s.help.length > 420 || !s.help.endsWith(".")).map((s) => s.name)], [[], 0, []]);
// The list is only as good as it is whole: whatever the code reads is on it, or stays with the container.
const { CONTAINER_SETTINGS } = await import("../src/services/settings-schema.js");
const known = new Set([...SETTINGS.map((s) => s.name), ...CONTAINER_SETTINGS.map((s) => s.name)]);
// PDT_ ones are the tests' own, to shorten waits.
const NOT_SETTINGS = new Set(["FORMER_PORTS", "NODE_ENV", "ADMIN_PASSWORD", "THUMB_CACHE_MAX_MB", "TVDB_API_BASE", "TMDB_API_BASE", "VPS_RELAY_URL", "VPS_RELAY_KEY"]);
const read = new Set<string>();
const walk = (d: string) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const full = path.join(d, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith(".ts")) {
      const text = fs.readFileSync(full, "utf8");
      for (const re of [/process\.env\.([A-Z][A-Z0-9_]*)/g, /(?:numberSetting|sizeSetting|setting|flag|onOff)\(\s*["'`]([A-Z][A-Z0-9_]*)["'`]/g]) {
        for (const m of text.matchAll(re)) read.add(m[1]!);
      }
    }
  }
};
walk(path.join(root, "packages/server/src"));
check("  and every one the code reads is on the list", [...read].filter((n) => !known.has(n) && !NOT_SETTINGS.has(n) && !n.startsWith("PDT_")).sort(), []);

for (const d of [dir, linked, elsewhere, broken, words, quiet]) fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
