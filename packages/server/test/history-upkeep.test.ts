/**
 * The user's history and the dashboard's, where they hold a lot or something
 * stops half way (the audit of 23 December): a long show in Continue Watching,
 * a search past the first page, buffering through a pause, and the export of
 * many sessions while rooms play.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-upkeep-"));
process.env.THUMB_CACHE_DIR = dir;
process.env.LOG_TO_FILE = "0";
process.env.PLEX_URL = "http://plex.test";
process.env.PLEX_TOKEN = "test-token";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}

/** Shows by key: how many episodes each has. Every list asked for takes a moment. */
const shows = new Map<string, number>([["9000", 150], ["9100", 3], ["9200", 3], ["9300", 3], ["9400", 3]]);
let asking = 0;
let mostAsking = 0;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
  const show = /^\/library\/metadata\/(\d+)\/allLeaves$/.exec(url.pathname)?.[1];
  if (!show || !shows.has(show)) return new Response("not found", { status: 404 });
  mostAsking = Math.max(mostAsking, ++asking);
  await new Promise((r) => setTimeout(r, 30));
  asking--;
  return Response.json({ MediaContainer: { Metadata: Array.from({ length: shows.get(show)! }, (_, i) => ({
    ratingKey: String(Number(show) * 10 + i + 1), type: "episode", title: `Episode ${i + 1}`, index: i + 1, parentIndex: 1,
    grandparentRatingKey: show, grandparentTitle: `Show ${show}`, duration: 1_000_000 })) } });
}) as typeof fetch;

const history = await import("../src/services/watch-history.js");
const accounts = await import("../src/services/plex-accounts.js");
const db = new Database(path.join(dir, "watch-history.sqlite"));
let at = 1_800_000_000_000;
const add = (user: string, key: string, o: Record<string, unknown> = {}) => db.prepare(`INSERT INTO watch_history
  (user_id, rating_key, position_ms, duration_ms, watched, title, type, show_title, grandparent_rating_key, parent_index, item_index, updated_at)
  VALUES (@user, @key, @position, 1000000, @watched, @title, @type, @show, @showKey, 1, @index, @at)`)
  .run({ user, key, position: 500_000, watched: 0, title: `Film ${key}`, type: "movie", show: null, showKey: null, index: null, at: (at += 1000), ...o });
const episode = (user: string, show: string, i: number, watched = 1) => add(user, String(Number(show) * 10 + i),
  { type: "episode", title: `Episode ${i}`, show: `Show ${show}`, showKey: show, index: i, watched, position: watched ? 1_000_000 : 500_000 });

console.log("— Continue Watching with a long show in the history —");
add("ann", "1");
add("ann", "2");
for (const show of ["9100", "9200", "9300", "9400"]) episode("ann", show, 1);
for (let i = 1; i <= 150; i++) episode("ann", "9000", i);
const row = await history.getContinueWatching("ann");
check("150 watched episodes of a finished show leave the rest of the row where it was",
  row.map((e) => e.ratingKey), ["94002", "93002", "92002", "91002", "2", "1"]);
check("  the shows' next episodes asked for together", mostAsking >= 4, true);
episode("ann", "9200", 3, 0);
check("  an episode in progress stands for its show, once", (await history.getContinueWatching("ann")).map((e) => e.ratingKey),
  ["92003", "94002", "93002", "91002", "2", "1"]);
check("  as many as asked for, the newest", (await history.getContinueWatching("ann", 2)).map((e) => e.ratingKey), ["92003", "94002"]);

console.log("— searching a history longer than a page —");
add("bob", "50001", { title: "Амели" });
add("bob", "50002", { title: "100% Wolf" });
for (let i = 0; i < 300; i++) add("bob", String(60000 + i));
const found = history.getHistory("bob", 100, 0, "АМЕЛИ");
check("found past the first hundred, in any case and alphabet", [found.total, found.items.map((e) => e.ratingKey)], [1, ["50001"]]);
check("  a percent sign is a percent sign", history.getHistory("bob", 100, 0, "100%").items.map((e) => e.ratingKey), ["50002"]);
check("  by the show's name too, a page at a time, with how many there are",
  [history.getHistory("ann", 100, 100, "show 9000").items.length, history.getHistory("ann", 100, 0, "show 9000").total], [50, 150]);
