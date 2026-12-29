/**
 * The process that looks at pictures (scanner.ts starts it): its own, at a low
 * priority, so that neither a busy processor nor a fault in the native code
 * reaches the server the room is streaming from. It is handed pictures, or
 * told where the film is, and hands back who is in them; it keeps nothing.
 */
import os from "node:os";
import { deserialize, serialize } from "node:v8";
import type { DrawnFinder, DrawnModels } from "./drawn-faces.js";
import type { Face, FaceFinder, FaceModels, Pixels } from "./faces.js";
import { PER_S, readFilm, type Film } from "./film.js";
import type { HeadFinder } from "./heads.js";
import type { PlaceFinder } from "./places.js";
import { isOn } from "./same-head.js";
import type { PhotoFace } from "./store.js";
import type { SharpConstructor } from "sharp";
import { linesOf } from "./subs.js";
import { alike, lookOf } from "./timeline.js";
import { LEAST_QUALITY, MOST_ASIDE, SAME_SHOT, TitleScan, type Fix, type Looked, type ScanResult, type Who } from "./title-scan.js";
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
/** Where a shot is, its second picture says, and after that every third. */
const PLACE_FROM = 1;
const PLACE_EVERY = 3;
/** Heads are looked for in every other picture of a shot, and how one looks is noted once in so many seconds. */
const HEADS_EVERY = 2;
const MOST_HEADS = 10;
const HEAD_LOOK_S = 2;
const SAME_HEAD = 0.4;
/** With as much of what is around it as a fifth of its size on every side, and this wide and high. */
const HEAD_AROUND = 1.4;
const HEAD_PX = 224;
/** Of the drawn heads in one picture, the largest: each takes a quarter of a second to look at. */
const MOST_DRAWN = 6;
/** The head around a face where none was found, or looked for, in widths and heights of the face. */
const HEAD_OF_FACE = { wide: 1.3, high: 1.4, above: 0.3 };

export type ToWorker =
  | { kind: "open"; models: FaceModels; threads: number }
  | { kind: "photos"; id: number; photos: Array<{ url: string; bytes: Uint8Array }> }
  /** Pictures of characters, looked at with `models`. */
  | { kind: "drawings"; id: number; models: DrawnModels; threads: number; drawings: Array<{ url: string; bytes: Uint8Array }> }
  /** `had`: what was kept of it the last time (save), to go on from. */
  | { kind: "title"; key: string; who: Who; models: DrawnModels | null; threads: number; fixes: Fix[]; stepS: number; endS: number; had: Uint8Array | null }
  | { kind: "cast"; key: string; who: Who; fixes: Fix[] }
  | { kind: "previews"; key: string; pictures: Array<{ n: number; bytes: Uint8Array }>; sort: boolean; done: boolean }
  | { kind: "film"; key: string; film: Film; fromS: number; lengthS: number; sort: boolean }
  | { kind: "save"; key: string }
  | { kind: "forget"; key: string };
export type FromWorker =
  | { kind: "ready" }
  | { kind: "failed"; why: string }
  | { kind: "photos"; id: number; faces: Array<{ url: string; face: PhotoFace | null }> }
  | { kind: "drawings"; id: number; looks: Array<{ url: string; looks: Float32Array[] }> }
  /** That much is done, or `why` not. `result` when who is who was worked out again. */
  | { kind: "looked"; key: string; ms: number; pictures: number; why: string | null; result: ScanResult | null }
  | { kind: "saved"; key: string; bytes: Uint8Array | null };

interface Title {
  scan: TitleScan; workedMs: number; sortedMs: number; shown: Array<{ at: number; box: Box; quality: number }>;
  /** Heads looked at a moment ago; of a drawn one, what it looks like. */
  heads: Array<{ at: number; box: Box; look?: Float32Array }>;
  drawn: boolean;
}

let finder: FaceFinder | null = null;
let places: PlaceFinder | null = null;
let heads: HeadFinder | null = null;
let drawn: Promise<DrawnFinder> | null = null;
let lib: { lit: typeof import("./faces.js").lit; pixelsOf: typeof import("./faces.js").pixelsOf; cutOut: typeof import("./faces.js").cutOut; sharp: SharpConstructor } | null = null;
const titles = new Map<string, Title>();
const send = (message: FromWorker) => { process.send?.(message); };

