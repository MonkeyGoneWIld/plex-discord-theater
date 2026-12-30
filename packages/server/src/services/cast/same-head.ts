/**
 * Whose head it is where no face says so. A head is followed through its shot,
 * and the heads of a few minutes that look alike are put together: never two
 * in one picture, and the further apart in time the more alike they have to
 * be. Where a face says whose one of them is, the others are theirs as well,
 * with their back turned or their face in the dark; but not a head with a face
 * on it that isn't like theirs, however alike the hair and the clothes are.
 * Tried on heads whose faces were known, half of them hidden, in six scenes of
 * five titles: 9 in 10 were named, and 98 in 100 of those rightly (29 December).
 */
import { babyLine } from "./baby-weights.js";
import { dot } from "./grouping.js";
import { samePlace, together } from "./places.js";
import { shared, type Box } from "./tracks.js";

/** One head in one picture; how it looks is only noted every now and then. */
export interface SeenHead { picture: number; at: number; box: Box; look: Int8Array | null }
/** A face, and its name by its place in the cast, where it has one. */
export interface FaceOn { box: Box; person: number | null; quality: number; vector: Float32Array }

/** The next picture may be this much later: one in which it wasn't found is let pass. */
const MOST_GAP_S = 1.1;
const SAME_PLACE = 0.25;
/** Put together from this mean likeness on, less so much of it for the time between them. */
const TOGETHER = 0.63;
const FALLS = 0.02;
/** So many seconds are gone over at once, and each of them twice, with what is before and with what is after. */
const WINDOW_S = 480;
/** Of a crowd, the ones seen largest and longest. */
const MOST = 400;
/** Two heads with faces less alike than this aren't one person's, whatever the hair and the clothes are like: a clear enough look at either is this much, quality by quality. */
const NOT_ONE_FACE = 0.15;
const CLEAR_LOOK = 0.4;
/** What was seen of somebody's face, quality by quality, for their name to go on to heads without one: a blurred second of it had named a stranger all through a scene. */
const SPREADS = 0.6;

export type HeadTrack = SeenHead[];

/** Heads in order of time, as the ones that are one person's in one shot. `cut(a, b)`: another shot starts between those two pictures. */
export function followHeads(heads: readonly SeenHead[], cut: (from: number, to: number) => boolean): HeadTrack[] {
  const tracks: HeadTrack[] = [];
  let open: HeadTrack[] = [];
  for (let i = 0; i < heads.length;) {
    const { picture, at } = heads[i]!;
    const here: SeenHead[] = [];
    for (; i < heads.length && heads[i]!.picture === picture; i += 1) here.push(heads[i]!);
    open = open.filter((t) => { const last = t[t.length - 1]!; return at - last.at <= MOST_GAP_S && !cut(last.picture, picture); });
    const pairs = open.flatMap((track) => here.map((head) => ({ track, head, place: shared(track[track.length - 1]!.box, head.box) }))).filter((p) => p.place >= SAME_PLACE).sort((a, b) => b.place - a.place);
    const taken = new Set<unknown>();
    for (const { track, head } of pairs) {
      if (taken.has(track) || taken.has(head)) continue;
      taken.add(track).add(head);
      track.push(head);
    }
    for (const head of here) if (!taken.has(head)) { const track = [head]; tracks.push(track); open.push(track); }
  }
  return tracks;
}

/** The face is on this head. */
export const isOn = (face: Box, head: Box): boolean => {
  const [x, y] = [face[0] + face[2] / 2, face[1] + face[3] / 2];
  return x > head[0] && x < head[0] + head[2] && y > head[1] && y < head[1] + head[3];
};

const looksOf = (track: HeadTrack) => together(track.flatMap((h) => h.look ?? []));

interface Known {
  track: HeadTrack; person: number | null; look: Float32Array | null; from: number; to: number; pictures: Set<number>;
  /** The face on it, where there was a clear enough look at it, and how much was seen of the one that has the name. */
  face: Float32Array | null; seen: number;
}

function faceOf(faces: readonly FaceOn[]): Float32Array | null {
  if (faces.reduce((sum, f) => sum + f.quality, 0) < CLEAR_LOOK) return null;
  const sum = new Float32Array(faces[0]!.vector.length);
  for (const { vector, quality } of faces) for (let i = 0; i < sum.length; i += 1) sum[i]! += vector[i]! * quality;
  const length = Math.sqrt(dot(sum, sum)) || 1;
  return sum.map((v) => v / length);
}

/** What was found out of some minutes of the film stands for as long as there is nothing new in them. */
export type HeadsKept = Map<number, { sign: string; named: Map<HeadTrack[number], number> }>;

