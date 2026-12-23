import { Router, type Request, type Response } from "express";
import { adminHooks, type RequestEvent } from "../services/admin-hooks.js";
import { requestUserId } from "../middleware/auth.js";
import { onSettings } from "../services/live-settings.js";

/**
 * Requesting non-library titles via a Seerr instance (Overseerr / Jellyseerr).
 *
 * Requests are attributed to *your* Seerr account rather than the admin API key:
 * the server logs in with your plex.tv token (POST /auth/plex) and reuses that
 * session cookie. Enabled by setting SEERR_URL; authenticates with the same
 * PLEX_ACCOUNT_TOKEN that Discover uses (falls back to PLEX_TOKEN).
 */
const router = Router();

const MEDIA_TYPES = new Set(["movie", "tv"]);
const SEERR_TIMEOUT_MS = 8000;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

type SeerrConfig = { url: string; token: string };

function seerrConfig(): SeerrConfig | null {
  const url = process.env.SEERR_URL?.replace(/\/$/, "");
  const token = process.env.PLEX_ACCOUNT_TOKEN || process.env.PLEX_TOKEN;
  return url && token ? { url, token } : null;
}

// Cached Seerr session cookie from the Plex login; refreshed on TTL, or when
// Seerr turns it away — see seerrFetch.
let sessionCookie: string | null = null;
let sessionAt = 0;
// Another Seerr, or another account: the old sign-in isn't it.
onSettings(["SEERR_URL", "PLEX_ACCOUNT_TOKEN", "PLEX_TOKEN"], () => { sessionCookie = null; });

let signingIn: { url: string; token: string; done: Promise<string | null> } | null = null;

/** One sign-in for whoever needs one at the same moment: a show's page asks for its status and its seasons together. */
function login(cfg: SeerrConfig): Promise<string | null> {
  if (signingIn && signingIn.url === cfg.url && signingIn.token === cfg.token) return signingIn.done;
  const mine = { ...cfg, done: signIn(cfg).finally(() => { if (signingIn === mine) signingIn = null; }) };
  signingIn = mine;
  return mine.done;
}

async function signIn(cfg: SeerrConfig): Promise<string | null> {
  try {
    const r = await fetch(`${cfg.url}/api/v1/auth/plex`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ authToken: cfg.token }),
      signal: AbortSignal.timeout(SEERR_TIMEOUT_MS),
    });
    if (!r.ok) {
      console.warn("[Seerr] plex login failed:", r.status);
      return null;
    }
    // To its end: Seerr sends all but the last byte, saves the session, and
    // then sends that (express-session). Used from the headers on, it was
    // sometimes not there yet: 403 straight after signing in, and a show's
    // page without its missing seasons (live, 21 December, twice).
    await r.arrayBuffer();
    const cookie = r.headers.get("set-cookie")?.match(/connect\.sid=[^;]+/)?.[0] ?? null;
    // Seerr or the account changed meanwhile: this one is of the old one.
    const now = seerrConfig();
    if (now?.url === cfg.url && now.token === cfg.token) {
      sessionCookie = cookie;
      sessionAt = Date.now();
    }
    return cookie;
  } catch (err) {
    console.error("[Seerr] plex login error:", err);
    return null;
  }
}

async function currentSession(cfg: SeerrConfig): Promise<string | null> {
  if (sessionCookie && Date.now() - sessionAt < SESSION_TTL_MS) return sessionCookie;
  return login(cfg);
}

/**
 * Authenticated Seerr call via the Plex session cookie. Retries once with a
 * fresh login if the session has expired. Returns null if we can't authenticate.
 *
 * Expired means 403 as well as 401. Overseerr and Jellyseerr answer a request
 * with no valid session 403 ("You do not have permission to access this
 * endpoint"), not 401, so retrying on 401 alone never fired: once Seerr dropped
 * the session, every lookup failed until the cookie's own TTL ran out, and show
 * pages said "Could not load missing seasons" for hours. A 403 that survives a
 * fresh login is a real refusal, and comes back as it is.
 */
