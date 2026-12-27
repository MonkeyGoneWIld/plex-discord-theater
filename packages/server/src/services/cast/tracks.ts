/**
 * One face followed through a shot: in pictures half a second apart it is in
 * much the same place and looks much the same, so that a head turning away, or
 * a step into the dark, stays tied to the clear view just before it. What is
 * known of the clear one is then known of all of them.
 */
import { dot } from "./grouping.js";

export type Box = [x: number, y: number, w: number, h: number];
export interface Placed { picture: number; at: number; vector: Float32Array; quality: number; box: Box }

/** The next picture may be this much later: one in which it wasn't found is let pass. */
const MOST_GAP_S = 1.1;
/** How much of the two places is shared, and how alike the faces are: either much of the one, or enough of both. */
const SAME_PLACE = 0.5;
const NEARBY = 0.15;
const SAME_FACE = 0.35;
const NOT_ANOTHER = 0.12;

export function shared(a: Box, b: Box): number {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w <= 0 || h <= 0 ? 0 : (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h);
}

/** Faces in order of time, as the ones that are one person's in one shot. `cut(a, b)`: another shot starts between those two pictures. */
export function follow<T extends Placed>(faces: readonly T[], cut: (from: number, to: number) => boolean = () => false): T[][] {
  const tracks: T[][] = [];
  let open: T[][] = [];
  for (let i = 0; i < faces.length;) {
    const here: T[] = [];
    const { picture, at } = faces[i]!;
    for (; i < faces.length && faces[i]!.picture === picture; i += 1) here.push(faces[i]!);
    open = open.filter((t) => at - t[t.length - 1]!.at <= MOST_GAP_S);
    const pairs = open.flatMap((track) => {
      const last = track[track.length - 1]!;
      const same = !cut(last.picture, picture);
      return here.flatMap((face) => {
        const place = shared(last.box, face.box);
        const like = dot(last.vector, face.vector);
        const fits = (place >= NEARBY && like >= SAME_FACE) || (same && place >= SAME_PLACE && like >= NOT_ANOTHER);
        return fits ? [{ track, face, score: place + like }] : [];
      });
    }).sort((a, b) => b.score - a.score);
    const taken = new Set<unknown>();
    for (const { track, face } of pairs) {
      if (taken.has(track) || taken.has(face)) continue;
      taken.add(track).add(face);
      track.push(face);
    }
    for (const face of here) if (!taken.has(face)) { const track = [face]; tracks.push(track); open.push(track); }
  }
  return tracks;
}
