import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import express, { type Request, type Response } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { AdminSessions, cookieToken, requireAdmin, sessionCookie } from "./auth.js";
import { AdminPassword, MIN_PASSWORD, RECOVERY_CODE_MS } from "./password.js";
import { logFiles, overview, readLog, settingsView } from "./data.js";
import { MAX_GRAPH_DAYS, Recorder } from "./recorder.js";
import { EXPORTS, exportFile, exportName, type ExportKind } from "./export.js";
import { plexChoices, type ChoiceSource } from "./choices.js";
import { okRatingKey, plexTitles, type TitleSource } from "./titles.js";
import { seerrNow, type SeerrNow } from "../routes/seerr.js";
import { cachesView } from "./caches.js";
import { numberSetting } from "../services/env-settings.js";
import { answerOnFormerPort, FORMER_ADMIN_PORT } from "../services/former-ports.js";
import { logEvent } from "../services/logger.js";
import { setAdminHooks } from "../services/admin-hooks.js";
import { codecMarksResetAt, resetCodecMarks } from "../services/codec-marks.js";
import { clearEveryDevicesCodecMarks } from "../services/sync.js";
import { answerFailures } from "../services/async-routes.js";
import { castPages, castShown } from "./cast.js";
import { accessNow, mayOpen, openToAll } from "../services/guild-access.js";
import { readGiven, saveSettings, settingsLost, settingsMissing, settingsPage } from "../services/settings-store.js";
import { CONTAINER_SETTINGS, idList, MAX_SESSION_HOURS, serverHours, serverHoursText, serverUserLists, serverUsersText } from "../services/settings-schema.js";
import { checkSetting } from "../services/settings-checks.js";
import { settingsEffects } from "../services/settings-effects.js";
import { askAdded, listServers } from "../services/server-installs.js";

const here = import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname);

/** The admin page, built by `npm run build -w packages/client` (vite.admin.config.ts). */
export const ADMIN_DIST = path.resolve(here, "../../../client/dist-admin");

/** How often the live feed sends the rooms. */
export const LIVE_EVERY_MS = 2_000;

export interface AdminOptions {
  password: AdminPassword;
  distDir?: string;
  now?: () => number;
  /** Login attempts allowed per address in 15 minutes. */
  loginsPer15Min?: number;
  liveEveryMs?: number;
  /** The history (admin.sqlite); without one, the page shows only what is live. */
  recorder?: Recorder;
  /** Posters and running times; Plex's, unless the tests give their own. */
  titles?: TitleSource;
  /** What Plex has to choose from for a setting; Plex's own, unless the tests give theirs. */
  choices?: ChoiceSource;
  /** What Seerr says of a requested title now; Seerr's, unless the tests give their own. */
  requestState?: (mediaType: string, tmdbId: number) => Promise<SeerrNow | null>;
}

/**
 * The admin page and its API: its own Express app, on its own port
 * (ADMIN_PORT), so nothing of it is ever reachable through the Activity's
 * port or Discord's proxy. Everything but signing in needs the session
 * cookie the right password gets.
 */
