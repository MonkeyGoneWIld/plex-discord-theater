// One player in the sync-room fixture — see sync-room.tsx. The real Player
// over real hls.js and the real segment loader, in the real room: useSync against
// the real sync server that sync-room-server.ts runs. ?user=u-host is the host.
import React from "react";
import { createRoot } from "react-dom/client";
import { Player } from "../src/components/Player";
import { useSync } from "../src/hooks/useSync";
import { setSessionToken, type PlexItem } from "../src/lib/api";
import { prefetchPreviewStart } from "../src/lib/previewPrefetch";

const user = new URLSearchParams(location.search).get("user") ?? "u-viewer";
/** Which run of the checks this frame belongs to: a frame being replaced can still report. */
const gen = new URLSearchParams(location.search).get("gen");
const isHost = user === "u-host";
/**
 * ?clock=<ms>: this player's clock that far off the room's, as a viewer's
 * computer can be (Date.now; what it reports to the runner keeps true time).
 */
const realNow = Date.now.bind(Date);
let clockOffMs = Number(new URLSearchParams(location.search).get("clock")) || 0;
Date.now = () => realNow() + clockOffMs;
/**
 * ?clockSteps=<s>:<ms>[,<s>:<ms>…]: this player's clock set that much on (or
 * back) that far into the page's life, as a time service sets one: Windows
 * set the test PC's 1.0 to 1.3 s on every hour and a half or two on 15
 * December.
 */
for (const step of new URLSearchParams(location.search).get("clockSteps")?.split(",") ?? []) {
  const [atS, ms] = step.split(":").map(Number);
  if (!(atS > 0) || !ms) continue;
  setTimeout(() => {
    clockOffMs += ms;
    console.log("[Fixture] the clock set", { ms });
  }, atS * 1000);
}
/**
 * ?net=<ms>,<jitter ms>[,<spike every s>,<spike ms>]: this player's room
 * messages each way that much later, as across the world — the one-way delay,
 * up to the jitter more, and now and then a spike holding everything behind it
 * as a congested route does. In order, as the connection keeps them. Its
 * downloads' own distance is the server's (/api/test/flow latencyMs).
 */
const netParts = new URLSearchParams(location.search).get("net")?.split(",").map(Number);
if (netParts) {
  const [delayMs = 0, jitterMs = 0, spikeEveryS = 0, spikeMs = 0] = netParts;
  const lane = (way: string) => {
    let last = 0;
    let nextSpike = spikeEveryS > 0 ? realNow() + spikeEveryS * 1000 * (0.5 + Math.random()) : Infinity;
    return () => {
      const now = realNow();
      let at = now + delayMs + Math.random() * jitterMs;
      if (now >= nextSpike) {
        at += spikeMs;
        nextSpike = now + spikeEveryS * 1000 * (0.5 + Math.random());
        console.log("[Fixture] a spike on the room's messages", { way, ms: spikeMs });
      }
      at = Math.max(at, last);
      last = at;
      return at - now;
    };
  };
  const Native = window.WebSocket;
  class FarSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const out = lane("out");
      const back = lane("in");
      /**
       * One queue a way, gone through in order from one timer: a timer each
       * could fire a millisecond out of turn, rounded, when a spike had them
       * all due at once, and a heartbeat from before the host's rewind came
       * after it (16 December, "Viewers far away"). A connection doesn't.
       */
      const inOrder = () => {
        const queue: Array<{ at: number; run: () => void }> = [];
        let timer: number | null = null;
        const pump = () => {
          timer = null;
          const now = realNow();
          while (queue.length && queue[0].at <= now) queue.shift()!.run();
          if (queue.length) timer = window.setTimeout(pump, Math.max(0, queue[0].at - realNow()));
        };
        return (inMs: number, run: () => void) => {
          queue.push({ at: realNow() + inMs, run });
          if (timer === null) timer = window.setTimeout(pump, Math.max(0, queue[0].at - realNow()));
        };
      };
      const outQueue = inOrder();
      const inQueue = inOrder();
      const send = Native.prototype.send;
      this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
        outQueue(out(), () => { if (this.readyState === Native.OPEN) send.call(this, data); });
      };
      this.addEventListener("message", (e: MessageEvent) => {
        if ((e as MessageEvent & { far?: boolean }).far) return;
        e.stopImmediatePropagation();
        inQueue(back(), () => {
          const later = new MessageEvent("message", { data: e.data, origin: e.origin });
          (later as MessageEvent & { far?: boolean }).far = true;
          this.dispatchEvent(later);
        });
      });
    }
  }
  window.WebSocket = FarSocket as typeof WebSocket;
}
/** Where the host's player resumes the film from, if anywhere. */
const resume = Number(new URLSearchParams(location.search).get("resume")) || undefined;
const titled = (ratingKey: string): PlexItem =>
  ({ ratingKey, title: `Sync Test ${ratingKey}`, type: "movie", thumb: null, duration: 120_000 }) as PlexItem;
