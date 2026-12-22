import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { sizeSetting } from "./env-settings.js";
import { liveSettings } from "./live-settings.js";

// Artwork paths are content-addressed by Plex/TMDB in practice, so keeping the
// resized result for a season is both safe and much cheaper than regenerating
// cast and collection art after every routine deployment.
const DEFAULT_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const DEFAULT_MAX_BYTES = 10 * 1024 ** 3; // 10 GB

let TTL_MS!: number;
/**
 * The size limit. THUMB_CACHE_MAX_SIZE takes a unit — "10G", "500M", "2T".
 * THUMB_CACHE_MAX_MB, the older setting, is read when it is unset, and a bare
 * number in either is megabytes. It used to be parsed with parseInt, which
 * read "50G" as 50 MB.
 */
let MAX_BYTES!: number;
liveSettings(["THUMB_CACHE_TTL_MS", "THUMB_CACHE_MAX_SIZE", "THUMB_CACHE_MAX_MB"], () => {
  TTL_MS = parseInt(process.env.THUMB_CACHE_TTL_MS || "", 10) || DEFAULT_TTL_MS;
  MAX_BYTES = process.env.THUMB_CACHE_MAX_SIZE?.trim()
    ? sizeSetting("THUMB_CACHE_MAX_SIZE", DEFAULT_MAX_BYTES)
    : sizeSetting("THUMB_CACHE_MAX_MB", DEFAULT_MAX_BYTES);
});

const dbDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(
      import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname),
      "../../data",
    );
fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, "thumb-cache.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS thumbs (
    path TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    data BLOB NOT NULL,
    cached_at INTEGER NOT NULL
  )
`);

const stmtGet = db.prepare<[string], { content_type: string; data: Buffer; cached_at: number }>(
  "SELECT content_type, data, cached_at FROM thumbs WHERE path = ?",
);

const stmtSet = db.prepare(
  "INSERT OR REPLACE INTO thumbs (path, content_type, data, cached_at) VALUES (?, ?, ?, ?)",
);

const stmtDeleteExpired = db.prepare<[number], { freed: number }>(
  "DELETE FROM thumbs WHERE cached_at < ? RETURNING LENGTH(data) AS freed",
);

const stmtSizeOf = db.prepare<[string], { len: number }>(
  "SELECT LENGTH(data) AS len FROM thumbs WHERE path = ?",
);

const stmtDeleteOne = db.prepare("DELETE FROM thumbs WHERE path = ?");

const stmtCachedAt = db.prepare<[string], { cached_at: number }>(
  "SELECT cached_at FROM thumbs WHERE path = ?",
);

// Eviction and the expiry sweep both order by cached_at, and `get` deletes by
// primary key. Without this index every write scanned the whole table — up to
// 500 MB of BLOBs — twice.
db.exec("CREATE INDEX IF NOT EXISTS idx_thumbs_cached_at ON thumbs (cached_at)");

const stmtEvictOldest = db.prepare<[number], { freed: number }>(
  `DELETE FROM thumbs WHERE path IN (
     SELECT path FROM thumbs ORDER BY cached_at ASC LIMIT ?
   ) RETURNING LENGTH(data) AS freed`,
);

/**
 * Running total of cached bytes, seeded once at startup.
 *
 * The alternative — `SELECT SUM(LENGTH(data))` — is a full scan of every BLOB
 * in the table, and it ran on every single write. better-sqlite3 is synchronous,
 * so that was happening on the event loop of a server whose main job is
 * proxying video segments, roughly 200 times over while a library page loads.
 */
/*
 * Seeded from a total the database keeps itself (thumbs_size, kept by the
 * triggers below), not by adding up every image at each start: that read the
 * whole table, and on the test bot's 49 GB of it the server took 55 s to
 * start, every start (17 December), longer than a player holds, so a restart
 * mid-film always stopped the picture. The images are added up once, the
 * first time a database without the total is opened.
 */
const seedStartedAt = performance.now();
// INSERT OR REPLACE deletes the row it replaces, and that delete runs the
// delete trigger only with this on.
db.pragma("recursive_triggers = ON");
const seeded = db.transaction(() => {
  db.exec("CREATE TABLE IF NOT EXISTS thumbs_size (id INTEGER PRIMARY KEY CHECK (id = 1), bytes INTEGER NOT NULL)");
  const had = db.prepare<[], { bytes: number }>("SELECT bytes FROM thumbs_size WHERE id = 1").get();
  if (!had) db.exec("INSERT INTO thumbs_size (id, bytes) SELECT 1, COALESCE(SUM(LENGTH(data)), 0) FROM thumbs");
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS thumbs_size_insert AFTER INSERT ON thumbs BEGIN
      UPDATE thumbs_size SET bytes = bytes + LENGTH(NEW.data) WHERE id = 1;
    END;
    CREATE TRIGGER IF NOT EXISTS thumbs_size_delete AFTER DELETE ON thumbs BEGIN
      UPDATE thumbs_size SET bytes = bytes - LENGTH(OLD.data) WHERE id = 1;
    END;
    CREATE TRIGGER IF NOT EXISTS thumbs_size_update AFTER UPDATE OF data ON thumbs BEGIN
      UPDATE thumbs_size SET bytes = bytes + LENGTH(NEW.data) - LENGTH(OLD.data) WHERE id = 1;
    END;
  `);
  return !had;
})();
let totalBytes = Math.max(0,
  db.prepare<[], { bytes: number }>("SELECT bytes FROM thumbs_size WHERE id = 1").get()?.bytes ?? 0);
