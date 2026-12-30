/**
 * Where a picture was taken, as numbers: two views of one room are alike in
 * them whoever stands in front and whichever way the camera looks, and two
 * rooms with the same colours are not. By DINOv2 (small), which was taught on
 * pictures of everything and knows nothing of faces. It says as well what a
 * head looks like, from any side: the hat, the hair, the beard (same-head.ts).
 */
import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor } from "onnxruntime-node";
import type { Pixels } from "./faces.js";
import { weightsNotInputs } from "./onnx-inputs.js";

/** A picture, and a head, is looked at this wide and high, in whole patches of 14: a head says as much of whose it is at 140 as at 224, in two fifths of the time. */
export const PLACE_SIDE = 224;
export const HEAD_SIDE = 140;
const WIDTH = 384;
export const PLACE_LENGTH = 2 * WIDTH;
const [MEAN, SPREAD] = [[0.485, 0.456, 0.406], [0.229, 0.224, 0.225]];

/** All of the picture on a square, each of its points the mean of what it stands for; colours one after another. */
export function shrunk({ data, width, height }: Pixels, SIDE = PLACE_SIDE): Float32Array {
  const out = new Float32Array(3 * SIDE * SIDE);
  // Every other point is enough of a picture this large.
  const step = width >= 3 * SIDE ? 2 : 1;
  for (let y = 0; y < SIDE; y += 1) {
    const top = Math.floor((y * height) / SIDE);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * height) / SIDE));
    for (let x = 0; x < SIDE; x += 1) {
      const left = Math.floor((x * width) / SIDE);
      const right = Math.max(left + 1, Math.floor(((x + 1) * width) / SIDE));
      let [r, g, b, n] = [0, 0, 0, 0];
      for (let j = top; j < bottom; j += step) {
        for (let i = left; i < right; i += step) {
          const at = (j * width + i) * 3;
          r += data[at]!; g += data[at + 1]!; b += data[at + 2]!; n += 1;
        }
      }
      const to = y * SIDE + x;
      out[to] = (r / n / 255 - MEAN[0]!) / SPREAD[0]!;
      out[to + SIDE * SIDE] = (g / n / 255 - MEAN[1]!) / SPREAD[1]!;
      out[to + 2 * SIDE * SIDE] = (b / n / 255 - MEAN[2]!) / SPREAD[2]!;
    }
  }
  return out;
}

/** What the model says of the picture as a whole, and the mean of what it says of its parts; each -127 to 127. */
export function placeOf(said: Float32Array, [, parts]: readonly number[]): Int8Array {
  const whole = said.subarray(0, WIDTH);
  const mean = new Float32Array(WIDTH);
  for (let p = 1; p < parts!; p += 1) for (let i = 0; i < WIDTH; i += 1) mean[i]! += said[p * WIDTH + i]!;
  const out = new Int8Array(PLACE_LENGTH);
  for (const [at, half] of [[0, whole], [WIDTH, mean]] as const) {
    let length = 0;
    for (const v of half) length += v * v;
    length = Math.sqrt(length) || 1;
    // No single number of a unit vector of 384 comes near one.
    for (let i = 0; i < WIDTH; i += 1) out[at + i] = Math.max(-127, Math.min(127, Math.round((half[i]! / length) * SCALE)));
  }
  return out;
}
const SCALE = 400;

/** By the first of them: the same shots are asked for again and again while a film is read. */
const asOne = new WeakMap<Int8Array, { looks: readonly Int8Array[]; one: Float32Array }>();

/** Several looks at one shot as one. */
export function together(looks: readonly Int8Array[]): Float32Array | null {
  if (!looks.length) return null;
  const had = asOne.get(looks[0]!);
  if (had && had.looks.length === looks.length && had.looks.every((l, i) => l === looks[i])) return had.one;
  const sum = new Float32Array(PLACE_LENGTH);
  for (const look of looks) for (let i = 0; i < PLACE_LENGTH; i += 1) sum[i]! += look[i]!;
  let length = 0;
  for (const v of sum) length += v * v;
  length = Math.sqrt(length) || 1;
  const one = sum.map((v) => v / length);
  asOne.set(looks[0]!, { looks, one });
  return one;
}

/** How alike two places are: 1 the same picture, about 0.8 another view of one room, under 0.6 mostly somewhere else. */
export function samePlace(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < PLACE_LENGTH; i += 1) sum += a[i]! * b[i]!;
  return sum;
}

/** Its table of where each patch is was made for 37 to a side, and is scaled to the 16 of a square of 224 by a number that the file has as a constant: another number, and it takes another square. */
const TABLE = 37;
const FOR_224 = Buffer.from(Float32Array.of(1, 1, 0.435135155916214, 0.435135155916214).buffer);
export function ofSide(model: Uint8Array, side: number): Uint8Array {
  if (side === 224) return model;
  const bytes = Buffer.from(model);
  const at = bytes.indexOf(FOR_224);
  if (at < 0 || bytes.indexOf(FOR_224, at + 1) >= 0) throw new Error("the model for places is not the one it should be");
  const scale = (side / 14 + 0.1) / TABLE;
  bytes.set(Buffer.from(Float32Array.of(1, 1, scale, scale).buffer), at);
  return bytes;
}

export class PlaceFinder {
  readonly #model: InferenceSession;
  readonly side: number;

  private constructor(model: InferenceSession, side: number) { this.#model = model; this.side = side; }

  static async open(file: string, threads = 1, side = PLACE_SIDE): Promise<PlaceFinder> {
    return new PlaceFinder(await InferenceSession.create(ofSide(weightsNotInputs(await readFile(file)), side), { logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: "all", extra: { session: { intra_op: { allow_spinning: "0" } } } }), side);
  }

  async placeOf(pixels: Pixels): Promise<Int8Array> {
    const out = await this.#model.run({ [this.#model.inputNames[0]!]: new Tensor("float32", shrunk(pixels, this.side), [1, 3, this.side, this.side]) });
    const said = out[this.#model.outputNames[0]!]!;
    return placeOf(said.data as Float32Array, said.dims);
  }

  async close(): Promise<void> { await this.#model.release(); }
}
