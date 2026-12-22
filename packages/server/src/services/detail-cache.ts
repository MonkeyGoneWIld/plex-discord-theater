/**
 * Persistent detail-page cache.
 *
 * The old caches lived only in Maps inside routes/plex.ts. Every container
 * restart therefore made the cache warmer rebuild the same hundreds of titles
 * against Plex. These rows live beside the other SQLite state in /data, so a
 * deployment can reuse them. The warmer records Plex's `updatedAt` after both
 * halves of a title have been rebuilt and only invalidates rows whose source
 * version has actually changed.
 */

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DetailCacheKind = "meta" | "related";

export interface DetailCacheEntry<T> {
  payload: T;
  sourceUpdatedAt: number | null;
  cachedAt: number;
}

interface DetailCacheRow {
  payload_json: string;
  source_updated_at: number | null;
  cached_at: number;
}

const dbDir = process.env.THUMB_CACHE_DIR
  ? path.resolve(process.env.THUMB_CACHE_DIR)
  : path.resolve(
      import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname),
      "../../data",
    );
fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, "detail-cache.sqlite"));
const MAX_REUSE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * How long a saved row is answered from without being rebuilt. The warmer
 * refreshes the titles it covers on the same schedule. This is what refreshes
 * everything else: a title older than the warmed set, an episode of a show
 * outside it. Before it, a row read from disk was used for ever.
 */
export const DETAIL_MAX_AGE_MS = MAX_REUSE_AGE_MS;
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS detail_cache (
    kind TEXT NOT NULL CHECK (kind IN ('meta', 'related')),
    rating_key TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    source_updated_at INTEGER,
    cached_at INTEGER NOT NULL,
    PRIMARY KEY (kind, rating_key)
  );
  CREATE INDEX IF NOT EXISTS idx_detail_cache_source
    ON detail_cache (rating_key, source_updated_at);
  CREATE TABLE IF NOT EXISTS season_episodes (
    season_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    cached_at INTEGER NOT NULL
  );
`);

const readStmt = db.prepare<[DetailCacheKind, string], DetailCacheRow>(`
  SELECT payload_json, source_updated_at, cached_at
  FROM detail_cache
  WHERE kind = ? AND rating_key = ?
`);
const writeStmt = db.prepare(`
  INSERT INTO detail_cache (kind, rating_key, payload_json, source_updated_at, cached_at)
  VALUES (?, ?, ?, NULL, ?)
  ON CONFLICT(kind, rating_key) DO UPDATE SET
    payload_json = excluded.payload_json,
    source_updated_at = NULL,
    cached_at = excluded.cached_at
`);
const versionsStmt = db.prepare<[string], { kind: DetailCacheKind; source_updated_at: number | null; cached_at: number }>(`
  SELECT kind, source_updated_at, cached_at
  FROM detail_cache
  WHERE rating_key = ?
`);
const markStmt = db.prepare(`
  UPDATE detail_cache
  SET source_updated_at = ?
  WHERE rating_key = ?
`);
const deleteStmt = db.prepare("DELETE FROM detail_cache WHERE rating_key = ?");

export function readDetailCache<T>(kind: DetailCacheKind, ratingKey: string): DetailCacheEntry<T> | null {
  const row = readStmt.get(kind, ratingKey);
  if (!row) return null;
  try {
    return {
      payload: JSON.parse(row.payload_json) as T,
      sourceUpdatedAt: row.source_updated_at,
      cachedAt: row.cached_at,
    };
  } catch {
    // A partial/corrupt row should cost one refetch, not break every detail page.
    db.prepare("DELETE FROM detail_cache WHERE kind = ? AND rating_key = ?").run(kind, ratingKey);
    return null;
  }
}

export function writeDetailCache(kind: DetailCacheKind, ratingKey: string, payload: unknown): void {
  writeStmt.run(kind, ratingKey, JSON.stringify(payload), Date.now());
}

/**
 * True only after every half named was built from this Plex version, within
 * the last week. A title has both; an episode has no related rows, so the
 * warmer asks about its metadata alone.
 */
export function detailCacheMatches(
  ratingKey: string,
  sourceUpdatedAt: number,
  kinds: readonly DetailCacheKind[] = ["meta", "related"],
): boolean {
  const rows = versionsStmt.all(ratingKey);
  const oldestAllowed = Date.now() - MAX_REUSE_AGE_MS;
  return kinds.every((kind) => rows.some(
    (row) => row.kind === kind && row.source_updated_at === sourceUpdatedAt && row.cached_at >= oldestAllowed,
  ));
}

/** Mark meta + related atomically after a complete warm succeeds. */
const markVersionTransaction = db.transaction((ratingKey: string, sourceUpdatedAt: number) => {
  markStmt.run(sourceUpdatedAt, ratingKey);
});

export function markDetailCacheVersion(ratingKey: string, sourceUpdatedAt: number): void {
  markVersionTransaction(ratingKey, sourceUpdatedAt);
}

export function invalidateDetailCache(ratingKey: string): void {
  deleteStmt.run(ratingKey);
}

/** Another Plex server: its titles are others, whatever their numbers. */
export function clearDetailCache(): void {
  db.exec("DELETE FROM detail_cache; DELETE FROM season_episodes;");
}

const readSeasonStmt = db.prepare<[string], { payload_json: string; cached_at: number }>(
  "SELECT payload_json, cached_at FROM season_episodes WHERE season_key = ?",
);
const writeSeasonStmt = db.prepare(`
  INSERT INTO season_episodes (season_key, payload_json, cached_at) VALUES (?, ?, ?)
  ON CONFLICT(season_key) DO UPDATE SET
    payload_json = excluded.payload_json,
    cached_at = excluded.cached_at
