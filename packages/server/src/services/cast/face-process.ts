/** The server's end of the process that looks at pictures (worker.ts): started when there is something to look at, gone again a few minutes after. */
import { fork, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { logEvent } from "../logger.js";
import { faceModels } from "./models.js";
import type { Portrait } from "./grouping.js";
import type { Fix, ScanResult } from "./title-scan.js";
import type { FromWorker, ToWorker } from "./worker.js";

const IDLE_MS = 5 * 60_000;
const START_MS = 60_000;
/** One answer: a minute of film, or a handful of photos. Past this it is stuck. */
const ANSWER_MS = 90_000;
const PHOTOS_AT_ONCE = 6;

/** What it needs of the server's environment, which has every key and token in it. */
function ownEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "Path", "HOME", "TEMP", "TMP", "TMPDIR", "SystemRoot", "LANG", "TZ", "LD_LIBRARY_PATH", "NODE_PATH"];
  return { ...Object.fromEntries(keep.flatMap((n) => (process.env[n] === undefined ? [] : [[n, process.env[n]]]))), UV_THREADPOOL_SIZE: "4" };
}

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
      const threads = Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2)));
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
    const key = m.kind === "ready" || m.kind === "failed" ? "ready" : m.kind === "photos" ? `photos:${m.id}` : `pictures:${m.key}`;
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
  async photos(photos: Array<{ url: string; bytes: Uint8Array }>): Promise<Map<string, Float32Array | null>> {
    const out = new Map<string, Float32Array | null>();
    for (let i = 0; i < photos.length; i += PHOTOS_AT_ONCE) {
      const batch = photos.slice(i, i + PHOTOS_AT_ONCE);
      const turn = this.#photosTurn.then(async () => {
        await this.#start();
        const id = ++this.#id;
        return this.#ask<"photos">(`photos:${id}`, { kind: "photos", id, photos: batch }, ANSWER_MS);
      });
      this.#photosTurn = turn.then(() => {}, () => {});
      for (const v of (await turn).vectors) out.set(v.url, v.vector);
      this.#rest();
    }
    return out;
  }
  #photosTurn: Promise<void> = Promise.resolve();

  async title(key: string, cast: Portrait[], fixes: Fix[], stepS: number, endS: number): Promise<void> {
    (await this.#start()).send({ kind: "title", key, cast, fixes, stepS, endS } satisfies ToWorker);
  }
  cast(key: string, cast: Portrait[], fixes: Fix[]): void { this.#child?.send({ kind: "cast", key, cast, fixes } satisfies ToWorker); }
  forget(key: string): void { this.#child?.send({ kind: "forget", key } satisfies ToWorker); }

  /** The next pictures of a title; one title is only ever asked about once at a time. */
  async pictures(key: string, pictures: Array<{ n: number; bytes: Uint8Array }>, how: { sort: boolean; done: boolean }): Promise<{ ms: number; result: ScanResult | null }> {
    await this.#start();
    const answer = await this.#ask<"pictures">(`pictures:${key}`, { kind: "pictures", key, pictures, ...how }, ANSWER_MS);
    this.#rest();
    return answer;
  }

  stop(): void {
    if (this.#idle) clearTimeout(this.#idle);
    const child = this.#child;
    if (!child) { this.#ready = null; return; }
    child.kill();
    this.#gone(child, "no longer needed");
  }
}
