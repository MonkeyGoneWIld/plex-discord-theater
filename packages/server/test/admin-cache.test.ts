/**
 * What Discord's cache could have answered of a play, and did (admin/recorder.ts
 * CacheUse): at each Cloudflare location, on each stream, everything its
 * viewers received but the most any one of them did; and what the cache
 * answered there, counted up to that.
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

const use = rec.play(playId)!.cache!;
check("at Toronto on the first stream, all but the most one viewer received could have come from the cache",
  use.places.map((p) => [p.colo, p.variantKey, p.gotBytes, p.cacheableBytes, p.cachedBytes]),
  [["YYZ", "v0", 190e6, 90e6, 80e6], ["NRT", "v0", 95e6, 0, 0], ["YYZ", "v1", 50e6, 0, 0]]);
check("  a viewer alone at a location, or alone on a stream, could have had nothing of it, whatever the cache answered",
  [use.cacheableBytes, use.cachedBytes], [90e6, 80e6]);
check("  each viewer there, with what they received and what the cache answered them",
  use.places[0].viewers.map((v) => [v.userId, v.gotBytes, v.hitBytes]), [["111", 100e6, 0], ["222", 90e6, 80e6]]);

// More, later: counted on.
t += 10_000;
say("111", "S1", 150, 0);
say("222", "S1", 150, 100);
t += 2_000;
rec.tick(t);
const later = rec.play(playId)!.cache!;
check("counted on by the change in each player's counters", [later.cacheableBytes, later.cachedBytes], [150e6, 100e6]);
check("  the History list has it", [rec.history()[0].cacheableBytes, rec.history()[0].cachedBytes], [150e6, 100e6]);
const live = rec.annotate({ at: t, totals: {}, rooms: [structuredClone(R1)] } as unknown as Overview).rooms[0];
check("  and the room, as Activity has it", [live.cache?.cacheableBytes, live.cache?.cachedBytes], [150e6, 100e6]);
const g = rec.graphs({ days: 1 }, t);
check("  and Statistics, for the period and its day",
  [g.totals.cacheableBytes, g.totals.cachedBytes, g.daily.reduce((s, d) => s + d.cachedBytes, 0)], [150e6, 100e6, 100e6]);

// A player fetching again what it had, from the cache: what the cache
// answered there counts up to what it could have.
t += 10_000;
say("222", "S1", 300, 250);
t += 2_000;
rec.tick(t);
const over = rec.play(playId)!.cache!.places[0];
check("what the cache answered counts up to what it could have, never past it",
  [over.hitBytes, over.cacheableBytes, over.cachedBytes], [250e6, 150e6, 150e6]);

rec.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