`);

/**
 * A season's full episode list from TVDB or TMDB — the one that shows its
 * missing and upcoming episodes. Kept in its own table: it is not a detail
 * page half, and it ages by the clock rather than by Plex's updatedAt.
 */
export function readSeasonEpisodes<T>(seasonKey: string): { payload: T; cachedAt: number } | null {
  const row = readSeasonStmt.get(seasonKey);
  if (!row) return null;
  try {
    return { payload: JSON.parse(row.payload_json) as T, cachedAt: row.cached_at };
  } catch {
    db.prepare("DELETE FROM season_episodes WHERE season_key = ?").run(seasonKey);
    return null;
  }
}

export function writeSeasonEpisodes(seasonKey: string, payload: unknown): void {
  writeSeasonStmt.run(seasonKey, JSON.stringify(payload), Date.now());
}

/** What is kept, for the admin page: how many of each, and the newest titles. */
export function detailCacheSummary(limit = 200): {
  meta: number; related: number; seasons: number; bytes: number;
  items: Array<{ ratingKey: string; title: string | null; type: string | null; year: number | null; bytes: number; cachedAt: number }>;
} {
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const items = (db.prepare(`SELECT rating_key, json_extract(payload_json, '$.title') AS title,
      json_extract(payload_json, '$.type') AS type, json_extract(payload_json, '$.year') AS year,
      length(payload_json) AS bytes, cached_at
    FROM detail_cache WHERE kind = 'meta' ORDER BY cached_at DESC LIMIT ?`).all(limit) as Array<{
      rating_key: string; title: unknown; type: unknown; year: unknown; bytes: number; cached_at: number }>)
    .map((r) => ({
      ratingKey: r.rating_key,
      title: typeof r.title === "string" ? r.title : null,
      type: typeof r.type === "string" ? r.type : null,
      year: typeof r.year === "number" ? r.year : null,
      bytes: r.bytes,
      cachedAt: r.cached_at,
    }));
  return {
    meta: count("SELECT COUNT(*) AS n FROM detail_cache WHERE kind = 'meta'"),
    related: count("SELECT COUNT(*) AS n FROM detail_cache WHERE kind = 'related'"),
    seasons: count("SELECT COUNT(*) AS n FROM season_episodes"),
    bytes: count(`SELECT COALESCE((SELECT SUM(length(payload_json)) FROM detail_cache), 0)
      + COALESCE((SELECT SUM(length(payload_json)) FROM season_episodes), 0) AS n`),
    items,
  };
}

/** The titles of these items, as their details have them. */
export function detailCacheTitles(ratingKeys: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const stmt = db.prepare("SELECT json_extract(payload_json, '$.title') AS title FROM detail_cache WHERE kind = 'meta' AND rating_key = ?");
  for (const key of new Set(ratingKeys)) {
    const row = stmt.get(key) as { title: unknown } | undefined;
    if (typeof row?.title === "string") out.set(key, row.title);
  }
  return out;
}

export function closeDetailCache(): void {
  db.close();
}
