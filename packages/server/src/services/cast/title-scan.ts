/**
 * One title as it is looked at: the faces so far, and who of the cast is
 * listed when, worked out again as more of them come in. Its previews say
 * quickly, and roughly, who is where; the film itself, two pictures of every
 * second, then takes their place a stretch at a time. The ones seen clearly
 * have their names from the first minute; the rest get theirs as the scan has
 * seen more of them, and everybody is gone over once more when all of it is in.
 * Where the film itself was read, presence.ts says who is in a scene; where
 * only the previews were, timeline.ts does, from their colours.
 *
 * Of anime it is the same with drawn heads for faces, and a series' characters
 * for its cast (drawn.ts).
 */
import type { Face } from "./faces.js";
import { DRAWN_TOGETHER, DrawnCast, maybeDrawn, nameDrawn, whileSeen, type Drawn } from "./drawn.js";
import { PER_S } from "./film.js";
import { dot, Grouping, LEAST_QUALITY, MOST_ASIDE, nameGroups, type Group, type Named, type Portrait, type Sighting } from "./grouping.js";
import { together } from "./places.js";
import { followHeads, headsOf, isBaby, isOn, type FaceOn, type HeadsKept, type HeadTrack, type SeenHead } from "./same-head.js";
import { presentIn, type Moment, type SeenThen } from "./presence.js";
import { whoIs, wordsOf, type Said } from "./subs.js";
import { alike, elsewhereIn, isBlack, joined, sceneStarts, staysOf, type Glimpse, type Look, type Span } from "./timeline.js";
import { follow, type Box } from "./tracks.js";

/** How sure of a name to show it, while pictures are still coming, and once all of them are in. */
const SURE_SO_FAR = 0.65;
const SURE = 0.6;
/** One that has been shown stays while the scan goes on, unless it is less sure than this by now: names don't come and go. */
const STILL_SURE = 0.45;
/** From this chance on somebody is perhaps the one a face is most like; how likely, the scene around it is weighed with (presence.ts). */
const PERHAPS = 0.1;
const SAME_RUN_S = 1.1;
/** Somebody without a name is counted once they were there this long, and clearly enough to be one person. */
const SOMEBODY_S = 4;
const SOMEBODY_CLEAR = 0.3;
/** How like the face somebody put right by hand another has to be, to be the same one. */
const SAME_FACE = 0.7;
const SAME_DRAWN = 0.9;
/** Pictures of each person kept for the dashboard, and how far apart. */
const SAMPLES = 6;
const SAMPLE_GAP_S = 10;
/** Two pictures half a second apart less alike than this are two shots. */
export const SAME_SHOT = 0.75;
/** A scene's changes are looked for in a picture every so many seconds. */
const LOOK_EVERY_S = 2;
/** Somebody, named or not, seen this long can say that two shots are one scene. */
const PRESENT_S = 15;
const PROBABLY = 0.3;
/** One preview for so many of the film's pictures, when it comes to who was really there. */
const PREVIEW_SAYS = 3;
/** Named by the subtitles this often, somebody is in it whether their face was known or not. */
const LINES = 2;
/** A line and its speaker's face are seldom there at quite the same time. */
const SPOKEN_S = 1;
/** What a preview, seen once in four seconds, says for: that many of the film's own pictures say as much. */
const FILM_WEIGHT = 0.25;

/** Put right by hand in the dashboard: this face is that one of the cast, or nobody in it (null). */
export interface Fix { vector: Float32Array; person: number | null }
/** A face as it is shown in the dashboard: when, and a small JPEG of it. */
export interface Sample { at: number; jpeg: Uint8Array }
/** Everyone the scan told apart, for the dashboard to put right: the ones seen most first. */
export interface FoundPerson { person: number | null; shown: boolean; sure: number; seconds: number; weight: number; vector: Float32Array; samples: Sample[]; spans: Span[] }

export interface ScanResult {
  /** Where it is known who is there, and where from the film itself. */
  covered: Span[];
  film: Span[];
  /** When each of the cast is listed, by their place in it. */
  cast: Array<{ person: number; spans: Span[] }>;
  /** Only once the title is done. */
  found?: FoundPerson[];
}

