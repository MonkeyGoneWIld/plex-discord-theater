/**
 * The stream's segment loader (lib/segmentLoader): a few downloads at once
 * ahead of the playhead, hls.js answered from memory, the next segment due
 * first, and what the playhead has passed let go only over the limit —
 * against a fake bot whose every answer the test hands out.
 */
import { SegmentLoader, type LoadError, type LoaderSegment } from "../src/lib/segmentLoader";
import type { HeldSegment } from "../src/lib/bufferAhead";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEG_S = 4;
const urlOf = (i: number) => `https://bot.test/api/plex/hls/seg.mp4?p=%2Fs%2F${String(i).padStart(5, "0")}.ts`;
const indexOf = (url: string) => Number(/(\d{5})\.ts/.exec(decodeURIComponent(url))?.[1]);
const fragments = Array.from({ length: 60 }, (_, i) => ({ url: urlOf(i), start: i * SEG_S, duration: SEG_S, sn: i }));

interface Pending {
  url: string;
  signal: AbortSignal;
  answer: (status: number, bytes?: number) => void;
  /** A body that sends nothing until told. */
  stall: () => void;
}

function rig(opts: { slots?: number; limitBytes?: number; windowS?: number; stallMs?: number; mayFetch?: (segment: LoaderSegment) => boolean } = {}) {
  let playhead: number | null = 0;
  let clock = 0;
  const pending = new Map<number, Pending>();
  const asked: number[] = [];
  const events: string[] = [];
  const held = new Map<string, HeldSegment>();
  const loader = new SegmentLoader({
    requestFor: (url, signal) => new Request(url, { signal }),
    fragments: () => fragments,
    playhead: () => playhead,
    held,
    memoryLimitBytes: () => opts.limitBytes ?? 1e12,
    windowS: opts.windowS,
    stallMs: opts.stallMs,
    mayFetch: opts.mayFetch,
    now: () => clock,
    fetch: (request) => new Promise<Response>((resolve, reject) => {
      const i = indexOf(request.url);
      asked.push(i);
      request.signal.addEventListener("abort", () => {
        if (pending.get(i)?.signal === request.signal) pending.delete(i);
        reject(new DOMException("aborted", "AbortError"));
      });
      pending.set(i, {
        url: request.url,
        signal: request.signal,
        answer: (status, bytes = 1000 + i) => {
          pending.delete(i);
          resolve(new Response(status === 200 ? new Uint8Array(bytes).fill(i & 0xff) : null, { status, headers: status === 200 ? { "content-length": String(bytes) } : {} }));
        },
        stall: () => {
          pending.delete(i);
          resolve(new Response(new ReadableStream({ start() {} }), { status: 200 }));
        },
      });
    }),
  });
  loader.slots = opts.slots ?? 3;
  loader.addEventListener("onSegmentStart", ({ segment }) => events.push(`start ${indexOf(segment.url)}`));
  loader.addEventListener("onSegmentLoaded", ({ segmentUrl }) => events.push(`loaded ${indexOf(segmentUrl)}`));
  loader.addEventListener("onSegmentAbort", ({ segment }) => events.push(`abort ${indexOf(segment.url)}`));
  loader.addEventListener("onSegmentError", ({ segment, error }) => events.push(`error ${indexOf(segment.url)} ${error.type}`));
  const process = () => (loader as unknown as { process(): void }).process();
  const running = () => [...pending.keys()].sort((a, b) => a - b);
  return {
    loader, pending, asked, events, held, process, running,
    setPlayhead: (t: number | null) => { playhead = t; },
    tick: (ms: number) => { clock += ms; },
  };
}

/** hls.js asking for segment i, as its fragment loader would. */
function want(loader: SegmentLoader, i: number) {
  const got: { data?: ArrayBuffer; error?: LoadError } = {};
  const waiter = {
    resolve: (data: ArrayBuffer) => { got.data = data; },
    reject: (error: LoadError) => { got.error = error; },
  };
  loader.ask({ url: urlOf(i), externalId: i, startTime: i * SEG_S, endTime: (i + 1) * SEG_S }, waiter);
  return { got, waiter };
}

