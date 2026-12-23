/**
 * The settings, saved in the data folder and changed from the dashboard while
 * the server runs.
 *
 * Until 21 December every setting was an environment variable: one line in
 * the compose file and one in .env each, and a restart, which stops every
 * room, to try another value. They are kept here now, in settings.json in
 * the data folder, and put into process.env, which is where everything still
 * reads them; whatever worked something out from one is told when it changes
 * (live-settings.ts).
 *
 * The compose file still works. A setting it gives is taken from it and
 * saved at each start, so an existing server carries on as it was and its
 * lines can then be removed. Once a setting has been changed in the
 * dashboard, the dashboard's value is the one used, whatever compose says.
 *
 * settings.json holds the tokens and keys as .env did, in the clear, and only
 * the server's own user may read it. The Settings page shows them to whoever
 * is signed in to the dashboard.
 */
import fs from "node:fs";
import path from "node:path";
import { settingsChanged } from "./live-settings.js";
import {
  SETTINGS, SETTING_GROUPS, idList, personalChatsWord, readSetting, settingDef, shownSetting, type SettingDef, type SettingGroup,
} from "./settings-schema.js";

const dataDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "../../data");
export const SETTINGS_FILE = path.join(dataDir, "settings.json");
/** The same again, written after it: what is read should that one be damaged. */
export const SETTINGS_COPY = path.join(dataDir, "settings.copy.json");

/** Each setting's value, as the environment has it. "" is one cleared in the dashboard. */
const values = new Map<string, string>();
/** Changed in the dashboard: compose no longer decides them. */
const edited = new Set<string>();
/** What compose (or .env) gave when the server started. */
const compose = new Map<string, string>();
/** What to say in the log once there is one: this is read before the logger. */
const notes: Array<{ warn: boolean; text: string }> = [];

/**
 * The saved settings were there and couldn't be read, nor could their copy.
 * What compose gives may be only some of them, the lists of who is allowed
 * perhaps not among it, and with neither list anyone may use the activity. So
 * it waits, until the owner has looked at them in the dashboard and said so.
 */
let lost = false;
export function settingsLost(): boolean {
  return lost;
}

const inForce = (name: string): string => values.get(name) ?? "";

function put(name: string): void {
  let value = inForce(name);
  // A switch goes by its reader's own word, as the page shows it: most take
  // only "0" for off, and DIRECT_STREAM=false was shown off and was on.
  const def = settingDef(name);
  if (value && def?.type === "switch") value = shownSetting(def, value) === "on" ? def.on : def.off;
  if (value) process.env[name] = value;
  else delete process.env[name];
}

/** Written whole and on the disk before it takes the old one's place: a power cut leaves one or the other. */
function writeWhole(file: string, body: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, body, { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing was written */ }
    throw err;
  }
}

function write(): boolean {
  const body = JSON.stringify({
    version: 1,
    about: "Settings of plex-discord-theater. Change them in the dashboard: this file is read only when the server starts.",
    values: Object.fromEntries([...values].filter(([, v]) => v !== "").sort(([a], [b]) => a.localeCompare(b))),
    edited: [...edited].sort(),
    ...(lost ? { unconfirmed: true } : {}),
  }, null, 2) + "\n";
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    writeWhole(SETTINGS_FILE, body);
  } catch (err) {
    console.error("[Settings] couldn't save the settings:", err instanceof Error ? err.message : String(err));
    return false;
  }
  keepCopy(body);
  return true;
}

function keepCopy(body: string): void {
  try {
    writeWhole(SETTINGS_COPY, body);
  } catch (err) {
    console.warn("[Settings] couldn't write the copy of the settings:", err instanceof Error ? err.message : String(err));
  }
}

interface Saved { values: Record<string, unknown>; edited?: unknown; unconfirmed?: unknown }
/** A settings file's text and what it holds; throws when it holds no settings. A Windows editor's mark at the start is no harm. */
function readSaved(file: string): { text: string; saved: Saved } {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const saved = JSON.parse(text) as Partial<Saved> | null;
  if (!saved || typeof saved !== "object" || !saved.values || typeof saved.values !== "object" || Array.isArray(saved.values)) {
    throw new Error("there are no settings in it");
  }
  return { text, saved: saved as Saved };
}

/**
 * The key linked Plex accounts are kept under is PLEX_LINK_SECRET, or else the
 * Discord client secret, or the Plex token (plex-accounts.ts). Changing the
 * one it came from would lose every link, so the old value is kept as the
 * link key from then on.
 */
