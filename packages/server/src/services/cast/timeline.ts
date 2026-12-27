/**
 * When each of the cast is listed: from when they are first seen in a scene
 * until the scene is over, or a good while after they were last seen in it. So
 * a conversation lists both sides of it, whoever the camera is on, and
 * somebody who puts a helmet on or turns away is still there.
 *
 * That a cut with much the same view on both sides of it is inside a scene is
 * jellyfin-xray's (GPL-3.0). Here so is one with somebody on both sides of it.
 */
import type { Pixels } from "./faces.js";

/** From and to, seconds. */
export type Span = [from: number, to: number];

/** A picture boiled down to its colours and roughly where they are, each 0 to 255. */
export interface Look { colours: Uint8Array; tiles: Uint8Array }

const [LEVELS, GRID_W, GRID_H, ACROSS, DOWN] = [8, 64, 36, 8, 4];
/** How much another layout counts against two pictures of the same colours. */
const LAYOUT = 1.5;

export function lookOf({ data, width, height }: Pixels): Look {
  const colours = new Float32Array(LEVELS ** 3);
  const tiles = new Float32Array(ACROSS * DOWN * 3);
  const share = (ACROSS * DOWN) / (GRID_W * GRID_H);
  for (let y = 0; y < GRID_H; y += 1) {
    for (let x = 0; x < GRID_W; x += 1) {
      // The middle of each cell: the pictures are small and soft already.
      const at = (Math.floor(((y + 0.5) * height) / GRID_H) * width + Math.floor(((x + 0.5) * width) / GRID_W)) * 3;
      const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
      colours[((r >> 5) * LEVELS + (g >> 5)) * LEVELS + (b >> 5)]! += 1;
      const tile = (Math.floor((y * DOWN) / GRID_H) * ACROSS + Math.floor((x * ACROSS) / GRID_W)) * 3;
      tiles[tile]! += r * share;
      tiles[tile + 1]! += g * share;
      tiles[tile + 2]! += b * share;
    }
  }
  // Square roots keep one large flat area, a wall, from drowning out the rest.
  let length = 0;
  for (let i = 0; i < colours.length; i += 1) { length += colours[i]!; colours[i] = Math.sqrt(colours[i]!); }
  length = Math.sqrt(length) || 1;
  return { colours: Uint8Array.from(colours, (c) => Math.round((c / length) * 255)), tiles: Uint8Array.from(tiles, (t) => Math.min(255, Math.round(t))) };
}

export function alike(a: Look, b: Look): number {
  let same = 0;
  for (let i = 0; i < a.colours.length; i += 1) same += a.colours[i]! * b.colours[i]!;
  let apart = 0;
  for (let i = 0; i < a.tiles.length; i += 1) apart += (a.tiles[i]! - b.tiles[i]!) ** 2;
  return (same / 255 - LAYOUT * Math.sqrt(apart / a.tiles.length)) / 255;
}

/** A picture's time and colours, as it is and lit: two dark places only differ in the second. */
export interface View { at: number; look: Look | null; lit: Look | null }

/** Views further apart than this aren't compared, and somebody is on both sides of a cut when seen this close to it. */
const LINK_S = 30;
const BOTH_SIDES_S = 40;
/** Seen this often on each side: once may be somebody taken for another. */
const REALLY_THERE = 3;
/**
 * Likeness across a cut, as it is and lit, under which both have to be for it
 * to be a new scene, and under which it is one whoever is in both. From one
 * dark place to another only the lit one says anything, and says less.
 */
const SAME_SCENE = 0.8;
const ANOTHER_PLACE = 0.55;
const IN_THE_DARK = 0.6;
/** The same shot again: so alike, within so long after the cut, as one this long ago in the same scene. */
const SAME_SHOT = 0.88;
const BACK_AFTER_S = 4;
const BACK_WITHIN_S = 120;