console.log("Ahead of the playhead, so many at once");
{
  const r = rig({ slots: 3 });
  r.process();
  await sleep(1);
  check("three downloads, the next three segments", r.running(), [0, 1, 2]);
  r.loader.slots = 1;
  await sleep(1);
  // 16 December: a copied stream's first segment shared the connection with
  // the two after it, started before the slots dropped to one.
  check("the slots dropping to one, the two furthest ahead give way at once", r.running(), [0]);
  check("…called off, not left to run", r.events.filter((e) => e.startsWith("abort")), ["abort 2", "abort 1"]);
  r.pending.get(0)!.answer(200);
  await sleep(5);
  check("one at a time after the slots drop to one", r.running(), [1]);
  r.pending.get(1)!.answer(200);
  await sleep(5);
  r.pending.get(2)!.answer(200);
  await sleep(5);
  check("what came in is held, by film time", [...r.held.values()].map(([s, e]) => [s, e]), [[0, 4], [4, 8], [8, 12]]);
  r.loader.destroy();
}

console.log("\nThe slots dropping, what hls.js waits on stays");
{
  const r = rig({ slots: 3 });
  r.setPlayhead(null);
  // hls.js asks for a segment at a skip; the window after it starts with it.
  const got: number[] = [];
  r.loader.ask({ url: urlOf(20), externalId: 20, startTime: 80, endTime: 84 }, { resolve: () => got.push(20), reject: () => {} });
  await sleep(1);
  check("what hls.js asked for and the two after it", r.running(), [20, 21, 22]);
  r.loader.slots = 1;
  await sleep(1);
  check("the slots dropping to one, the one hls.js waits on goes on alone", r.running(), [20]);
  r.pending.get(20)!.answer(200);
  await sleep(5);
  check("…and comes in", got, [20]);
  r.loader.destroy();
}

console.log("\nhls.js answered from memory, or from the download under way");
{
  const r = rig({ slots: 2 });
  r.process();
  await sleep(1);
  const a = want(r.loader, 0);
  await sleep(1);
  check("asking for one already coming starts nothing new", r.asked, [0, 1]);
  r.pending.get(0)!.answer(200, 5000);
  await sleep(5);
  check("its asker has it when it comes", a.got.data?.byteLength, 5000);
  const b = want(r.loader, 0);
  await sleep(1);
  check("asked again, it is handed over from memory", b.got.data?.byteLength, 5000);
  check("without going to the bot", r.asked.filter((i) => i === 0).length, 1);
  // hls.js's worker takes what it is handed: the kept one stays whole.
  structuredClone(b.got.data, { transfer: [b.got.data!] });
  const c = want(r.loader, 0);
  await sleep(1);
  check("each asker has its own copy", c.got.data?.byteLength, 5000);
  r.loader.destroy();
}

console.log("\nThe window");
{
  const r = rig({ slots: 50, windowS: 20 });
  r.process();
  await sleep(1);
  check("nothing past the window ahead of the playhead", r.running(), [0, 1, 2, 3, 4]);
  r.setPlayhead(100);
  r.process();
  await sleep(1);
  check("a skip calls off what is no longer near the picture", r.events.filter((e) => e.startsWith("abort")), ["abort 0", "abort 1", "abort 2", "abort 3", "abort 4"]);
  check("and fetches what is", r.running(), [25, 26, 27, 28, 29]);
  r.loader.destroy();
}

console.log("\nThe next segment due first");
{
  const r = rig({ slots: 2 });
  r.setPlayhead(20);
  r.process();
  await sleep(1);
  check("two from the playhead", r.running(), [5, 6]);
  r.setPlayhead(17);
  r.process();
  await sleep(1);
  check("back a little: the one furthest ahead gives way to the one now due", r.running(), [4, 5]);
  check("called off, not failed", r.events.includes("abort 6") && !r.events.some((e) => e.startsWith("error")), true);
  r.loader.destroy();
}

console.log("\nA start somewhere, before there is any picture");
{
  const r = rig({ slots: 2 });
  r.setPlayhead(null);
  r.process();
  await sleep(1);
  check("nothing until hls.js asks", r.running(), []);
  want(r.loader, 40);
  await sleep(1);
  check("then from where it asked", r.running(), [40, 41]);
  r.loader.destroy();
}

