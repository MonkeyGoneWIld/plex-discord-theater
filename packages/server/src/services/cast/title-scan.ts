/**
 * One title as its pictures are looked at: the faces so far, and who of the
 * cast is listed when, worked out again as more of them come in. The first few
 * minutes are enough for the ones seen clearly; the rest get their names as
 * the bot has seen them more often, and everybody is gone over once more when
 * the whole title is in.
 */
import type { Face } from "./faces.js";
import { dot, groupFaces, nameGroups, type Named, type Portrait, type Sighting } from "./grouping.js";
import { joined, sceneStarts, staysOf, type Look, type Span } from "./timeline.js";

/** How sure of a name to show it, while pictures are still coming, and once all of them are in. */
const SURE_SO_FAR = 0.65;
const SURE = 0.6;
/** A face smaller, or turned further aside, says too little about whose it is. */
const LEAST_QUALITY = 0.08;
const MOST_ASIDE = 1;
/** Somebody without a name is counted once they were in this many pictures, and clearly enough to be one person. */
const SOMEBODY = 3;
const SOMEBODY_CLEAR = 0.3;
/** How like the face somebody put right by hand another has to be, to be the same one. */
const SAME_FACE = 0.7;
/** Pictures of each person kept for the dashboard, and how far apart. */
const SAMPLES = 6;
const SAMPLE_GAP_S = 10;

/** Put right by hand in the dashboard: this face is that one of the cast, or nobody in it (null). */
export interface Fix { vector: Float32Array; person: number | null }
export interface Sample { picture: number; box: [x: number, y: number, w: number, h: number] }
/** Everyone the scan told apart, for the dashboard to put right: the ones seen most first. */
export interface FoundPerson { person: number | null; shown: boolean; sure: number; pictures: number; weight: number; vector: Float32Array; samples: Sample[]; spans: Span[] }

export interface ScanResult {
  /** Where every picture has been looked at. */
  covered: Span[];
  pictures: number;
  /** When each of the cast is listed, by their place in it. */
  cast: Array<{ person: number; spans: Span[] }>;
  /** When somebody is there who couldn't be named: one entry each. */
  unknown: Span[][];
  /** Only once the title is done. */
  found?: FoundPerson[];
}

interface Seen extends Sighting { box: Sample["box"] }

export class TitleScan {
  #cast: Portrait[];
  #fixes: Fix[];
  /** Seconds from one picture looked at to the next. */
  readonly #step: number;
  readonly #end: number;
  readonly #looks = new Map<number, Look | null>();
  #faces: Seen[] = [];

  constructor(options: { cast: Portrait[]; fixes?: Fix[]; stepS: number; endS: number }) {
    this.#cast = options.cast;
    this.#fixes = options.fixes ?? [];
    this.#step = options.stepS;
    this.#end = options.endS;
  }

  /** More photos of the cast have come in, or somebody was put right by hand. */
  recast(cast: Portrait[], fixes: Fix[]): void {
    this.#cast = cast;
    this.#fixes = fixes;
  }

  /** `n` counts the pictures looked at, one step after another. */
  add(n: number, faces: readonly Face[], look: Look | null): void {
    if (this.#looks.has(n)) return;
    this.#looks.set(n, look);
    for (const f of faces) {
      if (f.quality < LEAST_QUALITY || f.aside > MOST_ASIDE) continue;
      this.#faces.push({ picture: n, at: n * this.#step, vector: f.vector, quality: f.quality, box: [f.box.x, f.box.y, f.box.w, f.box.h] });
    }
  }

  result(done: boolean): ScanResult {
    const numbers = [...this.#looks.keys()].sort((a, b) => a - b);
    const times = numbers.map((n) => n * this.#step);
    const reach = this.#step / 2;
    const starts = sceneStarts(times, numbers.map((n) => this.#looks.get(n) ?? null));
    const covered = joined(times.map((t): Span => [Math.max(0, t - reach), Math.min(this.#end, t + reach)]));
    const named = this.#fixed(nameGroups(groupFaces(this.#faces), this.#cast));
    const least = done ? SURE : SURE_SO_FAR;
    const shown = (n: Named) => n.person !== null && n.sure >= least;
    const somebody = (n: Named) => n.group.pictures.size >= SOMEBODY && n.group.weight / n.group.sightings.length >= SOMEBODY_CLEAR;

    const seen = new Map<number, Set<number>>();
    for (const n of named) {
      if (!shown(n)) continue;
      const at = seen.get(n.person!) ?? new Set<number>();
      for (const s of n.group.sightings) at.add(s.at);
      seen.set(n.person!, at);
    }
    const stays = (at: Iterable<number>) => staysOf([...at], starts, reach, this.#end).map(([a, b]): Span => [round(a), round(b)]);
    return {
      covered: done ? [[0, round(this.#end)]] : covered.map(([a, b]): Span => [round(a), round(b)]),
      pictures: numbers.length,
      cast: [...seen].sort((a, b) => a[0] - b[0]).map(([person, at]) => ({ person, spans: stays(at) })),
      unknown: named.filter((n) => !shown(n) && somebody(n)).map((n) => stays(n.group.sightings.map((s) => s.at))),
      ...(done ? { found: named.filter((n) => shown(n) || somebody(n)).map((n) => this.#foundPerson(n, shown(n), stays(n.group.sightings.map((s) => s.at)))) } : {}),
    };
  }

  #fixed(named: Named[]): Named[] {
    if (!this.#fixes.length) return named;
    return named.map((n) => {
      let best: Fix | null = null;
      let like = SAME_FACE;
      for (const f of this.#fixes) { const l = dot(f.vector, n.group.vector); if (l >= like) { like = l; best = f; } }
      return best ? { ...n, person: best.person, likeness: like, sure: best.person === null ? 0 : 1 } : n;
    });
  }

  #foundPerson(n: Named, shown: boolean, spans: Span[]): FoundPerson {
    const samples: Sample[] = [];
    const times: number[] = [];
    for (const s of [...(n.group.sightings as Seen[])].sort((a, b) => b.quality - a.quality)) {
      if (samples.length >= SAMPLES) break;
      if (times.some((t) => Math.abs(t - s.at) < SAMPLE_GAP_S)) continue;
      times.push(s.at);
      samples.push({ picture: s.picture, box: s.box.map((v) => Math.round(v * 10_000) / 10_000) as Sample["box"] });
    }
    return { person: n.person, shown, sure: Math.round(n.sure * 100) / 100, pictures: n.group.pictures.size, weight: Math.round(n.group.weight * 10) / 10, vector: n.group.vector, samples, spans };
  }
}

const round = (s: number) => Math.round(s * 10) / 10;
