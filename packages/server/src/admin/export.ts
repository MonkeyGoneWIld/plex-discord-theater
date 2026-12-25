import type { HistoryQuery, Recorder } from "./recorder.js";
import type { VisitQuery } from "./visits.js";

/**
 * The admin page's lists as files: CSV for a spreadsheet, JSON for a script.
 * Each honours the list's search, and holds all of it, not a page.
 */

export const EXPORTS = ["history", "people", "usage", "visits", "requests"] as const;
export type ExportKind = (typeof EXPORTS)[number];

const PAGE = 500;
/** Sessions are heavier: read fewer at a time, for the rooms playing meanwhile. */
const PLAYS_PAGE = 100;
/** Rows written before everything else has a turn. */
const ROWS_AT_ONCE = 25;
/** Past this many rows a file stops: it says so in its last line (CSV) or `truncated` (JSON). */
export const MAX_EXPORT_ROWS = 200_000;

const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);

/** Every row of a list kept in pages by id, newest first. */
function* byId<T extends { id: number }>(get: (before: number | undefined) => T[], page = PAGE): Generator<T> {
  let before: number | undefined;
  let n = 0;
  for (;;) {
    const rows = get(before);
    for (const r of rows) {
      if (n++ >= MAX_EXPORT_ROWS) return;
      yield r;
    }
    if (rows.length < page) return;
    before = rows[rows.length - 1].id;
  }
}

/** Every row of a list kept in pages by offset. */
function* byOffset<T>(get: (offset: number) => T[]): Generator<T> {
  for (let offset = 0; offset < MAX_EXPORT_ROWS; offset += PAGE) {
    const rows = get(offset);
    yield* rows.slice(0, MAX_EXPORT_ROWS - offset);
    if (rows.length < PAGE) return;
  }
}

/**
 * One CSV cell. Text a spreadsheet would run as a formula (=, +, -, @, a tab
 * or a return first) is kept as text: Discord names and titles are anybody's.
 */
function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Whether the bot was added to the server then; empty where that isn't known, or in a personal chat. */
const yesNo = (v: boolean | null) => (v === null ? null : v ? "yes" : "no");

const pause = () => new Promise<void>((go) => setImmediate(go));

/** A CSV file: a byte-order mark, so a spreadsheet reads it as UTF-8, then the rows. */
async function* csv(header: string[], rows: Iterable<unknown[]>): AsyncGenerator<string> {
  yield `\ufeff${header.map(cell).join(",")}\r\n`;
  let n = 0;
  let part = "";
  for (const r of rows) {
    part += `${r.map(cell).join(",")}\r\n`;
    if (++n % ROWS_AT_ONCE === 0) {
      yield part;
      part = "";
      await pause();
    }
  }
  if (n >= MAX_EXPORT_ROWS) part += `${cell(`Stopped at ${MAX_EXPORT_ROWS} rows`)}\r\n`;
  if (part) yield part;
}

async function* json(key: string, rows: Iterable<unknown>, q: string | null): AsyncGenerator<string> {
  yield `{\n "exportedAt": ${JSON.stringify(new Date().toISOString())},\n "search": ${JSON.stringify(q)},\n ${JSON.stringify(key)}: [`;
  let n = 0;
  let part = "";
  for (const r of rows) {
    part += `${n ? "," : ""}\n${JSON.stringify(r, null, 1)}`;
    if (++n % ROWS_AT_ONCE === 0) {
      yield part;
      part = "";
      await pause();
    }
  }
  yield `${part}\n ],\n "truncated": ${n >= MAX_EXPORT_ROWS}\n}\n`;
}

function* map<T, U>(it: Iterable<T>, f: (t: T) => U): Generator<U> {
  for (const t of it) yield f(t);
}

/**
 * The file, in parts, everything else having a turn between them: made in one
 * go, a thousand sessions held up every room's video for seven seconds.
 */
