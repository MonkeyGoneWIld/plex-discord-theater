/**
 * Where a stream's segments come from: the bot, a few at once and ahead of
 * the picture, kept in memory until the picture has passed them. hls.js's
 * fragment loader (`fLoader`, see fragmentLoader).
 *
 * hls.js on its own fetches one segment at a time, as its buffer has room,
 * and keeps nothing past what the browser's buffer holds. This fetches the
 * segments in the window ahead of the playhead (WINDOW_S), `slots` of them at
 * once in the order the picture needs them, and hands hls.js any it asks for
 * at once from memory. What has been watched stays too, up to the memory
 * limit, so a rewind past what the browser kept plays from here in a moment.
 *
 * Its rules:
 *  - The next segment due is first in line. A download of one further ahead
 *    gives way to it when every slot is taken (furthestAheadAfter).
 *  - What hls.js asks for that ends before the playhead starts at once.
 *  - The queue is looked at every second as well as on every event, so a
 *    download that is merely slow, which raises no event, is noticed.
 *  - Nothing the playhead hasn't reached is let go to make room
 *    (lib/bufferAhead forgetEvicted).
 *  - A download with no bytes for STALL_MS is called off and asked again,
 *    and a segment that fails RETRIES times is left to hls.js, which hears of
 *    it as a failure (code 0, which hls.js doesn't retry itself: the player's
 *    own fragLoadFailure handling takes it from there, as it did).
 */
import type { FragmentLoaderContext, HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext, LoaderStats } from "hls.js";
import { forgetEvicted, type HeldSegment } from "./bufferAhead";

/** How far ahead of the playhead segments are fetched, seconds. Strictly more
 *  than hls.js's maxBufferLength (120): see Player. */
export const WINDOW_S = 150;
/** No bytes for this long, and a download is called off and asked again. Plex
 *  can take longer than a few seconds over the first bytes of a segment it is
 *  still making. */
export const STALL_MS = 15_000;
/** Tries at a segment before hls.js hears it failed. */
export const RETRIES = 3;

/** A segment as the listeners hear of it. */
export interface LoaderSegment {
  url: string;
  /** hls.js's sequence number for it. */
  externalId: number | string | undefined;
  startTime: number;
  endTime: number;
}

export interface LoadError {
  type: "http-error" | "network-error" | "bytes-receiving-timeout" | "bytes-mismatch";
  message: string;
  status?: number;
}

export interface SegmentLoaderEvents {
  onSegmentStart: (e: { segment: LoaderSegment }) => void;
  onSegmentLoaded: (e: { segmentUrl: string; bytesLength: number; segment: LoaderSegment }) => void;
  onSegmentError: (e: { segment: LoaderSegment; error: LoadError }) => void;
  onSegmentAbort: (e: { segment: LoaderSegment }) => void;
  onChunkDownloaded: (bytesLength: number) => void;
}

/** A segment of the playlist, as hls.js lists it. */
export interface ListedFragment {
  url: string;
  start: number;
  duration: number;
  sn: number | string;
  /** EXT-X-GAP: nothing there to fetch. */
  gap?: boolean;
}

export interface SegmentLoaderOptions {
  /** The request for a segment: where from, with what headers (Player). */
  requestFor: (url: string, signal: AbortSignal) => Request | Promise<Request>;
  /** The playlist's segments, in order, or null before there is one. */
  fragments: () => ReadonlyArray<ListedFragment> | null;
  /** Where the picture is, seconds, or null with no picture yet. */
  playhead: () => number | null;
  /** What is held, by URL: [start, end, bytes]. Kept by this loader. */
  held: Map<string, HeldSegment>;
  /** How much may be kept, bytes. */
  memoryLimitBytes: () => number;
  /**
   * Whether this segment may be fetched now; true unless it says. The player
   * holds off one far enough ahead while another player needs the bot's
   * upload more, or one another player sharing Discord's cache
   * will have fetched first (Player's mayFetch). Asked again every second.
   */
  mayFetch?: (segment: LoaderSegment) => boolean;
  /**
   * When bytes last came in for this segment by a way the loader can't see,
   * on its clock (now): a segment in parts hands over its first part's bytes
   * and then the rest at once (lib/segmentParts partBytesAt). A download
   * with bytes coming in there isn't stalled.
   */
  bytesAt?: (url: string) => number | undefined;
  windowS?: number;
  stallMs?: number;
  retries?: number;
  /** Tests: the fetch and the clock. */
  fetch?: (request: Request) => Promise<Response>;
  now?: () => number;
}