console.log("\nA segment that fails");
{
  const r = rig({ slots: 1 });
  const a = want(r.loader, 0);
  await sleep(1);
  r.pending.get(0)!.answer(503);
  await sleep(5);
  check("the failure is heard of", r.events.includes("error 0 http-error"), true);
  check("hls.js isn't told yet", a.got.error, undefined);
  r.process();
  await sleep(1);
  check("not straight away", r.asked.filter((i) => i === 0).length, 1);
  r.tick(600);
  r.process();
  await sleep(1);
  check("asked again after a moment", r.asked.filter((i) => i === 0).length, 2);
  r.pending.get(0)!.answer(410);
  await sleep(5);
  r.tick(1100);
  r.process();
  await sleep(1);
  r.pending.get(0)!.answer(500);
  await sleep(5);
  check("after three tries hls.js hears it failed, with the status", [a.got.error?.type, a.got.error?.status], ["http-error", 500]);
  check("three tries in all", r.asked.filter((i) => i === 0).length, 3);
  r.loader.destroy();
}

console.log("\nA download with no bytes coming");
{
  const r = rig({ slots: 1, stallMs: 15_000 });
  const a = want(r.loader, 0);
  await sleep(1);
  r.pending.get(0)!.stall();
  await sleep(5);
  r.tick(14_000);
  r.process();
  await sleep(1);
  check("waited on while it may yet come", r.events.filter((e) => e.startsWith("error")), []);
  r.tick(2_000);
  r.process();
  await sleep(5);
  check("called off and asked again", [r.events.includes("error 0 bytes-receiving-timeout"), a.got.error], [true, undefined]);
  r.tick(1_000);
  r.process();
  await sleep(1);
  check("the second try is under way", r.asked.filter((i) => i === 0).length, 2);
  r.loader.destroy();
}

console.log("\nMemory");
{
  const r = rig({ slots: 1, limitBytes: 2500 });
  for (const i of [0, 1, 2, 3]) {
    r.process();
    await sleep(1);
    r.pending.get(i)?.answer(200, 1000);
    await sleep(5);
  }
  check("over the limit, nothing the playhead hasn't reached goes", [...r.held.keys()].map(indexOf), [0, 1, 2, 3]);
  r.setPlayhead(13);
  r.process();
  await sleep(1);
  r.pending.get(4)?.answer(200, 1000);
  await sleep(5);
  check("what it has passed goes, the earliest first", [...r.held.keys()].map(indexOf), [3, 4]);
  check("and the count goes down with it", r.loader.storage(), { bytes: 2000, segments: 2, limitBytes: 2500 });
  r.loader.destroy();
}

console.log("\nhls.js's fragment loader");
{
  const r = rig({ slots: 1 });
  const Loader = r.loader.fragmentLoader();
  let defaultLoads = 0;
  class DefaultLoader {
    stats = {};
    load() { defaultLoads++; }
    abort() {}
    destroy() {}
  }
  const config = { loader: DefaultLoader } as never;
  const fragmentLoader = new Loader(config);
  const ok: number[] = [];
  const callbacks = {
    onSuccess: (response: { data: ArrayBuffer }) => ok.push(response.data.byteLength),
    onError: () => ok.push(-1),
    onTimeout: () => {},
  } as never;
  const context = (sn: number | string, range = 0) => ({
    url: typeof sn === "number" ? urlOf(sn) : "https://bot.test/init.mp4", responseType: "arraybuffer", headers: {}, rangeStart: 0, rangeEnd: range,
    frag: { sn, start: typeof sn === "number" ? sn * SEG_S : 0, duration: SEG_S }, part: null,
  }) as never;
  fragmentLoader.load(context("initSegment"), {} as never, callbacks);
  new Loader(config).load(context(3, 500), {} as never, callbacks);
  check("init segments and byte ranges go to hls.js's own loader", defaultLoads, 2);
  new Loader(config).load(context(7), {} as never, callbacks);
  await sleep(1);
  r.pending.get(7)!.answer(200, 777);
  await sleep(5);
  check("a segment comes through this loader", ok, [777]);
  r.setPlayhead(36);
  const aborted = new Loader(config);
  aborted.load(context(9), {} as never, callbacks);
  await sleep(1);
  aborted.abort();
  check("an abort leaves the download to the window", r.running().includes(9), true);
  r.loader.destroy();
}

