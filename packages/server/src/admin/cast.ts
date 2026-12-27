/**
 * The dashboard's Cast page: who was recognized in each title looked at
 * (services/cast), and the place to put a wrong or missing name right.
 */
import fs from "node:fs";
import type { Express, Request, RequestHandler, Response } from "express";
import sharp from "sharp";
import { madePreview } from "../services/ffmpeg/previews.js";
import { plexFetch } from "../services/plex.js";
import { castOn, castScanner } from "../services/cast/scanner.js";
import { Pictures } from "../services/cast/pictures.js";
import type { KeptScan, TitleRow } from "../services/cast/store.js";

const PAGE = 40;
/** A face as it is shown, square. */
const FACE_PX = 144;
/** How much more than the face is shown: hair and collar tell people apart as well. */
const AROUND = 1.7;

const whole = (v: unknown): number | null => (typeof v === "string" && /^\d{1,12}$/.test(v) ? Number(v) : null);

export interface CastTitle { partId: number; ratingKey: string; showKey: string | null; title: string; at: number; named: number; credited: number; unnamed: number }
export interface CastFace { index: number; person: number | null; shown: boolean; sure: number; pictures: number; byHand: boolean; samples: number; from: number | null }

const summary = ({ scan, ...t }: TitleRow & { scan: KeptScan }): CastTitle => ({
  partId: t.partId, ratingKey: t.ratingKey, showKey: t.showKey, title: t.title, at: t.at,
  named: new Set(scan.found.filter((f) => f.shown).map((f) => f.person)).size, credited: scan.members.length,
  unnamed: scan.found.filter((f) => !f.shown && !f.byHand).length,
});

/** One face out of the title's own preview thumbnails: nothing of them is kept here. */
async function faceOf(row: TitleRow & { scan: KeptScan }, index: number, sample: number): Promise<Buffer | null> {
  const at = row.scan.found[index]?.samples[sample];
  if (!at) return null;
  const { stepS, every } = row.scan;
  const res = await plexFetch(`/library/parts/${row.partId}/indexes/sd/${Math.round(at.picture * stepS * 1000)}`);
  let jpeg: Buffer | null = null;
  if (res.ok) jpeg = Buffer.from(await res.arrayBuffer());
  else {
    res.body?.cancel().catch(() => {});
    const made = madePreview(row.partId, row.size) ?? madePreview(row.partId, null);
    if (made) jpeg = Pictures.read(await fs.promises.readFile(made.file))?.jpeg(at.picture * every) ?? null;
  }
  if (!jpeg?.length) return null;
  const { width = 0, height = 0 } = await sharp(jpeg).metadata();
  const [x, y, w, h] = [at.box[0] * width, at.box[1] * height, at.box[2] * width, at.box[3] * height];
  const side = Math.max(16, Math.min(width, height, Math.round(Math.max(w, h) * AROUND)));
  const left = Math.round(Math.min(Math.max(0, x + w / 2 - side / 2), width - side));
  const top = Math.round(Math.min(Math.max(0, y + h / 2 - side / 2), height - side));
  return sharp(jpeg).extract({ left, top, width: side, height: side }).resize(FACE_PX, FACE_PX, { kernel: "cubic" }).jpeg({ quality: 86 }).toBuffer();
}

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
      ...summary(row), pictures: row.scan.pictures, tookMs: row.scan.tookMs,
      members: row.scan.members.map(({ name, role }) => ({ name, role })),
      found: row.scan.found.map((f, index): CastFace => ({
        index, person: f.person, shown: f.shown, sure: f.sure, pictures: f.pictures, byHand: !!f.byHand, samples: f.samples.length, from: f.spans[0]?.[0] ?? null,
      })),
    });
  });

  app.get("/api/cast/:part/face/:index/:sample", admin, async (req: Request, res: Response) => {
    const row = castScanner().store.row(whole(req.params.part) ?? -1);
    const face = row ? await faceOf(row, whole(req.params.index) ?? -1, whole(req.params.sample) ?? -1).catch(() => null) : null;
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
