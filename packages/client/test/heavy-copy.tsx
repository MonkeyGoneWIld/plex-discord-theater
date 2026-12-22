// Does a copy heavier than the browser's buffer show every frame? Plays 40 s
// at 76 Mbps in the bot's pieces (heavy-copy.make.ts) and counts the frames
// the browser showed in each five seconds.
//   /test/heavy-copy.html?mode=old   by seconds, making room once refused, as to v2.4.0
//   /test/heavy-copy.html?mode=new   by what fits (lib/browserBuffer)
//
// "old" stands for the player as it was: hls.js held to 120 s, and to three
// quarters of what it had ahead once the browser refused a piece, until the
// next one was in. Its piece guard is the one here, so what v2.4.0 showed of
// Dune takes the guard from before heldAlready as well.
import Hls from "hls.js";
import { safeBackCutS } from "../src/lib/bufferTrim";
import { guardPieceLoads, keyframeGroups } from "../src/lib/keyframeGroups";
import { keepWithinBuffer } from "../src/lib/browserBuffer";
import { segmentBytesOf } from "../src/lib/segmentParts";

const mode = new URLSearchParams(location.search).get("mode") ?? "old";
const v = document.getElementById("v") as HTMLVideoElement;
const out = document.getElementById("out")!;
const lines: string[] = [];
const say = (s: string) => { lines.push(s); out.textContent = lines.join("\n"); };
const result: Record<string, unknown> = { mode };
(window as unknown as { result: typeof result }).result = result;

const hls = new Hls({ maxBufferLength: 120, maxMaxBufferLength: 120, maxBufferSize: 320e6, backBufferLength: Infinity, frontBufferFlushThreshold: 120, maxBufferHole: 0.5 });
let reloads = 0;
/** What hls.js made of each piece when it asked for one on its own, and its own last. */
const reloaded = (asked: { sn: number | string; url: string }, instead: { url: string }) => {
  reloads++;
  const sc = (hls as unknown as { streamController: { fragPrevious: { url: string } | null; fragmentTracker: { getState(f: unknown): string } } }).streamController;
  log.push(`${v.currentTime.toFixed(1)} asked ${nameOf(asked)} (${sc.fragmentTracker.getState(asked)}), so ${nameOf(instead)}; hls's last ${nameOf(sc.fragPrevious ?? undefined)}; held ${held()}`);
};
let refusals = 0;
let stops = 0;
const frags = () => (hls.levels[hls.currentLevel] ?? hls.levels[0])?.details?.fragments ?? null;
// Every piece loaded in another's place: one still held, asked for again, is
// passed over (keyframeGroups heldAlready); anything else is a group loaded over.
guardPieceLoads(hls, (asked, instead) => { if (Number(instead.sn) < Number(asked.sn)) reloaded(asked, instead); });
hls.on(Hls.Events.ERROR, (_e, d) => { if (d.details === Hls.ErrorDetails.BUFFER_FULL_ERROR) refusals++; });
// The order things happened in, by piece: loads, refusals, and what hls.js took for buffered.
const log: string[] = [];
(window as unknown as { log: string[] }).log = log;
const nameOf = (f: { url?: string } | undefined) => /(\d+[a-z]*)\.m4s/.exec(f?.url ?? "")?.[1] ?? "?";
const held = () => [...Array(v.buffered.length)].map((_, i) => `${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`).join(" ");
hls.on(Hls.Events.FRAG_LOADING, (_e, d) => log.push(`${v.currentTime.toFixed(1)} load ${nameOf(d.frag)} [${d.frag.start.toFixed(2)}-${(d.frag.start + d.frag.duration).toFixed(2)}] held ${held()}`));
hls.on(Hls.Events.FRAG_BUFFERED, (_e, d) => log.push(`${v.currentTime.toFixed(1)} buffered ${nameOf(d.frag)} held ${held()}`));
hls.on(Hls.Events.ERROR, (_e, d) => log.push(`${v.currentTime.toFixed(1)} ${d.details} ${nameOf(d.frag)}`));
v.addEventListener("waiting", () => { stops++; });

const cut = (wantS: number) => {
  const behind = safeBackCutS(keyframeGroups(frags()), v.currentTime, wantS);
  if (behind !== null && v.buffered.length > 0 && v.buffered.start(0) < behind - 0.5) {
    hls.trigger(Hls.Events.BUFFER_FLUSHING, { startOffset: 0, endOffset: behind, type: null });
  }
};
if (mode === "old") {
  let squeezed = false;
  const hold = (s: number) => { hls.config.maxBufferLength = s; hls.config.maxMaxBufferLength = s; };
  hls.on(Hls.Events.ERROR, (_e, d) => {
    if (d.details !== Hls.ErrorDetails.BUFFER_FULL_ERROR) return;
    const ahead = v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0;
    cut(v.currentTime - (ahead >= 30 ? 5 : 1));
    squeezed = true;
    hold(Math.max(5, Math.floor(ahead * 0.75)));
  });
  hls.on(Hls.Events.FRAG_BUFFERED, () => { if (squeezed) { squeezed = false; hold(120); } });
  setInterval(() => cut(v.currentTime - 5), 10_000);
} else {
  keepWithinBuffer(hls, () => v, { fragments: frags, bytesOf: segmentBytesOf, backS: () => 5, mostS: 120 });
}

hls.loadSource("/test/.heavy-stream/index.m3u8");
hls.attachMedia(v);
hls.once(Hls.Events.MANIFEST_PARSED, () => { v.currentTime = 1; });
// Paused until the buffer has filled, as Dune's was.
setTimeout(() => {
  void v.play();
  const shown: number[] = [];
  let last = v.getVideoPlaybackQuality();
  let lastS = v.currentTime;
  const id = setInterval(() => {
    const q = v.getVideoPlaybackQuality();
    const played = v.currentTime - lastS;
    shown.push(q.totalVideoFrames - q.droppedVideoFrames - (last.totalVideoFrames - last.droppedVideoFrames));
    say(`${v.currentTime.toFixed(1)}: ${shown[shown.length - 1]} frames shown of ${Math.round(played * 24000 / 1001)}, ${q.droppedVideoFrames - last.droppedVideoFrames} dropped, buffered ${[...Array(v.buffered.length)].map((_, i) => `${v.buffered.start(i).toFixed(1)}-${v.buffered.end(i).toFixed(1)}`).join(" ")}`);
    last = q;
    lastS = v.currentTime;
    if (v.currentTime < 40 && shown.length < 11) return;
    clearInterval(id);
    v.pause();
    Object.assign(result, { shown, reloads, refusals, stops, endS: Number(v.currentTime.toFixed(1)), done: true });
    say(JSON.stringify(result));
  }, 5_000);
}, 8_000);