async function open(m: Extract<ToWorker, { kind: "open" }>): Promise<void> {
  try {
    const { FaceFinder, lit, pixelsOf, cutOut } = await import("./faces.js");
    const { default: sharp } = await import("sharp");
    sharp.concurrency(1);
    lib = { lit, pixelsOf, cutOut, sharp };
    finder = await FaceFinder.open(m.models, m.threads);
    if (m.models.places) places = await (await import("./places.js")).PlaceFinder.open(m.models.places, m.threads);
    if (m.models.places && m.models.heads) heads = await (await import("./heads.js")).HeadFinder.open(m.models.heads, m.threads);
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

/** The models for anime, once there is some. */
const drawnFinder = (models: DrawnModels, threads: number): Promise<DrawnFinder> =>
  (drawn ??= import("./drawn-faces.js").then((m) => m.DrawnFinder.open(models, threads)).catch((err: unknown) => { drawn = null; throw err; }));

/** What a picture of a character looks like: all of it, and the largest head in it. One that can't be read has nothing. */
async function looksOf(bytes: Uint8Array, finder: DrawnFinder): Promise<Float32Array[]> {
  try {
    const { data, info } = await lib!.sharp(bytes, { failOn: "none" }).flatten({ background: "#ffffff" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) return [];
    const picture: Pixels = { data, width: info.width, height: info.height };
    const head = (await finder.headsOf(picture)).sort((a, b) => b[2] * b[3] - a[2] * a[3])[0];
    return [await finder.lookOf(picture, null), ...(head ? [await finder.lookOf(picture, head)] : [])];
  } catch {
    return [];
  }
}

/** The drawn heads in a picture, for faces: one followed from the picture before isn't looked at again for a while. */
async function drawnIn(title: Title, looked: Looked, at: number, picture: Pixels): Promise<void> {
  const finder = await drawn!;
  const found = (await finder.headsOf(picture)).sort((a, b) => b[2] * b[3] - a[2] * a[3]).slice(0, MOST_DRAWN);
  title.heads = title.heads.filter((h) => Math.abs(at - h.at) < HEAD_LOOK_S);
  for (const box of found) {
    const had = title.heads.map((h) => ({ h, place: shared(h.box, box) })).filter(({ h, place }) => h.look && place > SAME_HEAD).sort((a, b) => b.place - a.place)[0]?.h;
    const vector = had?.look ?? await finder.lookOf(picture, box);
    if (!had) title.heads.push({ at, box, look: vector });
    else had.box = box;
    const face: Face = { box: { x: box[0], y: box[1], w: box[2], h: box[3] }, vector, quality: 1, aside: 0 };
    looked.faces.push({ face, jpeg: await shown(title, face, picture, at) });
  }
}

/**
 * Who is in a picture. A dark one is searched as if the lights were on, and its
 * faces read as they are. Handed back with the picture as it was searched.
 */
async function look(title: Title, picture: Pixels, at: number): Promise<{ looked: Looked; lit: Pixels }> {
  const bright = lib!.lit(picture);
  const plain = lookOf(picture);
  const looks = { look: plain, lit: bright ? lookOf(bright) : plain };
  const lit = bright ?? picture;
  if (title.drawn) return { lit, looked: { ...looks, faces: [] } };
  const faces = (await finder!.facesOf(lit, MOST_FACES, picture)).filter((f) => f.quality >= LEAST_QUALITY && f.aside <= MOST_ASIDE);
  return { lit, looked: { ...looks, faces: await Promise.all(faces.map(async (face) => ({ face, jpeg: await shown(title, face, picture, at) }))) } };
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

/**
 * The heads in a picture, and what those look like that weren't looked at a
 * moment ago. Found in the lit picture and looked at as they are: a dark scene
 * is as dark on all of them. `search`: also those without a face.
 */
async function headsIn(title: Title, looked: Looked, at: number, picture: Pixels, lit: Pixels, search: boolean): Promise<void> {
  if (!places) return;
  const found: Box[] = search && heads ? (await heads.headsOf(lit, MOST_HEADS)).map((h) => h.box) : [];
  for (const { face: { box: { x, y, w, h } } } of looked.faces) {
    if (found.length >= MOST_HEADS || found.some((b) => isOn([x, y, w, h], b))) continue;
    found.push([x - (w * (HEAD_OF_FACE.wide - 1)) / 2, y - h * HEAD_OF_FACE.above, w * HEAD_OF_FACE.wide, h * HEAD_OF_FACE.high]);
  }
  title.heads = title.heads.filter((h) => Math.abs(at - h.at) < HEAD_LOOK_S);
  looked.heads = [];
  for (const box of found) {
    const had = title.heads.some((h) => shared(h.box, box) > SAME_HEAD);
    if (!had) title.heads.push({ at, box });
    looked.heads.push({ box, look: had ? null : await headLook(picture, box) });
  }
}

async function headLook(picture: Pixels, [x, y, w, h]: Box): Promise<Int8Array> {
  const side = Math.max(w * picture.width, h * picture.height) * HEAD_AROUND;
  return places!.placeOf(await lib!.cutOut(picture, { left: (x + w / 2) * picture.width - side / 2, top: (y + h / 2) * picture.height - side / 2, width: side, height: side }, HEAD_PX, HEAD_PX));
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
      const picture = await lib!.pixelsOf(p.bytes, PREVIEW_WIDTH);
      if (!picture) { title.scan.addPreview(p.n, { faces: [], look: null, lit: null }); continue; }
      const { looked, lit } = await look(title, picture, at);
      if (title.drawn) await drawnIn(title, looked, at, picture);
      else await headsIn(title, looked, at, picture, lit, false);
      title.scan.addPreview(p.n, looked);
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
      /** The picture before, kept back until it is known whether its shot goes on, and how far into the shot it is. */
      let last: { n: number; looked: Looked; picture: Pixels; lit: Pixels; into: number } | null = null;
      const add = async (ends: boolean) => {
        if (!last) return;
        const { n, looked, picture, lit, into } = last;
        // A shot of a single picture has no second one.
        const only = ends && into < PLACE_FROM;
        if (places && (into % PLACE_EVERY === PLACE_FROM || only)) looked.place = await places.placeOf(lit);
        if (into % HEADS_EVERY === PLACE_FROM || only) {
          // Another shot: nothing in it was looked at before.
          if (into <= PLACE_FROM) title.heads = [];
          if (title.drawn) await drawnIn(title, looked, m.fromS + n / PER_S, picture);
          else await headsIn(title, looked, m.fromS + n / PER_S, picture, lit, true);
        }
        title.scan.addFilm(m.fromS, n, looked);
      };
      const read = await readFilm(m.film, m.fromS, m.lengthS, async (picture, n) => {
        const { looked, lit }: { looked: Looked; lit: Pixels } = await look(title, picture, m.fromS + n / PER_S);
        const goesOn = !!last?.looked.lit && alike(last.looked.lit, looked.lit!) >= SAME_SHOT;
        await add(!goesOn);
        last = { n, looked, picture, lit, into: goesOn ? last!.into + 1 : 0 };
      });
      await add(true);
      pictures = read.count;
      title.scan.addSaid(m.fromS, linesOf(read.subtitles));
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
  } else if (m.kind === "drawings") {
    const looks: Array<{ url: string; looks: Float32Array[] }> = [];
    for (const d of m.drawings) looks.push({ url: d.url, looks: await looksOf(d.bytes, await drawnFinder(m.models, m.threads)) });
    send({ kind: "drawings", id: m.id, looks });
  } else if (m.kind === "title") {
    if (m.models) await drawnFinder(m.models, m.threads);
    const scan = new TitleScan(m);
    if (m.had) scan.load(deserialize(m.had));
    titles.set(m.key, { scan, workedMs: 0, sortedMs: 0, shown: [], heads: [], drawn: !!m.who.drawn });
  } else if (m.kind === "cast") titles.get(m.key)?.scan.recast(m.who, m.fixes);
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
  if (m.kind === "photos" || m.kind === "drawings") photosLast = photosLast.then(() => handle(m)).catch(stop);
  else last = last.then(() => handle(m)).catch(stop);
});
// The server is gone: nobody is left to look for.
process.on("disconnect", () => process.exit(0));
