/**
 * When each of the cast is listed: in each scene from when they are first seen
 * to when they are last seen. So a conversation lists both sides of it, whoever
 * the camera is on, somebody who puts a helmet on and takes it off again is
 * there all along, and somebody who has left is not. So it goes by the
 * previews; where the film itself was read, presence.ts knows more.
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

/** Black, or as good as: most of it is, whatever is written on it. */
const BLACK = 3;
export function isBlack({ tiles }: Look): boolean {
  let dark = 0;
  for (let i = 0; i < tiles.length; i += 3) if (Math.max(tiles[i]!, tiles[i + 1]!, tiles[i + 2]!) <= BLACK) dark += 1;
  return dark * 3 > tiles.length * 0.6;
}

/** A picture's time and colours, as it is and lit: two dark places only differ in the second. */
export interface View { at: number; look: Look | null; lit: Look | null }

/** Views further apart than this aren't compared, and somebody is on both sides of a cut when seen this close to it. */
const LINK_S = 20;
const BOTH_SIDES_S = 40;
/** Seen this often on each side: once may be somebody taken for another. */
const REALLY_THERE = 3;
/**
 * Likeness across a cut under which it is a new scene when nobody is on both
 * sides of it, by day and in the dark, and under which it is one whoever is:
 * they walked from one place to the next. Found on scenes marked by eye in
 * three titles (27 December).
 */
const SAME_SCENE = 0.8;
const SAME_IN_THE_DARK = 0.7;
const ANOTHER_PLACE = 0.6;
/** A scene is no shorter: of two starts closer together the clearer one counts, the others are the way into it. */
const LEAST_SCENE_S = 10;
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
  /** Across the last of them. */
  let likeness = 1;
  for (const [i, { at }] of views.entries()) {
    const before = views[i - 1]?.at;
    if (before === undefined) { starts.push(at); continue; }
    const [plain, lit] = across[i]!;
    // Dark places are all alike: there only the lit pictures tell.
    const dark = [views[i - 1]!, views[i]!].some((v) => v.lit !== v.look);
    const like = dark ? lit : Math.max(plain, lit);
    if (like >= (dark ? SAME_IN_THE_DARK : SAME_SCENE)) continue;
    // The shot that starts in between is where it is, to the picture.
    const cut = cuts[firstAt(cuts, at + 0.01) - 1];
    const from = cut !== undefined && cut > before ? cut : at;
    if (like >= ANOTHER_PLACE && people.some((times) => seenIn(times, from - BOTH_SIDES_S, from) && seenIn(times, from, from + BOTH_SIDES_S))) continue;
    if (backAgain(i, starts[starts.length - 1]!)) continue;
    if (starts.length > 1 && from - starts[starts.length - 1]! < LEAST_SCENE_S) {
      if (like >= likeness) continue;
      starts.pop();
    }
    likeness = like;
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

/** Seen again later in the same scene, for no longer than this, they were there in between; and so with a change of scene in between, only this long. */
const GAP_S = 60;
const GAP_BETWEEN_S = 35;
/**
 * After they were last seen in a scene they are gone with that shot, which may
 * go on over their back, and never past the scene. Nobody who has left is kept
 * on the list for a while, just in case (27 December).
 */
const REST_OF_SHOT_S = 8;
const LEAST_AFTER_S = 1.5;
/** Seen for longer than this in a scene, and this soon after it began, they were in it from its first picture: it opened on the whole room. */
const GLIMPSED_S = 4;
const OPENING_S = 15;

/** Seen in a picture at `at`, which stands for `reach` seconds either side of it. */
export interface Glimpse { at: number; reach: number }

/** Not seen for longer than this, the pictures in between tell whether the film was still where they are: some of them have to look like those around the two times. */
const AWAY_S = 25;
const AROUND_S = 30;
const SAME_PLACE = 0.75;
const STILL_THERE = 0.2;

/** Whether the film went somewhere else between two times somebody was seen, whatever the changes of scene say. */
export function elsewhereIn(views: readonly View[]): (from: number, to: number) => boolean {
  const at = views.map((v) => v.at);
  const within = (a: number, b: number) => views.slice(firstAt(at, a), firstAt(at, b + 0.01));
  const like = (a: View, b: View) => (a.look !== null && b.look !== null && alike(a.look, b.look) >= SAME_PLACE) || (a.lit !== null && b.lit !== null && alike(a.lit, b.lit) >= SAME_PLACE);
  return (from, to) => {
    if (to - from < AWAY_S) return false;
    const there = [...within(from - AROUND_S, from + 0.5), ...within(to - 0.5, to + AROUND_S)];
    const between = within(from + 1, to - 1);
    return between.filter((v) => there.some((w) => like(v, w))).length < between.length * STILL_THERE;
  };
}

/** When somebody seen then is listed: in each scene from when they come to when they go, and not over a black picture before or after it. */
export function staysOf(seen: readonly Glimpse[], starts: readonly number[], end: number, cuts: readonly number[] = [], black: readonly number[] = [], elsewhere: (from: number, to: number) => boolean = () => false): Span[] {
  const next = (of: readonly number[], at: number) => of[firstAt(of, at + 0.01)] ?? end;
  const out: Span[] = [];
  let from: Glimpse | null = null;
  let last: Glimpse | null = null;
  let seconds = 0;
  const close = () => {
    if (!from || !last) return;
    const opened = starts[firstAt(starts, from.at + 0.01) - 1] ?? 0;
    const lit = Math.max(opened, (black[firstAt(black, from.at) - 1] ?? -Infinity) + from.reach);
    const first = seconds > GLIMPSED_S && from.at - opened <= OPENING_S ? Math.min(lit, from.at - from.reach) : from.at - from.reach;
    const gone = last.at + last.reach;
    const to = Math.max(gone + LEAST_AFTER_S, Math.min(gone + REST_OF_SHOT_S, next(cuts, last.at), next(black, last.at)));
    out.push([Math.max(0, first), Math.min(end, Math.max(last.at + 0.1, Math.min(to, next(starts, last.at))))]);
  };
  for (const g of [...seen].sort((a, b) => a.at - b.at)) {
    if (!last || g.at - g.reach - last.at - last.reach > (g.at < next(starts, last.at) ? GAP_S : GAP_BETWEEN_S) || elsewhere(last.at, g.at)) {
      close();
      from = g;
      seconds = 0;
    }
    seconds += 2 * g.reach;
    last = g;
  }
  close();
  return joined(out);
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
