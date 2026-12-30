/**
 * The scan's process looks at pictures in two threads (lane-thread.ts), one for
 * the faces and one for heads and places: each picture goes through both, and
 * the first is already at the next one while the second is at this one. The
 * models can only run one at a time in a thread, and the thread that runs them
 * does nothing else meanwhile; the main one reads the film ahead instead.
 */
import { Worker } from "node:worker_threads";
import type { DrawnModels } from "./drawn-faces.js";
import type { Face, FaceModels, Pixels } from "./faces.js";
import type { PhotoFace } from "./store.js";
import type { Box } from "./tracks.js";

/** What a lane is there for: it only opens the models for that. */
export type LaneFor = "faces" | "heads";
export interface HeadsSeen { box: Box; look: Int8Array | null }
export interface DrawnSeen { box: Box; look: Float32Array }

/** Everything a lane can be asked, and what it answers. */
export interface Asks {
  open: [{ models: FaceModels; threads: number }, null];
  /** Found in `lit`, read from `picture`: only those that say enough of whose they are. */
  faces: [{ picture: Pixels; lit: Pixels; most: number }, Face[]];
  /** The largest face in it. */
  photo: [{ picture: Pixels }, PhotoFace | null];
  /** Where it is. Either lane can say. */
  place: [{ picture: Pixels }, Int8Array];
  /** `all` there are, or only those around the faces. `first`: of a shot, nothing in it was looked at before. */
  heads: [{ title: string; at: number; picture: Pixels; all: boolean; first: boolean; faces: Box[] }, HeadsSeen[]];
  /** The models for anime, once there is some. */
  openDrawn: [{ models: DrawnModels; threads: number }, null];
  drawn: [{ title: string; at: number; picture: Pixels; first: boolean }, DrawnSeen[]];
  /** What a picture of a character looks like: all of it, and the largest head in it. */
  drawing: [{ bytes: Uint8Array }, Float32Array[]];
  forget: [{ title: string }, null];
}
export type Question = { [K in keyof Asks]: { id: number; what: K; how: Asks[K][0] } }[keyof Asks];
export type Answer = { id: number; got: unknown } | { id: number; why: string };

/** About how long each takes, against each other. */
const TAKES: Partial<Record<keyof Asks, number>> = { faces: 4, heads: 9, place: 5, photo: 2, drawn: 20, drawing: 20 };

export class Lane {
  readonly #thread: Worker;
  readonly #waiting = new Map<number, { what: keyof Asks; resolve: (got: never) => void; reject: (err: Error) => void }>();
  #id = 0;

  /** `gone`: it stopped by itself, and with it whatever it was asked. */
  constructor(what: LaneFor, gone: (err: Error) => void) {
    // Run from the source, a thread has to be told how to read TypeScript.
    this.#thread = import.meta.url.endsWith(".ts")
      ? new Worker(`import(${JSON.stringify(import.meta.resolve("tsx/esm/api"))}).then(({ register }) => { register(); return import(${JSON.stringify(new URL("./lane-thread.ts", import.meta.url).href)}); });`, { eval: true, workerData: what })
      : new Worker(new URL("./lane-thread.js", import.meta.url), { workerData: what });
    this.#thread.on("message", (m: Answer) => {
      const waiting = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      if ("why" in m) waiting?.reject(new Error(m.why)); else waiting?.resolve(m.got as never);
    });
    this.#thread.once("error", gone);
    this.#thread.once("exit", (code) => gone(new Error(`the thread for ${what} ended (${code})`)));
  }

  /** About how long it will be before it gets to something new. */
  get load(): number { let sum = 0; for (const { what } of this.#waiting.values()) sum += TAKES[what] ?? 0; return sum; }

  ask<K extends keyof Asks>(what: K, how: Asks[K][0]): Promise<Asks[K][1]> {
    this.#id += 1;
    const id = this.#id;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { what, resolve, reject });
      this.#thread.postMessage({ id, what, how } as Question);
    });
  }
}

/** Room for pictures that both lanes can see: used over and over, since what is shared is only let go when every thread gets round to it. */
export class Room {
  readonly #free = new Map<number, Uint8Array[]>();

  take(length: number): Uint8Array {
    return this.#free.get(length)?.pop() ?? new Uint8Array(new SharedArrayBuffer(length));
  }

  /** Of `bytes`, a picture both can see. */
  put({ data, width, height }: Pixels): Pixels {
    const shared = this.take(data.length);
    shared.set(data);
    return { data: shared, width, height };
  }

  give(...pictures: Pixels[]): void {
    for (const data of new Set(pictures.map((p) => p.data))) {
      const free = this.#free.get(data.length);
      if (free) free.push(data);
      // Another size: another film, whose pictures are all there is from here on.
      else { if (this.#free.size > 3) this.#free.clear(); this.#free.set(data.length, [data]); }
    }
  }
}