/** How a segment came: when its download started, first answered and ended. */
interface Timing {
  startedAt: number;
  firstByteAt: number;
  endedAt: number;
}

interface Waiter {
  resolve: (data: ArrayBuffer, timing: Timing) => void;
  reject: (error: LoadError) => void;
}

interface Download {
  segment: LoaderSegment;
  controller: AbortController;
  waiters: Set<Waiter>;
  startedAt: number;
  firstByteAt: number;
  lastByteAt: number;
  received: number;
  /** Called off by this loader: its end is no failure. */
  calledOff: boolean;
}

interface Kept extends Timing {
  data: ArrayBuffer;
}

export class SegmentLoader {
  private readonly opts: Required<Omit<SegmentLoaderOptions, "fetch" | "now" | "mayFetch" | "bytesAt">> & Pick<SegmentLoaderOptions, "fetch" | "now" | "mayFetch" | "bytesAt">;
  private readonly downloads = new Map<string, Download>();
  private readonly kept = new Map<string, Kept>();
  /** Failed tries by URL, and when the next may start. */
  private readonly failures = new Map<string, { count: number; retryAt: number }>();
  /** Segments hls.js is waiting on, by URL. */
  private readonly asked = new Map<string, { segment: LoaderSegment; waiters: Set<Waiter> }>();
  private readonly listeners: { [K in keyof SegmentLoaderEvents]: Set<SegmentLoaderEvents[K]> } = {
    onSegmentStart: new Set(), onSegmentLoaded: new Set(), onSegmentError: new Set(), onSegmentAbort: new Set(), onChunkDownloaded: new Set(),
  };
  private slotCount = 3;
  private timer: ReturnType<typeof setInterval> | null = null;
  private scheduled = false;
  private destroyed = false;
  private keptBytes = 0;

  constructor(options: SegmentLoaderOptions) {
    this.opts = { windowS: WINDOW_S, stallMs: STALL_MS, retries: RETRIES, ...options };
    this.timer = setInterval(() => this.process(), 1_000);
  }

  addEventListener<K extends keyof SegmentLoaderEvents>(name: K, listener: SegmentLoaderEvents[K]): void {
    this.listeners[name].add(listener);
  }

  /** Downloads at once. */
  get slots(): number {
    return this.slotCount;
  }
  /**
   * Fewer than are running, and the ones furthest ahead that nothing waits
   * on give way at once, as they would to a segment due sooner. A copied
   * stream's loader starts at three and drops to one as its playlist comes
   * in (Player applyHttpSlots), but hls.js asks for its first segment before
   * the player hears of the playlist: three segments had started, and went
   * on beside the one the picture needed, each in all its parts. On 16
   * December, over HTTP/2 as through Discord's proxy, a skip's segment came
   * in 26 s after it was asked, sharing an 8 Mbps connection with the two
   * after it; the browser's six downloads at a time over HTTP/1.1 had hidden
   * it, the first segment's parts going first.
   */
  set slots(n: number) {
    const next = Math.max(1, Math.round(n));
    if (next === this.slotCount) return;
    this.slotCount = next;
    while (this.downloads.size > this.slotCount) {
      const give = this.furthestAheadAfter(-Infinity);
      if (!give) break;
      this.callOff(give);
    }
    this.schedule();
  }

  /** Bytes in so far of this segment's download under way, or undefined
   *  with none. A segment in parts counts only its first part's here until
   *  that is in (lib/segmentParts segmentProgress has the rest). */
  receivedOf(url: string): number | undefined {
    return this.downloads.get(url)?.received;
  }

  /**
   * The segments hls.js has asked for and waits on, under way or not: where
   * its loading is. One asked for can wait to start (opts.mayFetch: behind
   * another player sharing its cache, say) — see Player's skip back.
   */
  waitedOn(): LoaderSegment[] {
    return [...this.asked.values()].map((a) => a.segment);
  }

