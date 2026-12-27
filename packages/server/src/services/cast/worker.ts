/**
 * The process that looks at pictures (scanner.ts starts it): its own, at a low
 * priority, so that neither a busy processor nor a fault in the native code
 * reaches the server the room is streaming from. It is handed pictures, or
 * told where the film is, and hands back who is in them; it keeps nothing.
 */
import os from "node:os";
import { deserialize, serialize } from "node:v8";
import type { Face, FaceFinder, FaceModels, Pixels } from "./faces.js";
import { PER_S, readFilm, type Film } from "./film.js";
import type { Portrait } from "./grouping.js";
import type { PhotoFace } from "./store.js";
import type { SharpConstructor } from "sharp";
import { alike, lookOf } from "./timeline.js";
import { LEAST_QUALITY, MOST_ASIDE, SAME_SHOT, TitleScan, type Fix, type Looked, type ScanResult } from "./title-scan.js";
import { shared, type Box } from "./tracks.js";

/** How wide previews are looked at: twice their own width, for the small faces in them. */
const PREVIEW_WIDTH = 640;
const PHOTO_WIDTH = 320;
/** In a crowd, the largest and clearest. */
const MOST_FACES = 10;
/** At most this share of the time goes into working out who is who again while a title is still being read. */
const SORTING_SHARE = 0.2;
/** A face kept for the dashboard: clear enough, square, and another of the same one only after a while. */
const WORTH_SHOWING = 0.25;
const SHOWN_PX = 144;
const AROUND = 1.7;
const SHOWN_EVERY_S = 4;

export type ToWorker =
  | { kind: "open"; models: FaceModels; threads: number }
  | { kind: "photos"; id: number; photos: Array<{ url: string; bytes: Uint8Array }> }
  /** `had`: what was kept of it the last time (save), to go on from. */
  | { kind: "title"; key: string; cast: Portrait[]; fixes: Fix[]; stepS: number; endS: number; had: Uint8Array | null }
  | { kind: "cast"; key: string; cast: Portrait[]; fixes: Fix[] }
  | { kind: "previews"; key: string; pictures: Array<{ n: number; bytes: Uint8Array }>; sort: boolean; done: boolean }
  | { kind: "film"; key: string; film: Film; fromS: number; lengthS: number; sort: boolean }
  | { kind: "save"; key: string }
  | { kind: "forget"; key: string };
export type FromWorker =
  | { kind: "ready" }
  | { kind: "failed"; why: string }
  | { kind: "photos"; id: number; faces: Array<{ url: string; face: PhotoFace | null }> }
  /** That much is done, or `why` not. `result` when who is who was worked out again. */
  | { kind: "looked"; key: string; ms: number; pictures: number; why: string | null; result: ScanResult | null }
  | { kind: "saved"; key: string; bytes: Uint8Array | null };

interface Title { scan: TitleScan; workedMs: number; sortedMs: number; shown: Array<{ at: number; box: Box; quality: number }> }

let finder: FaceFinder | null = null;
let lib: { lit: typeof import("./faces.js").lit; pixelsOf: typeof import("./faces.js").pixelsOf; sharp: SharpConstructor } | null = null;
const titles = new Map<string, Title>();
const send = (message: FromWorker) => { process.send?.(message); };

async function open(m: Extract<ToWorker, { kind: "open" }>): Promise<void> {
  try {
    const { FaceFinder, lit, pixelsOf } = await import("./faces.js");
    const { default: sharp } = await import("sharp");
    sharp.concurrency(1);
    lib = { lit, pixelsOf, sharp };
    finder = await FaceFinder.open(m.models, m.threads);
    send({ kind: "ready" });
  } catch (err) {
    send({ kind: "failed", why: err instanceof Error ? err.message : String(err) });
  }
}

/** The face a photo is of: the largest in it. One that can't be read has none. */
async function faceOf(bytes: Uint8Array): Promise<PhotoFace | null> {
  try {
    const faces = await finder!.facesIn(bytes, PHOTO_WIDTH, 3);
    const face = faces?.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
    return face ? { vector: face.vector, aside: face.aside } : null;
  } catch {
    return null;
  }
}

/**
 * Who is in a picture. A dark one is searched as if the lights were on, and its
 * faces read as they are. `before` is the picture half a second earlier: while
 * a shot goes on nobody is looked for in every other one, which is half the
 * work and names no fewer people.
 */
async function look(title: Title, picture: Pixels | null, at: number, before: Looked | null = null): Promise<Looked> {
  if (!picture) return { faces: [], look: null, lit: null };
  const bright = lib!.lit(picture);
  const plain = lookOf(picture);
  const looks = { look: plain, lit: bright ? lookOf(bright) : plain };
  if (before?.lit && alike(before.lit, looks.lit) >= SAME_SHOT) return { ...looks, faces: before.faces.map((f) => ({ ...f, jpeg: null })), asBefore: true };
  const faces = await finder!.facesOf(bright ?? picture, MOST_FACES, picture);
  return {
    ...looks,
    faces: await Promise.all(faces.filter((f) => f.quality >= LEAST_QUALITY && f.aside <= MOST_ASIDE).map(async (face) => ({ face, jpeg: await shown(title, face, picture, at) }))),
  };
}

