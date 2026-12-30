/** One of the two threads that look at pictures: see lane.ts. */
import { parentPort, workerData } from "node:worker_threads";
import type { DrawnFinder } from "./drawn-faces.js";
import { cutOut, FaceFinder, type Pixels } from "./faces.js";
import type { HeadFinder } from "./heads.js";
import type { Answer, Asks, LaneFor, Question } from "./lane.js";
import type { PlaceFinder } from "./places.js";
import { isOn } from "./same-head.js";
import { shared, type Box } from "./tracks.js";
import sharp from "sharp";

const MOST_HEADS = 10;
/** How a head that is followed looks is noted once in so many seconds; a drawn one is known by nothing else, and looked at more often. */
const HEAD_LOOK_S = 5;
const DRAWN_LOOK_S = 2;
const SAME_HEAD = 0.4;
/** With as much of what is around it as a fifth of its size on every side. */
const HEAD_AROUND = 1.4;
/** Of the drawn heads in one picture, the largest: each takes a quarter of a second to look at. */
const MOST_DRAWN = 6;
/** The head around a face where none was found, or looked for, in widths and heights of the face. */
const HEAD_OF_FACE = { wide: 1.3, high: 1.4, above: 0.3 };

const what = workerData as LaneFor;
let faces: FaceFinder | null = null;
let heads: HeadFinder | null = null;
let places: PlaceFinder | null = null;
let headLooks: PlaceFinder | null = null;
let drawn: DrawnFinder | null = null;
/** Of each title, the heads looked at a moment ago; of a drawn one, what it looks like. */
const recent = new Map<string, Array<{ at: number; box: Box; look?: Float32Array }>>();

function recently(title: string, at: number, first: boolean, within: number) {
  const had = first ? [] : (recent.get(title) ?? []).filter((h) => Math.abs(at - h.at) < within);
  recent.set(title, had);
  return had;
}

async function headLook(picture: Pixels, [x, y, w, h]: Box): Promise<Int8Array> {
  const side = Math.max(w * picture.width, h * picture.height) * HEAD_AROUND;
  return headLooks!.placeOf(await cutOut(picture, { left: (x + w / 2) * picture.width - side / 2, top: (y + h / 2) * picture.height - side / 2, width: side, height: side }, headLooks!.side, headLooks!.side));
}

const answers: { [K in keyof Asks]: (how: Asks[K][0]) => Promise<Asks[K][1]> } = {
  async open({ models, threads }) {
    if (what === "faces") faces = await FaceFinder.open(models, threads);
    if (!models.places) return null;
    const { PlaceFinder, HEAD_SIDE } = await import("./places.js");
    places = await PlaceFinder.open(models.places, threads);
    if (what === "faces") return null;
    headLooks = await PlaceFinder.open(models.places, threads, HEAD_SIDE);
    if (models.heads) heads = await (await import("./heads.js")).HeadFinder.open(models.heads, threads);
    return null;
  },

  faces: ({ picture, lit, most }) => faces!.facesOf(lit, most, picture),

  async photo({ picture }) {
    const face = await faces!.largestOf(picture);
    return face ? { vector: face.vector, aside: face.aside } : null;
  },

  place: async ({ picture }) => places!.placeOf(picture),

  async heads({ title, at, picture, all, first, faces: on }) {
    const found: Box[] = all && heads ? (await heads.headsOf(picture, MOST_HEADS)).map((h) => h.box) : [];
    for (const [x, y, w, h] of on) {
      if (found.length >= MOST_HEADS || found.some((b) => isOn([x, y, w, h], b))) continue;
      found.push([x - (w * (HEAD_OF_FACE.wide - 1)) / 2, y - h * HEAD_OF_FACE.above, w * HEAD_OF_FACE.wide, h * HEAD_OF_FACE.high]);
    }
    const looked = recently(title, at, first, HEAD_LOOK_S);
    const seen = [];
    for (const box of found) {
      const had = looked.some((h) => shared(h.box, box) > SAME_HEAD);
      if (!had) looked.push({ at, box });
      seen.push({ box, look: had ? null : await headLook(picture, box) });
    }
    return seen;
  },

  async openDrawn({ models, threads }) {
    drawn ??= await (await import("./drawn-faces.js")).DrawnFinder.open(models, threads);
    return null;
  },

  /** One followed from the picture before isn't looked at again for a while. */
  async drawn({ title, at, picture, first }) {
    const found = (await drawn!.headsOf(picture)).sort((a, b) => b[2] * b[3] - a[2] * a[3]).slice(0, MOST_DRAWN);
    const looked = recently(title, at, first, DRAWN_LOOK_S);
    const seen = [];
    for (const box of found) {
      const had = looked.map((h) => ({ h, place: shared(h.box, box) })).filter(({ h, place }) => h.look && place > SAME_HEAD).sort((a, b) => b.place - a.place)[0]?.h;
      const look = had?.look ?? await drawn!.lookOf(picture, box);
      if (!had) looked.push({ at, box, look });
      else had.box = box;
      seen.push({ box, look });
    }
    return seen;
  },

  /** One that can't be read has nothing. */
  async drawing({ bytes }) {
    try {
      const { data, info } = await sharp(bytes, { failOn: "none" }).flatten({ background: "#ffffff" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.channels !== 3) return [];
      const picture: Pixels = { data, width: info.width, height: info.height };
      const head = (await drawn!.headsOf(picture)).sort((a, b) => b[2] * b[3] - a[2] * a[3])[0];
      return [await drawn!.lookOf(picture, null), ...(head ? [await drawn!.lookOf(picture, head)] : [])];
    } catch {
      return [];
    }
  },

  async forget({ title }) { recent.delete(title); return null; },
};

sharp.concurrency(1);
// One thing at a time, in the order asked.
let last: Promise<void> = Promise.resolve();
parentPort!.on("message", (m: Question) => {
  last = last.then(async () => {
    let answer: Answer;
    try { answer = { id: m.id, got: await (answers[m.what] as (how: unknown) => Promise<unknown>)(m.how) }; }
    catch (err) { answer = { id: m.id, why: err instanceof Error ? err.message : String(err) }; }
    parentPort!.postMessage(answer);
  });
});