  /** The segments downloading now, in the film's order. */
  underWay(): LoaderSegment[] {
    return [...this.downloads.values()].map((d) => d.segment).sort((a, b) => a.startTime - b.startTime);
  }

  /** What is kept in memory, for the health log. */
  storage(): { bytes: number; segments: number; limitBytes: number } {
    return { bytes: this.keptBytes, segments: this.kept.size, limitBytes: this.opts.memoryLimitBytes() };
  }

  /** Look at the queue now: the playhead moved, a slot freed. */
  schedule(): void {
    if (this.scheduled || this.destroyed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.process();
    });
  }

  /** hls.js's fragment loader, for its `fLoader` setting. */
  fragmentLoader(): new (config: HlsConfig) => Loader<FragmentLoaderContext> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const owner = this;
    return class SegmentFragmentLoader implements Loader<FragmentLoaderContext> {
      context: FragmentLoaderContext | null = null;
      stats: LoaderStats = freshStats();
      private readonly config: HlsConfig;
      private fallback: Loader<LoaderContext> | null = null;
      private waiter: Waiter | null = null;
      private url = "";
      private callbacks: LoaderCallbacks<FragmentLoaderContext> | null = null;

      constructor(config: HlsConfig) {
        this.config = config;
      }

      load(context: FragmentLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<FragmentLoaderContext>): void {
        this.context = context;
        this.callbacks = callbacks;
        const frag = context.frag;
        // An init segment, or a byte range of a file: hls.js's own loader,
        // with its xhrSetup (the screen an ffmpeg stream's init is for).
        if (frag.sn === "initSegment" || !!context.rangeEnd) {
          const Default = this.config.loader as unknown as new (c: HlsConfig) => Loader<LoaderContext>;
          this.fallback = new Default(this.config);
          this.fallback.stats = this.stats;
          this.fallback.load(context as LoaderContext, config, callbacks as unknown as LoaderCallbacks<LoaderContext>);
          return;
        }
        const stats = this.stats;
        stats.loading.start = performance.now();
        this.url = context.url;
        this.waiter = {
          resolve: (data, timing) => {
            this.waiter = null;
            // As long as its download took, ending now: one long in hand
            // came at the speed it came at, not in no time.
            const now = performance.now();
            const tookMs = Math.max(1, timing.endedAt - timing.startedAt);
            const firstMs = Math.min(tookMs, Math.max(0, timing.firstByteAt - timing.startedAt));
            stats.loading = { start: now - tookMs, first: now - tookMs + firstMs, end: now };
            stats.total = data.byteLength;
            stats.loaded = data.byteLength;
            callbacks.onSuccess({ url: context.url, data }, stats, context, null);
          },
          reject: (error) => {
            this.waiter = null;
            callbacks.onError({ code: 0, text: error.status ? `${error.message} (HTTP ${error.status})` : error.message || error.type }, context, null, stats);
          },
        };
        owner.ask({ url: context.url, externalId: frag.sn, startTime: frag.start, endTime: frag.start + frag.duration }, this.waiter);
      }

      abort(): void {
        if (this.fallback) {
          this.fallback.abort();
          return;
        }
        if (this.waiter) {
          owner.release(this.url, this.waiter);
          this.waiter = null;
          this.stats.aborted = true;
          if (this.context) this.callbacks?.onAbort?.(this.stats, this.context, null);
        }
      }

      destroy(): void {
        if (this.fallback) {
          this.fallback.destroy();
          this.fallback = null;
        }
        if (this.waiter) owner.release(this.url, this.waiter);
        this.waiter = null;
        this.callbacks = null;
        this.context = null;
      }
    };
  }

  /** hls.js wants this segment: from memory, the download under way, or a new one. */
  ask(segment: LoaderSegment, waiter: Waiter): void {
    if (this.destroyed) return;
    const kept = this.kept.get(segment.url);
    if (kept) {
      // A copy: hls.js hands what it is given to its worker, and the original
      // would be gone from here.
      const data = kept.data.slice(0);
      // The test player's stand-in for a heavy picture's decode from its
      // keyframe (test/sync-player ?heldMs=).
      const heldMs = (globalThis as { __pdtHeldMs?: number }).__pdtHeldMs;
      if (heldMs) setTimeout(() => { if (!this.destroyed) waiter.resolve(data, kept); }, heldMs);
      else queueMicrotask(() => waiter.resolve(data, kept));
      return;
    }
    const entry = this.asked.get(segment.url) ?? { segment, waiters: new Set<Waiter>() };
    entry.waiters.add(waiter);
    this.asked.set(segment.url, entry);
    // Asked again after it failed for good: hls.js's own try, from the start.
    const failed = this.failures.get(segment.url);
    if (failed && failed.count >= this.opts.retries) this.failures.delete(segment.url);
    const running = this.downloads.get(segment.url);
    if (running) running.waiters.add(waiter);
    this.process();
  }

  /** hls.js no longer waits on this. The download, if any, goes on while the
   *  segment is in the window. */
  release(url: string, waiter: Waiter): void {
    const entry = this.asked.get(url);
    if (entry) {
      entry.waiters.delete(waiter);
      if (entry.waiters.size === 0) this.asked.delete(url);
    }
    this.downloads.get(url)?.waiters.delete(waiter);
    this.schedule();
  }

  /**
   * Let go of the stream the player has gone on from into another (Player,
   * carrying on through a server restart): every download, which is of it,
   * and what is held of it from `fromS` on, which the browser hasn't taken
   * and hls.js, listing the new stream's segments, will never ask for. Kept,
   * it counted as picture in hand that wasn't. What is held from before
   * `fromS` stays, for going back over.
   */
  forgetFrom(fromS: number): void {
    for (const d of [...this.downloads.values()]) this.callOff(d);
    this.failures.clear();
    for (const [url, [start]] of [...this.opts.held]) {
      if (start < fromS) continue;
      this.opts.held.delete(url);
      const kept = this.kept.get(url);
      if (kept) this.keptBytes -= kept.data.byteLength;
      this.kept.delete(url);
    }
    this.schedule();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    for (const d of [...this.downloads.values()]) {
      d.calledOff = true;
      d.controller.abort();
    }
    this.downloads.clear();
    this.asked.clear();
    this.kept.clear();
    this.keptBytes = 0;
    for (const set of Object.values(this.listeners)) set.clear();
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : performance.now();
  }

  private emit<K extends keyof SegmentLoaderEvents>(name: K, ...args: Parameters<SegmentLoaderEvents[K]>): void {
    for (const listener of this.listeners[name]) {
      try {
        (listener as (...a: Parameters<SegmentLoaderEvents[K]>) => void)(...args);
      } catch {
        // A listener's trouble is its own.
      }
    }
  }

  /**
   * What should be downloading, in the order the picture needs it: what
   * hls.js waits on, then the window ahead of the playhead — from the
   * playhead, or from what hls.js asked for when that is somewhere else (a
   * start, a skip, before the picture is there).
   */
  private queue(): LoaderSegment[] {
    const out: LoaderSegment[] = [];
    const seen = new Set<string>();
    const askedFirst = [...this.asked.values()].map((a) => a.segment).sort((a, b) => a.startTime - b.startTime);
    for (const s of askedFirst) {
      out.push(s);
      seen.add(s.url);
    }
    const fragments = this.opts.fragments();
    if (!fragments?.length) return out;
    const anchor = this.anchor(askedFirst[0]);
    if (anchor === null) return out;
    const until = anchor + this.opts.windowS;
    for (const f of fragments) {
      if (f.start >= until) break;
      if (f.start + f.duration <= anchor + 0.05 || seen.has(f.url)) continue;
      // A gap lists nothing to fetch (hls.js never asks for one), and all of
      // a stream's share one URL. A player gone on into a new stream stands
      // in what that stream lists as a gap, before where it starts: on 17
      // December both players asked for it six times, answered 404.
      if (f.gap) continue;
      out.push({ url: f.url, externalId: f.sn, startTime: f.start, endTime: f.start + f.duration });
    }
    return out;
  }

  private anchor(asked: LoaderSegment | undefined): number | null {
    const playhead = this.opts.playhead();
    if (playhead === null) return asked ? asked.startTime : null;
    // hls.js asking for something well away from the picture: a skip or a
    // start somewhere, the picture not there yet.
    if (asked && (asked.endTime <= playhead || asked.startTime > playhead + this.opts.windowS)) return asked.startTime;
    return playhead;
  }

  private process(): void {
    if (this.destroyed) return;
    const now = this.now();
    // No bytes for too long: called off, and asked again.
    for (const d of [...this.downloads.values()]) {
      const lastBytes = Math.max(d.lastByteAt || d.startedAt, this.opts.bytesAt?.(d.segment.url) ?? 0);
      if (now - lastBytes > this.opts.stallMs) {
        this.callOff(d, { type: "bytes-receiving-timeout", message: `no bytes for ${Math.round(this.opts.stallMs / 1000)} s` });
      }
    }
    const queue = this.queue();
    const wanted = new Set(queue.map((s) => s.url));
    // Out of the window and nobody waiting on it: called off.
    for (const d of [...this.downloads.values()]) {
      if (d.waiters.size === 0 && !wanted.has(d.segment.url)) this.callOff(d);
    }
    for (const segment of queue) {
      if (this.kept.has(segment.url) || this.downloads.has(segment.url)) continue;
      const askedFor = this.asked.has(segment.url);
      const failed = this.failures.get(segment.url);
      if (failed && (failed.count >= this.opts.retries || now < failed.retryAt)) continue;
      if (this.opts.mayFetch && !this.opts.mayFetch(segment)) continue;
      if (this.downloads.size >= this.slotCount) {
        // Every slot taken: the one furthest ahead after this gives way to it.
        const give = this.furthestAheadAfter(segment.startTime);
        if (!give) break;
        this.callOff(give);
      }
      this.start(segment, askedFor ? this.asked.get(segment.url)!.waiters : new Set());
    }
  }

  /** The download furthest ahead that starts after `t`, nobody waiting on it. */
  private furthestAheadAfter(t: number): Download | null {
    let found: Download | null = null;
    for (const d of this.downloads.values()) {
      if (d.waiters.size > 0 || d.segment.startTime <= t) continue;
      if (!found || d.segment.startTime > found.segment.startTime) found = d;
    }
    return found;
  }

  private start(segment: LoaderSegment, waiters: Set<Waiter>): void {
    const startedAt = this.now();
    const d: Download = {
      segment, controller: new AbortController(), waiters: new Set(waiters), startedAt, firstByteAt: 0, lastByteAt: 0, received: 0, calledOff: false,
    };
    this.downloads.set(segment.url, d);
    this.emit("onSegmentStart", { segment });
    void this.run(d);
  }

  private async run(d: Download): Promise<void> {
    const chunks: Uint8Array[] = [];
    try {
      const request = await this.opts.requestFor(d.segment.url, d.controller.signal);
      const response = await (this.opts.fetch ?? ((r: Request) => fetch(r)))(request);
      if (d.calledOff) return;
      if (!response.ok) {
        throw Object.assign(new Error(response.statusText || `HTTP ${response.status}`), { loadError: { type: "http-error", message: response.statusText || "HTTP error", status: response.status } as LoadError });
      }
      const expected = Number(response.headers.get("content-length")) || 0;
      d.firstByteAt = this.now();
      d.lastByteAt = d.firstByteAt;
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (d.calledOff) {
            void reader.cancel().catch(() => {});
            return;
          }
          if (done) break;
          if (!value?.byteLength) continue;
          chunks.push(value);
          d.received += value.byteLength;
          d.lastByteAt = this.now();
          this.emit("onChunkDownloaded", value.byteLength);
        }
      } else {
        const whole = new Uint8Array(await response.arrayBuffer());
        if (d.calledOff) return;
        chunks.push(whole);
        d.received = whole.byteLength;
        this.emit("onChunkDownloaded", whole.byteLength);
      }
      if (expected > 0 && d.received !== expected) {
        throw Object.assign(new Error("short"), { loadError: { type: "bytes-mismatch", message: `${d.received} bytes, expected ${expected}` } as LoadError });
      }
      this.finish(d, join(chunks, d.received));
    } catch (err) {
      if (d.calledOff) return;
      const loadError = (err as { loadError?: LoadError }).loadError
        ?? { type: "network-error" as const, message: err instanceof Error ? err.message : String(err) };
      this.fail(d, loadError);
    }
  }

  private finish(d: Download, data: ArrayBuffer): void {
    if (this.downloads.get(d.segment.url) !== d) return;
    this.downloads.delete(d.segment.url);
    this.failures.delete(d.segment.url);
    const endedAt = this.now();
    const { url, startTime, endTime } = d.segment;
    if (!this.destroyed) {
      this.kept.set(url, { data, startedAt: d.startedAt, firstByteAt: d.firstByteAt, endedAt });
      const was = this.opts.held.get(url);
      if (was) this.keptBytes -= was[2];
      this.opts.held.set(url, [startTime, endTime, data.byteLength]);
      this.keptBytes += data.byteLength;
    }
    this.emit("onSegmentLoaded", { segmentUrl: url, bytesLength: data.byteLength, segment: d.segment });
    const waiting = this.asked.get(url);
    this.asked.delete(url);
    const timing = { startedAt: d.startedAt, firstByteAt: d.firstByteAt, endedAt };
    // Each its own copy: the kept one stays whole (see ask).
    for (const w of new Set([...d.waiters, ...(waiting?.waiters ?? [])])) w.resolve(data.slice(0), timing);
    this.makeRoom();
    this.process();
  }

  private fail(d: Download, error: LoadError): void {
    if (this.downloads.get(d.segment.url) !== d) return;
    this.downloads.delete(d.segment.url);
    const was = this.failures.get(d.segment.url);
    const count = (was?.count ?? 0) + 1;
    this.failures.set(d.segment.url, { count, retryAt: this.now() + 500 * 2 ** (count - 1) });
    this.emit("onSegmentError", { segment: d.segment, error });
    if (count >= this.opts.retries) {
      // Left to hls.js: the waiters hear it failed.
      const waiting = this.asked.get(d.segment.url);
      this.asked.delete(d.segment.url);
      for (const w of new Set([...d.waiters, ...(waiting?.waiters ?? [])])) w.reject(error);
    } else if (this.timer !== null) {
      // Asked again once its wait is over; the waiters wait on (they are in `asked`).
      setTimeout(() => this.process(), 500 * 2 ** (count - 1) + 10);
    }
    this.process();
  }

  /** Call a download off: out of the window, giving way, or stalled (`error`). */
  private callOff(d: Download, error?: LoadError): void {
    if (this.downloads.get(d.segment.url) !== d) return;
    d.calledOff = true;
    d.controller.abort();
    if (error) {
      // A stall: a failure, tried again.
      this.fail(d, error);
      return;
    }
    this.downloads.delete(d.segment.url);
    this.emit("onSegmentAbort", { segment: d.segment });
  }

  /** Over the memory limit: what the playhead has passed goes, the earliest first. */
  private makeRoom(): void {
    const limit = this.opts.memoryLimitBytes();
    if (this.keptBytes <= limit) return;
    const playhead = this.opts.playhead();
    if (playhead === null) return;
    const before = new Set(this.opts.held.keys());
    forgetEvicted(this.opts.held, playhead, limit);
    for (const url of before) {
      if (this.opts.held.has(url)) continue;
      const kept = this.kept.get(url);
      if (kept) this.keptBytes -= kept.data.byteLength;
      this.kept.delete(url);
    }
  }
}

function join(chunks: Uint8Array[], total: number): ArrayBuffer {
  if (chunks.length === 1 && chunks[0].byteOffset === 0 && chunks[0].byteLength === chunks[0].buffer.byteLength) {
    return chunks[0].buffer as ArrayBuffer;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out.buffer;
}

function freshStats(): LoaderStats {
  return {
    aborted: false,
    chunkCount: 0,
    loading: { start: 0, first: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    // 1 and 1 until it is in: hls.js's ABR, watching a download's progress,
    // sees nothing to act on (there is one level).
    total: 1,
    loaded: 1,
    bwEstimate: 0,
    retry: 0,
  };
}
