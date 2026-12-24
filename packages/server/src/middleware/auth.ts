import type { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { accessNow, accessRestricted, instanceLocation, mayOpen, openToAll, serverRefusal, unknownMembershipRefusal, type Refusal } from "../services/guild-access.js";
import { instanceOpen, instancePermitted, instanceState, openInstance, refusalFor } from "../services/open-instances.js";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_SESSIONS = 10_000;

/**
 * How much of the TTL may elapse before a still-active session's clock is
 * pushed forward. Renewing on literally every request would mean a SQLite write
 * per request; renewing once an hour costs nothing and means a session only
 * expires after 24h of genuine inactivity.
 */
const SESSION_RENEW_AFTER_MS = 60 * 60 * 1000; // 1 hour
/**
 * However much it is used, a session ends this long after the sign-in: what
 * Discord said then of the servers somebody is in is never asked again, and
 * a request a day kept one of somebody since removed from the server for good.
 * A page signs in each time it loads, so only one left open a week meets it.
 */
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface SessionEntry {
  /** When it was last renewed (renewIfStale): its day runs from here. */
  createdAt: number;
  signedInAt: number;
  userId: string | null;
  /** Guild ids Discord confirmed this user is a member of, from /users/@me/guilds
   *  at token-exchange time. Null when the lookup failed or the scope was denied,
   *  which callers must treat as "unverified", not as "no guilds". */
  guildIds: string[] | null;
  /** The activity instances /register let this session into, with each one's
   *  server. While access is limited, a session is usable only while one of
   *  them may be used where it is — see sessionPermitted. */
  grants: SessionGrant[];
  /**
   * Made on a sign-in Discord's proxy signed (Proxy Authentication): the
   * session itself then says the request is from inside Discord, where the
   * proxy's own word goes missing. Firefox keeps no cookie in Discord's frame
   * with its stricter privacy settings, and the proxy signs only what carries
   * one: on 17 December its request for the page's script came unsigned and
   * was refused, and the activity stayed black (proxy-auth.ts).
   */
  signed: boolean;
}

export interface SessionGrant {
  instanceId: string;
  guildId: string | null;
}

/** See createInternalSession. */
const internalTokens = new Set<string>();

// Hot cache — avoids SQLite reads on every request
const sessionCache = new Map<string, SessionEntry>();

// SQLite persistence — survives server restarts
const dbDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(
      import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname),
      "../../data",
    );
fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, "sessions.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT,
    created_at INTEGER NOT NULL
  )
