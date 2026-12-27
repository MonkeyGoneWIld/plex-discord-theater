/**
 * "Cast in this scene", the part that decides who is who (services/cast:
 * grouping, timeline, title-scan) and reads what it needs (pictures, store):
 * on faces made of numbers, each person a direction of their own. The rules'
 * figures were set on 17 films, 33,000 faces; this holds them to what they
 * are for.
 */
import { assign, dot, groupFaces, nameGroups, type Portrait, type Sighting } from "../src/services/cast/grouping.js";
import { inCostume, trusted } from "../src/services/cast/photos.js";
import { Pictures } from "../src/services/cast/pictures.js";
import { joined, lookOf, sceneStarts, staysOf } from "../src/services/cast/timeline.js";
import { TitleScan } from "../src/services/cast/title-scan.js";
import { CastStore, nameKey, toText, toVector } from "../src/services/cast/store.js";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const unit = (v: number[]): Float32Array => { const n = Math.hypot(...v) || 1; return new Float32Array(v.map((x) => x / n)); };
/** A direction of 128 numbers: so much of each of some, and noise that is the same every run. */
let seed = 7;
const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
function mix(parts: Record<number, number>, blur = 0): Float32Array {
  const v = new Array<number>(128).fill(0).map(() => noise() * blur);
  for (const [i, x] of Object.entries(parts)) v[Number(i)]! += x;
  return unit(v);
}
const face = (picture: number, vector: Float32Array, quality = 0.8): Sighting => ({ picture, at: picture * 4, vector, quality });
const named = (faces: Sighting[], cast: Portrait[]) => nameGroups(groupFaces(faces), cast).map((n) => ({ person: n.person, sure: Math.round(n.sure * 100) / 100, pictures: n.group.pictures.size }));

console.log("— telling faces apart —");
{
  const a = Array.from({ length: 6 }, (_, i) => face(i, mix({ 1: 1 }, 0.08)));
  const b = Array.from({ length: 4 }, (_, i) => face(i, mix({ 2: 1 }, 0.08)));
  check("two people in the same pictures are two groups", groupFaces([...a, ...b]).map((g) => g.pictures.size), [6, 4]);
  const twins = [face(1, mix({ 1: 1, 2: 0.2 })), face(1, mix({ 1: 1, 3: 0.2 }))];
  check("two faces in one picture are never one person, however alike", groupFaces(twins).length, 2);
  check("nobody, nothing", [groupFaces([]).length, nameGroups([], []).length], [0, 0]);
}

console.log("— who they are —");
{
  const cast: Portrait[] = [{ person: 0, vectors: [mix({ 1: 1 }, 0.05)] }, { person: 1, vectors: [mix({ 2: 1 }, 0.05)] }, { person: 2, vectors: [mix({ 3: 1 }, 0.05)] }];
  const scene = (who: number, from: number, n: number, q = 0.8, blur = 0.08) => Array.from({ length: n }, (_, i) => face(from + i, mix({ [who]: 1 }, blur), q));
  const two = named([...scene(1, 0, 6), ...scene(2, 0, 5)], cast);
  check("each by their photo", two.map((n) => n.person), [0, 1]);
  check("and surely", two.every((n) => n.sure > 0.9), true);
  check("somebody who isn't in the cast has no name", named(scene(9, 0, 8), cast).map((n) => n.person), [null]);
  const between = named(scene(1, 0, 1).map((f) => ({ ...f, vector: mix({ 1: 0.42, 2: 0.4, 50: 1 }), quality: 0.15 })), cast);
  check("one blurred face as like one as the other: nothing to be sure of", between[0]!.sure < 0.4, true);
  // One person, two looks that aren't alike: as a child, or without the mask.
  const looks: Portrait[] = [{ person: 0, vectors: [mix({ 1: 1 }), mix({ 5: 1 })] }, { person: 1, vectors: [mix({ 2: 1 })] }];
  check("another look of theirs, by another photo", named([...scene(1, 0, 6), ...scene(5, 20, 5)], looks).map((n) => n.person), [0, 0]);
  // The Hungarian method: the best of all of them together, not each its own best.
  check("everyone gets the group that fits best overall", assign([[0.9, 0.85], [0.8, 0.1]]), [1, 0]);
  check("none for who fits nothing", assign([[0.5], [0]]), [0, -1]);
}