/** A small picture of the face for the dashboard, unless there is one of it as good from the last few seconds. */
async function shown(title: Title, { box, quality }: Face, { data, width, height }: Pixels, at: number): Promise<Uint8Array | null> {
  if (quality < WORTH_SHOWING) return null;
  const place: Box = [box.x, box.y, box.w, box.h];
  title.shown = title.shown.filter((s) => Math.abs(at - s.at) < SHOWN_EVERY_S);
  if (title.shown.some((s) => s.quality >= quality * 0.8 && shared(s.box, place) > 0.2)) return null;
  title.shown.push({ at, box: place, quality });
  const side = Math.max(16, Math.min(width, height, Math.round(Math.max(box.w * width, box.h * height) * AROUND)));
  const left = Math.round(Math.min(Math.max(0, (box.x + box.w / 2) * width - side / 2), width - side));
  const top = Math.round(Math.min(Math.max(0, (box.y + box.h / 2) * height - side / 2), height - side));
  const cut = Buffer.allocUnsafe(side * side * 3);
  for (let y = 0; y < side; y += 1) cut.set(data.subarray(((top + y) * width + left) * 3, ((top + y) * width + left + side) * 3), y * side * 3);
  return lib!.sharp(cut, { raw: { width: side, height: side, channels: 3 } }).resize(SHOWN_PX, SHOWN_PX, { kernel: "cubic" }).jpeg({ quality: 80 }).toBuffer().catch(() => null);
}

/** Who is who again, unless that was done not long ago and nobody is waiting for it. */
function sorted(title: Title, workedMs: number, how: { sort: boolean; done: boolean }): ScanResult | null {
  title.workedMs += workedMs;
  if (!how.done && !how.sort && title.sortedMs > title.workedMs * SORTING_SHARE) return null;
  const from = performance.now();
  const result = title.scan.result(how.done);
  title.sortedMs += performance.now() - from;
  return result;
}

async function previews(m: Extract<ToWorker, { kind: "previews" }>): Promise<void> {
  const title = titles.get(m.key);
  const from = performance.now();
  if (title) {
    for (const p of m.pictures) {
      // One that can't be read is looked at all the same: nobody is in it.
      const at = p.n * title.scan.step;
      title.scan.addPreview(p.n, await look(title, await lib!.pixelsOf(p.bytes, PREVIEW_WIDTH), at));
    }
  }
  const result = title ? sorted(title, performance.now() - from, m) : null;
  if (m.done) titles.delete(m.key);
  send({ kind: "looked", key: m.key, ms: performance.now() - from, pictures: m.pictures.length, why: null, result });
}

async function film(m: Extract<ToWorker, { kind: "film" }>): Promise<void> {
  const title = titles.get(m.key);
  const from = performance.now();
  let pictures = 0;
  let why: string | null = null;
  if (title) {
    try {
      let before: Looked | null = null;
      pictures = await readFilm(m.film, m.fromS, m.lengthS, async (picture, n) => {
        const now: Looked = await look(title, picture, m.fromS + n / PER_S, before);
        title.scan.addFilm(m.fromS, n, now);
        before = now.asBefore ? null : now;
      });
      title.scan.filmed(m.fromS, m.fromS + m.lengthS);
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
    }
  }
  const result = title && !why ? sorted(title, performance.now() - from, { sort: m.sort, done: false }) : null;
  send({ kind: "looked", key: m.key, ms: performance.now() - from, pictures, why, result });
}

async function handle(m: ToWorker): Promise<void> {
  if (m.kind === "open") await open(m);
  else if (m.kind === "photos") {
    const faces: Array<{ url: string; face: PhotoFace | null }> = [];
    for (const p of m.photos) faces.push({ url: p.url, face: await faceOf(p.bytes) });
    send({ kind: "photos", id: m.id, faces });
  } else if (m.kind === "title") {
    const scan = new TitleScan(m);
    if (m.had) scan.load(deserialize(m.had));
    titles.set(m.key, { scan, workedMs: 0, sortedMs: 0, shown: [] });
  } else if (m.kind === "cast") titles.get(m.key)?.scan.recast(m.cast, m.fixes);
  else if (m.kind === "previews") await previews(m);
  else if (m.kind === "film") await film(m);
  else if (m.kind === "save") {
    const scan = titles.get(m.key)?.scan;
    send({ kind: "saved", key: m.key, bytes: scan ? serialize(scan.save()) : null });
  } else titles.delete(m.key);
}

// Behind the server and whatever else runs here. Not on Windows, where anything
// but the normal priority means the slow cores alone, at a fifth of the speed.
if (process.platform !== "win32") {
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* as it is, then */ }
}
// One thing at a time, in the order asked; but photos, without which nobody has
// a name, in between the pictures of a stretch and not after it.
let last: Promise<void> = Promise.resolve();
let photosLast: Promise<void> = Promise.resolve();
const stop = (err: unknown) => {
  // Its state can't be trusted after that: the server starts another.
  console.error("[Cast] the scan's process stopped:", err);
  process.exit(1);
};
process.on("message", (m: ToWorker) => {
  if (m.kind === "photos") photosLast = photosLast.then(() => handle(m)).catch(stop);
  else last = last.then(() => handle(m)).catch(stop);
});
// The server is gone: nobody is left to look for.
process.on("disconnect", () => process.exit(0));
