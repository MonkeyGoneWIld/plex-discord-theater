/**
 * What becomes of a stream when something goes wrong with it (the audit of 23
 * December): stopped while Plex is still starting it, left by a player that
 * went, a segment broken off on its way, a subtitle that couldn't be written
 * out, a title Plex once stopped answering for — and whose token is where.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stream-upkeep-"));
process.env.THUMB_CACHE_DIR = dir;
process.env.PLEX_TOKEN = "test-token";
process.env.LOG_TO_FILE = "0";
process.env.DIRECT_STREAM = "0";
process.env.FFMPEG_PATH = path.join(dir, "no-ffmpeg-here");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Transcodes Plex has running, by its own key; `stop` goes by that key alone, as Plex's does. */
const running = new Set<string>();
const stops: Array<[string, number]> = [];
let decisionMs = 0;
let brokenSegment = false;
let subtitleFails = false;
const plex = http.createServer(async (req, res) => {
  const url = new URL(req.url!, "http://plex");
  const send = (body: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ MediaContainer: body })); };
  const film = /^\/library\/metadata\/(\d+)$/.exec(url.pathname)?.[1];
  if (film) {
    return send({ Metadata: [{ ratingKey: film, title: "Film", type: "movie", duration: 7_200_000,
      Media: [{ id: 1, width: 1920, height: 1080, videoCodec: "h264", audioCodec: "aac", bitrate: 8000,
        Part: [{ id: 1, file: "/movies/film.mkv", Stream: [{ id: 5, streamType: 3, codec: "ass", key: "/library/streams/5", index: 2 }] }] }] }] });
  }
  if (url.pathname.endsWith("/decision")) { await sleep(decisionMs); return send({ generalDecisionCode: 1000 }); }
  if (url.pathname.endsWith("/start.m3u8")) {
    const key = crypto.randomUUID();
    running.add(key);
    res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
    res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\nsession/${key}/base/index.m3u8\n`);
    return;
  }
  if (url.pathname.endsWith("/universal/stop")) {
    const key = url.searchParams.get("session") ?? "";
    const known = running.delete(key);
    stops.push([key, known ? 200 : 404]);
    res.writeHead(known ? 200 : 404).end();
    return;
  }
  if (url.pathname === "/transcode/sessions") return send({ TranscodeSession: [...running].map((k) => ({ key: `/transcode/sessions/${k}`, protocol: "hls" })) });
  if (url.pathname.endsWith("/index.m3u8")) {
    res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
    res.end("#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n00000.ts\n");
    return;
  }
  if (url.pathname.endsWith("/00400.ts") && brokenSegment) {
    res.writeHead(200, { "Content-Type": "video/MP2T", "Transfer-Encoding": "chunked" });
    res.write(Buffer.alloc(2000, 0x47));
    setTimeout(() => res.destroy(), 30);
    return;
  }
  if (url.pathname.endsWith("/00401.ts")) { res.writeHead(200, { "Content-Type": "video/MP2T", "Content-Length": "3760" }); res.end(Buffer.alloc(3760, 0x47)); return; }
  if (url.pathname === "/library/streams/5" && subtitleFails) { req.socket.destroy(); return; }
  res.writeHead(404).end();
});
await new Promise<void>((r) => plex.listen(0, "127.0.0.1", r));
process.env.PLEX_URL = `http://127.0.0.1:${(plex.address() as AddressInfo).port}`;

const { default: express } = await import("express");
const { answerFailures } = await import("../src/services/async-routes.js");
const routes = await import("../src/routes/plex.js");
const { withToken } = await import("../src/services/send-playlist.js");
routes.allowStartsWithoutRoom();
const app = express();
app.use("/api/plex", routes.default);
app.use(answerFailures);
const api = http.createServer(app);
await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/plex`;
const master = (session: string, query = "") => fetch(`${base}/hls/100/${session}/master.m3u8?mediaIndex=0${query}`);
const until = async (what: () => boolean) => { for (let i = 0; i < 100 && !what(); i++) await sleep(20); return what(); };

console.log("— stopped while Plex is still starting it —");
{
  decisionMs = 300;
  const session = crypto.randomUUID();
  const starting = master(session);
  await sleep(100);
  check("the stop is taken", (await fetch(`${base}/hls/session/${session}`, { method: "DELETE" })).status, 200);
  const res = await starting;
  await res.text();
  check("  the start says it failed", res.status, 502);
  check("  and Plex is told to stop it, by its own key", [await until(() => running.size === 0), stops.at(-1)?.[1]], [true, 200]);
  decisionMs = 0;
  const again = await master(session);
  await again.text();
  check("  the same session can be started after", [again.status, running.size], [200, 1]);
}

console.log("— started again under the same session —");
{
  const session = crypto.randomUUID();
  await (await master(session)).text();
  const first = [...running].at(-1)!;
  await (await master(session, "&offset=600")).text();
  check("the one before is stopped", [await until(() => !running.has(first)), running.has(first)], [true, false]);
}

console.log("— a player gone before a room had its stream —");
{
  const had = running.size;
  await routes.sweepStreamsForTests(Date.now() + 60_000);
  check("a minute on, it is left", running.size, had);
  await routes.sweepStreamsForTests(Date.now() + 5 * 60_000);
  check("  a few minutes with nobody asking: every one is taken down", [had > 0, running.size], [true, 0]);
}

console.log("— whose token is in a playlist —");
{
  const session = crypto.randomUUID();
  const starter = await (await master(session, "&token=the-starters")).text();
  const other = await (await master(session)).text();
  const own = await (await master(session, "&token=another-ones")).text();
  check("the starter's own has it", starter.includes("token=the-starters"), true);
  check("  nobody else is handed it", [other.includes("token="), own.includes("the-starters"), own.includes("token=another-ones")], [false, false, true]);
  check("  segments go by the address that carries one, the init segment in its tag too",
    withToken('#EXT-X-MAP:URI="/api/plex/hls/seg.mp4?p=init.mp4"\n/api/plex/hls/seg.mp4?p=1.m4s&n=5\n/api/plex/hls/seg?p=x&token=t', "me"),
    '#EXT-X-MAP:URI="/api/plex/hls/seg?p=init.mp4&token=me"\n/api/plex/hls/seg?p=1.m4s&n=5&token=me\n/api/plex/hls/seg?p=x&token=t');
}

console.log("— a segment broken off on its way from Plex —");
{
  const key = [...running].at(-1)!;
  const seg = (n: string) => fetch(`${base}/hls/seg.mp4?p=${encodeURIComponent(`/video/:/transcode/universal/session/${key}/base/${n}.ts`)}`);
  brokenSegment = true;
  check("is broken off for the player as well, not a short whole one", await seg("00400").then((r) => r.arrayBuffer()).then((b) => `whole, ${b.byteLength}`, () => "broken off"), "broken off");
  const good = await seg("00401");
  check("  a whole one says its size", [good.headers.get("content-length"), (await good.arrayBuffer()).byteLength], ["3760", 3760]);
}

console.log("— Plex away as a styled subtitle is asked for —");
{
  subtitleFails = true;
  const res = await fetch(`${base}/ass/5?ratingKey=100&mediaIndex=0`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
  check("answered, to be asked again", res?.status, 502);
}

console.log("— a subtitle's files the disk refuses once —");
{
  const { prepareBurn } = await import("../src/services/ffmpeg/burn-files.js");
  let broken = true;
  const o = { sub: { id: 9, streamType: 3, codec: "subrip" }, kind: "text", film: null, input: [], probed: null,
    storedText: () => { if (broken) throw new Error("ENOSPC: no space left on device"); return "1\n00:00:01,000 --> 00:00:02,000\nHello\n"; },
    indexText: async () => null, sidecarBytes: async () => null, startOf: async () => null } as unknown as Parameters<typeof prepareBurn>[1];
  const first = await prepareBurn("9-1:1", o).catch((err: unknown) => ({ threw: String(err) }));
  check("said, for the stream to be left to Plex", "ok" in first && first.ok === false && /ENOSPC/.test(first.why), true);
  broken = false;
  check("  and made the next time", (await prepareBurn("9-1:1", o).catch(() => ({ ok: "threw" }))).ok, true);
}

console.log("— a film's fonts, when ffmpeg can't be run —");
{
  const { fontsOfFilm } = await import("../src/services/ffmpeg/styled-subtitles.js");
  const probed = { streams: [{ codecType: "attachment", index: 3, mimetype: "font/ttf", filename: "Sign.ttf", codecName: "ttf" }] } as unknown as Parameters<typeof fontsOfFilm>[2];
  const got = await fontsOfFilm("film-1", ["-i", "film.mkv"], probed);
  const lists = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /films[\\/].*\.json$/.test(f));
  check("none, and that isn't kept as the film having none", [got, lists], [[], []]);
}

console.log("— ffmpeg failing on a title —");
{
  const { ffmpegRefused, startFfmpegRun } = await import("../src/services/ffmpeg/engine.js");
  const go = (ratingKey: string, firstTry: boolean) => startFfmpegRun({ sessionId: crypto.randomUUID(), ratingKey, codec: "h264", encode: true, offsetS: 0, args: [], firstTry });
  const tries = [await go("700", true), await go("700", true), await go("700", true)];
  check("the first of two ways, three starts running: the title isn't given up on", [tries.map((t) => t.ok), ffmpegRefused("700")], [[false, false, false], false]);
  await go("701", false);
  await go("701", false);
  check("  with no other way left, twice: it is", ffmpegRefused("701"), true);
}

api.close();
plex.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
