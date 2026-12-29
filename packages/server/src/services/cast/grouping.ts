/**
 * Who the faces found in a title are: the ones that look alike are put
 * together, two in one picture never, and each group is then given the name of
 * the one in this title's own cast whose photo it is like. Nobody is ever
 * named from outside the cast, and a group like none of them clearly stays
 * without a name.
 *
 * After jellyfin-xray by Jobin Lawrance (GPL-3.0), whose rules these are, with
 * the numbers measured again for the models in faces.ts.
 */

/** One face in one picture. */
export interface Sighting {
  /** The picture's number, and its time in the film, seconds. */
  picture: number;
  at: number;
  vector: Float32Array;
  quality: number;
  /** Where in the picture: x, y, width and height, each a share of it. */
  box?: readonly [number, number, number, number];
}

/**
 * Everyone who may be named: their place in the cast, a vector of each photo,
 * and of each still, a picture out of a film: the character in costume, or how
 * they looked in another title. A still says more of somebody under make-up
 * than any photo does, and needs more care (stillsLimit).
 */
export interface Portrait { person: number; vectors: Float32Array[]; stills?: Float32Array[] }

/** `weight`: how much was seen of them, quality by quality; `each`, what one sighting counts for in it, where that isn't 1. */
export interface Group { sightings: Sighting[]; vector: Float32Array; weight: number; pictures: Set<number>; each?: number }
export interface Named { group: Group; person: number | null; likeness: number; sure: number }

/** Mean likeness under which two groups are two people. */
const TOGETHER = 0.42;
/** Likeness to a photo under which a group stays without a name. */
const LIKE_PHOTO = 0.3;
/** And to be another group of somebody who has one already. */
const LIKE_PHOTO_AGAIN = 0.36;
/** Like someone already named, without a photo of theirs that fits: by how much more than like anyone else. */
const LIKE_NAMED = 0.42;
const LIKE_NAMED_BY = 0.1;
/** How far behind its best match a group may be given to someone else. */
const COMPROMISE = 0.08;
/** How much standing high in the cast tips a close call; it never makes a match. */
const BILLING = 0.04;

export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i]! * b[i]!;
  return sum;
}

function unit(v: Float32Array): Float32Array {
  const length = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / length);
}

interface Node { sightings: Sighting[]; sum: Float32Array; weight: number; pictures: Set<number> }

/**
 * Faces put together by average likeness, nearest neighbours first: the same
 * as joining the closest pair again and again, in the time of comparing each
 * with each a few times over.
 */
export function groupFaces(sightings: readonly Sighting[], together = TOGETHER): Group[] {
  return groupTracks(sightings.map((s) => [s]), together);
}

/** Faces near each other in time are put together first, seconds: a whole film at once has thousands of them, to be compared each with each. */
const AT_FIRST_S = 60;

/** The same, of faces already followed through a shot (tracks.ts). */
export function groupTracks(tracks: readonly (readonly Sighting[])[], together = TOGETHER): Group[] {
  const size = tracks[0]?.[0]?.vector.length ?? 0;
  const minutes = new Map<number, Node[]>();
  for (const track of tracks) {
    const sum = new Float32Array(size);
    let weight = 0;
    for (const s of track) { weight += s.quality; for (let i = 0; i < size; i += 1) sum[i]! += s.vector[i]! * s.quality; }
    const minute = Math.floor(track[0]!.at / AT_FIRST_S);
    minutes.set(minute, [...(minutes.get(minute) ?? []), { sightings: [...track], sum, weight, pictures: new Set(track.map((s) => s.picture)) }]);
  }
  const all = [...minutes.values()].flatMap((of) => nearestFirst(of, together));
  return (minutes.size > 1 ? nearestFirst(all, together) : all)
    .map((n) => ({ sightings: n.sightings, vector: unit(n.sum), weight: n.weight, pictures: n.pictures }))
    .sort((a, b) => b.pictures.size - a.pictures.size);
}

/** In one picture together, for more than this share of the pictures of the one seen less, they are two people. A mirror, or a face found twice, isn't more often. */
const TWICE = 0.05;
function bothSeen(a: { pictures: Set<number> }, b: { pictures: Set<number> }): boolean {
  const [few, many] = a.pictures.size < b.pictures.size ? [a.pictures, b.pictures] : [b.pictures, a.pictures];
  let left = few.size * TWICE;
  for (const p of few) if (many.has(p) && (left -= 1) < 0) return true;
  return false;
}

