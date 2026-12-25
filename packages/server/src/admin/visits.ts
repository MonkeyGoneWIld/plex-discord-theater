import type Database from "better-sqlite3";
import type { PlaceEvent, VisitEvent } from "../services/admin-hooks.js";
import { addedFilterSql, ADDED_VALUES } from "./installs.js";

/**
 * Everybody who opened the activity, and what came of it (admin.sqlite, table
 * `visits`): let in and watched something, let in and watched nothing, turned
 * away and with which words, or gone before they were in; and whoever asked
 * for the server's own address rather than coming through Discord.
 *
 * One row is one visit. A page that loads again, popped out of Discord or
 * after a hiccup, goes on with the visit it was, as does trying again; the
 * same person back after GAP_MS is another. Outside Discord a visit is an
 * address, however many requests it makes, for as long as it keeps coming.
 *
 * What somebody watched isn't kept here: it is read from the history's own
 * tables by the room and the time.
 */

/** Away this long, they have left: coming back is another visit. */
export const GAP_MS = 10 * 60_000;
/** The same address outside Discord, quiet this long, or going on for a day, begins another. */
export const OUTSIDE_GAP_MS = 30 * 60_000;
const OUTSIDE_LONGEST_MS = 24 * 3_600_000;
/** Scanners try every address there is: the newest of these are kept, and no more. */
export const MAX_OUTSIDE = 5_000;
/** How often "still here" is written down. */
const WRITE_EVERY_MS = 30_000;
/** The recorder looks at the rooms every two seconds: seen this lately, they are in one now. */
const HERE_MS = 10_000;
const MAX_PAGES = 5_000;
const MAX_PATHS = 12;
/** The page's own scripts and styles, which anybody is sent. */
const BUILD_FILE = /^\/assets\/|\.(?:js|mjs|css|map|woff2?|ttf|otf|png|jpe?g|gif|svg|ico|webp|avif|webmanifest)$/i;

const SCHEMA = `
-- Each time somebody opened the activity: see admin/visits.ts. guild_id is ''
-- in a personal chat, NULL where it isn't known. code, message and said_at are
-- the last thing they were told instead of being let in, or as they were put out.
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  entered_at INTEGER,
  via TEXT NOT NULL,
  outcome TEXT NOT NULL,
  signed_in INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,
  username TEXT,
  guild_id TEXT,
  channel_id TEXT,
  room_id TEXT,
  code TEXT,
  message TEXT,
  said_at INTEGER,
  tries INTEGER NOT NULL DEFAULT 0,
  agent TEXT,
  ip TEXT,
  country TEXT,
  requests INTEGER NOT NULL DEFAULT 0,
  served INTEGER NOT NULL DEFAULT 0,
  paths TEXT
);
CREATE INDEX IF NOT EXISTS visits_user ON visits(user_id, last_at);
CREATE INDEX IF NOT EXISTS visits_ip ON visits(ip, last_at);
CREATE INDEX IF NOT EXISTS visits_last ON visits(last_at);
`;

/** What came of a visit, in one word. */
export type VisitResult = "watched" | "idle" | "refused" | "failed" | "unfinished" | "outside";
export const VISIT_RESULTS: readonly VisitResult[] = ["watched", "idle", "refused", "failed", "unfinished", "outside"];

export interface Visit {
  id: number;
  at: number;
  lastAt: number;
  enteredAt: number | null;
  result: VisitResult;
  /** In a room now. */
  here: boolean;
  /** Not through Discord. */
  direct: boolean;
  /** For one that never got in: whether they had signed in. */
  signedIn: boolean;
  userId: string | null;
  username: string | null;
  /** Whether the Users page has them: somebody only ever turned away isn't there. */
  known: boolean;
  guildId: string | null;
  personal: boolean;
  channelId: string | null;
  roomId: string | null;
  code: string | null;
  message: string | null;
  saidAt: number | null;
  tries: number;
  agent: string | null;
  ip: string | null;
  country: string | null;
  requests: number;
  /** Outside Discord: whether anything but a refusal was sent. */
  served: boolean;
  paths: string[];
  watchedS: number;
  titles: Array<{ playId: number; title: string | null; watchedS: number }>;
}

export interface VisitQuery {
  limit?: unknown;
  before?: unknown;
  q?: unknown;
  since?: unknown;
  until?: unknown;
  /** Of VISIT_RESULTS, any of several, with commas between. */
  result?: unknown;
  /** Server ids, or personal. */
  guild?: unknown;
  user?: unknown;
  /** Whether the bot was added to the server then: of ADDED_VALUES, any of several. */
  added?: unknown;
}

