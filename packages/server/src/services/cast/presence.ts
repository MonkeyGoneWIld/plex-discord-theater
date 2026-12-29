/**
 * Who is in a scene while nobody can see their face: with their back to the
 * camera, behind somebody, or only answered to. No single rule says so. A few
 * seconds of film at a time, everybody seen around then is weighed by what is
 * known of them and of the place: how long ago they were seen and how soon
 * they are seen again, whether the film was in one place all the while, who
 * else is there. How much each of these counts was learned from scenes marked
 * by eye (presence-weights.ts).
 */
import { samePlace } from "./places.js";
import type { Span } from "./timeline.js";
import { BASE, TREES } from "./presence-weights.js";

/** Part of a shot, a few seconds long. `cut`: a shot starts with it. */
export interface Moment { from: number; to: number; cut: boolean; black: boolean; place: Float32Array | null; /** The most heads there were in one picture of it. */ heads: number }
/** When somebody was seen: beyond doubt, and faces that are more like them than like anybody else in the cast, but not enough to say so. */
export interface SeenThen { sure: readonly number[]; maybe: readonly Span[] }

/** Nobody is weighed who isn't seen within this of it, before or after. */
const AROUND_S = 240;
/** The film is in one place as long as two views on either side of a cut, no further apart than this, are alike. */
const LINK_S = 30;
/** Less alike than this and the film has gone somewhere else. */
const ELSEWHERE = 0.6;
/** Views of theirs further away than this say nothing of the place. */
const THEIR_PLACE_S = 120;
/** Seen within so long of each other they are together, and still are for a while. */
const TOGETHER_S = 15;
const STILL_TOGETHER_S = 90;
const NEVER = -0.2;

/** What speaks for somebody being there, in the order the weights have it. */
export const CLUES = ["here", "near", "far", "both", "secs30", "secs90", "secs300", "withThem", "without", "people", "placeStep", "length", "maybe30", "maybe90", "maybeBefore", "maybeAfter", "stretch", "stretchShare", "stretchMaybe", "stretchFrom", "stretchMoments", "visits60", "stretchVisits", "stretchSpan", "place", "linkWorst", "linkBest", "share60", "heads"] as const;

