/**
 * Which character a drawn head is. Two pictures of one character are not as
 * alike as two photos of one face, and what settles it is not how like
 * somebody a head is but how much more than like anybody else of the series.
 * So each of the heads that belong together says whom it is like, by how far
 * that one is ahead, and most of them agree; strangers' heads each say
 * somebody else. Tried on six minutes each of 13 series and films, 1,080 heads
 * named by eye: 91 in 100 of them were on the list, and 11 in 100 of those
 * listed were nowhere to be seen (29 December).
 */
import { dot, type Group, type Named, type Sighting } from "./grouping.js";

/** One of the characters: `own` is AniList's picture of them, whole and the head alone; `looks`, those of the collection (anime.ts). */
export interface Drawn { person: number; main: boolean; own: Float32Array[]; looks: Float32Array[] }

/** Mean likeness from which two groups are one character's. */
export const DRAWN_TOGETHER = 0.86;
/** Of their looks in the collection, those it is most like. */
const NEAREST = 3;
/** A lead is likelier than somebody who has one line, and who is speaking just then likelier than who isn't. */
const LEAD = 0.06;
const SPEAKS = 0.04;
/** How sharply a head decides, and among how many at most: of 350 characters most only water its vote down. */
const SHARP = 0.07;
const AMONG = 40;
/** Named with this share of what the heads say, and so much more than the next one. */
const SHARE = 0.2;
const AHEAD = 1.7;
/** Somebody is perhaps who most of what they say is for. */
const MAYBE = 0.35;
/** Pictures of a group past this many make it no surer. */
const ENOUGH = 6;
/** Like somebody named in this title already, by so much more than like another; and its heads not against it. */
const AGAIN = 0.83;
const AGAIN_BY = 0.02;
const NOT_AGAINST = 0.2;
/**
 * Somebody is in the title at all once there was a clear view of them: more
 * than a look or two, this like them, with this share of the votes, and once so
 * high in the picture; of a lead one look will do. Every wrong name rested on a
 * glimpse or two of a stranger, or on small heads in a crowd.
 */
const CLEARLY = { looks: 3, like: 0.72, share: 0.35, high: 0.16 };
/** This like them, a smaller share will do. */
const ALIKE = { like: 0.85, share: 0.22 };
const CLEARLY_A_LEAD = { looks: 1, like: 0.6, share: 0.2, high: 0 };
/** Two characters whose looks in the collection are this alike: pictures with both in them. They stay with the one they fit better. */
const BOTH = 0.96;

const mean = (of: readonly Float32Array[]): Float32Array => {
  const sum = new Float32Array(of[0]!.length);
  for (const v of of) for (let i = 0; i < sum.length; i += 1) sum[i]! += v[i]!;
  let length = 0;
  for (const v of sum) length += v * v;
  length = Math.sqrt(length) || 1;
  return sum.map((v) => v / length);
};

export class DrawnCast {
  readonly people: readonly Drawn[];
  /** How like each of them a look is; a head is looked at once for several pictures. */
  readonly #like = new WeakMap<Float32Array, Float32Array>();

  constructor(people: readonly Drawn[]) {
    const middles = people.map((p) => (p.looks.length ? mean(p.looks) : null));
    const fits = people.map((p, i) => (middles[i] ? Math.max(-1, ...p.own.map((o) => dot(o, middles[i]!))) : -1));
    const drop = new Set<number>();
    for (let a = 0; a < people.length; a += 1) {
      for (let b = a + 1; b < people.length; b += 1) if (middles[a] && middles[b] && dot(middles[a]!, middles[b]!) > BOTH) drop.add(fits[a]! < fits[b]! ? a : b);
    }
    this.people = people.map((p, i) => (drop.has(i) ? { ...p, looks: [] } : p)).filter((p) => p.own.length || p.looks.length);
  }

  likeness(look: Float32Array): Float32Array {
    let like = this.#like.get(look);
    if (!like) {
      like = Float32Array.from(this.people, ({ main, own, looks }) => {
        let most = -1;
        for (const o of own) most = Math.max(most, dot(o, look));
        if (looks.length) {
          const near = looks.map((o) => dot(o, look)).sort((a, b) => b - a).slice(0, NEAREST);
          most = Math.max(most, near.reduce((a, b) => a + b, 0) / near.length);
        }
        return most + (main ? LEAD : 0);
      });
      this.#like.set(look, like);
    }
    return like;
  }

  /** What so many heads say: each has one vote, shared among those it is like. `speaking`: who has a line at that time, by the subtitles. */
  votes(heads: readonly Sighting[], speaking: (at: number) => ReadonlySet<number> | null): Float64Array {
    const sum = new Float64Array(this.people.length);
    const one = new Float64Array(this.people.length);
    for (const { vector, at } of heads) {
      const like = this.likeness(vector);
      const says = speaking(at);
      let top = -Infinity;
      for (let i = 0; i < one.length; i += 1) { one[i] = like[i]! + (says?.has(this.people[i]!.person) ? SPEAKS : 0); if (one[i]! > top) top = one[i]!; }
      const least = one.length > AMONG ? Float64Array.from(one).sort().at(-AMONG)! : -Infinity;
      let all = 0;
      for (let i = 0; i < one.length; i += 1) { one[i] = one[i]! < least ? 0 : Math.exp((one[i]! - top) / SHARP); all += one[i]!; }
      for (let i = 0; i < one.length; i += 1) sum[i]! += one[i]! / all / heads.length;
    }
    return sum;
  }
}

