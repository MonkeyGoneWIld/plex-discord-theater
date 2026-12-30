/**
 * What the scan keeps, beside the app's other data (cast.sqlite): who was in
 * each title, so that it is looked at once; what each photo's face looks like;
 * how somebody has looked in the titles seen so far; and what was put right by
 * hand in the dashboard. Of its pictures, only a few small ones of each face,
 * for the dashboard.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { dot } from "./grouping.js";
import type { Span } from "./timeline.js";

/** Raised when the same pictures would be read better: what was kept is then read again the next time it is played. */
export const RULES = 5;
/** Raised when faces are read by other models: what the ones before said of a photo, or of somebody's looks, can't be held against what these say. */
const READERS = 2;
/** Titles nobody watched to the end: what was seen of them so far, the ones left last. */
const MOST_UNFINISHED = 12;
/** Titles kept, the ones played longest ago going first. */
const MOST_TITLES = 5_000;
/** Looks kept of one person, and how alike two of them may be to be worth keeping both. */
const MOST_LOOKS = 10;
const SAME_LOOK = 0.8;
const NOTHING_FOUND_MS = 30 * 24 * 60 * 60_000;

/** The face in a photo, and how far it is turned aside (faces.ts). */
export interface PhotoFace { vector: Float32Array; aside: number }
/** One of a title's cast; of anime, a character, with who gives them their voice in Japanese and in English. */
export interface Member { name: string; role: string | null; thumb: string | null; voices?: { ja: string | null; en: string | null } }
/** Everyone told apart in a title: named or not, the ones seen most first. `vector` is base64; `samples`, how many pictures of them there are (face), `at`, when the best is from. */
export interface KeptPerson { person: number | null; shown: boolean; sure: number; seconds: number; vector: string; samples: number; at: number | null; spans: Span[]; byHand?: true }
export interface KeptScan {
  members: Member[];
  covered: Span[];
  film: Span[];
  /** Read from the film itself, or from previews, and how many pictures that was. */
  source: "film" | "plex" | "ffmpeg";
  pictures: number;
  found: KeptPerson[];
  tookMs: number;
  /** TMDB or TheTVDB had photos to add. */
  morePhotos: boolean;
  /** Anime: its characters, by their drawings. */
  drawn?: true;
}
/** A title so far: which stretches are in, and what the scan has of them (title-scan.ts save). */
export interface Unfinished { previews: boolean[]; film: boolean[]; pictures: number; scan: Uint8Array }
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

const castFile = () => path.join(dataDir(), "cast.sqlite");
/** Whether anything was ever kept here: without making the file just to look. */
export const castFileThere = (): boolean => fs.existsSync(castFile());

export class CastStore {
  readonly #db: Database.Database;

