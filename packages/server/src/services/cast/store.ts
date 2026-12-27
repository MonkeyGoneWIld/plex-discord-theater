/**
 * What the scan keeps, beside the app's other data (cast.sqlite): who was in
 * each title, so that it is looked at once; what each photo's face looks like;
 * how somebody has looked in the titles seen so far; and what was put right by
 * hand in the dashboard. No pictures: a face is kept as numbers, and shown
 * again from Plex's own previews.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { dot } from "./grouping.js";
import type { Span } from "./timeline.js";
import type { Sample } from "./title-scan.js";

/** Raised when the same pictures would be read better: what was kept is then read again the next time it is played. */
export const RULES = 1;
/** Titles kept, the ones played longest ago going first. */
const MOST_TITLES = 5_000;
/** Looks kept of one person, and how alike two of them may be to be worth keeping both. */
const MOST_LOOKS = 10;
const SAME_LOOK = 0.8;
const NOTHING_FOUND_MS = 30 * 24 * 60 * 60_000;

/** One of a title's cast. */
export interface Member { name: string; role: string | null; thumb: string | null }
/** Everyone told apart in a title: named or not, the ones seen most first. `vector` is base64. */
export interface KeptPerson { person: number | null; shown: boolean; sure: number; pictures: number; vector: string; samples: Sample[]; spans: Span[]; byHand?: true }
export interface KeptScan {
  members: Member[];
  covered: Span[];
  pictures: number;
  /** Seconds from one picture looked at to the next, and how many of Plex's that is. */
  stepS: number;
  every: number;
  found: KeptPerson[];
  tookMs: number;
  /** TMDB or TheTVDB had photos to add. */
  morePhotos: boolean;
}
export interface TitleRow { partId: number; size: number; ratingKey: string; showKey: string | null; title: string; at: number }

export const nameKey = (name: string) => name.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
export const toText = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
export function toVector(b: Buffer | string): Float32Array {
  const bytes = typeof b === "string" ? Buffer.from(b, "base64") : b;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
const blob = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);

export function dataDir(): string {
  return process.env.THUMB_CACHE_DIR
    ? path.resolve(process.env.THUMB_CACHE_DIR)
    : path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "../../../data");
}

export class CastStore {
  readonly #db: Database.Database;

