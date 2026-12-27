import { Router, type Request, type Response } from "express";
import { getSessionUserId } from "../middleware/auth.js";
import { castOn, castScanner } from "../services/cast/scanner.js";

/** "Cast in this scene" (services/cast): who is on screen, for the title a player has. */
const router = Router();
const KEY = /^\d{1,12}$/;
const whoAsks = (req: Request) => getSessionUserId(req.headers.authorization?.replace(/^Bearer /, "") ?? "") ?? req.ip ?? "";

/** A photo, by way of this server: Discord lets the page load nothing else. */
const thumbOf = (thumb: string | null) =>
  !thumb ? null : thumb.startsWith("http") ? `/api/plex/thumb/photo/:/transcode?url=${encodeURIComponent(thumb)}` : `/api/plex/thumb${thumb}`;

/** GET /api/cast: whether the feature is on, for the viewer's own setting of it. */
router.get("/", (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ on: castOn() });
});

/**
 * GET /api/cast/:ratingKey?part=&at=&since=
 *
 * Asked by a player for the title it is playing, with where it is (`at`,
 * seconds): the first time, that starts the scan there. While it is under way
 * every answer has what is known so far and `covered`, the stretches it is
 * known for; with `since`, the `sig` of the last answer, only the progress
 * where nothing changed. `ahead=1`: the episode after this one, looked at when
 * nobody's own title needs it.
 */
router.get("/:ratingKey", async (req: Request, res: Response) => {
  const ratingKey = req.params.ratingKey as string;
  const part = typeof req.query.part === "string" && KEY.test(req.query.part) ? Number(req.query.part) : null;
  const at = Number(req.query.at);
  res.setHeader("Cache-Control", "no-store");
  if (!KEY.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  try {
    const answer = await castScanner().answer({
      ratingKey, partId: part, viewer: whoAsks(req),
      ...(req.query.ahead !== "1" && typeof req.query.at === "string" && Number.isFinite(at) && at >= 0 ? { at } : {}),
      ...(typeof req.query.since === "string" ? { since: req.query.since } : {}),
    });
    if (!answer) {
      res.json({ on: false });
      return;
    }
    res.json(answer.data ? { ...answer, data: { ...answer.data, people: answer.data.people.map((p) => ({ ...p, thumb: thumbOf(p.thumb) })) } } : answer);
  } catch (err) {
    console.error("[Cast] could not answer:", err);
    res.status(500).json({ error: "The cast is not available right now" });
  }
});

/** POST /api/cast/:ratingKey/prepare: somebody is on its page. Answered at once; it goes on by itself. */
router.post("/:ratingKey/prepare", (req: Request, res: Response) => {
  const ratingKey = req.params.ratingKey as string;
  if (KEY.test(ratingKey) && castOn()) void castScanner().prepare(ratingKey, whoAsks(req));
  res.status(204).end();
});

export default router;
