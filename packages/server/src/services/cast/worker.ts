/**
 * The process that looks at pictures (scanner.ts starts it): its own, at a low
 * priority, so that neither a busy processor nor a fault in the native code
 * reaches the server the room is streaming from. It is handed pictures
 * and hands back who is in them; it never asks Plex for anything and keeps
 * nothing.
 */
import os from "node:os";
import type { FaceFinder, FaceModels, Pixels } from "./faces.js";
import type { Portrait } from "./grouping.js";
import { lookOf } from "./timeline.js";
import { TitleScan, type Fix, type ScanResult } from "./title-scan.js";

/** How wide pictures are looked at: twice the preview's own width, for the small faces in it. */
const PICTURE_WIDTH = 640;
const PHOTO_WIDTH = 320;
/** At most this share of the time goes into working out who is who again while a title is still being read. */
const SORTING_SHARE = 0.2;

export type ToWorker =
  | { kind: "open"; models: FaceModels; threads: number }
  | { kind: "photos"; id: number; photos: Array<{ url: string; bytes: Uint8Array }> }
  | { kind: "title"; key: string; cast: Portrait[]; fixes: Fix[]; stepS: number; endS: number }
  | { kind: "cast"; key: string; cast: Portrait[]; fixes: Fix[] }
  | { kind: "pictures"; key: string; pictures: Array<{ n: number; bytes: Uint8Array }>; sort: boolean; done: boolean }
  | { kind: "forget"; key: string };
export type FromWorker =
  | { kind: "ready" }
  | { kind: "failed"; why: string }
  | { kind: "photos"; id: number; vectors: Array<{ url: string; vector: Float32Array | null }> }
  /** Those pictures are done. `result` when who is who was worked out again. */
  | { kind: "pictures"; key: string; ms: number; result: ScanResult | null };

let finder: FaceFinder | null = null;
const titles = new Map<string, { scan: TitleScan; workedMs: number; sortedMs: number }>();
const send = (message: FromWorker) => { process.send?.(message); };

async function open(m: Extract<ToWorker, { kind: "open" }>): Promise<void> {
  try {
    const { FaceFinder } = await import("./faces.js");
    finder = await FaceFinder.open(m.models, m.threads);
    send({ kind: "ready" });
  } catch (err) {
    send({ kind: "failed", why: err instanceof Error ? err.message : String(err) });
  }
}

/** The face a photo is of: the largest in it. One that can't be read has none. */
async function faceOf(bytes: Uint8Array): Promise<Float32Array | null> {
  try {
    const faces = await finder!.facesIn(bytes, PHOTO_WIDTH, 3);
    return faces?.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0]?.vector ?? null;
  } catch {
    return null;
  }
}

async function look(m: Extract<ToWorker, { kind: "pictures" }>): Promise<void> {
  const title = titles.get(m.key);
  const t0 = performance.now();
  let result: ScanResult | null = null;
  if (title) {
    for (const p of m.pictures) {
      let pixels: Pixels | null = null;
      // One that can't be read is looked at all the same: nobody is in it.
      const faces = await finder!.facesIn(p.bytes, PICTURE_WIDTH, undefined, (seen) => { pixels = seen; }).catch(() => null);
      title.scan.add(p.n, faces ?? [], pixels ? lookOf(pixels) : null);
    }
    const t1 = performance.now();
    title.workedMs += t1 - t0;
    if (m.done || m.sort || title.sortedMs <= title.workedMs * SORTING_SHARE) result = title.scan.result(m.done);
    title.sortedMs += performance.now() - t1;
    if (m.done) titles.delete(m.key);
  }
  send({ kind: "pictures", key: m.key, ms: performance.now() - t0, result });
}

async function handle(m: ToWorker): Promise<void> {
  if (m.kind === "open") await open(m);
  else if (m.kind === "photos") {
    const vectors: Array<{ url: string; vector: Float32Array | null }> = [];
    for (const p of m.photos) vectors.push({ url: p.url, vector: await faceOf(p.bytes) });
    send({ kind: "photos", id: m.id, vectors });
  } else if (m.kind === "title") titles.set(m.key, { scan: new TitleScan(m), workedMs: 0, sortedMs: 0 });
  else if (m.kind === "cast") titles.get(m.key)?.scan.recast(m.cast, m.fixes);
  else if (m.kind === "pictures") await look(m);
  else titles.delete(m.key);
}

// Behind the server and whatever else runs here. Not on Windows, where anything
// but the normal priority means the slow cores alone, at a fifth of the speed.
if (process.platform !== "win32") {
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* as it is, then */ }
}
// One thing at a time, in the order asked.
let last: Promise<void> = Promise.resolve();
process.on("message", (m: ToWorker) => {
  last = last.then(() => handle(m)).catch((err: unknown) => {
    // Its state can't be trusted after that: the server starts another.
    console.error("[Cast] the scan's process stopped:", err);
    process.exit(1);
  });
});
// The server is gone: nobody is left to look for.
process.on("disconnect", () => process.exit(0));
