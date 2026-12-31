/**
 * Per-Discord-user Plex account links and bidirectional watch-state sync.
 *
 * The shared PLEX_TOKEN remains responsible for browsing and streaming. These
 * personal tokens are only used for the linked user's account details and
 * watch state, and never leave the server.
 */
import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { plexFetch, plexJSON } from "./plex.js";
import { onSettings } from "./live-settings.js";
import { LruMap } from "./lru.js";
import {
  applyPlexState,
  changesSoFar,
  clearHistory,
  deleteHistoryEntry,
  dismissFromContinueWatching,
  getAllHistory,
  getContinueWatching,
  getHistory,
  getProgress,
  getShowNextUp,
  getUnsent,
  historyTransaction,
  isDismissed,
  isResumable,
  markSent,
  markSentUntil,
  markWatched,
  suggestionOf,
  type HistoryEntry,
  type PlexState,
} from "./watch-history.js";

const PRODUCT = "Plex Discord Theater";
const VERSION = "1.0.0";
const HISTORY_PAGE_SIZE = 100;
/** Titles in one answer of an account's viewed ones, and asked about by key at a time. */
const VIEWED_PAGE_SIZE = 500;
const TITLES_AT_ONCE = 100;
const LINK_TTL_MS = 10 * 60 * 1000;
const LIVE_PUSH_INTERVAL_MS = 15_000;
/** What Plex couldn't be told is tried again this many minutes later, each time after the last. */
const RETRY_MINUTES = [1, 5, 15, 60];
/** Continue Watching waits this long for Plex's own list, then is made from the history here. */
const CONTINUE_WAIT_MS = 5_000;
const PIN_FLOW_VERSION = 1;
const WATCHLIST_PAGE_SIZE = 100;
const PLEX_DISCOVER = "https://discover.provider.plex.tv";

const dbDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(
      import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname),
      "../../data",
    );
fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, "plex-accounts.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plex_accounts (
    user_id TEXT PRIMARY KEY,
    token_encrypted TEXT NOT NULL,
    server_token_encrypted TEXT,
    plex_user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    email TEXT,
    thumb TEXT,
    linked_at INTEGER NOT NULL,
    last_sync_at INTEGER,
    last_sync_error TEXT,
    history_sync_version INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS plex_link_pins (
    user_id TEXT PRIMARY KEY,
    pin_id INTEGER NOT NULL,
    code TEXT NOT NULL,
    auth_url TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    flow_version INTEGER NOT NULL DEFAULT 1
  );
`);
// Accounts created by the first implementation stored only the plex.tv token.
// Legacy Plex auth requires a second, server-specific token from /resources.
try {
  db.exec("ALTER TABLE plex_accounts ADD COLUMN server_token_encrypted TEXT");
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
// Not used any more: every sync compares all of it.
try {
  db.exec("ALTER TABLE plex_accounts ADD COLUMN history_sync_version INTEGER NOT NULL DEFAULT 0");
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
// Pending PINs from the original clients.plex.tv/JWT implementation cannot be
// polled through the legacy plex.tv flow. Existing rows receive version 0 and
// are discarded below; fresh databases already have version 1 from CREATE.
try {
  db.exec("ALTER TABLE plex_link_pins ADD COLUMN flow_version INTEGER NOT NULL DEFAULT 0");
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (!message.includes("duplicate column")) throw err;
}
db.prepare("DELETE FROM plex_link_pins WHERE flow_version != ?").run(PIN_FLOW_VERSION);
// Remember the account that owns each Discord user's current Activity history.
// Existing linked installations are seeded during upgrade; unlinking deliberately
// leaves this marker behind so a later different account can be detected.
db.exec(`
  INSERT OR IGNORE INTO settings (key, value)
  SELECT 'last_plex_account:' || user_id, plex_user_id FROM plex_accounts
`);

// Each line of history says whether Plex has been told of it. Lines from before
// that did: everything a linked account had synced counts as told. Of the rest
// Plex is told when an account is linked.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'history_says_sent'").get()) {
  const linked = db.prepare(
    "SELECT user_id, server_token_encrypted, last_sync_at FROM plex_accounts WHERE last_sync_at IS NOT NULL",
  ).all() as Array<{ user_id: string; server_token_encrypted: string | null; last_sync_at: number }>;
  // Signed in, all of it was sent as it was watched; signed out, only up to the last sync.
  for (const a of linked) markSentUntil(a.user_id, a.server_token_encrypted ? Date.now() : a.last_sync_at);
  db.prepare("INSERT INTO settings (key, value) VALUES ('history_says_sent', '1')").run();
}

interface AccountRow {
  user_id: string;
  token_encrypted: string;
  server_token_encrypted: string | null;
  plex_user_id: string;
  username: string;
  email: string | null;
  thumb: string | null;
  linked_at: number;
  last_sync_at: number | null;
  last_sync_error: string | null;
}

interface PinRow {
  user_id: string;
  pin_id: number;
  code: string;
  auth_url: string;
  expires_at: number;
  flow_version: number;
}

const selectAccount = db.prepare("SELECT * FROM plex_accounts WHERE user_id = ?");
const selectPin = db.prepare("SELECT * FROM plex_link_pins WHERE user_id = ?");
const deletePin = db.prepare("DELETE FROM plex_link_pins WHERE user_id = ?");
const deleteAccount = db.prepare("DELETE FROM plex_accounts WHERE user_id = ?");
const updateSync = db.prepare(
  "UPDATE plex_accounts SET last_sync_at = ?, last_sync_error = ? WHERE user_id = ?",
);
const setServerToken = db.prepare("UPDATE plex_accounts SET server_token_encrypted = ? WHERE user_id = ?");
const signOut = db.prepare(
  "UPDATE plex_accounts SET server_token_encrypted = NULL, last_sync_error = ? WHERE user_id = ?",
);
const selectSetting = db.prepare("SELECT value FROM settings WHERE key = ?");
const upsertSetting = db.prepare(`
  INSERT INTO settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

function lastAccountKey(userId: string): string {
  return `last_plex_account:${userId}`;
}

function instanceClientId(): string {
  const found = db.prepare("SELECT value FROM settings WHERE key = 'client_id'").get() as
    | { value: string }
    | undefined;
  if (found) return found.value;
  const value = crypto.randomUUID();
  db.prepare("INSERT INTO settings (key, value) VALUES ('client_id', ?)").run(value);
  return value;
}

const CLIENT_ID = instanceClientId();

function secretMaterial(): string {
  return process.env.PLEX_LINK_SECRET
    || process.env.DISCORD_CLIENT_SECRET
    || process.env.PLEX_TOKEN
    || "plex-discord-theater-development";
}

const keyNow = (): Buffer => crypto
  .createHash("sha256")
  .update(`plex-account-link:${secretMaterial()}`)
  .digest();
let encryptionKey = keyNow();

