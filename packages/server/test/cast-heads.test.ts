/**
 * "Cast in this scene", what faces alone don't say (services/cast): whose head
 * it is from behind (same-head.ts, heads.ts), that a baby is nobody of the
 * cast, who the subtitles say is speaking (subs.ts), and which drawing is which
 * character (anime.ts, drawn.ts, drawn-faces.ts). The figures were set on 23
 * scenes of 16 titles and 13 anime; this holds the rules to what they are for.
 */
import { babyLine } from "../src/services/cast/baby-weights.js";
import { inIndex, matching, readIndex, readNpy, type Character } from "../src/services/cast/anime.js";
import { DrawnCast, maybeDrawn, nameDrawn, whileSeen, DRAWN_TOGETHER, type Drawn } from "../src/services/cast/drawn.js";
import { drawnHeadsIn } from "../src/services/cast/drawn-faces.js";
import { groupTracks, type Sighting } from "../src/services/cast/grouping.js";
import { headsIn } from "../src/services/cast/heads.js";
import { followHeads, headsOf, isBaby, type SeenHead } from "../src/services/cast/same-head.js";
import { linesOf, whoIs, wordsOf } from "../src/services/cast/subs.js";
import { TitleScan } from "../src/services/cast/title-scan.js";
import { CastStore } from "../src/services/cast/store.js";
import { namedSubtitles } from "../src/services/cast/scanner.js";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
let seed = 11;
const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
/** So much of each of some directions, and noise that is the same every run. */
function mix(size: number, parts: Record<number, number>, blur = 0): Float32Array {
  const v = Float32Array.from({ length: size }, (_, i) => (parts[i] ?? 0) + noise() * blur);
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

console.log("— heads in a picture —");
{
  const said = Float32Array.from([
    7, 0.1, 0.1, 0.2, 0.3, 0.9, /* the same head again */ 7, 0.105, 0.1, 0.2, 0.3, 0.5, /* a body */ 0, 0.05, 0.1, 0.3, 1, 0.95,
    /* unsure */ 7, 0.5, 0.1, 0.6, 0.3, 0.2, /* a speck */ 7, 0.8, 0.5, 0.81, 0.51, 0.9, /* cut off by the edge */ 7, 0.9, -0.1, 1.1, 0.3, 0.7,
  ]);
  check("each once, the surest first; no bodies, no specks, nothing unsure", headsIn(said, 10).map((h) => h.box.map((x) => Math.round(x * 100) / 100)), [[0.1, 0.1, 0.1, 0.2], [0.9, 0, 0.1, 0.3]]);
  // Middles and sizes, one kind of number after another, in a picture of 640 by 352.
  const three = [[64, 64, 60, 70, 0.9], [66, 64, 60, 70, 0.6], [320, 176, 40, 60, 0.1]];
  const drawn = Float32Array.from([0, 1, 2, 3, 4].flatMap((k) => three.map((t) => t[k]!)));
  check("and drawn ones", drawnHeadsIn(drawn, [1, 5, 3], 640, 352, 10).map((b) => b.map((x) => Math.round(x * 100) / 100)), [[0.05, 0.08, 0.09, 0.2]]);
}

console.log("— whose head it is —");
{
  /** A look, as whole numbers. */
  const look = (parts: Record<number, number>) => Int8Array.from(mix(768, parts, 0.02), (v) => Math.max(-127, Math.min(127, Math.round(v * 400 * Math.SQRT2))));
  const hat = () => look({ 1: 1, 5: 0.35 });
  const bun = () => look({ 2: 1, 5: 0.35 });
  const cap = () => look({ 3: 1, 5: 0.35 });
  const left = [0.1, 0.2, 0.1, 0.2] as [number, number, number, number];
  const right = [0.6, 0.2, 0.1, 0.2] as [number, number, number, number];
  let heads: SeenHead[] = [];
  /** A shot of so many pictures from `from`, with a head on either side. */
  const shot = (from: number, many: number, l: (() => Int8Array) | null, r: (() => Int8Array) | null) => {
    for (let n = from; n < from + many; n += 1) for (const [box, of] of [[left, l], [right, r]] as const) if (of) heads.push({ picture: n, at: n / 2, box, look: n === from ? of() : null });
  };
  const cuts = new Set<number>();
  const cut = (a: number, b: number) => { for (let n = a + 1; n <= b; n += 1) if (cuts.has(n)) return true; return false; };
  const starts = (...at: number[]) => { for (const n of at) cuts.add(n); };

  shot(0, 4, hat, bun);
  starts(0, 4);
  shot(4, 4, bun, null);
  check("followed through a shot, and not past its end", followHeads(heads, cut).map((t) => t.length), [4, 4, 4]);

  // Only her face is ever seen, at the start; his once, later on.
  heads = []; cuts.clear();
  starts(0, 4, 8, 12, 16);
  shot(0, 4, null, bun); shot(4, 4, hat, bun); shot(8, 4, bun, null); shot(12, 4, hat, null); shot(16, 4, hat, cap);
  const [hers, his] = [mix(128, { 1: 1 }), mix(128, { 2: 1 })];
  const faces = (picture: number) => (picture === 1 ? [{ box: [0.62, 0.25, 0.05, 0.1] as [number, number, number, number], person: 7, quality: 0.8, vector: hers }] : []);
  const both = (picture: number) => (picture === 13 ? [{ box: [0.12, 0.25, 0.05, 0.1] as [number, number, number, number], person: 9, quality: 0.8, vector: his }] : faces(picture));
  const times = (m: Map<number, number[]>) => Object.fromEntries([...m].map(([p, t]) => [p, [...new Set(t.map(Math.floor))].sort((a, b) => a - b)]));
  check("one known: hers from behind too, and nobody else's is taken for hers", times(headsOf(followHeads(heads, cut), faces)), { 7: [0, 1, 2, 3, 4, 5] });
  check("both known: each their own, and a stranger's nobody's", times(headsOf(followHeads(heads, cut), both)), { 7: [0, 1, 2, 3, 4, 5], 9: [2, 3, 6, 7, 8, 9] });
  // The same head on both sides of one picture: a mirror, or a mistake. One of them at most.
  heads = [];
  shot(0, 4, hat, hat);
  check("nobody is in one picture twice", [...headsOf(followHeads(heads, () => false), (n) => (n === 0 ? [{ box: [0.12, 0.25, 0.05, 0.1] as [number, number, number, number], person: 1, quality: 1, vector: hers }] : [])).values()].map((t) => t.length), [4]);
  const kept = new Map();
  heads = []; cuts.clear(); starts(0, 4);
  shot(0, 4, hat, null); shot(4, 4, hat, null);
  const first = (n: number) => (n < 4 ? [{ box: left, person: 1, quality: 1, vector: hers }] : []);
  headsOf(followHeads(heads, cut), first, kept);
  const before = kept.get(-1);
  headsOf(followHeads(heads, cut), first, kept);
  check("worked out once for as long as nothing is new", kept.get(-1) === before, true);
  // The same hat in the next shot, and under it a face without a name.
  const under = (vector: Float32Array) => (n: number) => (n < 4 ? first(n) : [{ box: left, person: null, quality: 0.8, vector }]);
  const secondsOf = (of: (n: number) => ReturnType<typeof under> extends (n: number) => infer F ? F : never) => headsOf(followHeads(heads, cut), of as never).get(1)!.length;
  check("not taken for theirs with a face that isn't", [secondsOf(under(hers) as never), secondsOf(under(his) as never)], [8, 4]);
  const glimpse = (n: number) => (n === 1 ? [{ box: left, person: 1, quality: 0.3, vector: hers }] : []);
  check("a blurred second of somebody doesn't name everybody dressed like them", headsOf(followHeads(heads, cut), glimpse).get(1)!.length, 4);
}

console.log("— babies —");
{
  // The line itself, as far along it as a baby's head is, and as far the other way.
  const along = (sign: number) => { const base = new Int8Array(768); const at = babyLine(base); return Int8Array.from({ length: 768 }, (_, i) => { const one = new Int8Array(768); one[i] = 100; return Math.sign(babyLine(one) - at) * sign * 20; }); };
  check("told by several looks, not by one that is unlike the rest", [isBaby([along(1), along(1)]), isBaby([along(-1), along(-1)]), isBaby([along(1), along(-1), along(-1)]), isBaby([])], [true, false, false, false]);
  const scan = (baby: boolean) => {
    const s = new TitleScan({ who: { portraits: [{ person: 0, vectors: [mix(128, { 1: 1 })] }], drawn: null, names: [] }, stepS: 4, endS: 60 });
    for (let n = 0; n < 40; n += 1) s.addFilm(0, n, { look: null, lit: null, faces: [{ face: { box: { x: 0.4, y: 0.2, w: 0.1, h: 0.2 }, vector: mix(128, { 1: 1 }, 0.05), quality: 0.8, aside: 0 } as never, jpeg: null }], heads: [{ box: [0.35, 0.1, 0.2, 0.35], look: along(baby ? 1 : -1) }] });
    s.filmed(0, 20);
    return s;
  };
  check("a baby is none of the cast, however like the youngest of them", [scan(false).result(true).cast.length, scan(true).result(true).cast.length], [1, 0]);
  const byHand = scan(true);
  byHand.recast({ portraits: [{ person: 0, vectors: [mix(128, { 1: 1 })] }], drawn: null, names: [] }, [{ vector: mix(128, { 1: 1 }), person: 0 }]);
  check("unless somebody says so by hand", byHand.result(true).cast.length, 1);
}

console.log("— who is speaking —");
{
  const ass = [
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    "Dialogue: 0,0:00:01.00,0:00:03.50,Default,FERN,0,0,0,,Mistress Frieren, wake up.",
    "Dialogue: 0,0:00:04.00,0:00:05.00,Default,SIGN,0,0,0,,Bakery",
    "Dialogue: 0,0:00:06.00,0:00:07.00,Default,GABBY/ID,0,0,0,,Hello",
    "Dialogue: 0,0:00:08.00,0:00:09.00,Default,,0,0,0,,[Hagrid sobbing]",
    "Dialogue: 0,0:01:10.00,0:01:12.00,Default,,0,0,0,,{\\i1}[Albus Dumbledore]{\\i0} Good evening.",
    "Dialogue: 0,0:01:13.00,0:01:14.00,Default,,0,0,0,,FURY: Wheels up.\\NSTARK: Now.",
    "Dialogue: 0,0:01:15.00,0:01:16.00,Default,,0,0,0,,[door creaks] She said: go.",
  ].join("\n");
  check("by the name beside the line, or in it; no signs and no noises", linesOf(ass).map((l) => [l.from, l.who.join("+")]), [[1, "FERN"], [6, "GABBY+ID"], [70, "Albus Dumbledore"], [73, "FURY+STARK"]]);
  const people = [["Albus Dumbledore"], ["Rubeus Hagrid"], ["Vernon Dursley"], ["Petunia Dursley"], ["Satoru Gojou", "Gojo"], ["Reigen Arataka"]].map((n) => n.map(wordsOf));
  check("whole, a part, another spelling, cut short", [whoIs("ALBUS DUMBLEDORE", people), whoIs("Hagrid", people), whoIs("Gojo Satoru", people), whoIs("Rei", people)], [0, 1, 4, 5]);
  check("nobody where it could be two, or is no name", [whoIs("Dursley", people), whoIs("Mr. Dursley", people), whoIs("Uncle Vernon", people), whoIs("A", people), whoIs("Professor", people)], [null, null, null, null, null]);
  const s = new TitleScan({ who: { portraits: [], drawn: null, names: [["Albus Dumbledore"], ["Hagrid"]] }, stepS: 4, endS: 60 });
  const place = new Int8Array(768).fill(10);
  for (let n = 0; n < 60; n += 1) s.addFilm(0, n, { look: null, lit: null, faces: [], place });
  s.addSaid(0, [{ from: 5, to: 7, who: ["Hagrid"] }, { from: 12, to: 14, who: ["HAGRID"] }, { from: 20, to: 21, who: ["Dumbledore"] }]);
  s.filmed(0, 30);
  const r = s.result(true);
  check("somebody with lines is there without a face; a single line is not enough", [r.cast.map((c) => c.person), r.cast[0]!.spans.some(([a, z]) => a <= 5 && z >= 14), r.found!.map((f) => [f.person, f.shown, f.samples.length])], [[1], true, [[1, true, 0]]]);
  const sub = (index: number, codec: string, more = {}) => ({ id: index, streamType: 3, index, codec, languageCode: "eng", ...more });
  check("which track: styled for anime, for the hard of hearing otherwise", [
    namedSubtitles([sub(2, "srt"), sub(3, "ass", { title: "Signs & Songs" }), sub(4, "ass")], true), namedSubtitles([sub(2, "srt"), sub(3, "srt", { title: "English SDH" }), sub(4, "pgs")], false),
    namedSubtitles([sub(2, "pgs"), sub(3, "srt", { languageCode: "fra" }), sub(0, "srt", { key: "/library/streams/9" })], false), namedSubtitles(undefined, true),
  ], [4, 3, null, null].map((x) => x ?? undefined));
}

console.log("— which anime it is, and who is in it —");
{
  const list = [
    [16498, "TV", 267440, 1, 1429, [], ["tt2560140"]], [20958, "TV", 267440, 2, 1429, [], ["tt2560140"]], [900, "SPECIAL", 267440, 0, 1429, [], []], [99147, "TV", 267440, 3, 1429, [], ["tt2560140"]], [104578, "TV", 267440, 3, 1429, [], []],
    [21519, "MOVIE", null, null, null, [372058], ["tt5311514"]], [21, "TV", 81797, null, 37854, [], []],
  ] as never;
  const show = (tvdb: number | null, season: number, tmdb: number | null = null) => matching(list, { kind: "episode", tvdb, tmdb, imdb: null, season });
  check("this season first, and then the ones nearest to it", show(267440, 2), [20958, 16498, 99147]);
  check("one long series, and one known by TMDB alone", [show(81797, 21), show(null, 1, 1429)[0]], [[21], 16498]);
  check("a film, by either of its numbers", [matching(list, { kind: "movie", tvdb: null, tmdb: 372058, imdb: null }), matching(list, { kind: "movie", tvdb: null, tmdb: null, imdb: "tt5311514" })], [[21519], [21519]]);
  check("not an anime", [show(1, 1), matching(list, { kind: "movie", tvdb: null, tmdb: 1429, imdb: null })], [[], []]);

  const entry = (folder: string, tag: string, copyright: string) => ({ hprefix: folder.slice(0, 2), short_tag: folder.slice(3), tag, copyright, core_tags: ["a"] });
  const index = readIndex([
    entry("f1/monkey_d_luffy", "monkey_d._luffy", "one_piece"), entry("a2/brook_one_piece", "brook_(one_piece)", "one_piece"), entry("b1/nami_child", "nami_(one_piece)_(child)", "one_piece"),
    entry("b2/nami", "nami_(one_piece)", "one_piece"), entry("a3/brook_other", "brook_(other_show)", "other_show"), {},
  ]);
  check("the collection's list: only names", index[0], ["f1/monkey_d_luffy", "monkey_d._luffy", "one_piece"]);
  const c = (id: number, name: string, also: string[] = [], main = true): Character => ({ id, name, also, picture: null, main, ja: null, en: null });
  check("whose folder is whose, as they are usually drawn, and nobody's of another series", [...inIndex(index, { titles: ["ONE PIECE"], people: [c(1, "Luffy Monkey"), c(2, "Nami"), c(3, "Brook"), c(4, "Somebody Else")] })], [[1, "f1/monkey_d_luffy"], [3, "a2/brook_one_piece"], [2, "b2/nami"]]);

  const npy = (head: string, body: Buffer) => { const h = `${head}\n`; return Buffer.concat([Buffer.from([0x93, ...Buffer.from("NUMPY"), 1, 0, h.length, 0]), Buffer.from(h), body]); };
  const two = Float32Array.from([1, 2, 3, 4, 5, 6]);
  check("a NumPy file, and none", [readNpy(npy("{'descr': '<f4', 'fortran_order': False, 'shape': (2, 3), }", Buffer.from(two.buffer))).map((r) => [...r]), readNpy(npy("{'descr': '<f8', 'fortran_order': False, 'shape': (2, 3), }", Buffer.alloc(48))), readNpy(Buffer.from("<html>")), readNpy(npy("{'descr': '<f4', 'fortran_order': False, 'shape': (9, 3), }", Buffer.alloc(12)))], [[[1, 2, 3], [4, 5, 6]], [], [], []]);
  const store = new CastStore(":memory:");
  const v = mix(768, { 3: 1, 9: 0.5 }, 0.1);
  store.keepDrawn("a", [v, v]);
  store.keepDrawn("none", []);
  const back = store.drawn("a")!;
  check("kept, at half the room and as good", [back.length, back[0]!.reduce((s, x, i) => s + x * v[i]!, 0) > 0.9999, store.drawn("none"), store.drawn("b") === undefined], [2, true, [], true]);
  store.close();
}

console.log("— which character a drawing is —");
{
  const COMMON = 500;
  const drawing = (c: number, blur = 0.02) => mix(768, { [c]: 1, [COMMON]: 0.9 }, blur);
  const seen = (picture: number, vector: Float32Array): Sighting => ({ picture, at: picture / 2, vector, quality: 1 });
  const who = (n: number, main: boolean, looks: Float32Array[] = []): Drawn => ({ person: n, main, own: [drawing(n * 5)], looks });
  const cast = new DrawnCast([who(0, true), who(1, true, [drawing(5), drawing(5), drawing(5), drawing(300)]), who(2, false), who(3, false)]);
  const track = (from: number, many: number, c: number) => Array.from({ length: many }, (_, i) => seen(from + i, drawing(c)));
  const groups = groupTracks([track(0, 6, 0), track(0, 6, 5), track(20, 6, 0), track(30, 3, 250)], DRAWN_TOGETHER);
  const named = (g = groups, c = cast) => Object.fromEntries(nameDrawn(g, c).map((n) => [n.group.sightings[0]!.picture + (n.group.sightings.some((s) => s.vector[5]! > 0.3) ? "b" : ""), n.person]));
  check("each its own, and a stranger nobody", named(), { 0: 0, "0b": 1, 30: null });
  check("two that look the same in one picture: one of them stays without the name", nameDrawn(groupTracks([track(0, 6, 0), track(0, 2, 0)], DRAWN_TOGETHER), cast).map((n) => n.person).sort(), [0, null]);
  // Drawn halfway between two of them: who speaks then settles it.
  const between = [Array.from({ length: 4 }, (_, i) => seen(60 + i, mix(768, { 10: 1, 15: 1, [COMMON]: 1.2 }, 0.02)))];
  check("like two of them: nobody, but for the one who is speaking", [nameDrawn(groupTracks(between, DRAWN_TOGETHER), cast)[0]!.person, nameDrawn(groupTracks(between, DRAWN_TOGETHER), cast, () => new Set([3]))[0]!.person], [null, 3]);
  // Small in a crowd, or only a glimpse: nobody, unless it is one of the leads.
  const view = (c: number, many: number, high: number) => nameDrawn(groupTracks([track(80, many, c).map((s) => ({ ...s, box: [0, 0, high, high] as const }))], DRAWN_TOGETHER), cast)[0]!.person;
  check("small in a crowd, a glimpse, and a clear view", [view(10, 6, 0.08), view(10, 2, 0.5), view(10, 6, 0.3), view(0, 2, 0.08)], [null, null, 2, 0]);
  // Two memories five minutes apart are two moments, not five minutes; looking away for half a minute is still being there.
  check("out of sight for long: not there", [whileSeen([[100, 420]], [101, 102, 418]), whileSeen([[100, 200]], [110, 140, 180]), whileSeen([[0, 300]], [200, 210]), whileSeen([[0, 10]], [])], [[[100, 110], [416, 420]], [[100, 200]], [[198, 218]], []]);
  const same = [drawing(5), drawing(5), drawing(5)];
  const twins = new DrawnCast([who(1, true, same), who(4, true, same)]);
  check("a collection that is another's as well stays with whom it is like", twins.people.map((p) => p.looks.length), [3, 0]);
  check("who one may be, and nobody to choose from", [maybeDrawn(track(0, 2, 10), cast), maybeDrawn(track(0, 2, 10), new DrawnCast([])), nameDrawn(groups, new DrawnCast([])).every((n) => n.person === null)], [2, null, true]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
