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
 * Who may start it is said for each place on its own (22 December). Servers
 * can be limited to the ones on a list (LIMIT_SERVERS, ALLOWED_GUILD_IDS), and
 * each server can be limited to people of its own (SERVER_USER_IDS): one that
 * isn't is everybody's in it. A limit with nobody on its list lets nobody in.
 * ANY_SERVER_USER_IDS and USER_SERVER_IDS are the exceptions to both: people
 * who may start it in every server, and people who may in the servers named
 * for them. They only ever add: nobody loses anything by one. Personal chats
 * have their own say (PERSONAL_CHATS), and their own list.
 *
 * Whoever may start it brings the others with them: anybody there may join
 * what they started, for as long as anyone is in it (open-instances.ts).
 *
 * Whoever is kept out is told why, for the place they are in and what is
 * limited there, and what they can do about it: the refusals at the end.
 */
import { liveSettings } from "./live-settings.js";
import { idList, personalChatsWord, serverHours, serverUserLists, type PersonalChats } from "./settings-schema.js";

/** Who may start the activity, and where, as the settings have it. A list whose limit is off is empty here. */
export interface Access {
  /** LIMIT_SERVERS: only in the servers on their list. Unsaid, it is on where there is one. */
  limitServers: boolean;
  servers: ReadonlySet<string>;
  /** SERVER_USER_IDS: the servers where only some people may, and who they are. Not in here, everybody in it may. */
  serverUsers: ReadonlyMap<string, ReadonlySet<string>>;
  /** ANY_SERVER_USER_IDS: in every server, whatever is limited there. */
  anyServerUsers: ReadonlySet<string>;
  /** USER_SERVER_IDS: the servers a person may start it in, whatever is limited there. */
  userServers: ReadonlyMap<string, ReadonlySet<string>>;
  /** PERSONAL_CHATS. Unsaid, it is as it always was: anyone's where nothing is limited, off where something is. */
  personal: PersonalChats;
  personalUsers: ReadonlySet<string>;
  /** For `members`: the servers whose members may, the ones on their list whether servers are limited or not. One with users of its own lends it to those only (startsIn). */
  memberServers: ReadonlySet<string>;
  /**
   * How long one may run, by where it is: null for as long as anybody likes.
   * `user`: in a server that isn't on the list, where only somebody with
   * additional access can have started it (ALLOWED_USER_SESSION_HOURS).
   * `chat`: in a personal chat that isn't everybody's, with people in it who
   * may not start it there (PERSONAL_CHAT_SESSION_HOURS). `servers`: in one
   * with users of its own, each its own (SERVER_SESSION_HOURS).
   */
  limits: { user: number | null; chat: number | null; servers: ReadonlyMap<string, number> };
}
/** No time limit, whichever word a compose file has for it. */
const NO_LIMIT = ["off", "0", "no", "none", "false"];

export function readAccess(setting: (name: string) => string | undefined): Access {
  const list = (name: string) => idList(setting(name) ?? "");
  const limited = (name: string, of: string[]) => {
    const said = (setting(name) ?? "").trim().toLowerCase();
    return said ? ["1", "on", "true", "yes"].includes(said) : of.length > 0;
  };
  const servers = list("ALLOWED_GUILD_IDS");
  const limitServers = limited("LIMIT_SERVERS", servers);
  const serverUsers = new Map([...serverUserLists(setting("SERVER_USER_IDS") ?? "")].map(([server, users]) => [server, new Set(users)] as const));
  const personal = personalChatsWord(setting("PERSONAL_CHATS")) ?? (limitServers || serverUsers.size > 0 ? "off" : "everyone");
  const HOUR = 3_600_000;
  const limit = (name: string, standard: number): number | null => {
    const said = setting(name)?.trim().toLowerCase() || String(standard);
    if (NO_LIMIT.includes(said)) return null;
    const hours = Number(said);
    return (Number.isFinite(hours) ? Math.max(1, hours) : standard) * HOUR;
  };
  // Kept while a limit is off, for turning it on again, and gone by nowhere.
  const when = (on: boolean, ids: string[]) => new Set(on ? ids : []);
  return {
    limitServers, servers: when(limitServers, servers), serverUsers,
    anyServerUsers: when(limitServers || serverUsers.size > 0, list("ANY_SERVER_USER_IDS")),
    userServers: new Map(limitServers || serverUsers.size > 0
      ? [...serverUserLists(setting("USER_SERVER_IDS") ?? "")].filter(([, theirs]) => theirs.length > 0).map(([user, theirs]) => [user, new Set(theirs)] as const) : []),
    personal, personalUsers: when(personal === "users" || personal === "members", list("PERSONAL_CHAT_USER_IDS")),
    memberServers: when(personal === "members", servers),
    limits: {
      user: limit("ALLOWED_USER_SESSION_HOURS", 72), chat: limit("PERSONAL_CHAT_SESSION_HOURS", 24),
      servers: new Map([...serverHours(setting("SERVER_SESSION_HOURS") ?? "")].map(([server, hours]) => [server, hours * HOUR] as const)),
    },
  };
}
let access: Access;

