/**
 * "Cast in this scene", the part that decides who is who (services/cast:
 * grouping, timeline, title-scan) and reads what it needs (pictures, store):
 * on faces made of numbers, each person a direction of their own. The rules'
 * figures were set on 17 films, 33,000 faces; this holds them to what they
 * are for.
 */
import { bothSay, VECTOR_LENGTH } from "../src/services/cast/faces.js";
import { assign, dot, groupFaces, Grouping, groupTracks, nameGroups, type Portrait, type Sighting } from "../src/services/cast/grouping.js";
import { inCostume, trusted } from "../src/services/cast/photos.js";
import { deserialize, serialize } from "node:v8";
import { filmArgs, PpmReader } from "../src/services/cast/film.js";
import { follow, shared } from "../src/services/cast/tracks.js";
import { Pictures } from "../src/services/cast/pictures.js";
import { ofSide, PLACE_LENGTH, placeOf, samePlace, shrunk, together } from "../src/services/cast/places.js";
import { chance, weights } from "../src/services/cast/trees.js";
import { elsewhereIn, isBlack, joined, lookOf, sceneStarts, staysOf } from "../src/services/cast/timeline.js";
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
const people = (portraits: Portrait[]) => ({ portraits, drawn: null, names: [] });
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
  // Beast in blue: his still is like the blue Mystique too, but nobody else comes near this face.
  const blue: Portrait = { person: 0, vectors: [mix({ 1: 1 })], stills: [mix({ 40: 1, 2: 0.5, 3: 0.5, 4: 0.5, 5: 0.5, 6: 0.5 })] };
  const beast = Array.from({ length: 5 }, (_, n) => face(n, mix({ 40: 1 }, 0.05), 0.1));
  const his2 = nameGroups(groupFaces([...beast, ...known]), [blue, ...others]).find((n) => n.group.sightings[0]!.picture < 10)!;
  check("much like one, and like nobody else: enough while the scan is under way", [his2.person, his2.sure >= 0.65], [0, true]);
  // The same face twice in a picture: a mirror, or a few faces in the wrong group.
  const twice = [...Array.from({ length: 20 }, (_, n) => face(n, mix({ 1: 1 }, 0.05))), ...Array.from({ length: 20 }, (_, n) => face(10 + n, mix({ 1: 1, 50: 1.1 }, 0.05)))];
  check("plainly them, twice in a picture: both", nameGroups(groupFaces(twice), [{ person: 0, vectors: [mix({ 1: 1 })] }, ...others]).filter((n) => n.group.pictures.size > 5).map((n) => n.person), [0, 0]);
  check("nobody but the one with the still: nothing breaks", named(penguin, [{ person: 0, vectors: [], stills: his.stills! }]).length, 1);
}

console.log("— one person, twice in a picture —");
{
  const cast: Portrait[] = [{ person: 0, vectors: [mix({ 1: 1, 2: 0.5 })] }, { person: 1, vectors: [mix({ 5: 1 })] }];
  const bare = Array.from({ length: 60 }, (_, n) => face(n, mix({ 1: 1, 2: 0.3 }, 0.03)));
  const cowl = (from: number) => Array.from({ length: 60 }, (_, n) => face(from + n, mix({ 2: 1, 40: 0.9 }, 0.03)));
  const people = (from: number) => new Set(named([...bare, ...cowl(from)], cast).filter((n) => n.sure >= 0.6).map((n) => `${n.person}:${n.pictures}`));
  check("a stray picture of him beside himself: still him, bare and in his cowl", [...people(59)], ["0:60"]);
  check("side by side for a good while: somebody else", people(30).size, 1);
}

