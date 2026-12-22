/**
 * How Stats for nerds judges each line: green, amber, red or blue, and the
 * words of its Sync line and of why a stream isn't Direct Play.
 */
import {
  RUN_OUT_SOON_S, bufferFalling, bufferHealth, framesHealth, framesMissing, modeHealth, playbackWhy, previewHealth, pushSample, sparkLines, speedHealth,
  stallsHealth, startSummary, subtitleHealth, syncSummary, type SyncInfo,
} from "../src/lib/statsHealth";
import { fileFps, type StreamNotes } from "../src/lib/streamNotes";
import type { StreamTrack } from "../src/lib/api";
import type { PreviewStatus } from "../src/lib/previewStatus";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

console.log("— playback —");
check("Direct Play green, Direct Stream amber, Transcode red", ["Direct Play", "Direct Stream", "Transcode", null].map(modeHealth), ["ok", "warn", "bad", "none"]);
const notes = (n: Partial<StreamNotes>): StreamNotes => ({
  video: "copy", reason: null, kbps: null, quality: null, audio: "copy", audioFrom: null, audioTo: null, audioKbps: null, audioReason: null, engine: "plex", ...n,
});
check("Direct Play needs no why", playbackWhy(notes({}), "Direct Play"), []);
check("a Direct Stream's why is its audio",
  playbackWhy(notes({ audio: "transcode", audioReason: "Unsupported codec (EAC3)" }), "Direct Stream"), [["Audio", "Unsupported codec (EAC3)"]]);
check("a Transcode gives every reason, video's first",
  playbackWhy(notes({ video: "transcode", reason: "38.7 Mbps over 25 Mbps server cap", audio: "transcode", audioReason: "Unsupported codec (DTS-HD MA)" }), "Transcode"),
  [["Video", "38.7 Mbps over 25 Mbps server cap"], ["Audio", "Unsupported codec (DTS-HD MA)"]]);
check("a transcode with its audio copied gives the one",
  playbackWhy(notes({ video: "transcode", reason: "Open-GOP keyframes" }), "Transcode"), [["Video", "Open-GOP keyframes"]]);
check("a server that said nothing of the audio says so",
  playbackWhy(notes({ audio: null }), "Direct Stream"), [["Audio", "Not reported by server"]]);
check("and one that said nothing at all", playbackWhy(null, "Transcode"), [["Reason", "Not reported by server"]]);

console.log("\n— buffer, speed, frames —");
check("buffer: over 30 s green, 10 to 30 amber, under 10 red",
  [bufferHealth(149), bufferHealth(30), bufferHealth(10), bufferHealth(9.9), bufferHealth(null)], ["ok", "warn", "warn", "bad", "none"]);
check("downloaded to the end is fine however little is left", bufferHealth(4, true), "ok");
check("speed: 1.5 times the stream green, 1 to 1.5 amber, under it red",
  [speedHealth(49e6, 10e6), speedHealth(15e6, 10e6), speedHealth(14e6, 10e6), speedHealth(10e6, 10e6), speedHealth(4e6, 8e6)], ["ok", "ok", "warn", "warn", "bad"]);
check("speed with nothing to compare to, or none measured", [speedHealth(20e6, null), speedHealth(null, 8e6)], ["info", "none"]);
// The buffer full: the player asks for what it plays, and the speed reads
// about what the stream needs — which is nothing wrong.
check("a full buffer holding: green, however close to the need the speed reads",
  [speedHealth(8.4e6, 8e6, { aheadS: 149, falling: false }), speedHealth(3e6, 8e6, { aheadS: 149, falling: false })], ["ok", "ok"]);
check("and downloaded to the end, green", speedHealth(2e6, 8e6, { aheadS: 5, toEnd: true, falling: true }), "ok");
// Struggling to get the buffer up after joining: amber, not green.
check("a short buffer filling only slowly: amber",
  [speedHealth(9e6, 8e6, { aheadS: 20, falling: false }), speedHealth(11e6, 8e6, { aheadS: 12, falling: false }), speedHealth(7e6, 8e6, { aheadS: 25, falling: false })],
  ["warn", "warn", "warn"]);