  constructor(file = castFile()) {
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
      CREATE TABLE IF NOT EXISTS faces (part_id INTEGER NOT NULL, face INTEGER NOT NULL, sample INTEGER NOT NULL, jpeg BLOB NOT NULL, PRIMARY KEY (part_id, face, sample)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS unfinished (part_id INTEGER PRIMARY KEY, size INTEGER NOT NULL, rules INTEGER NOT NULL, done TEXT NOT NULL, scan BLOB NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS photos (url TEXT PRIMARY KEY, vector BLOB, aside REAL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS drawn (key TEXT PRIMARY KEY, looks BLOB NOT NULL, each INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (key TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS looks (id INTEGER PRIMARY KEY, person TEXT NOT NULL, vector BLOB NOT NULL, by_hand INTEGER NOT NULL, weight REAL NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_looks_person ON looks (person);
      CREATE TABLE IF NOT EXISTS fixes (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, person TEXT, vector BLOB NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_fixes_scope ON fixes (scope);
    `);
    if (this.#db.pragma("user_version", { simple: true }) !== READERS) {
      this.#db.exec("DELETE FROM photos; DELETE FROM looks; DELETE FROM fixes");
      this.#db.pragma(`user_version = ${READERS}`);
    }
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

  /** `at`: when it was looked at, where that isn't now. `faces`: the pictures of everyone found; left as they are when not given. */
  keepTitle(row: Omit<TitleRow, "at"> & { at?: number }, scan: KeptScan, faces?: readonly (readonly Uint8Array[])[]): void {
    const now = Date.now();
    this.#db.prepare(`INSERT OR REPLACE INTO titles (part_id, size, rules, rating_key, show_key, title, scan, at, used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.partId, row.size, RULES, row.ratingKey, row.showKey, row.title, JSON.stringify(scan), row.at ?? now, now);
    if (faces) this.#db.transaction(() => {
      this.#db.prepare("DELETE FROM faces WHERE part_id = ?").run(row.partId);
      const keep = this.#db.prepare("INSERT INTO faces (part_id, face, sample, jpeg) VALUES (?, ?, ?, ?)");
      faces.forEach((of, face) => of.forEach((jpeg, sample) => { keep.run(row.partId, face, sample, jpeg); }));
      this.#db.prepare("DELETE FROM unfinished WHERE part_id = ?").run(row.partId);
    })();
    const old = this.#db.prepare("DELETE FROM titles WHERE part_id IN (SELECT part_id FROM titles ORDER BY used_at DESC LIMIT -1 OFFSET ?)").run(MOST_TITLES);
    if (old.changes) this.#db.exec("DELETE FROM faces WHERE part_id NOT IN (SELECT part_id FROM titles)");
  }

  /** A small picture of one of those found, for the dashboard. */
  face(partId: number, face: number, sample: number): Buffer | null {
    return (this.#db.prepare("SELECT jpeg FROM faces WHERE part_id = ? AND face = ? AND sample = ?").get(partId, face, sample) as { jpeg: Buffer } | undefined)?.jpeg ?? null;
  }

  unfinished(partId: number, size: number): Unfinished | null {
    const row = this.#db.prepare("SELECT done, scan FROM unfinished WHERE part_id = ? AND size = ? AND rules = ?").get(partId, size, RULES) as { done: string; scan: Buffer } | undefined;
    return row ? { ...(JSON.parse(row.done) as Omit<Unfinished, "scan">), scan: row.scan } : null;
  }
  keepUnfinished(partId: number, size: number, { scan, ...done }: Unfinished): void {
    this.#db.prepare("INSERT OR REPLACE INTO unfinished (part_id, size, rules, done, scan, at) VALUES (?, ?, ?, ?, ?, ?)").run(partId, size, RULES, JSON.stringify(done), scan, Date.now());
    this.#db.prepare("DELETE FROM unfinished WHERE part_id IN (SELECT part_id FROM unfinished ORDER BY at DESC LIMIT -1 OFFSET ?)").run(MOST_UNFINISHED);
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
  photo(url: string): PhotoFace | null | undefined {
    const row = this.#db.prepare("SELECT vector, aside, at FROM photos WHERE url = ?").get(url) as { vector: Buffer | null; aside: number | null; at: number } | undefined;
    if (!row) return undefined;
    if (row.vector) return { vector: toVector(row.vector), aside: row.aside ?? 0 };
    return Date.now() - row.at < NOTHING_FOUND_MS ? null : undefined;
  }
  keepPhoto(url: string, face: PhotoFace | null): void {
    this.#db.prepare("INSERT OR REPLACE INTO photos (url, vector, aside, at) VALUES (?, ?, ?, ?)").run(url, face ? blob(face.vector) : null, face?.aside ?? null, Date.now());
  }

  /** What a drawn character looks like, by where the picture is from: undefined when it was never read, none when there is nothing in it. */
  drawn(key: string): Float32Array[] | undefined {
    const row = this.#db.prepare("SELECT looks, each FROM drawn WHERE key = ?").get(key) as { looks: Buffer; each: number } | undefined;
    if (!row) return undefined;
    const all = new Int16Array(row.looks.buffer.slice(row.looks.byteOffset, row.looks.byteOffset + row.looks.byteLength));
    return Array.from({ length: row.each ? all.length / row.each : 0 }, (_, i) => Float32Array.from(all.subarray(i * row.each, (i + 1) * row.each), (v) => v / 32767));
  }
  /** Kept as whole numbers, at half the room. */
  keepDrawn(key: string, looks: readonly Float32Array[]): void {
    const each = looks[0]?.length ?? 0;
    const all = new Int16Array(each * looks.length);
    looks.forEach((v, i) => { let l = 0; for (const x of v) l += x * x; l = Math.sqrt(l) || 1; all.set(v.map((x) => Math.round((x / l) * 32767)), i * each); });
    this.#db.prepare("INSERT OR REPLACE INTO drawn (key, looks, each, at) VALUES (?, ?, ?, ?)").run(key, Buffer.from(all.buffer), each, Date.now());
  }

  /** What TMDB, TheTVDB or AniList answered, for as long as it is good. */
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
    for (const of of ["faces", "unfinished"]) this.#db.prepare(`DELETE FROM ${of} WHERE part_id = ?`).run(partId);
    return this.#db.prepare("DELETE FROM titles WHERE part_id = ?").run(partId).changes > 0;
  }

  bytes(): number {
    const { p, s } = { p: this.#db.pragma("page_count", { simple: true }) as number, s: this.#db.pragma("page_size", { simple: true }) as number };
    return p * s;
  }

  close(): void { this.#db.close(); }
}