console.log("— put together as a film is read —");
{
  // Five people in shots of a few pictures, for eleven minutes; and the same worked out afresh.
  const cast: Portrait[] = [1, 2, 3, 4, 5].map((n, person) => ({ person, vectors: [mix({ [n]: 1 }), mix({ [n]: 1, [20 + n]: 0.4 })], stills: [mix({ [n]: 0.7, [30 + n]: 0.7 })] }));
  const tracks: Sighting[][] = [];
  for (let shot = 0; shot < 220; shot += 1) {
    const who = 1 + ((shot * 7) % 5);
    tracks.push(Array.from({ length: 1 + (shot % 4) }, (_, i) => ({ picture: shot * 6 + i, at: shot * 3 + i / 2, vector: mix({ [who]: 1, [40 + (shot % 3)]: 0.8, [60 + shot % 30]: 0.6 }, 0.1), quality: 0.3 + (shot % 5) / 10 })));
  }
  const whole = (named: ReturnType<typeof nameGroups>) => named.map((n) => [n.group.sightings.map((s) => s.picture).sort((a, b) => a - b).join(" "), n.person, Math.round(n.sure * 1000)]).sort();
  const grouping = new Grouping();
  const same: boolean[] = [];
  for (let n = 15; n <= tracks.length; n += 15) same.push(JSON.stringify(whole(nameGroups(grouping.of(tracks.slice(0, n)), cast))) === JSON.stringify(whole(nameGroups(groupTracks(tracks.slice(0, n)), cast))));
  check("with what was compared before, the same as from the beginning", same, same.map(() => true));
  // Seen again in better pictures: what was kept of that minute no longer holds.
  const again = tracks.map((t, i) => (i < 20 ? t.map((s) => ({ ...s, quality: 0.9 })) : t));
  check("also where something in the middle of it is another", JSON.stringify(whole(nameGroups(grouping.of(again), cast))), JSON.stringify(whole(nameGroups(groupTracks(again), cast))));
  check("and with other photos", JSON.stringify(whole(nameGroups(grouping.of(again), cast.slice(1)))), JSON.stringify(whole(nameGroups(groupTracks(again), cast.slice(1)))));
}

console.log("— what two readers say —");
{
  const [a, b] = [mix({ 1: 1 }, 0.2), mix({ 1: 0.6, 2: 0.8 }, 0.2)];
  const long = (parts: Record<number, number>) => { const v = new Float32Array(256); for (const [i, x] of Object.entries(parts)) v[Number(i)] = x; return v; };
  const [c, d] = [long({ 3: 1 }), long({ 3: 0.8, 4: 0.6 })];
  const [one, two] = [bothSay(a, c), bothSay(b, d)];
  check("one vector, of unit length", [one.length === VECTOR_LENGTH, Math.abs(dot(one, one) - 1) < 1e-6], [true, true]);
  check("half of its likeness is what the one says, half what the other", Math.abs(dot(one, two) - (0.07 + 0.93 * (dot(a, b) + 0.8) / 2)) < 1e-6, true);
  const scale = Buffer.from(Float32Array.of(1, 1, 0.435135155916214, 0.435135155916214).buffer);
  const model = Buffer.concat([Buffer.from("some of a model"), scale, Buffer.from("and the rest")]);
  const small = ofSide(model, 140);
  check("the model for places on a smaller square: only its scale is another", [small.length === model.length, Math.floor(37 * small.readFloatLE(15 + 8)), ofSide(model, 224) === model], [true, 10, true]);
  let why = "";
  try { ofSide(Buffer.from("no such model"), 140); } catch (err) { why = (err as Error).message; }
  check("another file is not touched", why !== "", true);
}