check("a short buffer and a connection well ahead of the stream: green, it fills",
  [speedHealth(13e6, 8e6, { aheadS: 6, falling: false }), speedHealth(20e6, 8e6, { aheadS: 15, falling: true })], ["ok", "ok"]);
check("a full buffer going down: amber, there's plenty left",
  [speedHealth(5e6, 8e6, { aheadS: 140, falling: true }), speedHealth(1e6, 8e6, { aheadS: 60, falling: true })], ["warn", "warn"]);
check("nearly gone with the connection behind the stream: red",
  [speedHealth(5e6, 8e6, { aheadS: 6, falling: false }), speedHealth(7.9e6, 8e6, { aheadS: 9.9, falling: true })], ["bad", "bad"]);
check("nearly gone but keeping up: amber", speedHealth(9e6, 8e6, { aheadS: 6, falling: false }), "warn");
check("going down fast enough to be gone in under twenty seconds: red",
  [speedHealth(2e6, 8e6, { aheadS: 14, falling: true }), speedHealth(6e6, 8e6, { aheadS: 14, falling: true })], ["bad", "warn"]);
check("which is RUN_OUT_SOON_S", RUN_OUT_SOON_S, 20);
check("falling: down three seconds or more over the last ten",
  [bufferFalling([60, 58, 57, 56]), bufferFalling([60, 59.5, 59, 58]), bufferFalling([30, 40, 50]), bufferFalling([null, 20, null, 15])],
  [true, false, false, true]);
check("frames: none dropped at the usual rate is green", framesHealth({ shown: 240, dropped: 0 }, 24, 24), "ok");
check("a few dropped is amber", framesHealth({ shown: 240, dropped: 2 }, 24, 24), "warn");
check("two in a hundred is red", framesHealth({ shown: 200, dropped: 5 }, 23.5, 24), "bad");
check("well under the usual rate is red, drops or not", framesHealth({ shown: 150, dropped: 0 }, 15, 24), "bad");
check("a 60 fps film at 60 is green", framesHealth({ shown: 600, dropped: 0 }, 59.9, 60), "ok");
check("frames the browser never had whole: 1200 due, 1001 counted, none of them dropped", framesMissing(1200, 1001), 199);
check("  a handful short is the count's own jitter", [framesMissing(240, 236), framesMissing(2400, 2380), framesMissing(100, 103)], [0, 0, 0]);
check("the file's own rate, from its description", [fileFps("HEVC Main 10 · HDR10 · 3840×2160 · 23.976 fps"), fileFps("H.264 · 1920×1080"), fileFps(null)], [23.976, null, null]);
check("paused, nothing to judge", framesHealth({ shown: 0, dropped: 0 }, null, 24), "none");

console.log("\n— sync —");
const sync = (s: Partial<SyncInfo>): SyncInfo => ({
  role: "viewer", driftS: 0.05, rate: 1, waitingForRoom: false, roomPlaying: true, stalls: { count: 0, totalMs: 0 }, ...s,
});
check("the host sets the clock", syncSummary(sync({ role: "host", driftS: null })), { text: "Host (room clock)", health: "ok" });
check("a viewer in step", syncSummary(sync({})), { text: "+0.05 s vs room", health: "ok" });
check("behind, and being sped up", syncSummary(sync({ driftS: -2.4, rate: 1.05 })), { text: "−2.40 s vs room · catching up 1.05×", health: "bad" });
check("a little ahead, eased back", syncSummary(sync({ driftS: 0.8, rate: 0.95 })), { text: "+0.80 s vs room · slowing 0.95×", health: "warn" });
check("waiting ahead of the room on purpose", syncSummary(sync({ driftS: 6, waitingForRoom: true })), { text: "+6.00 s · waiting for room", health: "info" });
check("the room paused", syncSummary(sync({ driftS: 0, roomPlaying: false })), { text: "+0.00 s · room paused", health: "ok" });
check("the room on another title", syncSummary(sync({ driftS: null })), { text: "Room on another title", health: "none" });
check("no room", syncSummary(null), { text: "—", health: "none" });
check("stalls: none green, under 2 s in all amber, more red",
  [stallsHealth({ count: 0, totalMs: 0 }), stallsHealth({ count: 1, totalMs: 400 }), stallsHealth({ count: 4, totalMs: 11200 })], ["ok", "warn", "bad"]);

