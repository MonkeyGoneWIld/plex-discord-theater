/**
 * Heads in a picture, whichever way they are turned. The face finder needs to
 * see eyes, nose and mouth, and with a wide hat and a beard down to the waist
 * it saw Dumbledore in ten pictures of a scene of four minutes (Harry Potter,
 * 27 December). His hat was in nearly all of them: whose head it is, the face
 * says once, and from then on it is known by its looks (places.ts, headLook).
 *
 * By Katsuya Hyodo's DEIMv2-Wholebody34 in its pico size (Apache 2.0). It
 * finds hands, feet and the rest of the body as well, which is let go here.
 */
import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { cutOut, type Pixels } from "./faces.js";
import { shared, type Box } from "./tracks.js";

/** In the picture, as shares of its width and height. */
export interface Head { box: Box; score: number }

/** It takes the whole picture on a square of this many points. */
const SIDE = 640;
const HEAD = 7;
/** How sure it has to be. */
const LEAST_SURE = 0.3;
/** Two boxes sharing more than this are one head. */
const ONE_HEAD = 0.6;
/** Smaller than this share of the picture's height says nothing of whose it is. */
const LEAST_HIGH = 0.035;

/** The picture as the model wants it: blue, green, red, one after another, 0 to 255. */
export function blueFirst({ data }: Pixels): Float32Array {
  const plane = SIDE * SIDE;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i += 1) { out[i] = data[i * 3 + 2]!; out[plane + i] = data[i * 3 + 1]!; out[2 * plane + i] = data[i * 3]!; }
  return out;
}

/** The model's answers, each a kind, two corners as shares of the picture, and how sure it is: the heads, surest first, each once. */
export function headsIn(said: Float32Array, most: number): Head[] {
  const heads: Head[] = [];
  for (let i = 0; i + 5 < said.length; i += 6) {
    const [kind, score] = [Math.round(said[i]!), said[i + 5]!];
    if (kind !== HEAD || score < LEAST_SURE) continue;
    const edge = (v: number) => Math.min(1, Math.max(0, v));
    const [x0, y0, x1, y1] = [edge(said[i + 1]!), edge(said[i + 2]!), edge(said[i + 3]!), edge(said[i + 4]!)];
    const box: Box = [x0, y0, x1 - x0, y1 - y0];
    if (box[3] >= LEAST_HIGH && box[2] > 0) heads.push({ box, score });
  }
  heads.sort((a, b) => b.score - a.score);
  const kept: Head[] = [];
  for (const h of heads) if (kept.length < most && !kept.some((k) => shared(k.box, h.box) > ONE_HEAD)) kept.push(h);
  return kept;
}

export class HeadFinder {
  readonly #model: InferenceSession;

  private constructor(model: InferenceSession) { this.#model = model; }

  static async open(file: string, threads = 1): Promise<HeadFinder> {
    return new HeadFinder(await InferenceSession.create(await readFile(file), { logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: "all", extra: { session: { intra_op: { allow_spinning: "0" } } } }));
  }

  async headsOf(pixels: Pixels, most = 10): Promise<Head[]> {
    const out = await this.#model.run({ [this.#model.inputNames[0]!]: new Tensor("float32", blueFirst(await cutOut(pixels, { left: 0, top: 0, width: pixels.width, height: pixels.height }, SIDE, SIDE)), [1, 3, SIDE, SIDE]) });
    return headsIn(out[this.#model.outputNames[0]!]!.data as Float32Array, most);
  }

  async close(): Promise<void> { await this.#model.release(); }
}
