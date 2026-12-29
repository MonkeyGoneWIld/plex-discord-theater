/**
 * A copied segment fetched as several downloads at once.
 *
 * Each download from the bot runs through Discord's proxy at its own pace — 7
 * to 25 Mbps, however many others run beside it — and a copied segment is a
 * whole keyframe interval at the film's own bitrate: 7 MB for The Count of
 * Monte Cristo, 28 MB for a Blu-ray. As one download, the first segment of a
 * stream took 7 to 28 seconds, and it was the one the picture waited on.
 *
 * So a segment whose size the playlist states (`n=` on its URL — the server's
 * direct-stream.ts) is asked for in parts (`part=i&parts=k`), and handed to the
 * segment loader as the single response it asked for: the parts in order, each
 * passed on as it arrives once those before it are in.
 *
 * A segment is always split the same way, whatever else is downloading — its
 * parts' URLs are the same however it is fetched — and what changes is how
 * many of them download at once (`atOnce`). The bot's answers stay in the
 * browser's cache for five minutes, and the page that comes after this one —
 * Discord's pop-out reloads the activity — finds there what this one fetched,
 * but only under the same URLs: on 13 October each page back from a pop-out
 * asked for its first segment in eight parts where the page before had
 * fetched it in four, and had all 26 to 28 MB of it again from the bot, while
 * the segments after it came out of the cache in no time.
 */
import { keepSegment, keepingSegments, keptSegment, roomToKeep } from "./segmentKeep";

/** About how big each part is. Small enough that even a short segment is
 *  split, since every part runs at a download's pace. It was 500 KB: on 28
 *  October each download ran at 0.7 to 1 Mbps in a start's first seconds,
 *  and Bad Santa's 1.3 MB segments, in three parts, came in at 2.2 Mbps —
 *  under the film's own 2.6 — so its picture waited 9 seconds to start. At
 *  150 KB a segment comes in two to three times as fast as it plays, up to
 *  the thirty-two parts the bot splits one into. */
const PART_BYTES = 150_000;
/**
 * Parts per segment at most: as many as the bot will split one into
 * (MAX_SEGMENT_PARTS). All of them download at once for a segment fetched on
 * its own — the one a stream's picture waits on — or the one the picture
 * needs next (see Player's partsAtOnce).
 *
 * It was 8, of 1 MB each. On 23 October, for the first twenty seconds of a
 * start and of a skip on a 20 Mbps copy, every download ran at the same 1.2
 * to 2 Mbps whatever ran beside it, and the segment the picture waited on
 * came in as fast as its parts added up to: 8.2 Mbps in seven parts, 5.9 in
 * five, 2.8 in three. The picture waited 13 seconds to start, and 9 after
 * the skip. A minute later the same connection ran 43 to 55 Mbps with more
 * downloads at once.
 *
 * Then 16. On 6 November Steins;Gate's sixth segment, 106 MB in 11.8 s, came
 * in pieces of about 12 MB (the server's split-segment.ts), each in sixteen
 * parts of 750 KB, and over a connection like Discord's proxy
 * (test/start-speed.html) the picture stopped there for 26 s. A part takes a
 * second and more to get going and runs at about 2 Mbps after, so sixteen
 * came to about 22 Mbps — as downloads of 5 MB or more in sixteen parts did
 * through the proxy, 22.2 at the median, 3 to 6 November. A viewer's
 * downloads ran faster together the more parts were in flight: 12.6 Mbps at
 * the median with 12 to 17, 17.4 with 21 to 25, 21.7 with 25 to 33 (1,835
 * downloads). In thirty-two parts the stretch stopped for 7.3 s, the film
 * started in 7.5 s, not 10.5, and played its first 45 s in 60 s, not 82;
 * over a slower connection, 25 Mbps in all, it stopped for 29.5 s, not 43,
 * and started in 12.7 s, not 15.3.
 */
export const MAX_PARTS = 32;
/** Parts of a segment downloading at once beside another segment: two
 *  segments' worth is as many downloads as one on its own. */
export const PARTS_AT_ONCE_BESIDE = 8;

export function partsFor(bytes: number, most = MAX_PARTS): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 1;
  return Math.max(1, Math.min(most, Math.ceil(bytes / PART_BYTES)));
}