function keepLinkKey(before: ReadonlyMap<string, string>): string | null {
  const from = (m: ReadonlyMap<string, string>) =>
    m.get("PLEX_LINK_SECRET") || m.get("DISCORD_CLIENT_SECRET") || m.get("PLEX_TOKEN") || "";
  const was = from(before);
  if (!was || before.get("PLEX_LINK_SECRET") || values.get("PLEX_LINK_SECRET") || from(values) === was) return null;
  values.set("PLEX_LINK_SECRET", was);
  edited.add("PLEX_LINK_SECRET");
  return "PLEX_LINK_SECRET";
}

/**
 * Until 22 December a list of who is allowed was in force by being there.
 * Each limit says so for itself from now on, for a server that had a list
 * too, so that taking the last name off it doesn't let everybody in.
 */
function sayLimits(): void {
  for (const [limit, list] of LIMITS) if (!values.get(limit) && listed(list)) values.set(limit, "1");
  // It was off wherever there was a list, and nothing said so.
  if (!values.get("PERSONAL_CHATS")) {
    if (listed("PERSONAL_CHAT_USER_IDS")) values.set("PERSONAL_CHATS", "users");
    else if (anyLimit(values)) values.set("PERSONAL_CHATS", "off");
  }
  // In the page's words, whatever a compose file calls off.
  const chats = personalChatsWord(values.get("PERSONAL_CHATS"));
  if (chats) values.set("PERSONAL_CHATS", chats);
}
const LIMITS = [["LIMIT_SERVERS", "ALLOWED_GUILD_IDS"], ["LIMIT_USERS", "ALLOWED_USER_IDS"]] as const;
const listed = (name: string): boolean => idList(values.get(name) ?? "").length > 0;
const isOn = (name: string, of: ReadonlyMap<string, string>): boolean => shownSetting(settingDef(name)!, of.get(name) ?? "") === "on";
const anyLimit = (of: ReadonlyMap<string, string>): boolean => LIMITS.some(([limit]) => isOn(limit, of));

/**
 * The settings of who is allowed as they were for a day (guild-access.ts): one
 * switch over both lists, either of which was enough, and people on theirs
 * allowed in personal chats too; for the day before that, no switch either.
 * Said in the settings there are now, so that everybody who could start it
 * still can, where they could, and nobody else. What compose gives by the
 * names there are now is its own word, and stands.
 */
function fromOneSwitch(saved: Partial<Saved>): void {
  const kept = (name: string) => (typeof saved.values?.[name] === "string" ? (saved.values[name] as string).trim() : "");
  const changed = Array.isArray(saved.edited) ? saved.edited as unknown[] : [];
  // As any other: changed in the dashboard, compose no longer decides it.
  const old = (name: string) => (changed.includes(name) ? "" : process.env[name]?.trim()) || kept(name);
  const [lists, personal] = [old("ACCESS_LISTS"), old("ALLOW_PERSONAL_CHATS")];
  for (const name of ["ACCESS_LISTS", "ALLOW_PERSONAL_CHATS"]) delete process.env[name];
  // Saved by this version: it always says LIMIT_USERS beside a list of people.
  if (kept("LIMIT_SERVERS") || kept("PERSONAL_CHATS") || kept("LIMIT_USERS")) return;
  if (!lists && !personal && !kept("ALLOWED_USER_IDS")) return;
  const given = (name: string) => compose.has(name) && !edited.has(name);
  // With LIMIT_USERS beside it, compose's list is the new one, and the people allowed anywhere are the saved ones.
  const people = given("LIMIT_USERS") ? kept("ALLOWED_USER_IDS") : values.get("ALLOWED_USER_IDS") ?? "";
  const anybody = idList(people).length > 0;
  const yes = (v: string) => ["1", "on", "true", "yes"].includes(v.toLowerCase());
  const limited = lists ? yes(lists) : listed("ALLOWED_GUILD_IDS") || anybody;
  const chats = personal ? yes(personal) : !limited;
  const now: Record<string, string> = limited ? {
    LIMIT_SERVERS: "1", LIMIT_USERS: "0", ALLOWED_USER_IDS: "", ANY_SERVER_USER_IDS: people, PERSONAL_CHAT_USER_IDS: people,
    PERSONAL_CHATS: chats ? "members" : anybody ? "users" : "off",
  } : { LIMIT_SERVERS: "0", LIMIT_USERS: "0", PERSONAL_CHATS: chats ? "everyone" : "off" };
  for (const [name, value] of Object.entries(now)) {
    if (given(name === "ALLOWED_USER_IDS" ? "LIMIT_USERS" : name)) continue;
    values.set(name, value);
    // Compose, which may still give the old ones, no longer decides these.
    edited.add(name);
  }
  notes.push({ warn: false, text: "who can use the activity is now set for servers, users and personal chats separately: the earlier settings were carried over, with the same people allowed in the same places" });
}