function nearestFirst(nodes: readonly Node[], together: number): Node[] {
  const size = nodes[0]?.sum.length ?? 0;
  const active = [...nodes];
  const done: Node[] = [];
  const chain: Node[] = [];
  while (active.length) {
    if (!chain.length) chain.push(active[active.length - 1]!);
    const current = chain[chain.length - 1]!;
    const before = chain[chain.length - 2] ?? null;
    // From the link before, so that a tie goes to it, which is what ends a chain.
    let nearest = before;
    let best = before ? dot(current.sum, before.sum) / (current.weight * before.weight) : -Infinity;
    for (const other of active) {
      if (other === current || other === before) continue;
      let sum = 0;
      const [a, b] = [current.sum, other.sum];
      for (let i = 0; i < size; i += 1) sum += a[i]! * b[i]!;
      const like = sum / (current.weight * other.weight);
      if (like > best && !bothSeen(current, other)) { best = like; nearest = other; }
    }
    if (!nearest || best < together) {
      done.push(current);
      active.splice(active.indexOf(current), 1);
      chain.pop();
    } else if (nearest === before) {
      chain.length -= 2;
      active.splice(active.indexOf(current), 1);
      active.splice(active.indexOf(nearest), 1);
      const sum = current.sum.slice();
      for (let i = 0; i < size; i += 1) sum[i]! += nearest.sum[i]!;
      const [few, many] = current.pictures.size < nearest.pictures.size ? [current, nearest] : [nearest, current];
      for (const p of few.pictures) many.pictures.add(p);
      active.push({ sightings: [...current.sightings, ...nearest.sightings], sum, weight: current.weight + nearest.weight, pictures: many.pictures });
    } else chain.push(nearest);
  }
  return done;
}

/** High only where the likeness is strong and clearly ahead of the next one's. */
function sureness(likeness: number, ahead: number): number {
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return clamp((likeness - 0.2) / 0.3) * clamp(0.5 + ahead * 2.5);
}

/**
 * What a few small or blurred faces say counts for less, and what many clear
 * ones say for a little more: over 17 films, every wrong name was of a group
 * of two to seven poor ones.
 */
const seenWell = (g: Group) => 0.8 + 0.45 * Math.min(1, g.weight / 4);

/**
 * On screen for more than half a minute, and clearly: one of the leads, whatever is
 * on their face. It takes less to say which: Captain America's cowl is like
 * Chris Evans, not much, but more than like anybody else in the lead who isn't
 * standing beside it.
 */
const A_LEAD = { of: 15, weight: 9, clear: 0.45, like: 0.33, by: 0.05, sure: 0.62 };

/** Someone's photos fit well and nobody else's do: known, for what a still is held against. */
const KNOWN = 0.4;
const KNOWN_BY = 0.1;
/** Those a still is most like among them, and what one is taken to be where there are fewer. */
const MOST_LIKE_IT = 5;
const LIKE_ANYONE = 0.25;
/** Their photos agree this far: the still only confirms it. */
const PHOTOS_AGREE = 0.3;

/**
 * How sure a name can be that rests on a still alone, with no photo of theirs
 * much like the face. Stills name the Penguin, a blue Mystique and Beast, and
 * some of them name anybody in the same dark light: of 95 such groups over 17
 * films, looked at one by one, 23 were somebody else. What told them apart was
 * the photos after all (theirs a little like it, nobody else's more), a clear
 * face, and a still that isn't like others known to be in the film. This turns
 * away four in five wrongly named faces, and one in twenty-five right ones.
 */
function stillsLimit(photo: number, others: number, still: number, clear: number): number {
  return 0.6 + 1.5 * (0.34 + 0.6 * Math.max(0, photo) - others - 1.6 * still + 1.1 * Math.min(0.6, clear));
}

/** So like their photos, and so much less like anybody else's: them, also where they seem to be in the picture twice. */
const PLAINLY = 0.5;
const PLAINLY_BY = 0.2;

/** Much like a still, and nobody else anywhere near: Beast, in the first minute he is seen, or the child who plays a blue Raven. */
const THE_STILL = { like: 0.6, by: 0.25, sure: 0.65 };