console.log("— the lead behind a mask —");
{
  const cast: Portrait[] = Array.from({ length: 5 }, (_, i) => ({ person: i, vectors: [mix({ [i + 1]: 1 })] }));
  const masked = (n: number, quality = 0.6) => Array.from({ length: n }, (_, k) => ({ ...face(1000 + k, mix({ 1: 0.345, 2: 0.26, 50: 0.9 }), quality), quality }));
  const sure = (faces: Sighting[]) => { const n = nameGroups(groupFaces(faces), cast)[0]!; return n.sure >= 0.6 ? n.person : null; };
  check("a minute of a face a little like one of them, and less like the others", sure(masked(40)), 0);
  check("not for a moment's sight of it", sure(masked(5)), null);
  check("nor for a blurred one", sure(masked(60, 0.3)), null);
  const beside = Array.from({ length: 30 }, (_, k) => ({ ...face(1000 + k, mix({ 1: 1 })), box: [0, 0, 1, 1] }));
  const both = nameGroups(groupFaces([...masked(40), ...beside]), cast).filter((n) => n.group.sightings.length === 40);
  check("nor is it who stands beside it", both.map((n) => n.person === 0 && n.sure >= 0.6), [false]);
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

console.log("— one face through a shot —");
{
  const at = (n: number, v: Float32Array, x = 0.4, quality = 0.8) => ({ picture: n, at: n / 2, vector: v, quality, box: [x, 0.2, 0.1, 0.2] as [number, number, number, number] });
  const [front, side] = [mix({ 1: 1 }), mix({ 1: 0.25, 2: 1 })];
  check("a head that turns away is still the same one", follow([at(0, front), at(1, front, 0.41), at(2, side, 0.42)]).map((t) => t.length), [3]);
  check("somebody else in the same place after a cut isn't", follow([at(0, front), at(1, side)], () => true).map((t) => t.length), [1, 1]);
  check("nor is somebody else altogether", follow([at(0, front), at(1, mix({ 5: 1 }))]).map((t) => t.length), [1, 1]);
  check("two people, each their own", follow([at(0, front, 0.1), at(0, mix({ 5: 1 }), 0.7), at(1, mix({ 5: 1 }), 0.68), at(1, front, 0.12)]).map((t) => t.length), [2, 2]);
  check("missed once, and found again; not after longer", [follow([at(0, front), at(2, front)]).length, follow([at(0, front), at(9, front)]).length], [1, 2]);
  check("how much of two places is shared", [shared([0, 0, 1, 1], [0, 0, 1, 1]), shared([0, 0, 1, 1], [2, 2, 1, 1])], [1, 0]);
}

console.log("— the film's own pictures —");
{
  const picture = (w: number, h: number, v: number) => Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), Buffer.alloc(w * h * 3, v)]);
  const all = Buffer.concat([picture(16, 9, 1), picture(16, 9, 2), picture(16, 9, 3)]);
  const room = { take: (length: number) => new Uint8Array(length) };
  const cutUp = (by: number) => { const reader = new PpmReader(room); const got = []; for (let i = 0; i < all.length; i += by) got.push(...reader.push(all.subarray(i, i + by))); return got; };
  const got = cutUp(100);
  check("the same in pieces smaller than its first line, and all at once", [7, 1, all.length].map((by) => JSON.stringify(cutUp(by)) === JSON.stringify(got)), [true, true, true]);
  check("out of ffmpeg's stream, however it is cut up", got.map((p) => [p.width, p.height, p.data.length, p.data[0], p.data.at(-1)]), [[16, 9, 432, 1, 1], [16, 9, 432, 2, 2], [16, 9, 432, 3, 3]]);
  let why = "";
  try { new PpmReader(room).push(Buffer.from("no picture at all, really")); } catch (err) { why = (err as Error).message; }
  check("something else is said to be so", why !== "", true);
  const args = filmArgs({ ffmpeg: "ffmpeg", input: ["-i", "film.mkv"], hdr: false, threads: 4 }, 40, 20, "scale=1280:-2");
  check("two of every second, from where it was asked", [args[args.indexOf("-ss") + 1], args.indexOf("-ss") < args.indexOf("-i"), args[args.indexOf("-t") + 1], args[args.indexOf("-vf") + 1]], ["40.000", true, "20.000", "fps=2:start_time=0,scale=1280:-2"]);
  check("without the frames no other needs", args[args.indexOf("-skip_frame") + 1], "noref");
}

