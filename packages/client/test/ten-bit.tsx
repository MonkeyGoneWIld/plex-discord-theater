// DOM fixture for the question about 10-bit video (lib/tenBit). Run
//   node packages/client/test/media-errors-server.mjs
// and npm run dev -w packages/client, then open /test/ten-bit.html.
// This mounts the actual Player over real hls.js on an HEVC Main 10 stream,
// with the video element made to say it drops ?drop= in a hundred frames (20),
// and the browser made to say its GPU decodes 8 bits and not 10; ?gpu=1 has it
// decode both, where the viewer must not be asked. ?keep=1 leaves what the
// device remembers from the last run. What the room would be told is in
// window.fixture.said. Not in the production entry.
import { createRoot } from "react-dom/client";
import { Player } from "../src/components/Player";
import type { PlexItem } from "../src/lib/api";
import { TEN_BIT_EVENT, depthRecord } from "../src/lib/tenBit";
import { playerCaps } from "../src/lib/codecs";
import type { SyncActions, SyncState } from "../src/hooks/useSync";

const q = new URLSearchParams(location.search);
if (!q.has("keep")) for (const k of Object.keys(localStorage)) if (/^pdt:(ten-bit|bit-depth|codec-failed|hevc-failed)/.test(k)) localStorage.removeItem(k);

const STREAMS = "http://localhost:3999";
const open = XMLHttpRequest.prototype.open as (this: XMLHttpRequest, ...args: unknown[]) => void;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
  const m = String(url).match(/\/api\/plex\/hls\/([^/]+)\/[^/]+\/(.+)$/);
  open.call(this, method, m ? `${STREAMS}/${m[1]}/${m[2]}` : url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

const film: PlexItem = { ratingKey: "tenbit", title: "A 10-bit film", type: "movie", thumb: null, duration: 120_000 };
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  // Segments come by fetch (lib/segmentLoader).
  const seg = url.match(/\/api\/plex\/hls\/([^/]+)\/[^/]+\/(seg.+)$/) ?? url.match(/:3999\/(\w+)\/(seg.+)$/);
  if (seg) return realFetch(`${STREAMS}/${seg[1]}/${seg[2]}`, { signal: init?.signal });
  if (url.includes("/played-threshold")) return Response.json({ threshold: 0.9 });
  if (url.includes("/meta/")) return Response.json({ ...film, partId: null, markers: [], genres: [], versions: [], audioTracks: [], subtitleTracks: [] });
  if (url.includes("/siblings/")) return Response.json({ episode: false, prev: null, next: null });
  return Response.json({});
};

// A decoder that falls behind: `drop` in a hundred of the frames due.
const drop = Number(q.get("drop") ?? 20) / 100;
const real = HTMLVideoElement.prototype.getVideoPlaybackQuality;
HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
  const { totalVideoFrames, creationTime } = real.call(this);
  return { totalVideoFrames, droppedVideoFrames: Math.round(totalVideoFrames * drop), corruptedVideoFrames: 0, creationTime } as VideoPlaybackQuality;
};
const gpu = q.get("gpu") === "1";
navigator.mediaCapabilities.decodingInfo = (async (c: MediaDecodingConfiguration) => ({
  supported: true, smooth: true, powerEfficient: gpu || !/\.2\.4\./.test(c.video?.contentType ?? ""),
})) as typeof navigator.mediaCapabilities.decodingInfo;

const said: string[] = [];
const syncActions = new Proxy({}, { get: (_t, name) => (...args: unknown[]) => { said.push(`${String(name)} ${JSON.stringify(args)}`); } }) as unknown as SyncActions;
window.addEventListener(TEN_BIT_EVENT, () => { const { tenBit, hi10 } = playerCaps(); said.push(`caps ${JSON.stringify({ tenBit, hi10 })}`); });
(window as unknown as { fixture: unknown }).fixture = { said, record: depthRecord };
const state = { participants: [], queue: [], commandSeq: 0, stateSeq: 0, seekSeq: 0, connected: false } as unknown as SyncState;

createRoot(document.getElementById("root")!).render(
  <Player item={film} isHost selfUserId="self" subtitles={false}
    sharePresenceDetails={false} onSharePresenceDetails={() => {}} onBack={() => {}}
    syncState={state} syncActions={syncActions} presentation="full" />,
);

const startedAt = performance.now();
const results = document.getElementById("results")!;
let askedAfter = "";
setInterval(() => {
  const v = document.querySelector("video");
  const s = ((performance.now() - startedAt) / 1000).toFixed(0);
  if (!askedAfter && document.body.innerText.includes("not playing smoothly on this device")) askedAfter = s;
  results.textContent = askedAfter ? `asked after ${askedAfter} s` : `not asked in ${s} s (at ${v?.currentTime.toFixed(1) ?? "?"} s of the film)`;
}, 500);