/** Each group with whoever in the cast it is, or nobody. */
export function nameGroups(groups: readonly Group[], cast: readonly Portrait[]): Named[] {
  const named: Named[] = groups.map((group) => ({ group, person: null, likeness: 0, sure: 0 }));
  if (!groups.length || !cast.length) return named;
  const most = (vectors: readonly Float32Array[], v: Float32Array) => Math.max(-1, ...vectors.map((o) => dot(o, v)));
  const photos = groups.map((g) => cast.map((c) => most(c.vectors, g.vector)));
  const like = groups.map((g, i) => cast.map((c, p) => Math.max(photos[i]![p]!, most(c.stills ?? [], g.vector))));
  const next = (of: readonly number[], c: number) => Math.max(0, ...of.filter((_, i) => i !== c));
  const known = photos.map((of) => {
    const c = of.indexOf(Math.max(...of));
    return of[c]! >= KNOWN && of[c]! - next(of, c) >= KNOWN_BY ? c : -1;
  });
  const anyone = new Map<Float32Array, number>();
  /** How like a still of theirs the others are who are known to be in the film. */
  const likeOthers = (still: Float32Array, c: number) => {
    const had = anyone.get(still);
    if (had !== undefined) return had;
    const top = groups.flatMap((g, i) => (known[i]! >= 0 && known[i] !== c ? [dot(still, g.vector)] : [])).sort((a, b) => b - a).slice(0, MOST_LIKE_IT);
    while (top.length < MOST_LIKE_IT) top.push(LIKE_ANYONE);
    const mean = top.reduce((a, b) => a + b, 0) / MOST_LIKE_IT;
    anyone.set(still, mean);
    return mean;
  };
  const limit = groups.map(() => 1);
  const longest = Math.max(...groups.map((g) => g.pictures.size));
  const give = (g: number, c: number) => {
    const group = groups[g]!;
    named[g] = { group, person: cast[c]!.person, likeness: like[g]![c]!, sure: sureness(like[g]![c]!, like[g]![c]! - next(like[g]!, c)) };
    if (photos[g]![c]! >= PHOTOS_AGREE || photos[g]![c]! >= like[g]![c]!) return;
    const still = cast[c]!.stills!.reduce((a, b) => (dot(b, group.vector) > dot(a, group.vector) ? b : a));
    limit[g] = stillsLimit(photos[g]![c]!, next(photos[g]!, c), likeOthers(still, c), group.weight / group.sightings.length);
    if (like[g]![c]! >= THE_STILL.like && like[g]![c]! - next(like[g]!, c) >= THE_STILL.by) limit[g] = Math.max(limit[g]!, THE_STILL.sure);
  };

  // One group each first, whoever fits best over all of them together.
  const score = groups.map((g, i) => {
    const best = Math.max(...like[i]!);
    return cast.map((c, p) => {
      const l = like[i]![p]!;
      return l >= LIKE_PHOTO && l >= best - COMPROMISE ? l + (BILLING * (g.pictures.size / longest)) / (1 + c.person / 5) : 0;
    });
  });
  assign(score).forEach((c, g) => { if (c >= 0) give(g, c); });

  // One person is often several groups: a disguise, a memory, the other side of
  // the face. Not while the two are in one picture, unless it is plainly them:
  // a mirror, a double role, or a few faces that went into the wrong group.
  groups.forEach((group, g) => {
    if (named[g]!.person !== null) return;
    const c = like[g]!.indexOf(Math.max(...like[g]!));
    const plain = photos[g]![c]! >= PLAINLY && photos[g]![c]! - next(like[g]!, c) >= PLAINLY_BY;
    if (plain || (like[g]![c]! >= LIKE_PHOTO_AGAIN && !named.some((n) => n.person === cast[c]!.person && bothSeen(n.group, group)))) give(g, c);
  });

  // Like no photo, but like someone named from one: a face from the side is
  // like the same face from the side, and not much like a portrait. Only from
  // those named by a photo, so that one mistake doesn't spread.
  const byPhoto = named.slice();
  groups.forEach((group, g) => {
    if (byPhoto[g]!.person !== null) return;
    let to = -1;
    let best = -Infinity;
    const likeness = groups.map((other, o) => (o === g ? -1 : dot(group.vector, other.vector)));
    likeness.forEach((l, o) => { if (byPhoto[o]!.person !== null && l > best) { best = l; to = o; } });
    if (to < 0) return;
    const person = byPhoto[to]!.person;
    const rival = Math.max(0, ...likeness.filter((_, o) => o !== g && (byPhoto[o]!.person !== null ? byPhoto[o]!.person !== person : groups[o]!.pictures.size > group.pictures.size)));
    if (best >= LIKE_NAMED && best - rival >= LIKE_NAMED_BY && !byPhoto.some((n) => n.person === person && bothSeen(n.group, group))) {
      named[g] = { group, person, likeness: best, sure: Math.min(sureness(best, best - rival), byPhoto[to]!.sure) };
      limit[g] = limit[to]!;
    }
  });
  named.forEach((n, g) => { n.sure = Math.max(0, Math.min(limit[g]!, n.sure * seenWell(n.group))); });

  const surely = named.filter((n) => n.person !== null && n.sure >= A_LEAD.sure);
  named.forEach((n, g) => {
    if (n.sure >= A_LEAD.sure || n.group.weight < A_LEAD.weight || n.group.weight / n.group.sightings.length / (n.group.each ?? 1) < A_LEAD.clear) return;
    const leads = cast.flatMap((c, i) => (c.person < A_LEAD.of && !surely.some((o) => o.person === c.person && bothSeen(o.group, n.group)) ? [i] : []))
      .sort((a, b) => like[g]![b]! - like[g]![a]!);
    const [first, second] = [like[g]![leads[0] ?? -1] ?? 0, like[g]![leads[1] ?? -1] ?? 0];
    if (leads.length > 1 && first >= A_LEAD.like && first - second >= A_LEAD.by) named[g] = { group: n.group, person: cast[leads[0]!]!.person, likeness: first, sure: A_LEAD.sure };
  });
  return named;
}

