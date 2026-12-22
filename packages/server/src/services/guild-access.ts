/**
 * Who may use the activity, and where, in one place.
 *
 * Until 11 December the allowlist was checked only at /register, and nothing
 * else asked whether a session had passed it: /api/token gave a working session
 * to any Discord account, so the library, streams, history and the sync socket
 * were all open to a server that wasn't on the list, or to someone who never
 * opened the activity at all. Now a session is usable only once /register has
 * let it into an activity somewhere allowed (see grantSession in
 * middleware/auth.ts), and every route and socket asks sessionPermitted.
 *
 * There are two lists (21 December). ALLOWED_GUILD_IDS: every member of these
 * servers, there. ALLOWED_USER_IDS: these people anywhere, in any server or
 * personal chat, and with them whoever joins what they started, for as long
 * as anyone is in it (open-instances.ts). The bot is private, so without the
 * second list only somebody on its Discord team could open it outside the
 * servers on the first.
 *
 * Whether the lists are gone by at all is a setting of its own (22 December),
 * ACCESS_LISTS, off unless turned on: anyone may use the activity, in any
 * server. Until then having a list was what turned it on, so taking the last
 * name off one opened the activity to everybody. A server set up before then
 * with a list has it on (settings-store.ts).
 */
import { liveSettings } from "./live-settings.js";
import { idList } from "./settings-schema.js";

/** Who may use the activity and where, as the settings have it. */
export interface Access {
  guilds: ReadonlySet<string>;
  users: ReadonlySet<string>;
  /** ACCESS_LISTS: only who is on the lists may start it. Off, both are empty here. Unsaid, it is on where there is a list. */
  restricted: boolean;
  /** ALLOW_PERSONAL_CHATS. Unsaid, it is as it always was: on where anyone may use the activity, off where they may not. */
  personalChats: boolean;
  limitMs: number;
}
export function readAccess(setting: (name: string) => string | undefined): Access {
  const yes = (word: string) => ["1", "on", "true", "yes"].includes(word);
  const listed = [idList(setting("ALLOWED_GUILD_IDS") ?? ""), idList(setting("ALLOWED_USER_IDS") ?? "")] as const;
  const lists = (setting("ACCESS_LISTS") ?? "").trim().toLowerCase();
  const restricted = lists ? yes(lists) : listed.some((l) => l.length > 0);
  // Kept while it is off, for turning it on again, and gone by nowhere.
  const [guilds, users] = listed.map((l) => new Set(restricted ? l : [])) as [Set<string>, Set<string>];
  const said = (setting("ALLOW_PERSONAL_CHATS") ?? "").trim().toLowerCase();
  const hours = Number(setting("ALLOWED_USER_SESSION_HOURS")?.trim() || 72);
  return {
    guilds, users, restricted, personalChats: said ? yes(said) : !restricted,
    limitMs: (Number.isFinite(hours) ? Math.max(1, hours) : 72) * 3_600_000,
  };
}
let access: Access;

/** What decides who may use the activity: whoever keeps count of that goes by these too. */
export const ACCESS_SETTINGS = ["ACCESS_LISTS", "ALLOWED_GUILD_IDS", "ALLOWED_USER_IDS", "ALLOW_PERSONAL_CHATS", "ALLOWED_USER_SESSION_HOURS"] as const;
liveSettings(ACCESS_SETTINGS, () => {
  access = readAccess((name) => process.env[name]);
});

/** Whether anyone is kept out (Access.restricted). */
export function accessRestricted(): boolean {
  return access.restricted;
}

/** In force now. */
export function accessNow(): Access {
  return access;
}

export function allowedCounts(): { servers: number; users: number } {
  return { servers: access.guilds.size, users: access.users.size };
}

export function guildAllowed(guildId: string | null | undefined): boolean {
  if (!accessRestricted()) return true;
  return !!guildId && access.guilds.has(guildId);
}

/** On the list of people who may start the activity anywhere. */
export function userAllowed(userId: string | null | undefined): boolean {
  return !!userId && access.users.has(userId);
}

/** Direct messages and group calls (Access.personalChats). */
export function personalChatsOn(): boolean {
  return access.personalChats;
}

/** Whether an activity could be open anywhere that isn't an allowed server. */
export function openElsewhere(): boolean {
  return access.users.size > 0 || personalChatsOn();
}

/** How long one an allowed user started may run in a server that isn't on the list. */
export function otherServerLimitMs(): number {
  return access.limitMs;
}

/** What the player shows: the error's `code`, and words for a person. */
export interface Refusal {
  code: "guild-not-permitted" | "dm-not-permitted" | "session-timed-out";
  error: string;
}

export function guildRefusal(): Refusal {
  return {
    code: "guild-not-permitted",
    error: access.users.size > 0
      ? "This activity is not available in this Discord server. It can be used here once someone with access has started it. Please contact the owner to request access, or launch the activity from an approved server."
      : "This activity is not available in this Discord server. Access is limited to servers approved by the activity's owner. Please contact the owner to request access, or launch the activity from an approved server.",
  };
}

export function personalChatRefusal(): Refusal {
  return {
    code: "dm-not-permitted",
    error: openElsewhere()
      ? "This activity can be used in this chat once someone with access has started it. Please contact the owner to request access, or launch the activity from an approved server."
      : "This activity cannot be used in direct messages or group calls. Please launch it from a channel in a Discord server that has access.",
  };
}

export function timedOutRefusal(): Refusal {
  const hours = Math.round(access.limitMs / 3_600_000);
  return {
    code: "session-timed-out",
    error: `This session has timed out after ${hours} hour${hours === 1 ? "" : "s"}. Please close the activity and restart it to continue. In this server, it must be restarted by someone with access.`,
  };
}

/**
 * Where Discord says an instance is, read from its id:
 * "i-<launch>-gc-<guild>-<channel>" in a server's channel. Anything else (a
 * DM or group call) has no guild. The id is the client's word, so this only
 * catches a claim that contradicts itself: a guild or channel that isn't the
 * one the id names.
 */
export function instanceLocation(instanceId: string): { guildId: string; channelId: string } | null {
  const m = /-gc-(\d{5,25})-(\d{5,25})$/.exec(instanceId);
  return m ? { guildId: m[1]!, channelId: m[2]! } : null;
}
