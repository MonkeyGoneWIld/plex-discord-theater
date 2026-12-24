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
import { accessNow, ACCESS_SETTINGS, openToAll, readAccess, serverListed, someMayOpen, type Access } from "./guild-access.js";
import { identityOf, plexServerId } from "./plex-server.js";
import { askPlex, checkSetting, inForce } from "./settings-checks.js";
import { peopleNow, roomsEndedBy } from "./sync.js";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const inChats = (a: Access) => openToAll(null, a) || someMayOpen(null, a);
const names = (all: string[]) => (all.length > 3 ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more` : all.join(", "));

/** Where no one could start it any more, and somebody could until now: a limit whose list is empty. */
function nobodyLeft(had: Access, next: Access, nameOf: (guildId: string) => string): string[] {
  const said: string[] = [];
  if (next.anyServerUsers.size === 0) {
    if (next.limitServers && next.servers.size === 0) {
      if (!next.userServers.size && (!had.limitServers || had.servers.size > 0 || had.anyServerUsers.size > 0 || had.userServers.size > 0)) said.push("No one will be able to start the activity in Discord servers until you allow a server.");
    } else {
      const closed = (a: Access) => [...a.serverUsers.keys()].filter((g) => serverListed(g, a) && !someMayOpen(g, a));
      const was = closed(had);
      const now = closed(next).filter((g) => !was.includes(g));
      if (now.length) said.push(`No one will be able to start the activity in ${names(now.map(nameOf))} until you add a user to ${now.length === 1 ? "its list" : "their lists"}.`);
    }
  }
  // Turned off is what was asked for, and says so itself.
  if (next.personal !== "off" && inChats(had) && !inChats(next)) said.push("No one will be able to start the activity in personal chats until you add a user.");
  return said;
}

/** What limiting servers comes to, and who may start it beside them: as mayOpen has it (guild-access.ts). */
function limitInWords(a: Access): string {
  const chats = a.personal === "everyone" ? "everyone"
    : [a.memberServers.size ? `members of the allowed servers${[...a.memberServers].some((g) => a.serverUsers.has(g)) ? " who can start it there" : ""}` : "", a.personalUsers.size ? "the selected users" : ""].filter(Boolean).join(" and ");
  return [
    a.servers.size ? "The activity will only be available in the servers you have allowed."
      : "In Discord servers, only users with additional access will be able to start the activity.",
    a.servers.size && (a.anyServerUsers.size || a.userServers.size) ? "Users with additional access are not affected." : "",
    chats ? `In personal chats, ${chats} can start it.` : "",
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
    const unsaid: Record<string, string> = { LIMIT_SERVERS: had.limitServers ? "1" : "0", PERSONAL_CHATS: had.personal };
    const access = readAccess((name) => to(name) || unsaid[name] || "");
    const named = (guildId: string) => nameOf(guildId) ?? `server ${guildId}`;
    const ended = roomsEndedBy(access);
    if (ended.length) {
      const inThem = ended.reduce((n, r) => n + r.people, 0);
      const where = [...new Set(ended.map((r) => (r.guildId ? named(r.guildId) : "a personal chat")))];
      said.push(`${count(ended.length, "session")} in use by ${count(inThem, "person", "people")} will end: ${names(where)}. Everyone in ${ended.length === 1 ? "it" : "them"} will be told that access has ended.`);
    }
    said.push(...nobodyLeft(had, access, named));
    // With nobody able to start it in a server, that is said above.
    if (access.limitServers && !had.limitServers && (access.servers.size || access.anyServerUsers.size || access.userServers.size)) said.push(limitInWords(access));
  }

  if (changed("DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET")) {
    const discord = await checkSetting("discord", to);
    if (discord && !discord.ok) said.push(`${discord.text}. No one new will be able to sign in until this is corrected.`);
    if (changed("DISCORD_CLIENT_ID") && to("DISCORD_PUBLIC_KEY") && !changed("DISCORD_PUBLIC_KEY")) {
      said.push("The saved Discord public key belongs to the previous application. Enter the new application's public key, or clear the field to have it looked up. Otherwise, requests through Proxy Authentication will be refused.");
    }
    if (people > 0 && changed("DISCORD_CLIENT_ID")) {
      said.push(`${count(people, "person is", "people are")} using the activity and can continue. After leaving, they will need to open it through the new application.`);
    }
  }

  if (to("DISCORD_PROXY_AUTH") && !proxyAuthRequired() && !signedByDiscordSeen()) {
    said.push("No signed requests have arrived from Discord since the server started. Enable Proxy Authentication for your application in the Discord Developer Portal first. Otherwise, no one will be able to open the activity.");
  }

  if (changed("PLEX_URL", "PLEX_TOKEN")) {
    const plex = await checkSetting("plex", to);
    if (plex && !plex.ok) {
      said.push(`${plex.text}. No one will be able to browse or start a title until this is corrected.`);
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
