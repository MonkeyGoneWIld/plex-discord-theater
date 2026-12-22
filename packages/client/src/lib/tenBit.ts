/**
 * 10-bit video on a device that struggles with it: a question, and a choice
 * in Settings, never a move made for the viewer.
 *
 * Until 21 December eight seconds of dropped frames on a 10-bit picture, or
 * the browser's own guess that one wouldn't be smooth, put a device on an
 * 8-bit re-encode of its own for two weeks, without a word. Now the picture
 * stays as it is unless the viewer asks for 8 bits: in Settings, or by saying
 * yes when asked. They are asked only when 10 bits are certainly the cause
 * (tenBitCause), once; said no to, not again for a week.
 *
 * Certain takes three things. Frames dropped in every two seconds of half a
 * minute, with the page painting freely and nothing else to blame
 * (frameDrops.ts). No half minute of 10 bits this size played well here
 * lately: on 29 October a laptop dropped frames of 10-bit HEVC, 8-bit HEVC,
 * H.264 and AV1 alike, and at other times played the same 10-bit streams
 * without dropping one, so its bits weren't it. And something that says 8
 * bits do better here: they have, on this device, lately; or the browser
 * says its GPU decodes them and not 10.
 */
import { DROP_TICK_S, tickVerdict, type DropTick } from "./frameDrops";

const CHOICE_KEY = "pdt:ten-bit-transcode";
const DECLINED_KEY = "pdt:ten-bit-declined-at";
const RECORD_KEY = "pdt:bit-depth-record";
export const TEN_BIT_KEY = CHOICE_KEY;
/** Dispatched on the window when the choice changes, for the room to be told (useSync). */
export const TEN_BIT_EVENT = "pdt:ten-bit-changed";

const DAY_MS = 86_400_000;
/** Said no to: not asked again for this long. */
export const DECLINED_FOR_MS = 7 * DAY_MS;
/** Ticks of dropped frames in a row before 10 bits are looked into: thirty seconds of play. */
export const TEN_BIT_TICKS = Math.round(30 / DROP_TICK_S);
/** How long what this device played well counts. */
const RECORD_LASTS_MS = 14 * DAY_MS;
/** A picture this much smaller still says something of a larger one. */
const ABOUT_AS_LARGE = 0.9;

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable inside the Activity's frame: kept for this sitting below.
  }
}
/** For a frame with no storage: what was chosen since the page loaded. */
let chosen: boolean | null = null;

/** Whether this viewer has 10-bit video made 8-bit for them. Off unless they said so. */
export function tenBitTranscoded(): boolean {
  return chosen ?? read(CHOICE_KEY) === "1";
}

export function setTenBitTranscoded(on: boolean): void {
  chosen = on;
  write(CHOICE_KEY, on ? "1" : null);
  // Turned off by hand is a fresh start: asked again, should it come to that.
  if (!on) {
    declinedAt = 0;
    write(DECLINED_KEY, null);
  }
  try { window.dispatchEvent(new Event(TEN_BIT_EVENT)); } catch { /* no window: a test */ }
}

let declinedAt = 0;
export function declineTenBit(now = Date.now()): void {
  declinedAt = now;
  write(DECLINED_KEY, String(now));
}
/** Whether they may be asked: not within a week of saying no, nor when it is on already. */
export function mayAskTenBit(now = Date.now()): boolean {
  if (tenBitTranscoded()) return false;
  const at = Math.max(declinedAt, Number(read(DECLINED_KEY)) || 0);
  return !(at > 0) || now - at >= DECLINED_FOR_MS || at > now + DAY_MS;
}

// ─── What each has played like here ──────────────────────────────

type Depth = 8 | 10;
interface Seen {
  /** Half minutes without a dropped frame to speak of: when, and how many
   *  pixels a second. The latest of each size or larger: a film in a wide
   *  frame played after a full one says nothing against it (note). */
  smooth: Array<{ at: number; rate: number }>;
  /** The last run of dropped frames. */
  droppedAt: number;
}
export type DepthRecord = Partial<Record<Depth, Seen>>;

export function depthRecord(): DepthRecord {
  try {
    const r = JSON.parse(read(RECORD_KEY) ?? "{}") as Record<string, Partial<Seen> & { smoothAt?: number; rate?: number }> | null;
    const known: DepthRecord = {};
    for (const depth of [8, 10] as const) {
      const s = r?.[depth];
      if (!s || typeof s !== "object") continue;
      known[depth] = {
        // As it was kept until 22 December: the last one alone.
        smooth: Array.isArray(s.smooth) ? s.smooth : s.smoothAt ? [{ at: s.smoothAt, rate: s.rate ?? 0 }] : [],
        droppedAt: s.droppedAt ?? 0,
      };
    }
    return known;
  } catch {
    return {};
  }
}
function note(depth: Depth, seen: { smooth: { at: number; rate: number } } | { droppedAt: number }): void {
  const r = depthRecord();
  const was = r[depth] ?? { smooth: [], droppedAt: 0 };
  const now: Seen = "droppedAt" in seen ? { ...was, droppedAt: seen.droppedAt } : {
    ...was,
    // The one before says more only of a larger picture.
    smooth: [...was.smooth.filter((s) => s.rate > seen.smooth.rate && seen.smooth.at - s.at < RECORD_LASTS_MS), seen.smooth],
  };
  write(RECORD_KEY, JSON.stringify({ ...r, [depth]: now }));
}

