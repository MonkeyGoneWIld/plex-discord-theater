/**
 * What Discord's cache could have answered of a play, and did (admin/recorder.ts
 * CacheUse): of each segment viewers who share a cache received, everything
 * but one copy; and what the cache answered of it. For plays from before each
 * segment was counted, the same from what each viewer received in all.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "admin-cache-test-"));
process.env.LOG_TO_FILE = "0";
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "admin-cache-logs-"));
process.env.PLEX_TOKEN = "test-token";
process.env.PLEX_URL = "http://127.0.0.1:9";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

const { default: Database } = await import("better-sqlite3");
const { noteSegmentFetch } = await import("../src/services/cache-links.js");
const { Recorder } = await import("../src/admin/recorder.js");
type Overview = import("../src/admin/data.js").Overview;
type Any = Record<string, unknown>;

let t = 1_800_000_000_000;
const client = (userId: string, username: string, o: Any = {}) => ({
  userId, username, role: "viewer", connected: true, watching: true, away: false, loading: false,
  joinedAt: t, variantKey: "v0", subtitleStreamId: 0, quality: 0, caps: [], av1Encode: false, device: null, ...o,
});
const stream = (variantKey: string, hlsSessionId: string, viewers: string[]) => ({
  variantKey, hlsSessionId, audioStreamId: 1, subtitleStreamId: 0, quality: 0, ownerUserId: null,
  sessionOffset: 0, idleS: null, viewers, isHostStream: variantKey === "v0", engine: "ffmpeg",
  decision: "copy", reason: null, summary: "Direct stream", kbps: null, kbpsSource: null,
  plexTranscodeKey: null, plexClientId: null, notes: {}, notesAt: null,
});
const R1: Any = {
  id: "R1", ratingKey: "58860", title: "Ghost Stories", playing: true, positionS: 0, waiting: false,
  hostWaiting: false, stateAgeS: 0, hostHeartbeatAgeS: 0, hostVariantKey: "v0", hostSubtitleId: 0, coHostIds: [],
  queue: [], heldFor: null, away: [],
  discord: { guildId: "G1", channelId: "C1", hostUserId: "111", startedAt: t },
  clients: [
    client("111", "alex", { role: "host", colo: "YYZ" }),
    client("222", "robin", { colo: "YYZ" }),
    client("333", "kit", { colo: "NRT" }),
    client("444", "jo", { colo: "YYZ", variantKey: "v1" }),
    // Not said yet where its segments come from: not counted anywhere.
    client("555", "sam", { colo: null }),
  ],
  streams: [stream("v0", "S1", ["111", "222", "333", "555"]), stream("v1", "S2", ["444"])],
};
const rooms: Any[] = [R1];
const source = () => ({ at: t, totals: {}, rooms }) as unknown as Overview;
const instances = new Map([["R1", { hostUserId: "111", guildId: "G1", channelId: "C1", createdAt: t }]]);
const rec = new Recorder({ dbPath: path.join(process.env.THUMB_CACHE_DIR, "admin.sqlite"), now: () => t, source, instances: () => instances });

rec.transport({ at: t, roomId: "R1", type: "play", userId: "111", username: "alex", role: "host", fromS: 0, toS: 0,
  ratingKey: "58860", title: "Ghost Stories" } as Parameters<typeof rec.transport>[0]);
rec.tick(t);
// Past the recorder's first moments, when a sample only says where a player's counters stand.
t += 60_000;
rec.tick(t);
const playId = rec.history()[0].id;
check("nothing counted before any player has said what it received", rec.history()[0].cacheableBytes, null);

const health = (session: string, http: number, hit: number) => ({
  t, level: "LOG", tag: "Health", msg: "sample",
  data: { session, httpMB: http, edgeMB: String(http), edgeHitMB: String(hit) },
});
const say = (userId: string, session: string, http: number, hit: number) =>
  rec.clientLog({ at: t, userId, clientId: `page${userId}`, entries: [health(session, http, hit)] });
say("111", "S1", 100, 0);
say("222", "S1", 90, 80);
say("333", "S1", 95, 10);
say("444", "S2", 50, 5);
say("555", "S1", 70, 60);
t += 2_000;
rec.tick(t);

console.log("— from what each viewer received in all, as before 21 December —");
const groups = (use: import("../src/admin/recorder.js").CacheUse) =>
  use.groups.map((x) => [x.variantKey, x.viewers.map((v) => `${v.userId} ${v.colos.join("+")}`), x.gotBytes / 1e6, x.cacheableBytes / 1e6, x.cachedBytes / 1e6]);
const use = rec.play(playId)!.cache!;
check("two at Toronto on one stream: all but the most one of them received could have come from the cache; the others are on their own",
  groups(use), [["v0", ["111 YYZ", "222 YYZ"], 190, 90, 80], ["v0", ["333 NRT"], 95, 0, 0], ["v1", ["444 YYZ"], 50, 0, 0]]);
check("  a viewer on their own could have had nothing of it, whatever the cache answered",
  [use.cacheableBytes, use.cachedBytes, use.gotBytes, use.hitBytes], [90e6, 80e6, 335e6, 95e6]);

t += 10_000;
say("111", "S1", 150, 0);
say("222", "S1", 150, 100);
t += 2_000;
rec.tick(t);
const later = rec.play(playId)!.cache!;
check("counted on by the change in each player's counters", [later.cacheableBytes, later.cachedBytes], [150e6, 100e6]);
check("  the History list has it", [rec.history()[0].cacheableBytes, rec.history()[0].cachedBytes, rec.history()[0].receivedBytes], [150e6, 100e6, 445e6]);

console.log("\n— Montreal, Toronto, Dallas and Manchester on one stream, as on 21 December —");
const older = (id: number, rows: Array<[string, string, number, number]>) => {
  for (const [colo, user, got, hit] of rows) {
    db.prepare("INSERT INTO play_cache (play_id, colo, variant_key, user_id, got_bytes, hit_bytes) VALUES (?, ?, 'v', ?, ?, ?)").run(id, colo, user, got * 1e6, hit * 1e6);
  }
  return rec.cacheUse([id]).get(id)!;
};
const db = new Database(path.join(process.env.THUMB_CACHE_DIR, "admin.sqlite"));
const s175 = older(9175, [["YUL", "a", 1566, 711], ["YYZ", "b", 1566, 742], ["DFW", "c", 1445, 0], ["MAN", "d", 321, 0]]);
check("the two who each had segments nobody at their own location had fetched shared: 93% of what they could",
  [groups(s175), Math.round((100 * s175.cachedBytes) / s175.cacheableBytes)],
  [[["v", ["a YUL", "b YYZ"], 3132, 1566, 1453], ["v", ["c DFW"], 1445, 0, 0], ["v", ["d MAN"], 321, 0, 0]], 93]);
const s157 = older(9157, [["YYZ", "a", 309, 16], ["YYZ", "b", 959, 297], ["NRT", "a", 825, 2]]);
check("two together at first, one then moved to Tokyo: that is a loss, not left out; a third, where it said 100%",
  [groups(s157), Math.round((100 * s157.cachedBytes) / s157.cacheableBytes), Math.round((100 * s157.hitBytes) / s157.gotBytes)],
  [[["v", ["a NRT+YYZ", "b YYZ"], 2093, 959, 315]], 33, 15]);

console.log("\n— each segment counted —");
rec.transport({ at: t, roomId: "R1", type: "play", userId: "111", username: "alex", role: "host", fromS: 0, toS: 0,
  ratingKey: "58861", title: "Another" } as Parameters<typeof rec.transport>[0]);
R1.ratingKey = "58861";
R1.title = "Another";
t += 2_000;
rec.tick(t);
const id2 = rec.history()[0].id;
const had = (userId: string, sn: number, colo: string, hit: boolean, variantKey = "v0") =>
  rec.fetched({ roomId: "R1", userId, variantKey, session: "S9", sn, colo, bytes: 10e6, hitBytes: hit ? 10e6 : 0 });
const pct = () => { const u = rec.play(id2)!.cache!; return [Math.round((100 * u.hitBytes) / u.gotBytes), Math.round((100 * u.cacheableBytes) / u.gotBytes), Math.round((100 * u.cachedBytes) / u.cacheableBytes)]; };
for (let sn = 0; sn < 10; sn++) { had("111", sn, "YYZ", false); had("222", sn, "YYZ", true); }
check("two viewers, everything one fetched had by the other from the cache: 50% from it, 50% possible, 100% effective", pct(), [50, 50, 100]);
for (let sn = 10; sn < 20; sn++) { had("111", sn, "YYZ", false); had("222", sn, "YYZ", false); }
check("  and the next ten fetched twice from the bot: 25% from it, 50% possible, 50% effective", pct(), [25, 50, 50]);
for (let sn = 20; sn < 30; sn++) had("333", sn, "NRT", false);
check("a third at a location of its own adds to what is received, not to what was possible",
  [rec.play(id2)!.cache!.cacheableBytes, groups(rec.play(id2)!.cache!)],
  [200e6, [["v0", ["111 YYZ", "222 YYZ"], 400, 200, 100], ["v0", ["333 NRT"], 100, 0, 0]]]);
for (let sn = 30; sn < 34; sn++) {
  const at = t;
  noteSegmentFetch("S9", sn, { userId: "111", colo: "YYZ", from: at - 5000, till: at - 4000, bytes: 1, hitBytes: 0 }, at);
  noteSegmentFetch("S9", sn, { userId: "333", colo: "NRT", from: at - 1000, till: at - 900, bytes: 1, hitBytes: 1 }, at);
}
check("  until its location is found to share with theirs: then the three are one group", groups(rec.play(id2)!.cache!).map((x) => x[1]), [["111 YYZ", "222 YYZ", "333 NRT"]]);
const one = [had("111", 40, "YYZ", false), had("111", 40, "YYZ", true)];
check("one fetching a segment again, from the cache, among them: counted", one.length && rec.play(id2)!.cache!.cachedBytes, 110e6);
const live = rec.annotate({ at: t, totals: {}, rooms: [structuredClone(R1)] } as unknown as Overview).rooms[0];
check("the room, as Activity has it", [live.cache?.cacheableBytes, live.cache?.cachedBytes], [210e6, 110e6]);
// "Cast in this scene", which two of them have on; a third has another title open, and one isn't there.
const scanOf = (share: number) => ({ partId: 7, state: share < 1 ? "scanning" as const : "ready" as const, anime: false, source: "film" as const, share, from: 0, named: Math.round(share * 10), credited: 12, pictures: 900, firstMs: 6_000, ms: 60_000, workMs: 50_000, keptAt: null });
check("nobody has asked who is in the scene: nothing said of it", [live.cast, rec.play(id2)!.cast], [null, null]);
const asks = (userId: string, ratingKey: string, share: number) => rec.castUse({ at: t, userId, ratingKey, ...scanOf(share) });
asks("111", "58861", 0.4);
asks("333", "58861", 0.5);
asks("444", "1", 0.9);
asks("999", "58861", 0.9);
const scan = rec.annotate({ at: t, totals: {}, rooms: [structuredClone(R1)] } as unknown as Overview).rooms[0].cast!;
check("two have: how far it is, and who they are, in Activity", [scan.share, scan.named, scan.users], [0.5, 5, ["111", "333"]]);
asks("111", "58861", 1);
const before = JSON.stringify(rec.play(id2)!.cache);
R1.ratingKey = null;
t += 2_000;
rec.tick(t);
check("the same once it has ended, from what was written down", [rec.history()[0].endedAt !== null, JSON.stringify(rec.play(id2)!.cache) === before], [true, true]);
const kept = rec.play(id2)!.cast!;
check("  and the scan, as it was last", [kept.state, kept.named, kept.users], ["ready", 10, ["111", "333"]]);
const g = rec.graphs({ days: 1 }, t);
check("  and Statistics, for the period and its day: the first play with what has been found out since, that Tokyo shares with Toronto",
  [g.totals.cacheableBytes, g.totals.cachedBytes, g.daily.reduce((s, d) => s + d.cachedBytes, 0)], [455e6, 220e6, 220e6]);

console.log("\n— not every segment told, as until 29 December —");
// Hyouka S1E6: one of the two in London had nearly all of it from the cache, and the room was told of a fifth of it.
const told = (id: number, groupsOf: Array<[Array<[string, string, number, number]>, number, number]>) => groupsOf.forEach(([viewers, able, did], n) =>
  db.prepare("INSERT INTO play_cache_groups (play_id, n, variant_key, viewers, got_bytes, hit_bytes, cacheable_bytes, cached_bytes) VALUES (?, ?, 'v', ?, ?, ?, ?, ?)")
    .run(id, n, JSON.stringify(viewers.map(([userId, colo, got, hit]) => ({ userId, colos: [colo], gotBytes: got * 1e6, hitBytes: hit * 1e6 }))),
      viewers.reduce((s, v) => s + v[2], 0) * 1e6, viewers.reduce((s, v) => s + v[3], 0) * 1e6, able * 1e6, did * 1e6));
told(9220, [[[["a", "LHR", 1408, 23], ["b", "LHR", 293, 284]], 293, 293], [[["c", "YYZ", 1400, 6]], 0, 0]]);
const s220 = older(9220, [["LHR", "a", 1398, 23], ["LHR", "b", 1398, 1384], ["YYZ", "c", 1398, 10]]);
check("two of three share everything: a third of all that was received, not a tenth",
  [groups(s220), Math.round((100 * s220.cacheableBytes) / s220.gotBytes), Math.round((100 * s220.cachedBytes) / s220.gotBytes)],
  [[["v", ["a LHR", "b LHR"], 2796, 1398, 1398], ["v", ["c YYZ"], 1398, 0, 0]], 33, 33]);
told(9221, [[[["a", "LHR", 990, 0], ["b", "LHR", 985, 700]], 985, 700]]);
const s221 = older(9221, [["LHR", "a", 1000, 0], ["LHR", "b", 1000, 705]]);
check("  with as good as all of them told, they are what counts", [s221.cacheableBytes, s221.cachedBytes], [985e6, 700e6]);

db.close();
rec.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
