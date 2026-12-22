/**
 * Which Cloudflare locations share what Discord's cache holds, found out from
 * what it answered.
 *
 * Every segment goes through the Cloudflare in front of the Activity, at the
 * location nearest each viewer. A segment one viewer has had is answered from
 * the cache to the next, without the bot sending it again. Until 21 December
 * only viewers at the same location were taken to share. But Cloudflare has
 * caches behind its locations too, each for several of them: on 21 December a
 * viewer in Montreal (YUL) and one in Toronto (YYZ) had 46% of their segments
 * each out of what the other had fetched, while Dallas and Manchester beside
 * them had none. Which locations go together isn't published, and nor does a
 * map tell: so it is measured.
 *
 * Each player says of every segment when it fetched it, through which
 * location, and how much of it the cache answered. One answered by the cache
 * at a location nobody there had fetched it through came from another's:
 * those two share. One the bot had to send again although another location had
 * it a moment before: those two don't. What was found is kept, and found
 * again every two weeks, since Cloudflare changes it.
 */
import fs from "node:fs";
import path from "node:path";
import { logEvent } from "./logger.js";

/** One player's fetch of one segment. */
export interface SegmentFetch {
  userId: string;
  colo: string;
  /** When it was asked for and when it was all in, on this server's clock. */
  from: number;
  till: number;
  bytes: number;
  /** Of them, from Discord's cache. */
  hitBytes: number;
}

/** Whether two locations share: found to, found not to, or not found out yet. */
export type Shares = "yes" | "no" | "unknown";

interface Link {
  together: number;
  apart: number;
  at: number;
}

/** Answers it takes to say either way. */
const ENOUGH = 3;
/** Past this many, the older count half as much: what is true now, not on average. */
const HALVE_AT = 40;
/** Not seen for this long: found out again. */
const FORGET_MS = 14 * 86_400_000;
/** How long after a segment was in at one location it can say anything of another: the cache keeps it five minutes (routes/plex.ts, max-age=300). */
const STILL_CACHED_MS = 4 * 60_000;
const COLO = /^[A-Z]{3}$/;

const file = () => path.join(path.resolve(process.env.THUMB_CACHE_DIR || path.resolve(import.meta.dirname, "../../data")), "cache-locations.json");
const links = new Map<string, Link>();
let loaded = false;
let writing: ReturnType<typeof setTimeout> | null = null;
const pair = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const kept = JSON.parse(fs.readFileSync(file(), "utf8")) as Record<string, Link>;
    for (const [k, l] of Object.entries(kept)) {
      if (/^[A-Z]{3} [A-Z]{3}$/.test(k) && [l?.together, l?.apart, l?.at].every((n) => Number.isFinite(n))) links.set(k, { together: l.together, apart: l.apart, at: l.at });
    }
  } catch {
    // None yet.
  }
}
function save(): void {
  if (writing) return;
  writing = setTimeout(() => {
    writing = null;
    try {
      fs.writeFileSync(file(), JSON.stringify(Object.fromEntries(links), null, 1));
    } catch {
      // Found out again after a restart.
    }
  }, 5_000);
  writing.unref();
}

function verdict(l: Link | undefined, now: number): Shares {
  if (!l || now - l.at > FORGET_MS || l.together + l.apart < ENOUGH) return "unknown";
  return l.together >= l.apart ? "yes" : "no";
}

/** Whether what one of these locations has fetched is answered from the cache at the other. */
export function sharesCache(a: string, b: string, now = Date.now()): Shares {
  if (a === b) return "yes";
  load();
  const own = verdict(links.get(pair(a, b)), now);
  if (own !== "unknown") return own;
  // By a third they have both been seen beside: one that shares with it is in its cache, or out of it, as it is.
  let by: Shares = "unknown";
  for (const [k, l] of links) {
    const [x, y] = k.split(" ") as [string, string];
    const [near, far] = x === a || y === a ? [a, b] : x === b || y === b ? [b, a] : [null, null];
    if (!near || !far || verdict(l, now) !== "yes") continue;
    const then = verdict(links.get(pair(x === near ? y : x, far)), now);
    if (then === "yes") return "yes";
    if (then === "no") by = "no";
  }
  return by;
}

function count(a: string, b: string, together: boolean, now: number): void {
  load();
  const k = pair(a, b);
  let l = links.get(k);
  const was = verdict(l, now);
  if (!l || now - l.at > FORGET_MS) links.set(k, l = { together: 0, apart: 0, at: now });
  if (together) l.together++; else l.apart++;
  if (l.together + l.apart > HALVE_AT) {
    l.together /= 2;
    l.apart /= 2;
  }
  l.at = now;
  save();
  const is = verdict(l, now);
  if (is !== was) {
    logEvent("Cache", is === "yes" ? "two Cloudflare locations share Discord's cache: what one viewer fetches, the other has from it"
      : "two Cloudflare locations have caches of their own: each viewer's segments come from the bot", { between: k.replace(" ", " and ") });
  }
}

/** The recent fetches of each segment of each stream. */
const streams = new Map<string, { at: number; segments: Map<number, SegmentFetch[]> }>();

/** One player has had a segment: remembered for those after it, and what it says of the locations counted. */
export function noteSegmentFetch(session: string, sn: number, f: SegmentFetch, now = Date.now()): void {
  if (!COLO.test(f.colo) || !(f.bytes > 0)) return;
  let stream = streams.get(session);
  if (!stream) streams.set(session, stream = { at: now, segments: new Map() });
  stream.at = now;
  const had = stream.segments.get(sn) ?? [];
  learn(had, f, now);
  had.push(f);
  stream.segments.set(sn, had);
  for (const [n, list] of stream.segments) {
    if (now - Math.max(...list.map((x) => x.till)) <= STILL_CACHED_MS + 60_000) break;
    stream.segments.delete(n);
  }
  for (const [id, s] of streams) if (now - s.at > STILL_CACHED_MS + 60_000) streams.delete(id);
}

function learn(had: readonly SegmentFetch[], f: SegmentFetch, now: number): void {
  const hit = f.hitBytes >= f.bytes / 2;
  // Any that had begun it may have filled the cache for a hit; for a miss to say something, it has to have been there.
  const could = had.filter((o) => f.from - o.till <= STILL_CACHED_MS && (hit ? o.from < f.till : o.till <= f.from));
  if (!could.length || could.some((o) => o.colo === f.colo)) return;
  const colos = [...new Set(could.map((o) => o.colo))];
  if (!hit) {
    for (const c of colos) count(c, f.colo, false, now);
    return;
  }
  // From one of them. Which, only where there is one it can have been.
  const may = colos.filter((c) => sharesCache(c, f.colo, now) !== "no");
  const known = may.filter((c) => sharesCache(c, f.colo, now) === "yes");
  const from = known.length ? known : may.length ? may : colos;
  if (from.length === 1) count(from[0]!, f.colo, true, now);
}

/** For the tests: as if just started, with what was found or without. */
export function resetCacheLinks(keep = false): void {
  if (writing) { clearTimeout(writing); writing = null; }
  streams.clear();
  links.clear();
  loaded = !keep;
}
/** For the tests: write now what waits to be. */
export function writeCacheLinks(): void {
  if (writing) { clearTimeout(writing); writing = null; }
  fs.writeFileSync(file(), JSON.stringify(Object.fromEntries(links)));
}
