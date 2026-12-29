/**
 * The dashboard's Cast page: who was recognized in each title looked at
 * (services/cast), and the place to put a wrong or missing name right.
 */
import type { Express, Request, RequestHandler, Response } from "express";
import { castOn, castScanner } from "../services/cast/scanner.js";
import type { KeptScan, TitleRow } from "../services/cast/store.js";

const PAGE = 40;

/** Whether there is anything for a Cast page: the feature is on, or titles were scanned while it was. */
export const castShown = (): boolean => castOn() || castScanner().store.count() > 0;

const whole = (v: unknown): number | null => (typeof v === "string" && /^\d{1,12}$/.test(v) ? Number(v) : null);

export interface CastTitle { partId: number; ratingKey: string; showKey: string | null; title: string; at: number; named: number; credited: number; unnamed: number; /** Its characters are what is recognized. */ anime?: true }
export interface CastFace { index: number; person: number | null; shown: boolean; sure: number; seconds: number; byHand: boolean; samples: number; from: number | null; /** Known from what the subtitles say alone: there is no face to put right. */ heard?: true }

const summary = ({ scan, ...t }: TitleRow & { scan: KeptScan }): CastTitle => ({
  partId: t.partId, ratingKey: t.ratingKey, showKey: t.showKey, title: t.title, at: t.at,
  named: new Set(scan.found.filter((f) => f.shown).map((f) => f.person)).size, credited: scan.members.length,
  unnamed: scan.found.filter((f) => !f.shown && !f.byHand && f.samples > 0).length, ...(scan.drawn ? { anime: true as const } : {}),
});

export function castPages(app: Express, admin: RequestHandler): void {
  app.get("/api/cast", admin, (req: Request, res: Response) => {
    const { store } = castScanner();
    const q = String(req.query.q ?? "").trim().slice(0, 200);
    const offset = whole(req.query.offset) ?? 0;
    res.json({ on: castOn(), now: castScanner().now(), total: store.count(q), titles: store.titles({ q, limit: PAGE, offset }).map(summary) });
  });

  app.get("/api/cast/:part", admin, (req: Request, res: Response) => {
    const row = castScanner().store.row(whole(req.params.part) ?? -1);
    if (!row) {
      res.status(404).json({ error: "This title has not been scanned" });
      return;
    }
    res.json({
      ...summary(row), source: row.scan.source, pictures: row.scan.pictures, tookMs: row.scan.tookMs,
      members: row.scan.members.map(({ name, role }) => ({ name, role })),
      found: row.scan.found.map((f, index): CastFace => ({
        index, person: f.person, shown: f.shown, sure: f.sure, seconds: f.seconds, byHand: !!f.byHand, samples: f.samples, from: f.spans[0]?.[0] ?? null, ...(f.vector ? {} : { heard: true as const }),
      })),
    });
  });

  app.get("/api/cast/:part/face/:index/:sample", admin, (req: Request, res: Response) => {
    const face = castScanner().store.face(whole(req.params.part) ?? -1, whole(req.params.index) ?? -1, whole(req.params.sample) ?? -1);
    if (!face) {
      res.status(404).json({ error: "Picture not found" });
      return;
    }
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(face);
  });

  /** `name`: who this face is; null: nobody in the cast. */
  app.post("/api/cast/:part/fix", admin, (req: Request, res: Response) => {
    const { index, name } = (req.body ?? {}) as { index?: unknown; name?: unknown };
    if (!Number.isInteger(index) || (name !== null && typeof name !== "string")) {
      res.status(400).json({ error: "Choose a face and a name" });
      return;
    }
    const part = whole(req.params.part) ?? -1;
    if (!castScanner().fix(part, index as number, name as string | null)) {
      res.status(404).json({ error: "This face or name is no longer there. Reload the page." });
      return;
    }
    console.log(`[Admin] cast corrected partId=${part}`);
    res.json({ ok: true });
  });

  app.post("/api/cast/:part/again", admin, (req: Request, res: Response) => {
    castScanner().again(whole(req.params.part) ?? -1);
    res.json({ ok: true });
  });
}