console.log("\n— subtitles and thumbnails —");
const track = { id: 7, title: "English (SRT)", codec: "srt", channels: null, language: "English", languageCode: "eng", selected: false, external: true } as StreamTrack;
const status = (state: "loading" | "reading" | "complete" | "failed", id = 7) => ({ streamId: id, state, lines: 0, covered: null, startedAt: 0, firstLinesMs: null, completeMs: null });
check("off, switching, burned in",
  [subtitleHealth("off", null, null, false), subtitleHealth("switching", track, null, false), subtitleHealth("burned", track, null, false)], ["none", "info", "warn"]);
check("drawn: loading and reading blue, loaded green, failed red",
  [subtitleHealth("drawn", track, status("loading"), false), subtitleHealth("drawn", track, status("reading"), false),
   subtitleHealth("drawn", track, status("complete"), false), subtitleHealth("drawn", track, status("failed"), false),
   subtitleHealth("drawn", track, status("complete"), true)], ["info", "info", "ok", "bad", "bad"]);
check("the last subtitle's status isn't this one's: still coming", subtitleHealth("drawn", track, status("complete", 8), false), "info");
const preview = (state: PreviewStatus["state"]): PreviewStatus => ({ partId: 1, state, transport: "progressive-v2", frames: 100, ready: 50, bytes: 0, passes: [], waitingPass: null, waitingForBufferS: null, waitingForOthers: false, waitingUntilS: null, pictureAt: null });
check("thumbnails by state",
  (["complete", "waiting", "downloading", "incomplete", "unavailable", "unreadable", "failed"] as const).map((s) => previewHealth(preview(s), true)),
  ["ok", "info", "info", "warn", "warn", "warn", "bad"]);
check("none for the file, or not asked for yet", [previewHealth(null, false), previewHealth(null, true)], ["none", "none"]);

console.log("\n— graphs —");
const kept: number[] = [];
for (let i = 0; i < 70; i++) pushSample(kept, i, 60);
check("a minute of samples kept, the newest", [kept.length, kept[0], kept[59]], [60, 10, 69]);
check("a gap splits the line, the newest at the right edge",
  sparkLines([10, 20, null, 30], 40, 300, 23, 4), ["0.0,17.0 100.0,12.0", "300.0,7.0"]);
check("nothing to draw, no line", sparkLines([null, null], 10, 300, 20), []);

console.log("— start —");
check("no stream yet", startSummary(null), null);
check("still starting", startSummary({ tookS: null, stops: 0, stoppedS: 0, watching: false }), { text: "Starting…", health: "info" });
check("quick, its first seconds going on", startSummary({ tookS: 2.34, stops: 0, stoppedS: 0, watching: true }),
  { text: "2.3 s · no stops so far", health: "ok" });
check("slow, no stops after", startSummary({ tookS: 9.1, stops: 0, stoppedS: 0, watching: false }),
  { text: "9.1 s · no stops in its first 20 s", health: "warn" });
check("quick, then a short stop", startSummary({ tookS: 1.8, stops: 1, stoppedS: 0.6, watching: true }),
  { text: "1.8 s · stopped 1× in its first 20 s (0.6 s)", health: "warn" });
check("quick, then stopped twice", startSummary({ tookS: 1.8, stops: 2, stoppedS: 3.42, watching: false }),
  { text: "1.8 s · stopped 2× in its first 20 s (3.4 s)", health: "bad" });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
