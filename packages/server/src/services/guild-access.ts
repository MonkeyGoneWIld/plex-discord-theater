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
 * Who may start it is said for each place on its own (22 December). In a
 * server, two limits, each with a switch and a list, off unless turned on:
 * which servers (LIMIT_SERVERS, ALLOWED_GUILD_IDS), and which people in them
 * (LIMIT_USERS, ALLOWED_USER_IDS). With both on it takes a listed person in a
 * listed server; a limit that is on with nobody on its list lets nobody in.
 * ANY_SERVER_USER_IDS are the exception to both: people who may start it in
 * every server. Personal chats have their own say (PERSONAL_CHATS), and their
 * own list.
 *
 * Whoever may start it brings the others with them: anybody there may join
 * what they started, for as long as anyone is in it (open-instances.ts).
 *
 * For a day before that there was one switch for both lists (ACCESS_LISTS),
 * and being on either was enough: with the servers' list filled in, an empty
 * list of people kept nobody out. settings-store.ts reads those settings as
 * these, with nobody gaining or losing anything by it.
 */
import { liveSettings } from "./live-settings.js";
import { idList, personalChatsWord, type PersonalChats } from "./settings-schema.js";

/** Who may start the activity, and where, as the settings have it. A list whose limit is off is empty here. */
export interface Access {
  /** LIMIT_SERVERS: only in the servers on their list. Unsaid, it is on where there is one. */
  limitServers: boolean;
  servers: ReadonlySet<string>;
  /** LIMIT_USERS: in a server, only the people on their list. Unsaid, it is on where there is one. */
  limitUsers: boolean;
  users: ReadonlySet<string>;
  /** ANY_SERVER_USER_IDS: in every server, whatever is limited there. */
  anyServerUsers: ReadonlySet<string>;
  /** PERSONAL_CHATS. Unsaid, it is as it always was: anyone's where nothing is limited, off where something is. */
  personal: PersonalChats;
  personalUsers: ReadonlySet<string>;
  /** For `members`: the servers whose members may, the ones on their list whether servers are limited or not. */
  memberServers: ReadonlySet<string>;
  /** How long one may run in a server that isn't on the list. */
  limitMs: number;
}
export function readAccess(setting: (name: string) => string | undefined): Access {
  const list = (name: string) => idList(setting(name) ?? "");
  const limited = (name: string, of: string[]) => {
    const said = (setting(name) ?? "").trim().toLowerCase();
    return said ? ["1", "on", "true", "yes"].includes(said) : of.length > 0;
  };
  const servers = list("ALLOWED_GUILD_IDS");
  const users = list("ALLOWED_USER_IDS");
  const limitServers = limited("LIMIT_SERVERS", servers);
  const limitUsers = limited("LIMIT_USERS", users);
  const personal = personalChatsWord(setting("PERSONAL_CHATS")) ?? (limitServers || limitUsers ? "off" : "everyone");
  const hours = Number(setting("ALLOWED_USER_SESSION_HOURS")?.trim() || 72);
  // Kept while a limit is off, for turning it on again, and gone by nowhere.
  const when = (on: boolean, ids: string[]) => new Set(on ? ids : []);
  return {
    limitServers, servers: when(limitServers, servers),
    limitUsers, users: when(limitUsers, users),
    anyServerUsers: when(limitServers || limitUsers, list("ANY_SERVER_USER_IDS")),
    personal, personalUsers: when(personal === "users" || personal === "members", list("PERSONAL_CHAT_USER_IDS")),
    memberServers: when(personal === "members", servers),
    limitMs: (Number.isFinite(hours) ? Math.max(1, hours) : 72) * 3_600_000,
  };
}
let access: Access;

/** What decides who may use the activity: whoever keeps count of that goes by these too. */
export const ACCESS_SETTINGS = [
  "LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "LIMIT_USERS", "ALLOWED_USER_IDS", "ANY_SERVER_USER_IDS", "ALLOWED_USER_SESSION_HOURS",
  "PERSONAL_CHATS", "PERSONAL_CHAT_USER_IDS",
] as const;
liveSettings(ACCESS_SETTINGS, () => {
  access = readAccess((name) => process.env[name]);
});

/** In force now. */
export function accessNow(): Access {
  return access;
}

/** Whether anywhere takes more than being there: with nothing limited, nobody's way in is asked about. */
export function accessRestricted(a: Access = access): boolean {
  return a.limitServers || a.limitUsers || a.personal === "users" || a.personal === "members";
}

/** One the activity may be used in: any, while servers aren't limited. */
export function serverListed(guildId: string | null | undefined, a: Access = access): boolean {
  return !a.limitServers || (!!guildId && a.servers.has(guildId));
}

