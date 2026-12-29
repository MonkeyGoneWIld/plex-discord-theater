/**
 * Heads in a drawn picture, and what each character looks like as numbers.
 * The faces of faces.ts are photographed ones; for drawn ones DeepGHS taught
 * two models: one that finds a head whichever way it is turned (MIT), and CCIP,
 * whose numbers are close for one character in two drawings and far for two
 * characters (OpenRAIL).
 *
 * Only ever loaded in the scan's own process (worker.ts), and only once there
 * is something drawn to look at: the two take 200 MB of files and half a
 * gigabyte of memory.
 */
import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { cutOut, type Pixels } from "./faces.js";
import { shared, type Box } from "./tracks.js";

export interface DrawnModels { heads: string; looks: string }

/** The longer side of the picture as the finder has it, the other one in whole 32nds. */
const LONG = 640;
const LEAST_SURE = 0.32;
const ONE_HEAD = 0.6;
/** Smaller than this share of the picture's height is nobody in particular. */
const LEAST_HIGH = 0.039;
/** A character is looked at this wide and high, with a tenth of the head around it. */
const SIDE = 384;
const AROUND = 0.1;
const [MEAN, SPREAD] = [[0.48145466, 0.4578275, 0.40821073], [0.26862954, 0.26130258, 0.27577711]];

/** The finder's answers, each a middle, a size and how sure it is, one kind of number after another: the heads, surest first, each once, as shares of the picture. */
export function drawnHeadsIn(said: Float32Array, [, kinds, many]: readonly number[], width: number, height: number, most: number): Box[] {
  const found: Array<{ box: Box; score: number }> = [];
  for (let i = 0; i < many!; i += 1) {
    let score = 0;
    for (let k = 4; k < kinds!; k += 1) score = Math.max(score, said[k * many! + i]!);
    if (score < LEAST_SURE) continue;
    const [x, y, w, h] = [said[i]! / width, said[many! + i]! / height, said[2 * many! + i]! / width, said[3 * many! + i]! / height];
    const [x0, y0, x1, y1] = [Math.max(0, x - w / 2), Math.max(0, y - h / 2), Math.min(1, x + w / 2), Math.min(1, y + h / 2)];
    if (x1 > x0 && y1 - y0 >= LEAST_HIGH) found.push({ box: [x0, y0, x1 - x0, y1 - y0], score });
  }
  found.sort((a, b) => b.score - a.score);
  const kept: Box[] = [];
  for (const { box } of found) if (kept.length < most && !kept.some((k) => shared(k, box) > ONE_HEAD)) kept.push(box);
  return kept;
}

/** Colours one after another, as the model was taught on them. */
function planes({ data }: Pixels, size: number, value: (v: number, c: number) => number): Float32Array {
  const out = new Float32Array(3 * size);
  for (let i = 0; i < size; i += 1) for (let c = 0; c < 3; c += 1) out[c * size + i] = value(data[i * 3 + c]!, c);
  return out;
}

export class DrawnFinder {
  readonly #heads: InferenceSession;
  readonly #looks: InferenceSession;

  private constructor(heads: InferenceSession, looks: InferenceSession) { this.#heads = heads; this.#looks = looks; }

  static async open(models: DrawnModels, threads = 1): Promise<DrawnFinder> {
    const open = async (file: string) => InferenceSession.create(await readFile(file), { logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: "all", extra: { session: { intra_op: { allow_spinning: "0" } } } });
    return new DrawnFinder(await open(models.heads), await open(models.looks));
  }

  async headsOf(pixels: Pixels, most = 10): Promise<Box[]> {
    const scale = LONG / Math.max(pixels.width, pixels.height);
    const [w, h] = [pixels.width, pixels.height].map((v) => Math.max(32, Math.round((v * scale) / 32) * 32)) as [number, number];
    const small = await cutOut(pixels, { left: 0, top: 0, width: pixels.width, height: pixels.height }, w, h);
    const out = await this.#heads.run({ [this.#heads.inputNames[0]!]: new Tensor("float32", planes(small, w * h, (v) => v / 255), [1, 3, h, w]) });
    const said = out[this.#heads.outputNames[0]!]!;
    return drawnHeadsIn(said.data as Float32Array, said.dims, w, h, most);
  }

  /** What is inside the box, or all of the picture; unit length. */
  async lookOf(pixels: Pixels, box: Box | null): Promise<Float32Array> {
    const [x, y, w, h] = box ? [box[0] - box[2] * AROUND, box[1] - box[3] * AROUND, box[2] * (1 + 2 * AROUND), box[3] * (1 + 2 * AROUND)] : [0, 0, 1, 1];
    const cut = await cutOut(pixels, { left: x * pixels.width, top: y * pixels.height, width: w * pixels.width, height: h * pixels.height }, SIDE, SIDE, "linear");
    const out = await this.#looks.run({ [this.#looks.inputNames[0]!]: new Tensor("float32", planes(cut, SIDE * SIDE, (v, c) => (v / 255 - MEAN[c]!) / SPREAD[c]!), [1, 3, SIDE, SIDE]) });
    const look = Float32Array.from(out[this.#looks.outputNames[0]!]!.data as Float32Array);
    let length = 0;
    for (const v of look) length += v * v;
    length = Math.sqrt(length) || 1;
    return look.map((v) => v / length);
  }

  async close(): Promise<void> { await Promise.allSettled([this.#heads.release(), this.#looks.release()]); }
}
