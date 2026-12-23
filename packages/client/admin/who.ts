/**
 * Who can start the activity, and where, in words: worked out from the
 * settings as they are being changed, for the summary over them (Settings,
 * Access, and the introduction). The rules themselves are the server's
 * (services/guild-access.ts mayOpen); these are the same ones, said.
 */
import type { SettingField } from "./types";

export interface WhoRow {
  place: "server" | "other" | "chat";
  where: string;
  who: string;
  /** Nobody can, for want of a name on a list whose limit is on: what to do about it. */
  fix?: string;
}

const ids = (value: string) => value.split(",").filter(Boolean);
const users = (n: number) => `${n} ${n === 1 ? "user" : "users"}`;

export function whoCanStart(valueOf: (name: string) => string): WhoRow[] {
  const on = (name: string) => valueOf(name) === "on";
  const servers = ids(valueOf("ALLOWED_GUILD_IDS"));
  const people = ids(valueOf("ALLOWED_USER_IDS"));
  const every = ids(valueOf("ANY_SERVER_USER_IDS"));
  const inChats = ids(valueOf("PERSONAL_CHAT_USER_IDS"));
  const [limitServers, limitUsers] = [on("LIMIT_SERVERS"), on("LIMIT_USERS")];
  const rows: WhoRow[] = [];

  // In a server of theirs, the people allowed in every server count with the ones on the list.
  const listed = limitUsers ? new Set([...people, ...(limitServers ? every : [])]).size : null;
  const inServer: Pick<WhoRow, "who" | "fix"> = listed === null ? { who: "Everyone in the server" }
    : listed ? { who: users(listed) } : { who: "Nobody", fix: "Add a user, or turn off Limit users." };
  if (!limitServers) rows.push({ place: "server", where: "Any Discord server", ...inServer });
  else {
    rows.push(servers.length
      ? { place: "server", where: servers.length === 1 ? "The allowed server" : `The ${servers.length} allowed servers`, ...inServer }
      : { place: "server", where: "The allowed servers", who: "No servers are listed", fix: "Add a server, or turn off Limit servers." });
    const hours = Number(valueOf("ALLOWED_USER_SESSION_HOURS")) || 72;
    rows.push({ place: "other", where: "All other servers", who: every.length ? `${users(every.length)}, for up to ${hours} ${hours === 1 ? "hour" : "hours"} at a time` : "Nobody" });
  }

  const chats = valueOf("PERSONAL_CHATS");
  const row = (who: string, fix?: string): WhoRow => ({ place: "chat", where: "Personal chats", who, ...(fix ? { fix } : {}) });
  if (chats === "off") rows.push(row("Nobody"));
  else if (chats === "users") rows.push(inChats.length ? row(users(inChats.length)) : row("Nobody", "Add a user under personal chats."));
  // Members of the allowed servers, while every server is allowed: anybody.
  else if (chats === "members" && limitServers) {
    const more = inChats.length ? users(inChats.length) : "";
    rows.push(servers.length ? row(`Members of the allowed servers${more && `, and ${more}`}`)
      : more ? row(more) : row("Nobody", "Add a server, or choose who can start it in personal chats."));
  } else rows.push(row("Everyone"));
  return rows;
}

type Only = NonNullable<SettingField["only"]>;

/** Whether what a setting hangs on is as it has to be, and that one's own, and so on up. */
export function applies(s: { only?: Only }, of: (name: string) => SettingField | undefined, valueOf: (name: string) => string): boolean {
  if (!s.only) return true;
  const on = of(s.only.name);
  if (on && !applies(on, of, valueOf)) return false;
  const value = valueOf(s.only.name);
  return "filled" in s.only ? value !== "" : [s.only.is].flat().includes(value);
}

/** With the choices that mean something as things are, and the one chosen whatever it means. */
export function withChoices(s: SettingField, valueOf: (name: string) => string): SettingField {
  if (!s.choices?.some((c) => c.only)) return s;
  return { ...s, choices: s.choices.filter((c) => !c.only || c.value === valueOf(s.name) || applies(c, () => undefined, valueOf)) };
}