const firstItem = titled("4242");
/** This page is a reload of one that was playing — see the runner's pop-out checks. */
const poppedOut = (() => {
  try {
    return sessionStorage.getItem("pdt:test:poppedOut") === "1";
  } catch {
    return false;
  }
})();
/**
 * ?titlePage=<ms>: this player has been on the first title's page — fetching
 * the start of its preview frames there, as MovieDetail does for everyone —
 * and the host stays on it that long before pressing Play.
 */
const titlePageMs = new URLSearchParams(location.search).has("titlePage")
  ? Number(new URLSearchParams(location.search).get("titlePage")) || 0 : null;
/** ?followRole: this player's role is the room's, as the app has it — handed
 *  the host, or handing it over — rather than fixed by which player it is. */
const followRole = new URLSearchParams(location.search).has("followRole");
/** ?newcomer: nothing kept of how fast this player's segments came, as for
 *  somebody joining for the first time in a while (lib/roomWait
 *  recentSegmentMs). Before the player reads it. */
if (new URLSearchParams(location.search).has("newcomer")) {
  try {
    localStorage.removeItem("pdt:lastSegmentMs");
  } catch {
    // Nothing kept to begin with.
  }
}
/**
 * Each run's players start as devices whose seeks nothing is known of (lib/
 * roomWait recentSeeksMs): the seeks one check's players made are no guide to
 * the next's. A joiner on a fast connection landed on the keyframe past the
 * room and waited a second and a half for it, going by two seeks of 3.2 and
 * 2.2 s that a slow check before it had made (11 December). Kept through a
 * reload within a run, as a device keeps them. The same for the quality it sat
 * at: the last run's 4 Mbps came back to the next (16 December).
 */
{
  const gen = new URLSearchParams(location.search).get("gen");
  try {
    if (gen !== null && sessionStorage.getItem("pdt:test:gen") !== gen) {
      localStorage.removeItem("pdt:seekMs");
      localStorage.removeItem("pdt:seekCosts");
      // Nor the quality the last run's player was sitting at (lib/quality).
      localStorage.removeItem("pdt:sittingQuality");
      sessionStorage.setItem("pdt:test:gen", gen);
    }
  } catch {
    // Storage unavailable: nothing kept either.
  }
}