export function exportFile(recorder: Recorder, kind: ExportKind, format: "csv" | "json", q: unknown,
  filters: Omit<HistoryQuery & VisitQuery, "q" | "before" | "limit"> = {}): AsyncGenerator<string> {
  const query = typeof q === "string" && q.trim() ? q.trim() : null;
  switch (kind) {
    case "history": {
      const plays = byId((before) => recorder.history({ ...filters, q: query, before, limit: PLAYS_PAGE }), PLAYS_PAGE);
      if (format === "json") return json("plays", map(plays, (p) => ({ ...p, ...recorder.playLists(p.id, p.hostUserId), botAdded: recorder.botAdded(p.guildId, p.startedAt) })), query);
      return csv(
        ["id", "started_utc", "ended_utc", "title", "plex_item", "server_id", "channel_id", "room", "host_id", "host_name",
          "viewers", "viewer_names", "played_s", "from_s", "to_s", "most_watching", "streams", "reencoded", "bytes",
          "stalls", "end_reason", "ended_by", "title_length_s", "progress_pct", "engagement", "bot_added"],
        map(plays, (p) => [p.id, iso(p.startedAt), iso(p.endedAt), p.title, p.ratingKey, p.guildId, p.channelId, p.roomId,
          p.hostUserId, p.hostName, p.viewers, p.names.join("; "), Math.round(p.playedS), p.startPosS, p.lastPosS,
          p.peakViewers, p.streams, p.reencoded, p.bytes, p.stalls, p.endReason, p.endBy, p.durationS,
          p.progress === null ? null : Math.round(p.progress * 100), p.engagement, yesNo(recorder.botAdded(p.guildId, p.startedAt))]),
      );
    }
    case "people": {
      const people = byOffset((offset) => recorder.people({ q: query, offset, limit: PAGE }));
      if (format === "json") return json("people", people, query);
      return csv(
        ["user_id", "username", "first_seen_utc", "last_seen_utc", "plays", "hosted", "launches", "requests", "watched_s",
          "bytes", "from_bot_bytes", "discord_cache_bytes", "stalls", "stalled_ms", "player_errors",
          "last_title"],
        map(people, (p) => [p.userId, p.username, iso(p.firstSeen), iso(p.lastSeen), p.plays, p.hosted, p.launches,
          p.requests, Math.round(p.watchedS), p.httpBytes, p.botBytes, p.edgeHitBytes, p.stalls,
          p.stalledMs, p.errors, p.lastTitle]),
      );
    }
    case "usage": {
      const usage = byId((before) => recorder.usage({ before, limit: PAGE }));
      if (format === "json") return json("usage", map(usage, (u) => ({ ...u, botAdded: recorder.botAdded(u.guildId, u.at) })), null);
      return csv(["id", "at_utc", "what", "user_id", "username", "server_id", "channel_id", "room", "bot_added"],
        map(usage, (u) => [u.id, iso(u.at), u.kind, u.userId, u.username, u.guildId, u.channelId, u.roomId, yesNo(recorder.botAdded(u.guildId, u.at))]));
    }
    case "visits": {
      const visits = byId((before) => recorder.visitList({ ...filters, q: query, before, limit: PAGE }));
      if (format === "json") return json("visits", map(visits, (v) => ({ ...v, botAdded: recorder.botAdded(v.guildId, v.at) })), query);
      return csv(["id", "opened_utc", "last_seen_utc", "result", "user_id", "username", "server_id", "personal_chat", "channel_id", "outside_discord", "message", "message_code",
        "message_utc", "times_told", "watched_s", "titles", "client", "address", "country", "requests", "paths", "bot_added"],
      map(visits, (v) => [v.id, iso(v.at), iso(v.lastAt), v.result, v.userId, v.username, v.guildId, v.personal ? 1 : 0, v.channelId, v.direct ? 1 : 0, v.message, v.code,
        iso(v.saidAt), v.tries, v.watchedS, v.titles.map((t) => t.title).join("; "), v.agent, v.ip, v.country, v.requests || null, v.paths.join(" "), yesNo(recorder.botAdded(v.guildId, v.at))]));
    }
    case "requests": {
      const requests = byId((before) => recorder.requests({ q: query, before, limit: PAGE }));
      if (format === "json") return json("requests", requests, query);
      return csv(["id", "at_utc", "user_id", "username", "type", "tmdb_id", "title", "seasons", "outcome", "status", "error"],
        map(requests, (r) => [r.id, iso(r.at), r.userId, r.username, r.mediaType, r.tmdbId, r.title,
          Array.isArray(r.seasons) ? r.seasons.join(" ") : r.seasons, r.outcome, r.status, r.error]));
    }
  }
}

/** `theater-history-20261110-1405.csv`: what, and when (UTC). */
export function exportName(kind: string, ext: string, at = new Date()): string {
  const stamp = at.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  return `theater-${kind}-${stamp}.${ext}`;
}