const cleared = await accounts.clearPlexHistory("ann", "show 9000");
check("forgetting what a search finds forgets all of it, and nothing else",
  [cleared.removed, history.getHistory("ann", 1, 0, "show 9000").total, history.getHistory("ann").total], [150, 0, 7]);
await accounts.clearPlexHistory("bob");
check("  without one, everything, of theirs only", [history.getHistory("bob").total, history.getHistory("ann").total], [0, 7]);
db.close();

console.log("— the dashboard's history —");
const { Recorder } = await import("../src/admin/recorder.js");
const { exportFile } = await import("../src/admin/export.js");
type Overview = import("../src/admin/data.js").Overview;
let t = 1_800_000_000_000;
const person = (userId: string, role = "viewer") => ({ userId, username: userId, role, connected: true, watching: true, away: false, loading: false,
  joinedAt: t, variantKey: "v0", subtitleStreamId: 0, quality: 0, caps: [], av1Encode: false });
const room = { id: "R1", ratingKey: "1", title: "Film 1", playing: true, positionS: 0, waiting: false, hostWaiting: false, stateAgeS: 0,
  hostHeartbeatAgeS: 0, hostVariantKey: "v0", hostSubtitleId: 0, coHostIds: [], queue: [], heldFor: null, away: [],
  discord: { guildId: "1", channelId: "2", hostUserId: "111", startedAt: t }, clients: [person("111", "host"), person("222")], streams: [] };
let rooms: unknown[] = [room];
const rec = new Recorder({ dbPath: path.join(dir, "admin.sqlite"), now: () => t, source: () => ({ at: t, totals: {}, rooms }) as unknown as Overview, instances: () => new Map() });
const says = (type: string, o: Record<string, unknown> = {}) => rec.transport({ at: t, roomId: "R1", type, userId: "111", username: "111", role: "host",
  fromS: 0, toS: 0, ratingKey: "1", title: "Film 1", ...o } as never);
/** `agoS`: said that long before it was heard, as a batch of lines is. */
const player = (msg: string, clientId = "page", agoS = 0) => rec.clientLog({ at: t, userId: "222", clientId, entries: [
  { t: t - agoS * 1000, level: "LOG", tag: "Video", msg, data: { posS: 100, paused: false, seeking: false, readyState: 2 } }] } as never);
const step = (ms: number) => { t += ms; rec.tick(t); };
const stalls = (id: number) => { const v = rec.play(id)!.viewers.find((x) => x.userId === "222")!; return [v.stalls, v.stalledMs]; };

says("play");
rec.tick(t);
player("playing");
step(60_000);
const first = rec.history()[0].id;
player("waiting (buffer starved)");
step(3_000);
says("pause");
room.playing = false;
step(20 * 60_000);
says("resume");
room.playing = true;
player("playing");
step(2_000);
check("out of data three seconds before a pause of twenty minutes: three seconds of buffering", stalls(first), [1, 3000]);
player("waiting (buffer starved)");
step(2_000);
says("stop");
t += 90_000;
Object.assign(room, { ratingKey: "2", title: "Film 2" });
says("play", { ratingKey: "2", title: "Film 2" });
rec.tick(t);
player("playing");
step(2_000);
const second = rec.history()[0].id;
check("  out of data as the title is stopped: that title's, not the next one's", [stalls(first), stalls(second)], [[2, 5000], [0, 0]]);
step(60_000);
player("waiting (buffer starved)");
step(4_000);
player("playing", "page after a reload");
for (let i = 0; i < 9 * 6; i++) { step(10_000); player("playing", "page after a reload"); }
says("pause", { ratingKey: "2", title: "Film 2" });
says("resume", { ratingKey: "2", title: "Film 2" });
check("  a page reloaded while it waited isn't waited for till the next pause", stalls(second), [0, 0]);
step(60_000);
says("pause", { ratingKey: "2", title: "Film 2" });
room.playing = false;
step(2_000);
player("waiting (buffer starved)", "page after a reload", 4);
step(20 * 60_000);
says("resume", { ratingKey: "2", title: "Film 2" });
room.playing = true;
player("playing", "page after a reload");
step(2_000);
check("  heard of only after the pause, it is what it was before it", stalls(second), [1, 2000]);
says("stop");
rooms = [];
step(2_000);