export function createAdminApp(opts: AdminOptions): express.Express {
  const now = opts.now ?? Date.now;
  const password = opts.password;
  const sessions = new AdminSessions(() => password.sessionKey());
  const distDir = opts.distDir ?? ADMIN_DIST;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", "data:"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    // Over plain HTTP on the LAN: no HSTS, no upgrading requests.
    strictTransportSecurity: false,
  }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // Lists of a few hundred servers, and of users in each, are more than
  // anything else the page sends. Only from somebody signed in.
  const long = express.json({ limit: "1mb" });
  app.use(["/api/config", "/api/access"], (req, res, next) => (sessions.valid(cookieToken(req)) ? long(req, res, next) : next()));
  app.use(express.json({ limit: "4kb" }));

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: opts.loginsPer15Min ?? 10,
    message: { error: "Too many sign-in attempts; try again in 15 minutes" },
    standardHeaders: true,
    legacyHeaders: false,
  });

  const signIn = (req: Request, res: Response) => {
    res.setHeader("Set-Cookie", sessionCookie(req, sessions.create()));
    res.json({ ok: true });
  };
  app.post("/api/login", loginLimiter, (req: Request, res: Response) => {
    if (!password.right((req.body as { password?: unknown } | undefined)?.password)) {
      logEvent("Admin", "dashboard sign-in failed: wrong password", { from: req.ip ?? "unknown" });
      res.status(401).json({ error: "Incorrect password" });
      return;
    }
    logEvent("Admin", "dashboard sign-in", { from: req.ip ?? "unknown" });
    signIn(req, res);
  });
  // The first password, and one in place of a forgotten one: each with a code
  // from the server's log (password.ts). Asking for a recovery code says only
  // where it went.
  app.post("/api/password/recover", loginLimiter, (req: Request, res: Response) => {
    logEvent("Admin", "dashboard password recovery asked for", { from: req.ip ?? "unknown" });
    password.offerRecovery();
    res.json({ ok: true, minutes: RECOVERY_CODE_MS / 60_000 });
  });
  app.post("/api/password/set", loginLimiter, (req: Request, res: Response) => {
    const result = password.setWithCode((req.body ?? {}) as { code?: unknown; password?: unknown });
    if (!result.ok) {
      logEvent("Admin", "dashboard password not set", { from: req.ip ?? "unknown", why: result.error });
      res.status(400).json({ error: result.error });
      return;
    }
    signIn(req, res);
  });

  app.post("/api/logout", (req: Request, res: Response) => {
    sessions.revoke(cookieToken(req));
    res.setHeader("Set-Cookie", sessionCookie(req, null));
    res.json({ ok: true });
  });

  // Opening the page renews the cookie, so a browser keeps it for as long
  // as the page is used.
  app.get("/api/session", (req: Request, res: Response) => {
    const token = cookieToken(req);
    const signedIn = sessions.valid(token);
    if (signedIn) res.setHeader("Set-Cookie", sessionCookie(req, token));
    const missing = signedIn && settingsMissing().length > 0;
    res.json({ signedIn, setup: !password.isSet(), minPassword: MIN_PASSWORD, unfinished: missing || (signedIn && settingsLost()), missing, lost: signedIn && settingsLost(), cast: signedIn && castShown() });
  });

  const admin = requireAdmin(sessions);
  const recorder = opts.recorder ?? null;
  const live = () => {
    const ov = overview(now());
    ov.cast = castShown();
    return recorder ? recorder.annotate(ov) : ov;
  };

  app.get("/api/overview", admin, (_req, res) => {
    res.json(live());
  });

  // What the page shows of titles beside their names: ?keys=1,2,3, up to 60.
  const titles = opts.titles ?? plexTitles();
  app.get("/api/titles", admin, async (req: Request, res: Response) => {
    const keys = [...new Set(String(req.query.keys ?? "").split(",").filter(okRatingKey))].slice(0, 60);
    const found = await Promise.all(keys.map((k) => titles.info(k).catch(() => null)));
    res.json({ titles: Object.fromEntries(keys.map((k, i) => [k, found[i]])) });
  });
  // A title's poster, as Plex has it, kept by the browser for a day.
  app.get("/api/poster/:ratingKey", admin, async (req: Request, res: Response) => {
    const key = String(req.params.ratingKey);
    const poster = okRatingKey(key) ? await titles.poster(key).catch(() => null) : null;
    if (!poster) {
      res.status(404).json({ error: "Poster not found" });
      return;
    }
    res.setHeader("Content-Type", poster.type);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(poster.body);
  });

  // For a setting that names libraries, collections or titles: those found by
  // name (?q=), or the names of the ones chosen (?keys=1,2,3).
  const choices = opts.choices ?? plexChoices();
  app.get("/api/plex-choices", admin, async (req: Request, res: Response) => {
    const { of, q, keys } = req.query;
    if (of !== "library" && of !== "collection" && of !== "title") {
      res.status(400).json({ error: "Unknown kind of choice" });
      return;
    }
    try {
      const found = typeof keys === "string"
        ? await choices.named(of, [...new Set(keys.split(",").filter(okRatingKey))].slice(0, 500))
        : await choices.search(of, typeof q === "string" ? q.slice(0, 200) : "");
      res.json({ choices: found });
    } catch {
      res.status(502).json({ error: "Plex could not be reached" });
    }
  });

  // Server-sent events: the rooms every LIVE_EVERY_MS, for as long as the
  // page is open and its session lasts.
  app.get("/api/live", admin, (req: Request, res: Response) => {
    const token = cookieToken(req);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const send = () => {
      if (!sessions.valid(token)) {
        res.write("event: signed-out\ndata: {}\n\n");
        res.end();
        return;
      }
      try {
        res.write(`data: ${JSON.stringify(live())}\n\n`);
      } catch (err) {
        res.write(`event: problem\ndata: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`);
      }
    };
    send();
    const timer = setInterval(send, opts.liveEveryMs ?? LIVE_EVERY_MS);
    timer.unref();
    const stop = () => clearInterval(timer);
    req.on("close", stop);
    res.on("close", stop);
  });

  app.get("/api/logs/files", admin, (_req, res) => {
    res.json({ files: logFiles() });
  });

  app.get("/api/logs", admin, async (req: Request, res: Response) => {
    const q = req.query;
    const files = logFiles();
    const name = typeof q.file === "string" && q.file ? q.file : files[0]?.name;
    if (!name) {
      res.json({ file: null, lines: [], scanned: 0, matched: 0 });
      return;
    }
    const level = q.level === "warn" || q.level === "error" ? q.level : undefined;
    const limit = typeof q.limit === "string" ? Number(q.limit) || undefined : undefined;
    const ms = (v: unknown) => (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : undefined);
    const result = await readLog(name, {
      q: typeof q.q === "string" ? q.q.slice(0, 200) : undefined,
      tag: typeof q.tag === "string" ? q.tag.slice(0, 60) : undefined,
      level,
      limit,
      from: ms(q.from),
      to: ms(q.to),
    });
    if (!result) {
      res.status(404).json({ error: "Log file not found" });
      return;
    }
    res.json({ file: name, ...result });
  });

  app.get("/api/settings", admin, (_req, res) => {
    res.json(settingsView(now()));
  });
  // The settings themselves, changed while the server runs (services/settings-store.ts).
  const config = () => ({
    ...settingsPage({ PERSONAL_CHATS: accessNow().personal }),
    passwordSetAt: password.setAt(),
    // How the container is put together: shown, and changed in the compose file.
    container: CONTAINER_SETTINGS.map((c) => ({ ...c, value: process.env[c.name]?.trim() || null })),
  });
  app.get("/api/config", admin, (_req, res) => {
    res.json(config());
  });
  app.post("/api/config", admin, async (req: Request, res: Response) => {
    const given = (req.body as { settings?: unknown } | undefined)?.settings;
    if (!given || typeof given !== "object" || Array.isArray(given)) {
      res.status(400).json({ error: "No settings were given" });
      return;
    }
    const read = readGiven(given as Record<string, unknown>);
    // What it would do to people is asked about first, once.
    if (read.ok && (req.body as { confirmed?: unknown }).confirmed !== true) {
      const effects = await settingsEffects(read.next, (id) => recorder?.guildName(id) ?? null).catch((err: unknown) => {
        console.warn("[Settings] couldn't tell what a change would do:", err);
        return [];
      });
      if (effects.length) {
        res.status(409).json({ error: "This change needs to be confirmed", confirm: effects });
        return;
      }
    }
    // `checked`: the owner has looked at them since the saved ones were lost.
    const result = saveSettings(given as Record<string, unknown>, (req.body as { checked?: unknown }).checked === true);
    if (!result.ok) {
      res.status(400).json({ error: "Some settings could not be saved", errors: result.errors });
      return;
    }
    res.json({ changed: result.changed, config: config() });
  });
  // Who may start the activity, changed beside a user or a server: the Users
  // and Discord Servers pages. A list counts while its limit is on, and the
  // others are null; `serverUsers` has the servers limited to users of their
  // own. `turnedAway` is who tried to start it and couldn't, for as long as
  // they still couldn't there.
  const TURNED_AWAY_DAYS = 30;
  const ACCESS_LIST = { servers: "ALLOWED_GUILD_IDS", everyServer: "ANY_SERVER_USER_IDS", personal: "PERSONAL_CHAT_USER_IDS" } as const;
  type AccessList = keyof typeof ACCESS_LIST;
  const accessLists = () => {
    const a = accessNow();
    const list = (name: AccessList, on: boolean) => (on ? idList(process.env[ACCESS_LIST[name]] ?? "") : null);
    const lists = {
      servers: list("servers", a.limitServers), everyServer: list("everyServer", a.limitServers || a.serverUsers.size > 0),
      personal: list("personal", a.personal === "users" || a.personal === "members"), personalChats: a.personal,
      serverUsers: Object.fromEntries(serverUserLists(process.env.SERVER_USER_IDS ?? "")),
      serverHours: Object.fromEntries(serverHours(process.env.SERVER_SESSION_HOURS ?? "")),
      userServers: Object.fromEntries(serverUserLists(process.env.USER_SERVER_IDS ?? "")),
    };
    const onAny = (id: string) => [lists.everyServer, lists.personal, ...Object.values(lists.serverUsers)].some((l) => l?.includes(id)) || !!lists.userServers[id]?.length;
    const turnedAway = (recorder?.turnedAway(now() - TURNED_AWAY_DAYS * 86_400_000) ?? []).filter((t) => {
      // Where they were isn't always known: until they are on a list, then.
      if (!t.guildId && !t.personal) return lists.everyServer !== null && !onAny(t.userId);
      const where = t.personal ? null : t.guildId;
      // Turned off altogether, there is nobody to allow.
      if (t.personal && a.personal === "off") return false;
      return !openToAll(where) && !mayOpen(t.userId, where, []);
    });
    return { ...lists, turnedAway };
  };
  const DISCORD_ID = /^\d{17,20}$/;
  const idsOf = (v: unknown): string[] | null => (v === undefined ? [] : Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === "string" && DISCORD_ID.test(x)) ? v as string[] : null);
  /**
   * What a change comes to, in settings; or what is wrong with it. `lists`:
   * which of them `id` is to be on. `serverUsers`: for each server, who is
   * added to its list and taken off it, whether it is limited at all, and for
   * how many hours one may run there (null: any number); adding somebody
   * limits it. `userServers`: for each user, the servers they
   * may start it in besides, added and taken away. Said as changes, so that
   * what another page did since this one was opened stays.
   */
  const accessChange = (body: { id?: unknown; lists?: unknown; serverUsers?: unknown; userServers?: unknown }): { given: Record<string, string> } | { error: string } => {
    const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
    const lists = plain(body.lists) ? Object.entries(body.lists) : [];
    const servers = plain(body.serverUsers) ? Object.entries(body.serverUsers) : [];
    const users = plain(body.userServers) ? Object.entries(body.userServers) : [];
    const { id } = body;
    if ((!lists.length && !servers.length && !users.length) || servers.length > 500 || users.length > 500 || (lists.length > 0 && (typeof id !== "string" || !DISCORD_ID.test(id)))
      || lists.some(([name, on]) => !Object.hasOwn(ACCESS_LIST, name) || typeof on !== "boolean")) return { error: "This is not a Discord user or server" };
    const current = accessLists();
    if (lists.some(([name]) => current[name as AccessList] === null)) {
      return { error: "This restriction is not in use, so there is nothing to change. Restrictions are set under Settings, Access" };
    }
    const given: Record<string, string> = Object.fromEntries(lists.map(([name, on]) => {
      const others = current[name as AccessList]!.filter((x) => x !== id);
      return [ACCESS_LIST[name as AccessList], (on ? [...others, id as string] : others).join(",")];
    }));
    if (servers.length) {
      const all = new Map(Object.entries(current.serverUsers));
      const hours = new Map(Object.entries(current.serverHours));
      for (const [server, change] of servers) {
        const [add, remove] = plain(change) ? [idsOf(change.add), idsOf(change.remove)] : [null, null];
        const limit = plain(change) ? change.limit : null;
        if (!DISCORD_ID.test(server) || !add || !remove || (limit !== undefined && typeof limit !== "boolean")) return { error: "This is not a Discord user or server" };
        const time = plain(change) ? change.hours : undefined;
        if (time !== undefined && time !== null && !(Number.isInteger(time) && Number(time) >= 1 && Number(time) <= MAX_SESSION_HOURS)) return { error: `Enter a time limit from 1 to ${MAX_SESSION_HOURS} hours` };
        // Everybody's again, there is nothing a limit would be for.
        if (time === null || limit === false) hours.delete(server);
        else if (typeof time === "number") hours.set(server, time);
        if (limit === false) all.delete(server);
        // Taken off a list there isn't, nothing changes: not even that there isn't one.
        else if (limit || add.length || all.has(server)) all.set(server, [...new Set([...(all.get(server) ?? []), ...add])].filter((u) => !remove.includes(u)));
      }
      given.SERVER_USER_IDS = serverUsersText(all);
      if (serverHoursText(hours) !== serverHoursText(new Map(Object.entries(current.serverHours)))) given.SERVER_SESSION_HOURS = serverHoursText(hours);
    }
    if (users.length) {
      const all = new Map(Object.entries(current.userServers));
      for (const [user, change] of users) {
        const [add, remove] = plain(change) ? [idsOf(change.add), idsOf(change.remove)] : [null, null];
        if (!DISCORD_ID.test(user) || !add || !remove) return { error: "This is not a Discord user or server" };
        const theirs = [...new Set([...(all.get(user) ?? []), ...add])].filter((s) => !remove.includes(s));
        if (theirs.length) all.set(user, theirs); else all.delete(user);
      }
      given.USER_SERVER_IDS = serverUsersText(all);
    }
    return { given };
  };
  app.get("/api/access", admin, (_req, res) => {
    res.json(accessLists());
  });
  app.post("/api/access", admin, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { id?: unknown; lists?: unknown; serverUsers?: unknown; userServers?: unknown; confirmed?: unknown };
    const change = accessChange(body);
    if ("error" in change) {
      res.status(400).json({ error: change.error });
      return;
    }
    const read = readGiven(change.given);
    if (read.ok && body.confirmed !== true) {
      const effects = await settingsEffects(read.next, (g) => recorder?.guildName(g) ?? null).catch(() => []);
      if (effects.length) {
        res.status(409).json({ error: "This change needs to be confirmed", confirm: effects });
        return;
      }
    }
    const result = saveSettings(change.given);
    if (!result.ok) {
      res.status(400).json({ error: Object.values(result.errors)[0] ?? "The change could not be saved" });
      return;
    }
    res.json(accessLists());
  });
  app.post("/api/config/check", admin, async (req: Request, res: Response) => {
    const result = await checkSetting((req.body as { check?: unknown } | undefined)?.check);
    if (result) res.json(result);
    else res.status(404).json({ error: "This check is not known" });
  });
  app.post("/api/password/change", admin, loginLimiter, (req: Request, res: Response) => {
    const result = password.change((req.body ?? {}) as { current?: unknown; password?: unknown });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    signIn(req, res);
  });
  // What each device found it couldn't play, and was kept off (the client's
  // lib/codecMarks): when every device's marks were last cleared, and
  // clearing them, now, for every device — those connected at once, the rest
  // when they next join.
  app.get("/api/codec-marks", admin, (_req, res) => {
    res.json({ resetAt: codecMarksResetAt() || null });
  });
  app.post("/api/codec-marks/reset", admin, (_req: Request, res: Response) => {
    const at = resetCodecMarks();
    const told = clearEveryDevicesCodecMarks(at);
    console.log(`[Admin] every device's codec marks cleared; ${told} players connected told now, the rest when they join`);
    res.json({ resetAt: at, told });
  });

  // The history. Lists are newest first, a page at a time: ?limit=, and
  // ?before=<the last id shown> for the next.
  const recorded = (req: Request, res: Response, next: () => void) => {
    if (recorder) next();
    else res.status(503).json({ error: "History recording is off: no writable data folder" });
  };
  // Each title's length, from Plex, for the sessions that don't have it yet:
  // how much of it they watched (engagementOf). A few seconds at most, a
  // page or graph at a time; what isn't found waits for the next.
  let filling: Promise<void> | null = null;
  const fillDurations = (): Promise<void> => {
    filling ??= (async () => {
      try {
        const keys = recorder!.missingDurations(60).filter(okRatingKey);
        for (let i = 0; i < keys.length; i += 6) {
          await Promise.all(keys.slice(i, i + 6).map(async (k) => {
            const info = await titles.info(k).catch(() => null);
            if (info?.durationS) recorder!.setDuration(k, info.durationS);
          }));
        }
      } finally {
        filling = null;
      }
    })();
    return Promise.race([filling, new Promise<void>((r) => setTimeout(r, 4_000))]);
  };
  // And all of them once, a minute after the server starts, so a long history
  // shows every session's progress the first time it's opened, not 60 titles
  // a page at a time. Titles Plex no longer has are tried once and left.
  if (recorder) {
    const startup = setTimeout(() => {
      void (async () => {
        const keys = recorder.missingDurations(5_000).filter(okRatingKey);
        let filled = 0;
        for (let i = 0; i < keys.length; i += 6) {
          await Promise.all(keys.slice(i, i + 6).map(async (k) => {
            const info = await titles.info(k).catch(() => null);
            if (info?.durationS) { recorder.setDuration(k, info.durationS); filled++; }
          }));
        }
        if (keys.length) console.log(`[Admin] title lengths for the history: ${filled} of ${keys.length} titles found in Plex`);
      })().catch(() => {});
    }, 60_000);
    startup.unref();
  }
  app.get("/api/history", admin, recorded, async (req: Request, res: Response) => {
    await fillDurations().catch(() => {});
    // Each of them is read and checked where it is used (recorder.ts historyFilters).
    const { limit, before, ...asked } = req.query;
    const plays = recorder!.history({ limit, before, ...asked });
    const total = recorder!.historyCount(asked);
    res.json({
      plays, total,
      // How many come after these, which says where in the list they are, sessions started since the first page included.
      older: plays.length ? recorder!.historyCount(asked, plays[plays.length - 1]!.id) : 0,
      servers: recorder!.historyServers(), users: recorder!.historyUsers(),
    });
  });
  app.get("/api/history/:id", admin, recorded, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const play = Number.isInteger(id) && id > 0 ? recorder!.play(id) : null;
    if (!play) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    res.json(play);
  });
  app.get("/api/usage", admin, recorded, (req: Request, res: Response) => {
    res.json({ usage: recorder!.usage({ limit: req.query.limit, before: req.query.before }) });
  });
  // Each request with what Seerr says of it now: the history has only what
  // it said when the title was asked for.
  const requestState = opts.requestState ?? seerrNow;
  const withCurrent = async <T extends { mediaType: string; tmdbId: number }>(rows: T[]) => {
    const keys = [...new Set(rows.map((r) => `${r.mediaType}/${r.tmdbId}`))].slice(0, 60);
    const found = new Map(await Promise.all(keys.map(async (k) => {
      const [type, id] = k.split("/");
      return [k, await requestState(type, Number(id)).catch(() => null)] as const;
    })));
    return rows.map((r) => ({ ...r, current: found.get(`${r.mediaType}/${r.tmdbId}`) ?? null }));
  };
  app.get("/api/requests", admin, recorded, async (req: Request, res: Response) => {
    res.json({ requests: await withCurrent(recorder!.requests({ limit: req.query.limit, before: req.query.before, q: req.query.q })) });
  });
  // Everybody who opened the activity, let in or not, and whoever came to the
  // server's own address: each of the filters is read where it is used (visits.ts).
  app.get("/api/visits", admin, recorded, (req: Request, res: Response) => {
    const { limit, before, ...asked } = req.query;
    res.json({ visits: recorder!.visitList({ ...asked, limit, before }), ...recorder!.visitCounts(asked) });
  });
  app.get("/api/people", admin, recorded, (req: Request, res: Response) => {
    res.json({ people: recorder!.people({ q: req.query.q, limit: req.query.limit, offset: req.query.offset }) });
  });
  app.get("/api/people/:id", admin, recorded, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const person = /^\d{1,25}$/.test(id) ? recorder!.person(id) : null;
    if (!person) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ ...person, requests: await withCurrent(person.requests) });
  });
  app.get("/api/places", admin, recorded, (_req: Request, res: Response) => {
    recorder!.lookAtServers();
    res.json({ guilds: recorder!.places(), added: recorder!.addedServers() });
  });
  // Graphs: the history by day, over the last ?days= days (0: all of it).
  // The names of Discord servers and channels, by id, for the page to show beside them.
  app.get("/api/names", admin, recorded, (_req: Request, res: Response) => {
    res.json(recorder!.placeNames());
  });
  app.get("/api/graphs", admin, recorded, async (req: Request, res: Response) => {
    await fillDurations().catch(() => {});
    const q = req.query;
    res.json(recorder!.graphs({ days: q.days, hours: q.hours, from: q.from, to: q.to, zone: q.tz }));
  });
  // The server's load over the last ?hours= hours (24 by default).
  app.get("/api/system-load", admin, recorded, (req: Request, res: Response) => {
    res.json(recorder!.systemLoad({ hours: req.query.hours, days: req.query.days, from: req.query.from, to: req.query.to }));
  });
  // The history file, and what removing what is older than ?days= days would remove.
  const trimDays = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= MAX_GRAPH_DAYS ? n : null;
  };
  app.get("/api/history-file", admin, recorded, (req: Request, res: Response) => {
    const days = trimDays(req.query.days);
    res.json({ summary: recorder!.summary(), trim: days ? recorder!.trimPreview(Date.now() - days * 86_400_000) : null });
  });
  // Removes it, and can't be undone: only when the page asks, with how many days to keep.
  app.post("/api/history-file/trim", admin, recorded, (req: Request, res: Response) => {
    const days = trimDays((req.body as { days?: unknown } | undefined)?.days);
    if (!days) {
      res.status(400).json({ error: `Say how many days to keep: 1 to ${MAX_GRAPH_DAYS}` });
      return;
    }
    const removed = recorder!.trim(Date.now() - days * 86_400_000);
    console.log(`[Admin] History older than ${days} days removed: ${removed.plays} plays, ${removed.events} lines, `
      + `${removed.usage} launches and joins, ${removed.visits} visits, ${removed.requests} requests, ${removed.people} people; `
      + `${removed.bytesBefore} → ${removed.bytesAfter} bytes`);
    res.json(removed);
  });
  // The lists as files: history, people, usage, visits or requests, .csv or .json,
  // honouring ?q=; and the whole history as admin.sqlite.
  app.get("/api/export/:file", admin, recorded, (req: Request, res: Response) => {
    const file = String(req.params.file);
    if (file === "admin.sqlite") {
      res.setHeader("Content-Type", "application/vnd.sqlite3");
      res.setHeader("Content-Disposition", `attachment; filename="${exportName("admin", "sqlite")}"`);
      res.send(recorder!.snapshot());
      return;
    }
    const m = /^([a-z]+)\.(csv|json)$/.exec(file);
    if (!m || !(EXPORTS as readonly string[]).includes(m[1])) {
      res.status(404).json({ error: "Export not found" });
      return;
    }
    const format = m[2] as "csv" | "json";
    res.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${exportName(m[1], format)}"`);
    const { q: _q, limit: _l, before: _b, ...filters } = req.query;
    // Closed before it was all sent, or a part that couldn't be read: ended there, never as a whole file.
    pipeline(Readable.from(exportFile(recorder!, m[1] as ExportKind, format, req.query.q, filters)), res).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error("[Admin] The export ended early:", err);
    });
  });
  // What each cache holds. Without the history, titles are named only where
  // the details cache knows them, and Discord's cache isn't known.
  app.get("/api/caches", admin, async (_req: Request, res: Response) => {
    try {
      res.json(await cachesView(recorder));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  castPages(app, admin);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // The page itself. Its files need no sign-in — they hold nothing — and the
  // page asks /api/session before it shows anything.
  if (fs.existsSync(path.join(distDir, "index.html"))) {
    app.use(express.static(distDir, { index: false, maxAge: "1h" }));
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    app.get("*", (_req, res) => {
      res.status(503).type("text/plain").send(
        "The dashboard has not been built. Run: npm run build -w packages/client\n",
      );
    });
  }
  app.use(answerFailures);
  return app;
}

export interface AdminHandle {
  server: http.Server;
  recorder: Recorder | null;
  /** Stop serving, and end every play still open in the history. */
  close(): void;
}

/** The data folder, where the bot's other databases are. */
function dataDir(): string {
  return process.env.THUMB_CACHE_DIR
    ? path.resolve(process.env.THUMB_CACHE_DIR)
    : path.resolve(here, "../../data");
}
/** admin.sqlite, beside the bot's other databases. */
export function adminDbPath(): string {
  return path.join(dataDir(), "admin.sqlite");
}

/** The port the dashboard listens on unless ADMIN_PORT says another. */
export const ADMIN_PORT_DEFAULT = 3730;

/**
 * Start the dashboard on ADMIN_PORT (3730) and its recorder; ADMIN_PORT=off
 * is without either. Its password is set the first time it is opened
 * (password.ts). A port that can't be had is said in the log, and the bot
 * goes on without it.
 */
export function startAdminServer(mainPort: number): AdminHandle | null {
  if (/^(off|no|false|0)$/i.test(process.env.ADMIN_PORT?.trim() ?? "")) {
    logEvent("Admin", "dashboard off (ADMIN_PORT=off)");
    return null;
  }
  const port = numberSetting("ADMIN_PORT", ADMIN_PORT_DEFAULT, 1);
  const host = process.env.ADMIN_HOST?.trim() || "0.0.0.0";
  if (port === mainPort) {
    logEvent("Admin", "dashboard off: ADMIN_PORT is the Activity's own port; give it one of its own", { port });
    return null;
  }
  const password = new AdminPassword(dataDir(), (text) => console.log(`[Admin] ${text}`), process.env.ADMIN_PASSWORD);
  // Taken in, or not wanted: nothing else reads it from here on.
  delete process.env.ADMIN_PASSWORD;
  let recorder: Recorder | null = null;
  try {
    recorder = new Recorder({ dbPath: adminDbPath(), askAdded, listServers });
    setAdminHooks(recorder);
    recorder.start();
  } catch (err) {
    // The live pages work without it.
    recorder = null;
    logEvent("Admin", "the dashboard's history couldn't be opened; it shows only what is live", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  const stopRecording = () => {
    setAdminHooks(null);
    recorder?.close();
  };
  const server = http.createServer(createAdminApp({ password, recorder: recorder ?? undefined }));
  server.on("error", (err: NodeJS.ErrnoException) => {
    logEvent("Admin", "dashboard couldn't start; the server goes on without it", { port, host, error: err.code ?? err.message });
    if (!server.listening) stopRecording();
  });
  server.listen(port, host, () => {
    logEvent("Admin", "dashboard listening", { url: `http://${host === "0.0.0.0" ? "localhost" : host}:${port}` });
    password.offerSetup(`http://<this server's address>:${port}`);
  });
  const formerPort = answerOnFormerPort(server, "ADMIN_PORT", FORMER_ADMIN_PORT, [String(mainPort)], host);
  return {
    server,
    recorder,
    close() {
      formerPort?.close();
      server.close();
      server.closeAllConnections();
      stopRecording();
    },
  };
}