/** The pairs of rows and columns with the most between them, each used once (the Hungarian method); -1 for a row left with nothing. */
export function assign(score: readonly (readonly number[])[]): number[] {
  const rows = score.length;
  const cols = score[0]?.length ?? 0;
  const out = new Array<number>(rows).fill(-1);
  if (rows > cols) {
    // A film has a hundred people and a thousand faces: its time goes with the square of the first of the two.
    assign(Array.from({ length: cols }, (_, c) => score.map((r) => r[c]!))).forEach((r, c) => { if (r >= 0) out[r] = c; });
    return out;
  }
  const u = new Float64Array(rows + 1);
  const v = new Float64Array(cols + 1);
  const rowOf = new Int32Array(cols + 1);
  const way = new Int32Array(cols + 1);
  for (let i = 1; i <= rows; i += 1) {
    rowOf[0] = i;
    let j0 = 0;
    const least = new Float64Array(cols + 1).fill(Infinity);
    const used = new Uint8Array(cols + 1);
    do {
      used[j0] = 1;
      const i0 = rowOf[j0]!;
      const of = score[i0 - 1]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= cols; j += 1) {
        if (used[j]) continue;
        const now = -of[j - 1]! - u[i0]! - v[j]!;
        if (now < least[j]!) { least[j] = now; way[j] = j0; }
        if (least[j]! < delta) { delta = least[j]!; j1 = j; }
      }
      for (let j = 0; j <= cols; j += 1) {
        if (used[j]) { u[rowOf[j]!]! += delta; v[j]! -= delta; } else least[j]! -= delta;
      }
      j0 = j1;
    } while (rowOf[j0] !== 0);
    do { const j1 = way[j0]!; rowOf[j0] = rowOf[j1]!; j0 = j1; } while (j0);
  }
  for (let j = 1; j <= cols; j += 1) if (rowOf[j]! > 0 && score[rowOf[j]! - 1]![j - 1]! > 0) out[rowOf[j]! - 1] = j - 1;
  return out;
}

/** Not enough to name a face by, but more like this one than like anybody else in the cast: at least so like, by so much, with a little for standing high in it. */
const MAYBE = 0.33;
const MAYBE_BY = 0.05;
const MAYBE_BILLING = 0.06;

/** Who a face followed through a shot may be, when nobody can say so for certain. */
export function maybeOf(face: readonly { vector: Float32Array; quality: number }[], cast: readonly Portrait[]): number | null {
  const sum = new Float32Array(face[0]!.vector.length);
  for (const { vector, quality } of face) for (let i = 0; i < sum.length; i += 1) sum[i]! += vector[i]! * quality;
  const v = unit(sum);
  let [who, best, next]: [number | null, number, number] = [null, -1, -1];
  for (const { person, vectors, stills } of cast) {
    let like = -1;
    for (const o of vectors) like = Math.max(like, dot(o, v));
    for (const o of stills ?? []) like = Math.max(like, dot(o, v));
    like += MAYBE_BILLING / (1 + person / 5);
    if (like > best) [who, best, next] = [person, like, best]; else if (like > next) next = like;
  }
  return best >= MAYBE && best - next >= MAYBE_BY ? who : null;
}