/** What decides who may use the activity: whoever keeps count of that goes by these too. */
export const ACCESS_SETTINGS = [
  "LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "SERVER_USER_IDS", "ANY_SERVER_USER_IDS", "USER_SERVER_IDS", "ALLOWED_USER_SESSION_HOURS",
  "SERVER_SESSION_HOURS", "PERSONAL_CHATS", "PERSONAL_CHAT_USER_IDS", "PERSONAL_CHAT_SESSION_HOURS",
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
  return a.limitServers || a.serverUsers.size > 0 || a.personal === "users" || a.personal === "members";
}

/** One the activity may be used in: any, while servers aren't limited. */
export function serverListed(guildId: string | null | undefined, a: Access = access): boolean {
  return !a.limitServers || (!!guildId && a.servers.has(guildId));
}

/** Whether everybody there may start it: in a server, or in a personal chat (null). */
export function openToAll(guildId: string | null, a: Access = access): boolean {
  return guildId ? serverListed(guildId, a) && !a.serverUsers.has(guildId) : a.personal === "everyone";
}

/** Whether this person may start it there beyond what the server itself allows: in every server, or in this one. */
export function allowedBeyond(userId: string, guildId: string, a: Access = access): boolean {
  return a.anyServerUsers.has(userId) || !!a.userServers.get(userId)?.has(guildId);
}
/** Whether there is anybody like that for a server. */
const someBeyond = (guildId: string, a: Access) => a.anyServerUsers.size > 0 || someSelected(guildId, a);
/** Whether this server was selected for anybody. */
const someSelected = (guildId: string, a: Access) => [...a.userServers.values()].some((theirs) => theirs.has(guildId));

/** Whether a member of this server may start it there: anybody in it, or, where it has users of its own, only they. */
function startsIn(guildId: string, userId: string, a: Access): boolean {
  const own = a.serverUsers.get(guildId);
  return !own || own.has(userId) || allowedBeyond(userId, guildId, a);
}

/**
 * Whether this person may start it there, and for a personal chat which
 * allowed server lets them, when that is what does. `memberOf` is the servers
 * they are in, as Discord has it. Null: only join, once somebody else has.
 */
export function mayOpen(userId: string, guildId: string | null, memberOf: readonly string[], a: Access = access): { viaGuild: string | null } | null {
  const own = { viaGuild: null };
  if (openToAll(guildId, a)) return own;
  if (guildId) return allowedBeyond(userId, guildId, a) || (serverListed(guildId, a) && !!a.serverUsers.get(guildId)?.has(userId)) ? own : null;
  // As a member first: taken off the list of people, they still are one. Being
  // in a server that is limited to users of its own isn't enough: it takes
  // being one of them (23 December).
  const viaGuild = memberOf.find((g) => a.memberServers.has(g) && startsIn(g, userId, a));
  return viaGuild ? { viaGuild } : a.personalUsers.has(userId) ? own : null;
}