console.log("— stills: the character in costume —");
{
  // The Penguin: his photos say nothing, his still says it all, clearly, and is like nobody else's.
  const others: Portrait[] = Array.from({ length: 6 }, (_, i) => ({ person: i + 1, vectors: [mix({ [i + 2]: 1 })] }));
  const known = others.flatMap((_, i) => Array.from({ length: 5 }, (_, n) => face(100 + i * 10 + n, mix({ [i + 2]: 1 }, 0.05))));
  const penguin = Array.from({ length: 5 }, (_, n) => face(n, mix({ 40: 1, 60: 0.9 }, 0.05)));
  const his: Portrait = { person: 0, vectors: [mix({ 1: 1 })], stills: [mix({ 40: 1, 61: 0.7 })] };
  const got = named([...penguin, ...known], [his, ...others]).find((n) => n.person === 0)!;
  check("named by the still alone", [got.pictures, got.sure >= 0.6], [5, true]);
  // A dark still that is like everybody in the dark: likeness isn't enough.
  const magnet: Portrait = { person: 0, vectors: [mix({ 1: 1 })], stills: [mix({ 40: 1, 2: 0.45, 3: 0.45, 4: 0.45, 5: 0.45, 6: 0.45, 7: 0.45 })] };
  const dark = Array.from({ length: 5 }, (_, n) => face(n, mix({ 40: 1, 60: 0.9, 3: 0.35 }, 0.05), 0.2));
  const drawn = nameGroups(groupFaces([...dark, ...known]), [magnet, ...others]).find((n) => n.group.sightings[0]!.picture < 10)!;
  check("one that is like anybody in the film names nobody surely", [drawn.likeness > 0.4, drawn.sure < 0.6], [true, true]);
  check("where a photo agrees, the still counts in full", named([...penguin.map((f) => ({ ...f, vector: mix({ 40: 1, 60: 0.9, 1: 0.8 }, 0.05) })), ...known], [his, ...others]).find((n) => n.person === 0)!.sure > 0.6, true);
  check("nobody but the one with the still: nothing breaks", named(penguin, [{ person: 0, vectors: [], stills: his.stills! }]).length, 1);
}

console.log("— photos to go by —");
{
  const own = [mix({ 1: 1 }, 0.05)];
  const good = [mix({ 1: 1 }, 0.1), mix({ 1: 1 }, 0.1)];
  const stranger = mix({ 30: 1 });
  check("one of somebody else under their name is left out", trusted(own, [...good, stranger]).length, 3);
  check("Plex's own always counts", trusted(own, []).length, 1);
  check("no photo at all", trusted([], []).length, 0);
  check("a character picture filed under the wrong actor", inCostume(mix({ 2: 1 }), own, [[mix({ 2: 1 }, 0.05)]]), false);
  check("one that is like nobody is the costume", inCostume(mix({ 33: 1 }), own, [[mix({ 2: 1 })]]), true);
}

console.log("— when they are listed —");
{
  check("all through a scene they come and go in", staysOf([10, 14, 40], [0, 100], 2, 200), [[8, 50]]);
  check("not on into the next scene", staysOf([90, 98], [0, 100], 2, 200), [[88, 100]]);
  check("gone for longer: listed twice", staysOf([10, 100], [0], 2, 200), [[8, 20], [98, 110]]);
  check("never past the end", staysOf([198], [0], 2, 200), [[196, 200]]);
  check("spans that touch are one", joined([[4, 8], [0, 4], [20, 30], [25, 40]]), [[0, 8], [20, 40]]);
  const flat = (r: number, g: number, b: number) => ({ data: Buffer.alloc(320 * 180 * 3).map((_, i) => [r, g, b][i % 3]!), width: 320, height: 180 });
  const [day, night] = [lookOf(flat(210, 200, 180) as never), lookOf(flat(10, 12, 40) as never)];
  check("another view is a new scene, the same one isn't", sceneStarts([0, 4, 8, 12, 16], [day, day, night, night, night]), [0, 8]);
  check("a cut away and back is one scene", sceneStarts([0, 4, 8, 12], [day, night, day, day]), [0]);
}

console.log("— a title, as it is looked at —");
{
  const sight = (v: Float32Array, quality = 0.8, aside = 0) => ({ box: { x: 0.4, y: 0.2, w: 0.1, h: 0.2 }, vector: v, quality, aside, score: 1 }) as never;
  const cast: Portrait[] = [{ person: 0, vectors: [mix({ 1: 1 })] }, { person: 3, vectors: [mix({ 2: 1 })] }];
  const scan = new TitleScan({ cast, stepS: 4, endS: 400 });
  for (let n = 50; n < 65; n++) scan.add(n, [sight(mix({ 1: 1 }, 0.05)), ...(n < 55 ? [sight(mix({ 9: 1 }, 0.05))] : [])], null);
  const early = scan.result(false);
  check("known where it was looked at, and nowhere else", early.covered, [[198, 258]]);
  check("and who is there", early.cast.map((c) => c.person), [0]);
  check("somebody there has no name", early.unknown.length, 1);
  check("who was found is for the end", early.found, undefined);
  for (let n = 0; n < 50; n++) scan.add(n, n < 10 ? [sight(mix({ 2: 1 }, 0.05)), sight(mix({ 77: 1 }), 0.02), sight(mix({ 78: 1 }), 0.9, 1.4)] : [], null);
  const done = scan.result(true);
  check("all of it", [done.covered, done.cast.map((c) => c.person)], [[[0, 400]], [0, 3]]);
  check("a speck and the back of a head are nobody", done.found!.length, 3);
  check("found: how sure, with places to look at them again", [done.found![0]!.person, done.found![0]!.shown, done.found![0]!.samples.length > 1, done.found![0]!.samples[0]!.box], [0, true, true, [0.4, 0.2, 0.1, 0.2]]);
  scan.recast(cast, [{ vector: mix({ 9: 1 }), person: 3 }, { vector: mix({ 1: 1 }), person: null }]);
  const fixed = scan.result(true);
  check("put right by hand: this one is them, that one is nobody of the cast", fixed.cast.map((c) => [c.person, c.spans.length]), [[3, 2]]);
}

