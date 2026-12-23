/**
 * What saving a change would do to people, asked before it is saved: said on
 * the dashboard, which saves it once whoever is there says so.
 *
 * Most changes need no question. A stream keeps what it was started with, so
 * a new bitrate or another engine is for the ones after it. What is asked
 * about ends something for somebody, or keeps everybody out: a session that
 * would no longer be allowed, a Plex server that doesn't answer or is another
 * one, a Discord application that isn't the one people have open.
 */
import { signedByDiscordSeen, proxyAuthRequired } from "../middleware/proxy-auth.js";
import { accessNow, ACCESS_SETTINGS, openToAll, readAccess, someMayOpen, type Access } from "./guild-access.js";
import { identityOf, plexServerId } from "./plex-server.js";
import { askPlex, checkSetting, inForce } from "./settings-checks.js";
import { peopleNow, roomsEndedBy } from "./sync.js";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whether anybody at all can start it in a server. */
const inServers = (a: Access) => (a.limitServers && a.servers.size > 0 && (!a.limitUsers || a.users.size > 0))
  || a.anyServerUsers.size > 0 || (!a.limitServers && (!a.limitUsers || a.users.size > 0));
const inChats = (a: Access) => openToAll(null, a) || someMayOpen(null, a);

/** Where nobody could start it any more, and somebody could until now: an empty list with its limit on. */
function nobodyLeft(had: Access, next: Access): string[] {
  const missing = [...(next.limitServers && !next.servers.size ? ["a server"] : []), ...(next.limitUsers && !next.users.size ? ["a user"] : [])].join(" and ");
  const servers = inServers(had) && !inServers(next);
  // Turned off is what was asked for, and says so itself.
  const chats = next.personal !== "off" && inChats(had) && !inChats(next);
  if (servers && !inChats(next)) return [`Nobody will be able to start the activity until you add ${missing}.`];
  return [
    ...(servers ? [`Nobody will be able to start the activity in Discord servers until you add ${missing}.`] : []),
    ...(chats ? ["Nobody will be able to start the activity in personal chats until you add a user."] : []),
  ];
}

/** What a limit turned on comes to, and who may start it beside it: as mayOpen has it (guild-access.ts). */
function limitsInWords(a: Access): string {
  const servers = !a.limitServers || a.servers.size > 0;
  const users = !a.limitUsers || a.users.size > 0;
  const beside = a.anyServerUsers.size > 0;
  const first = !servers || !users ? "After this change, only the users allowed in every server can start the activity in a server."
    : a.limitServers && a.limitUsers ? "After this change, only the users you listed can start the activity, in the servers you listed."
      : a.limitServers ? "After this change, the activity can only be started in the servers you listed."
        : "After this change, only the users you listed can start the activity in a server.";
  const chats = a.personal === "everyone" ? "Everyone"
    : [a.memberServers.size ? "members of the allowed servers" : "", a.personalUsers.size ? "the users you selected" : ""].filter(Boolean).join(" and ");
  return [
    first,
    beside && servers && users ? "The users allowed in every server can also start it, in any server." : "",
    chats ? `${chats[0]!.toUpperCase()}${chats.slice(1)} can start it in personal chats.` : "",
  ].filter(Boolean).join(" ");
}

/** `next` is every setting the page sent, as the environment would have it. */
export async function settingsEffects(next: ReadonlyMap<string, string>, nameOf: (guildId: string) => string | null): Promise<string[]> {
  const to = (name: string) => next.get(name)?.trim() ?? inForce(name);
  const changed = (...names: string[]) => names.some((n) => to(n) !== inForce(n));
  const said: string[] = [];
  const { people, playing } = peopleNow();

  if (changed(...ACCESS_SETTINGS)) {
    const had = accessNow();
    // A list on its own turns nothing on (settings-store.ts saveSettings).
    const unsaid: Record<string, string> = { LIMIT_SERVERS: had.limitServers ? "1" : "0", LIMIT_USERS: had.limitUsers ? "1" : "0", PERSONAL_CHATS: had.personal };
    const access = readAccess((name) => to(name) || unsaid[name] || "");
    const ended = roomsEndedBy(access);
    if (ended.length) {
      const inThem = ended.reduce((n, r) => n + r.people, 0);
      const where = [...new Set(ended.map((r) => (r.guildId ? nameOf(r.guildId) ?? `server ${r.guildId}` : "a personal chat")))];
      const names = where.length > 3 ? `${where.slice(0, 3).join(", ")} and ${where.length - 3} more` : where.join(", ");
      said.push(`${count(ended.length, "session")} in use by ${count(inThem, "person", "people")} will end: ${names}. Everyone there will be told that access has ended.`);
    }
    said.push(...nobodyLeft(had, access));
    if (inServers(access) && ((access.limitServers && !had.limitServers) || (access.limitUsers && !had.limitUsers))) said.push(limitsInWords(access));
  }

  if (changed("DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET")) {
    const discord = await checkSetting("discord", to);
    if (discord && !discord.ok) said.push(`${discord.text}. Nobody new will be able to sign in until this is corrected.`);
    if (people > 0 && changed("DISCORD_CLIENT_ID")) {
      said.push(`${count(people, "person is", "people are")} using the activity and can continue. After leaving, they will need to open it through the new application.`);
    }
  }

  if (to("DISCORD_PROXY_AUTH") && !proxyAuthRequired() && !signedByDiscordSeen()) {
    said.push("No signed requests have arrived from Discord since the server started. Turn on Proxy Authentication for your application in the Discord Developer Portal first, or nobody will be able to open the activity.");
  }

  if (changed("PLEX_URL", "PLEX_TOKEN")) {
    const plex = await checkSetting("plex", to);
    if (plex && !plex.ok) {
      said.push(`${plex.text}. Nobody will be able to browse or start a title until this is corrected.`);
    } else {
      const was = plexServerId();
      const id = was && playing > 0 ? await identityOf(askPlex(to, "/identity")) : null;
      if (id && id !== was) {
        said.push(`This is a different Plex server. ${count(playing, "session")} now playing will stop and return to the library, with a message that it has changed.`);
      }
    }
  }
  return said;
}