`);
// Idempotent migration for databases created before guild verification existed.
// Same pattern as routes/discord.ts and services/watch-history.ts: new installs
// get the column from CREATE TABLE and this fails harmlessly on them.
try {
  db.exec(`ALTER TABLE sessions ADD COLUMN guild_ids TEXT`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
try {
  db.exec(`ALTER TABLE sessions ADD COLUMN grants TEXT`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
try {
  db.exec(`ALTER TABLE sessions ADD COLUMN signed INTEGER`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
try {
  db.exec(`ALTER TABLE sessions ADD COLUMN signed_in_at INTEGER`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
// The ones from before it was kept: their week starts now.
db.prepare("UPDATE sessions SET signed_in_at = ? WHERE signed_in_at IS NULL").run(Date.now());

// Prepared statements for performance
const insertStmt = db.prepare(
  "INSERT OR REPLACE INTO sessions (token, user_id, created_at, guild_ids, signed, signed_in_at) VALUES (?, ?, ?, ?, ?, ?)",
);
const selectStmt = db.prepare(
  "SELECT user_id, created_at, guild_ids, grants, signed, signed_in_at FROM sessions WHERE token = ?",
);
const grantsStmt = db.prepare("UPDATE sessions SET grants = ? WHERE token = ?");
const touchStmt = db.prepare("UPDATE sessions SET created_at = ? WHERE token = ?");
const signedStmt = db.prepare("UPDATE sessions SET signed = 1 WHERE token = ?");
const deleteStmt = db.prepare("DELETE FROM sessions WHERE token = ?");
const deleteExpiredStmt = db.prepare("DELETE FROM sessions WHERE created_at < ?");
const countStmt = db.prepare("SELECT COUNT(*) as count FROM sessions");
const deleteOldestStmt = db.prepare(
  "DELETE FROM sessions WHERE token IN (SELECT token FROM sessions ORDER BY created_at ASC LIMIT ?)"
);
const selectAllStmt = db.prepare("SELECT token, user_id, created_at, guild_ids, grants, signed, signed_in_at FROM sessions");

interface SessionRow {
  token: string;
  user_id: string | null;
  created_at: number;
  guild_ids: string | null;
  grants: string | null;
  signed: number | null;
  signed_in_at: number | null;
}

/** At most this many instances per session: one sitting rarely opens more than a few. */
const MAX_GRANTS = 20;

function parseGrants(raw: string | null): SessionGrant[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((g) =>
      g && typeof g.instanceId === "string" && (g.guildId === null || typeof g.guildId === "string")
        ? [{ instanceId: g.instanceId, guildId: g.guildId }]
        : []);
  } catch {
    return [];
  }
}

/** Stored as JSON so the "we never found out" case stays distinct from "in no
 *  guilds" — the difference between unverified and verified-empty. */
function parseGuildIds(raw: string | null): string[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((g): g is string => typeof g === "string") : null;
  } catch {
    return null;
  }
}

// Load existing valid sessions into cache on startup
const validCutoff = Date.now() - SESSION_TTL_MS;
deleteExpiredStmt.run(validCutoff);
const existingRows = selectAllStmt.all() as SessionRow[];
for (const row of existingRows) {
  sessionCache.set(row.token, {
    createdAt: row.created_at,
    signedInAt: row.signed_in_at ?? row.created_at,
    userId: row.user_id,
    guildIds: parseGuildIds(row.guild_ids),
    grants: parseGrants(row.grants),
    signed: row.signed === 1,
  });
}
console.log(`[Auth] Loaded ${existingRows.length} sessions from SQLite`);

// Periodic cleanup every 5 minutes
setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [token, session] of sessionCache) {
    if (session.createdAt < cutoff) {
      sessionCache.delete(token);
    }
  }
  deleteExpiredStmt.run(cutoff);
}, 5 * 60 * 1000).unref();

/**
 * @param guildIds Guild ids Discord confirmed the user belongs to. Omit (or pass
 *   null) when the lookup failed — that records "unverified", which is not the
 *   same as "member of nothing" and is treated differently at /register.
 */
export function createSession(userId?: string, guildIds?: string[] | null, signed = false): string {
  const { count } = countStmt.get() as { count: number };
  if (count >= MAX_SESSIONS) {
    const toDelete = Math.floor(MAX_SESSIONS * 0.1);
    deleteOldestStmt.run(toDelete);
    // Also evict from cache — re-query to get the tokens that were deleted
    // Since SQLite already deleted them, just rebuild cache from DB
    sessionCache.clear();
    for (const row of selectAllStmt.all() as SessionRow[]) {
      sessionCache.set(row.token, {
        createdAt: row.created_at,
        signedInAt: row.signed_in_at ?? row.created_at,
        userId: row.user_id,
        guildIds: parseGuildIds(row.guild_ids),
        grants: parseGrants(row.grants),
        signed: row.signed === 1,
      });
    }
  }

  const token = crypto.randomUUID();
  const now = Date.now();
  const guilds = guildIds ?? null;
  insertStmt.run(token, userId ?? null, now, guilds ? JSON.stringify(guilds) : null, signed ? 1 : 0, now);
  sessionCache.set(token, { createdAt: now, signedInAt: now, userId: userId ?? null, guildIds: guilds, grants: [], signed });
  return token;
}

/**
 * Push a still-active session's expiry back.
 *
 * Without this the 24h TTL is absolute: a party that runs past the token's
 * birthday is cut off mid-film with "Session expired — please close and restart
 * the activity", which is a miserable thing to happen two hours into a movie.
 * Rate-limited to one write per SESSION_RENEW_AFTER_MS so this stays off the
 * per-request path.
 */
function renewIfStale(token: string, session: SessionEntry, now: number): void {
  if (now - session.createdAt < SESSION_RENEW_AFTER_MS) return;
  // The server's own lasts as long as the server does.
  if (now - session.signedInAt > SESSION_MAX_AGE_MS && !internalTokens.has(token)) return;
  session.createdAt = now;
  try {
    touchStmt.run(now, token);
  } catch {
    // A failed renewal just means the session expires on its original schedule.
  }
}

function getSession(token: string): SessionEntry | null {
  const now = Date.now();

  // Check hot cache first
  const cached = sessionCache.get(token);
  if (cached) {
    if (now - cached.createdAt > SESSION_TTL_MS) {
      sessionCache.delete(token);
      deleteStmt.run(token);
      return null;
    }
    renewIfStale(token, cached, now);
    return cached;
  }

  // Fall back to SQLite (session created before this process, loaded lazily)
  const row = selectStmt.get(token) as Omit<SessionRow, "token"> | undefined;
  if (!row) return null;
  if (now - row.created_at > SESSION_TTL_MS) {
    deleteStmt.run(token);
    return null;
  }

  // Promote to cache
  const session: SessionEntry = {
    createdAt: row.created_at,
    signedInAt: row.signed_in_at ?? row.created_at,
    userId: row.user_id,
    guildIds: parseGuildIds(row.guild_ids),
    grants: parseGrants(row.grants),
    signed: row.signed === 1,
  };
  sessionCache.set(token, session);
  renewIfStale(token, session, now);
  return session;
}

export function getSessionUserId(token: string): string | null {
  const session = getSession(token);
  return session?.userId ?? null;
}

/**
 * Guilds Discord confirmed this session's user is in, or null when we never
 * found out (the /users/@me/guilds lookup failed, or the session predates
 * verification). Null must not be read as "no guilds" — see /register.
 */
export function getSessionGuildIds(token: string): string[] | null {
  return getSession(token)?.guildIds ?? null;
}

export function isValidSession(token: string): boolean {
  return getSession(token) !== null;
}

/** Whether this session was made on a sign-in Discord's proxy signed — see SessionEntry.signed. */
export function sessionSignedByDiscord(token: string): boolean {
  return getSession(token)?.signed === true;
}

/**
 * These people were already inside when requests through Discord were asked
 * for (DISCORD_PROXY_AUTH turned on while they watched). Their sign-in was
 * never asked to be signed, and a browser that keeps no cookie in Discord's
 * frame sends nothing signed after it, so they count as signed from here on.
 */
export function countAsSigned(tokens: Iterable<string>): number {
  let n = 0;
  for (const token of tokens) {
    const session = getSession(token);
    if (!session || session.signed) continue;
    session.signed = true;
    n++;
    try { signedStmt.run(token); } catch { /* kept in memory */ }
  }
  return n;
}

/** /register let this session into `instanceId`, in `guildId` (null in a DM). */
export function grantSession(token: string, instanceId: string, guildId: string | null): void {
  const session = getSession(token);
  if (!session) return;
  const grants = [{ instanceId, guildId }, ...session.grants.filter((g) => g.instanceId !== instanceId)].slice(0, MAX_GRANTS);
  session.grants = grants;
  try {
    grantsStmt.run(JSON.stringify(grants), token);
  } catch {
    // Kept in memory; a restart before the next /register asks for one again.
  }
}

/**
 * Sessions for the server's own calls to itself over loopback (the cache
 * warmer's): no Discord user, held to no server, and taken only from this
 * machine (proxyAuth checks the socket). Kept in memory, so they end with the
 * process that made them.
 */
export function createInternalSession(): string {
  const token = createSession();
  internalTokens.add(token);
  return token;
}

export function isInternalSession(token: string | undefined): boolean {
  return !!token && internalTokens.has(token) && !!getSession(token);
}

/**
 * Whether a session's way into an activity still holds. Let in while anyone
 * might use it, nobody asked whether they were in the server they named: once
 * access is limited, a server counts for somebody Discord said is in it, in an
 * activity whose id doesn't say it is elsewhere, as /register asks. Discord
 * not having said is no reason to keep out somebody who may start it in every
 * server, nor from an activity that is open there.
 */
function grantHolds(session: SessionEntry, g: SessionGrant): boolean {
  if (!instancePermitted(g.instanceId, g.guildId) && !openedAgain(session, g)) return false;
  const { limitServers, anyServerUsers } = accessNow();
  // Where servers aren't limited and everybody may, being in it was never what let them in.
  if (!g.guildId || (!limitServers && openToAll(g.guildId))) return true;
  if ((instanceLocation(g.instanceId)?.guildId ?? g.guildId) !== g.guildId) return false;
  if (session.guildIds) return session.guildIds.includes(g.guildId);
  return instanceOpen(g.instanceId) || anyServerUsers.has(session.userId ?? "");
}

/**
 * An activity that ended for being empty, opened again by somebody coming back
 * to it who may start it there: their phone locked, or their computer asleep,
 * for longer than one is kept (EMPTY_FOR_MS). Their page asks to be let in
 * only as it loads, so they were told they had no access. The same for one
 * that wasn't recorded, as not everybody may start one there since. Not one
 * whose time was up: that is started again on purpose.
 */
function openedAgain(session: SessionEntry, g: SessionGrant): boolean {
  if (!session.userId || instanceState(g.instanceId) === "timeout") return false;
  const there = !g.guildId || (session.guildIds ? session.guildIds.includes(g.guildId) : accessNow().anyServerUsers.has(session.userId));
  const as = there ? mayOpen(session.userId, g.guildId, session.guildIds ?? []) : null;
  if (!as) return false;
  openInstance({ instanceId: g.instanceId, guildId: g.guildId, channelId: instanceLocation(g.instanceId)?.channelId ?? null, openedBy: session.userId, viaGuild: as.viaGuild });
  return true;
}

/**
 * With nothing limited, only personal chats can be closed: turned off, that
 * holds for whoever signed in from one before, and not only for the next to
 * arrive. Their page would otherwise open the room again as it reconnects.
 */
function notShutOut(session: SessionEntry, g: SessionGrant): boolean {
  return !!g.guildId || openToAll(null) || grantHolds(session, g);
}

/**
 * Whether a session may use the activity: always where anyone may; with
 * anything limited, only once /register has let it into an instance, and while
 * that one may be used where it is (open-instances.ts).
 */
export function sessionPermitted(token: string): boolean {
  const session = getSession(token);
  if (!session) return false;
  if (internalTokens.has(token)) return true;
  if (!accessRestricted()) return !session.grants.length || session.grants.some((g) => notShutOut(session, g));
  return session.grants.some((g) => grantHolds(session, g));
}

/** Why it may not, by the activity it was let into last: in this server, where one is said. */
export function sessionRefusal(token: string, guildId?: string): Refusal {
  const session = getSession(token);
  const last = session?.grants.find((g) => !guildId || g.guildId === guildId);
  // Everybody there may start it: only not knowing whether they are there keeps them out.
  if (last?.guildId && !session!.guildIds && openToAll(last.guildId)) return unknownMembershipRefusal();
  return last ? refusalFor(last.instanceId, last.guildId, session!.userId) : serverRefusal(guildId, session?.userId);
}

/** Whether /register let this session into `instanceId`, and it may still be used. */
export function sessionHasInstance(token: string, instanceId: string): boolean {
  const session = getSession(token);
  if (!session) return false;
  if (!accessRestricted()) {
    const own = session.grants.find((g) => g.instanceId === instanceId);
    return !own || notShutOut(session, own);
  }
  return session.grants.some((g) => g.instanceId === instanceId && grantHolds(session, g));
}

/** Whether it was let into one that is open in this server, where not everybody may start one. */
export function sessionOpenIn(token: string, guildId: string): boolean {
  const session = getSession(token);
  return !!session?.grants.some((g) => g.guildId === guildId && grantHolds(session, g));
}

/** The session token a request carries, in its header or (Safari's own player) its query. */
export function requestToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ")
    ? header.slice(7)
    : (typeof req.query.token === "string" ? req.query.token : undefined);
}

/** The Discord user a request's session token belongs to, or null. */
export function requestUserId(req: Request): string | null {
  const token = requestToken(req);
  return token ? getSessionUserId(token) : null;
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const token = requestToken(req);

  if (!token) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  if (!isValidSession(token)) {
    res.status(401).json({ error: "Invalid or expired session" });
    return;
  }

  // Signed in, but not (or no longer) let in where they are: nothing here is theirs.
  if (!sessionPermitted(token)) {
    res.status(403).json(sessionRefusal(token));
    return;
  }

  next();
}

export function closeSessionDb(): void {
  db.close();
}