console.log("— when they are listed —");
{
  const stays = (at: number[], starts: number[], end: number, cuts: number[] = []) => staysOf(at.map((x) => ({ at: x, reach: 2 })), starts, end, cuts);
  check("in a scene from its start to where they are last seen in it", stays([10, 14, 60], [0, 100], 200, [30, 61]), [[0, 63.5]]);
  check("a mask goes on and comes off again in the same scene: there all along", stays([10, 14, 70], [0], 200, [15, 71]), [[0, 73.5]]);
  check("it goes on and stays on: gone with the shot", stays([10, 14], [0], 200, [18]), [[0, 18]]);
  check("the shot goes on over their back: a few seconds of it", stays([10, 14], [0], 200, [100]), [[0, 24]]);
  check("not on into the next scene", stays([90, 98], [0, 100], 200), [[88, 100]]);
  check("back after a long while: listed twice", stays([10, 14, 250, 254], [0], 400, [15, 255]), [[0, 17.5], [248, 257.5]]);
  check("from one scene into the next, not seen for a moment: listed all along", stays([10, 14, 30], [0, 20], 200, [15, 31]), [[0, 33.5]]);
  check("another scene in between: not listed in it", stays([10, 14, 60, 64], [0, 20, 50], 200, [15, 65]), [[0, 17.5], [50, 67.5]]);
  check("the scene opened on the whole room: there from its start", stays([112, 116, 120], [0, 100], 400, [121]), [[100, 123.5]]);
  const black = (at: number[], dark: number[], cuts: number[] = []) => staysOf(at.map((x) => ({ at: x, reach: 0.5 })), [0], 200, cuts, dark);
  check("a title on black before the scene: listed from the first picture of it", black([10, 11, 12, 13, 14, 15], [0, 1, 2, 3, 4]), [[4.5, 23.5]]);
  check("the picture goes black: gone with it", black([10, 11, 12, 13, 14, 15], [18, 19, 20]), [[0, 18]]);
  check("in later: from when they come", stays([130, 134], [0, 100], 400, [135]), [[128, 137.5]]);
  check("a poster going past: as long as it is seen", stays([10], [0], 200, [11]), [[8, 13.5]]);
  check("never past the end", stays([198], [0], 200), [[196, 200]]);
  check("spans that touch are one", joined([[4, 8], [0, 4], [20, 30], [25, 40]]), [[0, 8], [20, 40]]);
  const flat = (r: number, g: number, b: number) => ({ data: Buffer.alloc(320 * 180 * 3).map((_, i) => [r, g, b][i % 3]!), width: 320, height: 180 });
  const [day, night] = [lookOf(flat(210, 200, 180) as never), lookOf(flat(10, 12, 40) as never)];
  const views = (...of: Array<typeof day>) => of.map((look, i) => ({ at: i * 4, look, lit: look }));
  check("another view is a new scene, the same one isn't", sceneStarts(views(day, day, night, night, night)), [0, 8]);
  check("a cut away and back is one scene", sceneStarts(views(day, night, day, day)), [0]);
  check("from the shot it starts with", sceneStarts(views(day, day, night, night), [], [0, 5, 6.5, 9]), [0, 6.5]);
  check("a few seconds of somewhere else are the way into the next scene, not one", sceneStarts(views(day, day, day, day, ...Array.from({ length: 8 }, () => night), day, ...Array.from({ length: 8 }, () => lookOf(flat(200, 30, 30) as never)))), [0, 16, 48]);
  const card = lookOf({ data: Buffer.alloc(320 * 180 * 3).map((_, i) => (Math.floor(i / 960) > 80 && Math.floor(i / 960) < 100 && i % 960 > 300 && i % 960 < 660 ? 255 : 0)), width: 320, height: 180 } as never);
  check("black, with a title on it or without; a dark room isn't", [flat(0, 0, 0), flat(8, 9, 12)].map((p) => isBlack(lookOf(p as never))).concat(isBlack(card)), [true, false, true]);
  const scenes = (...of: Array<[number, typeof day]>) => of.flatMap(([n, look]) => Array.from({ length: n }, () => look)).map((look, i) => ({ at: i * 2, look, lit: look }));
  const away = (between: typeof day, n: number) => elsewhereIn(scenes([10, day], [n, between], [10, day]))(18, 20 + 2 * n);
  check("not seen for half a minute: gone if the film was somewhere else, there if it stayed or for a moment only", [away(night, 15), away(day, 15), away(night, 5)], [true, false, false]);
  const cave = lookOf(flat(120, 90, 60) as never);
  const inTheDark = (lit: typeof day, ...more: Array<typeof day>) => [night, night, ...more.map(() => night)].map((look, i) => ({ at: i * 4, look, lit: i < 2 ? lit : more[i - 2]! }));
  check("from one dark place to another: only the lit pictures tell", sceneStarts(inTheDark(day, cave, cave)), [0, 8]);
  const storm = inTheDark(day, cave, day).map((v, i) => (i === 2 ? { at: 8, look: day, lit: day } : v));
  check("a flash of lightning isn't one", sceneStarts(storm), [0]);
  const dusk = lookOf({ data: Buffer.alloc(320 * 180 * 3).map((_, i) => (i % 960 < 860 ? [210, 200, 180] : [10, 12, 40])[i % 3]!), width: 320, height: 180 } as never);
  check("back to the whole room after a while of close-ups: the same scene", sceneStarts(views(day, dusk, day, ...Array.from({ length: 9 }, () => dusk), day)), [0]);
  check("back to a place from before the scene: a new one", sceneStarts(views(day, ...Array.from({ length: 9 }, () => night), day)), [0, 4, 40]);
  check("with somebody on both sides of it, it is the same scene", [sceneStarts(views(day, day, dusk, dusk)), sceneStarts(views(day, day, dusk, dusk), [[1, 2, 3, 9, 12, 13]]), sceneStarts(views(day, day, dusk, dusk), [[1, 2, 3], [9, 12]])], [[0, 8], [0], [0, 8]]);
}