// Muted for good, so the browser lets it play without anyone clicking in this
// frame — and keeps letting it: un-muting a video that started muted without
// a click pauses it, and the player restores its saved volume as it starts.
// ?whisper plays it unmuted at a whisper instead, where the browser allows
// that: a muted video in a page nobody can see is paused a few seconds in.
const whisper = new URLSearchParams(location.search).has("whisper");
// ?engineMiB=: the segment loader's memory, smaller, so a short film fills it.
if (new URLSearchParams(location.search).has("engineMiB")) {
  (globalThis as { __pdtEngineMiB?: number }).__pdtEngineMiB = Number(new URLSearchParams(location.search).get("engineMiB"));
}
// ?heldMs=: what the segment loader holds handed over that much later, as a
// heavy picture's decode from its keyframe takes — 0.46 s for a rewind in 4K
// in Discord on 12 December (lib/segmentLoader).
// ?quiet: the film's sound taken as quiet throughout, so a speed nudge
// (lib/quietSound) plays whenever it is wanted — the fixture's tone never is.
if (new URLSearchParams(location.search).has("quiet")) (globalThis as { __pdtQuiet?: boolean }).__pdtQuiet = true;
if (new URLSearchParams(location.search).has("heldMs")) {
  (globalThis as { __pdtHeldMs?: number }).__pdtHeldMs = Number(new URLSearchParams(location.search).get("heldMs"));
}
// ?timerFrames: frame callbacks on a timer. A browser that isn't drawing the
// page — its window behind another — runs none, and the subtitle layer times
// its lines by them; the checks read the page's text, which this keeps true.
if (new URLSearchParams(location.search).has("timerFrames")) {
  window.requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16) as unknown as number;
  window.cancelAnimationFrame = (id: number) => window.clearTimeout(id);
}
const mutedProp = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted")!;
const volumeProp = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume")!;
Object.defineProperty(HTMLMediaElement.prototype, "muted", {
  configurable: true,
  get(this: HTMLMediaElement) { return mutedProp.get!.call(this); },
  set(this: HTMLMediaElement) { mutedProp.set!.call(this, !whisper); },
});
if (whisper) {
  Object.defineProperty(HTMLMediaElement.prototype, "volume", {
    configurable: true,
    get(this: HTMLMediaElement) { return volumeProp.get!.call(this); },
    set(this: HTMLMediaElement) { volumeProp.set!.call(this, 0.001); },
  });
}
const play = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
  this.muted = true;
  if (whisper) this.volume = 0.001;
  return play.call(this);
};

// ?hdrScreen: a screen showing HDR, which fixture.leaveHdr switches to SDR as
// Windows does when its HDR is switched off mid-film — the query the player
// and the room's caps read (lib/codecs hdrScreenQuery), told of the change.
const hdrScreen = new URLSearchParams(location.search).has("hdrScreen")
  ? Object.assign(new EventTarget(), { matches: true, media: "(dynamic-range: high)", onchange: null })
  : null;
if (hdrScreen) {
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query: string) =>
    query === "(dynamic-range: high)" ? hdrScreen as unknown as MediaQueryList : matchMedia(query);
}

// Looked at, as two people's players are, even when the browser running the
// checks is in the background: the room doesn't wait for a player nobody is
// looking at.
Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => false });
Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => "visible" });

// This player's own account of itself, for the runner to read.
const events: Array<{ t: number; tag: string; msg: string; data: Record<string, unknown> }> = [];
for (const level of ["log", "warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    const m = typeof args[0] === "string" ? args[0].match(/^\[([\w ]+)\] (.*)$/) : null;
    if (m) events.push({ t: realNow(), tag: m[1], msg: m[2], data: (args[1] ?? {}) as Record<string, unknown> });
    original(...args);
  };
}
// Who pauses the picture, when something does: the player logs its own
// reasons, and a pause with none is either the browser or a bug.
const pauseFn = HTMLMediaElement.prototype.pause;
HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
  events.push({ t: realNow(), tag: "Fixture", msg: "pause() called", data: { stack: new Error().stack?.split("\n").slice(2, 6).join(" | ") } });
  return pauseFn.call(this);
};
// Every request for a segment of the test stream, part by part: when it was
// asked for, and when it came in or was called off — what the player asked
// for, which the server's own list can't tell apart from what it got.
const fetchFn = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const seg = /\/api\/test\/stream\/(seg\d+)\.ts/.exec(url)?.[1];
  if (!seg) return fetchFn(input, init);
  const part = /[?&]part=(\d+)&parts=(\d+)/.exec(url);
  const data = { seg, part: part ? `${part[1]}/${part[2]}` : "whole" };
  const began = realNow();
  events.push({ t: began, tag: "Fetch", msg: "asked", data });
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  signal?.addEventListener("abort", () => events.push({ t: realNow(), tag: "Fetch", msg: "called off", data: { ...data, afterMs: realNow() - began } }), { once: true });
  return fetchFn(input, init);
}) as typeof window.fetch;
const fixture: Record<string, unknown> = { events, user, isHost };
(window as unknown as { fixture: typeof fixture }).fixture = fixture;
fixture.leaveHdr = () => {
  if (!hdrScreen) return;
  hdrScreen.matches = false;
  events.push({ t: realNow(), tag: "Fixture", msg: "the screen left HDR", data: {} });
  hdrScreen.dispatchEvent(new Event("change"));
};

