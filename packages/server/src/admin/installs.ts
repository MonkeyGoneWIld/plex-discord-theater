import type Database from "better-sqlite3";
import type { Added, ListedServer } from "../services/server-installs.js";

/**
 * Which Discord servers the bot was added to, and since when, so that what
 * happened in a server says what it was at the time (admin.sqlite, table
 * `server_installs`): a session from before it was added was started by
 * somebody who has the app on their own account.
 *
 * Discord says only whether it is added now (services/server-installs.ts), so
 * each server is looked at as somebody opens the activity in it, and every
 * LOOK_EVERY_MS. A row is a change: found at `at`, and known to have been
 * otherwise at `since`. The first look at a server has no `since`: how it was
 * before then isn't known, and is never said.
 */

const LOOK_EVERY_MS = 10 * 60_000;
/** Looked at this lately, the next step of the same opening doesn't look again. */
const FRESH_MS = 5_000;
/** The dashboard's servers opened: looked at again, unless that was within this. */
const ASKED_MS = 60_000;
/** Between one server and the next: Discord takes about five of these in five seconds. */
const APART_MS = 1_500;
const FIRST_LOOK_MS = 15_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS server_installs (
  guild_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  added INTEGER NOT NULL,
  since INTEGER,
  PRIMARY KEY (guild_id, at)
);
CREATE TABLE IF NOT EXISTS server_looks (guild_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
-- The servers Discord listed for the bot the last time it was asked (with a bot token).
CREATE TABLE IF NOT EXISTS server_list (guild_id TEXT PRIMARY KEY, members INTEGER, at INTEGER NOT NULL);
`;

/** Whether the bot was added to a server at a time, in SQL: 1, 0, or NULL where that isn't known. */
export const addedSql = (guild: string, at: string) =>
  `(SELECT si.added FROM server_installs si WHERE si.guild_id = ${guild} AND si.at <= ${at} ORDER BY si.at DESC LIMIT 1)`;
/** The lists' filter by it: `added` is a JSON list of yes, no and unknown. Personal chats are in none of them. */
export const addedFilterSql = (guild: string, at: string) =>
  `(@added IS NULL OR (COALESCE(${guild}, '') <> '' AND CASE ${addedSql(guild, at)} WHEN 1 THEN 'yes' WHEN 0 THEN 'no' ELSE 'unknown' END IN (SELECT value FROM json_each(@added))))`;
export const ADDED_VALUES = ["yes", "no", "unknown"] as const;

/** For the servers' page: how it was in a server for a time, and what there was in it. `from` null is since ever, `to` null is until now. */
export interface InstallPeriod {
  from: number | null;
  to: number | null;
  /** Null: from before it was first looked at. */
  added: boolean | null;
  /** When it was last known to be otherwise: the same as `from` where Discord said the time. */
  since: number | null;
  visits: number;
  sessions: number;
}

/** A change: when it was found, whether added from then on, and when it was last known to be otherwise. */
export type InstallChange = [at: number, added: 0 | 1, since: number | null];

export class ServerInstalls {
  private readonly asking = new Map<string, Promise<void>>();
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;
  private looking = false;
  private lookedAll = 0;

  /** `list`: every server the bot is in, where Discord says; `named`: told each one's name. */
  constructor(private readonly db: Database.Database, private readonly ask: ((guildId: string) => Promise<Added | null>) | null, private readonly now: () => number,
    private readonly list: (() => Promise<ListedServer[] | null>) | null = null, private readonly named: (server: ListedServer) => void = () => {}) {
    db.exec(SCHEMA);
  }

  start(): void {
    if (!this.ask) return;
    const first = setTimeout(() => void this.lookAtAll(), FIRST_LOOK_MS);
    const every = setInterval(() => void this.lookAtAll(), LOOK_EVERY_MS);
    this.timers = [first, every];
    for (const t of this.timers) t.unref();
  }
  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
  }

  /** The servers' page is open: how it is now, if that wasn't looked at just now. */
  lookSoon(): void {
    if (this.now() - this.lookedAll > ASKED_MS) void this.lookAtAll();
  }

  /** Every server there is anything of, the ones looked at longest ago first. */
  private async lookAtAll(): Promise<void> {
    if (!this.ask || this.looking || this.stopped) return;
    this.looking = true;
    this.lookedAll = this.now();
    try {
      await this.listed();
      await this.each();
    } finally { this.looking = false; }
  }
  /** The ones it is in, all at once. When it was added to each is found out one after another (each). */
  private async listed(): Promise<void> {
    const servers = await this.list?.();
    if (!servers || this.stopped) return;
    const at = this.now();
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM server_list").run();
      for (const s of servers) {
        this.db.prepare("INSERT OR REPLACE INTO server_list (guild_id, members, at) VALUES (?, ?, ?)").run(s.id, s.members, at);
        this.named(s);
        // Never heard of before: it is added, whenever that was.
        if (!this.db.prepare("SELECT 1 FROM server_installs WHERE guild_id = ?").get(s.id)) this.db.prepare("INSERT INTO server_installs (guild_id, at, added, since) VALUES (?, ?, 1, NULL)").run(s.id, at);
      }
    })();
  }
  /** What Discord listed: how many people are in each, and whether it was ever listed. */
  members(): { complete: boolean; of: Map<string, number | null> } {
    const rows = this.db.prepare("SELECT guild_id, members FROM server_list").all() as Array<{ guild_id: string; members: number | null }>;
    return { complete: rows.length > 0, of: new Map(rows.map((r) => [r.guild_id, r.members])) };
  }
  private async each(): Promise<void> {
    const guilds = this.db.prepare(`SELECT g.id FROM (SELECT id FROM places WHERE kind = 'guild' UNION SELECT guild_id FROM usage WHERE guild_id <> ''
        UNION SELECT guild_id FROM visits WHERE guild_id <> '' UNION SELECT guild_id FROM server_list) g LEFT JOIN server_looks l ON l.guild_id = g.id WHERE g.id IS NOT NULL ORDER BY COALESCE(l.at, 0) LIMIT 300`)
      .all() as Array<{ id: string }>;
    for (const { id } of guilds) {
      if (this.stopped) return;
      await this.look(id);
      await new Promise((r) => setTimeout(r, APART_MS).unref());
    }
  }

  /**
   * Look at one server. `asOf` is when whatever asks for it happened: found a
   * moment later, it was so by then already.
   */
  look(guildId: string, asOf = this.now()): Promise<void> {
    if (!this.ask || this.stopped || !/^\d{5,25}$/.test(guildId)) return Promise.resolve();
    const looked = this.lookedAt(guildId);
    if (looked !== null && asOf - looked < FRESH_MS) return Promise.resolve();
    const already = this.asking.get(guildId);
    if (already) return already;
    const asking = this.ask(guildId).then((found) => {
      if (found && !this.stopped) this.note(guildId, found, asOf);
    }).catch((err: unknown) => {
      console.warn("[Admin] couldn't note whether the bot is added to a server:", err instanceof Error ? err.message : err);
    }).finally(() => { this.asking.delete(guildId); });
    this.asking.set(guildId, asking);
    return asking;
  }

  private lookedAt(guildId: string): number | null {
    return (this.db.prepare("SELECT at FROM server_looks WHERE guild_id = ?").get(guildId) as { at: number } | undefined)?.at ?? null;
  }

  private note(guildId: string, found: Added, asOf: number): void {
    const last = this.db.prepare("SELECT at, added, since FROM server_installs WHERE guild_id = ? ORDER BY at DESC LIMIT 1").get(guildId) as { at: number; added: number; since: number | null } | undefined;
    const put = (at: number, added: boolean, since: number | null) =>
      this.db.prepare("INSERT OR REPLACE INTO server_installs (guild_id, at, added, since) VALUES (?, ?, ?, ?)").run(guildId, at, added ? 1 : 0, since);
    if (!last) {
      // Discord said since when: until then it wasn't.
      if (found.added && found.at !== null) put(0, false, null);
      put(found.at ?? asOf, found.added, found.at);
    } else if (last.added === 1 && found.added && found.at !== null && last.since === null && found.at < last.at) {
      // Added already when it was first looked at, and Discord says since when now that there is a bot token to ask with.
      this.db.prepare("DELETE FROM server_installs WHERE guild_id = ? AND at = ?").run(guildId, last.at);
      put(0, false, null);
      put(found.at, true, found.at);
    } else if ((last.added === 1) !== found.added) {
      const at = Math.max(last.at + 1, found.at ?? asOf);
      put(at, found.added, found.at !== null ? at : Math.min(at, this.lookedAt(guildId) ?? last.at));
      console.log(`[Admin] the bot was ${found.added ? "added to" : "removed from"} a Discord server`, { guild: guildId });
    }
    this.db.prepare("INSERT INTO server_looks (guild_id, at) VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET at = MAX(at, excluded.at)").run(guildId, asOf);
  }

  /** Every change known of every server, oldest first. */
  all(): Record<string, InstallChange[]> {
    const out: Record<string, InstallChange[]> = {};
    for (const r of this.db.prepare("SELECT * FROM server_installs ORDER BY guild_id, at").all() as Array<{ guild_id: string; at: number; added: 0 | 1; since: number | null }>) {
      (out[r.guild_id] ??= []).push([r.at, r.added, r.since]);
    }
    return out;
  }

  /** Each server's times with and without it, newest first, and how many visits and sessions each had. */
  periods(): Map<string, InstallPeriod[]> {
    const during = (table: string, at: string) => {
      const counts = new Map<string, number>();
      for (const r of this.db.prepare(`SELECT t.guild_id AS g, (SELECT MAX(si.at) FROM server_installs si WHERE si.guild_id = t.guild_id AND si.at <= t.${at}) AS since, COUNT(*) AS n
          FROM ${table} t WHERE t.guild_id <> '' GROUP BY 1, 2`).all() as Array<{ g: string; since: number | null; n: number }>) counts.set(`${r.g}|${r.since ?? "before"}`, r.n);
      return (guildId: string, since: number | "before") => counts.get(`${guildId}|${since}`) ?? 0;
    };
    const [visits, sessions] = [during("visits", "at"), during("plays", "started_at")];
    const out = new Map<string, InstallPeriod[]>();
    for (const [guildId, changes] of Object.entries(this.all())) {
      const periods: InstallPeriod[] = changes.map(([at, added, since], n) => ({
        from: at || null, to: changes[n + 1]?.[0] ?? null, added: added === 1, since, visits: visits(guildId, at), sessions: sessions(guildId, at),
      }));
      const before = { visits: visits(guildId, "before"), sessions: sessions(guildId, "before") };
      if (before.visits || before.sessions) periods.unshift({ from: null, to: changes[0]![0], added: null, since: null, ...before });
      out.set(guildId, periods.reverse());
    }
    return out;
  }

  /** Whether it was added then; null where that isn't known, or in a personal chat. */
  at(guildId: string | null, at: number): boolean | null {
    if (!guildId) return null;
    const r = this.db.prepare(`SELECT ${addedSql("?", "?")} AS added`).get(guildId, at) as { added: number | null };
    return r.added === null ? null : r.added === 1;
  }
}