function load(): void {
  let saved: Partial<Saved> = {};
  let had = false;
  /** Read from the copy: settings.json is to be written again. */
  let restored = false;
  /** What couldn't be read is kept nowhere else: nothing is written over it. */
  let leaveIt = false;
  try {
    const read = readSaved(SETTINGS_FILE);
    saved = read.saved;
    had = true;
    // The copy of one from before there were copies, or changed by hand since.
    let copy: string | null = null;
    try { copy = fs.readFileSync(SETTINGS_COPY, "utf8"); } catch { /* none yet */ }
    if (copy !== read.text) keepCopy(read.text);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      // Kept to be looked at. Left in its place as well until it is written
      // over: gone, and not written, the next start would find none and take
      // this for a new server.
      const aside = `${SETTINGS_FILE}.unreadable-${Date.now()}`;
      try {
        fs.copyFileSync(SETTINGS_FILE, aside);
        fs.chmodSync(aside, 0o600);
      } catch {
        // One that can't be read can't be copied, a bad sector or its
        // permissions, but may still be moved.
        try { fs.rmSync(aside, { force: true }); } catch { /* nothing was written */ }
        try { fs.renameSync(SETTINGS_FILE, aside); } catch { leaveIt = true; }
      }
      const why = `settings.json couldn't be read (${err instanceof Error ? err.message : String(err)}), and is ${leaveIt ? "left as it is" : `kept as ${path.basename(aside)}`}`;
      try {
        saved = readSaved(SETTINGS_COPY).saved;
        had = true;
        restored = true;
        notes.push({ warn: true, text: `${why}: the copy of it, ${path.basename(SETTINGS_COPY)}, is used` });
      } catch {
        lost = true;
        notes.push({ warn: true, text: `${why}. There is no copy that can be: the activity waits until the settings have been checked and confirmed in the dashboard` });
      }
    }
  }
  if (saved.unconfirmed === true) {
    lost = true;
    notes.push({ warn: true, text: "the settings were lost and haven't been confirmed in the dashboard since: the activity waits for that" });
  }
  for (const def of SETTINGS) {
    const v = saved.values?.[def.name];
    if (typeof v === "string") values.set(def.name, v);
  }
  for (const name of Array.isArray(saved.edited) ? saved.edited : []) if (settingDef(name)) edited.add(name);
  const before = new Map(values);

  for (const def of SETTINGS) {
    let given = process.env[def.name]?.trim() ?? "";
    // The older form of the size, in megabytes.
    if (def.name === "THUMB_CACHE_MAX_SIZE" && !given) {
      const mb = process.env.THUMB_CACHE_MAX_MB?.trim();
      if (mb && /^\d/.test(mb)) given = /[a-z]$/i.test(mb) ? mb : `${mb}M`;
    }
    if (given) compose.set(def.name, given);
    if (!edited.has(def.name) && given) values.set(def.name, given);
  }
  delete process.env.THUMB_CACHE_MAX_MB;
  fromOneSwitch(saved);
  sayLimits();
  if (had) keepLinkKey(before);
  for (const def of SETTINGS) put(def.name);

  const same = had && before.size === values.size && [...values].every(([k, v]) => before.get(k) === v);
  if (!leaveIt && (restored || lost || (!same && values.size))) {
    if (write() && !same && values.size) {
      const taken = [...values.keys()].filter((n) => before.get(n) !== values.get(n)).length;
      notes.push({ warn: false, text: `${taken} setting${taken === 1 ? "" : "s"} taken from the environment and saved; ${taken === 1 ? "it" : "they"} can be changed in the dashboard, and removed from the compose file` });
    }
  }
}
load();

/** Say what happened as the settings were read, now that the log is there. */
export function reportSettings(): void {
  for (const n of notes.splice(0)) (n.warn ? console.warn : console.log)(`[Settings] ${n.text}`);
}

/** The required settings still to be filled in; the activity waits for them. */
export function settingsMissing(): string[] {
  return SETTINGS.filter((s) => s.required && !process.env[s.name]?.trim()).map((s) => s.name);
}

