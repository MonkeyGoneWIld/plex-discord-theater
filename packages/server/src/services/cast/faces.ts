/**
 * Faces in a picture, and what each looks like as numbers: OpenCV Zoo's YuNet
 * finds them with their eyes, nose and mouth, and its SFace makes a vector of
 * each that is close to the same person's and far from anyone else's. Both are
 * free for any use (MIT and Apache 2.0) and run on the CPU.
 *
 * Only ever loaded in the scan's own process (worker.ts): what is native here
 * can't take the room down with it.
 */
import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor, env } from "onnxruntime-node";
import sharp from "sharp";
import { weightsNotInputs } from "./onnx-inputs.js";

export interface Face {
  /** In the picture, as shares of its width and height. */
  box: { x: number; y: number; w: number; h: number };
  /** Unit length. */
  vector: Float32Array;
  /** How much it can be trusted, 0 to 1: large, clear to the finder and facing the camera. */
  quality: number;
  /** How far it is turned aside, 0 to 1. */
  aside: number;
}

export interface FaceModels {
  /** YuNet, face_detection_yunet_2026may.onnx. */
  finder: string;
  /** SFace, face_recognition_sface_2021dec.onnx. */
  reader: string;
}

/** Rows of RGB bytes. */
export interface Pixels { data: Uint8Array; width: number; height: number }

/** Where the reader was taught the eyes, nose and mouth corners are, in a 112 by 112 face. */
const TEMPLATE = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
const FACE_SIZE = 112;
export const VECTOR_LENGTH = 128;
/** The finder's grids: one answer for every 8th, 16th and 32nd pixel. */
const STRIDES = [8, 16, 32] as const;
/** How sure the finder has to be of a face, and how much two of its boxes may overlap. */
const MIN_SCORE = 0.7;
const MAX_OVERLAP = 0.3;

export interface Found { x: number; y: number; w: number; h: number; score: number; marks: number[] }

/** The finder's answers as faces, best first, each once. */
export function readFinder(out: Record<string, ArrayLike<number>>, width: number, height: number, minScore = MIN_SCORE): Found[] {
  const found: Found[] = [];
  for (const stride of STRIDES) {
    const [cls, obj, box, mark] = [out[`cls_${stride}`]!, out[`obj_${stride}`]!, out[`bbox_${stride}`]!, out[`kps_${stride}`]!];
    const cols = Math.floor(width / stride);
    const rows = Math.floor(height / stride);
    for (let i = 0; i < cols * rows; i += 1) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i]!)) * Math.min(1, Math.max(0, obj[i]!)));
      if (score < minScore) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const w = Math.exp(box[i * 4 + 2]!) * stride;
      const h = Math.exp(box[i * 4 + 3]!) * stride;
      found.push({
        x: (col + box[i * 4]!) * stride - w / 2, y: (row + box[i * 4 + 1]!) * stride - h / 2, w, h, score,
        marks: Array.from({ length: 10 }, (_, k) => (mark[i * 10 + k]! + (k % 2 ? row : col)) * stride),
      });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const kept: Found[] = [];
  for (const f of found) if (!kept.some((k) => overlap(k, f) > MAX_OVERLAP)) kept.push(f);
  return kept;
}

function overlap(a: Found, b: Found): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w <= 0 || h <= 0 ? 0 : (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

/** Turned, scaled and moved so that its eyes, nose and mouth are where the reader expects them: planar RGB, 0 to 255. */
export function straightened(pixels: Pixels, marks: readonly number[], into = new Float32Array(3 * FACE_SIZE * FACE_SIZE)): Float32Array {
  // The least-squares turn, scale and move from the template to the picture.
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < 5; i += 1) {
    sx += TEMPLATE[i * 2]! / 5; sy += TEMPLATE[i * 2 + 1]! / 5;
    dx += marks[i * 2]! / 5; dy += marks[i * 2 + 1]! / 5;
  }
  let dot = 0, cross = 0, norm = 0;
  for (let i = 0; i < 5; i += 1) {
    const [ax, ay] = [TEMPLATE[i * 2]! - sx, TEMPLATE[i * 2 + 1]! - sy];
    const [bx, by] = [marks[i * 2]! - dx, marks[i * 2 + 1]! - dy];
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
    norm += ax * ax + ay * ay;
  }
  const a = dot / norm;
  const b = cross / norm;
  const tx = dx - a * sx + b * sy;
  const ty = dy - b * sx - a * sy;
  const { data, width, height } = pixels;
  const plane = FACE_SIZE * FACE_SIZE;
  const stride = width * 3;
  for (let y = 0; y < FACE_SIZE; y += 1) {
    for (let x = 0; x < FACE_SIZE; x += 1) {
      const px = a * x - b * y + tx;
      const py = b * x + a * y + ty;
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const at = y * FACE_SIZE + x;
      // Black outside the picture.
      if (x0 < 0 || y0 < 0 || x0 + 1 >= width || y0 + 1 >= height) {
        into[at] = into[plane + at] = into[2 * plane + at] = 0;
        continue;
      }
      const fx = px - x0;
      const fy = py - y0;
      const [w00, w10, w01, w11] = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
      const i = y0 * stride + x0 * 3;
      const j = i + stride;
      into[at] = data[i]! * w00 + data[i + 3]! * w10 + data[j]! * w01 + data[j + 3]! * w11;
      into[plane + at] = data[i + 1]! * w00 + data[i + 4]! * w10 + data[j + 1]! * w01 + data[j + 4]! * w11;
      into[2 * plane + at] = data[i + 2]! * w00 + data[i + 5]! * w10 + data[j + 2]! * w01 + data[j + 5]! * w11;
    }
  }
  return into;
}