// Each of the media source's buffers on its own — the element's `buffered` is
// only where they all overlap, so a picture with no sound reads as nothing.
const sourceBuffers: Array<{ mime: string; sb: SourceBuffer }> = [];
const addSourceBuffer = MediaSource.prototype.addSourceBuffer;
MediaSource.prototype.addSourceBuffer = function (this: MediaSource, mime: string) {
  const sb = addSourceBuffer.call(this, mime);
  sourceBuffers.push({ mime, sb });
  return sb;
};
fixture.sourceBuffers = sourceBuffers;
// Every append and removal, with what each buffer held after it.
const bufferOps: Array<Record<string, unknown>> = [];
fixture.bufferOps = bufferOps;
const rangesOf = (sb: SourceBuffer) => {
  try {
    return Array.from({ length: sb.buffered.length }, (_, i) => `${sb.buffered.start(i).toFixed(3)}-${sb.buffered.end(i).toFixed(3)}`).join(" ");
  } catch {
    return "removed";
  }
};
for (const op of ["appendBuffer", "remove"] as const) {
  const native = SourceBuffer.prototype[op] as (...args: unknown[]) => void;
  (SourceBuffer.prototype as unknown as Record<string, unknown>)[op] = function (this: SourceBuffer, ...args: unknown[]) {
    const mime = sourceBuffers.find((x) => x.sb === this)?.mime.split(";")[0] ?? "?";
    const entry: Record<string, unknown> = {
      op, mime, at: Number((document.querySelector("video")?.currentTime ?? 0).toFixed(3)),
      offset: this.timestampOffset, before: rangesOf(this),
      ...(op === "remove" ? { range: args.map((a) => Number(a).toFixed(3)).join("-") } : { bytes: (args[0] as ArrayBufferView | ArrayBuffer).byteLength }),
    };
    bufferOps.push(entry);
    this.addEventListener("updateend", () => { entry.after = rangesOf(this); }, { once: true });
    return native.apply(this, args);
  };
}
fixture.sourceBufferRanges = () => sourceBuffers.map(({ mime, sb }) => {
  const out: string[] = [];
  try {
    for (let i = 0; i < sb.buffered.length; i++) out.push(`${sb.buffered.start(i).toFixed(2)}-${sb.buffered.end(i).toFixed(2)}`);
  } catch {
    out.push("removed");
  }
  return `${mime.split(";")[0]} ${out.join(" ") || "empty"}`;
});

// Reported to the runner, which can't reach in: the two players are on
// different origins (two ports), as two people's are on
// different machines. On one origin they share the browser's six connections
// to it, and one player's held-back downloads queued the other's behind them.
let sent = 0;
setInterval(() => {
  const v = document.querySelector("video");
  const sync = fixture.sync as { hostWaiting?: boolean; isCoHost?: boolean; isHost?: boolean | null } | undefined;
  parent.postMessage({
    kind: "sample", user, gen, t: realNow(),
    pos: v?.currentTime ?? 0, paused: v?.paused ?? true, ready: v?.readyState ?? 0,
    waiting: !!sync?.hostWaiting, text: document.body.innerText, joined: !!fixture.joined,
    // While the room waits for the host: whether this viewer has enough in
    // hand itself to go on (Player's forHost), "" otherwise.
    own: (v as HTMLVideoElement | null)?.dataset.ownCushion ?? "",
    coHost: !!sync?.isCoHost, isHost: sync?.isHost === true,
    loading: document.querySelector("[data-loading-screen]")?.textContent ?? null,
    barPct: Number(document.querySelector("[data-progress-fill]")?.getAttribute("data-progress-fill") ?? NaN),
    // In true time, whatever this player's clock says (?clock), as each was taken.
    events: events.slice(sent),
  }, "*");
  sent = events.length;
}, 200);