/** Every one of `people` at every moment they may be there, with the clues for it. */
export function weigh(moments: readonly Moment[], people: ReadonlyMap<number, SeenThen>, each: (person: number, moment: number, clues: Float64Array) => void): void {
  const N = moments.length;
  if (!N) return;
  const mid = moments.map((m) => (m.from + m.to) / 2);
  const long = moments.map((m) => m.to - m.from);
  const indexOf = (at: number) => { let [a, z] = [0, N]; while (a < z) { const m = (a + z) >> 1; if (moments[m]!.to <= at) a = m + 1; else z = m; } return Math.min(a, N - 1); };

  // How alike the places of two moments are, for all that are near enough to each other.
  const alike = moments.map((a, i) => {
    let j = i + 1;
    while (j < N && mid[j]! - mid[i]! < THEIR_PLACE_S) j += 1;
    return Float32Array.from({ length: j - i - 1 }, (_, n) => likeness(a.place, moments[i + 1 + n]!.place));
  });
  const like = (a: number, b: number) => (a === b ? 1 : a < b ? alike[a]![b - a - 1]! : alike[b]![a - b - 1]!);
  /** The likest two views on either side of where moment `i` starts. */
  const across = new Float32Array(N).fill(-1);
  for (let i = 0; i < N; i += 1) {
    for (let j = i + 1; j < N && moments[j]!.from - moments[i]!.to <= LINK_S; j += 1) {
      const l = like(i, j);
      for (let c = i + 1; c <= j; c += 1) if (l > across[c]!) across[c] = l;
    }
  }
  for (let i = 0; i < N; i += 1) if (!i || !moments[i]!.cut) across[i] = 1;
  /** The stretch in one place each moment is in: its first and its last. */
  const first = new Int32Array(N);
  const last = new Int32Array(N);
  for (let i = 0; i < N; i += 1) first[i] = i && across[i]! >= ELSEWHERE ? first[i - 1]! : i;
  for (let i = N - 1; i >= 0; i -= 1) last[i] = i < N - 1 && first[i + 1] === first[i] ? last[i + 1]! : i;
  const within = (seconds: number) => { let [a, z] = [0, 0]; return mid.map((m) => { while (mid[a]! < m - seconds) a += 1; while (z < N && mid[z]! <= m + seconds) z += 1; return [a, z] as const; }); };
  const [in30, in60, in90, in300] = [within(30), within(60), within(90), within(300)];

  const there = moments.map(() => new Set<number>());
  for (const [person, { sure }] of people) for (const at of sure) there[indexOf(at)]!.add(person);
  const clues = new Float64Array(CLUES.length);
  for (const [person, { sure, maybe }] of people) {
    if (!sure.length) continue;
    const seen = [...new Set(sure.map(indexOf))].sort((a, b) => a - b);
    const sum = new Float64Array(N + 1);
    { let n = 0; for (let i = 0; i < N; i += 1) { const is = seen[n] === i; if (is) n += 1; sum[i + 1] = sum[i]! + (is ? long[i]! : 0); } }
    const seconds = ([a, z]: readonly [number, number]) => sum[z]! - sum[a]!;
    const maybeIn = new Set(maybe.flatMap(([from, to]) => { const [a, z] = [indexOf(from), indexOf(to)]; return Array.from({ length: z - a + 1 }, (_, n) => a + n); }));
    /** Each time they come into view again. */
    const visits = seen.filter((i, n) => n === 0 || seen[n - 1]! < i - 1);
    const company = new Map<number, number[]>();
    for (const i of seen) {
      const meet = (j: number) => { for (const other of there[j]!) if (other !== person) { const t = company.get(other); if (t) t.push(mid[j]!); else company.set(other, [mid[j]!]); } };
      for (let j = i; j >= 0 && mid[i]! - mid[j]! < TOGETHER_S; j -= 1) meet(j);
      for (let j = i + 1; j < N && mid[j]! - mid[i]! < TOGETHER_S; j += 1) meet(j);
    }
    let n = 0;
    for (let k = 0; k < N; k += 1) {
      while (n < seen.length && seen[n]! < k) n += 1;
      const m = moments[k]!;
      const here = seen[n] === k;
      const before = here ? k : seen[n - 1] ?? -1;
      const after = here ? k : seen[n] ?? -1;
      const since = before < 0 ? AROUND_S : Math.min(AROUND_S, Math.max(0, m.from - moments[before]!.to));
      const until = after < 0 ? AROUND_S : Math.min(AROUND_S, Math.max(0, moments[after]!.from - m.to));
      let [maybeSince, maybeUntil, maybe30, maybe90] = [AROUND_S, AROUND_S, 0, 0];
      for (const [from, to] of maybe) {
        if (to < m.from) maybeSince = Math.min(maybeSince, m.from - to);
        else if (from > m.to) maybeUntil = Math.min(maybeUntil, from - m.to);
        else maybeSince = maybeUntil = 0;
        const away = Math.max(0, from - mid[k]!, mid[k]! - to);
        if (away < 30) maybe30 += to - from + 0.5;
        if (away < 90) maybe90 += to - from + 0.5;
      }
      if (Math.min(since, until, maybeSince, maybeUntil) >= AROUND_S) continue;
      let [linkBefore, linkAfter] = [since < AROUND_S ? 1 : 0, until < AROUND_S ? 1 : 0];
      if (linkBefore) for (let c = before + 1; c <= k; c += 1) linkBefore = Math.min(linkBefore, across[c]!);
      if (linkAfter) for (let c = k + 1; c <= after; c += 1) linkAfter = Math.min(linkAfter, across[c]!);
      let place = here ? 1 : NEVER;
      if (!here) {
        for (let q = n - 1; q >= 0 && mid[k]! - mid[seen[q]!]! < THEIR_PLACE_S; q -= 1) place = Math.max(place, like(seen[q]!, k));
        for (let q = n; q < seen.length && mid[seen[q]!]! - mid[k]! < THEIR_PLACE_S; q += 1) place = Math.max(place, like(seen[q]!, k));
      }
      let [withThem, without] = [0, 0];
      for (const other of there[k]!) {
        if (other === person) continue;
        if (company.get(other)?.some((t) => Math.abs(t - mid[k]!) < STILL_TOGETHER_S)) withThem += 1; else without += 1;
      }
      const [a, z] = [first[k]!, last[k]!];
      const stretch = moments[z]!.to - moments[a]!.from;
      let [theirFirst, theirLast] = [-1, -1];
      { let q = n; while (q > 0 && seen[q - 1]! >= a) q -= 1; if (q < seen.length && seen[q]! <= z) { theirFirst = seen[q]!; while (q < seen.length && seen[q]! <= z) { theirLast = seen[q]!; q += 1; } } }
      let maybeHere = 0;
      for (const i of maybeIn) if (i >= a && i <= z) maybeHere += long[i]!;
      const from = theirFirst < 0 ? 200 : k < theirFirst ? moments[theirFirst]!.from - m.to : k > theirLast ? m.from - moments[theirLast]!.to : 0;
      clues.set([
        here ? 1 : 0, Math.min(since, until), Math.max(since, until), since < AROUND_S && until < AROUND_S ? 1 : 0,
        seconds(in30[k]!), seconds(in90[k]!), seconds(in300[k]!), withThem, without, there[k]!.size, across[k]!, long[k]!,
        Math.min(30, maybe30), Math.min(60, maybe90), maybeSince, maybeUntil,
        Math.min(300, stretch), seconds([a, z + 1]) / stretch, Math.min(1, maybeHere / stretch), Math.min(200, from), Math.min(60, z - a),
        visits.filter((i) => Math.abs(mid[i]! - mid[k]!) < 60).length, Math.min(20, visits.filter((i) => i >= a && i <= z).length), theirFirst < 0 ? 0 : (moments[theirLast]!.to - moments[theirFirst]!.from) / stretch,
        place, Math.min(linkBefore, linkAfter), Math.max(linkBefore, linkAfter), seconds(in60[k]!) / 120,
        m.heads,
      ]);
      each(person, k, clues);
    }
  }
}

