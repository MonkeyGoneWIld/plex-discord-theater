/**
 * Activities open somewhere not everybody may start one: in a server that
 * isn't on the list, in one where only some people may, or in a personal chat,
 * started by somebody who may (guild-access.ts).
 *
 * Whoever is there may join one of these and carry on with it, the one who
 * started it gone or not, until everyone has left. It also ends once it has
 * run as long as one may where it is (guild-access.ts limitMsIn), however full
 * it is: everyone in it is told that it timed out and has to be started again.
 * In a server that counts from when it was opened. In a personal chat it
 * counts from when somebody came who may not start it there (25 December): for
 * the people it is meant for there is no limit.
 *
 * Kept in the data folder, so a restart doesn't end what people are watching.
 * What time it was started is never moved: joining doesn't renew it, not even
 * for the one who started it.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import {
  accessNow, ACCESS_SETTINGS, endedRefusal, leftRefusal, limitMsIn, mayOpen, openToAll, personalChatRefusal, serverListed, serverRefusal, timedOutRefusal,
  type Access, type Refusal,
} from "./guild-access.js";
import { onSettings } from "./live-settings.js";
import { logEvent } from "./logger.js";

/** Empty this long, everyone has left: longer than a reload, a client update or this server's restart. */
export const EMPTY_FOR_MS = 10 * 60_000;
/** Ones that have ended are remembered this long, to say why to whoever comes back. */
const REMEMBER_MS = 7 * 24 * 3_600_000;
/** How often "someone is still here" is written down. */
const SEEN_EVERY_MS = 60_000;

/** `server`: its server was taken off the list. `access`: whoever opened it may no longer. */
export type EndedWhy = "timeout" | "left" | "access" | "server";
export interface OpenInstance {
  instanceId: string;
  /** Null in a personal chat. */
  guildId: string | null;
  channelId: string | null;
  openedBy: string;
  /** For somebody on no list of users, in a personal chat: the allowed server they are in. */
  viaGuild: string | null;
  openedAt: number;
  seenAt: number;
  /** In a personal chat: since when somebody has been in it who may not start it there, and when one last was. */
  guestSince: number | null;
  guestAt: number | null;
  endedAt: number | null;
  ended: EndedWhy | null;
}

const dbDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "../../data");
fs.mkdirSync(dbDir, { recursive: true });
const db = new Database(path.join(dbDir, "open-instances.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS open_instances (
    instance_id TEXT PRIMARY KEY,
    guild_id TEXT,
    channel_id TEXT,
    opened_by TEXT NOT NULL,
    via_guild TEXT,
    opened_at INTEGER NOT NULL,
    seen_at INTEGER NOT NULL,
    ended_at INTEGER,
    ended TEXT
  )
`);
for (const column of ["guest_since", "guest_at"]) {
  // Idempotent: a database made since has them.
  const has = (db.prepare("PRAGMA table_info(open_instances)").all() as Array<{ name: string }>).some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE open_instances ADD COLUMN ${column} INTEGER`);
}
const putStmt = db.prepare(`INSERT OR REPLACE INTO open_instances
  (instance_id, guild_id, channel_id, opened_by, via_guild, opened_at, seen_at, guest_since, guest_at, ended_at, ended) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const seenStmt = db.prepare("UPDATE open_instances SET seen_at = ?, guest_since = ?, guest_at = ? WHERE instance_id = ?");
const dropStmt = db.prepare("DELETE FROM open_instances WHERE instance_id = ?");

const instances = new Map<string, OpenInstance & { writtenAt: number }>();

function put(i: OpenInstance): void {
  try {
    putStmt.run(i.instanceId, i.guildId, i.channelId, i.openedBy, i.viaGuild, i.openedAt, i.seenAt, i.guestSince, i.guestAt, i.endedAt, i.ended);
  } catch {
    // Kept in memory; only a restart would forget it.
  }
}

/** Read what was open before. `now` stands for everyone's last sign: the time the server was down isn't theirs. */
export function loadOpenInstances(now = Date.now()): void {
  instances.clear();
  const rows = db.prepare("SELECT * FROM open_instances").all() as Array<{
    instance_id: string; guild_id: string | null; channel_id: string | null; opened_by: string; via_guild: string | null;
    opened_at: number; seen_at: number; guest_since: number | null; guest_at: number | null; ended_at: number | null; ended: string | null;
  }>;
  for (const r of rows) {
    if (r.ended_at !== null && now - r.ended_at > REMEMBER_MS) {
      dropStmt.run(r.instance_id);
      continue;
    }
    instances.set(r.instance_id, {
      instanceId: r.instance_id, guildId: r.guild_id, channelId: r.channel_id, openedBy: r.opened_by, viaGuild: r.via_guild,
      openedAt: r.opened_at, seenAt: r.ended_at === null ? now : r.seen_at, writtenAt: r.seen_at,
      guestSince: r.guest_since, guestAt: r.guest_since !== null && r.ended_at === null ? now : r.guest_at,
      endedAt: r.ended_at, ended: r.ended as EndedWhy | null,
    });
  }
}
loadOpenInstances();

function end(i: OpenInstance, why: EndedWhy, now: number): void {
  i.endedAt = now;
  i.ended = why;
  put(i);
  logEvent("Access", why === "timeout" ? "an activity reached the time limit there"
    : why === "left" ? "an activity started by somebody with access ended: everyone had left"
    : why === "server" ? "an activity ended: its server is no longer an allowed one"
    : "an activity ended: whoever started it no longer may", {
    instance: i.instanceId.slice(0, 12), guild: i.guildId ?? "personal chat", openedBy: i.openedBy,
    openH: Number(((now - i.openedAt) / 3_600_000).toFixed(1)),
  });
}

/** From when its time counts, or null while it doesn't: in a personal chat, with nobody in it but those who may start it there. */
function countedFrom(i: OpenInstance, now: number): number | null {
  if (i.guildId) return i.openedAt;
  return i.guestSince !== null && now - i.guestAt! < EMPTY_FOR_MS ? i.guestSince : null;
}

/** How it stands: open, why it ended, or null for one never opened here. */
export function instanceState(instanceId: string, now = Date.now()): "open" | EndedWhy | null {
  const i = instances.get(instanceId);
  if (!i) return null;
  if (i.ended) return i.ended;
  const [limit, since] = [limitMsIn(i.guildId), countedFrom(i, now)];
  if (limit !== null && since !== null && now - since >= limit) end(i, "timeout", now);
  else if (now - i.seenAt >= EMPTY_FOR_MS) end(i, "left", now);
  return i.ended ?? "open";
}

/** When its time is up; null where none is counted for it now. */
export function instanceEndsAt(instanceId: string, now = Date.now()): number | null {
  const i = instances.get(instanceId);
  if (!i || i.ended) return null;
  const [limit, since] = [limitMsIn(i.guildId), countedFrom(i, now)];
  return limit === null || since === null ? null : since + limit;
}

export function instanceOpen(instanceId: string, now = Date.now()): boolean {
  return instanceState(instanceId, now) === "open";
}

/** Whether an activity may be used where it is: anybody may start one there, or it is open there. */
export function instancePermitted(instanceId: string, guildId: string | null): boolean {
  return openToAll(guildId) || instanceOpen(instanceId);
}

/**
 * Whether an activity people are in now could carry on with the settings as
 * `next` has them, before they are saved: what instancePermitted would say
 * after, with whoever of them may start it there taken to have opened it
 * (sync.ts adoptRooms).
 */
export function wouldBePermitted(
  instanceId: string, guildId: string | null, people: ReadonlyArray<{ userId: string; servers: readonly string[] }>, next: Access, now = Date.now(),
): boolean {
  if (openToAll(guildId, next)) return true;
  const i = instances.get(instanceId);
  if (i && !i.ended && mayOpen(i.openedBy, guildId, i.viaGuild ? [i.viaGuild] : [], next)) {
    // With no limit there until now, its time starts with the change (onSettings below).
    const [limit, since] = [limitMsIn(guildId, next), countedFrom(i, now)];
    return limit === null || limitMsIn(guildId) === null || since === null || now - since < limit;
  }
  return people.some((p) => mayOpen(p.userId, guildId, p.servers, next));
}

/** Why one may not be used, for whoever asks: how it ended, where it did, or else who may start one there. */
export function refusalFor(instanceId: string, guildId: string | null, userId?: string | null): Refusal {
  const standing = () => (guildId ? serverRefusal(guildId, userId) : personalChatRefusal());
  switch (instanceState(instanceId)) {
    case "timeout": return timedOutRefusal(guildId);
    case "left": return leftRefusal(guildId, userId);
    case "server": return guildId && !serverListed(guildId) ? endedRefusal(guildId, "server") : standing();
    case "access": {
      // Allowed again since, whoever started it only hasn't come back.
      const i = instances.get(instanceId)!;
      return mayOpen(i.openedBy, i.guildId, i.viaGuild ? [i.viaGuild] : []) ? standing() : endedRefusal(guildId, "opener");
    }
    default: return standing();
  }
}

/** The same for the people in it as it ends. One nobody was said to have opened was anybody's until now. */
export function endingRefusal(instanceId: string, guildId: string | null): Refusal {
  return instanceState(instanceId) === null ? endedRefusal(guildId, "limit") : refusalFor(instanceId, guildId);
}

/** In use where anybody may start one: how an earlier one there ended is nothing to do with it any more. */
export function forgetEnded(instanceId: string): void {
  if (!instances.get(instanceId)?.ended) return;
  instances.delete(instanceId);
  try { dropStmt.run(instanceId); } catch { /* a restart would remember it for a week at most */ }
}

/** Somebody who may has started one, or has come back to one that ended. */
export function openInstance(
  o: { instanceId: string; guildId: string | null; channelId: string | null; openedBy: string; viaGuild?: string | null },
  now = Date.now(),
): void {
  if (instanceOpen(o.instanceId, now)) return;
  const i = {
    instanceId: o.instanceId, guildId: o.guildId, channelId: o.channelId, openedBy: o.openedBy, viaGuild: o.viaGuild ?? null,
    openedAt: now, seenAt: now, writtenAt: now, guestSince: null, guestAt: null, endedAt: null, ended: null,
  };
  instances.set(o.instanceId, i);
  put(i);
  logEvent("Access", "an activity opened by somebody who may start it there", {
    instance: o.instanceId.slice(0, 12), guild: o.guildId ?? "personal chat", openedBy: o.openedBy,
    why: o.viaGuild ? "a member of an allowed server" : !o.guildId ? "allowed in personal chats" : serverListed(o.guildId) ? "an allowed user" : "allowed there beyond the allowed servers",
  });
}

/**
 * Somebody is in it now. `guests`: among them, in a personal chat, are people
 * who may not start it there. Gone for as long as it takes everybody to have
 * left, the next of them begins another time.
 */
export function seenInstance(instanceId: string, now = Date.now(), guests = false): void {
  const i = instances.get(instanceId);
  if (i?.ended && openToAll(i.guildId)) forgetEnded(instanceId);
  if (!i || i.ended) return;
  i.seenAt = now;
  const first = guests && (i.guestSince === null || now - i.guestAt! >= EMPTY_FOR_MS);
  if (first) i.guestSince = now;
  if (guests) i.guestAt = now;
  if (!first && now - i.writtenAt < SEEN_EVERY_MS) return;
  i.writtenAt = now;
  try { seenStmt.run(now, i.guestSince, i.guestAt, instanceId); } catch { /* the next one is written instead */ }
}

/** Opened by somebody a moment from now, perhaps: a guest's page can be quicker than the page of the one who started it. */
export async function waitUntilOpen(instanceId: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (!instanceOpen(instanceId)) {
    // Ended already: whoever may start it again would have opened it by now.
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
  return true;
}

/**
 * Somebody taken off the list, or personal chats turned off, takes what they
 * had open with them. What is still allowed carries on. Asked as the server
 * starts too: a list kept in the compose file changes with a restart, and what
 * was open came back from the data folder whoever had opened it.
 */
export function endWhatIsNoLongerAllowed(now = Date.now(), was?: Access): void {
  for (const i of instances.values()) {
    if (i.ended) continue;
    if (mayOpen(i.openedBy, i.guildId, i.viaGuild ? [i.viaGuild] : [])) continue;
    end(i, was && i.guildId && serverListed(i.guildId, was) && !serverListed(i.guildId) ? "server" : "access", now);
  }
}
let had = accessNow();
onSettings(ACCESS_SETTINGS, () => {
  const now = Date.now();
  for (const i of instances.values()) {
    const limit = limitMsIn(i.guildId);
    // Its time was up, and there is no limit there now: nothing is to be said of it.
    if (i.ended === "timeout" && limit === null) { forgetEnded(i.instanceId); continue; }
    if (i.ended) continue;
    // Whoever was there as a guest may be allowed now: unless one is seen again at once, there is nobody to count the time for.
    if (i.guestAt !== null) i.guestAt = Math.min(i.guestAt, now - EMPTY_FOR_MS + 30_000);
    // A limit where there was none: the time it may run starts now, not when it was opened without one.
    if (limit === null || limitMsIn(i.guildId, had) !== null) continue;
    if (i.guildId) i.openedAt = now;
    else if (i.guestSince !== null) i.guestSince = now;
    put(i);
  }
  const was = had;
  had = accessNow();
  endWhatIsNoLongerAllowed(now, was);
});
endWhatIsNoLongerAllowed();

/**
 * End the ones everybody has left, or whose time is up, asked about or not
 * (sync.ts checkRoomsAccess, every ten seconds). Discord gives the next start
 * another id, so nobody asked about an old one again: it stayed open in the
 * data folder, and each restart, which takes everyone to have been there a
 * moment ago, opened it for ten minutes more to whoever knew its id.
 */
export function endEmptyInstances(now = Date.now()): void {
  for (const i of instances.values()) if (!i.ended) instanceState(i.instanceId, now);
}

export function closeOpenInstancesDb(): void {
  db.close();
}
