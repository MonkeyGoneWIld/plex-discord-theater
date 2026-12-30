/**
 * The process that looks at pictures (scanner.ts starts it): its own, at a low
 * priority, so that neither a busy processor nor a fault in the native code
 * reaches the server the room is streaming from. It is handed pictures, or
 * told where the film is, and hands back who is in them; it keeps nothing.
 */
import os from "node:os";
import { deserialize, serialize } from "node:v8";
import type { DrawnModels } from "./drawn-faces.js";
import type { Face, FaceModels, Pixels } from "./faces.js";
import { PER_S, readFilm, type Film } from "./film.js";
import { Lane, Room } from "./lane.js";
import type { PhotoFace } from "./store.js";
import type { SharpConstructor } from "sharp";
import { linesOf } from "./subs.js";
import { alike, lookOf } from "./timeline.js";
import { SAME_SHOT, TitleScan, type Fix, type Looked, type ScanResult, type Who } from "./title-scan.js";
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
/** Heads are looked for in every other picture of a shot. */
const HEADS_EVERY = 2;
/** So many pictures are on their way through the lanes at once: enough for both to be busy, and for ffmpeg to be ahead of them. */
const AT_ONCE = 4;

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
  drawn: boolean;
}

let faces: Lane | null = null;
/** Without the model for places nobody is told by their head either. */
let rest: Lane | null = null;
let withPlaces = false;
let withDrawn: Promise<null> | null = null;
let lib: { lit: typeof import("./faces.js").lit; pixelsOf: typeof import("./faces.js").pixelsOf; sharp: SharpConstructor } | null = null;
const room = new Room();
const titles = new Map<string, Title>();
const send = (message: FromWorker) => { process.send?.(message); };

function stop(err: unknown): void {
  // Its state can't be trusted after that: the server starts another.
  console.error("[Cast] the scan's process stopped:", err);
  leave();
}
/** At once: it has nothing to put away, and a thread stopped in the middle of a model takes the process down with a fault of its own. */
function leave(): void { process.kill(process.pid, "SIGKILL"); }

async function open(m: Extract<ToWorker, { kind: "open" }>): Promise<void> {
  try {
    const { lit, pixelsOf } = await import("./faces.js");
    const { default: sharp } = await import("sharp");
    sharp.concurrency(1);
    lib = { lit, pixelsOf, sharp };
    faces = new Lane("faces", stop);
    rest = new Lane("heads", stop);
    withPlaces = m.models.places !== undefined;
    await Promise.all([faces, rest].map((lane) => lane.ask("open", { models: m.models, threads: m.threads })));
    send({ kind: "ready" });
  } catch (err) {
    send({ kind: "failed", why: err instanceof Error ? err.message : String(err) });
  }
}

/** The models for anime, once there is some. Nothing else is looked at meanwhile: they get the threads of both lanes. */
const drawnFinder = (models: DrawnModels, threads: number): Promise<null> =>
  (withDrawn ??= rest!.ask("openDrawn", { models, threads: threads * 2 }).catch((err: unknown) => { withDrawn = null; throw err; }));

/** A picture on its way: what it looks like at a glance, and who is in it once that is known. */
interface OnItsWay { at: number; picture: Pixels; lit: Pixels; looks: Pick<Looked, "look" | "lit">; faces: Promise<Face[]>; into: number }

/** A dark picture is searched as if the lights were on, and its faces read as they are. */
function begin(title: Title, picture: Pixels, at: number): OnItsWay {
  const bright = lib!.lit(picture, room);
  const plain = lookOf(picture);
  const lit = bright ?? picture;
  const found = title.drawn ? Promise.resolve([]) : faces!.ask("faces", { picture, lit, most: MOST_FACES });
  // Heard when its turn comes.
  found.catch(() => {});
  return { at, picture, lit, looks: { look: plain, lit: bright ? lookOf(bright) : plain }, faces: found, into: 0 };
}

/** Where it is, from whichever lane has less to do. */
const placeOf = (picture: Pixels): Promise<Int8Array | null> => (withPlaces ? (rest!.load <= faces!.load ? rest! : faces!).ask("place", { picture }) : Promise.resolve(null));

/** The rest of what there is to see in it. `heads`: all of them, those around the faces, or none this time. */
async function finish(key: string, title: Title, one: OnItsWay, how: { place: boolean; heads: "all" | "faces" | null; first: boolean }): Promise<Looked> {
  const { at, picture, lit } = one;
  const looked: Looked = { ...one.looks, faces: [] };
  const show = (all: readonly Face[]) => Promise.all(all.map(async (face) => ({ face, jpeg: await shown(title, face, picture, at) })));
  if (title.drawn) {
    const [place, heads] = await Promise.all([
      how.place ? placeOf(lit) : null,
      how.heads ? rest!.ask("drawn", { title: key, at, picture, first: how.first }) : [],
    ]);
    if (place) looked.place = place;
    looked.faces = await show(heads.map(({ box: [x, y, w, h], look }) => ({ box: { x, y, w, h }, vector: look, quality: 1, aside: 0 })));
    return looked;
  }
  const place = how.place ? placeOf(lit) : null;
  place?.catch(() => {});
  const seen = await one.faces;
  [looked.faces, looked.heads] = await Promise.all([
    show(seen),
    withPlaces && how.heads ? rest!.ask("heads", { title: key, at, picture: lit, all: how.heads === "all", first: how.first, faces: seen.map(({ box: { x, y, w, h } }): Box => [x, y, w, h]) }) : [],
  ]);
  if (place) looked.place = await place;
  return looked;
}

