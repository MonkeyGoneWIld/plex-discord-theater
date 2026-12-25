import { Router, type Request, type Response } from "express";
import { createSession, isValidSession, getSessionUserId, getSessionGuildIds, grantSession, requireAuth } from "../middleware/auth.js";
import { payloadUserId, type ProxyPayload } from "../middleware/proxy-auth.js";
import {
  accessNow,
  accessRestricted,
  instanceLocation,
  mayOpen,
  onlyInListedServers,
  openToAll,
  personalChatRefusal,
  placeRefusal,
  serverListed,
  serverRefusal,
  someMayOpen,
  unknownMembershipRefusal,
} from "../services/guild-access.js";
import { forgetEnded, instanceOpen, openInstance, refusalFor, seenInstance, waitUntilOpen } from "../services/open-instances.js";
import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { adminHooks } from "../services/admin-hooks.js";
import { noteVisitor } from "../services/visits.js";

const router = Router();


const INSTANCE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
/** How long somebody's page may be ahead of the page of the one who opened the activity. */
let OPENING_WAIT_MS = 5_000;
/** For tests: they are refused some thirty times. */
export function setOpeningWaitForTests(ms: number): void {
  OPENING_WAIT_MS = ms;
}
const MAX_INSTANCES = 10_000;
export const instanceHosts = new Map<
  string,
  { hostUserId: string; guildId: string | null; channelId: string | null; createdAt: number }
>();
/**
 * Maps channelId → active instanceId. Scoped to the voice/DM channel, NOT
 * the guild — this is what lets two different voice channels in the same
 * Discord server run independent watch parties at once. (Previously this
 * was keyed by guildId, which meant registering a second party anywhere in
 * the same server silently evicted the first one's registration, orphaning
 * it until the next reconnect/join, which then failed with "Unknown
 * instance" / a misleading "Session expired" banner.)
 */
const channelInstances = new Map<string, string>();

// SQLite persistence for instance registrations
const dbDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(
      import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname),
      "../../data",
    );
fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, "instances.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS instances (
    instance_id TEXT PRIMARY KEY,
    host_user_id TEXT NOT NULL,
    guild_id TEXT,
    channel_id TEXT,
    created_at INTEGER NOT NULL
  )
