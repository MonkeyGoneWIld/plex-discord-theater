/**
 * When each of the cast is listed: from when they come into a scene until
 * shortly after they leave it, and all through a conversation that cuts back
 * and forth, rather than for the seconds their face is in the picture.
 *
 * Scenes and stays are jellyfin-xray's (GPL-3.0): a cut with much the same
 * view on both sides of it is inside a scene, and one without is a new scene.
 */
import type { Pixels } from "./faces.js";

/** From and to, seconds. */
export type Span = [from: number, to: number];

/** A picture boiled down to its colours and roughly where they are. */
export interface Look { colours: Float32Array; tiles: Float32Array }

const [LEVELS, GRID_W, GRID_H, ACROSS, DOWN] = [8, 64, 36, 8, 4];
/** How much another layout counts against two pictures of the same colours. */
const LAYOUT = 1.5;

export function lookOf({ data, width, height }: Pixels): Look {
  const colours = new Float32Array(LEVELS ** 3);
  const tiles = new Float32Array(ACROSS * DOWN * 3);
  const share = (ACROSS * DOWN) / (GRID_W * GRID_H) / 255;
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
  for (let i = 0; i < colours.length; i += 1) colours[i]! /= length;
  return { colours, tiles };
}

export function alike(a: Look, b: Look): number {
  let same = 0;
  for (let i = 0; i < a.colours.length; i += 1) same += a.colours[i]! * b.colours[i]!;
  let apart = 0;
  for (let i = 0; i < a.tiles.length; i += 1) apart += (a.tiles[i]! - b.tiles[i]!) ** 2;
  return same - LAYOUT * Math.sqrt(apart / a.tiles.length);
}

/** Views further apart than this aren't compared. */
const LINK_S = 30;
/** Likeness across a cut under which a new scene starts. */
const SAME_SCENE = 0.69;

/** Where scenes start among pictures in order of time. */
export function sceneStarts(times: readonly number[], looks: readonly (Look | null)[]): number[] {
  const across = new Float32Array(times.length).fill(-1);
  for (let i = 0; i < times.length; i += 1) {
    for (let j = i + 1; j < times.length && times[j]! - times[i]! <= LINK_S; j += 1) {
      const [a, b] = [looks[i], looks[j]];
      if (!a || !b) continue;
      const like = alike(a, b);
      for (let cut = i + 1; cut <= j; cut += 1) if (like > across[cut]!) across[cut] = like;
    }
  }
  return times.filter((_, i) => i === 0 || across[i]! < SAME_SCENE);
}

/** Off screen for this long in one scene, and across a change of scene, they are still there. */
const GAP_S = 40;
const GAP_BETWEEN_S = 10;
/** Listed for this long after they were last seen, so that a name can be read; never past the scene. */
const HOLD_S = 8;

/** When somebody seen at these times is listed. `reach`: how long each picture stands for either side of it. */
export function staysOf(seen: readonly number[], starts: readonly number[], reach: number, end: number): Span[] {
  const sceneEnd = (at: number) => starts.find((s) => s > at) ?? end;
  const out: Span[] = [];
  let open: Span | null = null;
  const close = (stay: Span): Span => [Math.max(0, stay[0]), Math.min(end, Math.max(stay[1], Math.min(stay[1] + HOLD_S, sceneEnd(stay[1] - reach))))];
  for (const at of [...seen].sort((a, b) => a - b)) {
    const next: Span = [at - reach, at + reach];
    if (open) {
      const gap = next[0] - open[1];
      if (gap <= (at < sceneEnd(open[1] - reach) ? GAP_S : GAP_BETWEEN_S)) { open = [open[0], Math.max(open[1], next[1])]; continue; }
      out.push(close(open));
    }
    open = next;
  }
  if (open) out.push(close(open));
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
