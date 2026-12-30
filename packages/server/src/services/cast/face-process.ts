/** The server's end of the process that looks at pictures (worker.ts): started when there is something to look at, gone again a few minutes after. */
import { fork, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { logEvent } from "../logger.js";
import { drawnModels, faceModels } from "./models.js";
import type { Film } from "./film.js";
import type { PhotoFace } from "./store.js";
import type { Fix, ScanResult, Who } from "./title-scan.js";
import type { FromWorker, ToWorker } from "./worker.js";

const IDLE_MS = 5 * 60_000;
const START_MS = 60_000;
/** One answer: a stretch of the film, or a handful of photos. Past this it is stuck. */
const ANSWER_MS = 90_000;
/** A stretch of the film: ffmpeg gives up by itself when nothing comes any more (film.ts). */
const FILM_MS = 5 * 60_000;
const PHOTOS_AT_ONCE = 6;
/** For each of the two lanes (lane.ts). More of them are quicker, but wait for each other: four take a tenth more of the processor for the same faces. */
const THREADS = Math.max(1, Math.min(2, Math.floor(os.availableParallelism() / 4)));

/**
 * What it needs of the server's environment, which has every key and token in
 * it. ONNX Runtime's own builds tell Microsoft how they are used unless they
 * are told not to before they start (its docs/Privacy.md): not from here. And
 * glibc sets memory aside for every thread there is unless it is told not to:
 * with four busy ones that was 200 MB more for the same work.
 */
export function ownEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "Path", "HOME", "TEMP", "TMP", "TMPDIR", "SystemRoot", "LANG", "TZ", "LD_LIBRARY_PATH", "NODE_PATH"];
  return { ...Object.fromEntries(keep.flatMap((n) => (process.env[n] === undefined ? [] : [[n, process.env[n]]]))), UV_THREADPOOL_SIZE: "4", ORT_DISABLE_TELEMETRY: "1", MALLOC_ARENA_MAX: "2" };
}

export interface LookedAt { ms: number; pictures: number; why: string | null; result: ScanResult | null }

type Waiting = { settle: (m: FromWorker) => void; fail: (err: Error) => void; timer: NodeJS.Timeout };

export class FaceProcess {
  #child: ChildProcess | null = null;
  #ready: Promise<ChildProcess> | null = null;
  readonly #waiting = new Map<string, Waiting>();
  #idle: NodeJS.Timeout | null = null;
  #id = 0;
  /** Told when it is gone, whatever it was in the middle of: titles handed to it have to be handed over again. */
  readonly #onGone: () => void;

