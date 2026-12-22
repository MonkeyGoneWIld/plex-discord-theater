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
  SETTINGS, SETTING_GROUPS, readSetting, settingDef, shownSetting, type SettingDef, type SettingGroup,
} from "./settings-schema.js";

const dataDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "../../data");
export const SETTINGS_FILE = path.join(dataDir, "settings.json");

/** Each setting's value, as the environment has it. "" is one cleared in the dashboard. */
const values = new Map<string, string>();
/** Changed in the dashboard: compose no longer decides them. */
const edited = new Set<string>();
/** What compose (or .env) gave when the server started. */
const compose = new Map<string, string>();
/** What to say in the log once there is one: this is read before the logger. */
const notes: Array<{ warn: boolean; text: string }> = [];

const inForce = (name: string): string => values.get(name) ?? "";

function put(name: string): void {
  const value = inForce(name);
  if (value) process.env[name] = value;
  else delete process.env[name];
}

function write(): boolean {
  const body = JSON.stringify({
    version: 1,
    about: "Settings of plex-discord-theater. Change them in the dashboard: this file is read only when the server starts.",
    values: Object.fromEntries([...values].filter(([, v]) => v !== "").sort(([a], [b]) => a.localeCompare(b))),
    edited: [...edited].sort(),
  }, null, 2);
  const tmp = `${SETTINGS_FILE}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(tmp, `${body}\n`, { mode: 0o600 });
    fs.renameSync(tmp, SETTINGS_FILE);
    return true;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing was written */ }
    console.error("[Settings] couldn't save the settings:", err instanceof Error ? err.message : String(err));
    return false;
  }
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

function load(): void {
  let saved: { values?: Record<string, unknown>; edited?: unknown } = {};
  let had = false;
  try {
    saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) as typeof saved;
    had = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      // Kept to be looked at, not written over.
      const aside = `${SETTINGS_FILE}.unreadable-${Date.now()}`;
      try { fs.renameSync(SETTINGS_FILE, aside); } catch { /* left where it is */ }
      notes.push({ warn: true, text: `settings.json couldn't be read and was set aside as ${path.basename(aside)}: ${err instanceof Error ? err.message : String(err)}` });
    }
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
  if (had) keepLinkKey(before);
  for (const def of SETTINGS) put(def.name);

  const same = had && before.size === values.size && [...values].every(([k, v]) => before.get(k) === v);
  if (!same && values.size) {
    if (write()) {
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

/** Save what the page sent: all of it, or nothing if any of it is wrong. In force once this returns. */
export function saveSettings(given: Record<string, unknown>): SaveResult {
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
  const changed = SETTINGS.map((s) => s.name).filter((n) => (before.get(n) ?? "") !== inForce(n));
  if (!changed.length) return { ok: true, changed };
  if (!write()) {
    // Not saved, so not in force either: a restart would quietly undo it.
    values.clear();
    for (const [k, v] of before) values.set(k, v);
    edited.clear();
    for (const n of wasEdited) edited.add(n);
    return { ok: false, errors: { [changed[0]!]: "The settings could not be saved. Check that the data folder can be written to" } };
  }
  for (const n of changed) put(n);
  // The names, never the values.
  console.log("[Settings] changed in the dashboard:", changed.join(", "));
  settingsChanged(changed);
  return { ok: true, changed };
}