`);
// Idempotent migration: adds channel_id for DBs created before this column
// existed. Safe to run on every startup — new installs already have the
// column from CREATE TABLE above, so this just fails harmlessly on those.
try {
  db.exec(`ALTER TABLE instances ADD COLUMN channel_id TEXT`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) {
    throw err;
  }
}

const insertInstanceStmt = db.prepare(
  "INSERT OR REPLACE INTO instances (instance_id, host_user_id, guild_id, channel_id, created_at) VALUES (?, ?, ?, ?, ?)"
);
const updateHostStmt = db.prepare("UPDATE instances SET host_user_id = ? WHERE instance_id = ?");
const touchInstanceStmt = db.prepare("UPDATE instances SET created_at = ? WHERE instance_id = ?");

export function updateInstanceHost(instanceId: string, newHostUserId: string): void {
  updateHostStmt.run(newHostUserId, instanceId);
}

/**
 * How much of the instance TTL may elapse before an active instance's clock is
 * pushed forward. Mirrors the session renewal in middleware/auth.ts: one write
 * per hour per instance rather than one per join.
 */
const INSTANCE_RENEW_AFTER_MS = 60 * 60 * 1000;

/**
 * Keep an instance alive because someone is still using it.
 *
 * `createdAt` was set once at registration and never moved, so the 24h TTL was
 * absolute: a party still running the next day had its registration pruned out
 * from under it, and every later join failed with "Unknown instance" — the
 * activity looked broken with nothing wrong. Called from the WebSocket join, so
 * the TTL now measures idleness rather than age.
 */
export function touchInstance(instanceId: string): void {
  const entry = instanceHosts.get(instanceId);
  if (!entry) return;
  const now = Date.now();
  if (now - entry.createdAt < INSTANCE_RENEW_AFTER_MS) return;
  entry.createdAt = now;
  try {
    touchInstanceStmt.run(now, instanceId);
  } catch {
    // A failed renewal just means the instance expires on its original schedule.
  }
}
const deleteInstanceStmt = db.prepare("DELETE FROM instances WHERE instance_id = ?");
const deleteExpiredInstancesStmt = db.prepare("DELETE FROM instances WHERE created_at < ?");

// Load existing valid instances into memory on startup
const validCutoff = Date.now() - INSTANCE_TTL_MS;
deleteExpiredInstancesStmt.run(validCutoff);
const existingInstances = db.prepare("SELECT instance_id, host_user_id, guild_id, channel_id, created_at FROM instances").all() as Array<{
  instance_id: string;
  host_user_id: string;
  guild_id: string | null;
  channel_id: string | null;
  created_at: number;
}>;
for (const row of existingInstances) {
  instanceHosts.set(row.instance_id, {
    hostUserId: row.host_user_id,
    guildId: row.guild_id || null,
    channelId: row.channel_id || null,
    createdAt: row.created_at,
  });
  if (row.channel_id) {
    channelInstances.set(row.channel_id, row.instance_id);
  }
}
console.log(`[Discord] Loaded ${existingInstances.length} instances from SQLite`);

export function closeInstanceDb(): void {
  db.close();
}

function pruneStaleInstances(): void {
  const now = Date.now();
  for (const [id, entry] of instanceHosts) {
    if (now - entry.createdAt > INSTANCE_TTL_MS) {
      instanceHosts.delete(id);
      deleteInstanceStmt.run(id);
      // Clean up channel mapping too
      if (entry.channelId && channelInstances.get(entry.channelId) === id) {
        channelInstances.delete(entry.channelId);
      }
    }
  }
}

// Periodic pruning every 5 minutes
setInterval(pruneStaleInstances, 5 * 60 * 1000).unref();

/** How long the sign-in waits for each answer of Discord's. */
const DISCORD_WAIT_MS = 8_000;

/** Who a sign-in is, asked for again once where Discord is busy or failing; null when it doesn't say. */
async function fetchDiscordUser(accessToken: string): Promise<{ id: string; username: string | null } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(DISCORD_WAIT_MS),
      });
      if (res.ok) {
        const me = (await res.json()) as { id?: unknown; username?: unknown };
        return typeof me.id === "string" && me.id ? { id: me.id, username: typeof me.username === "string" && me.username ? me.username : null } : null;
      }
      console.warn("[Discord] couldn't look up who signed in", { status: res.status, attempt });
      if (res.status !== 429 && res.status < 500) return null;
      if (attempt === 0) await new Promise((r) => setTimeout(r, Math.min(3_000, (Number(res.headers.get("retry-after")) || 0.5) * 1000)));
    } catch (err) {
      console.warn("[Discord] couldn't look up who signed in", { reason: err instanceof Error ? err.message : String(err), attempt });
    }
  }
  return null;
}

/**
 * POST /api/token
 * Exchange Discord OAuth2 authorization code for access token.
 */
router.post("/token", async (req: Request, res: Response) => {
  const { code, instanceId, guildId } = req.body;
  if (!code || typeof code !== "string") {
    res.status(400).json({ error: "Missing authorization code" });
    return;
  }
  if (code.length > 256) {
    res.status(400).json({ error: "Invalid authorization code" });
    return;
  }

  try {
    const response = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID!,
        client_secret: process.env.DISCORD_CLIENT_SECRET!,
        grant_type: "authorization_code",
        code,
        redirect_uri: process.env.REDIRECT_URI!,
      }),
      signal: AbortSignal.timeout(DISCORD_WAIT_MS),
    });

    if (!response.ok) {
      console.error("Discord token exchange failed:", response.status);
      const clientStatus = response.status >= 500 ? 502 : 400;
      res.status(clientStatus).json({ error: "Token exchange failed" });
      return;
    }

    let data;
    try {
      data = await response.json();
    } catch {
      console.error("Failed to parse Discord token response");
      res.status(502).json({ error: "Invalid response from Discord" });
      return;
    }
    if (!data.access_token || typeof data.access_token !== "string") {
      console.error("Discord response missing access_token");
      res.status(502).json({ error: "Invalid response from Discord" });
      return;
    }

    // Fetch verified Discord userId to bind to the session. Without one it
    // could be let in nowhere, and the page said to make sure it had been
    // opened from Discord, to somebody who had.
    const me = await fetchDiscordUser(data.access_token);
    if (!me) {
      res.status(503).json({ code: "unavailable", error: "Discord could not confirm your account at the moment. Please try again in a minute." });
      return;
    }
    const discordUserId = me.id;
    if (me.username) keepName(userNames, me.id, me.username);
    noteVisitor(res, { userId: me.id, username: me.username });

    // Which guilds this user is actually in.
    //
    // /register takes guildId from the request body, and until this existed
    // nothing checked it against reality — so ALLOWED_GUILD_IDS could be
    // satisfied by any authenticated user simply claiming an allowed id, and a
    // user in one server could name another server's channel to evict its
    // registration. The `guilds` OAuth scope was already being requested and
    // never used; this is what it's for.
    //
    // Left null (rather than []) on failure, which the allowlist treats as
    // "couldn't verify" — see /register.
    const verifiedGuildIds = await fetchUserGuildIds(data.access_token);

    // Where they are: by what Discord's proxy signed, or as the page says,
    // for a server Discord confirmed them to be in. Older pages don't say.
    const signedGuild = (res.locals.discordProxy as ProxyPayload | null | undefined)?.guild_id;
    const from = typeof signedGuild === "string" && signedGuild ? signedGuild
      : typeof guildId === "string" && verifiedGuildIds?.includes(guildId) ? guildId
      : guildId === null && typeof instanceId === "string" && !instanceLocation(instanceId) ? null : undefined;
    noteVisitor(res, { guildId: from, guildName: from ? guildNames.get(from) ?? null : null });

    // In none of the allowed servers, and nothing can be open anywhere else:
    // no session at all, and words that say why. (Unknown membership still
    // gets one; /register refuses it until it's known. So does anyone where
    // somebody may have opened the activity: /register knows whether one is.)
    if (onlyInListedServers() && verifiedGuildIds !== null && !verifiedGuildIds.some((g) => serverListed(g))) {
      console.warn("[Discord] sign-in refused — in no allowed server", { userId: discordUserId });
      noteTurnedAway(discordUserId, from);
      res.status(403).json(from === null ? personalChatRefusal() : from ? placeRefusal(from) : serverRefusal(null));
      return;
    }

    // Signed by Discord's proxy, for this user: the session says so from now
    // on, where the proxy's word goes missing (a browser keeping no cookie in
    // Discord's frame — auth.ts SessionEntry.signed, proxy-auth.ts).
    const proxyPayload = res.locals.discordProxy as ProxyPayload | null | undefined;
    const signedFor = proxyPayload ? payloadUserId(proxyPayload) : null;
    const signed = !!proxyPayload && !!signedFor && signedFor === discordUserId;
    const sessionToken = createSession(discordUserId, verifiedGuildIds, signed);
    res.json({ access_token: data.access_token, session_token: sessionToken });
  } catch (err) {
    console.error("Token exchange error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Guild ids the bearer token's user belongs to, or null if we couldn't find out.
 *
 * Best-effort by design: Discord rate-limits this endpoint per user, and a
 * transient failure should degrade to "unverified" rather than lock someone out
 * of an activity they're legitimately in. The distinction between null and []
 * is load-bearing — see the allowlist check in /register.
 */
/**
 * The names of servers people signing in are in, as Discord's list said:
 * the dashboard is told the name of the one somebody starts or joins an
 * Activity in, at /register. Kept in memory only, and only so many.
 */
const guildNames = new Map<string, string>();
/** And of the people signing in, for the ones who are turned away before any room has their name. */
const userNames = new Map<string, string>();
const MAX_NAMES = 2_000;

function keepName(names: Map<string, string>, id: string, name: string): void {
  names.delete(id);
  names.set(id, name);
  if (names.size > MAX_NAMES) names.delete(names.keys().next().value!);
}

function noteGuildNames(guilds: unknown[]): void {
  for (const g of guilds) {
    const { id, name } = (g && typeof g === "object" ? g : {}) as { id?: unknown; name?: unknown };
    if (typeof id === "string" && typeof name === "string" && name) keepName(guildNames, id, name);
  }
}

/**
 * Somebody turned away for not being on the lists, told to the dashboard: its
 * Users and Discord Servers pages show them with a button that lets them in.
 * Only with a server Discord confirmed them to be in, so nobody can put
 * another one's there.
 */
function noteTurnedAway(userId: string, guildId: string | null | undefined): void {
  if (!adminHooks.on) return;
  adminHooks.refused({ at: Date.now(), userId, username: userNames.get(userId) ?? null, guildId,
    guildName: guildId ? guildNames.get(guildId) ?? null : null });
}

async function fetchUserGuildIds(accessToken: string): Promise<string[] | null> {
  // One retry, because a null answer is refused at /register when an allowlist
  // is configured — and Discord rate-limits this endpoint per user, which a
  // couple of quick relaunches is enough to trigger. Without the retry, the
  // strictness that makes the allowlist real would occasionally lock out
  // someone who belongs there.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("https://discord.com/api/users/@me/guilds", {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 429 && attempt === 0) {
        // Discord reports the wait in seconds; cap it so a long one doesn't
        // hold the token exchange open.
        const retryAfter = Number(res.headers.get("retry-after"));
        const waitMs = Math.min(
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000,
          3000,
        );
        console.warn("[Discord] guild lookup rate limited, retrying in", waitMs, "ms");
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) {
        console.warn("[Discord] guild lookup failed:", res.status);
        return null;
      }
      const guilds = (await res.json()) as unknown;
      if (!Array.isArray(guilds)) return null;
      noteGuildNames(guilds);
      return guilds
        .map((g) => (g && typeof g === "object" ? (g as { id?: unknown }).id : undefined))
        .filter((id): id is string => typeof id === "string");
    } catch (err) {
      console.warn("[Discord] guild lookup error:", err);
      return null;
    }
  }
  return null;
}

/**
 * POST /api/register
 * Register the first user per instanceId as the host.
 */
/** Whether this session may still be used where it is: for a page whose socket was turned away, which can't be told why. */
router.get("/access", requireAuth, (_req, res) => {
  res.json({ ok: true });
});

router.post("/register", async (req: Request, res: Response) => {
  const { instanceId, userId, guildId, channelId } = req.body;

  // guildId is now OPTIONAL: Discord Activities can also run in a DM/group-DM
  // voice call, which has no guild at all — sdk.guildId is null there. The
  // old code hard-required guildId, so launching outside a server failed
  // immediately with "Missing instanceId, userId, or guildId".
  if (!instanceId || !userId) {
    res.status(400).json({ error: "Missing instanceId or userId" });
    return;
  }

  if (
    typeof instanceId !== "string" ||
    typeof userId !== "string" ||
    (guildId != null && typeof guildId !== "string") ||
    (channelId != null && typeof channelId !== "string")
  ) {
    res.status(400).json({ error: "Invalid parameter types" });
    return;
  }

  if (
    instanceId.length > 200 ||
    userId.length > 200 ||
    (typeof guildId === "string" && guildId.length > 200) ||
    (typeof channelId === "string" && channelId.length > 200)
  ) {
    res.status(400).json({ error: "Parameters too long" });
    return;
  }

  // Verify session token and that the claimed userId matches the authenticated identity
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  if (!token || !isValidSession(token)) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const verifiedUserId = getSessionUserId(token);
  if (!verifiedUserId) {
    res.status(403).json({ error: "Session has no verified identity" });
    return;
  }
  if (verifiedUserId !== userId) {
    res.status(403).json({ error: "userId does not match authenticated identity" });
    return;
  }

  pruneStaleInstances();

  const normalizedGuildId = typeof guildId === "string" && guildId.length > 0 ? guildId : "";
  const normalizedChannelId = typeof channelId === "string" && channelId.length > 0 ? channelId : null;

  // The guilds Discord itself says this user is in, captured at token exchange.
  // null = we never found out (lookup failed, or an old session from before
  // this existed); [] = verified, and they're in none.
  const verifiedGuildIds = getSessionGuildIds(token);
  const guildIsVerified =
    verifiedGuildIds !== null && !!normalizedGuildId && verifiedGuildIds.includes(normalizedGuildId);
  noteVisitor(res, {
    userId, username: userNames.get(userId) ?? null, channelId: normalizedChannelId, roomId: instanceId,
    guildId: !normalizedGuildId ? null : guildIsVerified ? normalizedGuildId : undefined,
    guildName: guildIsVerified ? guildNames.get(normalizedGuildId) ?? null : null,
  });

  // Whether this person may be in this activity, where it is.
  //
  // The guildId arrives in the request body, so on its own it proves nothing —
  // any authenticated user could name an allowed guild and be let in, which
  // made the allowlist a convention rather than a control. It is checked
  // against the membership list Discord returned for this session. A session
  // that predates verification, or one whose lookup failed, is refused here
  // rather than waved through: re-launching the activity mints a fresh session
  // and fixes it, whereas trusting the claim defeats the whole check.
  if (!accessRestricted()) {
    // Anyone may, in any server; in a personal chat unless that is turned off.
    if (!normalizedGuildId && !openToAll(null)) {
      console.warn("[Discord] register refused — personal chats are off", { userId });
      res.status(403).json(personalChatRefusal());
      return;
    }
  } else {
    const refuse = (why: string, refusal: { code: string; error: string }) => {
      console.warn(`[Discord] register refused — ${why}`, {
        userId, guildId: normalizedGuildId || "personal chat", channelId: normalizedChannelId ?? "none",
      });
      res.status(403).json(refusal);
    };
    const where = normalizedGuildId || null;
    // The instance has to be in the server and channel claimed for it. Its id
    // says where Discord put it ("…-gc-<server>-<channel>"), so an allowed
    // server can't be named for an activity running somewhere else, nor a
    // personal chat for one in a server; one already registered keeps the
    // place it was registered in; and what Discord's proxy signed, when it
    // did, has the last word.
    const location = instanceLocation(instanceId);
    const registered = instanceHosts.get(instanceId);
    const proxied = res.locals.discordProxy as ProxyPayload | null | undefined;
    const signedAs = (key: string) => (typeof proxied?.[key] === "string" && proxied[key] ? proxied[key] as string : null);
    const misplaced =
      (location?.guildId ?? null) !== where
      || (!!location && normalizedChannelId !== null && location.channelId !== normalizedChannelId)
      || (!!registered && (registered.guildId ?? null) !== where)
      || (signedAs("guild_id") !== null && signedAs("guild_id") !== where)
      || (signedAs("channel_id") !== null && normalizedChannelId !== null && signedAs("channel_id") !== normalizedChannelId);
    // Where Discord doesn't show them to be: with nothing else in their way, that is what they are told.
    const nowhere = () => placeRefusal(where, instanceOpen(instanceId) || !!mayOpen(userId, where, verifiedGuildIds ?? []), userId);
    if (misplaced) {
      refuse("instance isn't where it was claimed", nowhere());
      return;
    }
    // Being in the server: Discord's word, not theirs. Where servers aren't
    // limited and everybody in one may start it, it decides nothing and isn't
    // asked. And Discord not answering doesn't keep out somebody who may start
    // it in any server: which one this is changes nothing for them.
    const { limitServers, anyServerUsers } = accessNow();
    const asked = !!where && (limitServers || !openToAll(where));
    if (asked && !guildIsVerified && !(verifiedGuildIds === null && anyServerUsers.has(userId))) {
      refuse(verifiedGuildIds === null ? "guild membership couldn't be looked up" : "not a member of this server",
        verifiedGuildIds === null ? unknownMembershipRefusal() : nowhere());
      return;
    }
    // With a bot token, Discord itself says whether the instance is real, where
    // it is and who is in it.
    if (await confirmInstance(instanceId, where, userId) === false) {
      refuse("Discord doesn't know this instance with this user in it", nowhere());
      return;
    }
    const place = { instanceId, guildId: where, channelId: normalizedChannelId, openedBy: userId };
    // Where everybody may start one, that is all. Anywhere else it has to have
    // been opened by somebody who may (guild-access.ts mayOpen), and whoever
    // else is there may then join it.
    if (!openToAll(where)) {
      const as = mayOpen(userId, where, verifiedGuildIds ?? []);
      if (as) openInstance({ ...place, viaGuild: as.viaGuild });
      else if (!someMayOpen(where) || !(await waitUntilOpen(instanceId, OPENING_WAIT_MS))) {
        // A member of an allowed server may start it in a chat, and Discord didn't say whether they are one.
        if (!where && verifiedGuildIds === null && accessNow().personal === "members") {
          refuse("guild membership couldn't be looked up", unknownMembershipRefusal());
          return;
        }
        refuse("not open here, and not theirs to open", refusalFor(instanceId, where, userId));
        noteTurnedAway(userId, where);
        return;
      }
    }
  }
  if (openToAll(normalizedGuildId || null)) forgetEnded(instanceId);

  // One active instance per CHANNEL, not per guild — this is what allows
  // multiple independent watch parties in different voice channels of the
  // same server. Only evict a stale registration in the SAME channel;
  // instances in other channels (or other guilds) are left untouched.
  // Clients that don't send channelId (older builds) get no scoped eviction
  // at all here, rather than falling back to the old guild-wide behavior.
  //
  // Evicting is gated on the guild, because channelId is client-supplied too:
  // without this, anyone could pass another server's channel id and delete a
  // running party's registration, stranding it on "Unknown instance". The
  // requester must be a verified member of the same guild the existing
  // registration belongs to — which for the real case (rejoining your own
  // channel) is always true.
  if (normalizedChannelId) {
    const existingInstanceId = channelInstances.get(normalizedChannelId);
    const existing = existingInstanceId ? instanceHosts.get(existingInstanceId) : undefined;
    if (existingInstanceId && existing && existingInstanceId !== instanceId) {
      const sameGuild = (existing.guildId ?? "") === normalizedGuildId;
      // A DM instance has no guild to check against, so fall back to identity:
      // only its own host may displace it. A session whose guild list couldn't
      // be read proves nothing — and one can be had on purpose, by authorizing
      // without the guilds scope. Left alone, the old registration only waits
      // for pruneStaleInstances; the new one is registered either way.
      const mayEvict = existing.guildId
        ? sameGuild && guildIsVerified
        : existing.hostUserId === userId;
      if (mayEvict) {
        deleteInstanceStmt.run(existingInstanceId);
        instanceHosts.delete(existingInstanceId);
        channelInstances.delete(normalizedChannelId);
      } else {
        console.warn("[Discord] refused to evict another channel's instance", {
          userId,
          claimedChannelId: normalizedChannelId,
          claimedGuildId: normalizedGuildId || "none",
          existingGuildId: existing.guildId ?? "none",
        });
      }
    }
  }

  if (instanceHosts.size >= MAX_INSTANCES) {
    // Evict oldest 10% before rejecting
    const toEvict = Math.max(1, Math.floor(MAX_INSTANCES * 0.1));
    const oldest = [...instanceHosts.entries()]
      .sort((a, b) => a[1].createdAt - b[1].createdAt)
      .slice(0, toEvict);
    for (const [id, entry] of oldest) {
      if (entry.channelId && channelInstances.get(entry.channelId) === id) {
        channelInstances.delete(entry.channelId);
      }
      deleteInstanceStmt.run(id);
      instanceHosts.delete(id);
    }
  }

  if (!instanceHosts.has(instanceId)) {
    const now = Date.now();
    instanceHosts.set(instanceId, {
      hostUserId: userId,
      guildId: normalizedGuildId || null,
      channelId: normalizedChannelId,
      createdAt: now,
    });
    if (normalizedChannelId) {
      channelInstances.set(normalizedChannelId, instanceId);
    }
    insertInstanceStmt.run(instanceId, userId, normalizedGuildId, normalizedChannelId, now);
  }

  // The server's name, for the dashboard, from the list Discord gave at sign-in.
  const guildName = normalizedGuildId && guildIsVerified ? guildNames.get(normalizedGuildId) : undefined;
  if (guildName && adminHooks.on) adminHooks.place({ at: Date.now(), kind: "guild", id: normalizedGuildId, name: guildName });

  grantSession(token, instanceId, normalizedGuildId || null);
  // Back in one that has stood empty: here, before their socket is.
  seenInstance(instanceId);
  if (adminHooks.on) adminHooks.letIn({ userId, guildId: normalizedGuildId || null });
  const hostId = instanceHosts.get(instanceId)!.hostUserId;
  res.json({ isHost: hostId === userId, hostId });
});

/**
 * Whether Discord has `instanceId` running in `guildId` with `userId` in it:
 * true or false with DISCORD_BOT_TOKEN set (Discord's get-activity-instance,
 * which only the app's bot may ask), null without one or when Discord
 * couldn't be asked — a Discord outage shouldn't lock a party out.
 */
const confirmedInstances = new Map<string, { ok: boolean; at: number }>();
const CONFIRM_TTL_MS = 60_000;
/** A no is kept only for the moment's other requests: Discord can be a little late with who is in, and Try again asks it. */
const CONFIRM_NO_TTL_MS = 3_000;

async function confirmInstance(instanceId: string, guildId: string | null, userId: string): Promise<boolean | null> {
  const botToken = process.env.DISCORD_BOT_TOKEN;
  const appId = process.env.DISCORD_CLIENT_ID;
  if (!botToken || !appId) return null;
  const key = `${instanceId}|${userId}`;
  const known = confirmedInstances.get(key);
  if (known && Date.now() - known.at < (known.ok ? CONFIRM_TTL_MS : CONFIRM_NO_TTL_MS)) return known.ok;
  try {
    const res = await fetch(
      `https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/activity-instances/${encodeURIComponent(instanceId)}`,
      { headers: { Authorization: `Bot ${botToken}` }, signal: AbortSignal.timeout(5_000) },
    );
    let ok: boolean;
    if (res.status === 404) ok = false;
    else if (!res.ok) {
      console.warn("[Discord] couldn't confirm an instance", { status: res.status });
      return null;
    } else {
      const body = (await res.json()) as { location?: { guild_id?: string | null }; users?: unknown[] };
      ok = (body.location?.guild_id || null) === guildId && Array.isArray(body.users) && body.users.includes(userId);
    }
    confirmedInstances.set(key, { ok, at: Date.now() });
    if (confirmedInstances.size > 5_000) confirmedInstances.delete(confirmedInstances.keys().next().value!);
    return ok;
  } catch (err) {
    console.warn("[Discord] couldn't confirm an instance", { reason: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Check if a userId is host for any active instance. */
export function isUserHost(userId: string): boolean {
  for (const entry of instanceHosts.values()) {
    if (entry.hostUserId === userId) return true;
  }
  return false;
}

export default router;