/** Whether there is anybody who may start it where not everyone may, for the others to join. */
export function someMayOpen(guildId: string | null, a: Access = access): boolean {
  if (guildId) return someBeyond(guildId, a) || (serverListed(guildId, a) && (a.serverUsers.get(guildId)?.size ?? 0) > 0);
  return a.personalUsers.size > 0 || membersMay(a);
}
/** Whether being a member of some allowed server lets anybody start it in a personal chat. */
function membersMay(a: Access): boolean {
  return [...a.memberServers].some((g) => a.serverUsers.get(g)?.size !== 0 || someBeyond(g, a));
}
/** Whether any of those servers has users of its own: then it isn't all of its members. */
const someMembersOnly = (a: Access) => [...a.memberServers].some((g) => a.serverUsers.has(g));

/** Whether somebody in none of the allowed servers could be anywhere they may use it. */
export function onlyInListedServers(a: Access = access): boolean {
  return a.limitServers && a.anyServerUsers.size === 0 && a.personal === "off"
    && ![...a.userServers.values()].some((theirs) => [...theirs].some((g) => !a.servers.has(g)));
}

/**
 * How long one may run there; null for no limit, as wherever everybody may
 * start it. It goes by the place alone: in a server with users of its own,
 * its own limit is for whoever started it, with additional access too.
 */
export function limitMsIn(guildId: string | null, a: Access = access): number | null {
  if (openToAll(guildId, a)) return null;
  if (!guildId) return a.limits.chat;
  return serverListed(guildId, a) ? a.limits.servers.get(guildId) ?? null : a.limits.user;
}

/** Who may start it, for the line in the log as the server starts. */
export function accessInWords(a: Access = access): string {
  const people = (n: number) => `${n} user${n === 1 ? "" : "s"}`;
  const personal = { off: "off", everyone: "everyone", users: people(a.personalUsers.size), members: `members of the allowed servers${someMembersOnly(a) ? " who may start it there" : ""} and ${people(a.personalUsers.size)}` }[a.personal];
  const limited = [...a.serverUsers].filter(([server]) => serverListed(server, a)).map(([, users]) => users.size);
  return [
    a.limitServers ? `servers limited to ${a.servers.size}` : "any server",
    limited.length ? `${limited.length} of them limited to users of their own (${limited.slice(0, 10).join(", ")}${limited.length > 10 ? ", …" : ""})` : "everyone in it",
    ...(a.anyServerUsers.size ? [`${people(a.anyServerUsers.size)} in every server`] : []),
    ...(a.userServers.size ? [`${people(a.userServers.size)} in servers selected for them`] : []),
    `personal chats: ${personal}`,
  ].join("; ");
}

/** What the player shows: a heading by the error's `code` (the client's lib/refusals), and words for a person. */
export interface Refusal {
  code: "guild-not-permitted" | "user-not-permitted" | "dm-not-permitted" | "session-timed-out" | "session-ended" | "access-ended" | "membership-unverified";
  error: string;
}

const ASK = "Please contact the owner to request access.";
/** Where they could go instead of a personal chat. */
const inAServer = () => (access.limitServers ? "an authorized Discord server" : "a Discord server");

/**
 * Kept out of a server: it isn't an allowed one, or it is and they aren't
 * among those who may start it there. That they can join what somebody else
 * starts is said only where there is somebody who could. Null: in none of the
 * allowed servers, wherever they are. A server that isn't allowed and was
 * selected for some users isn't said to be closed; nor is somebody with
 * servers selected for them (`userId`) told only that this isn't one.
 */
export function serverRefusal(guildId: string | null | undefined, userId?: string | null): Refusal {
  if (!guildId) return { code: "guild-not-permitted", error: `You are not a member of a Discord server that is authorized to use this activity. ${ASK}` };
  const somebody = someMayOpen(guildId);
  const join = "You can join once an authorized user starts it, or contact the owner to request access.";
  if (!serverListed(guildId)) {
    if (someSelected(guildId, access)) {
      return { code: "user-not-permitted", error: "Only selected users can start this activity in this server. You can join once one of them starts it, or contact the owner to request access." };
    }
    if (userId && access.userServers.has(userId)) {
      return { code: "user-not-permitted", error: `Your access to this activity does not include this server. ${somebody ? join : "Please start it in a server where you have access, or contact the owner."}` };
    }
    return { code: "guild-not-permitted", error: `This Discord server is not authorized to use this activity. ${somebody ? join : ASK}` };
  }
  return {
    code: "user-not-permitted",
    error: somebody ? `You are not on this server's list of users who can start this activity. ${join}`
      : `No users are authorized to start this activity in this server yet. ${ASK}`,
  };
}