// Another key, from the dashboard: every link is kept, under the new one. (A
// new Discord client secret changes nothing here: the settings store keeps
// the old one as PLEX_LINK_SECRET.)
onSettings(["PLEX_LINK_SECRET", "DISCORD_CLIENT_SECRET", "PLEX_TOKEN"], () => {
  const next = keyNow();
  if (next.equals(encryptionKey)) return;
  const rows = db.prepare("SELECT user_id, token_encrypted, server_token_encrypted FROM plex_accounts").all() as Array<{
    user_id: string; token_encrypted: string; server_token_encrypted: string | null;
  }>;
  const read = (v: string | null): string | null => {
    try { return v ? decryptToken(v) : null; } catch { return null; }
  };
  const plain = rows.map((r) => ({ id: r.user_id, token: read(r.token_encrypted), server: read(r.server_token_encrypted) }));
  encryptionKey = next;
  const put = db.prepare("UPDATE plex_accounts SET token_encrypted = ?, server_token_encrypted = ? WHERE user_id = ?");
  db.transaction(() => {
    for (const p of plain) if (p.token) put.run(encryptToken(p.token), p.server ? encryptToken(p.server) : null, p.id);
  })();
  console.log(`[PlexAccount] link key changed; ${plain.filter((p) => p.token).length} of ${rows.length} linked accounts kept`);
});

function encryptToken(token: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(":");
}

function decryptToken(value: string): string {
  const [version, iv, tag, encrypted] = value.split(":");
  if (version !== "v1" || !iv || !tag || !encrypted) throw new Error("Invalid token envelope");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function plexTvHeaders(): Record<string, string> {
  return {
    Accept: "application/json",
    "X-Plex-Product": PRODUCT,
    "X-Plex-Version": VERSION,
    "X-Plex-Client-Identifier": CLIENT_ID,
    "X-Plex-Platform": "Web",
    "X-Plex-Device": "Discord Activity",
  };
}

const PLEX_CLOUD_TIMEOUT_MS = 15_000;

function plexCloudFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(PLEX_CLOUD_TIMEOUT_MS) });
}

export interface PlexAccountStatus {
  linked: boolean;
  account?: {
    id: string;
    username: string;
    email: string | null;
    thumb: string | null;
    linkedAt: number;
  };
  lastSyncAt: number | null;
  lastSyncError: string | null;
  pending?: { authUrl: string; expiresAt: number };
}

function accountStatus(row: AccountRow | undefined, pin?: PinRow): PlexAccountStatus {
  const linked = !!row?.server_token_encrypted;
  return {
    linked,
    ...(row && linked && {
      account: {
        id: row.plex_user_id,
        username: row.username,
        email: row.email,
        thumb: row.thumb,
        linkedAt: row.linked_at,
      },
    }),
    lastSyncAt: row?.last_sync_at ?? null,
    lastSyncError: row?.last_sync_error ?? null,
    ...(pin && pin.expires_at > Date.now() && {
      pending: { authUrl: pin.auth_url, expiresAt: pin.expires_at },
    }),
  };
}

export function getPlexAccountStatus(userId: string): PlexAccountStatus {
  const row = selectAccount.get(userId) as AccountRow | undefined;
  const pin = selectPin.get(userId) as PinRow | undefined;
  if (pin && pin.expires_at <= Date.now()) deletePin.run(userId);
  return accountStatus(row, pin && pin.expires_at > Date.now() ? pin : undefined);
}

