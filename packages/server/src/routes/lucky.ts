import { Router, type Request, type Response } from "express";
import { getSessionUserId } from "../middleware/auth.js";
import { luckyNow, pickLucky } from "../services/lucky.js";
import { mapItem, type PlexMetadataItem } from "./plex.js";

const router = Router();

/** GET /api/lucky: whether the search has an "I'm Feeling Lucky" button. */
router.get("/", (_req: Request, res: Response) => {
  res.json({ on: luckyNow() !== null });
});

/** POST /api/lucky: a title for it to play, and where to start for whoever asks. */
router.post("/", async (req: Request, res: Response) => {
  const userId = getSessionUserId(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
  const now = luckyNow();
  if (!userId) {
    res.status(403).json({ error: "Session has no verified identity" });
    return;
  }
  if (!now) {
    res.status(404).json({ code: "lucky-off", error: "This feature has been turned off." });
    return;
  }
  try {
    const pick = await pickLucky<PlexMetadataItem>(userId, now);
    if (!pick) {
      console.warn(`[Lucky] nothing to play from=${now.from} listed=${now.keys.length}`);
      res.status(404).json({ code: "lucky-nothing", error: "No title is available to play. Please try again later." });
      return;
    }
    console.log(`[Lucky] user=${userId} from=${now.from} ratingKey=${pick.item.ratingKey} type=${pick.item.type} startS=${Math.round(pick.positionMs / 1000)}`);
    res.json({ item: mapItem(pick.item), positionMs: pick.positionMs });
  } catch (err) {
    console.error("[Lucky] failed:", err);
    res.status(502).json({ code: "lucky-failed", error: "A title could not be chosen. Please try again." });
  }
});

export default router;