console.log("— exporting many sessions —");
{
  const raw = new Database(path.join(dir, "admin.sqlite"));
  const play = raw.prepare(`INSERT INTO plays (room_id, rating_key, title, host_user_id, started_at, updated_at, ended_at, start_pos_s, last_pos_s)
    VALUES ('R2', '3', @title, '111', @at, @at, @at + 1000, 0, 100)`);
  const viewer = raw.prepare("INSERT INTO play_viewers (play_id, user_id, username, role, first_seen, last_seen) VALUES (?, ?, 'x', 'viewer', 1, 2)");
  const event = raw.prepare("INSERT INTO events (at, play_id, room_id, kind) VALUES (?, ?, 'R2', 'pause')");
  const share = raw.prepare("INSERT INTO play_shares (play_id, from_user, to_user, bytes) VALUES (?, '111', '222', 5)");
  raw.transaction(() => {
    for (let i = 0; i < 600; i++) {
      const id = Number(play.run({ title: `Old ${i}`, at: 1_600_000_000_000 + i * 60_000 }).lastInsertRowid);
      for (let v = 0; v < 4; v++) viewer.run(id, String(300 + v));
      for (let e = 0; e < 40; e++) event.run(1_600_000_000_000 + e, id);
      share.run(id);
    }
  })();
  /** The longest anything else waits for its turn while the file is made. */
  const made = async (format: "csv" | "json") => {
    let longest = 0;
    let last = performance.now();
    let going = true;
    const beat = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (going) setImmediate(beat); };
    setImmediate(beat);
    let text = "";
    for await (const part of exportFile(rec, "history", format, null)) text += part;
    going = false;
    return { text, longest };
  };
  const json = await made("json");
  const whole = JSON.parse(json.text) as { plays: Array<{ title: string; viewers: unknown[]; events: unknown[]; streams: unknown[] }>; truncated: boolean; search: null };
  const oldest = whole.plays.find((p) => p.title === "Old 0");
  check("JSON: every session, the last written down first, with its viewers and events", [whole.plays.length, whole.plays[0].title, whole.plays.at(-1)!.title,
    oldest?.viewers.length, oldest?.events.length, whole.truncated, whole.search], [602, "Old 599", "Film 1", 4, 40, false, null]);
  const csv = await made("csv");
  check("  CSV: the same, a line each", [csv.text.charCodeAt(0), csv.text.trimEnd().split("\r\n").length], [0xfeff, 603]);
  console.log(`       longest anything waited: JSON ${Math.round(json.longest)} ms, CSV ${Math.round(csv.longest)} ms`);
  check("  nothing else waited long for its turn meanwhile", json.longest < 400 && csv.longest < 400, true);
  const none = JSON.parse(await (async () => { let s = ""; for await (const p of exportFile(rec, "people", "json", "nobody here")) s += p; return s; })());
  check("  an empty list is a list", [none.people, none.search], [[], "nobody here"]);

  rec.trim(1_700_000_000_000);
  check("old history deleted takes what viewers had passed each other with it",
    [raw.prepare("SELECT COUNT(*) AS n FROM plays").get(), raw.prepare("SELECT COUNT(*) AS n FROM play_shares").get()], [{ n: 2 }, { n: 0 }]);
  raw.close();
}

rec.close();
history.closeHistoryDb();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