console.log("— a title, as it is looked at —");
{
  const sight = (v: Float32Array, quality = 0.8, aside = 0) => ({ box: { x: 0.4, y: 0.2, w: 0.1, h: 0.2 }, vector: v, quality, aside, score: 1 }) as never;
  const looked = (...faces: never[]) => ({ faces: faces.map((face) => ({ face, jpeg: Buffer.from("jpeg") })), look: null, lit: null });
  const cast: Portrait[] = [{ person: 0, vectors: [mix({ 1: 1 })] }, { person: 3, vectors: [mix({ 2: 1 })] }];
  const scan = new TitleScan({ who: people(cast), stepS: 4, endS: 400 });
  for (let n = 50; n < 65; n++) scan.addPreview(n, looked(sight(mix({ 1: 1 }, 0.05)), ...(n < 55 ? [sight(mix({ 9: 1 }, 0.05))] : [])));
  const early = scan.result(false);
  check("nothing of it from the film yet", early.film, []);
  check("known where it was looked at, and nowhere else", early.covered, [[198, 258]]);
  check("and who is there", early.cast.map((c) => c.person), [0]);
  check("who was found is for the end", early.found, undefined);
  for (let n = 0; n < 50; n++) scan.addPreview(n, looked(...(n < 10 ? [sight(mix({ 2: 1 }, 0.05)), sight(mix({ 77: 1 }), 0.02), sight(mix({ 78: 1 }), 0.9, 1.4)] : [])));
  const done = scan.result(true);
  check("all of it", [done.covered, done.cast.map((c) => c.person)], [[[0, 400]], [0, 3]]);
  check("a speck and the back of a head are nobody", done.found!.length, 3);
  check("found: how sure, with places to look at them again", [done.found![0]!.person, done.found![0]!.shown, done.found![0]!.samples.length > 1, Buffer.from(done.found![0]!.samples[0]!.jpeg).toString()], [0, true, true, "jpeg"]);
  scan.recast(people(cast), [{ vector: mix({ 9: 1 }), person: 3 }, { vector: mix({ 1: 1 }), person: null }]);
  const fixed = scan.result(true);
  check("put right by hand: this one is them, that one is nobody of the cast", fixed.cast.map((c) => c.person), [3]);
  // The film itself, where the previews saw somebody else: it has the last word.
  for (let n = 0; n < 40; n++) scan.addFilm(0, n, looked(sight(mix({ 1: 1 }, 0.05))));
  scan.filmed(0, 20);
  scan.recast(people(cast), []);
  const read = scan.result(false);
  check("the film takes the previews' place where it is read", [read.film, read.cast.find((c) => c.person === 0)!.spans[0]![0], read.cast.find((c) => c.person === 3)!.spans[0]![0] >= 18], [[[0, 20]], 0, true]);
  const later = new TitleScan({ who: people(cast), stepS: 4, endS: 400 });
  later.load(deserialize(serialize(scan.save())));
  check("kept, and gone on from another time", JSON.stringify(later.result(false)) === JSON.stringify(read), true);
}