console.log("— the previews file —");
{
  const jpegs = ["one", "two2", "three"].map((t) => Buffer.from(t));
  const bif = (unit: number, times: number[]) => {
    const head = Buffer.alloc(64 + (jpegs.length + 1) * 8);
    Buffer.from([0x89, 0x42, 0x49, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
    head.writeUInt32LE(jpegs.length, 12);
    head.writeUInt32LE(unit, 16);
    let at = head.length;
    jpegs.forEach((j, i) => { head.writeUInt32LE(times[i]!, 64 + i * 8); head.writeUInt32LE(at, 68 + i * 8); at += j.length; });
    head.writeUInt32LE(0xffffffff, 64 + jpegs.length * 8);
    head.writeUInt32LE(at, 68 + jpegs.length * 8);
    return Buffer.concat([head, ...jpegs]);
  };
  const p = Pictures.read(bif(1000, [0, 2, 4]))!;
  check("Plex's: one every two seconds", [p.count, p.interval, [0, 1, 2].map((i) => p.jpeg(i).toString())], [3, 2, ["one", "two2", "three"]]);
  check("times in milliseconds", Pictures.read(bif(1, [0, 10_000, 20_000]))!.interval, 10);
  check("cut short: no picture, and no crash", Pictures.read(bif(1000, [0, 2, 4]).subarray(0, 96 + 5))!.jpeg(2).length, 0);
  check("something else altogether", [Pictures.read(Buffer.from("<html>not found</html>")), Pictures.read(Buffer.alloc(0))], [null, null]);
}

console.log("— what is kept —");
{
  const store = new CastStore(":memory:");
  const v = mix({ 1: 1 }, 0.1);
  check("a vector, there and back", dot(toVector(toText(v)), v) > 0.9999, true);
  check("names, however they are written", [nameKey("Zoë Saldaña"), nameKey("Robert De Niro Jr."), nameKey("송강호")], ["zoesaldana", "robertdenirojr", "송강호".normalize("NFKD")]);
  store.keepPhoto("a", v);
  store.keepPhoto("b", null);
  check("photos: a face, none in it, never read", [store.photo("a")!.length, store.photo("b"), store.photo("c") === undefined], [128, null, true]);
  for (let i = 0; i < 14; i++) store.keepLook("Ann Example", mix({ [i + 10]: 1 }), i);
  check("ten looks of one person, the most seen", store.looksOf("ann example").length, 10);
  store.keepLook("Ann Example", mix({ 90: 1 }), 0.1, true);
  store.keepLook("Ann Example", mix({ 91: 1 }), 99);
  check("one put right by hand is never the one to go", store.looksOf("Ann Example").some((l) => l[90]! > 0.9), true);
  store.keepLook("Ann Example", mix({ 91: 1 }, 0.02), 99);
  check("much the same look twice is one", store.looksOf("Ann Example").filter((l) => l[91]! > 0.9).length, 1);
  store.dropLooksLike("Ann Example", mix({ 91: 1 }));
  check("taken back", store.looksOf("Ann Example").filter((l) => l[91]! > 0.9).length, 0);
  store.keepFix("show", "Ann Example", v);
  store.keepFix("show", null, v);
  check("the last word on a face counts", store.fixesFor("show").map((f) => f.person), [null]);
  const scan = { members: [], covered: [], pictures: 0, stepS: 4, every: 2, found: [], tookMs: 1, morePhotos: true };
  store.keepTitle({ partId: 5, size: 100, ratingKey: "50", showKey: "7", title: "100% Wolf_" }, scan);
  check("a title: of that file, and no other", [!!store.title(5, 100), store.title(5, 101)], [true, null]);
  check("looked for by name, signs and all", [store.titles({ q: "100%" }).length, store.titles({ q: "wolf_" }).length, store.titles({ q: "1_0" }).length, store.count("wolf")], [1, 1, 0, 1]);
  check("a show's episodes", store.episodes("7").map((t) => t.partId), [5]);
  store.keepSource("k", { a: 1 });
  check("what TMDB said, while it is good", [store.source("k", 1000), store.source("k", -1)], [{ a: 1 }, null]);
  store.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
