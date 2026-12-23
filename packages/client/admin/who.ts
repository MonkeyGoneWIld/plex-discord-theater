/**
 * Who can start the activity, and where, in words: worked out from the
 * settings as they are being changed, for the summary over them (Settings,
 * Access, and the introduction). The rules themselves are the server's
 * (services/guild-access.ts mayOpen); these are the same ones, said.
 */
import { readRules } from "./rules";
import type { SettingField, When } from "./types";

export interface WhoRow {
  /** `open`: servers that are everybody's; `users`: with users of their own; `closed`: with nobody on their list. */
  place: "open" | "users" | "closed" | "none" | "other" | "chat";
  where: string;
  who: string;
  /** No one can, for want of a name on a list whose limit is on: what to do about it. */
  fix?: string;
}

const ids = (value: string) => value.split(",").filter(Boolean);
const users = (n: number) => `${n} ${n === 1 ? "user" : "users"}`;

export function whoCanStart(valueOf: (name: string) => string, nameOf: (server: string) => string | null = () => null): WhoRow[] {
  const limited = valueOf("LIMIT_SERVERS") === "on";
  const allowed = ids(valueOf("ALLOWED_GUILD_IDS"));
  const rules = readRules(valueOf("SERVER_USER_IDS"));
  const everywhere = limited || rules.size > 0 ? ids(valueOf("ANY_SERVER_USER_IDS")) : [];
  const inChats = ids(valueOf("PERSONAL_CHAT_USER_IDS"));
  const rows: WhoRow[] = [];

  // The servers by who may start it in them; up to two are named.
  const inWords = (servers: string[], several: string) => {
    const names = servers.map(nameOf);
    return servers.length <= 2 && names.every(Boolean) ? names.join(" and ") : several;
  };
  const own = limited ? allowed.filter((s) => rules.has(s)) : [...rules.keys()];
  const closed = everywhere.length ? [] : own.filter((s) => !rules.get(s)!.length);
  const some = own.filter((s) => !closed.includes(s));
  const open = allowed.filter((s) => !rules.has(s));
  if (limited && open.length) rows.push({ place: "open", where: inWords(open, `${open.length} allowed ${open.length === 1 ? "server" : "servers"}`), who: "Everyone in the server" });
  if (some.length) {
    // Those allowed in every server count with the ones on the list.
    rows.push({ place: "users", where: inWords(some, `${some.length} restricted ${some.length === 1 ? "server" : "servers"}`),
      who: some.length === 1 ? users(new Set([...rules.get(some[0])!, ...everywhere]).size) : "The users selected for each server" });
  }
  if (closed.length) {
    rows.push({ place: "closed", where: inWords(closed, `${closed.length} restricted ${closed.length === 1 ? "server" : "servers"}`), who: "No one",
      // Everyone can be selected beside an allowed server; without that limit, the server is taken off the list instead.
      fix: `${closed.length === 1 ? "Add a user to its list" : "Add users to their lists"}, or ${limited ? "select Everyone" : "remove the restriction"}.` });
  }
  if (!limited) rows.push({ place: "open", where: rules.size ? "All other Discord servers" : "Any Discord server", who: "Everyone in the server" });
  else {
    // With nobody but people allowed in every server, that is what was asked for.
    if (!allowed.length && !everywhere.length) rows.push({ place: "none", where: "Allowed servers", who: "No one", fix: "Add a server, or disable the restriction by server." });
    const hours = Number(valueOf("ALLOWED_USER_SESSION_HOURS")) || 72;
    rows.push({ place: "other", where: allowed.length || !everywhere.length ? "All other servers" : "Any Discord server", who: everywhere.length ? `${users(everywhere.length)}, for up to ${hours} ${hours === 1 ? "hour" : "hours"} at a time` : "No one" });
  }

  const chats = valueOf("PERSONAL_CHATS");
  const row = (who: string, fix?: string): WhoRow => ({ place: "chat", where: "Personal chats", who, ...(fix ? { fix } : {}) });
  if (chats === "off") rows.push(row("No one"));
  else if (chats === "users") rows.push(inChats.length ? row(users(inChats.length)) : row("No one", "Add a user to the personal chats list."));
  else if (chats === "members") {
    const more = inChats.length ? users(inChats.length) : "";
    // Of a server with users of its own, only they.
    const lending = allowed.filter((s) => rules.get(s)?.length !== 0 || everywhere.length > 0);
    const who = `Members of the allowed servers${allowed.some((s) => rules.has(s)) ? " who can start it there" : ""}`;
    rows.push(lending.length ? row(`${who}${more && `, and ${more}`}`)
      : more ? row(more) : row("No one", allowed.length ? "Add a user to a server's list, or change the personal chat access." : "Add a server, or change the personal chat access."));
  } else rows.push(row("Everyone"));
  return rows;
}

/** Whether a setting is in use: what it hangs on is as it has to be, and that one in use itself, and so on up. */
export function applies(s: { only?: When }, of: (name: string) => SettingField | undefined, valueOf: (name: string) => string): boolean {
  const holds = (w: When): boolean => {
    if ("any" in w) return w.any.some(holds);
    if ("all" in w) return w.all.every(holds);
    const on = of(w.name);
    if (on && !applies(on, of, valueOf)) return false;
    const value = valueOf(w.name);
    return "filled" in w ? value !== "" : [w.is].flat().includes(value);
  };
  return !s.only || holds(s.only);
}

/** With the choices that mean something as things are, and the one chosen whatever it means. */
export function withChoices(s: SettingField, valueOf: (name: string) => string): SettingField {
  if (!s.choices?.some((c) => c.only)) return s;
  return { ...s, choices: s.choices.filter((c) => !c.only || c.value === valueOf(s.name) || applies(c, () => undefined, valueOf)) };
}