const together = (a: ReadonlySet<number>, b: ReadonlySet<number>) => { const [few, many] = a.size < b.size ? [a, b] : [b, a]; for (const p of few) if (many.has(p)) return true; return false; };

/** Each group with whichever character it is, or nobody; and who each may be, for want of a name. */
export function nameDrawn(groups: readonly Group[], cast: DrawnCast, speaking: (at: number) => ReadonlySet<number> | null = () => null): Named[] {
  const named: Named[] = groups.map((group) => ({ group, person: null, likeness: 0, sure: 0 }));
  if (!cast.people.length) return named;
  const votes = groups.map((g) => cast.votes(g.sightings, speaking));
  const who = new Array<number>(groups.length).fill(-1);
  const taken = (c: number, g: number) => who.some((w, o) => w === c && together(groups[o]!.pictures, groups[g]!.pictures));

  // The clearest first, and of those as clear the ones seen most. Whose best name is taken in the same picture stays without one.
  const claims = votes.flatMap((v, g) => {
    let [best, next] = [0, 0];
    let c = -1;
    v.forEach((x, i) => { if (x > best) { next = best; best = x; c = i; } else if (x > next) next = x; });
    return c >= 0 && best > SHARE && best >= AHEAD * next ? [{ g, c, share: best, weight: best * Math.sqrt(Math.min(ENOUGH, groups[g]!.sightings.length)) }] : [];
  }).sort((a, b) => b.weight - a.weight);
  for (const { g, c, share } of claims) {
    if (taken(c, g)) continue;
    who[g] = c;
    named[g] = { group: groups[g]!, person: cast.people[c]!.person, likeness: share, sure: Math.min(1, 0.6 + (share - SHARE) * 0.6) };
  }
  // Glimpses alone are nobody's, but for whom the subtitles say is speaking just then.
  const clearly = new Set(claims.flatMap(({ g, c, share }) => {
    if (who[g] !== c) return [];
    const { sightings } = groups[g]!;
    const looks = [...new Set(sightings.map((s) => s.vector))];
    const need = cast.people[c]!.main ? CLEARLY_A_LEAD : CLEARLY;
    const like = looks.reduce((sum, look) => sum + cast.likeness(look)[c]!, 0) / looks.length;
    const says = sightings.some((s) => speaking(s.at)?.has(cast.people[c]!.person));
    return says || (looks.length >= need.looks && like >= need.like && (share >= need.share || (like >= ALIKE.like && share >= ALIKE.share)) && Math.max(...sightings.map((s) => s.box?.[3] ?? 1)) >= need.high) ? [c] : [];
  }));
  who.forEach((c, g) => { if (c >= 0 && !clearly.has(c)) { who[g] = -1; named[g] = { group: groups[g]!, person: null, likeness: 0, sure: 0 }; } });
  // Like somebody named here: how they are drawn in this very title says more than any picture from elsewhere.
  for (let turn = 0, changed = true; changed && turn < 4; turn += 1) {
    changed = false;
    groups.forEach((group, g) => {
      if (who[g]! >= 0) return;
      const like = new Map<number, number>();
      who.forEach((c, o) => { if (c >= 0) like.set(c, Math.max(like.get(c) ?? -1, dot(group.vector, groups[o]!.vector))); });
      const [first, second] = [...like].sort((a, b) => b[1] - a[1]);
      if (!first || first[1] <= AGAIN || (second && first[1] - second[1] <= AGAIN_BY)) return;
      if (votes[g]![first[0]]! <= NOT_AGAINST * Math.max(...votes[g]!) || taken(first[0], g)) return;
      who[g] = first[0];
      named[g] = { group, person: cast.people[first[0]]!.person, likeness: first[1], sure: 0.62 };
      changed = true;
    });
  }
  return named;
}

/**
 * Out of sight for this long, somebody drawn wasn't there: one background looks
 * so much like another that scenes run into each other, and a memory that
 * flashes by twice would last for all there is in between. They stay this long
 * after they were last seen, and are there so long before they are seen again.
 */
const AWAY_S = 45;
const STAYS_S = 8;
const COMES_S = 2;
export function whileSeen(spans: readonly (readonly [number, number])[], seen: readonly number[]): Array<[number, number]> {
  return spans.flatMap(([from, to]) => {
    const times = seen.filter((t) => t >= from - COMES_S && t <= to);
    if (!times.length) return [];
    const out: Array<[number, number]> = [];
    let start = times[0]! - from > AWAY_S ? times[0]! - COMES_S : from;
    times.forEach((t, i) => {
      const next = times[i + 1] ?? to;
      if (next - t <= AWAY_S) return;
      out.push([start, t + STAYS_S]);
      start = next - COMES_S;
    });
    if (to - times[times.length - 1]! <= AWAY_S) out.push([start, to]);
    return out;
  });
}

/** Whom a head followed through a shot is most like, when that isn't enough to say so. */
export function maybeDrawn(heads: readonly Sighting[], cast: DrawnCast): number | null {
  if (!cast.people.length) return null;
  const votes = cast.votes(heads, () => null);
  const best = votes.indexOf(Math.max(...votes));
  return votes[best]! > MAYBE ? cast.people[best]!.person : null;
}
