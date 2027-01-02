/**
 * Plex's Now Playing for the FFmpeg engine's streams: the order its reports
 * reach Plex in. (What each report says is checked in ffmpeg-copy.test.ts.)
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "plex-report-"));

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

/** The states reported, in the order Plex got them. */
const arrived: string[] = [];
/** "stopped" reports Plex answers with a 500, as one it couldn't take. */
let refuseStops = 0;
/** Everything Plex was told, the file named for a player included, and what it answers a file with. */
const told: string[] = [];
const players = new Set<string>();
let fileAnswer = 200;
/** A subtitle is selected on the title in Plex, which then wants to hear what becomes of it. */
let subtitleSelected = false;
let reportAnswer = 200;
let lastDecision: Record<string, string> = {};
let decisionAnswer = 0;
const plex = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  players.add(`${req.headers["x-plex-client-identifier"]} ${req.headers["x-plex-session-identifier"]}`);
  if (url.pathname === "/video/:/transcode/universal/decision") {
    const { "X-Plex-Token": _token, ...q } = Object.fromEntries(url.searchParams);
    lastDecision = q;
    told.push(`file ${q.mediaIndex}`);
    // As Plex answered for 19 of 19 such files on 2 January 2027.
    res.statusCode = subtitleSelected && !["none", "sidecar"].includes(q.subtitles ?? "") ? 400 : fileAnswer;
    decisionAnswer = res.statusCode;
  }
  if (url.pathname === "/:/timeline") {
    told.push(url.searchParams.get("state") ?? "?");
    if (reportAnswer !== 200) {
      res.statusCode = reportAnswer;
      res.end();
      return;
    }
  }
  if (url.pathname === "/:/timeline") arrived.push(url.searchParams.get("state") ?? "?");
  if (url.pathname === "/:/timeline" && url.searchParams.get("state") === "stopped" && refuseStops > 0) {
    refuseStops--;
    res.statusCode = 500;
    res.end();
    return;
  }
  res.setHeader("Content-Type", "application/json");
  res.end("{}");
});
await new Promise<void>((r) => plex.listen(0, "127.0.0.1", r));
process.env.PLEX_URL = `http://127.0.0.1:${(plex.address() as AddressInfo).port}`;
process.env.PLEX_TOKEN = "test-token";
process.env.PLAYBACK_ENGINE = "ffmpeg";

const report = await import("../src/services/ffmpeg/plex-report.js");
type Now = ReturnType<Parameters<typeof report.reportFrom>[0]>;
/** Holds the title's length until let go: a report slow on its way to Plex. */
let letGo: () => void = () => {};
let slow = false;
let now: Now = [];
report.reportFrom(() => now, async () => {
  if (slow) await new Promise<void>((r) => { letGo = r; });
  return 60_000;
});
const stream = (positionS: number): Now =>
  [{ key: "room:0:0:1", sessionId: "aaaaaaaa-0000-4000-8000-000000000001", ratingKey: "1", positionS, state: "playing" }];
const settle = () => new Promise((r) => setTimeout(r, 200));

console.log("\n— a stream that goes while its report is on the way —");
slow = true;
now = stream(12);
const playing = report.plexReportTick(1_000_000);
await settle();
slow = false;
now = [];
const stopped = report.plexReportTick(1_000_000 + 20_000);
await settle();
letGo();
await Promise.all([playing, stopped]);
await settle();
check("Plex hears it playing, then stopped: not playing after it stopped", arrived, ["playing", "stopped"]);

console.log("\n— the server going down while a report is on the way —");
arrived.length = 0;
slow = true;
now = stream(30);
const again = report.plexReportTick(2_000_000);
await settle();
slow = false;
const down = report.reportAllStopped();
await settle();
letGo();
await Promise.all([again, down]);
await settle();
check("the same", arrived, ["playing", "stopped"]);