export function personalChatRefusal(): Refusal {
  const { personal, personalUsers } = access;
  if (personal === "off") {
    return { code: "dm-not-permitted", error: `This activity is not available in direct messages or group calls. Please start it from ${inAServer()}.` };
  }
  if (!someMayOpen(null)) {
    return { code: "user-not-permitted", error: `No users are authorized to start this activity in personal chats yet. Please start it from ${inAServer()}.` };
  }
  // Members, where there is a server to be a member of: the people on the list beside them may too.
  const members = membersMay(access);
  const who = !members ? "You are not on the list of users who can start this activity in personal chats."
    : someMembersOnly(access) ? `Only users who can start this activity in an authorized Discord server${personalUsers.size ? ", and selected users," : ""} can start it in personal chats.`
    : `Only members of an authorized Discord server${personalUsers.size ? " and selected users" : ""} can start this activity in personal chats.`;
  return { code: "user-not-permitted", error: `${who} You can join once ${members ? "one of them" : "an authorized user"} starts it.` };
}

/** Discord didn't say which servers they are in, which is what would let them in. */
export function unknownMembershipRefusal(): Refusal {
  return { code: "membership-unverified", error: "Discord could not confirm which servers you belong to. Please close the activity and start it again." };
}

/**
 * Not shown by Discord to be where they say they are. `may`: they may start
 * it there, or it is open for them to join, so that is all that keeps them
 * out; else it is said of the place, where that keeps them out too.
 */
export function placeRefusal(guildId: string | null, may = false, userId?: string | null): Refusal {
  if (!may && (guildId ? !serverListed(guildId) : !openToAll(null))) return guildId ? serverRefusal(guildId, userId) : personalChatRefusal();
  return { code: "membership-unverified", error: `Discord could not confirm that you are in this ${guildId ? "server" : "chat"}. Please close the activity and start it again.` };
}

/** Of one that ended because everybody left, for somebody who comes back to it and may not start it. */
export function leftRefusal(guildId: string | null, userId?: string | null): Refusal {
  if (!someMayOpen(guildId)) return guildId ? serverRefusal(guildId, userId) : personalChatRefusal();
  return { code: "session-ended", error: "This session ended after everyone left. You can join again once an authorized user restarts it." };
}

/**
 * Of one that was open and may no longer be, for whoever was in it: whether
 * the `server` was taken off the list, whoever started it (`opener`) may no
 * longer, or a `limit` is new where anybody could until now.
 */
export function endedRefusal(guildId: string | null, why: "server" | "opener" | "limit"): Refusal {
  const then = someMayOpen(guildId) ? "An authorized user must start it again." : ASK;
  const said = (error: string): Refusal => ({ code: "access-ended", error });
  // Some users keep it where the server was selected for them: it is limited to those, not closed.
  const closed = !!guildId && !serverListed(guildId) && !someSelected(guildId, access);
  if (closed && why !== "opener") return said(`This Discord server no longer has access to this activity. ${then}`);
  if (!guildId && access.personal === "off") return said(`This activity is no longer available in personal chats. Please start it from ${inAServer()}.`);
  const where = guildId ? "in this server" : "in personal chats";
  if (why === "opener") return said(`The user who started this session no longer has access ${where}. ${then}`);
  const to = guildId || !membersMay(access) || someMembersOnly(access) ? "selected users" : `members of authorized Discord servers${access.personalUsers.size ? " and selected users" : ""}`;
  return said(`Access to this activity ${where} is now limited to ${to}. ${then}`);
}

export function timedOutRefusal(guildId: string | null): Refusal {
  // Lifted or changed since, what it was isn't known any more.
  const limit = limitMsIn(guildId);
  const hours = limit === null ? null : Math.round(limit / 3_600_000);
  return {
    code: "session-timed-out",
    error: `This session timed out${hours === null ? "" : ` after ${hours} hour${hours === 1 ? "" : "s"}, the limit in ${guildId ? "this server" : "personal chats"}`}. An authorized user must restart the activity to continue.`,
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