/** Whose heads were in view when: by the faces on them, and by their looks.*/
export function headsOf(tracks: readonly HeadTrack[], facesIn: (picture: number) => readonly FaceOn[], kept: HeadsKept = new Map()): Map<number, number[]> {
  const all = tracks.map((track): Known => {
    const votes = new Map<number, number>();
    const on = new Set<FaceOn>();
    for (const h of track) for (const f of facesIn(h.picture)) if (isOn(f.box, h.box)) { on.add(f); if (f.person !== null) votes.set(f.person, (votes.get(f.person) ?? 0) + f.quality); }
    const [person, seen] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    return { track, person, seen, face: faceOf([...on].filter((f) => person === null || f.person === person)), look: looksOf(track), from: track[0]!.at, to: track[track.length - 1]!.at, pictures: new Set(track.map((h) => h.picture)) };
  });
  const byLooks = new Map<HeadTrack[number], number | null>();
  const windows = new Map<number, Known[]>();
  for (const k of all) if (k.look) for (const w of [Math.floor(k.from / WINDOW_S) * 2, Math.floor(k.from / WINDOW_S + 0.5) * 2 - 1]) { const of = windows.get(w); if (of) of.push(k); else windows.set(w, [k]); }
  for (const [w, of] of windows) {
    if (!of.some((k) => k.person !== null) || of.every((k) => k.person !== null)) continue;
    const sign = of.map((k) => `${k.track[0]!.picture}:${k.track.length}:${k.person ?? ""}`).join(" ");
    let had = kept.get(w);
    if (had?.sign !== sign) kept.set(w, (had = { sign, named: namedIn(of) }));
    // Told two ways by what is before them and what is after, they stay without a name.
    for (const [head, person] of had.named) byLooks.set(head, byLooks.has(head) && byLooks.get(head) !== person ? null : person);
  }
  const out = new Map<number, number[]>();
  for (const { track, person: byFace } of all) {
    const person = byFace ?? byLooks.get(track[0]!) ?? null;
    if (person === null) continue;
    const at = out.get(person);
    if (at) at.push(...track.map((h) => h.at)); else out.set(person, track.map((h) => h.at));
  }
  return out;
}

/** The heads of some minutes put together, the most alike first; and the names that gives to those that had none, by the first head of each track. */
function namedIn(tracks: readonly Known[]): Map<HeadTrack[number], number> {
  const size = (k: Known) => Math.max(...k.track.map((h) => h.box[3])) * Math.sqrt(k.track.length) * (k.person === null ? 1 : 10);
  const of = tracks.length <= MOST ? tracks : [...tracks].sort((a, b) => size(b) - size(a)).slice(0, MOST);
  const n = of.length;
  const like = new Float32Array(n * n);
  const apart = new Uint8Array(n * n);
  for (let a = 0; a < n; a += 1) {
    for (let b = a + 1; b < n; b += 1) {
      const [x, y] = [of[a]!, of[b]!];
      const away = Math.max(0, y.from - x.to, x.from - y.to);
      let both = false;
      if (!away) for (const p of x.pictures) if (y.pictures.has(p)) { both = true; break; }
      const never = both || (x.person !== null && y.person !== null && x.person !== y.person) || (x.face !== null && y.face !== null && (x.person === null || x.person !== y.person) && dot(x.face, y.face) < NOT_ONE_FACE);
      like[a * n + b] = like[b * n + a] = samePlace(x.look!, y.look!) - FALLS * Math.log1p(away);
      apart[a * n + b] = apart[b * n + a] = never ? 1 : 0;
    }
  }
  const person = of.map((k) => k.person);
  const members = of.map((_, i) => [i]);
  const active = of.map(() => true);
  /** Whom each is most like, of those it may be put with. */
  const nearest = new Int32Array(n).fill(-1);
  const look = (a: number) => {
    let best = -1;
    for (let b = 0; b < n; b += 1) if (b !== a && active[b] && !apart[a * n + b] && (best < 0 || like[a * n + b]! > like[a * n + best]!)) best = b;
    nearest[a] = best;
  };
  for (let a = 0; a < n; a += 1) look(a);
  for (;;) {
    let a = -1;
    for (let i = 0; i < n; i += 1) if (active[i] && nearest[i]! >= 0 && (a < 0 || like[i * n + nearest[i]!]! > like[a * n + nearest[a]!]!)) a = i;
    if (a < 0 || like[a * n + nearest[a]!]! < TOGETHER) break;
    const b = nearest[a]!;
    const [x, y] = [members[a]!.length, members[b]!.length];
    active[b] = false;
    members[a]!.push(...members[b]!);
    person[a] ??= person[b]!;
    for (let c = 0; c < n; c += 1) {
      if (c === a || !active[c]) continue;
      like[a * n + c] = like[c * n + a] = (like[a * n + c]! * x + like[b * n + c]! * y) / (x + y);
      if (apart[b * n + c] || (person[a] !== null && person[c] !== null && person[a] !== person[c])) apart[a * n + c] = apart[c * n + a] = 1;
    }
    for (let c = 0; c < n; c += 1) if (active[c] && (c === a || nearest[c] === a || nearest[c] === b || (nearest[c]! >= 0 && apart[c * n + nearest[c]!]))) look(c);
    // Closer to the two together than to whomever it was closest to before.
    for (let c = 0; c < n; c += 1) if (active[c] && c !== a && !apart[c * n + a] && (nearest[c]! < 0 || like[c * n + a]! > like[c * n + nearest[c]!]!)) nearest[c] = a;
  }
  const out = new Map<HeadTrack[number], number>();
  const seen = (group: readonly number[]) => group.reduce((sum, i) => sum + (of[i]!.person === null ? 0 : of[i]!.seen), 0);
  members.forEach((group, a) => { if (active[a] && person[a] !== null && seen(group) >= SPREADS) for (const i of group) if (of[i]!.person === null) out.set(of[i]!.track[0]!, person[a]!); });
  return out;
}

/** From here on it is a baby: no one of over 1,700 heads that had a name in seven scenes came near, and the two babies in them were over it. */
const A_BABY = 1;
/** Nobody in the credits is a baby, and to the face reader all of them look much the same: like the youngest there is a photo of. */
export function isBaby(looks: readonly Int8Array[]): boolean {
  if (!looks.length) return false;
  return looks.reduce((sum, look) => sum + babyLine(look), 0) / looks.length >= A_BABY;
}