console.log("\n— a stop Plex doesn't take —");
{
  // 8 November, Ali G: paused, then left, and in Now Playing for hours.
  report.STOP_RETRY_MS.splice(0, report.STOP_RETRY_MS.length, 50, 50);
  arrived.length = 0;
  refuseStops = 2;
  now = stream(40);
  await report.plexReportTick(3_000_000);
  now = [];
  await report.plexReportTick(3_000_000 + 20_000);
  await new Promise((r) => setTimeout(r, 400));
  check("sent again until Plex takes it", arrived, ["playing", "stopped", "stopped", "stopped"]);
  arrived.length = 0;
  refuseStops = 5;
  now = stream(50);
  await report.plexReportTick(4_000_000);
  now = [];
  await report.plexReportTick(4_000_000 + 20_000);
  await new Promise((r) => setTimeout(r, 400));
  check("  but not for ever", arrived, ["playing", "stopped", "stopped", "stopped"]);
  refuseStops = 0;
}

console.log("\n— which of a title's files is playing —");
{
  const A = "aaaaaaaa-0000-4000-8000-00000000000a";
  const B = "aaaaaaaa-0000-4000-8000-00000000000b";
  /** The file each session plays; null for a title with only the one. */
  const files: Record<string, number | null> = { [A]: 1, [B]: 0 };
  let unread = 0;
  report.reportFrom(() => now, async () => 60_000, async (_ratingKey, sessionId) => {
    if (unread > 0) { unread--; throw new Error("Plex is away"); }
    return files[sessionId] ?? null;
  });
  const on = (sessionId: string, positionS: number, key = "room:2"): Now => [{ key, sessionId, ratingKey: "2", positionS, state: "playing" }];
  let clock = 5_000_000;
  const at = async (afterMs: number, streams: Now) => {
    clock += afterMs;
    now = streams;
    told.length = 0;
    await report.plexReportTick(clock);
    return [...told];
  };
  players.clear();
  check("Plex is told before it hears it playing, so it never shows another", await at(0, on(A, 5)), ["file 1", "playing"]);
  check("  as a player that plays the file as it is, and has settled that for itself", lastDecision, {
    hasMDE: "1", path: "/library/metadata/2", mediaIndex: "1", partIndex: "0", directPlay: "1", directStream: "1", directStreamAudio: "1",
    subtitles: "none", protocol: "http", location: "lan", transcodeSessionId: A,
  });
  check("  once, not with every report", await at(10_000, on(A, 15)), ["playing"]);
  files[B] = 1;
  check("a seek's new session on the same file says nothing new", await at(1_000, on(B, 300)), ["playing"]);
  files[A] = 0;
  check("the room changed to the other copy, where it was: said at once", await at(1_000, on(A, 301)), ["file 0", "playing"]);
  check("  all of it on one player", [...players], [`plex-discord-theater-${A} ${A}`]);
  // Plex started again in between: it knows of no file then.
  reportAnswer = 503;
  await at(10_000, on(A, 311));
  reportAnswer = 200;
  check("after Plex was away it is told again", await at(10_000, on(A, 321)), ["file 0", "playing"]);
  check("and nothing of a file when it stops", await at(20_000, []), ["stopped"]);

  fileAnswer = 500;
  check("a file Plex didn't take is told again with the next report, and the title is reported all the same",
    [await at(0, on(A, 5, "room:3")), await at(10_000, on(A, 15, "room:3"))], [["file 0", "playing"], ["file 0", "playing"]]);
  fileAnswer = 400;
  check("one it refuses, only the once", [await at(10_000, on(A, 25, "room:3")), await at(10_000, on(A, 35, "room:3"))], [["file 0", "playing"], ["playing"]]);
  fileAnswer = 200;
  await at(20_000, []);
  unread = 1;
  check("where the title's files can't be read yet, the next report says it",
    [await at(0, on(A, 5, "room:4")), await at(10_000, on(A, 15, "room:4"))], [["playing"], ["file 0", "playing"]]);
  await at(20_000, []);
  files[A] = 1;
  subtitleSelected = true;
  check("a title with a subtitle selected in Plex: Plex takes its file as well",
    [await at(0, on(A, 5, "room:6")), decisionAnswer], [["file 1", "playing"], 200]);
  subtitleSelected = false;
  await at(20_000, []);
  files[A] = null;
  check("a title with one file is reported as it always was", await at(0, on(A, 5, "room:5")), ["playing"]);
  await at(20_000, []);
}

plex.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