/**
 * What a picture had in it: the faces, a small JPEG of those worth showing, and
 * its colours, as it is and lit; of some also where it was taken (places.ts),
 * and the heads, whichever way they are turned (heads.ts).
 */
export interface Looked { faces: Array<{ face: Face; jpeg: Uint8Array | null }>; look: Look | null; lit: Look | null; place?: Int8Array | null; heads?: Array<{ box: Box; look: Int8Array | null }> }

export interface Seen extends Sighting { box: Box; jpeg: Uint8Array | null; film: boolean }
/** `cut`: another shot than the one before it. Its colours are let go once nothing is to be held against them. */
interface Picture { at: number; film: boolean; cut: boolean; black: boolean; look: Look | null; lit: Look | null; place: Int8Array | null }

/** The film's pictures are numbered from here, two to the second; previews from nought. */
const FILM = 1_000_000;
/** A shot is weighed in parts of this many pictures. */
const MOMENT = 12;

/** Who may be in it: people by their photos, or characters by their drawings; and each one's names in the film, for the subtitles (subs.ts). */
export interface Who { portraits: Portrait[]; drawn: Drawn[] | null; names: string[][] }

export class TitleScan {
  #cast: Portrait[] = [];
  #drawn: DrawnCast | null = null;
  #names: string[][] = [];
  #fixes: Fix[];
  /** Seconds from one preview looked at to the next. */
  readonly step: number;
  readonly #end: number;
  readonly #pictures = new Map<number, Picture>();
  #faces: Seen[] = [];
  #heads: SeenHead[] = [];
  #headsKept: HeadsKept = new Map();
  readonly #grouping: Grouping;
  /** Who has a line when, by the subtitles of the film. */
  #said: Said[] = [];
  #film: Span[] = [];
  /** Which pictures each of the cast was last shown in. */
  #had = new Map<number, Set<number>>();
  /** And when they were listed, where the film was read. */
  #listed = new Map<number, Span[]>();
  /** Who a followed face may be, by the first picture of it, as long as neither it nor the cast changes. */
  #maybe = new WeakMap<Sighting, { pictures: number; who: number | null }>();