console.log("— who is there while nobody can see their face —");
{
  /** A view of a room: mostly the room, a little of its own. */
  const viewOf = (room: number, view: number) => {
    const half = Array.from({ length: PLACE_LENGTH / 2 }, (_, i) => (i === room ? 0.85 : 0) + (i === 100 + view ? 0.5 : 0) + noise() * 0.01);
    const n = Math.hypot(...half);
    return Int8Array.from([...half, ...half], (v) => Math.round((v / n) * 127));
  };
  const [one, two, other] = [together([viewOf(1, 1)])!, together([viewOf(1, 2), viewOf(1, 3)])!, together([viewOf(2, 1)])!];
  check("two views of one room are one place, another room isn't", [samePlace(one, one) > 0.99, samePlace(one, two) > 0.6, samePlace(one, other) < 0.4, together([])], [true, true, true, null]);
  const square = shrunk({ data: Buffer.alloc(448 * 252 * 3, 255), width: 448, height: 252 } as never);
  check("the model gets all of the picture, on its square", [square.length, Math.round(square[0]! * 100), Math.round(square[square.length - 1]! * 100)], [3 * 224 * 224, 225, 264]);
  const said = new Float32Array(3 * 384).fill(1);
  check("and what it says fits a byte each", [placeOf(said, [1, 3, 384]).length, Math.max(...placeOf(said, [1, 3, 384]))], [768, 20]);
  const w = weights(0, "0<0.5 =-1 1<2 =1 =3\n=0.5");
  check("the trees are read as they are written", [[0, 0], [1, 1], [1, 5]].map((c) => Math.round(Math.log(1 / (1 / chance(w, Float64Array.from(c)) - 1)) * 10) / 10), [-0.5, 1.5, 3.5]);

  const cast: Portrait[] = [1, 2, 3].map((n, person) => ({ person, vectors: [mix({ [n]: 1 })] }));

  const colours = [[210, 200, 180], [10, 120, 40], [200, 30, 30], [30, 40, 190], [120, 120, 120], [240, 240, 20]].map(([r, g, b]) => lookOf({ data: Buffer.alloc(320 * 180 * 3).map((_, i) => [r!, g!, b!][i % 3]!), width: 320, height: 180 } as never));
  const at = [{ x: 0.2, y: 0.2, w: 0.1, h: 0.2 }, { x: 0.6, y: 0.2, w: 0.1, h: 0.2 }];
  /** Shots one after another: how long, where, which view of it, and whose faces are to be seen. */
  type Shot = [seconds: number, room: number, view: number, ...who: number[]];
  const film = (shots: Shot[], how: { places?: boolean; upTo?: number; each?: (scan: TitleScan, readTo: number) => void } = {}) => {
    const scan = new TitleScan({ who: people(cast), stepS: 4, endS: shots.reduce((n, [s]) => n + s, 0) });
    let n = 0;
    for (const [seconds, room, view, ...who] of shots) {
      for (let i = 0; i < seconds * 2 && n < (how.upTo ?? Infinity) * 2; i += 1, n += 1) {
        const look = colours[(room * 3 + view) % colours.length]!;
        scan.addFilm(0, n, { look, lit: look, place: how.places !== false && i % 3 === 1 ? viewOf(room, view) : null, faces: who.map((p, f) => ({ face: { box: at[f]!, vector: mix({ [p]: 1 }, 0.05), quality: 0.8, aside: 0 } as never, jpeg: Buffer.from("jpeg") })) });
        if (how.each && n % 20 === 19) { scan.filmed((n - 19) / 2, (n + 1) / 2); how.each(scan, (n + 1) / 2); }
      }
    }
    scan.filmed(0, n / 2);
    return scan;
  };
  const listed = (scan: TitleScan, done = true) => Object.fromEntries(scan.result(done).cast.map((c) => [c.person, c.spans]));
  // Ann and Bob talk, a minute and a half of it: for forty seconds only over Ann's shoulder, onto Bob. Then Cid, somewhere else.
  const talk: Shot[] = [[6, 1, 0, 1], [5, 1, 1, 2], [6, 1, 0, 1], [5, 1, 1, 2], [8, 1, 2, 2], [9, 1, 1, 2], [8, 1, 2, 2], [9, 1, 1, 2], [6, 1, 2, 2], [6, 1, 0, 1], [5, 1, 1, 2], [6, 1, 0, 1]];
  const next: Shot[] = [[8, 2, 0, 3], [6, 2, 1, 3], [8, 2, 0, 3], [6, 2, 1, 3], [8, 2, 0, 3], [6, 2, 1, 3], [8, 2, 0, 3]];
  const all = listed(film([...talk, ...next]));
  check("forty seconds with their back to us: listed all along, and gone with the scene", [all[0], all[1]], [[[0, 79]], [[0, 79]]]);
  check("who is in the next one comes with it", all[2], [[79, 129]]);
  // The scene opens over Ann's shoulder: her face is first seen a quarter of a minute in.
  const back: Shot[] = [[5, 1, 1, 2], [5, 1, 2, 2], [6, 1, 1, 2], [6, 1, 0, 1], [5, 1, 1, 2], [6, 1, 0, 1], [5, 1, 1, 2], [8, 1, 0, 1]];
  const from = listed(film([...next, ...back, ...next]));
  check("seen from behind first: there from the first picture of the scene, and not before it", from[0], [[50, 96]]);
  check("a third of the way into it, nothing of the rest known yet: listed as far as it was read", listed(film([...talk, ...next], { upTo: 40 }), false)[0], [[0, 40]]);
  // As it is watched: ten seconds more of it at a time, and somebody ten seconds behind that looks at the list.
  const watched: boolean[] = [];
  film([...talk, ...next], { each: (scan, readTo) => { if (readTo > 10 && readTo <= 80) watched.push(listed(scan, false)[0]?.some(([a, z]) => a <= readTo - 10 && z >= readTo - 1) ?? false); } });
  check("while the film is still being read nobody comes and goes", watched, watched.map(() => true));
  const found = film([...talk, ...next]).result(true).found!;
  check("found for the dashboard with the same times", found.map((f) => [f.person, f.spans]), [[1, [[0, 79]]], [2, [[79, 129]]], [0, [[0, 79]]]].sort((a, b) => found.findIndex((f) => f.person === a[0]) - found.findIndex((f) => f.person === b[0])));
  // Two places cut back and forth: whoever is in the one is not in the other, however soon they are back.
  const [here, there]: Shot[][] = [[[4, 1, 0, 1], [3, 1, 1, 2], [4, 1, 0, 1]], [[4, 2, 0, 3], [4, 2, 1, 3], [4, 2, 0, 3]]];
  const forth: Shot[] = [0, 1, 2, 3].flatMap(() => [...here!, ...there!]);
  const partOf = (spans: ReadonlyArray<readonly [number, number]> | undefined, inHere: boolean) => { let [is, of] = [0, 0]; for (let t = 0.5; t < 92; t += 1) if ((t % 23 < 11) === inHere) { of += 1; if (spans?.some(([a, z]) => t >= a && t < z)) is += 1; } return is / of; };
  for (const [when, spans] of [["once it is read", listed(film(forth))], ["while it is read", listed(film(forth), false)]] as const) {
    check(`cut back and forth, ${when}: they are listed where they are`, [0, 1].map((p) => partOf(spans[p], true) > 0.85).concat(partOf(spans[2], false) > 0.85), [true, true, true]);
    check(`and not where they aren't, ${when}`, [0, 1].map((p) => partOf(spans[p], false) < 0.15).concat(partOf(spans[2], true) < 0.15), [true, true, true]);
  }
  const blind = listed(film([...talk, ...next], { places: false }));
  check("without the places it goes by colours, as before", [blind[0]!.length > 0, blind[2]![0]![0]! > 78], [true, true]);
  // The film was read for the first minute; the previews know the rest.
  const half = film([...talk, ...next], { upTo: 60 });
  for (let p = 15; p < 32; p += 1) half.addPreview(p, { look: null, lit: null, faces: [{ face: { box: at[0]!, vector: mix({ 3: 1 }, 0.05), quality: 0.8, aside: 0 } as never, jpeg: null }] });
  const both = listed(half, false);
  check("the previews go on where the film was not read yet", [both[0]!.at(-1)![1] <= 60, both[2]![0]![0] >= 58, both[2]!.at(-1)![1] > 120], [true, true, true]);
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
  store.keepPhoto("a", { vector: v, aside: 0.25 });
  store.keepPhoto("b", null);
  check("photos: a face, none in it, never read", [store.photo("a")!.vector.length, store.photo("a")!.aside, store.photo("b"), store.photo("c") === undefined], [128, 0.25, null, true]);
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
  const scan = { members: [], covered: [], film: [], source: "film" as const, pictures: 0, found: [], tookMs: 1, morePhotos: true };
  store.keepUnfinished(5, 100, { previews: [true, false], film: [false], pictures: 15, scan: Buffer.from("so far") });
  check("a title so far", [store.unfinished(5, 100)!.previews, Buffer.from(store.unfinished(5, 100)!.scan).toString(), store.unfinished(5, 101)], [[true, false], "so far", null]);
  store.keepTitle({ partId: 5, size: 100, ratingKey: "50", showKey: "7", title: "100% Wolf_" }, scan, [[Buffer.from("a"), Buffer.from("b")]]);
  check("which goes once it is finished", store.unfinished(5, 100), null);
  check("small pictures of each face", [store.face(5, 0, 1)!.toString(), store.face(5, 1, 0)], ["b", null]);
  check("a title: of that file, and no other", [!!store.title(5, 100), store.title(5, 101)], [true, null]);
  check("looked for by name, signs and all", [store.titles({ q: "100%" }).length, store.titles({ q: "wolf_" }).length, store.titles({ q: "1_0" }).length, store.count("wolf")], [1, 1, 0, 1]);
  check("a show's episodes", store.episodes("7").map((t) => t.partId), [5]);
  store.keepSource("k", { a: 1 });
  check("what TMDB said, while it is good", [store.source("k", 1000), store.source("k", -1)], [{ a: 1 }, null]);
  store.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