interface Row {
  id: number; at: number; last_at: number; entered_at: number | null; via: string; outcome: string; signed_in: number;
  user_id: string | null; username: string | null; guild_id: string | null; channel_id: string | null; room_id: string | null;
  code: string | null; message: string | null; said_at: number | null; tries: number;
  agent: string | null; ip: string | null; country: string | null; requests: number; served: number; paths: string | null;
}
interface Outside { id: number; at: number; lastAt: number; writtenAt: number; requests: number; served: boolean; paths: string[]; dirty: boolean }

/** What they watched while they were there: a play of that room they watched some of, in that time. */
const WATCHED = `FROM play_viewers v JOIN plays p ON p.id = v.play_id
  WHERE v.user_id = t.user_id AND p.room_id = t.room_id AND v.watched_s >= 1 AND v.last_seen >= t.at AND v.first_seen <= t.last_at`;
const RESULT = `CASE WHEN t.outcome <> 'entered' THEN CASE t.outcome WHEN 'opened' THEN 'unfinished' ELSE t.outcome END
  WHEN EXISTS (SELECT 1 ${WATCHED}) THEN 'watched' ELSE 'idle' END`;
/** Their name: as given then, or as it was heard since, a page being refused before it has said one. */
const NAME = `COALESCE(t.username, (SELECT pe.username FROM people pe WHERE pe.user_id = t.user_id),
  (SELECT o.username FROM visits o WHERE o.user_id = t.user_id AND o.username IS NOT NULL ORDER BY o.id DESC LIMIT 1))`;
const FILTERS = `(@since IS NULL OR t.last_at >= @since) AND (@until IS NULL OR t.at < @until)
  AND (@user IS NULL OR t.user_id IN (SELECT value FROM json_each(@user)))
  AND (@guild IS NULL OR CASE t.guild_id WHEN '' THEN 'personal' ELSE t.guild_id END IN (SELECT value FROM json_each(@guild)))
  AND ${addedFilterSql("t.guild_id", "t.at")}
  AND (@like IS NULL OR ${NAME} LIKE @like ESCAPE '\\' OR t.user_id = @q OR t.message LIKE @like ESCAPE '\\' OR t.ip LIKE @like ESCAPE '\\'
    OR t.country = UPPER(@q) OR t.paths LIKE @like ESCAPE '\\' OR t.channel_id = @q OR t.guild_id = @q
    OR EXISTS (SELECT 1 FROM places pl WHERE pl.id IN (t.guild_id, t.channel_id) AND pl.name LIKE @like ESCAPE '\\'))`;

const msOf = (v: unknown): number | null => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};
const listOf = (v: unknown, known: (x: string) => boolean): string | null => {
  const given = typeof v === "string" ? v.split(",").filter(known).slice(0, 200) : [];
  return given.length ? JSON.stringify(given) : null;
};
function filtersOf(o: VisitQuery) {
  const q = typeof o.q === "string" && o.q.trim() ? o.q.trim().slice(0, 100) : null;
  return {
    q, like: q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null, since: msOf(o.since), until: msOf(o.until),
    user: listOf(o.user, (x) => /^\d{1,25}$/.test(x)), guild: listOf(o.guild, (x) => /^(\d{1,25}|personal)$/.test(x)),
    added: listOf(o.added, (x) => (ADDED_VALUES as readonly string[]).includes(x)),
  };
}

/** Kept out, by the server's own choice; anything else that went wrong is a failure. */
const REFUSED = new Set([
  "guild-not-permitted", "user-not-permitted", "dm-not-permitted", "session-timed-out", "session-ended", "access-ended", "membership-unverified",
  "not-through-discord", "not-verified",
]);

export class VisitLog {
  /** Page loads, by the id each was given, and the visit each is part of. */
  private readonly pages = new Map<string, number>();
  /** Who is in which room now. */
  private readonly here = new Map<string, { id: number; lastAt: number; writtenAt: number }>();
  private readonly outside = new Map<string, Outside>();
  private readonly statements = new Map<string, Database.Statement>();

  constructor(private readonly db: Database.Database, private readonly place: (e: PlaceEvent) => void,
    /** Somebody opens it in a server: whether the bot is added there is looked at (installs.ts). */
    private readonly look: (guildId: string, asOf: number) => void = () => {}) {
    db.exec(SCHEMA);
  }