/** How far a face is turned aside: 0 facing the camera, 1 in profile. */
export function turnedAside(marks: readonly number[]): number {
  const [lx, , rx, , nx] = marks as [number, number, number, number, number];
  const left = nx - lx;
  const right = rx - nx;
  const across = Math.abs(left) + Math.abs(right);
  return across > 0 ? Math.min(1, Math.abs(left - right) / across) : 1;
}

export class FaceFinder {
  readonly #finder: InferenceSession;
  readonly #reader: InferenceSession;

  private constructor(finder: InferenceSession, reader: InferenceSession) {
    this.#finder = finder;
    this.#reader = reader;
  }

  static async open(models: FaceModels, threads = 1): Promise<FaceFinder> {
    env.logLevel = "error";
    const options: InferenceSession.SessionOptions = { logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: "all" };
    const open = async (file: string) => InferenceSession.create(weightsNotInputs(await readFile(file)), options);
    const [finder, reader] = await Promise.all([open(models.finder), open(models.reader)]);
    return new FaceFinder(finder, reader);
  }

  /** The faces in a JPEG or PNG; it is looked at `width` pixels wide, larger than it is if need be. Null when it is no picture. */
  async facesIn(image: Uint8Array, width: number, most = 12, look?: (pixels: Pixels) => void): Promise<Face[] | null> {
    let pixels: Pixels;
    try {
      const { data, info } = await sharp(image, { failOn: "none" }).resize({ width, kernel: "cubic" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.channels !== 3) return null;
      pixels = { data, width: info.width, height: info.height };
    } catch {
      return null;
    }
    look?.(pixels);
    const faces: Face[] = [];
    for (const f of (await this.#find(pixels)).slice(0, most)) faces.push(await this.#read(pixels, f));
    return faces;
  }

  async #find({ data, width, height }: Pixels): Promise<Found[]> {
    // The finder takes whole 32nds; what is past the picture stays black.
    const w = Math.ceil(width / 32) * 32;
    const h = Math.ceil(height / 32) * 32;
    const input = new Float32Array(3 * w * h);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const from = (y * width + x) * 3;
        const to = y * w + x;
        // Blue, green, red.
        input[to] = data[from + 2]!;
        input[to + w * h] = data[from + 1]!;
        input[to + 2 * w * h] = data[from]!;
      }
    }
    const out = await this.#finder.run({ [this.#finder.inputNames[0]!]: new Tensor("float32", input, [1, 3, h, w]) });
    return readFinder(Object.fromEntries(Object.entries(out).map(([name, t]) => [name, t.data as Float32Array])), w, h);
  }

  async #read(pixels: Pixels, f: Found): Promise<Face> {
    const input = straightened(pixels, f.marks);
    const out = await this.#reader.run({ [this.#reader.inputNames[0]!]: new Tensor("float32", input, [1, 3, FACE_SIZE, FACE_SIZE]) });
    const vector = Float32Array.from(out[this.#reader.outputNames[0]!]!.data as Float32Array);
    let length = 0;
    for (const v of vector) length += v * v;
    length = Math.sqrt(length) || 1;
    for (let i = 0; i < vector.length; i += 1) vector[i]! /= length;
    const size = Math.min(1, Math.sqrt(f.w * f.h) / FACE_SIZE);
    const aside = turnedAside(f.marks);
    return {
      box: { x: f.x / pixels.width, y: f.y / pixels.height, w: f.w / pixels.width, h: f.h / pixels.height },
      vector,
      quality: Math.max(0.02, f.score * size * (1 - 0.7 * aside)),
      aside,
    };
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.#finder.release(), this.#reader.release()]);
  }
}
