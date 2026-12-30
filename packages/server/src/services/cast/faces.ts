/**
 * Faces in a picture, and what each looks like as numbers: OpenCV Zoo's YuNet
 * finds them with their eyes, nose and mouth, and its SFace and GhostFaceNet
 * (HamadYA/GhostFaceNets) each make a vector of one that is close to the same
 * person's and far from anyone else's. All are free for any use (MIT and Apache
 * 2.0) and run on the CPU.
 *
 * Only ever loaded in the scan's own process (lane-thread.ts): what is native here
 * can't take the room down with it.
 */
import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor, env } from "onnxruntime-node";
import sharp from "sharp";
import { LEAST_QUALITY, MOST_ASIDE } from "./grouping.js";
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
  /** GhostFaceNet, ghostfacenet_w1.3_s1.onnx. */
  second: string;
  /** DINOv2 small, dinov2_small_quantized.onnx; without it scenes are told apart by their colours. */
  places?: string;
  /** DEIMv2-Wholebody34 pico; without it nobody is seen from behind. */
  heads?: string;
}

/** Rows of RGB bytes. */
export interface Pixels { data: Uint8Array; width: number; height: number }

/** Where the readers were taught the eyes, nose and mouth corners are, in a 112 by 112 face. */
const TEMPLATE = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
const FACE_SIZE = 112;
/**
 * What the two readers say of a face, one after the other, and a constant part:
 * both are given the same weight, and with that part two of these vectors are as
 * alike as two of the first reader's were when the likenesses that count as
 * somebody (grouping.ts, tracks.ts) were found. Together they name faces that
 * neither names alone, above all small ones and those turned aside.
 */
const FIRST = 128;
const SECOND = 256;
const LIFT = 0.07;
export const VECTOR_LENGTH = FIRST + SECOND + 1;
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

function unit(vector: Float32Array): Float32Array {
  let length = 0;
  for (const v of vector) length += v * v;
  length = Math.sqrt(length) || 1;
  for (let i = 0; i < vector.length; i += 1) vector[i]! /= length;
  return vector;
}

/** One vector of what the two readers say, of unit length like theirs. */
export function bothSay(first: Float32Array, second: Float32Array): Float32Array {
  const share = Math.sqrt((1 - LIFT) / 2);
  const vector = new Float32Array(VECTOR_LENGTH);
  for (let i = 0; i < FIRST; i += 1) vector[i] = first[i]! * share;
  for (let i = 0; i < SECOND; i += 1) vector[FIRST + i] = second[i]! * share;
  vector[FIRST + SECOND] = Math.sqrt(LIFT);
  return vector;
}

/** How much of a face there is to go by, 0 to 1. */
const qualityOf = (f: Found) => Math.max(0.02, f.score * Math.min(1, Math.sqrt(f.w * f.h) / FACE_SIZE) * (1 - 0.7 * turnedAside(f.marks)));

/** How far a face is turned aside: 0 facing the camera, 1 in profile. */
export function turnedAside(marks: readonly number[]): number {
  const [lx, , rx, , nx] = marks as [number, number, number, number, number];
  const left = nx - lx;
  const right = rx - nx;
  const across = Math.abs(left) + Math.abs(right);
  return across > 0 ? Math.min(1, Math.abs(left - right) / across) : 1;
}

/** A JPEG or PNG so many pixels wide, larger than it is if need be; null when it is no picture. */
export async function pixelsOf(image: Uint8Array, width: number): Promise<Pixels | null> {
  try {
    const { data, info } = await sharp(image, { failOn: "none" }).resize({ width, kernel: "cubic" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return info.channels === 3 ? { data, width: info.width, height: info.height } : null;
  } catch {
    return null;
  }
}

/** A part of a picture, in its points, as large as it is wanted. */
export async function cutOut({ data, width, height }: Pixels, part: { left: number; top: number; width: number; height: number }, wide: number, high: number, kernel: "linear" | "lanczos3" = "lanczos3"): Promise<Pixels> {
  const left = Math.min(width - 2, Math.max(0, Math.round(part.left)));
  const top = Math.min(height - 2, Math.max(0, Math.round(part.top)));
  const size = { width: Math.max(2, Math.min(width, Math.round(part.left + part.width)) - left), height: Math.max(2, Math.min(height, Math.round(part.top + part.height)) - top) };
  const cut = await sharp(data, { raw: { width, height, channels: 3 } }).extract({ left, top, ...size }).resize(wide, high, { fit: "fill", kernel }).raw().toBuffer();
  return { data: cut, width: wide, height: high };
}

/** Mean brightness under which a picture is dark, and what it is brought to; the brightest fiftieth stays within white. */
const DARK = 60;
const LIT = 90;

/** A dark picture as if the lights were on; null for one that is light enough. */
export function lit({ data, width, height }: Pixels, room?: { take(length: number): Uint8Array }, dark = DARK, to = LIT): Pixels | null {
  const counts = new Uint32Array(256);
  let sum = 0;
  let n = 0;
  const end = data.length - 2;
  for (let i = 0; i < end; i += 3 * 7) {
    const y = (data[i]! * 54 + data[i + 1]! * 183 + data[i + 2]! * 19) >> 8;
    counts[y]! += 1;
    sum += y;
    n += 1;
  }
  const mean = sum / (n || 1);
  if (mean >= dark) return null;
  let top = 255;
  for (let left = n / 50; top > 24 && left > 0; top -= 1) left -= counts[top]!;
  const curve = (g: number) => Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * Math.min(1, v / top) ** g));
  // The gentlest curve that is light enough, and never so steep that only noise is left.
  let table = curve(1);
  for (let g = 0.95; g >= 0.4; g -= 0.05) {
    let light = 0;
    for (let v = 0; v < 256; v += 1) light += table[v]! * counts[v]!;
    if (light / (n || 1) >= to) break;
    table = curve(g);
  }
  const lighter = room?.take(data.length) ?? new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) lighter[i] = table[data[i]!]!;
  return { data: lighter, width, height };
}