type ShownDef = Omit<SettingDef, "pattern" | "wrong" | "on" | "off">;
export interface SettingView extends ShownDef {
  /** In the page's own terms (settings-schema shownSetting). Keys and tokens as they are: the page is
   *  the admin's, behind the password, for checking which one is used as well as changing it. */
  value: string;
  /** Something is saved or given. */
  set: boolean;
  /** The compose file gives it too, and whether that is what is used. */
  compose: null | "used" | "overridden";
}
export interface SettingsPage {
  groups: Array<{ id: SettingGroup; title: string; about: string; settings: SettingView[] }>;
  missing: string[];
  /** The saved ones couldn't be read: the activity waits for these to be confirmed (settingsLost). */
  lost: boolean;
}

/** `shown` says what a setting left empty comes to where that isn't fixed (guild-access.ts). */
export function settingsPage(shown: Record<string, string> = {}): SettingsPage {
  const view = (def: SettingDef): SettingView => {
    const { pattern: _p, wrong: _w, on: _on, off: _off, ...rest } = def as SettingDef & { pattern?: RegExp; wrong?: string; on?: string; off?: string };
    const value = inForce(def.name);
    const given = compose.get(def.name);
    return {
      ...(rest as ShownDef),
      value: !value && shown[def.name] !== undefined ? shown[def.name]! : shownSetting(def, value),
      set: !!value,
      compose: given === undefined ? null : !edited.has(def.name) || given === value ? "used" : "overridden",
    };
  };
  return {
    groups: SETTING_GROUPS.map((g) => ({ ...g, settings: SETTINGS.filter((s) => s.group === g.id).map(view) })),
    missing: settingsMissing(),
    lost,
  };
}

export type SaveResult =
  | { ok: true; changed: string[] }
  | { ok: false; errors: Record<string, string> };

/** What the page sent, `{ NAME: value }` in its own terms, as the environment would have it; or what is wrong with it. */
export function readGiven(given: Record<string, unknown>): { ok: true; next: Map<string, string> } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const next = new Map<string, string>();
  for (const [name, value] of Object.entries(given)) {
    const def = settingDef(name);
    if (!def) {
      errors[name] = "This setting is not known";
      continue;
    }
    const read = readSetting(def, value);
    if ("error" in read) errors[name] = read.error;
    else next.set(name, read.value);
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, next };
}

/**
 * Save what the page sent: all of it, or nothing if any of it is wrong. In
 * force once this returns. `checked`: the owner has looked at them all since
 * the saved ones were lost, and the activity may go by them.
 */
export function saveSettings(given: Record<string, unknown>, checked = false): SaveResult {
  const read = readGiven(given);
  if (!read.ok) return read;
  const { next } = read;
  const before = new Map(values);
  const wasEdited = new Set(edited);
  for (const [name, value] of next) {
    if (inForce(name) !== value || edited.has(name)) edited.add(name);
    values.set(name, value);
  }
  keepLinkKey(before);
  // A list limits nothing until its switch is on, nor does taking the switch's
  // word away turn it off: the dashboard says which it is. And turning one on
  // leaves personal chats as the page showed them, rather than as they are
  // where nothing says (guild-access.ts).
  for (const [limit, list] of LIMITS) if (listed(list) && !values.get(limit)) values.set(limit, before.get(limit) || "0");
  if (!values.get("PERSONAL_CHATS") && anyLimit(values)) values.set("PERSONAL_CHATS", before.get("PERSONAL_CHATS") || (anyLimit(before) ? "off" : "everyone"));
  const changed = SETTINGS.map((s) => s.name).filter((n) => (before.get(n) ?? "") !== inForce(n));
  const found = lost && checked;
  if (!changed.length && !found) return { ok: true, changed };
  if (found) lost = false;
  if (!write()) {
    if (found) lost = true;
    // Not saved, so not in force either: a restart would quietly undo it.
    values.clear();
    for (const [k, v] of before) values.set(k, v);
    edited.clear();
    for (const n of wasEdited) edited.add(n);
    return { ok: false, errors: { [changed[0] ?? SETTINGS[0]!.name]: "The settings could not be saved. Check that the data folder can be written to" } };
  }
  if (found) console.log("[Settings] confirmed in the dashboard after they were lost: the activity goes by them");
  if (!changed.length) return { ok: true, changed };
  for (const n of changed) put(n);
  // The names, never the values.
  console.log("[Settings] changed in the dashboard:", changed.join(", "));
  settingsChanged(changed);
  return { ok: true, changed };
}