/** Pictures going through the lanes several at a time, and into the scan one after the other. */
class Line {
  #last: Promise<void> = Promise.resolve();
  readonly #on: Array<Promise<void>> = [];

  /** Waits only while there are many before it. */
  async add(looked: Promise<Looked>, then: (looked: Looked) => void, ...pictures: Pixels[]): Promise<void> {
    const before = this.#last;
    const turn = (async () => { const l = await looked; await before; then(l); room.give(...pictures); })();
    turn.catch(() => {});
    looked.catch(() => {});
    this.#last = turn;
    this.#on.push(turn);
    while (this.#on.length >= AT_ONCE) await this.#on.shift();
  }

  async end(): Promise<void> { await Promise.all(this.#on); }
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
    const line = new Line();
    for (const p of m.pictures) {
      const at = p.n * title.scan.step;
      const read = await lib!.pixelsOf(p.bytes, PREVIEW_WIDTH);
      // One that can't be read is looked at all the same: nobody is in it.
      if (!read) { await line.add(Promise.resolve({ faces: [], look: null, lit: null }), (l) => title.scan.addPreview(p.n, l)); continue; }
      const one = begin(title, room.put(read), at);
      await line.add(finish(m.key, title, one, { place: false, heads: title.drawn ? "all" : "faces", first: false }), (l) => title.scan.addPreview(p.n, l), one.picture, one.lit);
    }
    await line.end();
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
      const line = new Line();
      /** The picture before, kept back until it is known whether its shot goes on. */
      let last: (OnItsWay & { n: number }) | null = null;
      const add = async (ends: boolean) => {
        if (!last) return;
        const { n, into } = last;
        // A shot of a single picture has no second one.
        const only = ends && into < PLACE_FROM;
        const how = { place: into % PLACE_EVERY === PLACE_FROM || only, heads: into % HEADS_EVERY === PLACE_FROM || only ? "all" as const : null, first: into <= PLACE_FROM };
        await line.add(finish(m.key, title, last, how), (l) => title.scan.addFilm(m.fromS, n, l), last.picture, last.lit);
      };
      const read = await readFilm(m.film, m.fromS, m.lengthS, room, async (picture, n) => {
        const one = begin(title, picture, m.fromS + n / PER_S);
        const goesOn = !!last?.looks.lit && alike(last.looks.lit, one.looks.lit!) >= SAME_SHOT;
        await add(!goesOn);
        last = { ...one, n, into: goesOn ? last!.into + 1 : 0 };
      });
      await add(true);
      await line.end();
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
    send({ kind: "photos", id: m.id, faces: await Promise.all(m.photos.map(async ({ url, bytes }) => {
      const picture = await lib!.pixelsOf(bytes, PHOTO_WIDTH);
      return { url, face: picture && await faces!.ask("photo", { picture }) };
    })) });
  } else if (m.kind === "drawings") {
    await drawnFinder(m.models, m.threads);
    send({ kind: "drawings", id: m.id, looks: await Promise.all(m.drawings.map(async ({ url, bytes }) => ({ url, looks: await rest!.ask("drawing", { bytes }) }))) });
  } else if (m.kind === "title") {
    if (m.models) await drawnFinder(m.models, m.threads);
    const scan = new TitleScan(m);
    if (m.had) scan.load(deserialize(m.had));
    titles.set(m.key, { scan, workedMs: 0, sortedMs: 0, shown: [], drawn: !!m.who.drawn });
  } else if (m.kind === "cast") titles.get(m.key)?.scan.recast(m.who, m.fixes);
  else if (m.kind === "previews") await previews(m);
  else if (m.kind === "film") await film(m);
  else if (m.kind === "save") {
    const scan = titles.get(m.key)?.scan;
    send({ kind: "saved", key: m.key, bytes: scan ? serialize(scan.save()) : null });
  } else {
    titles.delete(m.key);
    void rest?.ask("forget", { title: m.key });
  }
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
process.on("message", (m: ToWorker) => {
  if (m.kind === "photos" || m.kind === "drawings") photosLast = photosLast.then(() => handle(m)).catch(stop);
  else last = last.then(() => handle(m)).catch(stop);
});
// The server is gone: nobody is left to look for.
process.on("disconnect", leave);