  private st(sql: string): Database.Statement {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = this.db.prepare(sql)));
    return s;
  }

  /**
   * The joins recorded before visits were (December 2026), as visits: who was
   * in, when, and until when they were last heard of. Nobody turned away is
   * among them, since only that it happened was kept.
   */
  backfill(): void {
    if ((this.st("SELECT COUNT(*) AS n FROM visits").get() as { n: number }).n > 0) return;
    this.db.exec(`
      INSERT INTO visits (at, last_at, entered_at, via, outcome, signed_in, user_id, username, guild_id, channel_id, room_id)
      SELECT u.at, MAX(u.at,
          COALESCE((SELECT MAX(e.at) FROM events e WHERE e.room_id = u.room_id AND e.user_id = u.user_id), 0),
          COALESCE((SELECT MAX(v.last_seen) FROM play_viewers v JOIN plays p ON p.id = v.play_id WHERE v.user_id = u.user_id AND p.room_id = u.room_id), 0)),
        u.at, 'discord', 'entered', 1, u.user_id, u.username, COALESCE(u.guild_id, ''), u.channel_id, u.room_id
      FROM usage u WHERE u.kind = 'join' ORDER BY u.at, u.id`);
  }

  // ─── As it happens ──────────────────────────────────────────────

  heard(e: VisitEvent): void {
    if (e.guildId && e.guildName) this.place({ at: e.at, kind: "guild", id: e.guildId, name: e.guildName });
    if (e.via === "direct") this.fromOutside(e);
    const ok = e.status > 0 && e.status < 400;
    switch (e.step) {
      case "page":
        if (e.via === "direct") return;
        this.page(e);
        break;
      case "sign-in":
        if (e.via === "direct") return;
        if (ok) this.st("UPDATE visits SET signed_in = 1 WHERE id = ?").run(this.identified(e).id);
        else this.told(this.identified(e), e);
        break;
      case "join":
        if (ok) this.entered(e);
        else if (e.via !== "direct") this.told(this.identified(e), e);
        break;
      case "access":
      case "ended":
        if (!ok && e.via !== "direct") this.told(this.identified(e), e);
        break;
      case "problem": {
        const row = e.via === "direct" ? null : this.byPage(e);
        // In already: something the page got over, or the history has.
        if (row && row.outcome !== "entered") this.told(row, e);
        break;
      }
      case "request":
        break;
    }
    if (e.guildId && e.via !== "direct") {
      // As of when they opened it: the page may be a moment older than what says where it is.
      const at = this.byPage(e)?.at ?? e.at;
      this.look(e.guildId, e.at - at < 60_000 ? at : e.at);
    }
  }

  private row(id: number | undefined): Row | null {
    return id === undefined ? null : (this.st("SELECT * FROM visits WHERE id = ?").get(id) as Row | undefined) ?? null;
  }
  private byPage(e: VisitEvent): Row | null {
    return e.visitId ? this.row(this.pages.get(e.visitId)) : null;
  }
  private setPage(visitId: string | null, id: number): void {
    if (!visitId) return;
    this.pages.delete(visitId);
    this.pages.set(visitId, id);
    if (this.pages.size > MAX_PAGES) this.pages.delete(this.pages.keys().next().value!);
  }

  /** The visit somebody is on already, in the same place; wherever that is for a page that only asks whether it still may, and doesn't say. */
  private recent(e: VisitEvent, not = -1): Row | null {
    if (!e.userId) return null;
    const guild = e.guildId === undefined ? null : e.guildId ?? "";
    return (this.st(`SELECT * FROM visits WHERE user_id = @user AND via = 'discord' AND last_at >= @since AND id <> @not
        AND (@anywhere = 1 OR guild_id IS @guild)
        AND (channel_id IS NULL OR @channel IS NULL OR channel_id = @channel) ORDER BY id DESC LIMIT 1`)
      .get({ user: e.userId, since: e.at - GAP_MS, not, guild, channel: e.channelId, anywhere: e.step === "access" ? 1 : 0 }) as Row | undefined) ?? null;
  }

  private insert(e: VisitEvent, outcome: string): Row {
    const { lastInsertRowid } = this.st(`INSERT INTO visits (at, last_at, via, outcome, user_id, username, guild_id, channel_id, agent, ip, country)
        VALUES (@at, @at, @via, @outcome, @user, @name, @guild, @channel, @agent, @ip, @country)`)
      .run({
        at: e.at, via: e.via === "direct" ? "direct" : "discord", outcome, user: e.userId, name: e.username,
        guild: e.guildId === undefined ? null : e.guildId ?? "", channel: e.channelId, agent: e.agent,
        // Through Discord it is an address of its proxy's, which says nothing of anybody.
        ip: e.via === "direct" ? e.ip : null, country: e.via === "direct" ? e.country : null,
      });
    return this.row(Number(lastInsertRowid))!;
  }

  private page(e: VisitEvent): void {
    const row = this.recent(e) ?? this.insert(e, "opened");
    this.setPage(e.visitId, row.id);
    if (row.outcome !== "entered") this.st("UPDATE visits SET last_at = ? WHERE id = ?").run(e.at, row.id);
    if (e.status >= 400) this.told(row, e);
  }

  /**
   * The visit this is a step of, with who it is and where filled in. Without
   * Discord's signature a page is nobody's until it signs in: then it may turn
   * out to be somebody who opened it a moment ago too, and is that visit.
   */
  private identified(e: VisitEvent): Row {
    let row = this.byPage(e);
    if (!row || !row.user_id) {
      const earlier = this.recent(e, row?.id);
      if (row && earlier) this.st("DELETE FROM visits WHERE id = ?").run(row.id);
      row = earlier ?? row;
    }
    row ??= this.insert(e, "opened");
    this.setPage(e.visitId, row.id);
    this.st(`UPDATE visits SET user_id = COALESCE(user_id, @user), username = COALESCE(@name, username), channel_id = COALESCE(channel_id, @channel),
        guild_id = COALESCE(@guild, guild_id), last_at = CASE outcome WHEN 'entered' THEN last_at ELSE MAX(last_at, @at) END WHERE id = @id`)
      .run({ id: row.id, user: e.userId, name: e.username, channel: e.channelId, guild: e.guildId === undefined ? null : e.guildId ?? "", at: e.at });
    return this.row(row.id)!;
  }

  /** Not let in, or put out: what they were told. A visit that got in stays one that did. */
  private told(row: Row, e: VisitEvent): void {
    const refused = e.code ? REFUSED.has(e.code) : false;
    this.st(`UPDATE visits SET code = @code, message = @message, said_at = @at, tries = tries + 1,
        outcome = CASE outcome WHEN 'entered' THEN outcome ELSE @outcome END, last_at = CASE outcome WHEN 'entered' THEN last_at ELSE MAX(last_at, @at) END
        WHERE id = @id`)
      .run({ id: row.id, code: e.code, message: e.message ?? (e.status ? `The server answered with an error (${e.status}).` : null), at: e.at, outcome: refused ? "refused" : "failed" });
  }

  private entered(e: VisitEvent): void {
    if (!e.userId || !e.roomId) return;
    let row = e.via === "direct" ? null : this.byPage(e);
    const same = this.inRoom(e.roomId, e.userId, e.at);
    if (same && row && row.id !== same.id) {
      // The page loaded again: it goes on with the visit it was.
      if (row.outcome !== "entered") this.st("DELETE FROM visits WHERE id = ?").run(row.id);
      row = same;
    }
    // Another activity opened in the same channel soon after one is another visit.
    if (row?.outcome === "entered" && row.room_id !== e.roomId) row = null;
    row ??= same ?? this.insert(e, "opened");
    this.setPage(e.visitId, row.id);
    this.st(`UPDATE visits SET outcome = 'entered', entered_at = COALESCE(entered_at, @at), last_at = MAX(last_at, @at), signed_in = 1, room_id = @room,
        user_id = @user, username = COALESCE(@name, username), guild_id = COALESCE(@guild, guild_id), channel_id = COALESCE(@channel, channel_id) WHERE id = @id`)
      .run({ id: row.id, at: e.at, room: e.roomId, user: e.userId, name: e.username, guild: e.guildId === undefined ? null : e.guildId ?? "", channel: e.channelId });
    this.here.set(`${e.roomId}|${e.userId}`, { id: row.id, lastAt: e.at, writtenAt: e.at });
  }

  private inRoom(roomId: string, userId: string, at: number): Row | null {
    return (this.st("SELECT * FROM visits WHERE user_id = ? AND room_id = ? AND outcome = 'entered' AND last_at >= ? ORDER BY id DESC LIMIT 1")
      .get(userId, roomId, at - GAP_MS) as Row | undefined) ?? null;
  }

  /** In a room, as the recorder looks at each: a visit lasts as long as they are. */
  seen(at: number, who: { roomId: string; userId: string; username: string | null; guildId: string | null; channelId: string | null; device: string | null }): void {
    const key = `${who.roomId}|${who.userId}`;
    let h = this.here.get(key);
    if (!h || at - h.lastAt > GAP_MS) {
      // Not heard as they came in: here from before the server started again, or before visits were kept.
      const row = this.inRoom(who.roomId, who.userId, at);
      if (row) h = { id: row.id, lastAt: at, writtenAt: row.last_at };
      else {
        this.entered({ at, step: "join", via: "discord", visitId: null, ...who, status: 200, code: null, message: null, ip: null, country: null, agent: who.device, path: null });
        h = this.here.get(key)!;
      }
      this.here.set(key, h);
      this.st("UPDATE visits SET agent = COALESCE(?, agent), username = COALESCE(username, ?) WHERE id = ?").run(who.device, who.username, h.id);
    }
    h.lastAt = at;
  }

  /** Write down what is only in hand: every so often while they are here, at once when they have gone, or all of it. */
  flush(at: number, all = false): void {
    for (const [key, h] of this.here) {
      if (h.lastAt > h.writtenAt && (all || h.lastAt < at || at - h.writtenAt >= WRITE_EVERY_MS)) {
        this.st("UPDATE visits SET last_at = MAX(last_at, ?) WHERE id = ?").run(h.lastAt, h.id);
        h.writtenAt = h.lastAt;
      }
      if (at - h.lastAt > GAP_MS) this.here.delete(key);
    }
    for (const [key, o] of this.outside) {
      if (o.dirty && (all || at - o.writtenAt >= WRITE_EVERY_MS || at - o.lastAt >= HERE_MS)) this.writeOutside(o, at);
      if (at - o.lastAt > OUTSIDE_GAP_MS) this.outside.delete(key);
    }
  }

  /** Not through Discord: by address, a network's worth of them for IPv6, where one visitor has as many as they like. */
  private fromOutside(e: VisitEvent): void {
    const ip = e.ip ?? "unknown";
    const key = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
    let o = this.outside.get(key);
    if (!o || e.at - o.lastAt > OUTSIDE_GAP_MS || e.at - o.at > OUTSIDE_LONGEST_MS) {
      const row = this.st("SELECT * FROM visits WHERE ip = ? AND via = 'direct' AND outcome = 'outside' AND last_at >= ? AND at >= ? ORDER BY id DESC LIMIT 1")
        .get(ip, e.at - OUTSIDE_GAP_MS, e.at - OUTSIDE_LONGEST_MS) as Row | undefined ?? this.insert({ ...e, ip, userId: null, username: null, guildId: undefined, channelId: null }, "outside");
      o = { id: row.id, at: row.at, lastAt: e.at, writtenAt: 0, requests: row.requests, served: !!row.served, paths: JSON.parse(row.paths ?? "[]") as string[], dirty: true };
      this.outside.set(key, o);
      if (row.requests === 0 && row.id % 50 === 0) {
        this.st(`DELETE FROM visits WHERE outcome = 'outside' AND id <= (SELECT id FROM visits WHERE outcome = 'outside' ORDER BY id DESC LIMIT 1 OFFSET ${MAX_OUTSIDE})`).run();
      }
    }
    o.lastAt = e.at;
    o.dirty = true;
    if (e.step !== "problem") o.requests++;
    if (e.path && !BUILD_FILE.test(e.path)) {
      if (e.status > 0 && e.status < 400) o.served = true;
      if (!o.paths.includes(e.path) && o.paths.length < MAX_PATHS) o.paths.push(e.path);
    }
    // Signed in all the same, or with somebody's session: who it is. And what they were told.
    if (e.userId || e.message) {
      this.st(`UPDATE visits SET user_id = COALESCE(@user, user_id), username = COALESCE(@name, username), code = CASE WHEN @message IS NULL THEN code ELSE @code END,
          message = COALESCE(@message, message), said_at = CASE WHEN @message IS NULL THEN said_at ELSE @at END WHERE id = @id`)
        .run({ id: o.id, user: e.userId, name: e.username, code: e.code, message: e.message, at: e.at });
    }
    if (e.at - o.writtenAt >= WRITE_EVERY_MS) this.writeOutside(o, e.at);
  }
  private writeOutside(o: Outside, at: number): void {
    this.st("UPDATE visits SET last_at = ?, requests = ?, served = ?, paths = ? WHERE id = ?").run(o.lastAt, o.requests, o.served ? 1 : 0, JSON.stringify(o.paths), o.id);
    o.writtenAt = at;
    o.dirty = false;
  }

  // ─── For the page ───────────────────────────────────────────────

  /** A page of them, newest first. */
  list(o: VisitQuery = {}, now = Date.now()): Visit[] {
    this.flush(now, true);
    const limit = Math.min(500, Math.max(1, Math.floor(Number(o.limit)) || 50));
    const rows = this.st(`SELECT * FROM (SELECT t.*, ${RESULT} AS result, ${NAME} AS name, EXISTS (SELECT 1 FROM people pe WHERE pe.user_id = t.user_id) AS known
        FROM visits t WHERE (@before IS NULL OR t.id < @before) AND ${FILTERS})
        WHERE (@result IS NULL OR result IN (SELECT value FROM json_each(@result))) ORDER BY id DESC LIMIT @limit`)
      .all({ ...filtersOf(o), before: msOf(o.before), result: listOf(o.result, (x) => (VISIT_RESULTS as readonly string[]).includes(x)), limit }) as Array<Row & { result: VisitResult; name: string | null; known: number }>;
    const here = new Map([...this.here.values()].map((h) => [h.id, h.lastAt]));
    return rows.map((r) => {
      const titles = r.result !== "watched" ? [] : (this.st(`SELECT p.id, p.title, p.rating_key, v.watched_s FROM (SELECT @user AS user_id, @room AS room_id, @at AS at, @last AS last_at) t
          CROSS JOIN play_viewers v JOIN plays p ON p.id = v.play_id
          WHERE v.user_id = t.user_id AND p.room_id = t.room_id AND v.watched_s >= 1 AND v.last_seen >= t.at AND v.first_seen <= t.last_at ORDER BY p.id`)
        .all({ user: r.user_id, room: r.room_id, at: r.at, last: r.last_at }) as Array<{ id: number; title: string | null; rating_key: string; watched_s: number }>)
        .map((p) => ({ playId: p.id, title: p.title ?? p.rating_key, watchedS: Math.round(p.watched_s) }));
      return {
        id: r.id, at: r.at, lastAt: r.last_at, enteredAt: r.entered_at, result: r.result, here: now - (here.get(r.id) ?? 0) <= HERE_MS, direct: r.via === "direct", signedIn: !!r.signed_in,
        userId: r.user_id, username: r.name, known: !!r.known, guildId: r.guild_id || null, personal: r.guild_id === "", channelId: r.channel_id, roomId: r.room_id,
        code: r.code, message: r.message, saidAt: r.said_at, tries: r.tries, agent: r.agent, ip: r.ip, country: r.country,
        requests: r.requests, served: !!r.served, paths: JSON.parse(r.paths ?? "[]") as string[],
        watchedS: titles.reduce((n, p) => n + p.watchedS, 0), titles,
      };
    });
  }

  /** How many there are of each result, by the other filters; and what the menus have to choose from. */
  counts(o: VisitQuery = {}): { results: Record<VisitResult, number>; servers: Array<{ guildId: string; visits: number }>; users: Array<{ userId: string; username: string | null; visits: number }> } {
    const results = Object.fromEntries(VISIT_RESULTS.map((r) => [r, 0])) as Record<VisitResult, number>;
    for (const r of this.st(`SELECT ${RESULT} AS result, COUNT(*) AS n FROM visits t WHERE ${FILTERS} GROUP BY 1`).all(filtersOf(o)) as Array<{ result: VisitResult; n: number }>) results[r.result] = r.n;
    return {
      results,
      servers: this.st("SELECT guild_id AS guildId, COUNT(*) AS visits FROM visits WHERE guild_id <> '' GROUP BY guild_id ORDER BY visits DESC").all() as Array<{ guildId: string; visits: number }>,
      users: this.st(`SELECT t.user_id AS userId, ${NAME.replace("t.username, ", "")} AS username, COUNT(*) AS visits FROM visits t WHERE t.user_id IS NOT NULL GROUP BY t.user_id ORDER BY MAX(t.last_at) DESC LIMIT 500`)
        .all() as Array<{ userId: string; username: string | null; visits: number }>,
    };
  }
}