console.log(
  `[ThumbCache] ${Math.round(totalBytes / 1024 ** 2)} MB kept of ${Math.round(MAX_BYTES / 1024 ** 2)} MB,`,
  seeded ? `added up from every image (once) in ${Math.round(performance.now() - seedStartedAt)} ms`
    : `read in ${Math.round(performance.now() - seedStartedAt)} ms`,
);

/** How often expired rows are swept. Was once per write; nothing about expiry
 *  is urgent enough to justify that, and `get` rejects stale rows anyway. */
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

interface CacheEntry {
  contentType: string;
  data: Buffer;
}

export function get(thumbPath: string): CacheEntry | null {
  const row = stmtGet.get(thumbPath);
  if (!row) return null;

  // Check TTL
  if (Date.now() - row.cached_at > TTL_MS) {
    stmtDeleteOne.run(thumbPath);
    totalBytes = Math.max(0, totalBytes - row.data.length);
    return null;
  }

  return { contentType: row.content_type, data: row.data };
}

/**
 * Whether a fresh entry exists, without reading its image. The cache warmer
 * asks this of thousands of entries a pass, and `get` would load every one of
 * them only to throw it away.
 */
export function has(thumbPath: string): boolean {
  const row = stmtCachedAt.get(thumbPath);
  return !!row && Date.now() - row.cached_at <= TTL_MS;
}

export function set(thumbPath: string, contentType: string, data: Buffer): void {
  // INSERT OR REPLACE, so an overwrite has to discount whatever it displaced —
  // otherwise the running total drifts up and evicts far more than it should.
  const existing = stmtSizeOf.get(thumbPath);
  stmtSet.run(thumbPath, contentType, data, Date.now());
  totalBytes += data.length - (existing?.len ?? 0);

  // Evict oldest first, in batches, counting the bytes each batch actually
  // freed rather than re-summing the table.
  while (totalBytes > MAX_BYTES) {
    const freed = stmtEvictOldest.all(50);
    if (freed.length === 0) break; // nothing left to evict
    for (const row of freed) totalBytes -= row.freed;
  }
}

/** How much is cached and how much may be, in bytes. */
export function usage(): { bytes: number; maxBytes: number } {
  return { bytes: totalBytes, maxBytes: MAX_BYTES };
}

/** What is kept, for the admin page: how many, how long for, the newest. */
export function thumbCacheSummary(limit = 100): {
  count: number; oldest: number | null; newest: number | null; ttlMs: number;
  items: Array<{ path: string; bytes: number; cachedAt: number }>;
} {
  const totals = db.prepare("SELECT COUNT(*) AS n, MIN(cached_at) AS oldest, MAX(cached_at) AS newest FROM thumbs")
    .get() as { n: number; oldest: number | null; newest: number | null };
  const items = (db.prepare("SELECT path, length(data) AS bytes, cached_at FROM thumbs ORDER BY cached_at DESC LIMIT ?")
    .all(limit) as Array<{ path: string; bytes: number; cached_at: number }>)
    .map((r) => ({ path: r.path, bytes: r.bytes, cachedAt: r.cached_at }));
  return { count: totals.n, oldest: totals.oldest, newest: totals.newest, ttlMs: TTL_MS, items };
}

/** Drop expired rows. On a timer rather than on every write — see SWEEP_INTERVAL_MS. */
function sweepExpired(): void {
  const gone = stmtDeleteExpired.all(Date.now() - TTL_MS);
  for (const row of gone) totalBytes -= row.freed;
  if (totalBytes < 0) totalBytes = 0;
}

const sweepTimer = setInterval(sweepExpired, SWEEP_INTERVAL_MS);
// Never hold the process open for a cache sweep.
sweepTimer.unref();

export function close(): void {
  clearInterval(sweepTimer);
  db.close();
}