/** Where each part starts and ends: the split the server's segmentPart makes. */
export function partBounds(bytes: number, parts: number): Array<[number, number]> {
  return Array.from({ length: parts }, (_, i) => [
    Math.floor((bytes * i) / parts),
    Math.floor((bytes * (i + 1)) / parts),
  ]);
}

/** The size the playlist gave a segment, from its URL; null for one it didn't. */
export function segmentBytesOf(url: string): number | null {
  const m = url.match(/[?&]n=(\d+)(?:&|#|$)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function partUrl(url: string, part: number, parts: number): string {
  const hash = url.indexOf("#");
  const base = hash < 0 ? url : url.slice(0, hash);
  return `${base}${base.includes("?") ? "&" : "?"}part=${part}&parts=${parts}`;
}

/** How long the bot lets the browser keep a segment (its Cache-Control), less
 *  a little: past it, a fetch asks the bot again whatever the cache holds. */
const KEPT_FOR_MS = 280_000;

/**
 * Whether the browser holds the whole of `url`, a segment, without asking the
 * bot for any of it: kept by this page or the one before (lib/segmentKeep),
 * or in its own cache as this page would fetch it — every part of one fetched
 * in parts. A page back from Discord's pop-out finds there what the page
 * before fetched, for five minutes, unless the cache has let some of it go:
 * on 14 October three pages back found their first 30 to 40 seconds there,
 * and one found nothing.
 */
export async function inBrowserCache(url: string, fetchFn: Fetch = (i, o) => fetch(i, o)): Promise<boolean> {
  const kept = await keptSegment(url);
  if (kept) {
    kept.body?.cancel().catch(() => {});
    return true;
  }
  const bytes = segmentBytesOf(url);
  const parts = bytes === null ? 1 : partsFor(bytes);
  const urls = parts > 1 ? Array.from({ length: parts }, (_, i) => partUrl(url, i, parts)) : [url];
  const held = await Promise.all(urls.map(async (u) => {
    try {
      const r = await fetchFn(u, { cache: "only-if-cached", mode: "same-origin" });
      r.body?.cancel().catch(() => {});
      // Held, but kept past what the bot allows is asked for again.
      const at = Date.parse(r.headers.get("date") ?? "");
      return r.ok && !(Date.now() - at > KEPT_FOR_MS);
    } catch {
      return false;
    }
  }));
  return held.every(Boolean);
}

/** How a download in parts is going, all parts together. */
export interface PartsProgress {
  received: number;
  total: number;
  /** performance.now() when it began. */
  startedAt: number;
  /** performance.now() when any of its parts last had bytes; 0 before. */
  lastByteAt: number;
}

/** How many of a download's parts may run at once — asked again whenever it
 *  could start another. Anything over its parts is all of them. */
export type PartsAtOnce = () => number;

const marked = new WeakMap<Request, { key: string; bytes: number; parts: number; atOnce?: PartsAtOnce }>();
/** Requests for a whole segment, to be answered from what is kept and kept — see keepLater. */
const keepable = new WeakSet<Request>();
const progress = new Map<string, PartsProgress>();
/** performance.now() when any download in parts last had bytes — see partBytesAt. */
let lastPartBytesAt = 0;
/** The most parts of each recent download that ran at once, for the log — see partsPeak. */
const peaks = new Map<string, number>();
const PEAKS_KEPT = 64;
function notePeak(key: string, running: number): void {
  if (running <= (peaks.get(key) ?? 0)) return;
  peaks.delete(key);
  peaks.set(key, running);
  if (peaks.size > PEAKS_KEPT) peaks.delete(peaks.keys().next().value!);
}
/** How long each recent download in parts waited for its first answer, ms, for the log — see firstByteMs. */
const firstBytes = new Map<string, number>();
function noteFirstByte(key: string, ms: number): void {
  firstBytes.delete(key);
  firstBytes.set(key, ms);
  if (firstBytes.size > PEAKS_KEPT) firstBytes.delete(firstBytes.keys().next().value!);
}
/**
 * What Discord's cache said of each recent segment, for the log — see
 * edgeCacheOf. Counts of its answers (CF-Cache-Status), a part each.
 */
const edgeAnswers = new Map<string, { hit: number; of: number; said: string }>();
/** What each recent segment had from Discord's cache, in bytes, until it is asked for — see takeEdgeBytes. */
const edgeBytes = new Map<string, { bytes: number; hitBytes: number }>();
/** Every answer of Discord's cache since this stream started, and their bytes — see edgeTotals. */
const edgeSum = { hit: 0, of: 0, hitBytes: 0, bytes: 0 };
/** The Cloudflare location the last answer came through — see edgeColo. */
let colo: string | null = null;
/**
 * The answers noted lately, by the number Cloudflare gives each (CF-Ray). One
 * out of the browser's own cache says again what it said when it came in, that
 * number included, and is no answer of Discord's cache. How fast it came can't
 * tell: until 29 December one faster than 200 Mbps was taken to be out of the
 * browser's cache, and Discord's sends most of its own faster than that. Of a
 * viewer with 1,384 of 1,398 MB from it, the room was told of 293.
 */
const raysSeen = new Set<string>();
const RAYS_KEPT = 4_000;
function noteEdge(key: string, response: Response): void {
  // "8f2c3b1a9d0e1234-DXB": the location's airport code, last.
  const ray = /^(.*)-([A-Z]{3})$/.exec(response.headers.get("cf-ray") ?? "");
  if (ray) {
    if (raysSeen.has(ray[1]!)) return;
    raysSeen.add(ray[1]!);
    if (raysSeen.size > RAYS_KEPT) raysSeen.delete(raysSeen.values().next().value!);
    colo = ray[2]!;
  }
  const said = response.headers.get("cf-cache-status");
  if (!said) return;
  const bytes = Number(response.headers.get("content-length")) || 0;
  edgeSum.of++;
  edgeSum.bytes += bytes;
  if (said === "HIT") {
    edgeSum.hit++;
    edgeSum.hitBytes += bytes;
  }
  const sofar = edgeBytes.get(key) ?? { bytes: 0, hitBytes: 0 };
  edgeBytes.delete(key);
  edgeBytes.set(key, { bytes: sofar.bytes + bytes, hitBytes: sofar.hitBytes + (said === "HIT" ? bytes : 0) });
  if (edgeBytes.size > PEAKS_KEPT) edgeBytes.delete(edgeBytes.keys().next().value!);
  const was = edgeAnswers.get(key) ?? { hit: 0, of: 0, said };
  edgeAnswers.delete(key);
  edgeAnswers.set(key, { hit: was.hit + (said === "HIT" ? 1 : 0), of: was.of + 1, said });
  if (edgeAnswers.size > PEAKS_KEPT) edgeAnswers.delete(edgeAnswers.keys().next().value!);
}
/**
 * What Discord's cache (the Cloudflare in front of the Activity: the server's
 * EDGE_SEGMENT_ROUTE) said of a segment the last time it was fetched — "HIT",
 * "MISS", "3/8 HIT" for one in parts — or undefined when nothing came through
 * it (no such header: the bot reached without Discord's proxy, as from a
 * browser outside Discord).
 */
export function edgeCacheOf(key: string): string | undefined {
  const a = edgeAnswers.get(key);
  if (!a) return undefined;
  if (a.of === 1) return a.said;
  return a.hit === a.of ? "HIT" : a.hit === 0 ? a.said : `${a.hit}/${a.of} HIT`;
}
/**
 * What this download of a segment came to in bytes, and what of them Discord's
 * cache answered; null where nothing came through it. Told once: the room
 * learns from it who shares a cache (the server's cache-links.ts), and a
 * segment out of this browser's own cache later isn't another.
 */
export function takeEdgeBytes(key: string): { bytes: number; hitBytes: number } | null {
  const had = edgeBytes.get(key) ?? null;
  edgeBytes.delete(key);
  return had && had.bytes > 0 ? had : null;
}
/**
 * What Discord's cache has said since this stream started, for the health log:
 * its answers (a part or a whole segment each), how many were HITs, and
 * their bytes as their Content-Length gave them. The "segment in" log covers
 * a stream's first four segments only; this covers the film.
 */
export function edgeTotals(): { hit: number; of: number; hitBytes: number; bytes: number } {
  return { ...edgeSum };
}
/**
 * The Cloudflare location this player's segments come through (its airport
 * code, from CF-Ray), or null where they don't (no Discord proxy). Players
 * behind one share Discord's cache, and so do some locations (the server's
 * cache-links.ts, trailFor).
 */
export function edgeColo(): string | null {
  return colo;
}

/** A new stream: its Discord cache figures start from nothing. */
export function resetEdgeTotals(): void {
  Object.assign(edgeSum, { hit: 0, of: 0, hitBytes: 0, bytes: 0 });
}
/** Each download in parts under way: how many of its parts are coming in, and how many haven't been asked for — see partsUnderWay. */
const underWay = new Map<string, { running: number; waiting: number }>();
export function partsUnderWay(key: string): { running: number; waiting: number } | undefined {
  return underWay.get(key);
}
/** Parts coming in now, of every download, and the same added up over time — see takePartsInFlight. */
const flight = { now: 0, ms: 0, at: 0, since: 0 };
function partsInFlightBy(change: number): void {
  const at = performance.now();
  flight.ms += flight.now * (at - flight.at);
  flight.at = at;
  flight.now += change;
}
/** How many parts were coming in at once, on average, since this was last asked: for the health log. */
export function takePartsInFlight(): number {
  partsInFlightBy(0);
  const average = flight.at > flight.since ? flight.ms / (flight.at - flight.since) : 0;
  flight.ms = 0;
  flight.since = flight.at;
  return average;
}
/** Every download in parts under way: each one's way of starting more of its parts — see pumpSegmentParts. */
const pumps = new Set<() => void>();

/**
 * Have `fetch` — once installSegmentParts has wrapped it — fetch this request
 * in parts, `atOnce` of them at a time (all of them, unless it says). `key`
 * names the segment for segmentProgress: its URL, as the segment loader names it.
 */
export function fetchInPartsLater(request: Request, key: string, bytes: number, atOnce?: PartsAtOnce): Request {
  const parts = partsFor(bytes);
  if (parts > 1) marked.set(request, { key, bytes, parts, atOnce });
  return request;
}

/**
 * Have `fetch` — once installSegmentParts has wrapped it — answer this
 * request, a whole segment, from what this page or the one before it kept
 * (lib/segmentKeep), and keep what it fetches. Before fetchInPartsLater or
 * without it: either way it is the request that is marked.
 */
export function keepLater(request: Request): Request {
  keepable.add(request);
  return request;
}

/**
 * Start more parts of the downloads under way, wherever one may now have more
 * at once than it has — the segment beside the one the picture needed is the
 * one it needs, say. Each also looks for itself whenever a part of it is in.
 */
export function pumpSegmentParts(): void {
  for (const pump of [...pumps]) pump();
}

/** The most of a segment's parts that downloaded at once, the last time it was fetched in parts. */
export function partsPeak(key: string): number | undefined {
  return peaks.get(key);
}

/** How long a segment fetched in parts waited for its first part's answer,
 *  ms, the last time: a wait long beside the time its bytes then took is
 *  the way to the bot slow to answer, not short of speed. */
export function firstByteMs(key: string): number | undefined {
  return firstBytes.get(key);
}

/** How the download of a segment in parts is going, while it runs. */
export function segmentProgress(key: string): PartsProgress | undefined {
  return progress.get(key);
}

/**
 * When bytes last came in for a segment in parts, performance.now(), or for
 * any of them with no key; undefined for none. What reads a segment in parts
 * sees its first part's bytes and then the rest at once: its parts run side
 * by side, every one a share of the connection, and the first is in only a
 * little before the last. Over HTTP/2, as through Discord's proxy, all of a
 * segment's parts run together, and the first part's bytes came seven
 * seconds apart while the segment came in at the connection's whole speed
 * (16 December): a skip waiting on it gave up for want of bytes.
 */
export function partBytesAt(key?: string): number | undefined {
  if (key === undefined) return lastPartBytesAt || undefined;
  return progress.get(key)?.lastByteAt || undefined;
}

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Wrap `target.fetch` so the requests fetchInPartsLater marked are fetched in
 * parts. Everything else passes straight through. Once per window.
 */
export function installSegmentParts(target: { fetch: Fetch } = window): void {
  const current = target.fetch as Fetch & { segmentParts?: true };
  if (current.segmentParts) return;
  const native = current.bind(target);
  const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
    const mark = input instanceof Request ? marked.get(input) : undefined;
    if (input instanceof Request && !init && keepable.has(input)) return fetchKeeping(native, input, mark);
    if (!mark || init) return native(input, init);
    return fetchInParts(native, input as Request, mark.bytes, mark.parts, mark.key, mark.atOnce);
  }) as Fetch & { segmentParts?: true };
  wrapped.segmentParts = true;
  target.fetch = wrapped;
}