export async function startPlexAccountLink(userId: string): Promise<PlexAccountStatus> {
  // This is the traditional token flow. The clients.plex.tv PIN endpoint is
  // for the newer JWK/JWT exchange and requires a signed deviceJWT when polled.
  const response = await plexCloudFetch("https://plex.tv/api/v2/pins?strong=true", {
    method: "POST",
    headers: plexTvHeaders(),
  });
  if (!response.ok) throw new Error(`Plex sign-in unavailable (${response.status})`);
  const pin = await response.json() as { id?: number; code?: string; expiresAt?: string };
  if (!Number.isInteger(pin.id) || !pin.code) throw new Error("Plex returned an invalid sign-in code");

  const auth = new URLSearchParams({
    clientID: CLIENT_ID,
    code: pin.code,
    "context[device][product]": PRODUCT,
    "context[device][version]": VERSION,
  });
  const authUrl = `https://app.plex.tv/auth#?${auth.toString()}`;
  const parsedExpiry = pin.expiresAt ? Date.parse(pin.expiresAt) : NaN;
  const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + LINK_TTL_MS;
  db.prepare(`
    INSERT OR REPLACE INTO plex_link_pins (
      user_id, pin_id, code, auth_url, expires_at, flow_version
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, pin.id, pin.code, authUrl, expiresAt, PIN_FLOW_VERSION);
  return getPlexAccountStatus(userId);
}

interface PlexUser {
  id?: number | string;
  username?: string;
  title?: string;
  email?: string;
  thumb?: string;
}

interface PlexResource {
  name?: string;
  provides?: string;
  clientIdentifier?: string;
  accessToken?: string;
}

class PlexCloudError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function serverTokenForAccount(accountToken: string): Promise<string> {
  const identity = await plexJSON<{
    MediaContainer: { machineIdentifier?: string };
  }>("/identity");
  const machineIdentifier = identity.MediaContainer.machineIdentifier;
  if (!machineIdentifier) throw new Error("The configured Plex server did not report its identity");

  const resourcesUrl = new URL("https://clients.plex.tv/api/v2/resources");
  resourcesUrl.searchParams.set("includeHttps", "1");
  resourcesUrl.searchParams.set("includeRelay", "1");
  resourcesUrl.searchParams.set("includeIPv6", "1");
  const response = await plexCloudFetch(resourcesUrl, {
    headers: { ...plexTvHeaders(), "X-Plex-Token": accountToken },
  });
  if (!response.ok) throw new PlexCloudError(`Could not read this account's Plex servers (${response.status})`, response.status);
  const resources = await response.json() as PlexResource[];
  const server = resources.find((resource) =>
    resource.clientIdentifier === machineIdentifier
    && resource.provides?.split(",").includes("server"),
  );
  if (!server?.accessToken) {
    throw new Error("This Plex account does not have access to the configured server");
  }
  return server.accessToken;
}

export async function pollPlexAccountLink(userId: string): Promise<PlexAccountStatus> {
  const pin = selectPin.get(userId) as PinRow | undefined;
  if (!pin) return getPlexAccountStatus(userId);
  if (pin.expires_at <= Date.now()) {
    deletePin.run(userId);
    throw new Error("Plex sign-in expired. Start again.");
  }

  const url = new URL(`https://plex.tv/api/v2/pins/${pin.pin_id}`);
  const response = await plexCloudFetch(url, { headers: plexTvHeaders() });
  if (!response.ok) {
    if (response.status === 404 || response.status === 410) {
      deletePin.run(userId);
      throw new Error("That Plex sign-in is no longer valid. Start again.");
    }
    throw new Error(`Could not check Plex sign-in (${response.status})`);
  }
  const result = await response.json() as { authToken?: string | null };
  if (!result.authToken) return getPlexAccountStatus(userId);

  const userResponse = await plexCloudFetch("https://plex.tv/api/v2/user", {
    headers: { ...plexTvHeaders(), "X-Plex-Token": result.authToken },
  });
  if (!userResponse.ok) throw new Error("Plex did not accept the linked account");
  const plexUser = await userResponse.json() as PlexUser;
  if (plexUser.id == null) throw new Error("Plex account identity is missing");

  let serverToken: string;
  try {
    serverToken = await serverTokenForAccount(result.authToken);
    await plexJSON("/library/sections", undefined, serverToken);
  } catch (err) {
    // The PIN has already been claimed and cannot be usefully polled again.
    // Remove it so the UI stops looping on the same permanent failure.
    deletePin.run(userId);
    throw err;
  }

  const username = plexUser.username || plexUser.title || plexUser.email || "Plex user";
  const plexUserId = String(plexUser.id);
  const previous = selectSetting.get(lastAccountKey(userId)) as { value: string } | undefined;
  // Activity history belongs to the Plex identity that produced it. A different
  // account starts from a clean slate so old rows cannot be exported into it.
  // A first-ever link and a re-link of the same account keep their local state.
  if (previous && previous.value !== plexUserId) clearHistory(userId);
  db.prepare(`
    INSERT OR REPLACE INTO plex_accounts (
      user_id, token_encrypted, server_token_encrypted, plex_user_id, username, email, thumb,
      linked_at, last_sync_at, last_sync_error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
  `).run(
    userId,
    encryptToken(result.authToken),
    encryptToken(serverToken),
    plexUserId,
    username,
    plexUser.email ?? null,
    plexUser.thumb ?? null,
    Date.now(),
  );
  upsertSetting.run(lastAccountKey(userId), plexUserId);
  deletePin.run(userId);
  return getPlexAccountStatus(userId);
}

export function unlinkPlexAccount(userId: string): void {
  deletePin.run(userId);
  deleteAccount.run(userId);
  stopRetrying(userId);
  for (const key of lastLivePush.keys()) {
    if (key.startsWith(`${userId}:`)) lastLivePush.delete(key);
  }
}

function accessToken(userId: string): {
  accountToken: string;
  serverToken: string;
  row: AccountRow;
} | null {
  const row = selectAccount.get(userId) as AccountRow | undefined;
  if (!row) return null;
  try {
    if (!row.server_token_encrypted) {
      // Signed out: says so already, and why.
      if (!row.last_sync_error) updateSync.run(row.last_sync_at, "Plex authentication changed; relink this account", userId);
      return null;
    }
    return {
      accountToken: decryptToken(row.token_encrypted),
      serverToken: decryptToken(row.server_token_encrypted),
      row,
    };
  } catch {
    updateSync.run(row.last_sync_at, "Stored Plex credentials can no longer be decrypted; relink the account", userId);
    return null;
  }
}

/** Plex refused the account's sign-in: revoked on plex.tv, or the password changed. */
export class PlexSignedOut extends Error {}

/**
 * Plex answered 401 for this account's token. The link is dropped to
 * "Link Plex" so the next step is one click, not a watchlist that fails on
 * every visit. The account row stays, so history isn't reset on relinking.
 */
function signedOut(userId: string): PlexSignedOut {
  const message = "Plex signed this account out. Link Plex again.";
  signOut.run(message, userId);
  return new PlexSignedOut(message);
}

function requireAccessToken(userId: string): NonNullable<ReturnType<typeof accessToken>> {
  const linked = accessToken(userId);
  if (!linked) throw new Error("No Plex account is linked");
  return linked;
}

interface AccountMediaMetadata {
  ratingKey?: string;
  title?: string;
  year?: number;
  type?: string;
  thumb?: string;
  summary?: string;
  duration?: number;
  guid?: string;
  Guid?: Array<{ id?: string }>;
  index?: number;
  parentIndex?: number;
  parentTitle?: string;
  parentRatingKey?: string;
  grandparentRatingKey?: string;
  grandparentTitle?: string;
  grandparentThumb?: string;
  leafCount?: number;
  childCount?: number;
  librarySectionID?: number | string;
  /** Read with a linked account's own server token, these are that account's. */
  viewCount?: number;
  viewOffset?: number;
  lastViewedAt?: number;
}

export interface PlexWatchlistItem {
  ratingKey: string;
  title: string;
  year?: number;
  type: string;
  thumb: string | null;
  summary?: string;
  duration?: number;
  guid?: string;
  tmdbId?: number;
  inLibrary: boolean;
  index?: number;
  parentIndex?: number;
  parentTitle?: string;
  parentRatingKey?: string;
  grandparentRatingKey?: string;
  showTitle?: string;
  showThumb?: string | null;
  leafCount?: number;
  childCount?: number;
}

function providerId(guid: string | undefined): string | null {
  const match = /^plex:\/\/(?:movie|show)\/([^/?#]+)$/.exec(guid ?? "");
  return match?.[1] ?? null;
}

function tmdbId(guids: Array<{ id?: string }> | undefined): number | undefined {
  const value = guids?.find((entry) => entry.id?.startsWith("tmdb://"))?.id?.slice(7);
  if (!value || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

function externalThumb(thumb: string | undefined): string | null {
  return thumb ? `/api/plex/thumb/photo/:/transcode?url=${encodeURIComponent(thumb)}` : null;
}

function mapLocalWatchlistItem(item: AccountMediaMetadata): PlexWatchlistItem {
  return {
    ratingKey: item.ratingKey!,
    title: item.title || "Untitled",
    ...(item.year != null && { year: item.year }),
    type: item.type || "movie",
    thumb: item.thumb ? `/api/plex/thumb${item.thumb}` : null,
    ...(item.summary != null && { summary: item.summary }),
    ...(item.duration != null && { duration: item.duration }),
    ...(item.index != null && { index: item.index }),
    ...(item.parentIndex != null && { parentIndex: item.parentIndex }),
    ...(item.parentTitle != null && { parentTitle: item.parentTitle }),
    ...(item.parentRatingKey != null && { parentRatingKey: item.parentRatingKey }),
    ...(item.grandparentRatingKey != null && { grandparentRatingKey: item.grandparentRatingKey }),
    ...(item.grandparentTitle != null && { showTitle: item.grandparentTitle }),
    ...(item.grandparentThumb != null && { showThumb: `/api/plex/thumb${item.grandparentThumb}` }),
    ...(item.leafCount != null && { leafCount: item.leafCount }),
    ...(item.childCount != null && { childCount: item.childCount }),
    inLibrary: true,
  };
}

function mapOnlineWatchlistItem(item: AccountMediaMetadata): PlexWatchlistItem | null {
  if (!item.guid || !providerId(item.guid) || !item.title || (item.type !== "movie" && item.type !== "show")) {
    return null;
  }
  const externalId = tmdbId(item.Guid);
  return {
    ratingKey: item.ratingKey || item.guid,
    title: item.title,
    ...(item.year != null && { year: item.year }),
    type: item.type,
    thumb: externalThumb(item.thumb),
    ...(item.summary != null && { summary: item.summary }),
    ...(item.duration != null && { duration: item.duration }),
    guid: item.guid,
    ...(externalId != null && { tmdbId: externalId }),
    inLibrary: false,
  };
}

async function readWatchlist(userId: string, accountToken: string): Promise<AccountMediaMetadata[]> {
  const items: AccountMediaMetadata[] = [];
  let start = 0;
  while (true) {
    const url = new URL(`${PLEX_DISCOVER}/library/sections/watchlist/all`);
    url.searchParams.set("includeCollections", "1");
    url.searchParams.set("includeExternalMedia", "1");
    url.searchParams.set("includeGuids", "1");
    url.searchParams.set("sort", "watchlistedAt:desc");
    url.searchParams.set("X-Plex-Container-Start", String(start));
    url.searchParams.set("X-Plex-Container-Size", String(WATCHLIST_PAGE_SIZE));
    const response = await plexCloudFetch(url, {
      headers: { ...plexTvHeaders(), "X-Plex-Token": accountToken },
    });
    if (response.status === 401) throw signedOut(userId);
    if (!response.ok) throw new Error(`Could not read your Plex Watchlist (${response.status})`);
    const data = await response.json() as {
      MediaContainer?: { Metadata?: AccountMediaMetadata[]; totalSize?: number };
    };
    const page = data.MediaContainer?.Metadata || [];
    items.push(...page);
    start += page.length;
    const total = data.MediaContainer?.totalSize;
    if (page.length === 0 || page.length < WATCHLIST_PAGE_SIZE || (total != null && start >= total)) break;
  }
  return items;
}

async function localMatchForGuid(guid: string, serverToken: string): Promise<AccountMediaMetadata | null> {
  try {
    const data = await plexJSON<{ MediaContainer: { Metadata?: AccountMediaMetadata[] } }>(
      "/library/all",
      { guid },
      serverToken,
    );
    return data.MediaContainer.Metadata?.find((item) => item.type === "movie" || item.type === "show") ?? null;
  } catch {
    return null;
  }
}

/**
 * An account's watchlist as last read, for a minute: whether one title is on it
 * is asked with every title's page opened, and reading it is a request to
 * plex.tv for each hundred titles on it. A change made here forgets it.
 */
const WATCHLIST_FRESH_MS = 60_000;
const watchlists = new Map<string, { token: string; at: number; ids: Promise<Set<string>> }>();

function watchlistIds(userId: string, accountToken: string): Promise<Set<string>> {
  const kept = watchlists.get(userId);
  if (kept && kept.token === accountToken && Date.now() - kept.at < WATCHLIST_FRESH_MS) return kept.ids;
  for (const [id, w] of watchlists) if (Date.now() - w.at >= WATCHLIST_FRESH_MS) watchlists.delete(id);
  const ids = readWatchlist(userId, accountToken).then((items) =>
    new Set(items.map((item) => providerId(item.guid)).filter((id): id is string => id !== null)));
  const entry = { token: accountToken, at: Date.now(), ids };
  watchlists.set(userId, entry);
  ids.catch(() => { if (watchlists.get(userId) === entry) watchlists.delete(userId); });
  return ids;
}

/** The linked account's Universal Watchlist, mapped back to playable local items where possible. */
export async function getPlexWatchlist(userId: string): Promise<PlexWatchlistItem[]> {
  const linked = requireAccessToken(userId);
  const online = await readWatchlist(userId, linked.accountToken);
  const resolved: Array<PlexWatchlistItem | null> = new Array(online.length).fill(null);
  await runWithConcurrency(online.map((item, index) => ({ item, index })), 8, async ({ item, index }) => {
    const id = providerId(item.guid);
    if (!id || !item.guid) return;
    const local = await localMatchForGuid(item.guid, linked.serverToken);
    resolved[index] = local ? mapLocalWatchlistItem(local) : mapOnlineWatchlistItem(item);
  });
  return resolved.filter((item): item is PlexWatchlistItem => item != null);
}

async function localAccountMetadata(ratingKey: string, serverToken?: string): Promise<AccountMediaMetadata> {
  const data = await plexJSON<{ MediaContainer: { Metadata?: AccountMediaMetadata[] } }>(
    `/library/metadata/${ratingKey}`,
    { includeGuids: "1" },
    serverToken,
  );
  const item = data.MediaContainer.Metadata?.[0];
  if (!item) throw new Error("That title is no longer available in the Plex library");
  return item;
}

async function watchlistGuid(
  linked: NonNullable<ReturnType<typeof accessToken>>,
  input: { ratingKey?: string; guid?: string },
): Promise<string> {
  if (input.guid && providerId(input.guid)) return input.guid;
  if (!input.ratingKey || !/^\d+$/.test(input.ratingKey)) throw new Error("Invalid Plex title");
  const item = await localAccountMetadata(input.ratingKey, linked.serverToken);
  if ((item.type !== "movie" && item.type !== "show") || !providerId(item.guid)) {
    throw new Error("Plex Watchlist is available only for movies and shows using a current Plex metadata agent");
  }
  return item.guid!;
}

/** Whether a title is on it: one in the library by its rating key, one that isn't by its plex:// id. */
export async function getPlexWatchlistState(userId: string, input: { ratingKey?: string; guid?: string }): Promise<boolean> {
  const linked = requireAccessToken(userId);
  const id = providerId(await watchlistGuid(linked, input))!;
  return (await watchlistIds(userId, linked.accountToken)).has(id);
}

export async function setPlexWatchlistState(
  userId: string,
  input: { ratingKey?: string; guid?: string },
  watchlisted: boolean,
): Promise<void> {
  const linked = requireAccessToken(userId);
  const guid = await watchlistGuid(linked, input);
  const id = providerId(guid)!;
  const action = watchlisted ? "addToWatchlist" : "removeFromWatchlist";
  watchlists.delete(userId);
  const url = new URL(`${PLEX_DISCOVER}/actions/${action}`);
  url.searchParams.set("ratingKey", id);
  const response = await plexCloudFetch(url, {
    method: "PUT",
    headers: { ...plexTvHeaders(), "X-Plex-Token": linked.accountToken },
  });
  if (response.status === 401) throw signedOut(userId);
  if (!response.ok) throw new Error(`Could not update your Plex Watchlist (${response.status})`);
  // And again: a page opened meanwhile had it read as it was.
  watchlists.delete(userId);
}

async function watchedMembers(
  item: AccountMediaMetadata,
  ratingKey: string,
  serverToken?: string,
): Promise<AccountMediaMetadata[]> {
  if (item.type !== "show" && item.type !== "season") return [item];
  const suffix = item.type === "show" ? "allLeaves" : "children";
  const data = await plexJSON<{ MediaContainer: { Metadata?: AccountMediaMetadata[] } }>(
    `/library/metadata/${ratingKey}/${suffix}`,
    undefined,
    serverToken,
  );
  return (data.MediaContainer.Metadata || []).filter(
    (entry) => entry.type === "episode" && !!entry.ratingKey && /^\d+$/.test(entry.ratingKey),
  );
}

export async function getPlexItemWatchedState(
  userId: string,
  ratingKey: string,
): Promise<{ watched: boolean; watchedCount: number; total: number; changed: boolean; progress: HistoryEntry | null }> {
  if (!/^\d+$/.test(ratingKey)) throw new Error("Invalid rating key");
  const linked = accessToken(userId);
  const before = changesSoFar();
  const item = await localAccountMetadata(ratingKey, linked?.serverToken);
  if (!["movie", "episode", "season", "show"].includes(item.type || "")) {
    throw new Error("This Plex item does not support watched state");
  }
  const members = await watchedMembers(item, ratingKey, linked?.serverToken);
  // Read with the account's own sign-in, each says what Plex has for it now.
  let changed = false;
  if (linked) {
    historyTransaction(() => {
      for (const member of members) {
        const came = applyPlexState(userId, member.ratingKey!, stateInPlex(member), before, member);
        if (came === "changed" || came === "removed") changed = true;
      }
    });
  }
  const watchedCount = members.reduce(
    (count, member) => count + (getProgress(userId, member.ratingKey!)?.watched ? 1 : 0),
    0,
  );
  return {
    watched: members.length > 0 && watchedCount === members.length,
    watchedCount,
    total: members.length,
    changed,
    progress: item.type === "movie" || item.type === "episode" ? getProgress(userId, ratingKey) : null,
  };
}

/**
 * Explicit user action: always update local Activity and, when present, only
 * that Discord user's linked Plex account.
 */
export async function setPlexItemWatched(
  userId: string,
  ratingKey: string,
  watched: boolean,
): Promise<{ progress: HistoryEntry | null; affected: number }> {
  if (!/^\d+$/.test(ratingKey)) throw new Error("Invalid rating key");
  const linked = accessToken(userId);
  const item = await localAccountMetadata(ratingKey, linked?.serverToken);
  if (!["movie", "episode", "season", "show"].includes(item.type || "")) {
    throw new Error("This Plex item does not support watched state");
  }
  const members = await watchedMembers(item, ratingKey, linked?.serverToken);
  if (members.length === 0) throw new Error("This title has no episodes to update");

  if (linked) {
    // Plex applies scrobble/unscrobble recursively to season and show
    // containers. One parent action avoids hundreds of account requests for a
    // long-running series; local Activity is expanded per episode below so its
    // UI stays exact.
    const response = await plexFetch(
      watched ? "/:/scrobble" : "/:/unscrobble",
      { key: ratingKey, identifier: "com.plexapp.plugins.library" },
      undefined,
      "GET",
      linked.serverToken,
    );
    if (!response.ok) throw new Error(`Plex watched-state update failed (${response.status})`);
  }
  if (!watched) {
    for (const member of members) deleteHistoryEntry(userId, member.ratingKey!);
    return { progress: null, affected: members.length };
  }
  historyTransaction(() => {
    for (const member of members) markWatched(userId, member, linked !== null);
  });
  return {
    progress: members.length === 1 ? getProgress(userId, members[0].ratingKey!) : null,
    affected: members.length,
  };
}

interface RemoteMetadata {
  ratingKey?: string;
  historyKey?: string;
}

type LinkedAccount = NonNullable<ReturnType<typeof accessToken>>;

/** Find raw Plex playback events belonging to the requested Activity titles. */
async function plexHistoryPaths(
  linked: LinkedAccount,
  ratingKeys: ReadonlySet<string>,
): Promise<Set<string>> {
  const paths = new Set<string>();
  if (ratingKeys.size === 0) return paths;
  const onlyRatingKey = ratingKeys.size === 1 ? ratingKeys.values().next().value : undefined;
  let start = 0;
  while (true) {
    const params: Record<string, string> = {
      accountID: linked.row.plex_user_id,
      sort: "viewedAt:desc",
      "X-Plex-Container-Start": String(start),
      "X-Plex-Container-Size": String(HISTORY_PAGE_SIZE),
    };
    // One removal can be filtered by Plex. A bulk clear reads the account
    // history once and filters locally instead of repeating it for every row.
    if (onlyRatingKey) params.metadataItemID = onlyRatingKey;
    const data = await plexJSON<{
      MediaContainer: { Metadata?: RemoteMetadata[]; totalSize?: number };
    }>("/status/sessions/history/all", params, linked.serverToken);
    const items = data.MediaContainer.Metadata || [];
    for (const item of items) {
      if (
        item.ratingKey
        && ratingKeys.has(item.ratingKey)
        && /^\/status\/sessions\/history\/\d+$/.test(item.historyKey || "")
      ) {
        paths.add(item.historyKey!);
      }
    }
    start += items.length;
    const totalSize = data.MediaContainer.totalSize;
    if (
      items.length === 0
      || (typeof totalSize === "number" && start >= totalSize)
      || (totalSize == null && items.length < HISTORY_PAGE_SIZE)
    ) break;
  }
  return paths;
}

async function deletePlexHistoryPaths(linked: LinkedAccount, paths: ReadonlySet<string>): Promise<void> {
  await runWithConcurrency([...paths], 8, async (historyPath) => {
    let response = await plexFetch(historyPath, undefined, undefined, "DELETE", linked.serverToken);
    // Plex documents raw playback-history deletion as an admin operation.
    // Managed users can read their event but some PMS versions reject deleting
    // it, so retry through the configured server-owner token.
    if (response.status === 401 || response.status === 403) {
      response = await plexFetch(historyPath, undefined, undefined, "DELETE");
    }
    if (!response.ok && response.status !== 404) {
      throw new Error(`Plex history removal failed (${response.status})`);
    }
  });
}

/** Clear the independent Plex watched flag and resume position for one title. */
async function clearPlexItemState(
  linked: LinkedAccount,
  ratingKey: string,
  title?: string,
): Promise<void> {
  const item = title ? `“${title}”` : `item ${ratingKey}`;
  const unscrobble = await plexFetch(
    "/:/unscrobble",
    { key: ratingKey, identifier: "com.plexapp.plugins.library" },
    undefined,
    "GET",
    linked.serverToken,
  );
  // A stale Activity row can outlive the Plex library item it referred to.
  // Clearing is idempotent: if Plex says the state is already absent, that is
  // the result we wanted and must not hold the entire history clear hostage.
  if (!unscrobble.ok && unscrobble.status !== 404) {
    throw new Error(`Plex could not clear the watched state for ${item} (${unscrobble.status})`);
  }

  const progress = await plexFetch(
    "/:/progress",
    {
      key: ratingKey,
      identifier: "com.plexapp.plugins.library",
      time: "0",
      state: "stopped",
    },
    undefined,
    "GET",
    linked.serverToken,
  );
  if (progress.ok || progress.status === 404) return;

  // Some PMS releases accept /:/progress for ordinary updates but reject a
  // zero-position reset. Plex's supported fallback removes the item from the
  // Continue Watching hub, which prevents the next account sync from importing
  // the deleted resume row straight back into MonkeyPlex.
  if (progress.status === 400 || progress.status === 405 || progress.status === 501) {
    const dismissed = await plexFetch(
      "/actions/removeFromContinueWatching",
      { ratingKey },
      undefined,
      "PUT",
      linked.serverToken,
    );
    if (dismissed.ok || dismissed.status === 404) return;
    throw new Error(
      `Plex could not clear progress for ${item} `
      + `(progress ${progress.status}, Continue Watching ${dismissed.status})`,
    );
  }

  throw new Error(`Plex could not clear progress for ${item} (${progress.status})`);
}

/**
 * Remove one Activity item from the linked Plex account as well as SQLite.
 *
 * Plex keeps playback-history events separately from watched state and resume
 * position. Clearing all three prevents a later Sync now from restoring the
 * row that the user explicitly removed.
 */
export async function removePlexHistoryEntry(
  userId: string,
  ratingKey: string,
): Promise<{ syncedToPlex: boolean; deletedRemoteEvents: number }> {
  if (!/^\d+$/.test(ratingKey)) throw new Error("Invalid rating key");
  const linked = accessToken(userId);
  if (!linked) {
    deleteHistoryEntry(userId, ratingKey);
    return { syncedToPlex: false, deletedRemoteEvents: 0 };
  }

  const historyPaths = await plexHistoryPaths(linked, new Set([ratingKey]));
  await deletePlexHistoryPaths(linked, historyPaths);
  await clearPlexItemState(linked, ratingKey);

  lastLivePush.delete(`${userId}:${ratingKey}`);
  deleteHistoryEntry(userId, ratingKey);
  return { syncedToPlex: true, deletedRemoteEvents: historyPaths.size };
}

/** Clear every visible Activity history row from the linked Plex account too; `search`, only those it finds. */
export async function clearPlexHistory(
  userId: string,
  search = "",
): Promise<{ syncedToPlex: boolean; removed: number; deletedRemoteEvents: number }> {
  const entries = search ? getHistory(userId, Number.MAX_SAFE_INTEGER, 0, search).items : getAllHistory(userId);
  const clearLocal = () => {
    if (search) for (const entry of entries) deleteHistoryEntry(userId, entry.ratingKey);
    else clearHistory(userId);
  };
  const linked = accessToken(userId);
  if (!linked) {
    clearLocal();
    return { syncedToPlex: false, removed: entries.length, deletedRemoteEvents: 0 };
  }

  const ratingKeys = new Set(entries.map((entry) => entry.ratingKey));
  const historyPaths = await plexHistoryPaths(linked, ratingKeys);
  await deletePlexHistoryPaths(linked, historyPaths);
  await runWithConcurrency(entries, 4, async (entry) => {
    await clearPlexItemState(linked, entry.ratingKey, entry.title);
  });

  for (const ratingKey of ratingKeys) lastLivePush.delete(`${userId}:${ratingKey}`);
  // This also removes hidden Continue Watching dismissal markers, which are
  // local UI state and deliberately absent from getAllHistory().
  clearLocal();
  return {
    syncedToPlex: true,
    removed: entries.length,
    deletedRemoteEvents: historyPaths.size,
  };
}

/**
 * What the account a title was read with has seen of it, or null for nothing.
 *
 * This, and not the account's play history: that keeps every play there was,
 * so a title removed from watched since came back with the next sync.
 */
function stateInPlex(item: AccountMediaMetadata): PlexState | null {
  const count = item.viewCount ?? 0;
  const offset = item.viewOffset ?? 0;
  if (count <= 0 && offset <= 0) return null;
  return {
    watched: offset <= 0,
    positionMs: offset > 0 ? offset : item.duration ?? 0,
    durationMs: item.duration ?? 0,
    viewedAt: (item.lastViewedAt ?? 0) * 1000,
    ...(count > 0 && offset > 0 && { again: true }),
  };
}

type Titles = { MediaContainer: { Metadata?: AccountMediaMetadata[] } };
type Sections = { MediaContainer: { Directory?: Array<{ key: string; type: string }> } };
/** A title's own facts, without the lists that make up most of an answer. */
const FACTS_ONLY = { excludeElements: "Media,Genre,Director,Writer,Role,Country,Collection,Image,UltraBlurColors,Rating,Guid" };

/** The film and TV libraries this server's own sign-in has: an account can have more of the same Plex. */
let ownLibraries: { at: number; keys: Set<string> } | null = null;
const OWN_LIBRARIES_FRESH_MS = 10 * 60_000;
onSettings(["PLEX_URL", "PLEX_TOKEN"], () => { ownLibraries = null; });
async function librariesHere(): Promise<Set<string>> {
  if (ownLibraries && Date.now() - ownLibraries.at < OWN_LIBRARIES_FRESH_MS) return ownLibraries.keys;
  const { MediaContainer: c } = await plexJSON<Sections>("/library/sections");
  const keys = new Set((c.Directory ?? []).map((d) => String(d.key)));
  ownLibraries = { at: Date.now(), keys };
  return keys;
}

/** Every title the account has watched or is in the middle of, by its key. */
async function readViewed(token: string): Promise<Map<string, AccountMediaMetadata>> {
  const viewed = new Map<string, AccountMediaMetadata>();
  const [here, theirs] = await Promise.all([librariesHere(), plexJSON<Sections>("/library/sections", undefined, token)]);
  await Promise.all((theirs.MediaContainer.Directory ?? []).map(async (dir) => {
    const type = dir.type === "movie" ? "1" : dir.type === "show" ? "4" : null;
    if (!type || !here.has(String(dir.key))) return;
    for (let start = 0; ;) {
      let items: AccountMediaMetadata[];
      try {
        items = (await plexJSON<Titles>(`/library/sections/${dir.key}/all`, {
          type,
          sort: "lastViewedAt:desc",
          "X-Plex-Container-Start": String(start),
          "X-Plex-Container-Size": String(VIEWED_PAGE_SIZE),
          ...FACTS_ONLY,
        }, token)).MediaContainer.Metadata ?? [];
      } catch (err) {
        if (goneFromPlex(err)) return;
        throw err;
      }
      for (const item of items) if (item.ratingKey && item.lastViewedAt) viewed.set(item.ratingKey, item);
      start += items.length;
      // Newest first: the first one never viewed ends it.
      if (items.length < VIEWED_PAGE_SIZE || items.some((item) => !item.lastViewedAt)) return;
    }
  }));
  return viewed;
}

/** Titles by their keys, as the account has them. One no longer in Plex, or not shared with it, is left out. */
async function readTitles(ratingKeys: string[], token: string): Promise<AccountMediaMetadata[]> {
  const groups: string[][] = [];
  for (let i = 0; i < ratingKeys.length; i += TITLES_AT_ONCE) groups.push(ratingKeys.slice(i, i + TITLES_AT_ONCE));
  const found: AccountMediaMetadata[] = [];
  await runWithConcurrency(groups, 4, async (group) => {
    try {
      const data = await plexJSON<Titles>(`/library/metadata/${group.join(",")}`, FACTS_ONLY, token);
      for (const item of data.MediaContainer.Metadata ?? []) if (item.ratingKey) found.push(item);
    } catch (err) {
      if (!goneFromPlex(err)) throw err;
    }
  });
  return found;
}

/**
 * What to watch next. For a linked account that is Plex's own list, so it has
 * what Plex's apps have: a title removed there, from watched or from Continue
 * Watching, isn't in it. Without one, or with Plex not answering, it is made
 * from the history here.
 */
export async function getContinueWatchingFor(userId: string, limit = 20): Promise<HistoryEntry[]> {
  const linked = accessToken(userId);
  if (!linked) return getContinueWatching(userId, limit);
  let before = 0;
  let items: AccountMediaMetadata[];
  let here: Set<string>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    [items, here] = await Promise.race([
      Promise.all([
        // Just out of the player, how far they got is on its way there still.
        Promise.allSettled([...onTheWay.get(userId) ?? []]).then(() => {
          before = changesSoFar();
          return plexJSON<Titles>("/hubs/continueWatching/items", {
            // More than asked for: some can be from a library this server doesn't have.
            "X-Plex-Container-Start": "0", "X-Plex-Container-Size": String(limit * 3), ...FACTS_ONLY,
          }, linked.serverToken);
        }).then((data) => data.MediaContainer.Metadata ?? []),
        librariesHere(),
      ]),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${CONTINUE_WAIT_MS / 1000} s`)), CONTINUE_WAIT_MS);
      }),
    ]);
  } catch (err) {
    console.warn(`[Plex Account] Continue Watching for ${userId.substring(0, 8)} made from the history here:`, err instanceof Error ? err.message : err);
    return getContinueWatching(userId, limit);
  } finally {
    clearTimeout(timer);
  }
  const out: Array<HistoryEntry | Promise<HistoryEntry | null>> = [];
  historyTransaction(() => {
    for (const item of items) {
      if (out.length >= limit) break;
      if (!item.ratingKey || (item.type !== "movie" && item.type !== "episode")) continue;
      if (item.librarySectionID != null && !here.has(String(item.librarySectionID))) continue;
      const viewedAt = (item.lastViewedAt ?? 0) * 1000;
      if (isDismissed(userId, item.ratingKey, viewedAt)) continue;
      applyPlexState(userId, item.ratingKey, stateInPlex(item), before, item);
      const line = getProgress(userId, item.ratingKey);
      if (line?.watched) {
        // Finished here, with Plex yet to be told: what comes after it.
        if (item.grandparentRatingKey) out.push(getShowNextUp(userId, item.grandparentRatingKey).catch(() => null));
        continue;
      }
      out.push(line && isResumable(line) ? line : suggestionOf(item, viewedAt || Date.now()));
    }
  });
  return (await Promise.all(out)).filter((entry) => entry !== null);
}

/** Take a title off Continue Watching, in the linked Plex account as well. It keeps its resume point in both. */
export async function dismissContinueWatching(userId: string, ratingKey: string): Promise<void> {
  await dismissFromContinueWatching(userId, ratingKey);
  const linked = accessToken(userId);
  if (linked) await dismissInPlex(userId, linked, ratingKey);
}

/** Never throws: it is off the list here either way. */
async function dismissInPlex(userId: string, linked: LinkedAccount, ratingKey: string): Promise<void> {
  try {
    const response = await plexFetch("/actions/removeFromContinueWatching", { ratingKey }, undefined, "PUT", linked.serverToken);
    if (!response.ok && response.status !== 404) throw new Error(`Plex answered ${response.status}`);
  } catch (err) {
    console.warn(`[Plex Account] Continue Watching removal for ${userId.substring(0, 8)} not taken by Plex:`, err instanceof Error ? err.message : err);
  }
}

export async function pushProgressToPlex(
  userId: string,
  entry: HistoryEntry,
  force = false,
  clearWatchedState = entry.becameUnwatched === true,
): Promise<boolean> {
  const linked = accessToken(userId);
  if (!linked || entry.plexHasIt) return false;
  const key = `${userId}:${entry.ratingKey}`;
  const now = Date.now();
  const last = lastLivePush.get(key) ?? 0;
  if (!force && now - last < LIVE_PUSH_INTERVAL_MS) return false;
  lastLivePush.set(key, now);
  const telling = tellPlex(linked, entry, clearWatchedState);
  const others = onTheWay.get(userId) ?? new Set();
  onTheWay.set(userId, others.add(telling));
  try {
    await telling;
  } catch (err) {
    if (!goneFromPlex(err)) retryLater(userId);
    throw err;
  } finally {
    others.delete(telling);
    if (others.size === 0) onTheWay.delete(userId);
  }
  markSent(userId, entry.ratingKey, entry.updatedAt);
  return true;
}

/** One title's state sent to the linked account. Throws unless Plex took it. */
async function tellPlex(linked: LinkedAccount, entry: HistoryEntry, clearWatchedState: boolean): Promise<void> {
  if (entry.watched) {
    const response = await plexFetch(
      "/:/scrobble",
      { key: entry.ratingKey, identifier: "com.plexapp.plugins.library" },
      { "X-Plex-Client-Identifier": CLIENT_ID },
      "PUT",
      linked.serverToken,
    );
    if (!response.ok) throw new Error(`Plex watched-state update failed (${response.status})`);
    return;
  }

  // Plex stores the played flag independently of the resume position. When a
  // completed title is replayed from the middle, clear that flag before sending
  // the new partial position so Plex also changes it back to unwatched.
  if (clearWatchedState) {
    const unscrobble = await plexFetch(
      "/:/unscrobble",
      { key: entry.ratingKey, identifier: "com.plexapp.plugins.library" },
      undefined,
      "GET",
      linked.serverToken,
    );
    if (!unscrobble.ok) throw new Error(`Plex watched-state update failed (${unscrobble.status})`);
  }

  // /:/timeline represents an active Plex player. Sending it with a linked
  // user's token creates a synthetic Now Playing session in Plex/Tautulli even
  // though the shared server account is delivering the video. /:/progress is
  // the lighter resume-position endpoint: it updates Continue Watching without
  // claiming that the linked account is playing or consuming another stream.
  const response = await plexFetch(
    "/:/progress",
    {
      key: entry.ratingKey,
      identifier: "com.plexapp.plugins.library",
      time: String(entry.positionMs),
      state: "stopped",
    },
    undefined,
    "GET",
    linked.serverToken,
  );
  // Back at the very start there is no resume point to keep, and Plex refuses one.
  if (response.status === 400 && !isResumable(entry)) return;
  if (!response.ok) throw new Error(`Plex progress update failed (${response.status})`);
}

const lastLivePush = new LruMap<string, number>(10_000);

export interface SyncResult {
  /** Titles taken over from Plex. */
  imported: number;
  /** Titles removed here, for not being watched in Plex any more. */
  removed: number;
  /** Titles Plex hadn't been told of. */
  exported: number;
}
const syncInFlight = new Map<string, Promise<SyncResult>>();

/** Users with something Plex couldn't be told: how often it was tried again, and the next time, if one is set. */
const retries = new Map<string, { tried: number; timer: ReturnType<typeof setTimeout> | null }>();

function stopRetrying(userId: string): void {
  clearTimeout(retries.get(userId)?.timer ?? undefined);
  retries.delete(userId);
}

/**
 * Plex away while something was watched: it is told as soon as it is back, not
 * the next time the Activity is opened. A sync does it, so that whatever was
 * done in Plex since still counts.
 */
function retryLater(userId: string): void {
  const retry = retries.get(userId) ?? { tried: 0, timer: null };
  if (retry.timer || retry.tried >= RETRY_MINUTES.length) return;
  retry.timer = setTimeout(() => {
    retry.timer = null;
    retry.tried++;
    if (getUnsent(userId).length === 0 || !accessToken(userId)) stopRetrying(userId);
    // It sets the next one itself when Plex takes only some of it.
    else syncPlexAccount(userId).catch(() => retryLater(userId));
  }, RETRY_MINUTES[retry.tried] * 60_000);
  retry.timer.unref();
  retries.set(userId, retry);
}

/** What is on its way to Plex, by user: Continue Watching waits for it, as it changes that list. */
const onTheWay = new Map<string, Set<Promise<void>>>();

/**
 * Plex answering 404: the title, or the library, is no longer there — a file
 * replaced by a new copy has a new ratingKey. One such title skipped, not the
 * whole sync failed: the first Sync in a week (run 29, A10 retest) stopped on
 * one with "Plex API error: 404" and brought nothing in.
 */
function goneFromPlex(err: unknown): boolean {
  return err instanceof Error && /^Plex .*(?:error: 404\b|\(404\))/.test(err.message);
}

async function runWithConcurrency<T>(items: T[], count: number, work: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(count, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++];
      await work(item);
    }
  });
  await Promise.all(workers);
}

/**
 * The account is still signed in, asked of plex.tv. A Plex server that lets its
 * own network in without a sign-in answers a sign-in that has ended as its
 * owner, and a sync took the owner's history for the user's.
 */
async function stillSignedIn(userId: string, linked: LinkedAccount): Promise<void> {
  let status: number;
  try {
    status = (await plexCloudFetch("https://plex.tv/api/v2/user", {
      headers: { ...plexTvHeaders(), "X-Plex-Token": linked.accountToken },
    })).status;
  } catch {
    return; // plex.tv away: the server itself still knows the account
  }
  if (status === 401) throw signedOut(userId);
}

/** The server doesn't take the account's sign-in for it any more: a new one, from plex.tv. */
async function renewServerToken(userId: string, linked: LinkedAccount): Promise<string> {
  try {
    const token = await serverTokenForAccount(linked.accountToken);
    setServerToken.run(encryptToken(token), userId);
    return token;
  } catch (err) {
    if (err instanceof PlexCloudError && err.status === 401) throw signedOut(userId);
    throw err;
  }
}

/**
 * Bring the history here and the linked Plex account together.
 *
 * Plex says what the account has watched and is in the middle of, all of it,
 * and the history here is made the same: what is new there comes here, and what
 * was removed there goes here too. The other way only what Plex hasn't been
 * told of yet is sent. That is nothing, unless it was away while something was
 * watched, or the account has just been linked.
 */
export function syncPlexAccount(userId: string): Promise<SyncResult> {
  const running = syncInFlight.get(userId);
  if (running) return running;
  const promise = (async () => {
    const linked = accessToken(userId);
    if (!linked) throw new Error("No Plex account is linked");
    try {
      const startedAt = Date.now();
      let before = changesSoFar();
      let token = linked.serverToken;
      const [viewed] = await Promise.all([
        readViewed(token).catch(async (err) => {
          if (!/Plex API error: 401\b/.test(String(err))) throw err;
          token = await renewServerToken(userId, linked);
          before = changesSoFar();
          return readViewed(token);
        }),
        stillSignedIn(userId, linked),
      ]);
      // What is here and not among those: nothing seen of it any more, or no
      // longer in Plex, or not shared with the account. Plex is asked which.
      const missing = getAllHistory(userId).map((entry) => entry.ratingKey).filter((key) => !viewed.has(key));
      const checked = await readTitles(missing, token);

      const result: SyncResult = { imported: 0, removed: 0, exported: 0 };
      const toSend: string[] = [];
      const items = [...viewed.values(), ...checked];
      for (let i = 0; i < items.length; i += VIEWED_PAGE_SIZE) {
        historyTransaction(() => {
          for (const item of items.slice(i, i + VIEWED_PAGE_SIZE)) {
            const came = applyPlexState(userId, item.ratingKey!, stateInPlex(item), before, item);
            if (came === "changed") result.imported++;
            else if (came === "removed") result.removed++;
            else if (came === "unsent") toSend.push(item.ratingKey!);
          }
        });
        // Thousands of them, the first time: the rooms go on in between.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      let failed = 0;
      let again = false;
      await runWithConcurrency(toSend, 4, async (ratingKey) => {
        const entry = getProgress(userId, ratingKey);
        if (!entry) return;
        const dismissed = isDismissed(userId, ratingKey, entry.updatedAt);
        try {
          // Only its position: a film watched in Plex long ago stays counted.
          if (await pushProgressToPlex(userId, entry, true, false)) result.exported++;
          // Taken off Continue Watching here before Plex knew of it.
          if (dismissed) await dismissInPlex(userId, linked, ratingKey);
        } catch (err) {
          failed++;
          if (!goneFromPlex(err)) again = true;
          if (failed === 1) console.warn(`[Plex Account] Sync for ${userId.substring(0, 8)}: Plex didn't take ${ratingKey}:`, err instanceof Error ? err.message : err);
        }
      });
      if (again) retryLater(userId);
      else stopRetrying(userId);
      if (result.imported || result.removed || result.exported || failed) {
        console.log(`[Plex Account] Sync for ${userId.substring(0, 8)}: ${result.imported} from Plex, ${result.removed} removed, `
          + `${result.exported} sent${failed ? `, ${failed} not taken` : ""}, of ${viewed.size} in ${Date.now() - startedAt} ms`);
      }
      updateSync.run(Date.now(), null, userId);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      updateSync.run(linked.row.last_sync_at, message.slice(0, 500), userId);
      throw err;
    }
  })().finally(() => syncInFlight.delete(userId));
  syncInFlight.set(userId, promise);
  return promise;
}

export function closePlexAccountsDb(): void {
  db.close();
}