  constructor(onGone: () => void) { this.#onGone = onGone; }

  get running(): boolean { return this.#child !== null; }

  #start(): Promise<ChildProcess> {
    this.#ready ??= (async () => {
      const models = await faceModels();
      const file = import.meta.url.endsWith(".ts") ? "worker.ts" : "worker.js";
      const threads = THREADS;
      const from = Date.now();
      const child = fork(path.join(import.meta.dirname, file), [], { serialization: "advanced", stdio: ["ignore", "inherit", "inherit", "ipc"], env: ownEnv() });
      this.#child = child;
      child.on("message", (m: FromWorker) => this.#heard(m));
      child.once("exit", (code, signal) => this.#gone(child, code === null ? String(signal) : `exit ${code}`));
      child.once("error", (err) => this.#gone(child, err.message));
      // An IPC channel in the middle of closing: the exit says the rest.
      child.on("disconnect", () => {});
      await this.#ask("ready", { kind: "open", models, threads }, START_MS);
      logEvent("Cast", "face process started", { ms: Date.now() - from, threads });
      return child;
    })().catch((err: unknown) => { this.stop(); throw err; });
    return this.#ready;
  }

  #gone(child: ChildProcess, why: string): void {
    if (this.#child !== child) return;
    this.#child = null;
    this.#ready = null;
    for (const w of this.#waiting.values()) { clearTimeout(w.timer); w.fail(new Error(`the face process stopped: ${why}`)); }
    this.#waiting.clear();
    this.#onGone();
  }

  #heard(m: FromWorker): void {
    const key = m.kind === "ready" || m.kind === "failed" ? "ready" : m.kind === "photos" || m.kind === "drawings" ? `photos:${m.id}` : `${m.kind}:${m.key}`;
    const w = this.#waiting.get(key);
    if (!w) return;
    this.#waiting.delete(key);
    clearTimeout(w.timer);
    if (m.kind === "failed") w.fail(new Error(m.why));
    else w.settle(m);
  }

  #ask<K extends FromWorker["kind"]>(key: string, message: ToWorker, ms: number): Promise<Extract<FromWorker, { kind: K }>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(key);
        reject(new Error("the face process did not answer"));
        this.stop();
      }, ms);
      timer.unref();
      this.#waiting.set(key, { settle: resolve as (m: FromWorker) => void, fail: reject, timer });
      this.#child?.send(message, (err) => { if (err) { this.#waiting.delete(key); clearTimeout(timer); reject(err); } });
    });
  }

  #rest(): void {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = setTimeout(() => { if (!this.#waiting.size) this.stop(); }, IDLE_MS);
    this.#idle.unref();
  }

  /** A handful at a time, whoever asks, so that pictures of the film are never kept waiting long behind them. */
  async photos(photos: Array<{ url: string; bytes: Uint8Array }>): Promise<Map<string, PhotoFace | null>> {
    const out = new Map<string, PhotoFace | null>();
    await this.#handful(photos, async (id, some) => {
      for (const f of (await this.#ask<"photos">(`photos:${id}`, { kind: "photos", id, photos: some }, ANSWER_MS)).faces) out.set(f.url, f.face);
    });
    return out;
  }
  /** The same of pictures of characters: what each looks like. */
  async drawings(drawings: Array<{ url: string; bytes: Uint8Array }>): Promise<Map<string, Float32Array[]>> {
    const models = await drawnModels();
    const out = new Map<string, Float32Array[]>();
    await this.#handful(drawings, async (id, some) => {
      for (const d of (await this.#ask<"drawings">(`photos:${id}`, { kind: "drawings", id, models, threads: THREADS, drawings: some }, ANSWER_MS)).looks) out.set(d.url, d.looks);
    });
    return out;
  }
  async #handful<T>(all: readonly T[], ask: (id: number, some: T[]) => Promise<void>): Promise<void> {
    for (let i = 0; i < all.length; i += PHOTOS_AT_ONCE) {
      const turn = this.#photosTurn.then(async () => {
        await this.#start();
        await ask(++this.#id, all.slice(i, i + PHOTOS_AT_ONCE));
      });
      this.#photosTurn = turn.then(() => {}, () => {});
      await turn;
      this.#rest();
    }
  }
  #photosTurn: Promise<void> = Promise.resolve();

  /** `had`: what `save` gave of it before. */
  async title(key: string, who: Who, fixes: Fix[], stepS: number, endS: number, had: Uint8Array | null): Promise<void> {
    const models = who.drawn ? await drawnModels() : null;
    (await this.#start()).send({ kind: "title", key, who, models, threads: THREADS, fixes, stepS, endS, had } satisfies ToWorker);
  }
  cast(key: string, who: Who, fixes: Fix[]): void { this.#child?.send({ kind: "cast", key, who, fixes } satisfies ToWorker); }
  forget(key: string): void { this.#child?.send({ kind: "forget", key } satisfies ToWorker); }

  /** The next previews of a title; one title is only ever asked about once at a time. */
  async previews(key: string, pictures: Array<{ n: number; bytes: Uint8Array }>, how: { sort: boolean; done: boolean }): Promise<LookedAt> {
    await this.#start();
    const answer = await this.#ask<"looked">(`looked:${key}`, { kind: "previews", key, pictures, ...how }, ANSWER_MS);
    this.#rest();
    return answer;
  }

  /** A stretch of the film itself. */
  async film(key: string, film: Film, fromS: number, lengthS: number, sort: boolean): Promise<LookedAt> {
    await this.#start();
    const answer = await this.#ask<"looked">(`looked:${key}`, { kind: "film", key, film, fromS, lengthS, sort }, FILM_MS);
    this.#rest();
    return answer;
  }

  /** All that is known of a title so far, to go on from another time. */
  async save(key: string): Promise<Uint8Array | null> {
    if (!this.#child) return null;
    return (await this.#ask<"saved">(`saved:${key}`, { kind: "save", key }, ANSWER_MS)).bytes;
  }

  stop(): void {
    if (this.#idle) clearTimeout(this.#idle);
    const child = this.#child;
    if (!child) { this.#ready = null; return; }
    child.kill();
    this.#gone(child, "no longer needed");
  }
}