async function seerrFetch(
  cfg: SeerrConfig,
  path: string,
  init?: RequestInit,
): Promise<globalThis.Response | null> {
  const call = (cookie: string) =>
    fetch(`${cfg.url}/api/v1${path}`, {
      ...init,
      headers: {
        Cookie: cookie,
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
      signal: AbortSignal.timeout(SEERR_TIMEOUT_MS),
    });

  let cookie = await currentSession(cfg);
  if (!cookie) return null;
  let r = await call(cookie);
  if (r.status === 401 || r.status === 403) {
    // Unless another request has signed in again since.
    if (sessionCookie === cookie) sessionCookie = null;
    cookie = await currentSession(cfg);
    if (!cookie) return null;
    r = await call(cookie);
  }
  return r;
}

/**
 * GET /api/seerr/status?tmdbId=123&mediaType=movie
 * Availability/request status. { configured, status } where status is Seerr's
 * MediaStatus (2=pending, 3=processing, 4=partial, 5=available) or null (not
 * requested). configured is false when SEERR_URL isn't set.
 */
router.get("/status", async (req: Request, res: Response) => {
  const cfg = seerrConfig();
  if (!cfg) {
    res.json({ configured: false, status: null });
    return;
  }
  const tmdbId = String(req.query.tmdbId ?? "");
  const mediaType = String(req.query.mediaType ?? "");
  if (!/^\d+$/.test(tmdbId) || !MEDIA_TYPES.has(mediaType)) {
    res.status(400).json({ error: "Invalid tmdbId or mediaType" });
    return;
  }
  try {
    const r = await seerrFetch(cfg, `/${mediaType}/${tmdbId}`);
    if (!r || !r.ok) {
      // Login failed or title not tracked yet — either way, "not requested".
      res.json({ configured: true, status: null });
      return;
    }
    const data = (await r.json()) as { mediaInfo?: { status?: number } };
    res.json({ configured: true, status: data.mediaInfo?.status ?? null });
  } catch (err) {
    console.error("[Seerr] status error:", err);
    res.status(502).json({ error: "The request service could not be reached. Please try again later." });
  }
});

/**
 * GET /api/seerr/tv/:tmdbId
 * All seasons of a show plus per-season availability/request status, so the
 * detail view can show what's owned vs requestable. Season 0 (specials) omitted.
 */
router.get("/tv/:tmdbId", async (req: Request, res: Response) => {
  const cfg = seerrConfig();
  if (!cfg) {
    res.json({ configured: false, status: null, seasons: [] });
    return;
  }
  const tmdbId = String(req.params.tmdbId ?? "");
  if (!/^\d+$/.test(tmdbId)) {
    res.status(400).json({ error: "Invalid tmdbId" });
    return;
  }
  try {
    const r = await seerrFetch(cfg, `/tv/${tmdbId}`);
    if (!r || !r.ok) {
      console.warn("[Seerr] tv lookup failed:", tmdbId, r?.status ?? "authentication failed");
      res.status(502).json({ error: "Failed to load seasons from Seerr" });
      return;
    }
    const data = (await r.json()) as {
      seasons?: Array<{
        seasonNumber?: number; name?: string; episodeCount?: number;
        posterPath?: string | null; airDate?: string | null;
      }>;
      mediaInfo?: {
        status?: number;
        seasons?: Array<{ seasonNumber?: number; status?: number }>;
        requests?: Array<{ status?: number; seasons?: Array<{ seasonNumber?: number; status?: number }> }>;
      };
    };
    const statusBySeason = new Map<number, number>();
    // Availability of already-tracked seasons. Seerr lists every season of a
    // Sonarr-synced show here, with UNKNOWN (1) for the ones it doesn't have /
    // that are unmonitored — those are exactly the requestable ones, so treat
    // UNKNOWN as "no status" rather than recording it.
    for (const s of data.mediaInfo?.seasons ?? []) {
      if (s.seasonNumber != null && s.status != null && s.status !== 1) {
        statusBySeason.set(s.seasonNumber, s.status);
      }
    }
    // Requested seasons (pending/processing) live on the request objects; don't
    // overwrite a richer availability status already recorded above.
    // request.status: 1 = pending approval, 2 = approved, 3 = declined, 4 = failed.
    // Only pending/approved reserve a season — declined/failed leave it requestable.
    // Not named `req`: that is the Express request this handler was given, and
    // shadowing it inside a route is a trap for whoever edits this next.
    for (const request of data.mediaInfo?.requests ?? []) {
      if (request.status !== 1 && request.status !== 2) continue;
      for (const rs of request.seasons ?? []) {
        if (rs.seasonNumber == null || statusBySeason.has(rs.seasonNumber)) continue;
        statusBySeason.set(rs.seasonNumber, request.status === 2 ? 3 : 2);
      }
    }
    const seasons = (data.seasons ?? [])
      // Season 0 is specials. Zero-episode seasons are announcements: TMDB
      // creates the row as soon as a renewal is reported, long before TVDB has
      // an episode list, and neither Sonarr nor Seerr can do anything with one.
      // Seerr's own UI drops them for exactly this reason — Silo's season 4 is
      // listed by TMDB with 0 episodes and simply does not appear on the Seerr
      // page — so a season offered here that isn't offered there was always a
      // request that would sit in the queue forever.
      .filter((s) => (s.seasonNumber ?? 0) >= 1 && (s.episodeCount ?? 0) > 0)
      .map((s) => {
        const episodeCount = s.episodeCount ?? 0;
        const airDate = s.airDate || null;
        const status = statusBySeason.get(s.seasonNumber!) ?? null;
        return {
          seasonNumber: s.seasonNumber!,
          name: s.name || `Season ${s.seasonNumber}`,
          episodeCount,
          status,
          // TMDB poster path (e.g. "/abc.jpg") — served via GET /poster below.
          posterPath: s.posterPath ?? null,
          airDate,
          /**
           * Whether asking Seerr for this season would actually do anything.
           *
           * The zero-episode case is filtered out above; this catches the rest:
           * a season TMDB has listed with episodes but never dated. A
           * future-dated season stays requestable on purpose — Sonarr picks
           * those up as they air, which is a normal thing to want.
           */
          requestable: status == null && episodeCount > 0 && airDate != null,
        };
      });
    res.json({ configured: true, status: data.mediaInfo?.status ?? null, seasons });
  } catch (err) {
    console.error("[Seerr] tv error:", err);
    res.status(502).json({ error: "The request service could not be reached. Please try again later." });
  }
});

/**
 * POST /api/seerr/request  { tmdbId, mediaType, seasons? }
 * Create a request as your Seerr account. For TV, `seasons` is an array of
 * season numbers; omitted/empty requests all seasons.
 */
router.post("/request", async (req: Request, res: Response) => {
  const cfg = seerrConfig();
  if (!cfg) {
    res.status(503).json({ error: "Requests are not available on this server" });
    return;
  }
  const { tmdbId, mediaType, seasons } = (req.body ?? {}) as {
    tmdbId?: unknown; mediaType?: unknown; seasons?: unknown;
  };
  if (!Number.isInteger(tmdbId) || typeof mediaType !== "string" || !MEDIA_TYPES.has(mediaType)) {
    res.status(400).json({ error: "Invalid tmdbId or mediaType" });
    return;
  }
  // Who asked for what, and what came of it, for the admin page's history
  // (admin/recorder.ts) while it records; with the title's name, which the
  // Activity doesn't send, looked up after.
  const heard = (outcome: RequestEvent["outcome"], status: number | null, error: string | null) => {
    if (!adminHooks.on) return;
    adminHooks.request({
      at: Date.now(), userId: requestUserId(req), mediaType, tmdbId: tmdbId as number,
      seasons: mediaType === "tv" ? (body.seasons as number[] | "all") : null, outcome, status, error,
      title: seerrFetch(cfg, `/${mediaType}/${tmdbId as number}`)
        .then(async (t) => {
          if (!t?.ok) return null;
          const d = (await t.json()) as { title?: unknown; name?: unknown };
          const name = d.title ?? d.name;
          return typeof name === "string" && name ? name : null;
        })
        .catch(() => null),
    });
  };
  const body: Record<string, unknown> = { mediaType, mediaId: tmdbId };
  try {
    if (mediaType === "tv") {
      const picked = Array.isArray(seasons)
        ? seasons.filter((n): n is number => Number.isInteger(n))
        : [];
      body.seasons = picked.length > 0 ? picked : "all";
    }
    const r = await seerrFetch(cfg, "/request", { method: "POST", body: JSON.stringify(body) });
    if (!r) {
      heard("failed", null, "Couldn't sign in to Seerr");
      res.status(502).json({ error: "Couldn't sign in to Seerr" });
      return;
    }
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      console.warn("[Seerr] request failed:", r.status, text.slice(0, 200));
      heard(r.status === 409 ? "already requested" : "failed", r.status, r.status === 409 ? null : text.slice(0, 200) || null);
      res.status(r.status === 409 ? 409 : 502)
        .json({ error: r.status === 409 ? "Already requested" : "Request failed" });
      return;
    }
    const data = (await r.json()) as { media?: { status?: number } };
    // A fresh request is at least PENDING (2); use the returned media status if richer.
    heard("requested", data.media?.status ?? 2, null);
    res.json({ ok: true, status: data.media?.status ?? 2 });
  } catch (err) {
    console.error("[Seerr] request error:", err);
    heard("failed", null, err instanceof Error ? err.message.slice(0, 200) : "The request service could not be reached. Please try again later.");
    res.status(502).json({ error: "The request service could not be reached. Please try again later." });
  }
});