/** Whether everybody there may start it: in a server, or in a personal chat (null). */
export function openToAll(guildId: string | null, a: Access = access): boolean {
  return guildId ? serverListed(guildId, a) && !a.limitUsers : a.personal === "everyone";
}

/**
 * Whether this person may start it there, and for a personal chat which
 * allowed server lets them, when that is what does. `memberOf` is the servers
 * they are in, as Discord has it. Null: only join, once somebody else has.
 */
export function mayOpen(userId: string, guildId: string | null, memberOf: readonly string[], a: Access = access): { viaGuild: string | null } | null {
  const own = { viaGuild: null };
  if (openToAll(guildId, a)) return own;
  if (guildId) return a.anyServerUsers.has(userId) || (serverListed(guildId, a) && a.users.has(userId)) ? own : null;
  // As a member first: taken off the list of people, they still are one.
  const viaGuild = memberOf.find((g) => a.memberServers.has(g));
  return viaGuild ? { viaGuild } : a.personalUsers.has(userId) ? own : null;
}

/** Whether there is anybody who may start it where not everyone may, for the others to join. */
export function someMayOpen(guildId: string | null, a: Access = access): boolean {
  if (guildId) return a.anyServerUsers.size > 0 || (serverListed(guildId, a) && a.users.size > 0);
  return a.personalUsers.size > 0 || a.memberServers.size > 0;
}

/** Whether somebody in none of the allowed servers could be anywhere they may use it. */
export function onlyInListedServers(a: Access = access): boolean {
  return a.limitServers && a.anyServerUsers.size === 0 && a.personal === "off";
}

/** How long one may run in a server that isn't on the list. */
export function otherServerLimitMs(): number {
  return access.limitMs;
}

/** Who may start it, for the line in the log as the server starts. */
export function accessInWords(a: Access = access): string {
  const people = (n: number) => `${n} user${n === 1 ? "" : "s"}`;
  const personal = { off: "off", everyone: "everyone", users: people(a.personalUsers.size), members: `members of the allowed servers and ${people(a.personalUsers.size)}` }[a.personal];
  return [
    a.limitServers ? `servers limited to ${a.servers.size}` : "any server",
    a.limitUsers ? `users limited to ${a.users.size}` : "everyone in it",
    ...(a.anyServerUsers.size ? [`${people(a.anyServerUsers.size)} in every server`] : []),
    `personal chats: ${personal}`,
  ].join("; ");
}

/** What the player shows: the error's `code`, and words for a person. */
export interface Refusal {
  code: "guild-not-permitted" | "user-not-permitted" | "dm-not-permitted" | "session-timed-out" | "membership-unverified";
  error: string;
}

const ASK_OWNER = "Please contact the owner to request access";

/** In a server: that it isn't an allowed one, or, in one that is, that they aren't among those who may start it. */
export function serverRefusal(guildId: string | null | undefined): Refusal {
  const joinLater = "It can be used here once someone with access has started it.";
  if (guildId && serverListed(guildId)) {
    return {
      code: "user-not-permitted",
      error: `You do not have access to start this activity. ${someMayOpen(guildId) ? `${joinLater} ` : ""}${ASK_OWNER}.`,
    };
  }
  return {
    code: "guild-not-permitted",
    error: `This activity is not available in this Discord server. ${access.anyServerUsers.size > 0 ? joinLater : "Access is limited to servers approved by the activity's owner."} ${ASK_OWNER}, or launch the activity from an approved server.`,
  };
}

export function personalChatRefusal(): Refusal {
  return {
    code: "dm-not-permitted",
    error: someMayOpen(null)
      ? `This activity can be used in this chat once someone with access has started it. ${ASK_OWNER}, or launch the activity from ${access.limitServers ? "an approved server" : "a Discord server"}.`
      : "This activity cannot be used in direct messages or group calls. Please launch it from a channel in a Discord server that has access.",
  };
}

/** Discord didn't say which servers they are in, which is what would let them in. */
export function unknownMembershipRefusal(): Refusal {
  return { code: "membership-unverified", error: "Couldn't check which Discord servers you're in. Close the activity and start it again." };
}

/** Not shown by Discord to be where they say they are: about the place only where that is what keeps them out. */
export function placeRefusal(guildId: string | null): Refusal {
  if (guildId ? !serverListed(guildId) : !openToAll(null)) return guildId ? serverRefusal(guildId) : personalChatRefusal();
  return { code: "membership-unverified", error: `Discord could not confirm that you are in this ${guildId ? "server" : "chat"}. Close the activity and start it again.` };
}

/** For whoever is in one as it ends: first that their access has ended, and only then what there is to do about it. */
export function endedInWords(r: Refusal): string {
  if (r.code === "session-timed-out") return r.error;
  return `Access to this activity has ended. ${r.error.replace(/^You do not have access to start this activity\. /, "")}`;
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