/** Follows a stream's ticks, and keeps what they come to (note). One for each stream. */
export class DepthWatch {
  private smooth = 0;
  private dropping = 0;
  constructor(private readonly depth: Depth) {}

  tick(tick: DropTick, pixels: number, now = Date.now()): void {
    const verdict = tickVerdict(tick);
    if (verdict === "skipped") return;
    if (verdict === "dropping") {
      this.smooth = 0;
      // As many as frameDrops takes to call it falling behind.
      if (++this.dropping === 4) note(this.depth, { droppedAt: now });
      return;
    }
    this.dropping = 0;
    if (++this.smooth < TEN_BIT_TICKS) return;
    this.smooth = 0;
    note(this.depth, { smooth: { at: now, rate: Math.round((pixels * (tick.shown + tick.dropped)) / tick.seconds) } });
  }
}

// ─── Whether it is the 10 bits ───────────────────────────────────

/** What the browser says of decoding a picture (MediaCapabilitiesDecodingInfo). */
export interface Decoding {
  supported: boolean;
  smooth: boolean;
  powerEfficient: boolean;
}

export type TenBitVerdict =
  | { sure: true; why: "8-bit plays well here" | "the GPU decodes 8 bits and not 10" | "the browser's record: 8 bits smooth, 10 not" }
  | { sure: false; why: "10-bit has played well here" | "nothing says 8 bits do better" };

/** After TEN_BIT_TICKS of dropped frames at `rate` pixels a second: whether the 10 bits are why. */
export function tenBitCause(o: { rate: number; record: DepthRecord; ten: Decoding | null; eight: Decoding | null; now?: number }): TenBitVerdict {
  const now = o.now ?? Date.now();
  /** When a picture about this large, or larger, last played well at a depth; 0 for not lately. */
  const playedWellAt = (s: Seen | undefined) => Math.max(0, ...(s?.smooth ?? [])
    .filter((m) => now - m.at < RECORD_LASTS_MS && m.rate >= ABOUT_AS_LARGE * o.rate).map((m) => m.at));
  if (playedWellAt(o.record[10])) return { sure: false, why: "10-bit has played well here" };
  // Dropped, and none played well since, of whatever size: this device has
  // trouble with any picture. One of this size played well before it did
  // says nothing any more.
  const eight = o.record[8];
  const lastWellAt = Math.max(0, ...(eight?.smooth ?? []).map((m) => m.at));
  const eightDropped = !!eight && eight.droppedAt > lastWellAt && now - eight.droppedAt < RECORD_LASTS_MS;
  if (!eightDropped) {
    if (playedWellAt(eight) > (eight?.droppedAt ?? 0)) return { sure: true, why: "8-bit plays well here" };
    if (o.eight?.supported && o.eight.powerEfficient && o.ten && !o.ten.powerEfficient) return { sure: true, why: "the GPU decodes 8 bits and not 10" };
    if (o.eight?.supported && o.eight.smooth && o.ten && !o.ten.smooth) return { sure: true, why: "the browser's record: 8 bits smooth, 10 not" };
  }
  return { sure: false, why: "nothing says 8 bits do better" };
}

/** The 8-bit picture beside a 10-bit one, at the same level: what a re-encode for this device would be like to decode. */
export function eightBitOf(codec: string): string | null {
  const hevc = /^(?:hvc1|hev1)\.[a-c]?2\.\w+\.([LH]\d+)/i.exec(codec);
  if (hevc) return `hvc1.1.6.${hevc[1]!.toUpperCase()}.90`;
  const h264 = /^avc[13]\.6e[0-9a-f]{2}([0-9a-f]{2})/i.exec(codec);
  return h264 ? `avc1.6400${h264[1]}` : null;
}

/** Ask the browser how it would decode `codec` at this size and rate; null when it can't say. */
export async function decodingOf(codec: string | null, width: number, height: number, fps: number): Promise<Decoding | null> {
  try {
    const mc = (navigator as Navigator & { mediaCapabilities?: MediaCapabilities }).mediaCapabilities;
    if (!mc || !codec) return null;
    const { supported, smooth, powerEfficient } = await mc.decodingInfo({
      type: "media-source",
      video: { contentType: `video/mp4; codecs="${codec}"`, width, height, bitrate: 20_000_000, framerate: Math.max(1, Math.round(fps)) },
    });
    return { supported, smooth, powerEfficient };
  } catch {
    return null;
  }
}