export class FaceFinder {
  #input = new Float32Array(0);
  #wide = 0;
  readonly #finder: InferenceSession;
  readonly #reader: InferenceSession;
  readonly #second: InferenceSession;

  private constructor(finder: InferenceSession, reader: InferenceSession, second: InferenceSession) {
    this.#finder = finder;
    this.#reader = reader;
    this.#second = second;
  }

  static async open(models: FaceModels, threads = 1): Promise<FaceFinder> {
    env.logLevel = "error";
    const options: InferenceSession.SessionOptions = { logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: "all",
      // Threads that wait for the next picture asleep, not in circles.
      extra: { session: { intra_op: { allow_spinning: "0" } } } };
    const open = async (file: string) => InferenceSession.create(weightsNotInputs(await readFile(file)), options);
    return new FaceFinder(await open(models.finder), await open(models.reader), await open(models.second));
  }

  /** The largest face in a photo, of those most surely one. */
  async largestOf(pixels: Pixels): Promise<Face | null> {
    const largest = (await this.#find(pixels)).slice(0, 3).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    return largest ? this.#read(pixels, largest) : null;
  }

  /** Those that say enough of whose they are. Found in one picture, and read from another of the same size: a brightened one shows where they are, and changes how they look. */
  async facesOf(pixels: Pixels, most = 12, from: Pixels = pixels): Promise<Face[]> {
    const faces: Face[] = [];
    for (const f of (await this.#find(pixels)).slice(0, most)) if (qualityOf(f) >= LEAST_QUALITY && turnedAside(f.marks) <= MOST_ASIDE) faces.push(await this.#read(from, f));
    return faces;
  }

  async #find({ data, width, height }: Pixels): Promise<Found[]> {
    // The finder takes whole 32nds; what is past the picture stays black.
    const w = Math.ceil(width / 32) * 32;
    const h = Math.ceil(height / 32) * 32;
    const plane = w * h;
    // The same room for every picture of a size: what is past the picture was black before and stays so.
    if (this.#input.length !== 3 * plane || this.#wide !== width) [this.#input, this.#wide] = [new Float32Array(3 * plane), width];
    const input = this.#input;
    const [blue, green, red] = [input.subarray(0, plane), input.subarray(plane, 2 * plane), input.subarray(2 * plane)];
    for (let y = 0, from = 0; y < height; y += 1) {
      for (let to = y * w, end = to + width; to < end; to += 1, from += 3) {
        red[to] = data[from]!;
        green[to] = data[from + 1]!;
        blue[to] = data[from + 2]!;
      }
    }
    const out = await this.#finder.run({ [this.#finder.inputNames[0]!]: new Tensor("float32", input, [1, 3, h, w]) });
    return readFinder(Object.fromEntries(Object.entries(out).map(([name, t]) => [name, t.data as Float32Array])), w, h);
  }

  async #read(pixels: Pixels, f: Found): Promise<Face> {
    const face = straightened(pixels, f.marks);
    const say = async (reader: InferenceSession, input: Float32Array) => unit(Float32Array.from((await reader.run({ [reader.inputNames[0]!]: new Tensor("float32", input, [1, 3, FACE_SIZE, FACE_SIZE]) }))[reader.outputNames[0]!]!.data as Float32Array));
    const first = await say(this.#reader, face);
    // The second was taught on -1 to 1.
    const second = await say(this.#second, face.map((v) => (v - 127.5) / 128));
    return {
      box: { x: f.x / pixels.width, y: f.y / pixels.height, w: f.w / pixels.width, h: f.h / pixels.height },
      vector: bothSay(first, second),
      quality: qualityOf(f),
      aside: turnedAside(f.marks),
    };
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.#finder.release(), this.#reader.release(), this.#second.release()]);
  }
}