/** Where scenes start, among views in order of time. `people`: when each was seen, in order; `cuts`: where shots start. */
export function sceneStarts(views: readonly View[], people: readonly (readonly number[])[] = [], cuts: readonly number[] = []): number[] {
  const across = views.map(() => [-1, -1] as [plain: number, lit: number]);
  for (let i = 0; i < views.length; i += 1) {
    const a = views[i]!;
    for (let j = i + 1; j < views.length && views[j]!.at - a.at <= LINK_S; j += 1) {
      const b = views[j]!;
      if (!a.look || !b.look || !a.lit || !b.lit) continue;
      const plain = alike(a.look, b.look);
      const lit = a.lit === a.look && b.lit === b.look ? plain : alike(a.lit, b.lit);
      for (let cut = i + 1; cut <= j; cut += 1) {
        if (plain > across[cut]![0]) across[cut]![0] = plain;
        if (lit > across[cut]![1]) across[cut]![1] = lit;
      }
    }
  }
  /** Back at a shot the scene had before: the whole room again, after a while of close-ups. */
  const backAgain = (i: number, sceneFrom: number) => {
    const at = views[i]!.at;
    for (let b = i; b < views.length && views[b]!.at <= at + BACK_AFTER_S; b += 1) {
      for (let a = i - 1; a >= 0 && views[a]!.at >= Math.max(sceneFrom, at - BACK_WITHIN_S); a -= 1) {
        const [then, now] = [views[a]!, views[b]!];
        if (then.look && now.look && then.lit && now.lit && Math.min(alike(then.look, now.look), alike(then.lit, now.lit)) >= SAME_SHOT) return true;
      }
    }
    return false;
  };
  const seenIn = (times: readonly number[], from: number, to: number) => { const last = times[firstAt(times, from) + REALLY_THERE - 1]; return last !== undefined && last < to; };
  const starts: number[] = [];
  for (const [i, { at }] of views.entries()) {
    const before = views[i - 1]?.at;
    if (before === undefined) { starts.push(at); continue; }
    const [plain, lit] = across[i]!;
    // Lightning isn't another place: it has to be dark on both sides of the cut.
    const dark = [views[i - 1]!, views[i]!].every((v) => v.lit !== v.look);
    if (Math.max(plain, lit) >= SAME_SCENE && !(dark && lit < IN_THE_DARK)) continue;
    // The shot that starts in between is where it is, to the picture.
    const cut = cuts[firstAt(cuts, at + 0.01) - 1];
    const from = cut !== undefined && cut > before ? cut : at;
    if (Math.max(plain, lit) >= ANOTHER_PLACE && people.some((times) => seenIn(times, from - BOTH_SIDES_S, from) && seenIn(times, from, from + BOTH_SIDES_S))) continue;
    if (backAgain(i, starts[starts.length - 1]!)) continue;
    starts.push(from);
  }
  return starts;
}

/** The first of these, in order, that isn't before `at`. */
function firstAt(times: readonly number[], at: number): number {
  let [from, to] = [0, times.length];
  while (from < to) { const mid = (from + to) >> 1; if (times[mid]! < at) from = mid + 1; else to = mid; }
  return from;
}

/** Not seen for this long and back again in the same scene, they were there all along; across a change of scene, only this long. */
const GAP_S = 180;
const GAP_BETWEEN_S = 3;
/** Still listed for this long after they were last seen; never past the scene. */
const HOLD_S = 90;
/** Seen for no longer than this all in all, it may be a poster or somebody going past: only this long. */
const GLIMPSED_S = 4;
const HOLD_GLIMPSED_S = 8;
/** Recognized this soon after a scene began, they were in it from its first picture: it opened on the whole room. */
const OPENING_S = 15;

/** Seen in a picture at `at`, which stands for `reach` seconds either side of it. */
export interface Glimpse { at: number; reach: number }

/** When somebody seen then is listed. */
export function staysOf(seen: readonly Glimpse[], starts: readonly number[], end: number): Span[] {
  const sceneEnd = (at: number) => starts[firstAt(starts, at + 0.01)] ?? end;
  const out: Span[] = [];
  let from: Glimpse | null = null;
  let last: Glimpse | null = null;
  let seconds = 0;
  const close = () => {
    if (!from || !last) return;
    const really = seconds > GLIMPSED_S;
    const hold = really ? HOLD_S : HOLD_GLIMPSED_S;
    const opened = starts[firstAt(starts, from.at + 0.01) - 1] ?? 0;
    const first = really && from.at - opened <= OPENING_S ? opened : from.at - from.reach;
    out.push([Math.max(0, first), Math.min(end, Math.max(last.at + 0.1, Math.min(last.at + last.reach + hold, sceneEnd(last.at))))]);
  };
  for (const next of [...seen].sort((a, b) => a.at - b.at)) {
    if (!last || next.at - next.reach - last.at - last.reach > (next.at < sceneEnd(last.at) ? GAP_S : GAP_BETWEEN_S)) {
      close();
      from = next;
      seconds = 0;
    }
    seconds += 2 * next.reach;
    last = next;
  }
  close();
  return out;
}

/** Spans that touch or overlap, as one. */
export function joined(spans: readonly Span[], slack = 0.001): Span[] {
  const out: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + slack) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