  constructor(options: { who: Who; fixes?: Fix[]; stepS: number; endS: number }) {
    this.#fixes = options.fixes ?? [];
    this.recast(options.who, this.#fixes);
    this.step = options.stepS;
    this.#end = options.endS;
    this.#grouping = new Grouping(options.who.drawn ? DRAWN_TOGETHER : undefined);
  }

  /** More photos of the cast have come in, or somebody was put right by hand. */
  recast({ portraits, drawn, names }: Who, fixes: Fix[]): void {
    // Who was put right by hand is listed at other times from now on.
    if (fixes.length !== this.#fixes.length) this.#listed = new Map();
    this.#cast = portraits;
    this.#drawn = drawn && new DrawnCast(drawn);
    this.#names = names;
    this.#fixes = fixes;
    this.#maybe = new WeakMap();
  }

  /** Preview `n` of those looked at, one step after another; nothing where the film has been read. */
  addPreview(n: number, looked: Looked): void {
    const at = n * this.step;
    if (this.#pictures.has(n) || this.#film.some(([from, to]) => at >= from && at < to)) return;
    this.#add(n, at, false, looked);
  }

  /** Picture `n` of a stretch of the film from `from`; `filmed` says that all of it is in. */
  addFilm(from: number, n: number, looked: Looked): void {
    const number = FILM + Math.round(from * PER_S) + n;
    if (!this.#pictures.has(number)) this.#add(number, from + n / PER_S, true, looked);
  }
  /** What the subtitles of a stretch from `from` say. */
  addSaid(from: number, said: readonly Said[]): void {
    this.#said.push(...said.map((s) => ({ ...s, from: from + s.from, to: from + s.to })));
  }
  filmed(from: number, to: number): void {
    this.#film = joined([...this.#film, [from, to]]);
    for (const [n, p] of this.#pictures) if (!p.film && p.at >= from && p.at < to) this.#pictures.delete(n);
    this.#faces = this.#faces.filter((f) => f.film || f.at < from || f.at >= to);
    this.#heads = this.#heads.filter((h) => h.picture >= FILM || h.at < from || h.at >= to);
    const [first, end] = [FILM + Math.round(from * PER_S), FILM + Math.round(to * PER_S)];
    // The one after it is there already where the film is read out of order.
    for (let n = first; n <= end; n += 1) this.#cutBefore(n);
    for (let n = first + 1; n < end - 1; n += 1) {
      const p = this.#pictures.get(n);
      if (p && (n - FILM) % (LOOK_EVERY_S * PER_S)) p.look = p.lit = null;
    }
  }
  #cutBefore(n: number): void {
    const [p, before] = [this.#pictures.get(n), this.#pictures.get(n - 1)];
    if (p) p.cut = !p.lit || !before?.lit || alike(before.lit, p.lit) < SAME_SHOT;
  }

  #add(n: number, at: number, film: boolean, { faces, look, lit, place = null, heads = [] }: Looked): void {
    this.#pictures.set(n, { at, film, cut: true, black: !!look && isBlack(look), look, lit, place });
    for (const { face: f, jpeg } of faces) {
      if (f.quality < LEAST_QUALITY || f.aside > MOST_ASIDE) continue;
      this.#faces.push({ picture: n, at, vector: f.vector, quality: f.quality, box: [f.box.x, f.box.y, f.box.w, f.box.h], jpeg, film });
    }
    for (const { box, look: looks } of heads) this.#heads.push({ picture: n, at, box, look: looks });
  }

  result(done: boolean): ScanResult {
    const pictures = [...this.#pictures.values()].sort((a, b) => a.at - b.at);
    const reachOf = (film: boolean) => (film ? 0.5 / PER_S : this.step / 2);
    const covered = joined(pictures.map((p): Span => [Math.max(0, p.at - reachOf(p.film)), Math.min(this.#end, p.at + reachOf(p.film))]), 0.5);
    const cut = (a: number, b: number) => {
      for (let n = a + 1; n <= b; n += 1) if (this.#pictures.get(n)?.cut !== false) return true;
      return false;
    };
    const tracks = follow([...this.#faces].sort((a, b) => a.at - b.at || a.picture - b.picture), cut);
    const speaking = this.#speaking();
    const groups = this.#grouping.of(tracks);
    for (const g of groups) {
      const each = (s: Sighting) => ((s as Seen).film ? FILM_WEIGHT : 1);
      g.each = g.sightings.reduce((sum, s) => sum + each(s), 0) / g.sightings.length;
      g.weight = g.sightings.reduce((sum, s) => sum + s.quality * each(s), 0);
    }
    const heads = [...this.#heads].sort((a, b) => a.at - b.at || a.picture - b.picture);
    const babies = new Set(this.#babies(groups, heads));
    const named = this.#fixed(this.#drawn
      ? nameDrawn(groups, this.#drawn, (at) => speaking.at(at))
      : [...nameGroups(groups.filter((g) => !babies.has(g)), this.#cast), ...[...babies].map((group): Named => ({ group, person: null, likeness: 0, sure: 0 }))]);
    const held = new Set<Named>();
    if (!done) for (const n of named) {
      const had = n.person !== null && n.sure >= STILL_SURE && n.sure < SURE_SO_FAR ? this.#had.get(n.person) : undefined;
      if (had && n.group.sightings.filter((s) => had.has(s.picture)).length * 2 >= n.group.sightings.length) held.add(n);
    }
    const shown = (n: Named) => n.person !== null && (n.sure >= (done ? SURE : SURE_SO_FAR) || held.has(n));
    this.#had = new Map();
    for (const n of named) if (shown(n)) this.#had.set(n.person!, new Set([...(this.#had.get(n.person!) ?? []), ...n.group.pictures]));
    // Drawn heads are looked for in every other picture.
    const secondsOf = (n: Named) => (n.group.sightings as Seen[]).reduce((s, f) => s + 2 * reachOf(f.film), 0) * (this.#drawn ? 2 : 1);
    const somebody = (n: Named) => secondsOf(n) >= SOMEBODY_S && n.group.sightings.reduce((q, s) => q + s.quality, 0) / n.group.sightings.length >= SOMEBODY_CLEAR;
    const seenIn = (n: Named) => (n.group.sightings as Seen[]).map((s): Glimpse => ({ at: s.at, reach: reachOf(s.film) }));

    let last = -Infinity;
    const views = pictures.filter((p) => p.look && p.at - last >= LOOK_EVERY_S - 0.01 && ((last = p.at), true));
    // Everything that is probably one person, however sure that is; of those without a name, where they are clearly seen.
    const present = new Map<unknown, number[]>();
    for (const n of named) {
      const known = n.person !== null && n.sure >= PROBABLY;
      const who = known ? n.person : secondsOf(n) >= PRESENT_S ? n : null;
      if (who !== null) present.set(who, [...(present.get(who) ?? []), ...n.group.sightings.filter((s) => known || s.quality >= SOMEBODY_CLEAR).flatMap((s) => ((s as Seen).film ? [s.at] : Array.from({ length: PREVIEW_SAYS }, () => s.at)))]);
    }
    const people = [...present.values()].map((times) => times.sort((a, b) => a - b));
    const cuts = pictures.filter((p) => p.film && p.cut).map((p) => p.at);
    const starts = sceneStarts(views, people, cuts);
    // A preview says nothing of the seconds after it: as far as anybody knows, the next one is another shot.
    const shots = pictures.filter((p) => p.cut).map((p) => p.at);
    const black = pictures.filter((p) => p.black).map((p) => p.at);

    const elsewhere = elsewhereIn(views);
    const seen = new Map<number, Glimpse[]>();
    for (const n of named) if (shown(n)) seen.set(n.person!, [...(seen.get(n.person!) ?? []), ...seenIn(n)]);
    const stays = (seen: Glimpse[]) => staysOf(seen, starts, this.#end, shots, black, elsewhere).map(([a, b]): Span => [round(a), round(b)]);
    const inFilm = this.#presentInFilm(pictures, tracks, named, shown, done, followHeads(heads.filter((h) => h.picture >= FILM), cut), speaking.times, cut);
    /** Where the film was read what is known of it counts, and the previews everywhere else. */
    const listed = (person: number, at: Glimpse[]): Span[] => {
      if (!inFilm) return stays(at);
      const rest = without(stays(at), this.#film);
      return joined([...(inFilm.get(person) ?? []).map(([a, b]): Span => [round(a), round(Math.min(b, this.#end))]), ...rest]);
    };
    // And who was never seen clearly, but has lines.
    const heard = [...(inFilm?.keys() ?? [])].filter((person) => !seen.has(person));
    const cast = [...seen, ...heard.map((person): [number, Glimpse[]] => [person, []])].sort((a, b) => a[0] - b[0]).map(([person, at]) => ({ person, spans: listed(person, at) })).filter((c) => c.spans.length);
    /** Which of somebody's times each of the faces taken for them speaks for: those it was seen in. What none of them was, goes with the first. */
    const timesOf = (n: Named) => {
      const all = cast.find((c) => c.person === n.person)?.spans ?? [];
      const theirs = named.filter((o) => shown(o) && o.person === n.person);
      const isIn = (o: Named, [a, b]: Span) => o.group.sightings.some((s) => s.at >= a && s.at < b);
      return all.filter((span) => isIn(n, span) || (theirs[0] === n && !theirs.some((o) => isIn(o, span))));
    };
    return {
      covered: done ? [[0, round(this.#end)]] : covered.map(([a, b]): Span => [round(a), round(b)]),
      film: this.#film.map(([a, b]): Span => [round(a), round(Math.min(b, this.#end))]),
      cast,
      ...(done ? {
        found: [
          ...named.filter((n) => shown(n) || somebody(n)).map((n) => this.#foundPerson(n, shown(n), secondsOf(n), shown(n) ? timesOf(n) : stays(seenIn(n)))),
          ...cast.filter((c) => heard.includes(c.person)).map(({ person, spans }): FoundPerson => ({ person, shown: true, sure: 1, seconds: Math.round(spans.reduce((s, [a, b]) => s + b - a, 0)), weight: 0, vector: new Float32Array(0), samples: [], spans })),
        ],
      } : {}),
    };
  }

  /** Who has a line when, as far as the subtitles' names can be told apart. */
  #speaking(): { at: (at: number) => ReadonlySet<number> | null; times: Map<number, number[]> } {
    const known = new Map<string, number | null>();
    const names = this.#names.map((of) => of.map(wordsOf).filter((w) => w.length));
    const leads = (this.#drawn?.people ?? []).filter((p) => p.main).map((p) => p.person);
    const whose = (name: string) => {
      if (!known.has(name)) {
        const lead = leads.length ? whoIs(name, leads.map((p) => names[p] ?? []), 2) : null;
        known.set(name, lead !== null ? leads[lead]! : whoIs(name, names));
      }
      return known.get(name)!;
    };
    const lines = this.#said.flatMap(({ from, to, who }) => { const people = [...new Set(who.flatMap((n) => whose(n) ?? []))]; return people.length ? [{ from, to, people }] : []; }).sort((a, b) => a.from - b.from);
    const times = new Map<number, number[]>();
    for (const { from, to, people } of lines) for (const p of people) {
      const at = times.get(p) ?? [];
      for (let t = from; t < Math.max(to, from + 0.5); t += 1) at.push(t);
      times.set(p, at);
    }
    for (const [p] of times) if (lines.filter((l) => l.people.includes(p)).length < LINES) times.delete(p);
    return { times, at: (at) => { const now = lines.filter((l) => at >= l.from - SPOKEN_S && at <= l.to + SPOKEN_S); return now.length ? new Set(now.flatMap((l) => l.people)) : null; } };
  }

  /** Who is in the scene wherever the film was read; null when nothing is known of its places. */
  #presentInFilm(pictures: readonly Picture[], tracks: readonly (readonly Seen[])[], named: readonly Named[], shown: (n: Named) => boolean, done: boolean, heads: readonly HeadTrack[], lines: ReadonlyMap<number, number[]>, cut: (from: number, to: number) => boolean): Map<number, Span[]> | null {
    const film = pictures.filter((p) => p.film);
    if (!film.some((p) => p.place)) return null;
    const crowd = new Map<number, number>();
    for (const t of this.#drawn ? tracks : heads) for (const h of t) crowd.set(h.picture, (crowd.get(h.picture) ?? 0) + 1);
    const moments: Moment[] = [];
    for (let i = 0; i < film.length;) {
      const from = film[i]!.at;
      let j = i + 1;
      while (j < film.length && j - i < MOMENT && !film[j]!.cut && film[j]!.at - film[j - 1]!.at < 1.5 / PER_S) j += 1;
      const part = film.slice(i, j);
      moments.push({ from, to: part[part.length - 1]!.at + 1 / PER_S, cut: part[0]!.cut || !i || from - film[i - 1]!.at >= 1.5 / PER_S, black: part.every((p) => p.black), place: together(part.flatMap((p) => p.place ?? [])), heads: Math.max(0, ...part.map((p) => crowd.get(FILM + Math.round(p.at * PER_S)) ?? 0)) });
      i = j;
    }
    const people = new Map<number, { sure: number[]; maybe: Array<[from: number, to: number, chance: number]> }>();
    const of = (person: number) => { let p = people.get(person); if (!p) people.set(person, (p = { sure: [], maybe: [] })); return p; };
    // Named, or by hand nobody of the cast: neither may be somebody else.
    const settled = new Set<Sighting>();
    const faces = new Map<number, FaceOn[]>();
    for (const n of named) {
      const theirs = shown(n);
      const byHand = n.person === null && n.likeness > 0;
      if (n.person !== null && !theirs && !this.#drawn && n.sure >= PERHAPS) {
        for (const [from, to] of runsOf((n.group.sightings as Seen[]).filter((s) => s.film))) of(n.person).maybe.push([from, to, n.sure]);
      }
      for (const s of n.group.sightings as Seen[]) {
        if (theirs || byHand) settled.add(s);
        if (!s.film) continue;
        if (theirs) of(n.person!).sure.push(s.at);
        const on: FaceOn = { box: s.box, person: theirs ? n.person : null, quality: s.quality, vector: s.vector };
        const others = faces.get(s.picture);
        if (others) others.push(on); else faces.set(s.picture, [on]);
      }
    }
    if (this.#drawn) for (const t of tracks) {
      if (!t[0]!.film || settled.has(t[0]!)) continue;
      let known = this.#maybe.get(t[0]!);
      if (known?.pictures !== t.length) this.#maybe.set(t[0]!, (known = { pictures: t.length, who: maybeDrawn(t, this.#drawn) }));
      if (known.who !== null) of(known.who).maybe.push([t[0]!.at, t[t.length - 1]!.at, 1]);
    }
    // And all the while their head was in view, whichever way it was turned.
    // Heads are looked for in every other picture, and a face may be in the one between.
    const near = (n: number) => [n, ...(cut(n - 1, n) ? [] : [n - 1]), ...(cut(n, n + 1) ? [] : [n + 1])].flatMap((p) => faces.get(p) ?? []);
    for (const [person, times] of headsOf(heads, near, this.#headsKept)) of(person).sure.push(...times);
    for (const [person, times] of lines) of(person).sure.push(...times.filter((t) => t >= film[0]!.at && t <= film[film.length - 1]!.at));
    for (const p of people.values()) p.sure = [...new Set(p.sure)].sort((a, b) => a - b);
    this.#listed = presentIn(moments, people as Map<number, SeenThen>, done ? undefined : this.#listed);
    if (this.#drawn) this.#listed = new Map([...this.#listed].map(([person, spans]) => [person, whileSeen(spans, people.get(person)?.sure ?? [])]));
    return this.#listed;
  }

  /** Those that are a baby, by what their heads look like. */
  #babies(groups: readonly Group[], heads: readonly SeenHead[]): Group[] {
    const looked = new Map<number, SeenHead[]>();
    for (const h of heads) if (h.look) { const at = looked.get(h.picture); if (at) at.push(h); else looked.set(h.picture, [h]); }
    return groups.filter((g) => isBaby((g.sightings as Seen[]).flatMap((s) => looked.get(s.picture)?.filter((h) => isOn(s.box, h.box)).map((h) => h.look!) ?? [])));
  }

  #fixed(named: Named[]): Named[] {
    if (!this.#fixes.length) return named;
    return named.map((n) => {
      let best: Fix | null = null;
      let like = this.#drawn ? SAME_DRAWN : SAME_FACE;
      for (const f of this.#fixes) { const l = dot(f.vector, n.group.vector); if (l >= like) { like = l; best = f; } }
      return best ? { ...n, person: best.person, likeness: like, sure: best.person === null ? 0 : 1 } : n;
    });
  }

  #foundPerson(n: Named, shown: boolean, seconds: number, spans: Span[]): FoundPerson {
    const samples: Sample[] = [];
    for (const s of (n.group.sightings as Seen[]).filter((f) => f.jpeg).sort((a, b) => b.quality - a.quality)) {
      if (samples.length >= SAMPLES) break;
      if (!samples.some((t) => Math.abs(t.at - s.at) < SAMPLE_GAP_S)) samples.push({ at: s.at, jpeg: s.jpeg! });
    }
    return { person: n.person, shown, sure: Math.round(n.sure * 100) / 100, seconds: Math.round(seconds), weight: Math.round(n.group.weight * 10) / 10, vector: n.group.vector, samples, spans };
  }

  /** All of it so far, to go on from another time; and back. */
  save(): { pictures: Array<[number, Picture]>; faces: Seen[]; heads: SeenHead[]; said: Said[]; film: Span[] } {
    return { pictures: [...this.#pictures], faces: this.#faces, heads: this.#heads, said: this.#said, film: this.#film };
  }
  load(had: ReturnType<TitleScan["save"]>): void {
    this.#pictures.clear();
    for (const [n, p] of had.pictures) this.#pictures.set(n, p);
    this.#faces = had.faces;
    this.#heads = had.heads;
    this.#said = had.said;
    this.#film = had.film;
  }
}

const round = (s: number) => Math.round(s * 10) / 10;

/** From when to when somebody was seen without a break. */
function runsOf(sightings: readonly Sighting[]): Span[] {
  const runs: Array<[number, number]> = [];
  for (const { at } of [...sightings].sort((a, b) => a.at - b.at)) {
    const last = runs[runs.length - 1];
    if (last && at - last[1] <= SAME_RUN_S) last[1] = at; else runs.push([at, at]);
  }
  return runs;
}

/** What is left of them outside of `away`, both in order. */
function without(spans: readonly Span[], away: readonly Span[]): Span[] {
  return spans.flatMap(([from, to]) => {
    const out: Span[] = [];
    for (const [a, z] of away) {
      if (z <= from || a >= to) continue;
      if (a > from) out.push([from, a]);
      from = Math.max(from, z);
    }
    if (from < to) out.push([from, to]);
    return out;
  });
}