const likeness = (a: Float32Array | null, b: Float32Array | null) => (a && b ? samePlace(a, b) : NEVER);

/** Trees one after another, each of their nodes a clue and a number, and where to go on when the clue is larger; or, in place of a clue, -1 and what it adds. */
export interface Weights { base: number; clue: Int16Array; number: Float64Array; else: Int32Array; roots: number[] }
export function weights(base: number, trees: string): Weights {
  const [clue, number, other, roots]: [number[], number[], number[], number[]] = [[], [], [], []];
  for (const tree of trees.trim().split("\n")) {
    const said = tree.split(" ");
    let at = 0;
    const read = () => {
      const me = clue.length;
      const [c, n] = said[at++]!.split(/[<=]/);
      clue.push(c ? Number(c) : -1); number.push(Number(n)); other.push(0);
      if (!c) return;
      read();
      other[me] = clue.length;
      read();
    };
    roots.push(clue.length);
    read();
  }
  return { base, clue: Int16Array.from(clue), number: Float64Array.from(number), else: Int32Array.from(other), roots };
}
/** The chance that somebody with those clues is there. */
export function chance(w: Weights, clues: Float64Array): number {
  let sum = w.base;
  for (let at of w.roots) {
    for (let c = w.clue[at]!; c >= 0; c = w.clue[at]!) at = clues[c]! <= w.number[at]! ? at + 1 : w.else[at]!;
    sum += w.number[at]!;
  }
  return 1 / (1 + Math.exp(-sum));
}

/** Listed from this chance on; and while more of the film is still being read, whoever was listed already stays down to that one: nobody comes and goes with every ten seconds of it. */
const THERE = 0.55;
const STILL_THERE = 0.35;
/** Away for no longer than this they never left the list, and for less than this in all nobody is put on it unless they were clearly seen. */
const BACK_S = 20;
const LEAST_S = 4;
const CLEARLY_S = 1.5;
/** A picture stands for so long before and after it. */
const REACH_S = 0.25;

let learned: Weights | null = null;

/** When each of them is listed. `had`: when they were, as far as was known before this. */
export function presentIn(moments: readonly Moment[], people: ReadonlyMap<number, SeenThen>, had: ReadonlyMap<number, readonly Span[]> = new Map(), by: Weights = (learned ??= weights(BASE, TREES))): Map<number, Span[]> {
  const out = new Map<number, Span[]>();
  const inside = (person: number, { from, to }: Moment) => people.get(person)!.sure.filter((at) => at >= from && at < to);
  weigh(moments, people, (person, k, clues) => {
    const m = moments[k]!;
    if (m.black) return;
    const before = had.get(person)?.some(([from, to]) => m.from < to && m.to > from) ?? false;
    if (chance(by, clues) < (before ? STILL_THERE : THERE)) return;
    let spans = out.get(person);
    if (!spans) out.set(person, (spans = []));
    // In the middle of a shot they come and go when they are seen to.
    const seen = inside(person, m);
    const last = spans[spans.length - 1];
    const from = m.cut || !seen.length || last?.[1] === m.from ? m.from : Math.max(m.from, seen[0]! - REACH_S);
    if (last && from - last[1] <= BACK_S) last[1] = m.to; else spans.push([from, m.to]);
  });
  for (const [person, spans] of out) {
    const { sure } = people.get(person)!;
    out.set(person, spans.filter(([from, to]) => to - from >= LEAST_S || sure.filter((at) => at >= from && at < to).length * 2 * REACH_S >= CLEARLY_S));
  }
  return out;
}