console.log("\nSharing the bot's upload: what the player says may not be fetched yet waits");
{
  // As Player's mayFetch: nothing 40 s or more ahead while somebody else is
  // short, nothing past segment 5 while trailing a player at the same location.
  let capS: number | null = 40;
  let trailUpTo: number | null = null;
  const r = rig({
    slots: 3,
    windowS: 150,
    mayFetch: (segment) => (capS === null || segment.startTime < capS) && (trailUpTo === null || Number(segment.externalId) <= trailUpTo),
  });
  r.process();
  await sleep(1);
  for (let i = 0; i < 12; i++) {
    for (const [n, p] of [...r.pending]) if (n < 12) p.answer(200);
    await sleep(2);
  }
  check("nothing 40 s or more ahead while somebody else is short", Math.max(...r.asked), 9);
  capS = null;
  trailUpTo = 12;
  r.loader.schedule();
  await sleep(1);
  for (let i = 0; i < 6; i++) {
    for (const [, p] of [...r.pending]) p.answer(200);
    await sleep(2);
  }
  check("once nobody is: on, up to what the player ahead has", Math.max(...r.asked), 12);
  trailUpTo = null;
  r.loader.schedule();
  await sleep(1);
  check("and on past it once it fetches for itself", r.running(), [13, 14, 15]);
  // hls.js's own ask waits too, rather than going past the gate.
  trailUpTo = 15;
  for (const [, p] of [...r.pending]) p.answer(200);
  await sleep(2);
  const a = want(r.loader, 16);
  r.process();
  await sleep(1);
  check("hls.js asking for one held back: it waits", [r.running().includes(16), a.got.data === undefined], [false, true]);
  trailUpTo = 16;
  r.loader.schedule();
  await sleep(1);
  r.pending.get(16)?.answer(200, 1616);
  await sleep(5);
  check("  and has it once the player may fetch it", a.got.data?.byteLength, 1616);
  r.loader.destroy();
}

console.log("\nWhat hls.js waits on: under way or held back, until it is in or let go");
{
  // Player's skip back goes by this: on 16 December a viewer trailing another
  // player at its Cloudflare location had hls.js's next segment held back,
  // nothing under way, when the host skipped back (f27cdba).
  let trailUpTo: number | null = 3;
  const r = rig({ slots: 1, windowS: 150, mayFetch: (segment) => trailUpTo === null || Number(segment.externalId) <= trailUpTo });
  const held = want(r.loader, 5);
  await sleep(1);
  check("asked for and held back: waited on, not under way", [r.loader.waitedOn().map((s) => s.externalId), r.running().includes(5)], [[5], false]);
  r.loader.release(urlOf(5), held.waiter);
  check("let go: no longer waited on", r.loader.waitedOn().length, 0);
  trailUpTo = null;
  r.setPlayhead(7 * SEG_S);
  const b = want(r.loader, 7);
  await sleep(1);
  check("under way: waited on", r.loader.waitedOn().map((s) => s.externalId), [7]);
  r.pending.get(7)?.answer(200);
  await sleep(5);
  check("in: no longer waited on", [r.loader.waitedOn().length, b.got.data !== undefined], [0, true]);
  r.loader.destroy();
}

console.log("\nA gap lists nothing to fetch");
{
  // A player gone on into a new stream stands in what the new stream lists as
  // a gap, before where it starts (Player, carrying on through a server
  // restart): on 17 December both players asked for it, answered 404.
  for (const i of [0, 1, 2]) (fragments[i] as { gap?: boolean }).gap = true;
  const r = rig({ slots: 3, windowS: 20 });
  r.setPlayhead(1);
  r.process();
  await sleep(1);
  check("the window ahead skips the gaps it starts in", r.running(), [3, 4, 5]);
  for (const i of [0, 1, 2]) delete (fragments[i] as { gap?: boolean }).gap;
  r.loader.destroy();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