// The runner can't reach into a player on another origin, so it asks: press
// these buttons, in order, as somebody would — the track menu's, say.
const buttonFor = (label: string) => {
  const all = [...document.querySelectorAll("button")];
  const text = (b: Element) => b.textContent?.trim() ?? "";
  return all.find((b) => b.title === label || text(b) === label) ?? all.find((b) => text(b).startsWith(label));
};
// A picture that stops with the buffer in front of it, as a decoder can: on
// 16 October one viewer's stuck three seconds into every episode, with ten
// seconds in hand. The element goes on saying it plays, short of picture, and
// goes on again once something seeks it — what got that one going.
window.addEventListener("message", (e: MessageEvent) => {
  if ((e.data as { kind?: string })?.kind !== "freeze") return;
  const v = document.querySelector("video");
  if (!v) return;
  const proto = HTMLMediaElement.prototype;
  const rate = Object.getOwnPropertyDescriptor(proto, "playbackRate")!;
  const time = Object.getOwnPropertyDescriptor(proto, "currentTime")!;
  const ready = Object.getOwnPropertyDescriptor(proto, "readyState")!;
  let wanted = rate.get!.call(v) as number;
  const own = v as unknown as Record<string, unknown>;
  const thaw = () => {
    delete own.readyState;
    delete own.playbackRate;
    delete own.currentTime;
    rate.set!.call(v, wanted);
    events.push({ t: realNow(), tag: "Fixture", msg: "picture going again", data: { posS: v.currentTime } });
  };
  rate.set!.call(v, 0);
  Object.defineProperty(v, "readyState", { configurable: true, get: () => Math.min(2, ready.get!.call(v) as number) });
  Object.defineProperty(v, "playbackRate", { configurable: true, get: () => wanted, set: (x: number) => { wanted = x; } });
  Object.defineProperty(v, "currentTime", {
    configurable: true,
    get: () => time.get!.call(v),
    set: (t: number) => { thaw(); time.set!.call(v, t); },
  });
  events.push({ t: realNow(), tag: "Fixture", msg: "picture frozen", data: { posS: v.currentTime } });
  v.dispatchEvent(new Event("waiting"));
});

// A picture put somewhere else in what it holds, by the runner: a player
// ahead of the room or behind it, as one ends up after a hiccup or a reload.
window.addEventListener("message", (e: MessageEvent) => {
  const m = e.data as { kind?: string; byS?: number };
  if (m?.kind !== "jump" || typeof m.byS !== "number") return;
  const v = document.querySelector("video");
  if (!v) return;
  events.push({ t: realNow(), tag: "Fixture", msg: "jumped", data: { byS: m.byS, fromS: v.currentTime } });
  v.currentTime += m.byS;
});
// Moved by a moment against the room with no seek of its own, which the
// player would land with the room: played a fifth faster or slower for it.
window.addEventListener("message", (e: MessageEvent) => {
  const m = e.data as { kind?: string; byS?: number };
  if (m?.kind !== "drift" || typeof m.byS !== "number") return;
  const v = document.querySelector("video");
  if (!v) return;
  events.push({ t: realNow(), tag: "Fixture", msg: "drifted", data: { byS: m.byS, fromS: v.currentTime } });
  v.playbackRate = m.byS > 0 ? 1.2 : 0.8;
  setTimeout(() => { v.playbackRate = 1; }, (Math.abs(m.byS) / 0.2) * 1000);
});

window.addEventListener("message", async (e: MessageEvent) => {
  const m = e.data as { kind?: string; press?: string[]; keys?: string[] };
  // Keys pressed in this player, its own shortcuts: from a runner on another
  // origin, which can't reach into this frame to press them itself.
  if (m?.kind === "keys" && m.keys) {
    for (const key of m.keys) window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    return;
  }
  if (m?.kind !== "press" || !m.press) return;
  for (const label of m.press) {
    let button: HTMLButtonElement | undefined;
    for (let i = 0; i < 50 && !(button = buttonFor(label)); i++) await new Promise((r) => setTimeout(r, 100));
    events.push({ t: realNow(), tag: "Fixture", msg: button ? "pressed" : "no such button", data: { label } });
    if (!button) return;
    button.click();
    await new Promise((r) => setTimeout(r, 200));
  }
});