/**
 * GET /api/seerr/poster?path=/abc.jpg
 * Same-origin proxy for TMDB season posters (CSP is img-src 'self'). The path is
 * a bare TMDB file path from /tv/:tmdbId above — strictly validated so this
 * can't be pointed anywhere else.
 */
const TMDB_POSTER_RE = /^\/[A-Za-z0-9]+\.(?:jpg|png)$/;

/** Widths this proxy will ask TMDB for. Whitelisted rather than passed through,
 *  so the size can't be used to point the request somewhere else. Season posters
 *  are portrait (w342); episode stills are 16:9 and want w300. */
const TMDB_WIDTHS = new Set(["w300", "w342"]);

router.get("/poster", async (req: Request, res: Response) => {
  const path = String(req.query.path ?? "");
  if (!TMDB_POSTER_RE.test(path)) {
    res.status(400).json({ error: "Invalid poster path" });
    return;
  }
  const width = String(req.query.w ?? "w342");
  if (!TMDB_WIDTHS.has(width)) {
    res.status(400).json({ error: "Invalid width" });
    return;
  }
  try {
    const r = await fetch(`https://image.tmdb.org/t/p/${width}${path}`, {
      signal: AbortSignal.timeout(SEERR_TIMEOUT_MS),
    });
    if (!r.ok) {
      res.status(502).json({ error: "Poster fetch failed" });
      return;
    }
    res.set("Content-Type", r.headers.get("content-type") ?? "image/jpeg");
    res.set("Cache-Control", "public, max-age=86400");
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (err) {
    console.error("[Seerr] poster error:", err);
    res.status(502).json({ error: "Poster fetch failed" });
  }
});

/** What Seerr says of a title now: its media status, and its latest request's (1 pending, 2 approved, 3 declined, 4 failed). */
export interface SeerrNow { mediaStatus: number | null; requestStatus: number | null }

const seerrNowKept = new Map<string, { at: number; value: SeerrNow | null }>();
const SEERR_NOW_TTL_MS = 60_000;

/**
 * For the dashboard's Requests page, which recorded what Seerr said when a
 * title was asked for: a request declined since still read "Pending". Asked
 * again at most once a minute a title; null when Seerr can't be asked.
 */
export async function seerrNow(mediaType: string, tmdbId: number): Promise<SeerrNow | null> {
  const cfg = seerrConfig();
  if (!cfg || !MEDIA_TYPES.has(mediaType) || !Number.isInteger(tmdbId) || tmdbId <= 0) return null;
  const key = `${mediaType}/${tmdbId}`;
  const had = seerrNowKept.get(key);
  if (had && Date.now() - had.at < SEERR_NOW_TTL_MS) return had.value;
  let value: SeerrNow | null = null;
  try {
    const r = await seerrFetch(cfg, `/${mediaType}/${tmdbId}`);
    if (r?.ok) {
      const data = (await r.json()) as { mediaInfo?: { status?: number; requests?: Array<{ id?: number; status?: number }> } };
      const requests = [...(data.mediaInfo?.requests ?? [])].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
      value = {
        mediaStatus: data.mediaInfo?.status ?? null,
        requestStatus: requests.length ? requests[requests.length - 1].status ?? null : null,
      };
    }
  } catch {
    value = null;
  }
  seerrNowKept.delete(key);
  seerrNowKept.set(key, { at: Date.now(), value });
  if (seerrNowKept.size > 500) seerrNowKept.delete(seerrNowKept.keys().next().value!);
  return value;
}

export default router;
