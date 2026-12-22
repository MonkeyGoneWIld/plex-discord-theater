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
check("a key is never sent to the page, only that there is one",
  start(dir, { PLEX_TOKEN: "tell-nobody" }, "return [view('PLEX_TOKEN').value, view('PLEX_TOKEN').set, JSON.stringify(s.settingsPage()).includes('tell-nobody')]"), ["", true, false]);

console.log("\n— what must outlast a change —");
const linked = folder();
start(linked, { DISCORD_CLIENT_SECRET: "the old secret" }, "");
check("a new Discord secret keeps the old one as the key of the linked Plex accounts",
  start(linked, {}, "s.saveSettings({ DISCORD_CLIENT_SECRET: 'the new secret' }); return [process.env.DISCORD_CLIENT_SECRET, process.env.PLEX_LINK_SECRET]"),
  ["the new secret", "the old secret"]);
const elsewhere = folder();
start(elsewhere, { DISCORD_CLIENT_SECRET: "the old secret" }, "");
check("  and so does one changed in compose", start(elsewhere, { DISCORD_CLIENT_SECRET: "another" }, "return process.env.PLEX_LINK_SECRET"), "the old secret");
const broken = folder();
fs.writeFileSync(path.join(broken, "settings.json"), "{ not json");
check("a file that can't be read is set aside, not written over",
  [start(broken, { PLEX_URL: "http://plex:32400" }, "return process.env.PLEX_URL"), fs.readdirSync(broken).some((f) => f.startsWith("settings.json.unreadable-"))],
  ["http://plex:32400", true]);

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
check("every one is in a group, once, with something to say for itself in a few sentences",
  [SETTINGS.filter((s) => !SETTING_GROUPS.some((g) => g.id === s.group)).map((s) => s.name), SETTINGS.length - new Set(SETTINGS.map((s) => s.name)).size,
    SETTINGS.filter((s) => s.help.length < 20 || s.help.length > 420 || !s.help.endsWith(".")).map((s) => s.name)], [[], 0, []]);
// The list is only as good as it is whole: whatever the code reads is on it, or stays with the container.
const { CONTAINER_SETTINGS } = await import("../src/services/settings-schema.js");
const known = new Set([...SETTINGS.map((s) => s.name), ...CONTAINER_SETTINGS.map((s) => s.name)]);
// PDT_ ones are the tests' own, to shorten waits.
const NOT_SETTINGS = new Set(["NODE_ENV", "ADMIN_PASSWORD", "THUMB_CACHE_MAX_MB", "TVDB_API_BASE", "TMDB_API_BASE", "VPS_RELAY_URL", "VPS_RELAY_KEY"]);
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

for (const d of [dir, linked, elsewhere, broken]) fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
