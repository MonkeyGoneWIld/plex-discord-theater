/**
 * Watch history API. Every route is scoped to the caller's own Discord identity —
 * the user id comes from their session, never from the request, so one user can
 * neither read nor delete another's history.
 *
 * Writes happen server-side from the sync heartbeat (see services/sync.ts); there
 * is deliberately no endpoint for a client to post arbitrary progress.
 */

import { Router, type Request, type Response } from "express";
import { getSessionUserId } from "../middleware/auth.js";
import {
  getContinueWatching,
  getHistory,
  getProgress,
  getProgressMany,
  getShowNextUp,
  dismissFromContinueWatching,
  getHistorySaveMode,
  setHistorySaveMode,
  type HistorySaveMode,
} from "../services/watch-history.js";
import { clearPlexHistory, removePlexHistoryEntry } from "../services/plex-accounts.js";

const router = Router();

const RATING_KEY_RE = /^\d+$/;
const HISTORY_SAVE_MODES = new Set<HistorySaveMode>(["all", "host_only"]);

/**
 * The verified Discord user id behind this request, or null when the session
 * was created without one (possible when Discord's /users/@me lookup failed
 * during token exchange — see routes/discord.ts).
 */
function requestUserId(req: Request): string | null {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ")
    ? header.slice(7)
    : typeof req.query.token === "string"
      ? req.query.token
      : undefined;
  if (!token) return null;
  return getSessionUserId(token);
}

/** Resolve the caller's id, or send 403 and return null. */
function requireUserId(req: Request, res: Response): string | null {
  const userId = requestUserId(req);
  if (!userId) {
    res.status(403).json({ error: "Session has no verified identity" });
    return null;
  }
  return userId;
}

function parseLimit(raw: unknown, fallback: number, max: number): number {
  const n = typeof raw === "string" ? parseInt(raw, 10) : NaN;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

/** GET /api/history/settings — the caller's personal recording preference. */
router.get("/settings", (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  res.json({ saveMode: getHistorySaveMode(userId) });
});

/** PUT /api/history/settings — update only future history writes. */
router.put("/settings", (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const saveMode = req.body?.saveMode as HistorySaveMode | undefined;
  if (!saveMode || !HISTORY_SAVE_MODES.has(saveMode)) {
    res.status(400).json({ error: "Invalid history save mode" });
    return;
  }
  setHistorySaveMode(userId, saveMode);
  res.json({ saveMode });
});

/**
 * GET /api/history/continue?limit=20
 * In-progress items for the caller, most recently watched first.
 */
router.get("/continue", async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const limit = parseLimit(req.query.limit, 20, 50);
  try {
    res.json({ items: await getContinueWatching(userId, limit) });
  } catch (err) {
    // Only reachable if the database itself fails — per-show Plex lookups are
    // already caught individually so one bad show can't empty the row.
    console.error("Continue watching error:", err);
    res.status(500).json({ error: "Failed to load Continue Watching" });
  }
});

/**
 * DELETE /api/history/continue/:ratingKey
 * Drop one item from Continue Watching, keeping its history entry and position.
 * Contrast with DELETE /entry/:ratingKey, which forgets the item outright.
 */
router.delete("/continue/:ratingKey", async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const ratingKey = req.params.ratingKey as string;
  if (!RATING_KEY_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  try {
    await dismissFromContinueWatching(userId, ratingKey);
    res.json({ ok: true });
  } catch (err) {
    console.error("Dismiss error:", err);
    res.status(500).json({ error: "Failed to update Continue Watching" });
  }
});

/**
 * GET /api/history/show/:ratingKey/next-up
 * The episode to pick this show back up on, or null when it has never been
 * started or is finished. Powers the resume button on a show's page.
 */
router.get("/show/:ratingKey/next-up", async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const ratingKey = req.params.ratingKey as string;
  if (!RATING_KEY_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  try {
    res.json({ nextUp: await getShowNextUp(userId, ratingKey) });
  } catch (err) {
    console.error("Show next-up error:", err);
    res.status(502).json({ error: "Failed to resolve next episode" });
  }
});

/** Cap on a batch progress lookup — comfortably past the longest season. */
const MAX_BATCH_KEYS = 200;

/**
 * GET /api/history/progress?keys=1,2,3
 * Saved progress for several items, keyed by rating key. Items never played are
 * absent rather than null. Lets an episode list mark itself up in one request.
 */
router.get("/progress", (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const raw = typeof req.query.keys === "string" ? req.query.keys : "";
  const keys = raw.split(",").map((k) => k.trim()).filter(Boolean);
  if (keys.length === 0) {
    res.json({ entries: {} });
    return;
  }
  if (keys.length > MAX_BATCH_KEYS) {
    res.status(400).json({ error: "Too many rating keys" });
    return;
  }
  if (!keys.every((k) => RATING_KEY_RE.test(k))) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }

  res.json({ entries: getProgressMany(userId, keys) });
});

/**
 * GET /api/history/progress/:ratingKey
 * Saved progress for one item, or null if the caller has never played it.
 */
router.get("/progress/:ratingKey", (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const ratingKey = req.params.ratingKey as string;
  if (!RATING_KEY_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  res.json({ progress: getProgress(userId, ratingKey) });
});

/**
 * DELETE /api/history/entry/:ratingKey
 * Forget one item. Nested under /entry so it can't collide with /continue.
 */
router.delete("/entry/:ratingKey", async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const ratingKey = req.params.ratingKey as string;
  if (!RATING_KEY_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  try {
    const result = await removePlexHistoryEntry(userId, ratingKey);
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error("History removal error:", err);
    res.status(502).json({ error: err instanceof Error ? err.message : "Failed to remove watch history" });
  }
});

/** What was typed into the History tab's search, or none. */
const searchOf = (raw: unknown) => (typeof raw === "string" ? raw.trim().slice(0, 200) : "");

/**
 * GET /api/history?limit=100&offset=0&q=dark
 * Full history for the caller, most recent first; with `q`, the titles and shows that have it.
 */
router.get("/", (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const limit = parseLimit(req.query.limit, 100, 200);
  const rawOffset = typeof req.query.offset === "string" ? parseInt(req.query.offset, 10) : 0;
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  res.json(getHistory(userId, limit, offset, searchOf(req.query.q)));
});

/**
 * DELETE /api/history?q=dark
 * Clear the caller's history entirely; with `q`, only what GET finds for it.
 */
router.delete("/", async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  try {
    const result = await clearPlexHistory(userId, searchOf(req.query.q));
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error("History clear error:", err);
    res.status(502).json({ error: err instanceof Error ? err.message : "Failed to clear watch history" });
  }
});

export default router;