const { token, instanceId } = await (await fetch(`/api/test/session?user=${user}`)).json() as { token: string; instanceId: string };
setSessionToken(token);
if (titlePageMs != null) prefetchPreviewStart(Number(firstItem.ratingKey));

function Room() {
  // A viewer joins with a click, as one does in Discord — and the browser
  // will only keep a picture playing in a frame someone has clicked in.
  // ?latejoin: not until told — someone joining a film already playing.
  const [joined, setJoined] = React.useState(isHost ||
    (new URLSearchParams(location.search).has("autojoin") && !new URLSearchParams(location.search).has("latejoin")));
  fixture.joined = joined;
  const { state, actions } = useSync({ instanceId, userId: user, username: isHost ? "Host" : "Viewer", enabled: joined });
  fixture.sync = state;
  fixture.actions = actions;
  // The host stopping the film and starting it again, as a new stream.
  const [stopped, setStopped] = React.useState(false);
  const [mount, setMount] = React.useState(0);
  fixture.newStream = () => {
    setStopped(true);
    actions.sendStop();
    setTimeout(() => { setStopped(false); setMount((n) => n + 1); }, 1500);
  };
  // The host starting another title from the player, as Next or the queue
  // does: the same player, handed another item.
  const [hostItem, setHostItem] = React.useState(firstItem);
  const [onTitlePage, setOnTitlePage] = React.useState(isHost && !!titlePageMs);
  React.useEffect(() => {
    if (!onTitlePage) return;
    const timer = setTimeout(() => setOnTitlePage(false), titlePageMs!);
    return () => clearTimeout(timer);
  }, [onTitlePage]);
  fixture.playTitle = (ratingKey: string) => setHostItem(titled(ratingKey));
  const roomItem = React.useMemo(() => (state.ratingKey ? titled(state.ratingKey) : null), [state.ratingKey]);
  if (!joined) {
    return (
      <button style={{ width: "100%", height: "100%", font: "600 24px system-ui", background: "#222", color: "#fff", border: 0 }}
        onClick={() => setJoined(true)}>Join</button>
    );
  }
  // A viewer opens the player when the room has something playing, and is
  // handed whatever the room moves on to, as the app does.
  // Reloaded the way Discord's pop-out reloads it: its role and its film come
  // from the room, as the app has them, not from which player this is.
  const fromRoom = poppedOut || followRole;
  const host = fromRoom ? state.isHost === true : isHost;
  if (fromRoom && state.isHost === null) return <p style={{ color: "#aaa" }}>{poppedOut ? "Back from a pop-out: joining…" : "Joining…"}</p>;
  if (!host && !roomItem) return <p style={{ color: "#aaa" }}>Viewer: waiting for the host to start…</p>;
  const item = host ? (fromRoom && roomItem ? roomItem : hostItem) : roomItem!;
  if (stopped) return <p style={{ color: "#aaa" }}>Host: stopped</p>;
  if (onTitlePage) return <p style={{ color: "#aaa" }}>Host: on the title's page</p>;
  return (
    <Player key={mount} item={item} isHost={host} selfUserId={user} subtitles={false}
      resumePosition={mount === 0 ? resume : undefined}
      sharePresenceDetails={false} onSharePresenceDetails={() => {}} onBack={() => {}}
      syncState={state} syncActions={actions} presentation={pipView ? "pip" : "full"} smallInDiscord={smallInDiscord} />
  );
}
// ?pip shows the player as the Activity's own PiP; ?small, as Discord shows the
// Activity in its own (Player's <video>).
const pipView = new URLSearchParams(location.search).has("pip");
const smallInDiscord = new URLSearchParams(location.search).has("small");
createRoot(document.getElementById("root")!).render(<Room />);
