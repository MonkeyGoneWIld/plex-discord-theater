/**
 * What this device found it couldn't play, and since when: a codec whose
 * stream failed to decode here, a picture it kept dropping frames on
 * (Player's frame-drop check), one that stuck. Each mark keeps this player on
 * a lighter stream of its own (codecs.ts playerCaps, the server's seatOf).
 *
 * A mark was "1" and kept for ever. On 15 December three of four viewers on
 * the live bot were on an 8-bit re-encode for "frames dropped", and none of
 * them had dropped a frame in the week of logs: their marks came from older,
 * rougher judging, once, and never went. So a mark is dated and lapses —
 * MARK_LASTS_MS, twice as long each time a device is marked again soon after
 * one lapses — and a mark from before they were dated is dropped. The
 * viewer can try again now (Settings, clearCodecMarks), and the server's
 * admin can for every device at once (forgetMarksBefore, told on joining and
 * at the press).
 */
import type { Cap } from "./codecs";

/** Why a device was marked: frames dropped, a stuck picture, or a decode error. */
export type MarkWhy = "dropped frames" | "picture stuck" | "decode error";

interface Mark {
  at: number;
  /** How many times in a row it has been marked, each soon after the last lapsed. */
  strikes: number;
  why?: MarkWhy;
}

const DAY_MS = 86_400_000;
/** How long a first mark lasts: two weeks, then the device is tried again. */
export const MARK_LASTS_MS = 14 * DAY_MS;
/** The longest a mark lasts, however many times it has come back. */
const MARK_LASTS_AT_MOST_MS = 90 * DAY_MS;
/** Marked again within this long of the last one lapsing: a strike more. */
const STRIKE_WITHIN_MS = 30 * DAY_MS;
/** When the server's admin last cleared every device's marks, as last heard. */
const RESET_KEY = "pdt:codec-marks-reset-at";

export const ALL_MARKABLE: readonly Cap[] = ["hevc", "tenBit", "uhd", "av1", "vp9", "hi10", "opus", "flac", "ac3", "eac3", "surround"];

/**
 * 10 bits are no longer given up for dropping frames: the viewer is asked,
 * and says so in Settings (tenBit.ts). Marks made for it before 21 December
 * are let go.
 */
const TEN_BIT: ReadonlySet<Cap> = new Set<Cap>(["tenBit", "hi10"]);
const asksNow = (why: MarkWhy | undefined) => why === undefined || why === "dropped frames";

/** The HEVC mark kept its old key (hevc.ts). */
const keyOf = (cap: Cap) => (cap === "hevc" ? "pdt:hevc-failed" : `pdt:codec-failed:${cap}`);

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Storage can be unavailable inside the Activity iframe.
    return null;
  }
}

function readMark(cap: Cap): Mark | null {
  const s = storage();
  if (!s) return null;
  let raw: string | null = null;
  try { raw = s.getItem(keyOf(cap)); } catch { return null; }
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Mark> | null;
    if (p && typeof p === "object" && typeof p.at === "number" && Number.isFinite(p.at) && !(TEN_BIT.has(cap) && asksNow(p.why))) {
      return { at: p.at, strikes: Math.max(1, Math.floor(Number(p.strikes) || 1)), ...(p.why ? { why: p.why } : {}) };
    }
  } catch {
    // Not JSON: "1", from before marks were dated.
  }
  // Undated, from rougher judging than now, or 10 bits': tried again.
  try { s.removeItem(keyOf(cap)); } catch { /* left as it is */ }
  return null;
}

function resetAt(): number {
  try {
    return Number(storage()?.getItem(RESET_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** How long a mark with this many strikes lasts. */
export function markLastsMs(strikes: number): number {
  return Math.min(MARK_LASTS_AT_MOST_MS, MARK_LASTS_MS * 2 ** Math.max(0, strikes - 1));
}

/** Whether this device is kept off `cap` now. */
export function markActive(cap: Cap, now = Date.now()): boolean {
  const m = readMark(cap);
  return !!m && m.at >= resetAt() && now - m.at < markLastsMs(m.strikes);
}

/** Mark `cap` as one this device couldn't play — see the top of this file. */
export function markFailed(cap: Cap, why?: MarkWhy, now = Date.now()): void {
  const s = storage();
  if (!s) return;
  const was = readMark(cap);
  const strikes = was && was.at >= resetAt() && now - was.at < markLastsMs(was.strikes) + STRIKE_WITHIN_MS ? was.strikes + 1 : 1;
  try {
    s.setItem(keyOf(cap), JSON.stringify({ at: now, strikes, ...(why ? { why } : {}) }));
  } catch {
    // Not remembered past this session; the room is still told.
  }
}

export interface CodecMark { cap: Cap; at: number; until: number; why: MarkWhy | null }

/** The marks keeping this device off something now, oldest first. */
export function codecMarks(now = Date.now()): CodecMark[] {
  const out: CodecMark[] = [];
  for (const cap of ALL_MARKABLE) {
    const m = readMark(cap);
    if (!m || m.at < resetAt() || now - m.at >= markLastsMs(m.strikes)) continue;
    out.push({ cap, at: m.at, until: m.at + markLastsMs(m.strikes), why: m.why ?? null });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Clear this device's marks: what it was kept off, to be told to the room. */
export function clearCodecMarks(now = Date.now()): Cap[] {
  const active = codecMarks(now).map((m) => m.cap);
  const s = storage();
  for (const cap of ALL_MARKABLE) {
    try { s?.removeItem(keyOf(cap)); } catch { /* left as it is */ }
  }
  return active;
}

/**
 * The server's admin cleared every device's marks at `at`: whatever was marked
 * before then is tried again. What this device was kept off until now, to be
 * told to the room; nothing if it had heard of this reset already.
 */
export function forgetMarksBefore(at: number, now = Date.now()): Cap[] {
  if (!(at > 0) || at <= resetAt()) return [];
  const before = codecMarks(now).filter((m) => m.at < at).map((m) => m.cap);
  try { storage()?.setItem(RESET_KEY, String(at)); } catch { /* heard again next time */ }
  for (const cap of before) {
    try { storage()?.removeItem(keyOf(cap)); } catch { /* left as it is */ }
  }
  return before;
}

/** What each mark is called in Settings. */
export const MARK_NAMES: Record<Cap, string> = {
  hevc: "HEVC (H.265) video", tenBit: "10-bit video", uhd: "4K video", av1: "AV1 video", vp9: "VP9 video",
  hi10: "10-bit H.264 video", opus: "Opus sound", flac: "FLAC sound", ac3: "Dolby Digital sound", eac3: "Dolby Digital Plus sound",
  surround: "5.1 AAC sound",
};

/** Said to the player when marks are cleared here (Settings), for the room to be told. */
export const MARKS_CLEARED_EVENT = "pdt:codec-marks-cleared";