/**
 * A whole segment: what is kept of it, or fetched — in parts if it is marked
 * so — and kept as it is handed on.
 */
/**
 * The status of the last answer that wasn't a segment, by its URL. A failed
 * download's error says only "http-error", with the status text for its
 * message — empty over HTTP/2 — so its log never said what came back
 * (Verity, 18 November: the same segment refused again and again, and no
 * telling by whom or how).
 */
const refused = new Map<string, number>();
let lastRefused: { url: string; status: number; at: number } | null = null;

/** What the last refusal of this segment was: its HTTP status. */
export function refusedStatus(url: string, now = Date.now()): number | undefined {
  const s = refused.get(url);
  if (s !== undefined) return s;
  // Asked for under another URL (a fresh one, or in parts): the latest, if just now.
  return lastRefused && now - lastRefused.at < 2_000 ? lastRefused.status : undefined;
}

/** Note a refusal, for refusedStatus. */
export function noteRefused(url: string, status: number, now = Date.now()): void {
  refused.delete(url);
  refused.set(url, status);
  if (refused.size > 200) refused.delete(refused.keys().next().value!);
  lastRefused = { url, status, at: now };
}

async function fetchKeeping(
  native: Fetch,
  request: Request,
  mark: { key: string; bytes: number; parts: number; atOnce?: PartsAtOnce } | undefined,
): Promise<Response> {
  const kept = await keptSegment(request.url);
  if (kept) return kept;
  const response = mark
    ? await fetchInParts(native, request, mark.bytes, mark.parts, mark.key, mark.atOnce)
    : await native(request);
  if (!mark) {
    edgeAnswers.delete(request.url);
    noteEdge(request.url, response);
  }
  if (!response.ok) noteRefused(request.url, response.status);
  if (response.status !== 200 || !response.body || !keepingSegments() || !roomToKeep()) return response;
  const [handedOn, toKeep] = response.body.tee();
  void keepSegment(request.url, toKeep, response.headers.get("Content-Type"), mark?.bytes ?? segmentBytesOf(request.url));
  return new Response(handedOn, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * Fetch `request`, a segment of `bytes` bytes, as `parts` downloads, `atOnce`
 * of them at a time — all of them unless it says, the next starting as one
 * before it is in — and answer as if it had been one: status and headers from
 * the first part, the body every part's bytes in order.
 *
 * A server that ignores the parts sends the whole segment to each. The first
 * part then runs past its share, and is taken as the whole: the others are
 * called off, whatever they had, and the rest never asked for.
 */
export async function fetchInParts(
  fetchFn: Fetch,
  request: Request,
  bytes: number,
  parts: number,
  key: string = request.url,
  atOnce: PartsAtOnce = () => parts,
): Promise<Response> {
  if (parts <= 1) {
    edgeAnswers.delete(key);
    const whole = await fetchFn(request);
    noteEdge(key, whole);
    return whole;
  }
  const bounds = partBounds(bytes, parts);
  // One per part: the engine calling off the request, or a part failing,
  // calls off all of them; a first part that turns out to be the whole
  // segment calls off only the rest.
  const stops = bounds.map(() => new AbortController());
  const stopAll = (reason?: unknown) => { for (const s of stops) s.abort(reason); };
  const onAbort = () => stopAll(request.signal.reason);
  if (request.signal.aborted) onAbort();
  else request.signal.addEventListener("abort", onAbort, { once: true });

  const status: PartsProgress = { received: 0, total: bytes, startedAt: performance.now(), lastByteAt: 0 };
  progress.set(key, status);
  /** Its parts asked for and not yet in, and those not yet asked for. */
  const mine = { running: 0, waiting: parts };
  underWay.set(key, mine);
  let pump = () => {};
  const finish = () => {
    partsInFlightBy(-mine.running);
    mine.running = 0;
    if (underWay.get(key) === mine) underWay.delete(key);
    request.signal.removeEventListener("abort", onAbort);
    pumps.delete(pump);
    if (progress.get(key) === status) progress.delete(key);
  };

  const headers = new Headers(request.headers);
  /** The parts asked for so far, in order. */
  const responses: Array<Promise<Response>> = [];
  const allowed = () => {
    const n = Math.floor(atOnce());
    return n >= 1 ? Math.min(parts, n) : 1;
  };
  /** Ask for the next part not yet asked for; its number. */
  const launch = () => {
    const i = responses.length;
    const pending = fetchFn(partUrl(request.url, i, parts), { headers, signal: stops[i].signal, cache: request.cache });
    // Nothing from one part's failure is waited on by the others.
    pending.then((r) => noteEdge(key, r), () => {});
    responses.push(pending);
    mine.running++;
    mine.waiting--;
    partsInFlightBy(1);
    return i;
  };
  peaks.delete(key);
  edgeAnswers.delete(key);
  for (const most = allowed(); responses.length < most;) launch();
  notePeak(key, mine.running);

  let first: Response;
  try {
    first = await responses[0];
    noteFirstByte(key, performance.now() - status.startedAt);
  } catch (err) {
    stopAll(err);
    finish();
    throw err;
  }
  if (!first.ok || !first.body) {
    stopAll();
    finish();
    return first;
  }

  // Every part is read as fast as it comes, whatever the engine is reading:
  // a body nobody reads is a download the browser slows down.
  const queues: Uint8Array[][] = bounds.map(() => []);
  const done: boolean[] = bounds.map(() => false);
  let current = 0;
  let whole = false;
  let failed = false;
  let out!: ReadableStreamDefaultController<Uint8Array>;

  const fail = (err: unknown) => {
    if (failed) return;
    failed = true;
    stopAll(err);
    finish();
    try { out.error(err); } catch { /* already closed */ }
  };
  const drain = () => {
    if (failed) return;
    while (current < parts) {
      const queue = queues[current];
      while (queue.length) out.enqueue(queue.shift()!);
      if (!done[current]) return;
      current = whole ? parts : current + 1;
    }
    finish();
    out.close();
  };
  const read = async (i: number, response: Response) => {
    const [from, to] = bounds[i];
    if (!response.ok || !response.body) throw new Error(`part ${i + 1} of ${parts}: HTTP ${response.status}`);
    const reader = response.body.getReader();
    let got = 0;
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      got += value.byteLength;
      status.received += value.byteLength;
      status.lastByteAt = lastPartBytesAt = performance.now();
      // The first part running past its share is a server sending the whole
      // segment: it is the whole, and the other parts aren't wanted.
      if (i === 0 && !whole && got > to - from) {
        whole = true;
        status.received = got;
        for (let j = 1; j < parts; j++) { done[j] = true; queues[j].length = 0; stops[j].abort(); }
      }
      if (whole && i !== 0) return;
      queues[i].push(value);
      drain();
    }
    const want = i === 0 && whole ? bytes : to - from;
    if (got !== want) throw new Error(`part ${i + 1} of ${parts}: ${got} bytes, expected ${want}`);
    done[i] = true;
    if (mine.running > 0) {
      mine.running--;
      partsInFlightBy(-1);
    }
    pump();
    // Its place may be another segment's (Player's partsAtOnce): looked at
    // every half second only, it stood empty meanwhile.
    pumpSegmentParts();
    drain();
  };
  const follow = (i: number) => {
    responses[i].then((response) => read(i, response)).catch((err) => {
      // The parts after a first part that was the whole are called off.
      if (whole && i !== 0) return;
      fail(err);
    });
  };
  pump = () => {
    if (failed || whole) return;
    for (const most = allowed(); responses.length < parts && mine.running < most;) follow(launch());
    notePeak(key, mine.running);
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller;
      responses.forEach((_, i) => follow(i));
      pumps.add(pump);
    },
    cancel(reason) {
      failed = true;
      stopAll(reason);
      finish();
    },
  });

  const outHeaders = new Headers(first.headers);
  outHeaders.set("Content-Length", String(bytes));
  outHeaders.delete("Content-Range");
  outHeaders.delete("Content-Encoding");
  return new Response(body, { status: 200, statusText: first.statusText, headers: outHeaders });
}