  constructor(file = path.join(dataDir(), "cast.sqlite")) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#db = new Database(file);
    this.#db.pragma("journal_mode = WAL");
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS titles (
        part_id INTEGER NOT NULL, size INTEGER NOT NULL, rules INTEGER NOT NULL,
        rating_key TEXT NOT NULL, show_key TEXT, title TEXT NOT NULL, scan TEXT NOT NULL,
        at INTEGER NOT NULL, used_at INTEGER NOT NULL, PRIMARY KEY (part_id)
      );
      CREATE INDEX IF NOT EXISTS idx_titles_used ON titles (used_at);
      CREATE TABLE IF NOT EXISTS photos (url TEXT PRIMARY KEY, vector BLOB, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (key TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS looks (id INTEGER PRIMARY KEY, person TEXT NOT NULL, vector BLOB NOT NULL, by_hand INTEGER NOT NULL, weight REAL NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_looks_person ON looks (person);
      CREATE TABLE IF NOT EXISTS fixes (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, person TEXT, vector BLOB NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_fixes_scope ON fixes (scope);
    `);
  }

  /** Null when it was never looked at, its file is another one since, or it would be read better now. */
  title(partId: number, size: number): KeptScan | null {
    const row = this.#db.prepare("SELECT size, rules, scan FROM titles WHERE part_id = ?").get(partId) as { size: number; rules: number; scan: string } | undefined;
    if (!row || row.size !== size || row.rules !== RULES) return null;
    try {
      const scan = JSON.parse(row.scan) as KeptScan;
      this.#db.prepare("UPDATE titles SET used_at = ? WHERE part_id = ?").run(Date.now(), partId);
      return scan;
    } catch {
      return null;
    }
  }

  /** `at`: when it was looked at, where that isn't now. */
  keepTitle(row: Omit<TitleRow, "at"> & { at?: number }, scan: KeptScan): void {
    const now = Date.now();
    this.#db.prepare(`INSERT OR REPLACE INTO titles (part_id, size, rules, rating_key, show_key, title, scan, at, used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.partId, row.size, RULES, row.ratingKey, row.showKey, row.title, JSON.stringify(scan), row.at ?? now, now);
    this.#db.prepare("DELETE FROM titles WHERE part_id IN (SELECT part_id FROM titles ORDER BY used_at DESC LIMIT -1 OFFSET ?)").run(MOST_TITLES);
  }

  /** The ones played last, of the names (`q`) asked for. */
  titles({ q = "", limit = 200, offset = 0 }: { q?: string; limit?: number; offset?: number } = {}): Array<TitleRow & { scan: KeptScan }> {
    return this.#rows("title LIKE ? ESCAPE '\\' ORDER BY used_at DESC LIMIT ? OFFSET ?", `%${q.replace(/[\\%_]/g, "\\$&")}%`, limit, offset);
  }
  /** Every episode looked at of a show. */
  episodes(showKey: string): Array<TitleRow & { scan: KeptScan }> {
    return this.#rows("show_key = ?", showKey);
  }
  #rows(where: string, ...of: Array<string | number>): Array<TitleRow & { scan: KeptScan }> {
    return (this.#db.prepare(`SELECT part_id AS partId, size, rating_key AS ratingKey, show_key AS showKey, title, at, scan
      FROM titles WHERE rules = ? AND ${where}`).all(RULES, ...of) as Array<TitleRow & { scan: string }>)
      .flatMap((r) => { try { return [{ ...r, scan: JSON.parse(r.scan) as KeptScan }]; } catch { return []; } });
  }

  row(partId: number): (TitleRow & { scan: KeptScan }) | null {
    return this.#rows("part_id = ?", partId)[0] ?? null;
  }

  count(q = ""): number {
    return (this.#db.prepare("SELECT COUNT(*) AS n FROM titles WHERE rules = ? AND title LIKE ? ESCAPE '\\'").get(RULES, `%${q.replace(/[\\%_]/g, "\\$&")}%`) as { n: number }).n;
  }

  /** Undefined: never read, or nothing was found in it a month ago. Null: no face in it. */
  photo(url: string): Float32Array | null | undefined {
    const row = this.#db.prepare("SELECT vector, at FROM photos WHERE url = ?").get(url) as { vector: Buffer | null; at: number } | undefined;
    if (!row) return undefined;
    if (row.vector) return toVector(row.vector);
    return Date.now() - row.at < NOTHING_FOUND_MS ? null : undefined;
  }
  keepPhoto(url: string, vector: Float32Array | null): void {
    this.#db.prepare("INSERT OR REPLACE INTO photos (url, vector, at) VALUES (?, ?, ?)").run(url, vector ? blob(vector) : null, Date.now());
  }

  /** What TMDB or TheTVDB answered, for as long as it is good. */
  source<T>(key: string, goodForMs: number): T | null {
    const row = this.#db.prepare("SELECT json, at FROM sources WHERE key = ?").get(key) as { json: string; at: number } | undefined;
    if (!row || Date.now() - row.at > goodForMs) return null;
    try { return JSON.parse(row.json) as T; } catch { return null; }
  }
  keepSource(key: string, value: unknown): void {
    this.#db.prepare("INSERT OR REPLACE INTO sources (key, json, at) VALUES (?, ?, ?)").run(key, JSON.stringify(value), Date.now());
  }

  /** How somebody has looked in titles seen before, and where put right by hand. */
  looksOf(name: string): Float32Array[] {
    return (this.#db.prepare("SELECT vector FROM looks WHERE person = ?").all(nameKey(name)) as Array<{ vector: Buffer }>).map((r) => toVector(r.vector));
  }
  /** Another look of theirs, unless one much like it is there; the ones seen least go when there are too many, those put right by hand never. */
  keepLook(name: string, vector: Float32Array, weight: number, byHand = false): void {
    const person = nameKey(name);
    const had = this.#db.prepare("SELECT id, vector, by_hand AS byHand, weight FROM looks WHERE person = ?").all(person) as Array<{ id: number; vector: Buffer; byHand: number; weight: number }>;
    const same = had.find((h) => dot(toVector(h.vector), vector) >= SAME_LOOK);
    if (same) {
      if (byHand && !same.byHand) this.#db.prepare("UPDATE looks SET by_hand = 1 WHERE id = ?").run(same.id);
      return;
    }
    this.#db.prepare("INSERT INTO looks (person, vector, by_hand, weight, at) VALUES (?, ?, ?, ?, ?)").run(person, blob(vector), byHand ? 1 : 0, weight, Date.now());
    const spare = had.filter((h) => !h.byHand).sort((a, b) => a.weight - b.weight);
    if (had.length + 1 > MOST_LOOKS && spare[0]) this.#db.prepare("DELETE FROM looks WHERE id = ?").run(spare[0].id);
  }
  /** A look taken back: it was somebody else's. */
  dropLooksLike(name: string, vector: Float32Array): void {
    for (const h of this.#db.prepare("SELECT id, vector FROM looks WHERE person = ?").all(nameKey(name)) as Array<{ id: number; vector: Buffer }>) {
      if (dot(toVector(h.vector), vector) >= 0.7) this.#db.prepare("DELETE FROM looks WHERE id = ?").run(h.id);
    }
  }

  /** Put right by hand, for a movie or for every episode of a show (`scope` is its key). `person` null: nobody in the cast. */
  fixesFor(scope: string): Array<{ person: string | null; vector: Float32Array }> {
    return (this.#db.prepare("SELECT person, vector FROM fixes WHERE scope = ? ORDER BY id DESC").all(scope) as Array<{ person: string | null; vector: Buffer }>)
      .map((r) => ({ person: r.person, vector: toVector(r.vector) }));
  }
  keepFix(scope: string, person: string | null, vector: Float32Array): void {
    for (const f of this.#db.prepare("SELECT id, vector FROM fixes WHERE scope = ?").all(scope) as Array<{ id: number; vector: Buffer }>) {
      if (dot(toVector(f.vector), vector) >= 0.7) this.#db.prepare("DELETE FROM fixes WHERE id = ?").run(f.id);
    }
    this.#db.prepare("INSERT INTO fixes (scope, person, vector, at) VALUES (?, ?, ?, ?)").run(scope, person === null ? null : nameKey(person), blob(vector), Date.now());
  }

  /** To be looked at again the next time it is played; what was put right by hand stays. */
  forgetTitle(partId: number): boolean {
    return this.#db.prepare("DELETE FROM titles WHERE part_id = ?").run(partId).changes > 0;
  }

  bytes(): number {
    const { p, s } = { p: this.#db.pragma("page_count", { simple: true }) as number, s: this.#db.pragma("page_size", { simple: true }) as number };
    return p * s;
  }

  close(): void { this.#db.close(); }
}
