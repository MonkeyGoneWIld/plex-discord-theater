// A host and a viewer in one room, with the host's stream made to struggle.
//
//   npx tsx packages/client/test/sync-room-server.ts
//   npm run dev -w packages/client      → open /test/sync-room.html, Run
//
// Two real players (sync-player.tsx), each in its own frame like two people's
// Discord, in the real room the server runs — on different origins, as two
// people are on different machines (see sync-player.tsx). The host's
// connection is held to a little over the stream's own speed, so its buffer
// stays short; the viewer's is fast. Then the host's stream is held back — at
// the start, and in the middle, once for a moment it rides out on what it has
// in hand and once for long enough to stop it — which is what a struggling
// host looks like.
//
// What must hold, because the room is the host and starts together:
//   - the viewer and the host start at the same moment, whichever of them is
//     slower to get its first picture — up to ten seconds, after which the
//     room starts without the slow one;
//   - while the host's picture is stopped, the viewer's is too, and never gets
//     more than a moment ahead of it;
//   - the viewer is never sent back: nobody sees the same seconds twice;
//   - once the host goes on, they are back together within a few seconds;
//   - the loading screen says "Loading…" or "Buffering…" and nothing else —
//     or "Catching up to host · N s" while one waits ahead of the room, or
//     "Waiting for host…" while the viewer, its own picture in, waits for the
//     host's (11 December: "not once did it show that it was waiting for host").
//
// "Start-up" plays a copied film instead (see sync-room-server.ts), every
// download held to a speed as Discord's proxy holds them: its first segment,
// ~10 MB, comes in parts and is in within a few seconds.
//
// "Messages" goes through everything the two are told while a film plays —
// switches of tracks and quality, a skip, a pause, another title — each
// pressed in that player's own menus, and checks each is told what it should
// be and nothing else.
//
// Open the page as /test/sync-room.html?whisper when the browser running it
// is hidden: a muted video in a page nobody can see is paused a few seconds
// in, and ?whisper plays the players unmuted at a whisper instead.
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";

type Event = { t: number; tag: string; msg: string; data: Record<string, unknown> };
type Report = { user: string; t: number; pos: number; paused: boolean; ready: number; waiting: boolean; text: string; joined: boolean;
  /** What the loading screen says, when it is up. */
  loading: string | null;
  /** How far along the seek bar shows, percent. */
  barPct: number;
  /** The room's roles, as this player has them. */
  coHost?: boolean; isHost?: boolean;
  /** While the room waits for the host: "ready" when this viewer has enough in hand itself, "short" when not. */
  own?: string };
type Sample = { t: number; host: Report; viewer: Report };

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const api = (path: string) => fetch(path).then((r) => r.json());

// What each player last reported, and everything it has logged — the current
// frames only: a frame being replaced can still report for a moment.
const latest = new Map<string, Report>();
const events = new Map<string, Event[]>();
let currentGen = 0;
/** New frames for a run, and nothing kept from the last one's. */
const nextFrames = (n: number) => {
  currentGen = n + 1;
  latest.clear();
  events.clear();
  bothQuery = "";
  return currentGen;
};
/** New frames, with `query` for both players — see bothQuery. */
const nextFramesWith = (query: string) => (n: number) => {
  const gen = nextFrames(n);
  bothQuery = query;
  return gen;
};
window.addEventListener("message", (e: MessageEvent) => {
  const m = e.data as Report & { kind?: string; events?: Event[]; gen?: string | null };
  if (m?.kind !== "sample" || m.gen !== String(currentGen)) return;
  latest.set(m.user, m);
  events.set(m.user, [...(events.get(m.user) ?? []), ...(m.events ?? [])]);
});

// Over https://, through test/h2-front.mjs: HTTP/2, as Discord's proxy is.
const port = location.port;
// ?whisper on this page is passed on to the players — see sync-player.tsx.
const extra = new URLSearchParams(location.search).has("whisper") ? "&whisper" : "";
/** Anything more for the host's player — where it resumes from. */
let hostQuery = "";
/** And for both, for one run's frames — ?timerFrames, say: see sync-player.tsx. */
let bothQuery = "";
/** And for the viewer's. */
let viewerQuery = "";
const src = (gen: number) => ({
  viewer: `${location.protocol}//localhost:${Number(port) + 1}/test/sync-player.html?user=u-viewer&autojoin${extra}${viewerQuery}${bothQuery}&gen=${gen}`,
  host: `${location.protocol}//localhost:${port}/test/sync-player.html?user=u-host${extra}${hostQuery}${bothQuery}&gen=${gen}`,
});

function Runner() {
  const [frames, setFrames] = useState(0);
  // The host starts only once the viewer has joined — clicked Join in its
  // frame, which is someone else's to do (see sync-player.tsx).
  const [hostOn, setHostOn] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  /** More viewers' players, by address — see runFarAway. */
  const [moreViewers, setMoreViewers] = useState<string[]>([]);

  async function waitFor<T>(get: () => T | null | undefined | false, ms: number, what: string): Promise<T> {
    for (const end = Date.now() + ms; Date.now() < end; await pause(100)) {
      const v = get();
      if (v) return v as T;
    }
    throw new Error(`timed out waiting for ${what}`);
  }
  const firstPlay = (user: string) => events.get(user)?.find((e) => e.tag === "Video" && e.msg === "playing")?.t;
  const hostFrame = useRef<HTMLIFrameElement>(null);
  const viewerFrame = useRef<HTMLIFrameElement>(null);
  /** The host's player, on this page's own origin: its fixture, to drive it. */
  const hostFixture = () => (hostFrame.current?.contentWindow as unknown as {
    fixture?: { newStream?: () => void; actions?: { sendSetCoHost: (id: string, v: boolean) => void; sendPromoteHost: (id: string) => void } };
  } | null)?.fixture;
  /** Every report of both players, every 100ms, until stopped. */
  /**
   * After a skip of the host's the room waits for the host's picture there,
   * everybody starting from it together (16 December: run from the skip, the
   * room's clock was ahead of the host's picture by as long as it took). How
   * long the two were held from the skip before both moved, ms, and how many
   * samples either was stopped after that.
   */
  const heldThenStopped = (x: Sample[]) => {
    const moving = (y: Sample) => !y.host.paused && !y.viewer.paused && !y.host.waiting && !y.viewer.waiting;
    // From the first sample either is held in: the ones before are from
    // before the skip reached them, still playing where they were.
    const heldAt = x.findIndex((y) => !moving(y));
    if (heldAt < 0) return { heldMs: 0, stopped: 0 };
    const after = x.slice(heldAt).findIndex(moving);
    if (after < 0) return { heldMs: (x.length - heldAt) * 100, stopped: 0 };
    return { heldMs: after * 100, stopped: x.slice(heldAt + after).filter((y) => !moving(y)).length };
  };
  /** The most a skip to somewhere both have holds them: the host's seek and a round trip or two. */
  const SKIP_HOLD_MAX_MS = 700;
  /**
   * And on top of that, what the room's start was put off for the watching
   * players' usual time to find their picture after a skip, as the server says
   * it (its startAllowance, up to 400 ms; the user's choice on 17 December):
   * the most of it among the starts since `since`.
   */
  const findAllowedMs = async (since: number): Promise<number> =>
    Math.max(0, ...(await api(`/api/test/starts?since=${since}`) as Array<{ forFindMs: number }>).map((x) => x.forFindMs));
  const sampleBoth = () => {
    const samples: Sample[] = [];
    const id = window.setInterval(() => {
      const host = latest.get("u-host");
      const viewer = latest.get("u-viewer");
      if (host && viewer) samples.push({ t: Date.now(), host, viewer });
    }, 100);
    return { samples, stop: () => window.clearInterval(id) };
  };
  /** A key pressed in the host's player — its own shortcuts. */
  const hostKey = (key: string) => {
    const win = hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
    win?.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }));
  };
  /** A key pressed in the viewer's player: a co-host's, its skips and pauses.
   *  Said to it, on another origin (sync-player's "keys"). */
  const viewerKey = (key: string) => {
    viewerFrame.current?.contentWindow?.postMessage({ kind: "keys", keys: [key] }, "*");
  };

  /**
   * The host skipping and pausing, through its own shortcuts: the room follows
   * a deliberate seek in either direction — a rewind is the one time anyone
   * is sent back — and a pause and resume.
   */
  async function runSeeks() {
    setRunning(true);
    const out: string[] = ["— the host seeking and pausing —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    latest.clear();
    events.clear();
    const together = (what: string, within = 1.5) => {
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      const apart = Math.abs(v.pos - h.pos);
      say(`${apart < within ? "PASS" : "FAIL"} ${what} (${apart.toFixed(2)}s apart, host at ${h.pos.toFixed(1)}s)`);
      return h.pos;
    };
    try {
      await api("/api/test/reset");
      setHostOn(false);
      setFrames(nextFrames);
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      setHostOn(true);
      await waitFor(() => firstPlay("u-host") && firstPlay("u-viewer"), 45_000, "both to start");
      await pause(6_000);

      const before = latest.get("u-host")!.pos;
      for (let i = 0; i < 3; i++) hostKey("ArrowRight");
      await waitFor(() => latest.get("u-host")!.pos > before + 25 && !latest.get("u-host")!.paused, 15_000, "the host's skip forward");
      await pause(4_000);
      const ahead = together("the viewer follows a skip forward");

      for (let i = 0; i < 2; i++) hostKey("ArrowLeft");
      await waitFor(() => latest.get("u-host")!.pos < ahead - 10, 15_000, "the host's skip back");
      await pause(4_000);
      together("the viewer follows the host back, because the host went back");

      hostKey(" ");
      await waitFor(() => latest.get("u-host")!.paused, 5_000, "the host to pause");
      await pause(2_000);
      say(`${latest.get("u-viewer")!.paused ? "PASS" : "FAIL"} the viewer pauses with the host`);
      together("and stays where the host is", 1);
      hostKey(" ");
      await waitFor(() => !latest.get("u-host")!.paused, 5_000, "the host to resume");
      await pause(4_000);
      say(`${!latest.get("u-viewer")!.paused ? "PASS" : "FAIL"} the viewer resumes with the host`);
      together("and they play on together", 1);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The viewer slow to get its first picture: the room starts with the host's
   * picture, waiting for nobody else's, and the viewer comes in where the room
   * is once it can.
   */
  async function runSlowViewer(stallMs: number) {
    setRunning(true);
    const out: string[] = [`— the viewer's first segments held back ${stallMs / 1000}s —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    latest.clear();
    events.clear();
    try {
      await api("/api/test/reset");
      setHostOn(false);
      setFrames(nextFrames);
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      // Held from the moment the host starts the film.
      await api(`/api/test/stall?user=u-viewer&ms=${stallMs}`);
      const began = Date.now();
      setHostOn(true);
      const hostStarted = await waitFor(() => firstPlay("u-host"), 45_000, "the host to start");
      const viewerStarted = await waitFor(() => firstPlay("u-viewer"), 45_000, "the viewer to start");
      const hostAfterS = (hostStarted - began) / 1000;
      say(`${hostAfterS < Math.min(stallMs / 1000 - 1, 6) ? "PASS" : "FAIL"} the host starts without waiting for the viewer (started ${hostAfterS.toFixed(1)}s in)`);
      say(`${viewerStarted > hostStarted ? "PASS" : "FAIL"} and the viewer follows once it can (${((viewerStarted - hostStarted) / 1000).toFixed(1)}s later)`);
      await pause(3_000);
      say(`${apartNow() < 1 ? "PASS" : "FAIL"} in step with the room seconds after it starts (${apartNow().toFixed(2)}s apart)`);
      await pause(3_000);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      const apart = Math.abs(v.pos - h.pos);
      say(`${apart < 1 && !v.paused && !h.paused ? "PASS" : "FAIL"} and they play on together (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host skipping on while a viewer's first segment is still on its way:
   * the viewer lets that segment go and fetches the one the room went to.
   * On 17 December the host's resume landed on its next keyframe 113 ms
   * after a viewer's playlist came; the viewer fetched the 7.8 MB segment it
   * had asked for, which the room never played, and only then the one it
   * started in — its picture 3 s later than it had to be.
   */
  async function runSkipBeforeFirstSegment() {
    setRunning(true);
    const out: string[] = ["— the host skips on while the viewer's first segment is held back —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    latest.clear();
    events.clear();
    try {
      hostQuery = "&resume=60";
      await api("/api/test/reset");
      setHostOn(false);
      setFrames(nextFrames);
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      await api("/api/test/stall?user=u-viewer&ms=6000");
      const began = Date.now();
      setHostOn(true);
      await waitFor(() => firstPlay("u-host"), 45_000, "the host to start");
      // The viewer has its playlist and is waiting on its first segment.
      await waitFor(() => (events.get("u-viewer") ?? []).some((e) => e.tag === "HLS" && e.msg === "manifest parsed"), 10_000, "the viewer's playlist");
      const from = latest.get("u-host")!.pos;
      const skippedAt = Date.now();
      for (let i = 0; i < 3; i++) hostKey("ArrowRight");
      await waitFor(() => firstPlay("u-viewer"), 45_000, "the viewer to start");
      const redirected = (events.get("u-viewer") ?? []).find((e) => /the room moved before the first segment came in/.test(e.msg));
      say(`… the host skipped on from ${from.toFixed(1)}s, ${((skippedAt - began) / 1000).toFixed(1)}s after it started the film`);
      say(`${redirected ? "PASS" : "FAIL"} the viewer, its first segment not in, loads from where the room went (${redirected ? `${redirected.data.fromS}s to ${redirected.data.toS}s${redirected.data.lettingGoS ? `, letting go of ${redirected.data.lettingGoS}s` : ""}` : "not said"})`);
      // By what it took in: the fixture's count of bytes sent goes on after
      // the player lets a download go (the HTTP/2 front doesn't pass that on).
      const [goneFrom, goneTo] = String(redirected?.data.lettingGoS ?? "").split("-").map(Number);
      const goneSeg = goneTo > goneFrom ? Math.round(goneFrom / (goneTo - goneFrom)) : null;
      const segsIn = (events.get("u-viewer") ?? []).filter((e) => e.tag === "Load" && e.msg === "segment in").map((e) => Number(e.data.seg));
      say(`${goneSeg !== null && !segsIn.includes(goneSeg) ? "PASS" : "FAIL"} and lets go of the segment it had asked for (${goneSeg === null ? "none named" : `segment ${goneSeg}`}; first in: ${segsIn.slice(0, 4).join(", ") || "none"})`);
      await pause(3_000);
      say(`${apartNow() < 1 ? "PASS" : "FAIL"} in step with the room seconds after it starts (${apartNow().toFixed(2)}s apart)`);
      await pause(3_000);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      const apart = Math.abs(v.pos - h.pos);
      say(`${apart < 0.5 && !v.paused && !h.paused ? "PASS" : "FAIL"} and they play on together (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /** How far apart the two players are, by their latest reports. */
  const apartNow = () => {
    const h = latest.get("u-host");
    const v = latest.get("u-viewer");
    return h && v ? Math.abs(v.pos - h.pos) : NaN;
  };

  /** When the room started after the host pressed play, and how much each had buffered by then. */
  async function startOnce(query: string, flows: Record<string, number>, uploadKbps = 0, frameQuery = "", beforeHost?: () => Promise<void>) {
    latest.clear();
    events.clear();
    await api(`/api/test/reset?${query}`);
    for (const [user, kbps] of Object.entries(flows)) await api(`/api/test/flow?user=${user}&kbps=${kbps}`);
    if (uploadKbps) await api(`/api/test/upload?kbps=${uploadKbps}`);
    setHostOn(false);
    // The new run's number now, not when the page next draws: until then the
    // last run's players still report under the old one, and what they said
    // counted for this run — Keyframe start after the slow skip took the old
    // host's "playing" for its own start, and timed it at −12 s.
    const gen = (frameQuery ? nextFramesWith(frameQuery) : nextFrames)(currentGen);
    setFrames(gen);
    await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
    await beforeHost?.();
    const began = Date.now();
    setHostOn(true);
    const hostStarted = await waitFor(() => firstPlay("u-host"), 90_000, "the host to start");
    const viewerStarted = await waitFor(() => firstPlay("u-viewer"), 30_000, "the viewer to start");
    const aheadAt = (user: string) => Number(events.get(user)?.find((e) => e.tag === "Video" && e.msg === "playing")?.data.bufAheadS ?? NaN);
    // What the server sent the host before it started: each download, when it began and ended.
    const sent = (await api("/api/test/served") as Array<{ user: string; seg: string; at: number; ms: number; part?: string }>)
      .filter((x) => x.user === "u-host" && x.at - x.ms >= began - 1000 && x.at <= hostStarted + 500)
      .sort((a, b) => a.at - a.ms - (b.at - b.ms))
      .map((x) => `${x.seg}${x.part ? ` ${x.part}` : ""} ${((x.at - x.ms - began) / 1000).toFixed(1)}–${((x.at - began) / 1000).toFixed(1)}s`);
    return {
      sent,
      startS: (hostStarted - began) / 1000,
      apartMs: viewerStarted - hostStarted,
      hostAheadS: aheadAt("u-host"),
      viewerAheadS: aheadAt("u-viewer"),
      // Only this start's: the last one's players can still be reporting as they go.
      segments: (events.get("u-host") ?? []).filter((e) => e.tag === "Load" && e.msg === "segment in" && e.t >= began),
    };
  }

  /**
   * Starting a copied film, every download held to 6 Mbps as Discord's proxy
   * holds them: its first segment, ~10 MB, fetched in parts and as one.
   */
  async function runStartup() {
    setRunning(true);
    const out: string[] = ["— starting a copied film, each download at 6 Mbps —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      const flows = { "u-host": 6000, "u-viewer": 6000 };
      const inParts = await startOnce("stream=copy", flows);
      say(`in parts: started ${inParts.startS.toFixed(1)}s after play, host ${inParts.hostAheadS.toFixed(1)}s buffered, viewer ${inParts.viewerAheadS.toFixed(1)}s, ${inParts.apartMs} ms apart`);
      await pause(3_000);
      const inStepS = apartNow();
      for (const e of inParts.segments) say(`    segment ${e.data.seg}: ${e.data.MB} MB from ${e.data.from} in ${e.data.tookS}s (${e.data.Mbps} Mbps)`);
      say(`    sent: ${inParts.sent.join(", ")}`);
      const whole = await startOnce("stream=copy&parts=0", flows);
      say(`whole: started ${whole.startS.toFixed(1)}s after play, host ${whole.hostAheadS.toFixed(1)}s buffered, viewer ${whole.viewerAheadS.toFixed(1)}s, ${whole.apartMs} ms apart`);
      for (const e of whole.segments) say(`    segment ${e.data.seg}: ${e.data.MB} MB from ${e.data.from} in ${e.data.tookS}s (${e.data.Mbps} Mbps)`);
      say(`${inParts.startS < whole.startS / 2 ? "PASS" : "FAIL"} in parts it starts in under half the time`);
      say(`${inParts.startS < 8 ? "PASS" : "FAIL"} and within eight seconds`);
      say(`${inStepS < 1 ? "PASS" : "FAIL"} the viewer in step with the room seconds after it starts (${inStepS.toFixed(2)}s apart)`);
      say(`${inParts.hostAheadS < 15 ? "PASS" : "FAIL"} without a pile of buffer it waited for first (${inParts.hostAheadS.toFixed(1)}s)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host skipping a minute ahead in a copied film, past what the bot has
   * measured, so the stream is rebuilt there — Backrooms skipped to 25:54, and
   * the room went back to 0:59 and waited there for ever.
   */
  /**
   * The host skipping a minute ahead inside what a copied film lists, past
   * what it holds, while the segments ahead of where it was are still coming
   * in — every download sharing one 30 Mbps connection, as the bot's upload is
   * shared. Played in place, the new place should be in within a few seconds;
   * it once sat six seconds on nothing and then rebuilt the stream anyway
   * (The Bourne Identity, 11 October).
   */
  async function runCopySkipInPlace(uploadKbps = 30_000, skipS = 60) {
    setRunning(true);
    const slow = uploadKbps < 20_000;
    // Three minutes is past the two Plex's transcodes are restarted beyond
    // (FAR_SEEK_THRESHOLD_S), in a copy listed to its end, as the ffmpeg
    // engine's are a minute in.
    const far = skipS > 120;
    const out: string[] = [`— the host skipping ${skipS}s ahead inside a copy, everything at ${uploadKbps / 1000} Mbps —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce(`stream=${far ? "copy4long" : "copy4"}&event=1&eventS=${far ? 300 : 120}`, {}, uploadKbps);
      await pause(slow ? 20_000 : 8_000);
      const from = latest.get("u-host")!.pos;
      const skippedAt = Date.now();
      for (let i = 0; i < skipS / 10; i++) hostKey("ArrowRight");
      const target = from + skipS;
      say(`… skipping from ${from.toFixed(1)}s to about ${target.toFixed(0)}s`);
      const playing = (who: string) => {
        const r = latest.get(who);
        return !!r && !r.paused && r.ready >= 3 && r.pos > target - 3 && r.pos < target + 20;
      };
      await waitFor(() => playing("u-host") && playing("u-viewer"), 60_000, "both to play from where the host skipped to");
      const tookS = (Date.now() - skippedAt) / 1000;
      const host = events.get("u-host") ?? [];
      const starved = host.some((e) => e.tag === "Seek" && /in-place seek starved/.test(e.msg));
      const restarted = host.some((e) => e.tag === "Seek" && /restarting transcode|→ restart/.test(e.msg));
      say(`${!starved && !restarted ? "PASS" : "FAIL"} the host's picture for the new place came in place, without the skip starving or the stream being rebuilt (${starved ? "starved" : "came"}${restarted ? ", rebuilt" : ""})`);
      // Each player needs two four-second segments of about 4.4 MB to start
      // there, on the one connection they share: 17.6 MB, 4.7s of it at 30
      // Mbps and 17.6s at 8 — then the skip's own half second, and a little
      // over. Sharing them as they did before, the 30 Mbps skip took nine.
      // At 8, the parts of a segment either player was fetching as the host
      // skipped come in too, a few MB, whatever the player calls off: the dev
      // server's proxy doesn't pass that on to this server. 18 to 22 seconds.
      const limitS = slow ? 24 : 7.5;
      say(`${tookS < limitS ? "PASS" : "FAIL"} both playing there ${tookS.toFixed(1)}s after the skip (under ${limitS}s)`);
      // What the test server sent the host from a little before the skip:
      // which segment, which part, when it finished and how long it took.
      const served = (await api("/api/test/served")) as Array<{ user: string; seg: string; at: number; part?: string; ms?: number; askedAt?: number; cut?: boolean }>;
      const around = served.filter((x) => x.user === "u-host" && x.at >= skippedAt - 3000 && x.at <= skippedAt + tookS * 1000 + 500)
        .map((x) => `${x.seg}${x.part ? ` part ${x.part}` : ""} asked ${(((x.askedAt ?? x.at) - skippedAt) / 1000).toFixed(1)}s, ${x.cut ? "cut off" : "done"} ${((x.at - skippedAt) / 1000).toFixed(1)}s`);
      say(`    sent to the host: ${around.join(", ") || "nothing"}`);
      const asked = host.filter((e) => e.tag === "Fetch" && e.t >= skippedAt - 3000 && e.t <= skippedAt + tookS * 1000)
        .map((e) => `${((e.t - skippedAt) / 1000).toFixed(1)}s ${e.msg} ${String(e.data.seg)} ${String(e.data.part)}`);
      say(`    the host asked: ${asked.join(", ") || "nothing"}`);
      const seekLog = host.filter((e) => e.tag === "Seek" && e.t >= skippedAt - 500).map((e) => e.msg);
      say(`    ${seekLog.join(" → ")}`);
    } catch (err) {
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      say(`FAIL ${String(err)} (host at ${h?.pos.toFixed(1)}s ${h?.paused ? "paused" : "playing"}, viewer at ${v?.pos.toFixed(1)}s)`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host skipping to the last moments of a copy's ten-second segment —
   * inside what it lists, and past that, where the stream is rebuilt there.
   * On 22 October a skip back in 1917 landed a second from the end of a 16 MB
   * segment, fetched it for that second, and the room waited six more for the
   * next. It lands on the next keyframe instead, and that segment is all
   * either player fetches to start there.
   */
  async function runSkipToSliver(rebuilt: boolean) {
    setRunning(true);
    const out: string[] = [`— the host skipping to a segment's last moments, ${rebuilt ? "past what a copy lists" : "inside what it lists"} —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      // One connection a little faster than the two streams together, so
      // neither holds much more than the next segment or two.
      await startOnce(`stream=copy&event=1&fresh=1&eventS=${rebuilt ? 40 : 120}`, {}, 24_000);
      // Seven and a half seconds into a segment: past what is held by a
      // minute or more, a skip lands two or three seconds from the end of
      // one, and rebuilt, a moment nearer for the time the new stream takes.
      await waitFor(() => {
        const h = latest.get("u-host");
        return !!h && !h.paused && h.pos > 5 && h.pos % 10 > 7.3 && h.pos % 10 < 7.8;
      }, 30_000, "the host seven seconds into a segment");
      const from = latest.get("u-host")!.pos;
      const skipS = rebuilt ? 60 : 70;
      const skippedAt = Date.now();
      for (let i = 0; i < skipS / 10; i++) hostKey("ArrowRight");
      const target = from + skipS;
      const sliver = Math.floor(target / 10);
      const keyframeS = (sliver + 1) * 10;
      say(`… skipping from ${from.toFixed(1)}s to about ${target.toFixed(1)}s, ${(keyframeS - target).toFixed(1)}s before the keyframe at ${keyframeS}s`);
      const playing = (who: string) => {
        const r = latest.get(who);
        return !!r && !r.paused && r.ready >= 3 && r.pos > target - 3 && r.pos < target + 20;
      };
      await waitFor(() => playing("u-host") && playing("u-viewer"), 60_000, "both to play from where the host skipped to");
      const tookS = (Date.now() - skippedAt) / 1000;
      const host = events.get("u-host") ?? [];
      const restarted = host.some((e) => e.tag === "Seek" && /restarting transcode/.test(e.msg));
      say(`${restarted === rebuilt ? "PASS" : "FAIL"} the stream ${rebuilt ? "was" : "wasn't"} rebuilt for it`);
      const landed = host.find((e) => e.t >= skippedAt && /landing on the next keyframe/.test(e.msg));
      say(`${landed && Math.abs(Number(landed.data.toS) - keyframeS) < 0.5 ? "PASS" : "FAIL"} the host lands on the next keyframe (${landed ? `${landed.data.fromS}s → ${landed.data.toS}s` : "not said"})`);
      // What of the sliver's segment each was sent after the skip — a moment
      // of one called off as it went is nothing.
      const served = (await api("/api/test/served")) as Array<{ user: string; seg: string; at: number; askedAt?: number; sent?: number; bytes?: number; cut?: boolean }>;
      const name = `seg${String(sliver).padStart(3, "0")}.ts`;
      for (const who of ["u-host", "u-viewer"]) {
        const got = served.filter((x) => x.user === who && x.seg === name && (x.askedAt ?? x.at) >= skippedAt);
        const sent = got.reduce((n, x) => n + (x.sent ?? 0), 0);
        const whole = got[0]?.bytes ?? 0;
        say(`${sent < 1e6 ? "PASS" : "FAIL"} ${who === "u-host" ? "the host" : "the viewer"} isn't sent the segment the skip went into for its last moments (${(sent / 1e6).toFixed(1)} of ${(whole / 1e6).toFixed(1)} MB)`);
      }
      // For the record: rebuilt, the viewer's picture tends to come after the
      // room has started on this one shared connection, and how it settles
      // onto the room then is the "Viewer's picture after the room starts"
      // checks' business.
      await pause(5_000);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`    5 s on, the viewer ${(v.pos - h.pos).toFixed(2)}s from the host, at ${h.pos.toFixed(1)}s`);
      say(`    both playing ${tookS.toFixed(1)}s after the skip`);
    } catch (err) {
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      say(`FAIL ${String(err)} (host at ${h?.pos.toFixed(1)}s ${h?.paused ? "paused" : "playing"}, viewer at ${v?.pos.toFixed(1)}s)`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host resuming a copy two and a half seconds before a keyframe, seven
   * and a half after the one before: too far back to start on that one (see
   * runKeyframeStart), so it lands on the next keyframe instead, as a skip
   * does, and the viewer starts there with it — the one segment is enough to
   * start on. 1917 resumed at 16:26.6 on 22 October waited 7.4 s for a
   * second segment.
   */
  async function runStartAtSliver() {
    setRunning(true);
    const out: string[] = ["— a copy resumed in a segment's last moments, too far into it to start on its keyframe —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const firstPlayAt = (user: string) => Number(events.get(user)?.find((e) => e.tag === "Video" && e.msg === "playing")?.data.posS ?? NaN);
    try {
      hostQuery = "&resume=77.5";
      const began = Date.now();
      const started = await startOnce("stream=copy&event=1&fresh=1", {}, 24_000);
      const landed = (events.get("u-host") ?? []).find((e) => /landing on the next keyframe/.test(e.msg));
      say(`${landed && Math.abs(Number(landed.data.toS) - 80) < 0.5 ? "PASS" : "FAIL"} the host lands on the next keyframe (${landed ? `${landed.data.fromS}s → ${landed.data.toS}s` : "not said"})`);
      const hostAt = firstPlayAt("u-host");
      const viewerAt = firstPlayAt("u-viewer");
      say(`${Math.abs(hostAt - 80) < 0.5 && Math.abs(viewerAt - 80) < 0.5 ? "PASS" : "FAIL"} both start there (host at ${hostAt.toFixed(2)}s, viewer at ${viewerAt.toFixed(2)}s)`);
      const served = (await api("/api/test/served")) as Array<{ user: string; seg: string; at: number; askedAt?: number; sent?: number; bytes?: number }>;
      for (const who of ["u-host", "u-viewer"]) {
        const got = served.filter((x) => x.user === who && x.seg === "seg007.ts" && (x.askedAt ?? x.at) >= began);
        const sent = got.reduce((n, x) => n + (x.sent ?? 0), 0);
        say(`${sent < 1e6 ? "PASS" : "FAIL"} ${who === "u-host" ? "the host" : "the viewer"} isn't sent the segment the resume point is in for its last moments (${(sent / 1e6).toFixed(1)} of ${((got[0]?.bytes ?? 0) / 1e6).toFixed(1)} MB)`);
      }
      say(`${Math.abs(started.apartMs) < 700 ? "PASS" : "FAIL"} together (${started.apartMs} ms apart)`);
      say(`    started ${started.startS.toFixed(1)}s after play`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The start of a title's preview frames fetched on its page — by the host
   * and the viewer alike, since either can look along the seek bar — and the
   * seek bar taking it from there as the film starts, instead of asking for it
   * beside the first segments. Plex takes two and a half seconds to start
   * sending each pass, as it can on a big file. Then the same start straight
   * from Play, the seek bar asking for it itself, as before.
   */
  async function runPreviewAhead() {
    setRunning(true);
    const out: string[] = ["— the preview frames' first pass, fetched on the title's page —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    type Sent = { user: string; pass: number | null; askedAt: number; at: number; bytes: number };
    const said = (who: string, msg: RegExp) => (events.get(who) ?? []).find((e) => e.tag === "Preview" && msg.test(e.msg));
    const playingAt = (who: string) => (events.get(who) ?? []).find((e) => e.tag === "Video" && e.msg === "playing")?.t ?? NaN;
    try {
      for (const ahead of [true, false]) {
        hostQuery = ahead ? "&titlePage=4000" : "";
        viewerQuery = ahead ? "&titlePage" : "";
        // Downloads slow enough that the picture takes a few seconds to start,
        // as it does on a real connection: the frames from the title's page
        // are on the seek bar meanwhile.
        await startOnce("previews=1&previewDelayMs=2500", ahead ? { "u-host": 1200, "u-viewer": 1200 } : {});
        await waitFor(() => !!said("u-host", /^frame index ready$/) && !!said("u-viewer", /^frame index ready$/), 20_000, "both seek bars' frames");
        say(ahead ? "on the title's page first:" : "straight to Play, as before:");
        const firstSent = (await api("/api/test/previews")) as Sent[];
        for (const who of ["u-host", "u-viewer"]) {
          const accepted = said(who, /^transfer accepted$/);
          const firsts = firstSent.filter((x) => x.user === who && x.pass === 0);
          const readyAt = said(who, /^frame index ready$/)!.t;
          const lateMs = readyAt - playingAt(who);
          // From the player coming up: its stream's session started.
          const upAt = (events.get(who) ?? []).find((e) => e.tag === "HLS" && e.msg === "starting session")?.t ?? NaN;
          const upMs = readyAt - upAt;
          say(`    ${who}: pass 0 sent ${firsts.length}×, its frames ready ${lateMs <= 0 ? `${-lateMs} ms before` : `${lateMs} ms after`} the picture started, ${upMs} ms after the player came up${accepted?.data.fetched ? ` — ${String(accepted.data.fetched)}` : ""}`);
          if (ahead) {
            say(`${accepted?.data.fetched ? "PASS" : "FAIL"} ${who}'s seek bar took the first pass fetched on the title's page`);
            say(`${firsts.length === 1 ? "PASS" : "FAIL"} which was sent once (${firsts.length})`);
            // Taken as soon as the player is up (13 October: at the picture's
            // start, 2 ms before it). Measured from there: the picture starts
            // a second after the player is up now, not the few it took then,
            // and "a second before the picture at least" failed by 6 to 50 ms
            // on every version since (16 December).
            say(`${lateMs < 0 && upMs <= 500 ? "PASS" : "FAIL"} and its frames were there as the player came up, the picture still loading`);
          } else {
            // Twice, the first called off: the seek bar's frames effect runs
            // again a moment after the picture starts.
            say(`${firsts.length >= 1 && accepted && !accepted.data.fetched ? "PASS" : "FAIL"} ${who}'s seek bar asks for the first pass itself`);
          }
        }
        // The later passes follow on from it as the buffer allows.
        await waitFor(() => !!said("u-host", /^frames (in)?complete$/), 60_000, "the host's frames to finish");
        const done = said("u-host", /^frames (in)?complete$/)!;
        const passes = ((await api("/api/test/previews")) as Sent[]).filter((x) => x.user === "u-host").map((x) => x.pass);
        say(`${done.msg === "frames complete" ? "PASS" : "FAIL"} the later passes follow: ${String(done.data.ready)} of ${String(done.data.frames)} frames (passes sent to the host: ${passes.join(", ")})`);
      }
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = "";
      viewerQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer joining a paused room: its seek bar's frames come while it waits
   * for the room to play. On 29 October an Android phone joining one said
   * "Waiting for playback" with 25 s downloaded, until the room ran.
   */
  async function runPausedJoinPreviews() {
    setRunning(true);
    const out: string[] = ["— a viewer joining a paused room, and its seek bar's frames —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce("previews=1", {});
      await pause(3_000);
      hostKey(" ");
      await waitFor(() => !!latest.get("u-host")?.paused && !!latest.get("u-viewer")?.paused, 10_000, "both to pause");
      await pause(1_000);
      const rejoinedAt = Date.now();
      const frame = viewerFrame.current;
      if (frame) frame.src = frame.src;
      const after = (msg: RegExp, tag: string) => (events.get("u-viewer") ?? []).find((e) => e.t >= rejoinedAt && e.tag === tag && msg.test(e.msg));
      try {
        await waitFor(() => !!after(/^frame index ready$/, "Preview"), 30_000, "the viewer's seek-bar frames");
      } catch {
        // Said below.
      }
      const ready = after(/^frame index ready$/, "Preview");
      say(`${ready ? "PASS" : "FAIL"} the viewer back in a paused room has its seek bar's frames${ready ? ` ${((ready.t - rejoinedAt) / 1000).toFixed(1)}s after joining` : " — none in 30 s"}`);
      say(`${!after(/^playing$/, "Video") ? "PASS" : "FAIL"} without playing meanwhile`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer joining a film already playing, its downloads only a little
   * faster than the film — as jordan rejoining May at 3:03 on 12 October.
   * It started on the first half second it had, stopped, fell nine seconds
   * behind, was jumped into a segment it hadn't got, stopped again, and once
   * more: three stops in twenty seconds. A viewer behind the room now goes a
   * little past it and waits there for it while that part comes.
   */
  async function runLateJoin() {
    setRunning(true);
    const out: string[] = ["— a viewer joining a film already playing, on a modest connection —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      latest.clear();
      events.clear();
      await api("/api/test/reset?stream=copy4&event=1&eventS=120");
      await api("/api/test/flow?user=u-viewer&kbps=3000");
      viewerQuery = "&latejoin";
      setHostOn(false);
      setFrames(nextFrames(currentGen));
      setHostOn(true);
      await waitFor(() => { const h = latest.get("u-host"); return !!h && !h.paused && h.pos > 30; }, 90_000, "the host 30s in");
      const joinedAt = Date.now();
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "press", press: ["Join"] }, "*");
      const firstAt = await waitFor(() => firstPlay("u-viewer"), 60_000, "the viewer to play");
      await pause(30_000);
      const viewer = (events.get("u-viewer") ?? []).filter((e) => e.t >= firstAt);
      // Stopped while playing — not paused on purpose, waiting for the room.
      const stops = viewer.filter((e) => e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false);
      // Its first picture in after the room went on, a joiner catches up past
      // the room once, by design, and starts with it there: any other is a
      // jump. Said two ways by the player, as the room had "gone on from it"
      // or "started" (over HTTP/2 on 16 December, the second).
      const past = viewer.filter((e) => /going past it/.test(e.msg) && !/its first picture came in after the room had (gone on|started)/.test(String(e.data.why)));
      const jumps = viewer.filter((e) => /heartbeat drift correction/.test(e.msg));
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`joined with the host at ${(h.pos - (Date.now() - joinedAt) / 1000).toFixed(0)}s; first frame ${((firstAt - joinedAt) / 1000).toFixed(1)}s after joining`);
      say(`    after it: ${stops.length} stop(s), ${past.length} wait(s) past the room, ${jumps.length} jump(s) to it`);
      for (const e of [...past, ...jumps]) say(`    ${e.msg} ${JSON.stringify({ driftS: e.data.driftS, toS: e.data.toS, leadS: e.data.leadS, bufAheadS: e.data.bufAheadS })}`);
      say(`${stops.length <= 1 ? "PASS" : "FAIL"} it stops no more than once after it starts (${stops.length})`);
      say(`${jumps.length === 0 ? "PASS" : "FAIL"} and is never jumped into what it hasn't got (${jumps.length})`);
      say(`${Math.abs(v.pos - h.pos) < 1 && !v.paused ? "PASS" : "FAIL"} together thirty seconds on (${(v.pos - h.pos).toFixed(2)}s apart${v.paused ? ", the viewer paused" : ""})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer joining a film already playing for the first time in a while —
   * nothing kept of how fast its segments came (?newcomer) — lands on the
   * room's place, and its first picture decides: on a fast connection it
   * plays in step from there, never showing "Catching up to host"; on 28
   * October one landed 7.5 s past the room by a guess, had its picture 1.7 s
   * later, and sat 7.3 s on it. On a slower one (`kbps` a download), whichever
   * it is, it says which, and is together with the room after.
   */
  async function runNewJoiner(kbps: number | null) {
    setRunning(true);
    const out: string[] = [kbps
      ? `— a viewer joining for the first time in a while, each download at ${kbps / 1000} Mbps —`
      : "— a viewer joining for the first time in a while, on a fast connection —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      latest.clear();
      events.clear();
      // Segments at addresses no earlier run had: none is in the browser's cache.
      await api("/api/test/reset?stream=copy4&event=1&eventS=120&fresh=1");
      if (kbps) await api(`/api/test/flow?user=u-viewer&kbps=${kbps}`);
      viewerQuery = "&latejoin&newcomer";
      setHostOn(false);
      setFrames(nextFrames(currentGen));
      setHostOn(true);
      await waitFor(() => { const h = latest.get("u-host"); return !!h && !h.paused && h.pos > 30; }, 90_000, "the host 30s in");
      const joinedAt = Date.now();
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "press", press: ["Join"] }, "*");
      // What its loading screen says until it plays, a tenth of a second at a time.
      const said = new Set<string>();
      let firstAt = 0;
      while (Date.now() - joinedAt < 60_000) {
        const shown = latest.get("u-viewer")?.loading;
        if (shown) said.add(shown.replace(/\d+ s$/, "N s"));
        firstAt = firstPlay("u-viewer") ?? 0;
        if (firstAt) break;
        await pause(100);
      }
      if (!firstAt) throw new Error("timed out waiting for the viewer to play");
      await pause(20_000);
      const all = events.get("u-viewer") ?? [];
      const landing = all.find((e) => e.msg === "landing on the room clock after a rebuild");
      const joined = all.find((e) => /^joined (in step|behind)/.test(e.msg));
      const waits = all.filter((e) => e.msg === "done waiting for the room");
      const withPictureMs = waits.reduce((n, e) => n + Number(e.data.withPictureMs ?? 0), 0);
      const after = all.filter((e) => e.t >= firstAt);
      const stops = after.filter((e) => e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false);
      const jumps = after.filter((e) => /heartbeat drift correction/.test(e.msg));
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`first frame ${((firstAt - joinedAt) / 1000).toFixed(1)}s after joining; landed ${landing ? `${String(landing.data.aheadOfRoomS ?? "?")}s past the room (${String(landing.data.leadBy ?? "-")})` : "nowhere said"}`);
      say(`    its loading screen said: ${[...said].join(" / ") || "nothing"}`);
      if (joined) say(`    ${joined.msg} ${JSON.stringify(joined.data)}`);
      for (const e of waits) say(`    waited for the room ${String(e.data.waitedMs)} ms, ${String(e.data.withPictureMs)} ms of it with its picture in (${String(e.data.why)})`);
      say(`${landing?.data.aheadOfRoomS === 0 ? "PASS" : "FAIL"} with nothing known of its connection, it lands on the room's place`);
      say(`${joined ? "PASS" : "FAIL"} and says on its first picture whether it is in step or catching up`);
      if (!kbps) {
        const catching = [...said].some((s) => /Catching up/.test(s));
        // In step, or behind by more than the room's 0.15 s (its first
        // picture took that long) and to the room in one move as it comes in,
        // with nothing said of catching up. Settling instead, as it did up to
        // 11 December within 0.75 s, it landed as far behind as the seek took
        // and the nudge took a minute and more to close it.
        const oneMove = !!joined && /^joined behind/.test(joined.msg) && waits.length <= 1;
        say(`${joined && (/^joined in step/.test(joined.msg) || oneMove) ? "PASS" : "FAIL"} fast enough, it joins in step, or goes to the room in one move as its picture comes in (${joined?.msg ?? "nothing said"})`);
        say(`${!catching && withPictureMs < 1000 ? "PASS" : "FAIL"} never showing "Catching up to host" (${withPictureMs} ms waited with its picture in)`);
      }
      say(`${stops.length <= 1 ? "PASS" : "FAIL"} it stops no more than once after it starts (${stops.length})`);
      say(`${jumps.length === 0 ? "PASS" : "FAIL"} and is never jumped into what it hasn't got (${jumps.length})`);
      say(`${Math.abs(v.pos - h.pos) < 1 && !v.paused ? "PASS" : "FAIL"} together twenty seconds on (${(v.pos - h.pos).toFixed(2)}s apart${v.paused ? ", the viewer paused" : ""})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host back from a pop-out in a browser that can't play the room's
   * stream — HEVC, which the viewer plays — and put on a stream of its own,
   * from where the room is. On 18 October jordan, back in Firefox, had the
   * room wait for that stream's picture, and casey stopped with a minute
   * and a half in hand. It catches up with the room as one back on the
   * room's own stream does, and the room plays on without it until then.
   *
   * `slow`: its stream comes in little faster than it plays, and soon after it
   * catches up, for a while, slower — as jordan's re-encode did later that
   * day, when it was in step with 8.8 s in hand, ran dry 9 s on, and the room
   * waited 14 s for it. It catches up again, the room playing on.
   */
  async function runHostBackOwnStream(slow = false) {
    setRunning(true);
    const out: string[] = [slow
      ? "— the host back where it can't play the room's stream, on a stream that barely keeps up —"
      : "— the host back from a pop-out where it can't play the room's stream —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const hostWin = () => hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
    const after = (user: string, t: number, msg: RegExp) => (events.get(user) ?? []).filter((e) => e.t >= t && msg.test(e.msg));
    try {
      // Five minutes of film for the slow one, which runs past the two of copy4.
      await startOnce(`stream=${slow ? "copy4long" : "copy4"}&event=1&eventS=200&hevc=1`, {}, 40_000);
      await pause(15_000);
      await api("/api/test/nohevc?user=u-host");
      // ~8.4 Mbps a stream: a little faster than it plays.
      if (slow) await api("/api/test/flow?user=u-host&kbps=11000");
      const poppedAt = Date.now();
      const win = hostWin();
      win?.localStorage.setItem("pdt:hevc-failed", JSON.stringify({ at: Date.now(), strikes: 1 }));
      win?.sessionStorage.setItem("pdt:test:poppedOut", "1");
      win?.location.reload();
      say(`… the host reloaded at ${latest.get("u-host")?.pos.toFixed(1)}s, where it can't play HEVC`);
      let viewerStoppedMs = 0;
      let inStepAt = 0;
      let last = Date.now();
      // When the host first drove the room, and when its stream slowed and
      // came back.
      let droveAt = 0;
      let slowedAt = 0;
      let backAt = 0;
      while (Date.now() - poppedAt < (slow ? 120_000 : 40_000)) {
        await pause(200);
        const now = Date.now();
        if (slow && !droveAt && after("u-host", poppedAt, /^caught up with the room, driving it from here$/).length > 0) {
          droveAt = now;
          slowedAt = now;
          // Its stream at a third of the film's speed, all of it: a
          // four-second segment every twelve. Each download held to 0.5 Mbps
          // did it over HTTP/1.1, six at a time; over HTTP/2, as through
          // Discord's proxy, a segment's 28 parts at once had 14 Mbps, and the
          // host never ran dry (16 December). At half the film's speed, with
          // 24.4 s in hand, it ran dry at about 49 s, a second inside the 50 s
          // this allows, or (run 19) not inside it.
          await api("/api/test/pace?user=u-host&ms=12000");
          say(`… the host drove the room ${((now - poppedAt) / 1000).toFixed(1)}s after it reloaded; its stream slowed to a third of the film's speed`);
        }
        // Back to a speed it catches up at once it has run dry, or 50 s on.
        const dryAt = slowedAt ? after("u-host", slowedAt, /^ran dry|^host's picture not ready/)[0]?.t ?? 0 : 0;
        if (slow && slowedAt && !backAt && ((dryAt && now - dryAt > 2_000) || now - slowedAt > 50_000)) {
          backAt = now;
          await api("/api/test/pace?user=u-host&ms=0");
          await api("/api/test/flow?user=u-host&kbps=16000");
          say(`… and back to 16 Mbps ${((now - slowedAt) / 1000).toFixed(1)}s on${dryAt ? ", the host having run dry" : ""}`);
        }
        const h = latest.get("u-host");
        const v = latest.get("u-viewer");
        if (v && (v.paused || v.ready < 3)) viewerStoppedMs += now - last;
        last = now;
        const reloaded = after("u-host", poppedAt, /^starting session$/).length > 0;
        if (!inStepAt && reloaded && h && v && !h.paused && h.ready >= 3 && Math.abs(h.pos - v.pos) < 1) inStepAt = now;
      }
      const own = after("u-host", poppedAt, /^starting a stream for these tracks$/).map((e) => String(e.data.variant));
      const said = after("u-host", poppedAt, /taking over a room|caught up with the room|catching up|driving it from|picture not ready/).map((e) => e.msg);
      say(`    ${said.join(" → ") || "—"}`);
      say(`${own.length > 0 ? "PASS" : "FAIL"} the host is back on a stream of its own (${own.join(", ") || "the room's"})`);
      say(`${viewerStoppedMs < 1500 ? "PASS" : "FAIL"} the viewer played on (stopped ${(viewerStoppedMs / 1000).toFixed(1)}s in all)`);
      const held = after("u-viewer", poppedAt, /^holding for the room$/);
      say(`${held.length === 0 ? "PASS" : "FAIL"} and never held for the host's new stream (${held.length})`);
      say(`${inStepAt && inStepAt - poppedAt < 20_000 ? "PASS" : "FAIL"} the host was back, playing in step, ${inStepAt ? `${((inStepAt - poppedAt) / 1000).toFixed(1)}s after it reloaded` : "never"}`);
      say(`${said.some((m) => /caught up with the room, driving it from here/.test(m)) ? "PASS" : "FAIL"} the host drives the room again once in step`);
      if (slow) {
        const again = after("u-host", droveAt || poppedAt, /^ran dry soon after catching up with the room/);
        const droveAgain = after("u-host", (again[0]?.t ?? Infinity), /^caught up with the room, driving it from here$/);
        const waits = after("u-host", poppedAt, /^host.s picture not ready/);
        say(`${again.length > 0 ? "PASS" : "FAIL"} run dry on the slow stream, it caught up again rather than the room waiting (${again.length})`);
        say(`${droveAgain.length > 0 ? "PASS" : "FAIL"} and drove the room again once in step (${droveAgain.length})`);
        say(`    the host told the room to wait ${waits.length} times`);
      }
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(h.pos - v.pos) < 1 && !h.paused && !v.paused ? "PASS" : "FAIL"} and they play on together (${(h.pos - v.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      try {
        hostWin()?.sessionStorage.removeItem("pdt:test:poppedOut");
        hostWin()?.localStorage.removeItem("pdt:hevc-failed");
      } catch { /* gone */ }
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host handing the room to a viewer who has only just joined, as
   * casey handed jordan the room on 16 October. Its picture wasn't moving
   * yet — still loading, and waiting a little past the room for it — so it was
   * never told to play, its first heartbeat said it was paused, and the room
   * paused for everybody, 12.6 and 15 seconds until somebody pressed play.
   * Now the one who handed it over plays on, skipping nothing, and the new
   * host comes in once its picture is in step with the room.
   */
  async function runHandToJoiner() {
    setRunning(true);
    const out: string[] = ["— the host handing the room to a viewer who has just joined —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    let sampler = 0;
    try {
      latest.clear();
      events.clear();
      await api("/api/test/reset?stream=copy4&event=1&eventS=120");
      await api("/api/test/flow?user=u-viewer&kbps=6000");
      viewerQuery = "&latejoin&followRole";
      hostQuery = "&followRole";
      setHostOn(false);
      setFrames(nextFrames(currentGen));
      setHostOn(true);
      await waitFor(() => { const h = latest.get("u-host"); return !!h && !h.paused && h.pos > 20; }, 90_000, "the host 20s in");
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "press", press: ["Join"] }, "*");
      await waitFor(() => events.get("u-viewer")?.some((e) => e.tag === "HLS" && e.msg === "manifest parsed"), 30_000, "the joiner's stream");
      const samples: Sample[] = [];
      sampler = window.setInterval(() => {
        const host = latest.get("u-host");
        const viewer = latest.get("u-viewer");
        if (host && viewer) samples.push({ t: Date.now(), host, viewer });
      }, 100);
      hostFixture()?.actions?.sendPromoteHost("u-viewer");
      const handedAt = Date.now();
      const v0 = latest.get("u-viewer");
      say(`… handed over at ${latest.get("u-host")!.pos.toFixed(1)}s, the joiner ${v0 && !v0.paused ? "playing" : "not playing yet"} (readyState ${v0?.ready ?? "?"})`);
      await pause(25_000);
      window.clearInterval(sampler);
      const joiner = events.get("u-viewer") ?? [];
      const promoted = joiner.some((e) => e.t >= handedAt && /promoted to host/.test(e.msg));
      const newHostPlayedAt = joiner.find((e) => e.t >= handedAt && e.tag === "Video" && e.msg === "playing")?.t;
      const after = samples.filter((x) => x.t >= handedAt);
      // "host" is the player who hosted until now.
      const pausedMs = after.filter((x) => x.host.paused).length * 100;
      const jumped = after.filter((x, i) => i > 0 && x.host.pos - after[i - 1].host.pos > 1.5).length;
      const back = after.filter((x, i) => i > 0 && after[i - 1].host.pos - x.host.pos > 0.5).length;
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${promoted ? "PASS" : "FAIL"} the joiner was made host`);
      say(`${pausedMs <= 500 ? "PASS" : "FAIL"} the one who handed it over plays on (paused ${pausedMs} ms)`);
      say(`${jumped === 0 && back === 0 ? "PASS" : "FAIL"} and skips nothing and sees nothing twice (${jumped} jump(s) on, ${back} back)`);
      say(`${newHostPlayedAt && newHostPlayedAt - handedAt < 15_000 ? "PASS" : "FAIL"} the new host plays within fifteen seconds (${newHostPlayedAt ? `${((newHostPlayedAt - handedAt) / 1000).toFixed(1)}s` : "never"})`);
      say(`${Math.abs(v.pos - h.pos) < 1 && !v.paused && !h.paused ? "PASS" : "FAIL"} together 25 seconds on (${(v.pos - h.pos).toFixed(2)}s apart${v.paused ? ", the new host paused" : ""}${h.paused ? ", the old host paused" : ""})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      window.clearInterval(sampler);
      viewerQuery = "";
      hostQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host skipping again and again in a copied film, faster than each new
   * stream comes. On 16 October casey skipped twelve times in sixteen
   * seconds: each stream a newer skip had replaced still told the room where
   * it began, the room went there — to 46:35 after a skip to 20:02 — and ended
   * ten minutes from where the last skip went, with jordan stuck for half a
   * minute. Now everybody plays from where the last skip went.
   */
  async function runSkipBurst() {
    setRunning(true);
    const out: string[] = ["— the host skipping faster than a copy's new streams come —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    let sampler = 0;
    try {
      // A new stream's playlist a second and a half in coming, as Plex starting a copy.
      await startOnce("stream=copy4&event=1&eventS=20&manifestMs=1500", {}, 60_000);
      await pause(3_000);
      const samples: Sample[] = [];
      sampler = window.setInterval(() => {
        const host = latest.get("u-host");
        const viewer = latest.get("u-viewer");
        if (host && viewer) samples.push({ t: Date.now(), host, viewer });
      }, 100);
      const began = Date.now();
      const press = (key: string, n: number) => { for (let i = 0; i < n; i++) hostKey(key); };
      // On, further on while that loads, and all the way back while that does.
      press("ArrowRight", 4);
      await pause(1_000);
      press("ArrowRight", 8);
      await pause(1_300);
      press("ArrowLeft", 12);
      await pause(1_500);
      const seeks = (events.get("u-host") ?? []).filter((e) => e.t >= began && e.tag === "Seek" && e.msg === "host seek");
      const last = Number(seeks[seeks.length - 1]?.data.targetS);
      const lastAt = seeks[seeks.length - 1]?.t ?? began;
      say(`… skipped ${seeks.length} times: ${seeks.map((e) => Number(e.data.targetS).toFixed(0)).join("s → ")}s`);
      const there = (r: Report | undefined) => !!r && !r.paused && r.pos > last - 3 && r.pos < last + 15;
      await waitFor(() => there(latest.get("u-host")) && there(latest.get("u-viewer")), 40_000, "both to play from where the last skip went");
      const thereAt = Date.now();
      await pause(4_000);
      window.clearInterval(sampler);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      // Playing somewhere an earlier skip went, after the last one.
      const elsewhere = samples.filter((x) => x.t > lastAt &&
        ((!x.host.paused && x.host.pos > last + 20) || (!x.viewer.paused && x.viewer.pos > last + 20))).length;
      const roomWrong = (events.get("u-host") ?? []).filter((e) => e.t >= began && /the room's clock is before this stream begins/.test(e.msg)).length;
      const stuck = (events.get("u-viewer") ?? []).filter((e) => e.t >= began && /seek stalled with no progress/.test(e.msg)).length;
      const replaced = (events.get("u-host") ?? []).filter((e) => e.t >= began && /a newer skip replaces this stream/.test(e.msg)).length;
      say(`${thereAt - lastAt < 12_000 ? "PASS" : "FAIL"} both play from where the last skip went, ${((thereAt - lastAt) / 1000).toFixed(1)}s after it (host at ${h.pos.toFixed(1)}s, viewer at ${v.pos.toFixed(1)}s)`);
      say(`${elsewhere === 0 && roomWrong === 0 ? "PASS" : "FAIL"} and nobody plays where an earlier skip went (${elsewhere} samples; the room's clock past the host's stream ${roomWrong} time(s))`);
      say(`${Math.abs(v.pos - h.pos) < 1 ? "PASS" : "FAIL"} together (${Math.abs(v.pos - h.pos).toFixed(2)}s apart)`);
      say(`${stuck === 0 ? "PASS" : "FAIL"} and the viewer never stuck on the way (${stuck})`);
      say(`streams replaced before they were announced: ${replaced}`);
    } catch (err) {
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      say(`FAIL ${String(err)} (host at ${h?.pos.toFixed(1)}s ${h?.paused ? "paused" : "playing"}, viewer at ${v?.pos.toFixed(1)}s ${v?.paused ? "paused" : "playing"})`);
    } finally {
      window.clearInterval(sampler);
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * One player popping the activity out mid-film, which Discord does by
   * reloading it. On 12 October the host's pop-out stopped the whole room for
   * 21 seconds: it came back as host, loaded the film from its start, told
   * the room it was at 0:00 and had it wait there. Now nobody else stops, and
   * the one that popped out is back in step within a few seconds.
   */
  /**
   * `slowBack`: the popped player's first segments back come nine seconds
   * late, as jordan's did on 12 October — the room is past where it landed
   * before it has anything to show there.
   */
  async function runPopOut(who: "host" | "viewer", comeBack: "fast" | "slow" | "long" = "fast") {
    setRunning(true);
    const slowBack = comeBack !== "fast";
    const out: string[] = [`— the ${who} popping the activity out mid-film${comeBack === "slow" ? ", its stream slow to come back" : comeBack === "long" ? ", its stream away for 35 seconds" : ""} —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const popped = who === "host" ? "u-host" : "u-viewer";
    const other = who === "host" ? "u-viewer" : "u-host";
    try {
      await startOnce(`stream=copy4&event=1&eventS=200&previews=1`, {}, 40_000);
      await pause(15_000);
      const before = latest.get(popped)!.pos;
      // "long": longer than the room's clock used to run on without the
      // host's word — thirty seconds — as casey's catch-up did on 13
      // October, when the room went half a minute back.
      if (slowBack) await api(`/api/test/stall?user=${popped}&ms=${comeBack === "long" ? 35_000 : 9000}`);
      const poppedAt = Date.now();
      if (who === "host") {
        const win = hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
        win?.sessionStorage.setItem("pdt:test:poppedOut", "1");
        win?.location.reload();
      } else {
        const frame = viewerFrame.current;
        if (frame) frame.src = frame.src;
      }
      say(`… ${who} reloaded at ${before.toFixed(1)}s`);
      let otherStoppedMs = 0;
      let inStepAt = 0;
      let last = Date.now();
      let otherLastPos = latest.get(other)?.pos ?? 0;
      let otherBack = 0;
      while (Date.now() - poppedAt < (comeBack === "long" ? 75_000 : slowBack ? 40_000 : 30_000)) {
        await pause(200);
        const now = Date.now();
        const o = latest.get(other);
        const p = latest.get(popped);
        if (o && (o.paused || o.ready < 3)) otherStoppedMs += now - last;
        last = now;
        if (o) {
          if (o.pos < otherLastPos - 0.3) otherBack = Math.max(otherBack, otherLastPos - o.pos);
          otherLastPos = o.pos;
        }
        // Only once the reloaded page has a stream of its own: the old one goes on
        // reporting for a moment after the reload is asked for.
        const reloaded = (events.get(popped) ?? []).some((e) => e.t > poppedAt && e.tag === "HLS" && e.msg === "starting session");
        if (!inStepAt && reloaded && p && o && !p.paused && p.ready >= 3 && Math.abs(p.pos - o.pos) < 1) inStepAt = now;
      }
      const o = latest.get(other)!;
      const p = latest.get(popped)!;
      const said = (events.get(popped) ?? []).filter((e) => e.t >= poppedAt && /taking over a room|caught up with the room|catching up|driving it from|ahead of the room, waiting|start of the next segment/.test(e.msg)).map((e) => e.msg);
      say(`    ${said.join(" → ") || "—"}`);
      // Stops once it is playing again, on the reloaded page.
      const back = (events.get(popped) ?? []).filter((e) => e.t >= poppedAt);
      const startedAt = back.find((e) => e.tag === "HLS" && e.msg === "starting session")?.t ?? Infinity;
      const playingAt = back.find((e) => e.t >= startedAt && e.tag === "Video" && e.msg === "playing")?.t ?? Infinity;
      // Not the moment a seek of its own takes: that is a jump, not a stop.
      const stopsBack = back.filter((e) => e.t > playingAt && e.tag === "Video" && /buffer starved/.test(e.msg) &&
        e.data.paused === false && e.data.seeking !== true);
      say(`${otherStoppedMs < 1500 ? "PASS" : "FAIL"} the ${who === "host" ? "viewer" : "host"} played on (stopped ${(otherStoppedMs / 1000).toFixed(1)}s in all)`);
      say(`${otherBack === 0 ? "PASS" : "FAIL"} and was never sent back${otherBack ? ` (${otherBack.toFixed(1)}s)` : ""}`);
      const backWithinMs = comeBack === "long" ? 70_000 : slowBack ? 30_000 : 15_000;
      say(`${inStepAt && inStepAt - poppedAt < backWithinMs ? "PASS" : "FAIL"} the ${who} was back, playing in step, ${inStepAt ? `${((inStepAt - poppedAt) / 1000).toFixed(1)}s after it reloaded` : "never"}`);
      say(`${Math.abs(p.pos - o.pos) < 1 && !p.paused && !o.paused ? "PASS" : "FAIL"} and they play on together (${(p.pos - o.pos).toFixed(2)}s apart)`);
      say(`${stopsBack.length <= 1 ? "PASS" : "FAIL"} the ${who}, playing again, stops no more than once (${stopsBack.length})`);
      if (who === "host") {
        say(`${said.some((m) => /caught up with the room, driving it from here/.test(m)) ? "PASS" : "FAIL"} the host drives the room again once in step`);
        say(`${said.some((m) => /not caught up with the room in time/.test(m)) ? "FAIL" : "PASS"} and never from out of step`);
        // The viewer was the host while it was away, and its seek bar's frames
        // went with that on 12 October: none were left, and none came again.
        const viewerAgain = (events.get(other) ?? []).filter((e) => e.t >= poppedAt && e.tag === "Preview" && e.msg === "transfer accepted");
        say(`${viewerAgain.length === 0 ? "PASS" : "FAIL"} the viewer kept its preview frames through its turn as host (${viewerAgain.length} fetched again)`);
      }
      if (who === "host" && comeBack === "fast") {
        // Back, it no longer drives the stream — the viewer went on driving
        // it — and a rewind into what it has held the whole room on 13
        // October, twice, 2.7 and 0.8 s. It holds the room only for its
        // picture there, a moment, as the driver's own does (16 December).
        await pause(5_000);
        const from = latest.get("u-host")!.pos;
        const sampler = sampleBoth();
        const rewoundAt = Date.now();
        hostKey("ArrowLeft");
        await waitFor(() => { const h = latest.get("u-host"); return !!h && h.pos < from - 5 && !h.paused && h.ready >= 3; }, 15_000, "the host's rewind");
        await pause(3_000);
        sampler.stop();
        const hs = heldThenStopped(sampler.samples);
        const findMs = await findAllowedMs(rewoundAt);
        say(`${hs.heldMs <= SKIP_HOLD_MAX_MS + findMs && hs.stopped === 0 ? "PASS" : "FAIL"} back and not driving the stream, its rewind into what it holds holds the room only for its picture, a moment (${hs.heldMs} ms${findMs ? `, ${findMs} ms of it the viewer's usual find` : ""}, ${hs.stopped} stopped after)`);
        const h = latest.get("u-host")!;
        const v = latest.get("u-viewer")!;
        say(`${Math.abs(h.pos - v.pos) < 1 && !h.paused && !v.paused ? "PASS" : "FAIL"} and the viewer goes back with it (${(h.pos - v.pos).toFixed(2)}s apart)`);
      }
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      try { (hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined)?.sessionStorage.removeItem("pdt:test:poppedOut"); } catch { /* gone */ }
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host, alone in the room, popping the activity out. On 12 October the
   * transcode was killed as its socket closed — it was the last one out — and
   * the page that came back found nothing playing. Now the room is held for it
   * (sync.ts, holdEmptyRoom), with its clock where it stopped, and the page
   * that comes back goes on with the same stream, from there.
   */
  async function runAlonePopOut() {
    setRunning(true);
    const out: string[] = ["— the host popping the activity out with nobody else in the room —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      latest.clear();
      events.clear();
      await api("/api/test/reset?stream=copy4&event=1&eventS=200&previews=1");
      // The viewer's frame waits to be told to join, and never is.
      viewerQuery = "&latejoin";
      setHostOn(false);
      setFrames(nextFrames(currentGen));
      setHostOn(true);
      await waitFor(() => { const h = latest.get("u-host"); return !!h && !h.paused && h.pos > 20; }, 90_000, "the host 20s in");
      // Some way into the preview frames' passes as well.
      await pause(8_000);
      const before = latest.get("u-host")!.pos;
      const poppedAt = Date.now();
      const win = hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
      win?.sessionStorage.setItem("pdt:test:poppedOut", "1");
      win?.location.reload();
      say(`… the host reloaded at ${before.toFixed(1)}s, alone`);
      let backAt = 0;
      let backPos = NaN;
      while (Date.now() - poppedAt < 30_000) {
        await pause(200);
        const reloaded = (events.get("u-host") ?? []).some((e) => e.t > poppedAt && e.tag === "HLS" && e.msg === "starting session");
        const h = latest.get("u-host");
        if (!backAt && reloaded && h && !h.paused && h.ready >= 3) { backAt = Date.now(); backPos = h.pos; }
        if (backAt && Date.now() - backAt > 3_000) break;
      }
      const back = (events.get("u-host") ?? []).filter((e) => e.t >= poppedAt);
      const started = back.find((e) => e.tag === "HLS" && e.msg === "starting session");
      const landed = back.find((e) => /landing on the room clock/.test(e.msg));
      const afterBack = back.filter((e) => backAt && e.t > backAt);
      const stops = afterBack.filter((e) => e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false && e.data.seeking !== true);
      say(`    ${landed ? `landed at ${Number(landed.data.toS).toFixed(1)}s` : "no landing"}`);
      // Within a few seconds: the room told the moment its picture is ready,
      // not at its next heartbeat, which kept it waiting five.
      say(`${backAt && backAt - poppedAt < 3_000 ? "PASS" : "FAIL"} the film went on: the host was playing again ${backAt ? `${((backAt - poppedAt) / 1000).toFixed(1)}s after it reloaded` : "never"}`);
      say(`${Number.isFinite(backPos) && Math.abs(backPos - before) < 3 ? "PASS" : "FAIL"} from where it left (${Number.isFinite(backPos) ? backPos.toFixed(1) : "—"}s, left at ${before.toFixed(1)}s)`);
      say(`${started?.data.adopted === true ? "PASS" : "FAIL"} on the stream it left, not a new one (adopted ${String(started?.data.adopted)})`);
      say(`${stops.length === 0 ? "PASS" : "FAIL"} and it plays on without stopping (${stops.length})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = "";
      try { (hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined)?.sessionStorage.removeItem("pdt:test:poppedOut"); } catch { /* gone */ }
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  async function runCopySkip() {
    setRunning(true);
    const out: string[] = ["— the host skipping past what a copied film has measured —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const samples: Sample[] = [];
    let sampler = 0;
    try {
      await startOnce("stream=copy&event=1", {}, 60_000);
      await pause(4_000);
      const from = latest.get("u-host")!.pos;
      sampler = window.setInterval(() => {
        const host = latest.get("u-host");
        const viewer = latest.get("u-viewer");
        if (host && viewer) samples.push({ t: Date.now(), host, viewer });
      }, 200);
      for (let i = 0; i < 6; i++) hostKey("ArrowRight");
      const target = from + 60;
      say(`… skipping from ${from.toFixed(1)}s to about ${target.toFixed(0)}s`);
      await waitFor(() => {
        const h = latest.get("u-host");
        const v = latest.get("u-viewer");
        return h && v && !h.paused && !v.paused && h.pos > target - 3 && v.pos > target - 3;
      }, 40_000, "both to play from where the host skipped to");
      const restarted = (events.get("u-host") ?? []).some((e) => e.tag === "Seek" && /restarting transcode/.test(e.msg));
      say(`${restarted ? "PASS" : "FAIL"} the stream was rebuilt at the new place, as a skip past a copy's end is`);
      await pause(5_000);
      window.clearInterval(sampler);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`PASS both play from where the host skipped to (host at ${h.pos.toFixed(1)}s, viewer at ${v.pos.toFixed(1)}s)`);
      const wentBack = samples.filter((x, i) => i > 0 &&
        ((x.host.pos < target - 10 && samples[i - 1].host.pos >= target - 10) ||
         (x.viewer.pos < target - 10 && samples[i - 1].viewer.pos >= target - 10))).length;
      say(`${wentBack === 0 ? "PASS" : "FAIL"} and nobody goes back to where they skipped from (${wentBack})`);
      say(`${Math.abs(v.pos - h.pos) < 1 ? "PASS" : "FAIL"} together (${Math.abs(v.pos - h.pos).toFixed(2)}s apart)`);
      // What the viewer was told while the skip loaded.
      const told = samples.filter((x) => /Host is seeking…/.test(x.viewer.text)).length;
      const buffering = samples.filter((x) => /Buffering…/.test(x.viewer.text)).length;
      say(`${told > 0 && buffering === 0 ? "PASS" : "FAIL"} the viewer's screen says the host is seeking, not buffering (${told} and ${buffering} samples)`);
      // Its bar, while the skip loaded: at the place skipped to — the film
      // is two minutes — never back at the start, and never blank.
      const loadingBar = samples.filter((x) => x.viewer.loading !== null).map((x) => x.viewer.barPct);
      const offTarget = loadingBar.filter((p) => !(Math.abs(p - (target / 120) * 100) < 6)).length;
      say(`${loadingBar.length > 0 && offTarget === 0 ? "PASS" : "FAIL"} and its bar shows where the host skipped to all the while (${offTarget} of ${loadingBar.length} samples elsewhere${offTarget ? `: ${[...new Set(loadingBar.map((p) => p.toFixed(0)))].join(", ")}%` : ""})`);
      // Where the viewer's segment for the new place came from: the bot, not
      // left waiting on the host's.
      const landing = (events.get("u-viewer") ?? []).filter((e) => e.tag === "Load" && Number(e.data.seg) === Math.floor(target / 10)).pop();
      say(`the viewer's first segment at the new place: from ${landing?.data.from ?? "?"} in ${landing?.data.tookS ?? "?"}s`);
    } catch (err) {
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      say(`FAIL ${String(err)} (host at ${h?.pos.toFixed(1)}s ${h?.paused ? "paused" : "playing"}, viewer at ${v?.pos.toFixed(1)}s)`);
    } finally {
      window.clearInterval(sampler);
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host skipping past what a copied film has measured and pausing a
   * moment later, before the new place has loaded: once it has, both pictures
   * sit paused there, with no loading screen over them.
   */
  async function runSkipThenPause() {
    setRunning(true);
    const out: string[] = ["— the host skipping and pausing at once —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce("stream=copy&event=1", {}, 60_000);
      await pause(4_000);
      const from = latest.get("u-host")!.pos;
      for (let i = 0; i < 6; i++) hostKey("ArrowRight");
      const target = from + 60;
      await pause(1_900);
      hostKey(" ");
      say(`… skipped from ${from.toFixed(1)}s to about ${target.toFixed(0)}s and paused`);
      await pause(15_000);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      const screen = (r: Report) => (r.text.match(/Loading…|Buffering…|Host is seeking…/) ?? ["nothing"])[0];
      say(`${h.paused && v.paused ? "PASS" : "FAIL"} both paused (host ${h.paused ? "paused" : "playing"}, viewer ${v.paused ? "paused" : "playing"})`);
      say(`${Math.abs(h.pos - target) < 3 && Math.abs(v.pos - target) < 3 ? "PASS" : "FAIL"} where the host skipped to (host at ${h.pos.toFixed(1)}s, viewer at ${v.pos.toFixed(1)}s)`);
      say(`${h.ready >= 2 && v.ready >= 2 ? "PASS" : "FAIL"} with their pictures in (readyState ${h.ready} and ${v.ready})`);
      say(`${screen(h) === "nothing" && screen(v) === "nothing" ? "PASS" : "FAIL"} and no loading screen over them (host: ${screen(h)}, viewer: ${screen(v)})`);
      hostKey(" ");
      await waitFor(() => !latest.get("u-host")!.paused && !latest.get("u-viewer")!.paused, 15_000, "both to play on");
      await pause(3_000);
      const h2 = latest.get("u-host")!;
      const v2 = latest.get("u-viewer")!;
      say(`${Math.abs(v2.pos - h2.pos) < 1 ? "PASS" : "FAIL"} and they play on together when the host resumes (${Math.abs(v2.pos - h2.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * Next pressed while a skip is still loading: the title after it starts at
   * its beginning, for both, and as soon as any. The host's element kept the
   * place skipped to, past what the new title's playlist listed yet, and four
   * episodes running began 31 s in (live, 22 December).
   */
  async function runNextDuringSkip() {
    setRunning(true);
    const out: string[] = ["— the next title while a skip is loading —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce("stream=copy&event=1", {}, 60_000);
      await pause(3_000);
      await fetch("/api/test/flow?user=u-host&kbps=3000&latencyMs=700", { method: "POST" });
      const before = Date.now();
      for (let i = 0; i < 6; i++) hostKey("ArrowRight");
      const landing = (e: { t: number; tag: string; msg: string }) => e.t > before && e.tag === "Sync" && /landing on the room clock after a rebuild/.test(e.msg);
      await waitFor(() => !!events.get("u-host")?.some(landing), 15_000, "the skip's stream");
      const shown = latest.get("u-host")!.ready;
      const at = Date.now();
      (hostFrame.current?.contentWindow as unknown as { fixture?: { playTitle?: (k: string) => void } } | null)?.fixture?.playTitle?.("4343");
      const first = (user: string) => events.get(user)?.find((e) => e.t > at + 300 && e.tag === "Video" && e.msg === "playing");
      await waitFor(() => !!first("u-host") && !!first("u-viewer"), 45_000, "both playing the next title");
      const [h, v] = [first("u-host")!, first("u-viewer")!];
      say(`${shown < 2 ? "PASS" : "FAIL"} pressed before the skip's picture was in (readyState ${shown})`);
      say(`${Number(h.data.posS) < 1 && Number(v.data.posS) < 1 ? "PASS" : "FAIL"} the next title starts at its beginning (host at ${h.data.posS}s, viewer at ${v.data.posS}s)`);
      say(`${h.t - at < 12_000 ? "PASS" : "FAIL"} and as soon as any (${((h.t - at) / 1000).toFixed(1)}s)`);
      await pause(3_000);
      const [h2, v2] = [latest.get("u-host")!, latest.get("u-viewer")!];
      say(`${Math.abs(h2.pos - v2.pos) < 0.5 && !h2.paused && !v2.paused ? "PASS" : "FAIL"} and they play on together (${Math.abs(h2.pos - v2.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await fetch("/api/test/flow?user=u-host&kbps=0&latencyMs=0", { method: "POST" }).catch(() => {});
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A copied film with a four-second keyframe interval resumed 0.6s before the
   * end of its first segment: everybody lands on the next keyframe, so one
   * segment is enough to start on (Player's skipLanding, 21 October) — as soon
   * as from a point the first segment covers, together, and on a slow
   * connection too, starting once there is enough in hand and not stopping.
   * Until 16 December this checked the rule before that one, going back to
   * the keyframe the copy began at (0:40), which the landing on the next has
   * stood in front of since 21 October: it failed on every version since.
   */
  async function runKeyframeStart() {
    setRunning(true);
    const out: string[] = ["— a copy resumed in the last moments of its first segment —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const firstPlayAt = (user: string) => Number(events.get(user)?.find((e) => e.tag === "Video" && e.msg === "playing")?.data.posS ?? NaN);
    const landed = () => (events.get("u-host") ?? []).find((e) => e.tag === "Seek" && /landing on the next keyframe/.test(e.msg));
    /** Stopped, the two of them, in the few seconds after starting. */
    const stopsAfterStart = async () => {
      let stopped = 0;
      for (let i = 0; i < 25; i++) {
        await pause(200);
        const h = latest.get("u-host");
        const v = latest.get("u-viewer");
        if (h && v && (h.paused || v.paused || h.ready < 3)) stopped++;
      }
      return stopped;
    };
    /** Started 0.6 s before the first segment ends, at `speed`: where and how. */
    const lastMoments = async (what: string, speed: Record<string, number>, uploadKbps: number, coveredS: number | null) => {
      hostQuery = "&resume=43.4";
      /** How much later the viewer's playlists come than the host's, ms. */
      const LIST_MS = 400;
      const told = sampleBoth();
      const since = Date.now();
      // The viewer's playlists a moment slower than the host's start moving
      // on to its keyframe, as through Discord's proxy on 17 December. (The
      // start moving on after the viewer has asked for its first segment is
      // "Skip before a viewer's first segment": here the viewer hears of the
      // stream only once the host has landed.)
      // Each stream's segments at addresses of its own, as the bot's are:
      // the browser's cache doesn't answer for the last start's.
      const late = await startOnce("stream=copy4&event=1&sessionUrls=1", speed, uploadKbps, "", async () => {
        await api(`/api/test/flow?user=u-viewer&kbps=${speed["u-viewer"] ?? 0}&listMs=${LIST_MS}`);
      });
      const hostAt = firstPlayAt("u-host");
      const viewerAt = firstPlayAt("u-viewer");
      const land = landed();
      const toS = Number(land?.data.toS);
      say(`${what}, resumed at 0:43.4, 0.6s before it ends: started ${late.startS.toFixed(1)}s after play, host at ${hostAt.toFixed(2)}s, viewer at ${viewerAt.toFixed(2)}s, ${late.apartMs} ms apart`);
      say(`${land && toS > 43.4 && toS < 46.5 ? "PASS" : "FAIL"} the host lands on the next keyframe (${land ? `${land.data.fromS}s to ${toS}s` : "never"})`);
      say(`${land && Math.abs(hostAt - toS) < 0.5 && Math.abs(viewerAt - toS) < 0.5 ? "PASS" : "FAIL"} both start there`);
      // Nothing fetched for the place the start moved off: on 17 December a
      // viewer loaded from where the room had stood a moment before, 16 MB
      // the room never played, and came in 2.1 s behind it.
      const leftSeg = `seg${String(Math.floor(43.4 / 4)).padStart(3, "0")}.ts`;
      const movedOff = land && toS >= (Math.floor(43.4 / 4) + 1) * 4 - 0.05;
      const viewerGot = (await api("/api/test/served") as Served[]).filter((x) => x.user === "u-viewer" && x.at >= since)
        .sort((a, b) => (a.askedAt ?? a.at) - (b.askedAt ?? b.at));
      const left = movedOff ? viewerGot.filter((x) => x.seg === leftSeg) : [];
      const leftMB = left.reduce((n, x) => n + (x.sent ?? x.bytes ?? 0), 0) / 1e6;
      say(`${left.length === 0 ? "PASS" : "FAIL"} the viewer fetches nothing for where the start moved off (${movedOff ? `${leftSeg} ${left.length} times, ${leftMB.toFixed(1)} MB` : "it didn't move off a segment"})`);
      say(`    the viewer's downloads: ${viewerGot.slice(0, 8).map((x) => `${x.seg}${x.part ? ` ${x.part}` : ""} at ${(((x.askedAt ?? x.at) - since) / 1000).toFixed(1)}s`).join(", ") || "none"}`);
      if (coveredS !== null) say(`${late.startS < coveredS + 1 ? "PASS" : "FAIL"} as soon as from a point the first segment covers (${late.startS.toFixed(1)}s against ${coveredS.toFixed(1)}s)`);
      // Its first picture no sooner than its playlist lets it: the rest of the way, as ever.
      say(`${Math.abs(late.apartMs) < 700 + LIST_MS ? "PASS" : "FAIL"} together, the viewer's playlists ${LIST_MS} ms later (${late.apartMs} ms apart)`);
      await pause(1_000);
      const h2 = latest.get("u-host")!;
      const v2 = latest.get("u-viewer")!;
      say(`${Math.abs(v2.pos - h2.pos) < 0.5 ? "PASS" : "FAIL"} and together a moment later (${(v2.pos - h2.pos).toFixed(2)}s apart)`);
      if (Math.abs(v2.pos - h2.pos) >= 0.5) {
        // What the viewer did, for the why.
        const t0 = (events.get("u-viewer") ?? [])[0]?.t ?? 0;
        const did = (events.get("u-viewer") ?? []).filter((e) => /Sync|HLS|Seek|Video/.test(e.tag) && !/session effect|Codecs/.test(e.msg)).slice(0, 18);
        for (const e of did) say(`    ${((e.t - t0) / 1000).toFixed(2)}s ${e.tag} ${e.msg.slice(0, 80)} ${JSON.stringify(e.data).slice(0, 110)}`);
      }
      const stops = await stopsAfterStart();
      say(`${stops === 0 ? "PASS" : "FAIL"} and neither stops in the five seconds after (${stops} samples)`);
      told.stop();
      // The landing is the start, not a skip: on 17 December a resume read
      // "Host is seeking…" on the viewer's screen all through its loading.
      const seeking = told.samples.filter((x) => /(?:Co-host|Host) is seeking…/.test(x.viewer.text)).length;
      say(`${seeking === 0 ? "PASS" : "FAIL"} the viewer is never told the host is seeking for it (${seeking} samples)`);
    };
    try {
      const fast = { "u-host": 12_000, "u-viewer": 12_000 };
      hostQuery = "&resume=41";
      const covered = await startOnce("stream=copy4&event=1", fast, 60_000);
      const coveredAt = firstPlayAt("u-host");
      say(`fast, resumed at 0:41, 3s before its first segment ends: started ${covered.startS.toFixed(1)}s after play, at ${coveredAt.toFixed(2)}s`);
      say(`${Math.abs(coveredAt - 41) < 0.5 && !landed() ? "PASS" : "FAIL"} it starts where it was asked, three seconds being enough`);
      await lastMoments("fast", fast, 60_000, covered.startS);
      await lastMoments("slow", { "u-host": 6000, "u-viewer": 6000 }, 20_000, null);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host skipping ten seconds ahead, inside what both have buffered: no
   * loading screen, the room waiting only for the host's picture there, a
   * moment, and nobody stopping once going.
   */
  async function runBufferedSkip() {
    setRunning(true);
    const out: string[] = ["— a skip inside the buffer —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    let sampler: ReturnType<typeof sampleBoth> | null = null;
    try {
      await startOnce("", {});
      await pause(10_000);
      const from = latest.get("u-host")!.pos;
      sampler = sampleBoth();
      const skippedAt = Date.now();
      hostKey("ArrowRight");
      await pause(4_000);
      sampler.stop();
      const findMs = await findAllowedMs(skippedAt);
      const s = sampler.samples;
      const loadingHost = s.filter((x) => x.host.loading !== null).length;
      const loadingViewer = s.filter((x) => x.viewer.loading !== null).length;
      const hs = heldThenStopped(s);
      const told = s.filter((x) => /Host is seeking…/.test(x.viewer.text)).length;
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`… skipped from ${from.toFixed(1)}s; 4s later the host is at ${h.pos.toFixed(1)}s, the viewer at ${v.pos.toFixed(1)}s`);
      say(`${h.pos > from + 12 ? "PASS" : "FAIL"} the host skipped`);
      say(`${loadingHost + loadingViewer === 0 ? "PASS" : "FAIL"} no loading screen on either (host ${loadingHost}, viewer ${loadingViewer} of ${s.length} samples)`);
      say(`${hs.heldMs <= SKIP_HOLD_MAX_MS + findMs ? "PASS" : "FAIL"} the room waited only for the host's picture, a moment (${hs.heldMs} ms${findMs ? `, ${findMs} ms of it the viewer's usual find` : ""})`);
      say(`${hs.stopped === 0 ? "PASS" : "FAIL"} neither picture stopped once both moved (${hs.stopped})`);
      say(`${told > 0 ? "PASS" : "FAIL"} the viewer is told the host is seeking, in the corner (${told} samples)`);
      say(`${Math.abs(v.pos - h.pos) < 0.5 ? "PASS" : "FAIL"} together (${Math.abs(v.pos - h.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      sampler?.stop();
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host going back, in a copied film: twenty seconds, which the browser
   * keeps, and fifty, which the segment loader still holds in its memory. Both
   * as a skip inside the buffer: no loading screen, the room waiting only for
   * the host's picture, a moment, and nobody stopping once going.
   */
  async function runRewind() {
    setRunning(true);
    const out: string[] = ["— going back a little —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    let sampler: ReturnType<typeof sampleBoth> | null = null;
    const backBuffer = (user: string) => {
      const health = (events.get(user) ?? []).filter((e) => e.tag === "Health").pop();
      return health ? Number(health.data.posS) - Number(health.data.bufStartS) : NaN;
    };
    const rewind = async (presses: number) => {
      const from = latest.get("u-host")!.pos;
      sampler = sampleBoth();
      const rewoundAt = Date.now();
      for (let i = 0; i < presses; i++) hostKey("ArrowLeft");
      await pause(4_000);
      sampler.stop();
      const findMs = await findAllowedMs(rewoundAt);
      const x = sampler.samples;
      const loadingHost = x.filter((y) => y.host.loading !== null).length;
      const loadingViewer = x.filter((y) => y.viewer.loading !== null).length;
      const hs = heldThenStopped(x);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`back ${presses * 10}s from ${from.toFixed(1)}s: 4s later the host is at ${h.pos.toFixed(1)}s, the viewer at ${v.pos.toFixed(1)}s`);
      say(`${h.pos < from - presses * 10 + 6 ? "PASS" : "FAIL"} the host went back`);
      say(`${loadingHost + loadingViewer === 0 ? "PASS" : "FAIL"} no loading screen on either (host ${loadingHost}, viewer ${loadingViewer} of ${x.length} samples)`);
      say(`${hs.heldMs <= SKIP_HOLD_MAX_MS + findMs ? "PASS" : "FAIL"} the room waited only for the host's picture, a moment (${hs.heldMs} ms${findMs ? `, ${findMs} ms of it the viewer's usual find` : ""})`);
      say(`${hs.stopped === 0 ? "PASS" : "FAIL"} neither picture stopped once both moved (${hs.stopped})`);
      say(`${Math.abs(v.pos - h.pos) < 0.5 ? "PASS" : "FAIL"} together (${Math.abs(v.pos - h.pos).toFixed(2)}s apart)`);
    };
    try {
      await startOnce("stream=copy", {});
      await pause(34_000);
      say(`after half a minute, kept behind the playhead: host ${backBuffer("u-host").toFixed(0)}s, viewer ${backBuffer("u-viewer").toFixed(0)}s`);
      await rewind(2);
      await pause(40_000);
      await rewind(5);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (sampler as ReturnType<typeof sampleBoth> | null)?.stop();
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host going back fifty seconds, into what its segment loader holds,
   * its picture slow to show there — 0.46 s in 4K in Discord on 12 December,
   * the decode from the keyframe (sync-player ?heldMs=) — and its word a
   * while on the way to a viewer far away. The room goes straight on from the
   * skip and its clock runs from it; the host's picture, the room in truth, a
   * moment later. The viewer's picture, in before the host's word, waits on
   * its first frame for it: nothing stepped on to the clock, nothing stopped
   * once moving, no loading screen, in step with the host within 0.15 s. On
   * 12 December the viewer went 0.38 s on and stopped 0.28 s three seconds
   * later.
   */
  /**
   * And `heldMs` 1800: the host's picture 1.8 s on its way, as a rewind into
   * what its loader held took in Discord on 16 December. The room's clock ran
   * from the skip; the viewer waited 1.5 s for the host's word, judged by the
   * clock without it, went 2.5 s past where the host's picture was, and
   * waited there, 4.2 s stood in all. The room waits for the host's picture
   * now, and everybody starts from where it went together: neither starts
   * anywhere else, the viewer never catches up, and nobody sees a loading
   * screen for it (HELD_SKIP_QUIET_MS).
   */
  async function runSlowHostRewind(heldMs = 450) {
    setRunning(true);
    const out: string[] = [heldMs > 1000
      ? `— the host goes back, its picture ${(heldMs / 1000).toFixed(1)} s on its way there, the viewer far away —`
      : "— the host goes back, its picture slow to show there, the viewer far away —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const keepHost = hostQuery;
    const keepViewer = viewerQuery;
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    const rewind = async () => {
      const from = latest.get("u-host")!.pos;
      const at = Date.now();
      const sampler = sampleBoth();
      for (let i = 0; i < 5; i++) hostKey("ArrowLeft");
      await pause(10_000);
      sampler.stop();
      const x = sampler.samples;
      const loading = x.filter((y) => y.host.loading !== null || y.viewer.loading !== null).length;
      const settled = x.filter((y) => y.t >= at + 2_500);
      const worst = settled.reduce((m, y) => Math.max(m, Math.abs(posAt(y.viewer, y.t) - posAt(y.host, y.t))), 0);
      const ev = (events.get("u-viewer") ?? []).filter((e) => e.t > at && e.t < at + 10_000);
      // Its picture's moves once moving: a stop, or a step forward, more than
      // a quarter second after it started.
      let movingSince = 0;
      const jolts: string[] = [];
      for (const e of ev) {
        if (e.tag === "Video" && e.msg === "playing") movingSince = movingSince || e.t;
        else if (e.tag === "Video" && e.msg === "pause") {
          if (movingSince && e.t - movingSince > 250) jolts.push(`stopped ${e.t - movingSince} ms after it started`);
          movingSince = 0;
        } else if (e.tag === "Sync" && /^catching up with the room/.test(e.msg) && movingSince && e.t - movingSince > 250) {
          jolts.push(`stepped ${(Number(e.data.toS) - Number(e.data.fromS)).toFixed(2)}s on ${e.t - movingSince} ms after it started`);
        }
      }
      const held = ev.find((e) => e.tag === "Sync" && /before the host's word/.test(e.msg));
      const judged = ev.find((e) => e.tag === "Sync" && /judged against the room on the host's word/.test(e.msg));
      // Where each picture first moved after the rewind: the same place.
      const hostEv = (events.get("u-host") ?? []).filter((e) => e.t > at && e.t < at + 10_000);
      const firstPlaying = (list: typeof ev) => list.find((e) => e.tag === "Video" && e.msg === "playing");
      const hostStart = firstPlaying(hostEv);
      const viewerStart = firstPlaying(ev);
      const catchUps = ev.filter((e) => e.tag === "Sync" && /^catching up with the room/.test(e.msg));
      const h = latest.get("u-host")!;
      say(`back 50s from ${from.toFixed(1)}s: the host at ${h.pos.toFixed(1)}s 10s later`);
      say(`    the viewer's picture ${held ? `in before the host's word, held on it ${judged ? `${judged.data.waitedMs} ms, then ${Number(judged.data.behindS) >= 0 ? `${judged.data.behindS}s behind` : `${-Number(judged.data.behindS)}s ahead`}` : "(never judged)"}` : "in after the host's word"}`);
      say(`${h.pos < from - 40 + 10 ? "PASS" : "FAIL"} the host went back`);
      say(`${loading === 0 ? "PASS" : "FAIL"} no loading screen on either (${loading} of ${x.length} samples)`);
      say(`${jolts.length === 0 ? "PASS" : "FAIL"} the viewer's picture, once moving, neither stopped nor stepped on${jolts.length ? ` (${jolts.join("; ")})` : ""}`);
      say(`${worst <= 0.15 ? "PASS" : "FAIL"} in step with the host from 2.5 s on (at most ${worst.toFixed(2)}s apart)`);
      if (heldMs > 1000) {
        const apartS = hostStart && viewerStart ? Math.abs(Number(viewerStart.data.posS) - Number(hostStart.data.posS)) : Infinity;
        say(`${apartS <= 0.15 ? "PASS" : "FAIL"} both pictures start from the same place (host ${hostStart?.data.posS ?? "never"}s, viewer ${viewerStart?.data.posS ?? "never"}s)`);
        say(`${catchUps.length === 0 ? "PASS" : "FAIL"} the viewer never catches up past anything${catchUps.length ? ` (${catchUps.map((e) => `${e.data.fromS}s to ${e.data.toS}s`).join("; ")})` : ""}`);
      }
    };
    try {
      hostQuery = `&heldMs=${heldMs}&net=40,0`;
      viewerQuery = "&net=150,0";
      await startOnce("stream=copy", {});
      await pause(60_000);
      await rewind();
      await pause(50_000);
      await rewind();
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = keepHost;
      viewerQuery = keepViewer;
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The clocks set while the film plays, as a time service sets them:
   * Windows set the test PC's 1.0 to 1.3 s on every hour and a half or two on
   * 15 December. One set during "Host's rewind slow to show" had the host's
   * heartbeats stamped 1.19 s early for the rest of the check (its browser
   * went on by a round trip read before), the room ran that far ahead of the
   * host, and the viewer, judging its first picture after the second rewind
   * on the host's word, went 1.18 s on and stayed 1.14 s ahead of the host.
   * Here the server's clock is set 1.14 s on, then the viewer's own clock
   * 1.14 s on, then the host's 1.3 s back, the host rewinding after each as
   * that check does: the two in step within 0.15 s throughout.
   */
  async function runClockSet() {
    setRunning(true);
    const out: string[] = ["— the clocks set while the film plays —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const keepHost = hostQuery;
    const keepViewer = viewerQuery;
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    /** How far apart the two were at most over `ms`, from `fromMs` in. */
    const apart = async (ms: number, fromMs = 0) => {
      const sampler = sampleBoth();
      await pause(ms);
      sampler.stop();
      const at = sampler.samples.length ? sampler.samples[0].t + fromMs : 0;
      const x = sampler.samples.filter((y) => y.t >= at);
      return {
        worst: x.reduce((m, y) => Math.max(m, Math.abs(posAt(y.viewer, y.t) - posAt(y.host, y.t))), 0),
        loading: x.filter((y) => y.host.loading !== null || y.viewer.loading !== null).length,
        of: x.length,
      };
    };
    const playOn = async (what: string) => {
      const a = await apart(12_000);
      say(`${a.worst <= 0.15 && a.of > 50 ? "PASS" : "FAIL"} ${what}: in step playing on (at most ${a.worst.toFixed(2)}s apart over ${a.of} samples)`);
    };
    const rewind = async (what: string) => {
      const from = latest.get("u-host")!.pos;
      for (let i = 0; i < 5; i++) hostKey("ArrowLeft");
      const a = await apart(10_000, 2_500);
      const h = latest.get("u-host")!;
      say(`${h.pos < from - 40 + 10 ? "PASS" : "FAIL"} ${what}: the host went back (${from.toFixed(1)}s to ${h.pos.toFixed(1)}s)`);
      say(`${a.worst <= 0.15 && a.of > 40 ? "PASS" : "FAIL"} ${what}: in step from 2.5 s after the rewind (at most ${a.worst.toFixed(2)}s apart)`);
      say(`${a.loading === 0 ? "PASS" : "FAIL"} ${what}: no loading screen on either (${a.loading} of ${a.of} samples)`);
    };
    try {
      hostQuery = "&heldMs=450&net=40,0&clockSteps=120:-1300";
      viewerQuery = "&net=150,0&clockSteps=75:1140";
      const began = Date.now();
      await startOnce("stream=copy", {});
      const loadedS = (Date.now() - began) / 1000;
      await pause(Math.max(0, 25_000 - loadedS * 1000));
      await playOn("before any clock is set");
      await api("/api/test/server-clock?stepMs=1140");
      say("    the server's clock set 1.14 s on");
      await pause(8_000);
      await playOn("the server's clock set");
      await rewind("the server's clock set");
      // The viewer's own clock is set 75 s into its page.
      await pause(Math.max(0, began + 83_000 - Date.now()));
      say("    the viewer's clock set 1.14 s on");
      await playOn("the viewer's clock set");
      await rewind("the viewer's clock set");
      // The host's, 120 s into its page.
      await pause(Math.max(0, began + 128_000 - Date.now()));
      say("    the host's clock set 1.3 s back");
      await playOn("the host's clock set");
      await rewind("the host's clock set");
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await api("/api/test/server-clock?reset=1").catch(() => undefined);
      hostQuery = keepHost;
      viewerQuery = keepViewer;
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host far from the server, the viewer near it — as everybody is
   * through Discord's proxy, its way 0.13 s each way on 12 December. The host
   * starts as it hears the room run (after a resume, a co-host's skip, its
   * own wait), its way after the word: a viewer counting the start from the
   * word played that far ahead of it, and stopped for it a few seconds on.
   */
  async function runHostFarAway() {
    setRunning(true);
    const out: string[] = ["— the host far from the server, the viewer near it —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const keepHost = hostQuery;
    const keepViewer = viewerQuery;
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    const measure = async (label: string, act: () => Promise<void> | void) => {
      await act();
      const at = Date.now();
      const sampler = sampleBoth();
      await pause(10_000);
      sampler.stop();
      const x = sampler.samples;
      const settled = x.filter((y) => y.t >= at + 2_500);
      const worst = settled.reduce((m, y) => Math.max(m, Math.abs(posAt(y.viewer, y.t) - posAt(y.host, y.t))), 0);
      const ev = (events.get("u-viewer") ?? []).filter((e) => e.t > at && e.t < at + 10_000);
      let movingSince = 0;
      const jolts: string[] = [];
      for (const e of ev) {
        if (e.tag === "Video" && e.msg === "playing") movingSince = movingSince || e.t;
        else if (e.tag === "Video" && e.msg === "pause") {
          if (movingSince && e.t - movingSince > 250) jolts.push(`stopped ${e.t - movingSince} ms after it started`);
          movingSince = 0;
        } else if (e.tag === "Sync" && /^catching up with the room/.test(e.msg) && movingSince && e.t - movingSince > 250) {
          jolts.push(`stepped ${(Number(e.data.toS) - Number(e.data.fromS)).toFixed(2)}s on ${e.t - movingSince} ms after it started`);
        } else if (e.tag === "Sync" && /^ahead of the room on two heartbeats/.test(e.msg)) {
          jolts.push(`held ${e.data.aheadS}s for the room on its heartbeats`);
        }
      }
      const waited = ev.find((e) => e.tag === "Sync" && e.msg === "starting as the room gets here");
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${label}: the host at ${h.pos.toFixed(1)}s, the viewer at ${v.pos.toFixed(1)}s, 10s later${waited ? ` (the viewer waited ${waited.data.aheadS}s for the room's start: ${waited.data.why})` : ""}`);
      say(`${!h.paused && !v.paused ? "PASS" : "FAIL"} both playing`);
      say(`${jolts.length === 0 ? "PASS" : "FAIL"} the viewer's picture, once moving, neither stopped nor stepped on${jolts.length ? ` (${jolts.join("; ")})` : ""}`);
      say(`${worst <= 0.15 ? "PASS" : "FAIL"} in step with the host from 2.5 s on (at most ${worst.toFixed(2)}s apart)`);
    };
    try {
      hostQuery = "&net=150,0";
      viewerQuery = "&net=20,0";
      await startOnce("stream=copy", {});
      await pause(20_000);
      hostFixture()?.actions?.sendSetCoHost("u-viewer", true);
      await waitFor(() => latest.get("u-viewer")?.coHost, 10_000, "the viewer to be made co-host");
      await pause(5_000);
      await measure("the host pauses 3 s and resumes", async () => {
        hostKey(" ");
        await pause(3_000);
        hostKey(" ");
      });
      await measure("the co-host skips back 30 s", () => { for (let i = 0; i < 3; i++) viewerKey("ArrowLeft"); });
      await measure("the co-host pauses 3 s and resumes", async () => {
        viewerKey(" ");
        await pause(3_000);
        viewerKey(" ");
      });
      await measure("the host skips on 60 s", () => { for (let i = 0; i < 6; i++) hostKey("ArrowRight"); });
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = keepHost;
      viewerQuery = keepViewer;
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * What the loading screen says: "Host is seeking…" for a skip, and only a
   * skip — not the start of the next stream after one — and to a co-host too.
   */
  async function runSeekingWords() {
    setRunning(true);
    const out: string[] = ["— who is told the host is seeking —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    let sampler: ReturnType<typeof sampleBoth> | null = null;
    const playing = () => {
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      return h && v && !h.paused && !v.paused && h.ready >= 3 && v.ready >= 3;
    };
    try {
      await startOnce("stream=copy&event=1", {}, 60_000);
      await pause(3_000);
      hostKey("ArrowRight");
      await pause(3_000);
      // A new stream, with a skip behind it in this room.
      sampler = sampleBoth();
      hostFixture()?.newStream?.();
      await pause(2_500);
      await waitFor(playing, 40_000, "both to play the new stream");
      sampler.stop();
      const said = new Set(sampler.samples.map((x) => x.viewer.loading).filter(Boolean));
      say(`the viewer's loading screen while the next stream started: ${[...said].join(", ") || "never up"}`);
      say(`${!said.has("Host is seeking…") ? "PASS" : "FAIL"} doesn't say the host is seeking when the host has started a stream`);
      say(`${said.has("Loading…") ? "PASS" : "FAIL"} it says it is loading`);

      // The viewer made a co-host, and the host skipping past what is measured.
      hostFixture()?.actions?.sendSetCoHost("u-viewer", true);
      await pause(3_000);
      sampler = sampleBoth();
      for (let i = 0; i < 6; i++) hostKey("ArrowRight");
      await pause(1_500);
      await waitFor(playing, 40_000, "both to play from the skip");
      sampler.stop();
      const coSaid = new Set(sampler.samples.map((x) => x.viewer.loading).filter(Boolean));
      say(`the co-host's loading screen through the host's skip: ${[...coSaid].join(", ") || "never up"}`);
      say(`${coSaid.has("Host is seeking…") ? "PASS" : "FAIL"} a co-host is told the host is seeking`);
      say(`${!coSaid.has("Buffering…") ? "PASS" : "FAIL"} not that it is buffering`);

      // The co-host skips, and the host straight after it, as on 17 December:
      // each told of the other's, never of the other's over its own, and the
      // co-host's bar going where the host went.
      await pause(3_000);
      sampler = sampleBoth();
      for (let i = 0; i < 6; i++) viewerKey("ArrowRight");
      await pause(700);
      const hostSkipAt = Date.now();
      for (let i = 0; i < 6; i++) hostKey("ArrowRight");
      await pause(1_500);
      await waitFor(playing, 40_000, "both to play from the host's skip");
      await pause(1_000);
      sampler.stop();
      const afterHost = sampler.samples.filter((x) => x.t > hostSkipAt + 300);
      const hostToldCo = afterHost.filter((x) => /Co-host is seeking…/.test(x.host.text)).length;
      say(`${hostToldCo === 0 ? "PASS" : "FAIL"} the host, skipping after its co-host, is never told the co-host is seeking over its own skip (${hostToldCo} samples)`);
      const coToldHost = sampler.samples.filter((x) => x.t > hostSkipAt && /Host is seeking…/.test(x.viewer.text)).length;
      const coToldCo = afterHost.filter((x) => /Co-host is seeking…/.test(x.viewer.text)).length;
      say(`${coToldHost > 0 && coToldCo === 0 ? "PASS" : "FAIL"} the co-host is told it is the host seeking (${coToldHost} samples), never the co-host (${coToldCo})`);
      const endPct = latest.get("u-host")!.barPct;
      const loadingBar = afterHost.filter((x) => x.viewer.loading !== null || x.viewer.paused).map((x) => x.viewer.barPct);
      const off = loadingBar.filter((p) => Math.abs(p - endPct) > 6).length;
      say(`${off === 0 ? "PASS" : "FAIL"} and the co-host's bar shows where the host went while it loads (${off} of ${loadingBar.length} samples elsewhere${off ? `: ${[...new Set(loadingBar.map((p) => p.toFixed(0)))].join(", ")}% against ${endPct.toFixed(0)}%` : ""})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      sampler?.stop();
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host's screen leaving HDR mid-film, as Windows' HDR switched off does:
   * the host goes onto a stream mapped for SDR — one of its own, or, with the
   * viewer's screen in SDR all along, the one the viewer is on — and the room
   * waits at the host's last picture while it comes. The host goes on from
   * exactly there: nothing skipped for the load, nor gone back to the new
   * stream's keyframe (on 29 October the room ran on 1.2 s while the host
   * loaded, and everybody went back 2.4 s to the keyframe). The viewer is
   * never sent back, and is told the host is reloading.
   */
  async function runHostLeavesHdr(viewerInSdr: boolean) {
    setRunning(true);
    const out: string[] = [viewerInSdr
      ? "— the host's screen leaves HDR, onto the stream the viewer, in SDR, is on —"
      : "— the host's screen leaves HDR mid-film —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    let sampler: ReturnType<typeof sampleBoth> | null = null;
    const playing = (r: Report | undefined) => !!r && !r.paused && r.ready >= 3;
    try {
      hostQuery = "&hdrScreen";
      viewerQuery = viewerInSdr ? "" : "&hdrScreen";
      // A copy with a keyframe every four seconds, a new one's playlist a
      // second and a half in coming, as Plex's are.
      await startOnce("stream=copy4&event=1&hevc=1&hdr=1&manifestMs=1500", {}, 0, "",
        // Its stream is mapped for its screen, as the bot's is.
        viewerInSdr ? async () => { await api("/api/test/nohdr?user=u-viewer"); } : undefined);
      await pause(12_000);
      sampler = sampleBoth();
      await pause(1_000);
      await api("/api/test/nohdr?user=u-host");
      const leftAt = Date.now();
      (hostFixture() as { leaveHdr?: () => void } | null | undefined)?.leaveHdr?.();
      await pause(2_000);
      await waitFor(() => playing(latest.get("u-host")) && playing(latest.get("u-viewer")), 40_000, "both to play on");
      await pause(5_000);
      sampler.stop();
      const after = sampler.samples.filter((x) => x.t >= leftAt);
      // Where the host's picture stopped, and where it went on from.
      const all = sampler.samples;
      const from = all.findIndex((x) => x.t >= leftAt - 300);
      const stopAt = all.findIndex((x, i) => i >= from && !playing(x.host));
      const stopS = stopAt > 0 ? all[stopAt - 1].host.pos : NaN;
      const resumed = (events.get("u-host") ?? []).find((e) => e.t >= leftAt && e.tag === "Video" && e.msg === "playing");
      const resumeS = Number(resumed?.data.posS ?? NaN);
      const moved = (events.get("u-host") ?? []).filter((e) => e.t >= leftAt &&
        /^starting a stream for these tracks$|^moving onto this stream's transcode$/.test(e.msg)).map((e) => e.msg);
      const held = (events.get("u-host") ?? []).find((e) => e.t >= leftAt && /rebuilt mid-film/.test(e.msg));
      say(`    the host ${moved.join(", ") || "never moved"}; ${held ? `told the room to wait at ${Number(held.data.atS).toFixed(2)}s` : "never told the room to wait"}`);
      const wanted = viewerInSdr ? "moving onto this stream's transcode" : "starting a stream for these tracks";
      say(`${moved.includes(wanted) ? "PASS" : "FAIL"} the host goes onto ${viewerInSdr ? "the viewer's stream" : "a stream of its own"}`);
      say(`    the host's picture stopped at ${stopS.toFixed(2)}s and went on from ${resumeS.toFixed(2)}s`);
      const gapS = resumeS - stopS;
      say(`${gapS <= 0.4 ? "PASS" : "FAIL"} the host skips nothing for the load (${gapS.toFixed(2)}s on)`);
      say(`${gapS >= -0.2 ? "PASS" : "FAIL"} nor goes back to what it has shown (${gapS.toFixed(2)}s)`);
      // The host's picture after that never goes back, nor jumps on.
      const steps = (who: "host" | "viewer") => {
        let back = 0;
        let on = 0;
        for (let i = 1; i < after.length; i++) {
          const a = after[i - 1][who];
          const b = after[i][who];
          if (!playing(a) || !playing(b)) continue;
          const d = b.pos - a.pos - (after[i].t - after[i - 1].t) / 1000;
          back = Math.min(back, d);
          on = Math.max(on, d);
        }
        return { back, on };
      };
      for (const who of ["host", "viewer"] as const) {
        const { back, on } = steps(who);
        say(`${back > -0.3 ? "PASS" : "FAIL"} the ${who} is never sent back (${back.toFixed(2)}s at most)`);
        say(`${on < 0.6 ? "PASS" : "FAIL"} nor jumped on (${on.toFixed(2)}s at most)`);
      }
      // While its loading screen is up, if the wait is long enough for it —
      // onto a stream already running, it often isn't.
      const said = new Set(after.map((x) => x.viewer.loading).filter(Boolean));
      const viewerHeldMs = after.filter((x) => !playing(x.viewer)).length * 100;
      const toldWell = said.has("Host is reloading the video…") ? [...said].every((m) => m === "Host is reloading the video…")
        : said.size === 0 && viewerHeldMs < 1_500;
      say(`${toldWell ? "PASS" : "FAIL"} the viewer is told the host is reloading (${[...said].join(", ") || `nothing, held ${(viewerHeldMs / 1000).toFixed(1)}s`})`);
      // What it said when, from the host's screen leaving HDR: on the first
      // run on 29 October it said "Buffering…", and never again in five.
      if (!toldWell) {
        let last = "";
        const changes: string[] = [];
        for (const x of after) {
          const now = `${x.viewer.loading ?? "-"}${x.viewer.paused ? " paused" : ""}${x.viewer.waiting ? " waiting" : ""}`;
          if (now !== last) changes.push(`${((x.t - leftAt) / 1000).toFixed(1)}s ${now}`);
          last = now;
        }
        say(`    ${changes.slice(0, 16).join(" → ")}`);
      }
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(h.pos - v.pos) < 1 && playing(h) && playing(v) ? "PASS" : "FAIL"} and they play on together (${(h.pos - v.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      sampler?.stop();
      hostQuery = "";
      viewerQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * Everything the two players say while a film plays — on the loading
   * screen, over the held frame of a switch, in the corner — through each
   * thing the host or the viewer does, pressed in their own menus: what each
   * must be told, and nothing else, and nothing left up once the picture is
   * back. Each player's downloads are held back a moment at every change, so
   * what is said while it loads is up long enough to be seen.
   */
  async function runMessages() {
    setRunning(true);
    const out: string[] = ["— what each player is told —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const SAID = /Host is switching (?:audio|subtitles|quality)…|Switching (?:audio|subtitles|quality)…|(?:Host is r|R)eloading the video…|(?:Co-host|Host) is seeking…|Host paused the video|Waiting for host…|Loading…|Buffering…|Catching up to host · \d+ s|Host paused · Catching up to host · \d+%|Stream interrupted — Reconnecting\.\.\.|Stream lost|Reconnecting to the watch party…|Connection lost|Playback error[^\n]*/g;
    const saidIn = (r: Report) => r.text.match(SAID) ?? [];
    const press = (who: "host" | "viewer", labels: string[]) =>
      (who === "host" ? hostFrame : viewerFrame).current?.contentWindow?.postMessage({ kind: "press", press: labels }, "*");
    const hold = (ms: number) => Promise.all([api(`/api/test/stall?user=u-host&ms=${ms}`), api(`/api/test/stall?user=u-viewer&ms=${ms + 1000}`)]);
    const quiet = (r: Report | undefined) => !!r && !r.paused && r.ready >= 3 && saidIn(r).length === 0;
    /** Both playing, with nothing said, for two seconds on end. */
    const settled = async (what: string) => {
      let since = 0;
      await waitFor(() => {
        if (!quiet(latest.get("u-host")) || !quiet(latest.get("u-viewer"))) since = 0;
        else if (!since) since = Date.now();
        return since && Date.now() - since > 2000;
      }, 45_000, `both to play on with nothing on screen after ${what}`);
    };
    const list = (s: Set<string>) => [...s].join(", ") || "nothing";
    /**
     * One thing done, and what each player said from then until both play
     * on: only what is allowed, and the one it is about, when there is one.
     */
    const phase = async (what: string, act: () => unknown, allowed: { host: string[]; viewer: string[] }) => {
      const sampler = sampleBoth();
      try {
        await act();
        await pause(1_500);
        await settled(what);
      } catch (err) {
        const h = latest.get("u-host");
        const v = latest.get("u-viewer");
        say(`FAIL ${what}: ${String(err)} — host says ${list(new Set(h ? saidIn(h) : []))}, viewer says ${list(new Set(v ? saidIn(v) : []))}`);
      } finally {
        sampler.stop();
      }
      const seen = { host: new Set<string>(), viewer: new Set<string>() };
      for (const x of sampler.samples) {
        for (const m of saidIn(x.host)) seen.host.add(m);
        for (const m of saidIn(x.viewer)) seen.viewer.add(m);
      }
      for (const who of ["host", "viewer"] as const) {
        const extra = [...seen[who]].filter((m) => !allowed[who].includes(m));
        const main = allowed[who][0];
        // A title's start: "Loading…" while its own picture loads, or, its
        // picture in first (from its cache), "Waiting for host…" — either.
        const mains = allowed[who].includes("Waiting for host…") ? allowed[who] : main ? [main] : [];
        // "Waiting for host…" only with enough in hand to go on itself: short
        // of that, the wait is its own too (15 December).
        const early = who === "viewer" ? sampler.samples.filter((x) => /Waiting for host…/.test(x.viewer.text) && x.viewer.own !== "ready").length : 0;
        if (early > 0) say(`FAIL ${what}: the viewer said "Waiting for host…" short of enough in hand itself (${early} samples)`);
        // The bar at the film's place while a stream is replaced, never at 0:00
        // (23 December: a change of quality showed 0:00 through its loading).
        if (allowed[who].some((m) => /switching/i.test(m))) {
          const loading = sampler.samples.filter((x) => x[who].loading !== null);
          const atStart = loading.filter((x) => !(x[who].barPct > 1)).length;
          say(`${atStart === 0 ? "PASS" : "FAIL"} ${what}: the ${who}'s bar stays at the film's place (${atStart} of ${loading.length} samples at the start)`);
        }
        const ok = early === 0 && extra.length === 0 && (mains.length === 0 || mains.some((m) => seen[who].has(m)));
        say(`${ok ? "PASS" : "FAIL"} ${what}: the ${who} is told ${list(seen[who])}${allowed[who].length ? "" : " (should be nothing)"}${!ok && main && !seen[who].has(main) ? ` — never "${main}"` : ""}`);
        if (ok) continue;
        // What it said when, and what it was doing: each change.
        const t0 = sampler.samples[0]?.t ?? 0;
        let last = "";
        const changes: string[] = [];
        for (const x of sampler.samples) {
          const r = x[who];
          const now = `${saidIn(r).join("+") || "-"}${r.paused ? " paused" : ""}${r.waiting ? " waiting" : ""}`;
          if (now !== last) changes.push(`${((x.t - t0) / 1000).toFixed(1)}s ${now}`);
          last = now;
        }
        say(`    ${changes.slice(0, 24).join(" → ")}`);
      }
    };
    try {
      // The viewer's picture in before the host's: it waits for the host's, and says so.
      // Each stream's segments at addresses of its own, as the bot's are: a
      // switch served what the last stream left in the player's memory is done
      // in a tenth of a second with nothing to say, the stall notwithstanding
      // — the viewer's own audio, on 11 December. And fresh ones, for what an
      // earlier run left in the browser's cache.
      // With the notes the bot writes into every stream (routes/plex.ts
      // streamNotes): an 8 Mbps copy. The player changes quality only once
      // they say what the stream is (qualityChangesStream); without them this
      // check's quality changes were never made, since 4 November.
      await phase("starting the film", () => startOnce("stream=copy4&event=1&fresh=1&sessionUrls=1&notes=1", {}), { host: ["Loading…"], viewer: ["Loading…", "Waiting for host…"] });
      await pause(3_000);
      await phase("the host switches audio", async () => { await hold(2_000); press("host", ["Audio & Subtitles", "Audio", "Français (AAC Stereo)"]); },
        { host: ["Switching audio…"], viewer: ["Host is switching audio…"] });
      await phase("the host turns on a subtitle the players draw", () => press("host", ["Audio & Subtitles", "Subtitles", "English (SRT)"]),
        { host: [], viewer: [] });
      // The viewer: the skip, and once its own picture is in, the host's wait (17 December).
      await phase("the host skips past what the copy has measured", async () => { await hold(2_000); for (let i = 0; i < 4; i++) hostKey("ArrowRight"); },
        { host: ["Loading…", "Buffering…"], viewer: ["Host is seeking…", "Waiting for host…"] });
      await phase("the host picks a subtitle that is burned in", async () => { await hold(2_000); press("host", ["Audio & Subtitles", "Subtitles", "English (PGS)"]); },
        { host: ["Switching subtitles…"], viewer: ["Host is switching subtitles…"] });
      await phase("the host turns subtitles off", async () => { await hold(2_000); press("host", ["Audio & Subtitles", "Subtitles", "None"]); },
        { host: ["Switching subtitles…"], viewer: ["Host is switching subtitles…"] });
      await phase("the host pauses and plays on", async () => {
        hostKey(" ");
        await pause(2_500);
        hostKey(" ");
      }, { host: [], viewer: ["Host paused the video"] });
      await phase("the viewer switches its own audio", async () => { await hold(2_000); press("viewer", ["Audio & Subtitles", "Audio", "English (AAC Stereo)"]); },
        { host: [], viewer: ["Switching audio…"] });
      // Quality is everyone's own, the host's too — but the room is the
      // host's, and waits for the host's stream to come back.
      // The copy is 8 Mbps: up to 8 is the same copy, and nothing is said
      // (Rain Man and Snowden sat a minute under "Switching quality…" for one
      // on 4 November, run 29).
      await phase("the host picks a quality its copy is already under", async () => { await hold(2_000); press("host", ["Audio & Subtitles", "Quality", "Up to 8 Mbps"]); },
        { host: [], viewer: [] });
      await phase("the host picks a lower quality", async () => { await hold(2_000); press("host", ["Audio & Subtitles", "Quality", "Up to 4 Mbps"]); },
        { host: ["Switching quality…"], viewer: ["Host is switching quality…"] });
      await phase("the host starts another title", async () => {
        await hold(2_000);
        (hostFrame.current?.contentWindow as unknown as { fixture?: { playTitle?: (k: string) => void } } | null)?.fixture?.playTitle?.("4343");
      }, { host: ["Loading…"], viewer: ["Loading…", "Waiting for host…"] });
      await pause(3_000);
      await phase("the viewer picks a lower quality", async () => { await hold(2_000); press("viewer", ["Audio & Subtitles", "Quality", "Up to 4 Mbps"]); },
        { host: [], viewer: ["Switching quality…"] });
      await phase("the host goes back to the first title", async () => {
        await hold(2_000);
        (hostFrame.current?.contentWindow as unknown as { fixture?: { playTitle?: (k: string) => void } } | null)?.fixture?.playTitle?.("4242");
      }, { host: ["Loading…"], viewer: ["Loading…", "Waiting for host…"] });
      const missing = [...(events.get("u-host") ?? []), ...(events.get("u-viewer") ?? [])].filter((e) => e.tag === "Fixture" && e.msg === "no such button");
      if (missing.length) say(`FAIL buttons not found: ${missing.map((e) => e.data.label).join(", ")}`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A subtitle inside the file, drawn while it is still being read — the test
   * server reads it from the start at three film seconds a second, and around
   * anywhere a player is a moment after it asks, as the bot does (see
   * subtitleRead in sync-room-server.ts). On each player, sample by sample:
   * the line for wherever the picture is, from the start, after a skip to
   * somewhere nothing has been read, and nothing in the quiet between lines;
   * "Loading subtitles…" only where its lines haven't come, and briefly.
   */
  async function runSubtitleReads() {
    setRunning(true);
    const out: string[] = ["— a subtitle Plex is still reading —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const press = (who: "host" | "viewer", labels: string[]) =>
      (who === "host" ? hostFrame : viewerFrame).current?.contentWindow?.postMessage({ kind: "press", press: labels }, "*");
    /** Each player's picture against the lines — one every three seconds, two
     *  long — for `ms`, with "Loading subtitles…" allowed up for `loadingMs`. */
    const watch = async (what: string, ms: number, loadingMs: number) => {
      const sampler = sampleBoth();
      await pause(ms);
      sampler.stop();
      for (const who of ["host", "viewer"] as const) {
        let shown = 0;
        let between = 0;
        let loading = 0;
        const missing: string[] = [];
        const extra: string[] = [];
        let last = 0;
        for (const x of sampler.samples) {
          const r = x[who];
          const dt = last ? x.t - last : 0;
          last = x.t;
          if (r.paused || r.ready < 3 || r.loading) continue;
          const waiting = r.text.includes("Loading subtitles…");
          if (waiting) loading += dt;
          const n = Math.floor(r.pos / 3);
          const into = r.pos - n * 3;
          if (into >= 0.35 && into <= 1.75) {
            if (new RegExp(`\\bLine ${n + 1}\\b`).test(r.text)) shown++;
            else if (!waiting) missing.push(`${r.pos.toFixed(1)}s`);
          } else if (into >= 2.25 && into <= 2.75) {
            between++;
            const up = r.text.match(/\bLine \d+\b/);
            if (up) extra.push(`${up[0]} at ${r.pos.toFixed(1)}s`);
          }
        }
        const ok = shown > 0 && missing.length === 0 && extra.length === 0 && loading <= loadingMs;
        say(`${ok ? "PASS" : "FAIL"} ${what}: the ${who} showed the right line ${shown} times, nothing between lines ${between - extra.length} of ${between}` +
          `, "Loading subtitles…" for ${(loading / 1000).toFixed(1)}s (up to ${(loadingMs / 1000).toFixed(1)}s allowed)` +
          (missing.length ? ` — no line at ${missing.slice(0, 8).join(", ")}` : "") +
          (extra.length ? ` — up between lines: ${extra.slice(0, 5).join(", ")}` : ""));
      }
    };
    try {
      // From no subtitle, whatever the last run left chosen: the host's
      // player keeps its choices where this page can reach them.
      localStorage.removeItem("pdt:titleTracks:v1");
      localStorage.setItem("pdt:subtitlePref", JSON.stringify({ off: true }));
      // What is checked is the page's text, which the subtitle layer updates
      // once a frame: kept going when the browser isn't drawing this one.
      await startOnce("stream=copy4&event=1&subPace=3", {}, 0, "&timerFrames");
      await pause(2_000);
      press("host", ["Audio & Subtitles", "Subtitles", "English (in the file)"]);
      await pause(1_500);
      await watch("from the start, as it is read", 9_000, 0);
      for (let i = 0; i < 5; i++) hostKey("ArrowRight");
      await watch("after the host skips fifty seconds ahead, past what has been read", 16_000, 1_500);
      press("host", ["Audio & Subtitles", "Subtitles", "None"]);
      await pause(1_500);
      const missing = [...(events.get("u-host") ?? []), ...(events.get("u-viewer") ?? [])].filter((e) => e.tag === "Fixture" && e.msg === "no such button");
      if (missing.length) say(`FAIL buttons not found: ${missing.map((e) => e.data.label).join(", ")}`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /** A download the test server answered — see /api/test/served. */
  type Served = { user: string; seg: string; at: number; heldMs: number; part?: string; bytes?: number; ms?: number; sent?: number; cut?: boolean; askedAt?: number; hit?: boolean };

  /**
   * A viewer joining while the host is well ahead, everybody's downloads
   * sharing one upload as they share the bot's. On 13 October each join, and
   * each return from a pop-out, had a third to half of the bot's upload beside
   * a player filling its buffer up to two minutes ahead at full speed, and took
   * 12 to 34 seconds to be back in the film. The host eases off now while the
   * viewer is short of picture.
   */
  async function runJoinWhileAhead() {
    setRunning(true);
    const out: string[] = ["— a viewer joining while the host is well ahead, on one shared upload —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      latest.clear();
      events.clear();
      await api("/api/test/reset?stream=copy4long&event=1&eventS=300");
      // Twice the film's own speed, for everybody together.
      await api("/api/test/upload?kbps=16000");
      viewerQuery = "&latejoin";
      setHostOn(false);
      setFrames(nextFrames(currentGen));
      setHostOn(true);
      /** How far past its picture the host has had its segments, seconds. */
      const hostAheadS = async () => {
        const h = latest.get("u-host");
        if (!h) return 0;
        const got = new Set((await api("/api/test/served") as Served[]).filter((s) => s.user === "u-host" && !s.cut).map((s) => s.seg));
        let i = Math.floor(h.pos / 4);
        while (got.has(`seg${String(i).padStart(3, "0")}.ts`)) i++;
        return i * 4 - h.pos;
      };
      // As players are, a while into a film: well over a minute ahead.
      for (const end = Date.now() + 180_000; ; await pause(1000)) {
        const h = latest.get("u-host");
        if (h && !h.paused && h.pos > 20 && await hostAheadS() >= 80) break;
        if (Date.now() > end) throw new Error("timed out waiting for the host to be 80s ahead");
      }
      const joinedAt = Date.now();
      say(`… the host ${(await hostAheadS()).toFixed(0)}s ahead at ${latest.get("u-host")!.pos.toFixed(0)}s: the viewer joins`);
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "press", press: ["Join"] }, "*");
      const firstAt = await waitFor(() => firstPlay("u-viewer"), 60_000, "the viewer to play");
      // Until the viewer has picture enough again, or a minute.
      const enoughAt = await waitFor(() => (events.get("u-viewer") ?? []).find((e) => e.t > joinedAt && /no longer short of picture/.test(e.msg))?.t, 60_000, "the viewer to have picture enough")
        .catch(() => null);
      await pause(5_000);
      // The host eases off until the two are about level (lib/evenShare, 17
      // December), the viewer's picture enough or not: as long as that takes.
      await waitFor(() => (events.get("u-host") ?? []).some((e) => e.t > joinedAt && /back to downloading at full speed/.test(e.msg)), 90_000, "the host back at full speed")
        .catch(() => null);
      const served = await api("/api/test/served") as Served[];
      const viewer = (events.get("u-viewer") ?? []).filter((e) => e.t >= joinedAt);
      const host = (events.get("u-host") ?? []).filter((e) => e.t >= joinedAt);
      const easedAt = host.find((e) => /easing off the bot/.test(e.msg))?.t ?? null;
      // What each had of the upload until the viewer's first frame: each
      // download's bytes, spread over its time.
      const bytesOf = (user: string, from: number, to: number) => served.filter((s) => s.user === user && s.askedAt !== undefined).reduce((sum, s) => {
        const start = s.askedAt! + s.heldMs;
        const overlap = Math.max(0, Math.min(s.at, to) - Math.max(start, from));
        return sum + (s.at > start ? ((s.sent ?? 0) * overlap) / (s.at - start) : 0);
      }, 0);
      const backAt = host.find((e) => /back to downloading at full speed/.test(e.msg))?.t ?? null;
      const shareOf = (from: number, to: number) => {
        const v = bytesOf("u-viewer", from, to);
        return v / Math.max(1, v + bytesOf("u-host", from, to));
      };
      const firstShare = shareOf(joinedAt, firstAt);
      // While the host eased off, once what it had under way was in.
      const easedFrom = (easedAt ?? joinedAt) + 3000;
      const easedTo = Math.min(enoughAt ?? Infinity, backAt ?? Infinity, Date.now());
      const easedShare = easedTo > easedFrom ? shareOf(easedFrom, easedTo) : NaN;
      say(`viewer's first frame ${((firstAt - joinedAt) / 1000).toFixed(1)}s after joining, with ${(firstShare * 100).toFixed(0)}% of the upload until then; picture enough ${enoughAt ? `${((enoughAt - joinedAt) / 1000).toFixed(1)}s after` : "never said"}`);
      say(`${easedAt ? "PASS" : "FAIL"} the host eases off the bot while the viewer is short of picture`);
      say(`${easedShare >= 0.8 ? "PASS" : "FAIL"} and the viewer has the upload meanwhile (${Number.isFinite(easedShare) ? (easedShare * 100).toFixed(0) : "—"}%, ${(firstShare * 100).toFixed(0)}% until its first frame)`);
      const stops = viewer.filter((e) => e.t > firstAt && e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false && e.data.seeking !== true);
      const past = viewer.filter((e) => /going past it/.test(e.msg));
      const jumps = viewer.filter((e) => /heartbeat drift correction/.test(e.msg));
      say(`${past.length === 0 && jumps.length === 0 ? "PASS" : "FAIL"} the viewer is never jumped ahead (${past.length} past the room, ${jumps.length} to it)`);
      say(`${stops.length <= 1 ? "PASS" : "FAIL"} and stops no more than once after it starts (${stops.length})`);
      const hostStops = host.filter((e) => e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false && e.data.seeking !== true);
      say(`${hostStops.length === 0 ? "PASS" : "FAIL"} the host never stops (${hostStops.length})`);
      // Once the viewer has picture enough — or its own is down to what it keeps whatever happens.
      const back = host.find((e) => /back to downloading at full speed/.test(e.msg));
      const backInHand = Number(back?.data.inHandS ?? NaN);
      // Level: the host's lead over the one with least (lib/evenShare HOST_LEAD_S), or a server that doesn't say.
      const backLeast = Number(back?.data.leastS ?? NaN);
      const level = Number.isFinite(backLeast) ? backInHand - backLeast <= 10 + 2 : !!enoughAt && !!backAt && backAt >= enoughAt - 1000;
      say(`${easedAt && backAt && (level || backInHand < 26) ? "PASS" : "FAIL"} and goes back to full speed once about level with the viewer, or its own picture needs it (${backAt ? `${((backAt - joinedAt) / 1000).toFixed(1)}s after the join, ${backInHand.toFixed(0)}s in hand${Number.isFinite(backLeast) ? ` against the viewer's ${backLeast}` : ""}` : "never"})`);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(v.pos - h.pos) < 1 && !v.paused && !h.paused ? "PASS" : "FAIL"} together at the end (${(v.pos - h.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /** Each download's bytes between two moments, spread over its time — of one user, or of all. */
  const bytesBetween = (served: Served[], user: string | null, from: number, to: number, which: "all" | "upload" | "hit" = "all") =>
    served.filter((s) => (user === null || s.user === user) && s.askedAt !== undefined &&
      (which === "all" || (which === "hit") === (s.hit === true))).reduce((sum, s) => {
      const start = s.askedAt! + s.heldMs;
      const overlap = Math.max(0, Math.min(s.at, to) - Math.max(start, from));
      return sum + (s.at > start ? ((s.sent ?? 0) * overlap) / (s.at - start) : 0);
    }, 0);
  /** How far past its picture a user has had its segments whole (four-second ones), seconds — since `since`. */
  const aheadOf = async (user: string, since = 0) => {
    const r = latest.get(user);
    if (!r) return 0;
    const got = new Set((await api("/api/test/served") as Served[]).filter((s) => s.user === user && !s.cut && s.at >= since).map((s) => s.seg));
    let i = Math.floor(r.pos / 4);
    while (got.has(`seg${String(i).padStart(3, "0")}.ts`)) i++;
    return i * 4 - r.pos;
  };

  /**
   * The host far from the bot, a viewer near it, both on one upload, as on 12
   * December: a viewer behind a VPN near the bot filled 150 s at 30 to 56 Mbps
   * while the host, on the same Wi-Fi, sat at 0 to 35 s on 10 to 28 — every
   * stop of the host's the room's. The host said it was short and stopped
   * saying so a minute on; the viewer had eased off only to one download at a
   * time. Now nobody else fetches past 30 s ahead while the host is short,
   * however long that is.
   */
  async function runHostFarViewerNear() {
    setRunning(true);
    const out: string[] = ["— the host far from the bot, a viewer near it, on one upload —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      // Three times the film's speed, for both together; each of the host's
      // downloads answered 0.3 s later than the viewer's, as a continent away.
      await startOnce("stream=copy4long&event=1&eventS=300&cache=none", {}, 24000, "", async () => {
        await api("/api/test/flow?user=u-host&latencyMs=300");
      });
      const startedAt = Date.now();
      const trace: Array<{ s: number; host: number; viewer: number }> = [];
      for (let s = 0; s <= 150; s += 5) {
        await pause(Math.max(0, startedAt + s * 1000 - Date.now()));
        trace.push({ s, host: await aheadOf("u-host"), viewer: await aheadOf("u-viewer") });
      }
      say(`in hand, every 15 s (host / viewer): ${trace.filter((t) => t.s % 15 === 0).map((t) => `${t.host.toFixed(0)}/${t.viewer.toFixed(0)}`).join("  ")}`);
      const host = (events.get("u-host") ?? []).filter((e) => e.t > startedAt);
      const viewer = (events.get("u-viewer") ?? []).filter((e) => e.t > startedAt);
      const stopsOf = (evs: Event[]) => evs.filter((e) => e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false && e.data.seeking !== true).length;
      const later = trace.filter((t) => t.s >= 60);
      const hostLow = Math.min(...later.map((t) => t.host));
      say(`${stopsOf(host) === 0 ? "PASS" : "FAIL"} the host never stops (${stopsOf(host)})`);
      say(`${hostLow >= 20 ? "PASS" : "FAIL"} and from a minute in has picture enough for the room never to wait for it (at least ${hostLow.toFixed(0)} s)`);
      // Held to a little past the host (lib/evenShare), or to 30 s as before it.
      const held = viewer.some((e) => /fetching no more than \d+ s ahead/.test(e.msg));
      const short = trace.filter((t) => t.host < 20 && t.s >= 20);
      const viewerHigh = Math.max(...short.map((t) => t.viewer), 0);
      // Nothing to give way from: over HTTP/2, as through Discord's proxy, the
      // two had the upload about evenly — 12/12, 17/17 … 74/74 on 16 December —
      // and the viewer was never more than a segment or two ahead of the host.
      const level = short.every((t) => t.viewer - t.host <= 8);
      say(`${held || short.length === 0 || level ? "PASS" : "FAIL"} the viewer gives way while the host is short (${held ? "held back" : level ? "never held, never ahead of it" : "never held"}, at most ${viewerHigh.toFixed(0)} s in hand meanwhile)`);
      // Level, wherever each is, until both have a minute in hand: on 17
      // December a far host held 2 to 11 s beside a viewer with 16 to 20.
      const uneven = later.filter((t) => Math.min(t.host, t.viewer) < 60);
      const mostAhead = Math.max(0, ...uneven.map((t) => t.viewer - t.host));
      say(`${mostAhead <= 15 ? "PASS" : "FAIL"} from a minute in, the near viewer never much ahead of the far host until both have a minute (at most ${mostAhead.toFixed(0)} s more, ${uneven.length} of ${later.length} samples under a minute)`);
      say(`${stopsOf(viewer) === 0 ? "PASS" : "FAIL"} the viewer never stops (${stopsOf(viewer)})`);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(v.pos - h.pos) < 1 && !v.paused && !h.paused ? "PASS" : "FAIL"} together at the end (${(v.pos - h.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * Two players behind one Cloudflare location, on one stream, sharing one
   * upload as they share the bot's. What one has had whole, the other has from
   * the location's cache, out of nothing of the upload: Discord's cache is
   * kept per location, and on 12 December a second player on the same one had
   * 74% of its parts from it, on another none. The one behind fetches after
   * the one ahead, once it has picture enough, so the upload carries each part
   * about once.
   */
  async function runSameColo() {
    setRunning(true);
    const out: string[] = ["— two players behind one Cloudflare location, on one upload —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      // Two and a half times the film's speed, for both together.
      const run = await startOnce("stream=copy4long&event=1&eventS=300&cache=none", {}, 20000, "", async () => {
        await api("/api/test/colo?user=u-host&colo=DXB");
        await api("/api/test/colo?user=u-viewer&colo=DXB");
      });
      const startedAt = Date.now();
      say(`… both playing, the host ${run.startS.toFixed(1)}s after it was asked: two minutes on`);
      await pause(120_000);
      const served = await api("/api/test/served") as Served[];
      // Once both have had time to fill their first fifteen seconds.
      const from = startedAt + 20_000;
      const to = Date.now();
      const mb = (b: number) => (b / 1e6).toFixed(0);
      const upload = bytesBetween(served, null, from, to, "upload");
      const all = bytesBetween(served, null, from, to);
      const hits = bytesBetween(served, null, from, to, "hit");
      say(`from 20 s in: the upload carried ${mb(upload)} MB, the players had ${mb(all)} MB, ${mb(hits)} MB of it from the location's cache (${((hits / Math.max(1, all)) * 100).toFixed(0)}%)`);
      const trailing = ["u-host", "u-viewer"].flatMap((u) => (events.get(u) ?? []).filter((e) => /fetching after another player behind the same Cloudflare location/.test(e.msg)).map(() => u));
      say(`${trailing.length > 0 ? "PASS" : "FAIL"} the one behind fetches after the one ahead (${[...new Set(trailing)].join(", ") || "neither"})`);
      say(`${hits / Math.max(1, all) >= 0.35 ? "PASS" : "FAIL"} and the upload carries each part about once (${((upload / Math.max(1, all)) * 100).toFixed(0)}% of what they had came out of it)`);
      const stops = ["u-host", "u-viewer"].flatMap((u) => (events.get(u) ?? []).filter((e) => e.t > startedAt && e.tag === "Video" && /buffer starved/.test(e.msg) && e.data.paused === false && e.data.seeking !== true));
      say(`${stops.length === 0 ? "PASS" : "FAIL"} neither stops (${stops.length})`);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(v.pos - h.pos) < 1 && !v.paused && !h.paused ? "PASS" : "FAIL"} together at the end (${(v.pos - h.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host popping the activity out, the browser keeping what the bot sends
   * for five minutes, as it does: the page that comes back finds there what the
   * page before had, rather than having it all again from the bot. On 13
   * October each page back from a pop-out asked for its first segment in eight
   * parts where the page before had fetched it in four, and had all 26 to 28
   * MB of it again from the bot before it could show anything.
   */
  /**
   * And where the page back lands: just past the room, when what it plays
   * from there is in the browser's cache. On 14 October three pages back had
   * their next 30 to 40 seconds there and landed 3, 7 and 11 seconds past the
   * room all the same, by the bot's speed, and waited that long for it.
   */
  /**
   * `browserLetGo`: the browser's own cache keeps none of what the bot sends,
   * as under a 20 to 38 Mbps film it often had let it go by the time a page
   * came back — and what the page before kept for it (lib/segmentKeep) is
   * all there is.
   */
  async function runPopOutCache(who: "host" | "viewer" = "host", browserLetGo = false) {
    setRunning(true);
    const out: string[] = [browserLetGo
      ? `— the ${who} popping out, the browser's cache keeping nothing of what the bot sent —`
      : `— the ${who} popping out, with what the bot sent kept by the browser —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const popped = who === "host" ? "u-host" : "u-viewer";
    const other = who === "host" ? "u-viewer" : "u-host";
    try {
      await startOnce(`stream=copy4&event=1&eventS=200&cache=${browserLetGo ? "none" : "1"}`, {}, 40_000);
      await pause(15_000);
      // Every segment it had whole before it popped out: all of one split's parts.
      const before = (await api("/api/test/served") as Served[]).filter((s) => s.user === popped && !s.cut);
      const parts = new Map<string, Map<string, Set<string>>>();
      const whole = new Set<string>();
      for (const s of before) {
        if (!s.part) { whole.add(s.seg); continue; }
        const [i, n] = s.part.split("/");
        if (n === undefined) continue;
        const splits = parts.get(s.seg) ?? new Map<string, Set<string>>();
        const got = splits.get(n) ?? new Set<string>();
        got.add(i);
        splits.set(n, got);
        parts.set(s.seg, splits);
        if (got.size === Number(n)) whole.add(s.seg);
      }
      const poppedAt = Date.now();
      if (who === "host") {
        const win = hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
        win?.sessionStorage.setItem("pdt:test:poppedOut", "1");
        win?.location.reload();
      } else {
        const frame = viewerFrame.current;
        if (frame) frame.src = frame.src;
      }
      say(`… the ${who} reloaded at ${latest.get(popped)?.pos.toFixed(1)}s, having had ${whole.size} segments whole`);
      await waitFor(() => {
        const p = latest.get(popped);
        const o = latest.get(other);
        const reloaded = (events.get(popped) ?? []).some((e) => e.t > poppedAt && e.tag === "HLS" && e.msg === "starting session");
        return reloaded && p && o && !p.paused && p.ready >= 3 && Math.abs(p.pos - o.pos) < 1;
      }, 30_000, `the ${who} back in step`);
      const backS = (Date.now() - poppedAt) / 1000;
      await pause(3_000);
      const again = (await api("/api/test/served") as Served[])
        .filter((s) => s.user === popped && (s.askedAt ?? s.at) > poppedAt && whole.has(s.seg));
      const againMB = again.reduce((sum, s) => sum + (s.sent ?? 0), 0) / 1e6;
      const back = (events.get(popped) ?? []).filter((e) => e.t > poppedAt);
      const firstSegs = back.filter((e) => e.tag === "Load" && e.msg === "segment in");
      say(`    back in step ${backS.toFixed(1)}s after the reload; its first segments ${firstSegs.map((e) => `${e.data.tookS}s${e.data.cache ? " (cache)" : ""}`).join(", ") || "—"}`);
      say(`${again.length === 0 ? "PASS" : "FAIL"} the page back had nothing again from the bot that the page before had whole (${againMB.toFixed(1)} MB, ${new Set(again.map((s) => s.seg)).size} segment(s))`);
      // Where it landed, and how long it waited there with its picture in.
      const landed = back.filter((e) => e.tag === "Sync" && /^landing (just past|further past|on the room clock|at the start of the next)/.test(e.msg)).at(-1);
      const pastS = landed ? Number(landed.data.toS) - Number(landed.data.roomPosS ?? landed.data.toS) : null;
      const waitedMs = back.filter((e) => e.tag === "Sync" && e.msg === "done waiting for the room").reduce((sum, e) => sum + Number(e.data.waitedMs ?? 0), 0);
      say(`${landed && /just past the room/.test(landed.msg) && pastS !== null && pastS < 2 ? "PASS" : "FAIL"} it lands just past the room, what it plays being in the browser's cache (${landed ? `${landed.msg}, ${pastS?.toFixed(1)}s past` : "no landing said"})`);
      say(`${waitedMs < 3000 ? "PASS" : "FAIL"} and waits there no more than a moment for it (${(waitedMs / 1000).toFixed(1)}s)`);
      const p = latest.get(popped)!;
      const o = latest.get(other)!;
      say(`${Math.abs(p.pos - o.pos) < 1 && !p.paused && !o.paused ? "PASS" : "FAIL"} and the two play on together (${(p.pos - o.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      try { (hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined)?.sessionStorage.removeItem("pdt:test:poppedOut"); } catch { /* gone */ }
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer on a stream of its own — its own audio, its own quality — popping
   * the activity out. The page back used to be put on the host's stream, its
   * audio and quality gone, and the one it had been on ran on with nobody on
   * it until the room ended. Now the page back takes up its own stream again,
   * the transcode it was driving, and asks for nothing else.
   */
  async function runPopOutOwnTracks() {
    setRunning(true);
    const out: string[] = ["— a viewer on its own audio and quality popping the activity out —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const press = (labels: string[]) => viewerFrame.current?.contentWindow?.postMessage({ kind: "press", press: labels }, "*");
    const after = (t: number, msg: RegExp) => (events.get("u-viewer") ?? []).filter((e) => e.t > t && msg.test(e.msg));
    const inStep = () => {
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      return !!h && !!v && !h.paused && !v.paused && v.ready >= 3 && Math.abs(h.pos - v.pos) < 1;
    };
    try {
      // A list long enough to outlast the check: forty seconds of it, and the
      // host stops at its end whatever the viewer does. With the notes the bot
      // writes into every stream, an 8 Mbps copy: the player changes quality
      // only once they say what the stream is (qualityChangesStream), and
      // without them this check timed out waiting for a quality never asked
      // for, since 4 November.
      await startOnce("stream=copy4&event=1&eventS=200&notes=1", {}, 40_000);
      await pause(3_000);
      const choseAt = Date.now();
      const started = (t: number) => after(t, /^starting a stream for these tracks$/);
      press(["Audio & Subtitles", "Audio", "Français (AAC Stereo)"]);
      await waitFor(() => started(choseAt).length > 0 && inStep(), 45_000, "the viewer on its own audio");
      await pause(2_000);
      const qualityAt = Date.now();
      press(["Audio & Subtitles", "Quality", "Up to 4 Mbps"]);
      await waitFor(() => started(qualityAt).some((e) => /@4000$/.test(String(e.data.variant))) && inStep(),
        45_000, "the viewer on its own audio at its own quality");
      const own = String(started(qualityAt).at(-1)?.data.variant);
      // A while on it, as anybody would be before popping out. Straight after a
      // switch, the segments the page remembers are its new stream's first,
      // slow ones, and the page back lands further ahead and waits longer for
      // the room — on whichever stream it is put on.
      await pause(20_000);

      const poppedAt = Date.now();
      const frame = viewerFrame.current;
      if (frame) frame.src = frame.src;
      say(`… the viewer, on ${own}, reloaded at ${latest.get("u-viewer")?.pos.toFixed(1)}s`);
      let hostStoppedMs = 0;
      let last = Date.now();
      let backAt = 0;
      while (Date.now() - poppedAt < 30_000) {
        await pause(200);
        const now = Date.now();
        const h = latest.get("u-host");
        if (h && (h.paused || h.ready < 3)) hostStoppedMs += now - last;
        last = now;
        const reloaded = after(poppedAt, /^starting session$/).length > 0;
        if (!backAt && reloaded && inStep()) backAt = now;
      }
      const taken = after(poppedAt, /^(adopting the stream this client now drives|now driving this stream)$/).map((e) => String(e.data.variant));
      const asked = after(poppedAt, /^(asking for a stream at this quality|starting a stream for these tracks)$/);
      say(`    back: ${taken.join(" → ") || "nothing of its own"}${asked.length ? `; then asked for ${asked.map((e) => e.msg).join(", ")}` : ""}`);
      say(`${taken.length > 0 && taken.every((k) => k === own) ? "PASS" : "FAIL"} the page back is on its own stream again (${taken.at(-1) ?? "the host's"})`);
      say(`${after(poppedAt, /^adopting the stream this client now drives$/).length > 0 ? "PASS" : "FAIL"} taking up the transcode it was driving, not starting another`);
      say(`${asked.length === 0 ? "PASS" : "FAIL"} and asks for no other tracks or quality (${asked.length})`);
      say(`${hostStoppedMs < 1500 ? "PASS" : "FAIL"} the host played on (stopped ${(hostStoppedMs / 1000).toFixed(1)}s in all)`);
      say(`${backAt && backAt - poppedAt < 15_000 ? "PASS" : "FAIL"} the viewer was back, playing in step, ${backAt ? `${((backAt - poppedAt) / 1000).toFixed(1)}s after it reloaded` : "never"}`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A title Plex gives the wrong length: the bar goes by the file's, once the
   * copy is made to its end. On 21 October Grimm S3E7, a 43-minute file,
   * showed as 97 hours, and the bar barely moved. A film whose two files Plex
   * adds up keeps Plex's length: the first file is not the whole.
   */
  async function runPlexLength() {
    setRunning(true);
    const out: string[] = ["— a title Plex gives the wrong length —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      for (const [plexS, fileWins] of [[3600, true], [200, false]] as const) {
        // The whole two minutes listed, and said to be all there is.
        await startOnce(`stream=copy4&event=1&eventS=200&endlist=1&plexS=${plexS}`, {}, 40_000);
        await pause(8_000);
        const h = latest.get("u-host");
        const pos = h?.pos ?? NaN;
        const want = (pos / (fileWins ? 120 : plexS)) * 100;
        const bar = h?.barPct ?? NaN;
        say(`    Plex says ${plexS}s, the file is 120s: at ${pos.toFixed(1)}s the bar is at ${bar.toFixed(2)}% (${want.toFixed(2)}% of ${fileWins ? "the file" : "Plex's"})`);
        say(`${Math.abs(bar - want) < 2 ? "PASS" : "FAIL"} ${fileWins ? "the bar goes by the file's length" : "the bar keeps Plex's length, not twice the file's"}`);
      }
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer whose downloads slow to nothing just after a skip, as both
   * players asking the bot for the new place at once do, stops and goes past
   * the room to wait there: a few seconds past it, by how fast its segments
   * came a moment before, not twenty by the slow few seconds. On 21 October
   * half the landings were 14 to 22 s past the room; the picture came 2 to 3 s
   * after, and the viewer sat out the rest with it in.
   */
  async function runLandAfterSlowSkip() {
    setRunning(true);
    const out: string[] = ["— a viewer's downloads held up just after a skip —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const viewerSaid = () => events.get("u-viewer") ?? [];
    try {
      await startOnce("stream=copy4long&event=1&eventS=300", {}, 40_000);
      await pause(10_000);
      // Slow from the skip — a segment every five seconds, slower than the
      // film plays — until it has gone past the room; then at full speed
      // again. (1.2 s a part when each of a segment's parts had a turn of its
      // own; a turn a segment, its parts sharing it, that came in time and
      // nothing went past the room — sync-room-server paceTurns.)
      await api("/api/test/pace?user=u-viewer&ms=5000");
      const from = latest.get("u-host")!.pos;
      const heldAt = Date.now();
      // Three minutes on: past all it holds, as a skip in a film is.
      for (let i = 0; i < 18; i++) hostKey("ArrowRight");
      say(`… skipped from ${from.toFixed(0)}s to about ${(from + 180).toFixed(0)}s, the viewer's downloads slow`);
      const landed = await waitFor(() => viewerSaid().find((e) => e.t > heldAt && /going past it to wait there/.test(e.msg)), 60_000, "the viewer to go past the room");
      await api("/api/test/pace?user=u-viewer&ms=0");
      const pastS = Number(landed.data.toS) - Number(landed.data.roomS);
      const speed = viewerSaid().filter((e) => e.t <= landed.t + 50 && e.msg === "the speed a landing goes by").at(-1);
      const done = await waitFor(() => viewerSaid().find((e) => e.t > landed.t && /^done waiting for the room/.test(e.msg)), 40_000, "the room to reach it");
      const pictureAt = viewerSaid().find((e) => e.t > landed.t && e.tag === "Video" && e.msg === "seeked")?.t;
      say(`    ${pastS.toFixed(1)}s past the room${speed ? `, by ${speed.data.mbps} Mbps (the last few seconds: ${speed.data.windowMbps})` : ""}; its picture ${pictureAt ? `${((pictureAt - landed.t) / 1000).toFixed(1)}s` : "never said"} after, the room ${((done.t - landed.t) / 1000).toFixed(1)}s after`);
      say(`${pastS < 8 ? "PASS" : "FAIL"} it goes a few seconds past the room, not twenty (${pastS.toFixed(1)}s)`);
      await pause(10_000);
      const again = viewerSaid().filter((e) => e.t > landed.t && /going past it to wait there/.test(e.msg));
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      const apart = h && v ? v.pos - h.pos : NaN;
      say(`${again.length === 0 && Math.abs(apart) < 1 && !v?.paused ? "PASS" : "FAIL"} and plays on with the room, without going past it again (${again.length} more; ${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await api("/api/test/pace?user=u-viewer&ms=0").catch(() => {});
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer whose picture comes in after the room has run on from it goes
   * to the room before playing any of it. On 21 October a friend's 1917
   * started 6 s behind the room, played, and was jumped 12 s; after a skip to
   * 1:00:00 it played 4 s from 5.7 s behind, then jumped.
   */
  async function runPictureAfterRoom(at: "start" | "skip") {
    setRunning(true);
    const out: string[] = [`— a viewer's picture comes in after the room has started, at a ${at} —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const viewerSaid = () => events.get("u-viewer") ?? [];
    const hostSaid = () => events.get("u-host") ?? [];
    /**
     * Slow to the viewer's first segment from now, then at full speed again:
     * four and a half seconds a segment, for a picture the check wants three
     * seconds late or more. 900 ms was two turns or more when a segment was
     * one ask and its playlist another; a turn a segment, its parts sharing
     * it (sync-room-server paceTurns), it is one. Three and a half, over
     * HTTP/2 (test/h2-front.mjs) the viewer's picture came 2.9 to 3.0 s late,
     * short of the case (16 December).
     */
    const slowFirstSegment = async (from: number) => {
      // Lifted by the server once its first segment past 100 s is out
      // (untilS), before the landing it goes to next is asked for.
      await api("/api/test/pace?user=u-viewer&ms=4500&untilS=100");
      // Its first segment too: paced alone, the first ask has its turn at once,
      // and at a start the viewer's picture came in with the host's.
      await api("/api/test/stall?user=u-viewer&ms=4500");
      // Its picture in where it went — past 100 s, from 120 or a skip to 190
      // ("segment in" is said for a stream's first few only).
      void waitFor(() => viewerSaid().find((e) => e.t > from && e.tag === "Video" && (e.msg === "seeked" || e.msg === "playing") &&
        Number(e.data.bufAheadS) > 0 && Number(e.data.posS) > 100), 60_000, "the viewer's first segment")
        .then(() => api("/api/test/pace?user=u-viewer&ms=0")).catch(() => {});
    };
    try {
      let from = 0;
      if (at === "start") {
        // From a resume point, as 1917 was: the viewer lands on the room's clock.
        hostQuery = "&resume=120";
        await startOnce("stream=copy4long&event=1&eventS=300&fresh=1", {}, 40_000, "", async () => {
          from = Date.now();
          await slowFirstSegment(from);
        });
      } else {
        await startOnce("stream=copy4long&event=1&eventS=300&fresh=1", {}, 40_000);
        await pause(10_000);
        from = Date.now();
        await slowFirstSegment(from);
        // Three minutes on: past all it holds.
        for (let i = 0; i < 18; i++) hostKey("ArrowRight");
      }
      const hostPlays = await waitFor(() => hostSaid().find((e) => e.t > from && e.tag === "Video" && e.msg === "playing"), 40_000, "the host's picture");
      const viewerPlays = await waitFor(() => viewerSaid().find((e) => e.t > from && e.tag === "Video" && e.msg === "playing"), 40_000, "the viewer's picture");
      const lateS = (viewerPlays.t - hostPlays.t) / 1000;
      say(`    the viewer's picture came in ${lateS.toFixed(1)}s after the host's, at ${Number(viewerPlays.data.posS).toFixed(1)}s`);
      await pause(12_000);
      // A wait past the room — by the speed the slow first segment came at,
      // it can be long — is let run out before anything is judged.
      const waits = () => viewerSaid().filter((e) => e.t >= viewerPlays.t && e.tag === "Sync" && /^ahead of the room, waiting for it/.test(e.msg)).length;
      const waitsDone = () => viewerSaid().filter((e) => e.t >= viewerPlays.t && e.tag === "Sync" && /^done waiting for the room/.test(e.msg)).length;
      if (waits() > waitsDone()) {
        await waitFor(() => waitsDone() >= waits(), 30_000, "the viewer's wait for the room to end");
        await pause(3_000);
      }
      // Moves after the viewer's picture came in: at once, before any of where
      // it was is watched, or later, after some of it was — even a second of it
      // then a jump is what was seen on 21 October.
      const moves = viewerSaid().filter((e) => e.t >= viewerPlays.t && (
        (e.tag === "Viewer" && /^(heartbeat drift correction|behind the room, going past it)/.test(e.msg)) ||
        (e.tag === "Sync" && /^(settling onto the room after joining|catching up with the room)/.test(e.msg))));
      const late = moves.filter((e) => e.t - viewerPlays.t > 250);
      say(`    moves: ${moves.map((e) => `${e.msg} +${((e.t - viewerPlays.t) / 1000).toFixed(2)}s`).join("; ") || "none"}`);
      say(`${lateS >= 3 ? "PASS" : "FAIL"} the viewer's picture comes in seconds after the room started (${lateS.toFixed(1)}s)`);
      say(`${late.length === 0 ? "PASS" : "FAIL"} it doesn't play where it was and jump later (${late.length} later)`);
      const h = latest.get("u-host");
      const v = latest.get("u-viewer");
      const apart = h && v ? v.pos - h.pos : NaN;
      say(`${Math.abs(apart) < 1 && !v?.paused ? "PASS" : "FAIL"} and plays with the room (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      hostQuery = "";
      await api("/api/test/pace?user=u-viewer&ms=0").catch(() => {});
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer whose picture after a skip comes in a couple of seconds after the
   * host's goes to the room before showing any of it, and plays in step. On
   * 11 December a viewer's came in 2.3 and 2.8 s after the host's; under the
   * 4 s a late picture was then let play on from, it played that far behind
   * for three minutes while the nudge closed it.
   */
  /**
   * And by a moment — under a second, the host's skip somewhere it holds, the
   * viewer's somewhere it doesn't, on a slow line — with little of it held
   * where the room is: not played on that far behind. On 16 December the far
   * viewer of "Viewers far away" came in 0.54 s behind with 0.55 s held past
   * the room, played on so for 17 s, and the nudge, playing only while the
   * film is quiet, never closed it.
   */
  async function runPictureMomentLate() {
    // Twenty seconds on, which the host holds (some 25 s ahead of itself by
    // then) and the viewer doesn't, from three seconds into one of the copy's
    // four-second segments: the viewer lands three seconds into one, a second
    // short of its end, as the far viewer did. On the near viewer's line of
    // "Viewers far away", its downloads held back 0.6 s from the skip: alone,
    // it came in with the room as often as not; on the far one's line it came
    // in 1.7 to 2.3 s behind, past a moment. And on a slower line till the
    // skip, so that it holds no more than a few seconds ahead of itself, not
    // the twenty that had it hold where the host went.
    await runPictureLittleLate(600, "kbps=8000&latencyMs=90", { presses: 2, lo: 2.85, hi: 3.15, slowFlow: "kbps=2500&latencyMs=90" });
  }

  async function runPictureLittleLate(stallMs = 2500, flow = "", aim?: { presses: number; lo: number; hi: number; slowFlow?: string }) {
    setRunning(true);
    const moment = stallMs < 1000;
    const out: string[] = [moment
      ? "— a viewer's picture comes in a moment after the host's, after a skip, on a slow line —"
      : "— a viewer's picture comes in a couple of seconds after the host's, after a skip —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const viewerSaid = () => events.get("u-viewer") ?? [];
    const hostSaid = () => events.get("u-host") ?? [];
    try {
      await startOnce("stream=copy4long&event=1&eventS=300&fresh=1", {}, 40_000);
      if (flow && !aim?.slowFlow) await api(`/api/test/flow?user=u-viewer&${flow}`);
      type Said = ReturnType<typeof hostSaid>[number];
      let from = 0;
      let fromS = 0;
      let hostPlaysAt: Said | undefined;
      let viewerPlaysAt: Said | undefined;
      // Aimed, the case (the viewer's picture in a moment behind the room) is
      // a matter of a few tenths of a second either way: when its picture came
      // in with the room after all, the host skips again, up to three times,
      // rather than the check passing or failing on something it didn't try.
      for (let attempt = 1; ; attempt++) {
        if (aim?.slowFlow) await api(`/api/test/flow?user=u-viewer&${aim.slowFlow}`);
        if (aim) {
          await pause(attempt === 1 ? 8_000 : 10_000);
          await waitFor(() => {
            const h = latest.get("u-host");
            return !!h && !h.paused && h.pos > 14 && h.pos % 4 > aim.lo && h.pos % 4 < aim.hi;
          }, 30_000, "the host a second into a segment");
        } else {
          await pause(10_000);
        }
        if (aim?.slowFlow && flow) await api(`/api/test/flow?user=u-viewer&${flow}`);
        from = Date.now();
        fromS = latest.get("u-host")!.pos;
        // The viewer's downloads held back from the skip on.
        await api(`/api/test/stall?user=u-viewer&ms=${stallMs}`);
        for (let i = 0; i < (aim?.presses ?? 9); i++) hostKey("ArrowRight");
        const at = from;
        hostPlaysAt = await waitFor(() => hostSaid().find((e) => e.t > at && e.tag === "Video" && e.msg === "playing"), 40_000, "the host's picture");
        const vp = await waitFor(() => viewerSaid().find((e) => e.t > at && e.tag === "Video" && e.msg === "playing"), 40_000, "the viewer's picture");
        viewerPlaysAt = vp;
        if (!aim || attempt >= 3) break;
        await pause(300);
        const said = viewerSaid().find((e) => e.t >= vp.t - 50 && e.tag === "Sync" && /^its picture came in/.test(e.msg));
        const b = Number(said?.data.behindS ?? NaN);
        if (b > 0.15 && b < 1) break;
        say(`    skip ${attempt}: its picture came in ${Number.isNaN(b) ? "with nothing said" : `${b.toFixed(2)}s behind the room`}, not the case: the host skips again`);
        await api("/api/test/stall?user=u-viewer&ms=0");
      }
      if (!hostPlaysAt || !viewerPlaysAt) throw new Error("no pictures");
      const hostPlays = hostPlaysAt;
      const viewerPlays = viewerPlaysAt;
      const lateS = (viewerPlays.t - hostPlays.t) / 1000;
      say(`    the viewer's picture came in ${lateS.toFixed(1)}s after the host's, at ${Number(viewerPlays.data.posS).toFixed(1)}s`);
      if (aim) {
        const seek = hostSaid().find((e) => e.t >= from && e.tag === "Seek" && e.msg === "host seek");
        say(`    the host skipped from ${fromS.toFixed(1)}s to ${Number(seek?.data.targetS ?? NaN).toFixed(1)}s, ${seek?.data.buffered === true ? "somewhere it held" : "somewhere it didn't hold"}`);
      }
      await pause(8_000);
      const waits = () => viewerSaid().filter((e) => e.t >= viewerPlays.t && e.tag === "Sync" && /^ahead of the room, waiting for it/.test(e.msg)).length;
      const waitsDone = () => viewerSaid().filter((e) => e.t >= viewerPlays.t && e.tag === "Sync" && /^done waiting for the room/.test(e.msg)).length;
      if (waits() > waitsDone()) {
        await waitFor(() => waitsDone() >= waits(), 30_000, "the viewer's wait for the room to end");
      }
      await pause(6_000);
      const moves = viewerSaid().filter((e) => e.t >= viewerPlays.t && (
        (e.tag === "Viewer" && /^(heartbeat drift correction|behind the room, going past it)/.test(e.msg)) ||
        (e.tag === "Sync" && /^(catching up with the room|holding its picture till it can step to the room)/.test(e.msg))));
      say(`    moves: ${moves.map((e) => `${e.msg} +${((e.t - viewerPlays.t) / 1000).toFixed(2)}s`).join("; ") || "none"}`);
      const behindAt = viewerSaid().find((e) => e.t >= viewerPlays.t - 50 && e.tag === "Sync" && /^its picture came in/.test(e.msg));
      if (behindAt) say(`    ${behindAt.msg} (${String(behindAt.data.behindS)}s)`);
      const behindS = Number(behindAt?.data.behindS ?? NaN);
      const cameUp = moment ? behindS > 0.15 && behindS < 1 : lateS >= 1 && lateS < 4;
      if (moment) {
        say(`${cameUp ? "PASS" : "FAIL"} the viewer's picture comes in a moment behind the room, past its tolerance, under a second (${Number.isNaN(behindS) ? "not said" : `${behindS.toFixed(2)}s`})`);
      } else {
        say(`${cameUp ? "PASS" : "FAIL"} the viewer's picture comes in a couple of seconds after the host's (${lateS.toFixed(1)}s)`);
      }
      const first = moves[0];
      const firstSaid = first ? `+${((first.t - viewerPlays.t) / 1000).toFixed(2)}s` : "never";
      if (cameUp) say(`${first && first.t - viewerPlays.t <= 250 ? "PASS" : "FAIL"} it goes to the room as its picture comes in, not after playing behind (${firstSaid})`);
      else say(`    not judged, the case not having come up: whether it goes to the room as its picture comes in (${firstSaid})`);
      // Apart, the host's report carried on to the viewer's.
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      const apart = v.pos - (h.pos + (h.paused ? 0 : (v.t - h.t) / 1000));
      say(`${Math.abs(apart) <= 0.15 && !v.paused ? "PASS" : "FAIL"} and plays within 0.15 s of the host (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await api("/api/test/stall?user=u-viewer&ms=0").catch(() => {});
      if (flow) await api("/api/test/flow?user=u-viewer").catch(() => {});
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * Clicks on the controls never pause, and a click on the picture still
   * does. On 21 October pressing the bottom bar sometimes paused the room: a
   * mouse resting on a button saw the bar fade under it, and a press on a
   * control let go of anywhere else was a click on the picture.
   */
  async function runControlsClick() {
    setRunning(true);
    const out: string[] = ["— clicks on the controls —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce("stream=copy4&event=1&eventS=200", {}, 40_000);
      await pause(2_000);
      const win = hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
      if (!win) throw new Error("no host frame");
      const doc = win.document;
      const video = doc.querySelector("video")!;
      const box = doc.querySelector<HTMLElement>("[data-presentation]")!;
      const overlay = doc.querySelector<HTMLElement>("[data-zoom-surface]")!;
      const scrub = doc.querySelector<HTMLElement>("[data-player-progress]")!;
      const bottom = scrub.closest<HTMLElement>("[data-scrim]")!;
      const control = bottom.querySelector<HTMLElement>("button")!;
      const shown = () => overlay.style.pointerEvents !== "none";
      const mouse = { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, view: win };
      const moveOver = (el: HTMLElement) => {
        el.dispatchEvent(new win.PointerEvent("pointermove", mouse));
        el.dispatchEvent(new win.MouseEvent("mousemove", mouse));
      };
      const click = (pressOn: HTMLElement, releaseOn: HTMLElement, clientY = 0) => {
        pressOn.dispatchEvent(new win.PointerEvent("pointerdown", { ...mouse, clientY }));
        releaseOn.dispatchEvent(new win.MouseEvent("click", { ...mouse, clientY }));
      };
      /** Whether the host stays playing for `ms`. */
      const playsOn = async (ms: number) => {
        const until = Date.now() + ms;
        while (Date.now() < until) { if (video.paused) return false; await pause(100); }
        return true;
      };

      moveOver(control);
      await pause(4_500);
      say(`${shown() ? "PASS" : "FAIL"} the controls stay up under a mouse resting on a button for 4.5 s`);
      moveOver(video);
      await pause(4_500);
      say(`${!shown() ? "PASS" : "FAIL"} and go 3 s after it moves off them`);
      moveOver(control);
      await pause(300);

      const above = scrub.getBoundingClientRect().top - 20;
      click(control, overlay);
      const overOverlay = await playsOn(1_500);
      click(control, bottom, above);
      const overScrim = await playsOn(1_500);
      click(control, box);
      const overBox = await playsOn(1_500);
      say(`${overOverlay && overScrim && overBox ? "PASS" : "FAIL"} a press on a control let go of elsewhere never pauses (over the picture ${overOverlay ? "played on" : "paused"}, over the bar's gradient ${overScrim ? "played on" : "paused"}, with the bar gone ${overBox ? "played on" : "paused"})`);

      if (video.paused) { click(overlay, overlay); await waitFor(() => !video.paused, 10_000, "the host to play again"); }
      click(overlay, overlay);
      const pausedOnPicture = await waitFor(() => video.paused, 3_000, "a click on the picture to pause").then(() => true, () => false);
      click(video, box);
      const playedFromHidden = await waitFor(() => !video.paused, 10_000, "a click with the bar coming back to play").then(() => true, () => false);
      say(`${pausedOnPicture && playedFromHidden ? "PASS" : "FAIL"} a click on the picture still pauses (${pausedOnPicture ? "yes" : "no"}), and one that brings the bar back still plays (${playedFromHidden ? "yes" : "no"})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host starting another title mid-film: everybody starts it together,
   * with a picture of it. The room's word that it waits for the new title
   * reaches a player before the title does, and on 13 October jordan
   * answered it from the last film's buffer, 32 s of it in hand: the room
   * started without it, and it came in 2.5 s late with 0.4 s in hand.
   */
  async function runNextTitle() {
    setRunning(true);
    const out: string[] = ["— the host starting another title mid-film —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce("stream=copy4&event=1&eventS=200", {}, 40_000);
      // Both well into it, with plenty of it in hand.
      await pause(15_000);
      const switchedAt = Date.now();
      (hostFrame.current?.contentWindow as unknown as { fixture?: { playTitle?: (k: string) => void } } | null)?.fixture?.playTitle?.("4343");
      const startedAt = (user: string) => (events.get(user) ?? []).find((e) => e.t > switchedAt && e.tag === "HLS" && e.msg === "starting session")?.t;
      const playsAt = (user: string) => {
        const from = startedAt(user);
        return from === undefined ? undefined : (events.get(user) ?? []).find((e) => e.t > from && e.tag === "Video" && e.msg === "playing");
      };
      const hostPlays = await waitFor(() => playsAt("u-host"), 45_000, "the host to start the new title");
      const viewerPlays = await waitFor(() => playsAt("u-viewer"), 45_000, "the viewer to start the new title");
      const viewerStream = startedAt("u-viewer")!;
      const early = (events.get("u-viewer") ?? []).filter((e) => e.t > switchedAt && e.t < viewerStream && /picture ready, telling the room/.test(e.msg));
      const apart = viewerPlays.t - hostPlays.t;
      say(`host started ${((hostPlays.t - switchedAt) / 1000).toFixed(1)}s after the switch, the viewer ${apart} ms after it, with ${Number(viewerPlays.data.bufAheadS).toFixed(1)}s in hand`);
      // Said, from the last film's picture, before the word of the new one came:
      // the room counts it for nothing (services/sync.ts, "ready").
      for (const e of early) say(`    before its new stream: ${e.msg} ${JSON.stringify({ gather: e.data.gather, inHandS: e.data.inHandS })}`);
      say(`${Math.abs(apart) < 3000 ? "PASS" : "FAIL"} the viewer starts the new title within seconds of the host, which waits for nobody (${apart} ms apart)`);
      await pause(10_000);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(h.pos - v.pos) < 1 && !h.paused && !v.paused ? "PASS" : "FAIL"} and play on together (${(v.pos - h.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * What the host's page holds in memory over a long copy, beyond what it has
   * downloaded — read after a garbage collection, which the runner allows
   * (--js-flags=--expose-gc), so that what is counted is what is kept. The
   * segment loader keeps everything downloaded, up to its limit; nothing else should
   * grow with it. On 14 October Troy's page held 1.5 GB more than the loader
   * may keep after 9 GB downloaded, and climbing; on 11 October a page held
   * 150 to 260 MB more after as much, and flat.
   */
  async function runMemory(engineMiB = 0, query = "", skips = false, kbps = 0) {
    setRunning(true);
    const out: string[] = [`— the players' memory over a long copy${engineMiB ? `, the segment loader kept to ${engineMiB} MiB` : ""}${skips ? ", the host skipping ahead" : ""}${kbps ? `, downloads at ${kbps / 1000} Mbps` : ""}${query ? ` (${query})` : ""} —`];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      await startOnce(`stream=copy4long&event=1&eventS=300&cache=1${query}`, kbps ? { "u-host": kbps, "u-viewer": kbps } : {}, 0, engineMiB ? `&engineMiB=${engineMiB}` : "");
      const win = hostFrame.current?.contentWindow as unknown as { gc?: () => void; performance: Performance & { memory?: { usedJSHeapSize: number } } } | null;
      const heldMB = () => { win?.gc?.(); return (win?.performance.memory?.usedJSHeapSize ?? 0) / 1e6; };
      // Both players: frames of one site share a page's memory, and what it
      // reports is all of it.
      const gotMB = async () => (await api("/api/test/served") as Served[])
        .reduce((n, x) => n + (x.sent ?? x.bytes ?? 0), 0) / 1e6;
      say(`    collected here: ${win?.gc ? "yes" : "no — the runner has to (HeapProfiler.collectGarbage)"}`);
      let first = { held: heldMB(), got: await gotMB() };
      let last = first;
      for (let i = 1; i <= 9; i++) {
        // Ten seconds on, as on Troy on 14 October, a skip or two a minute.
        if (skips) { await pause(10_000); hostKey("ArrowRight"); await pause(10_000); }
        else await pause(20_000);
        last = { held: heldMB(), got: await gotMB() };
        say(`    ${i * 20}s: ${last.held.toFixed(0)} MB held, ${last.got.toFixed(0)} MB downloaded`);
        // With the engines kept small, they are full by the first sample: from there.
        if (i === 1 && engineMiB) first = last;
      }
      const health = (events.get("u-host") ?? []).filter((e) => e.tag === "Health" && e.msg === "sample").at(-1)?.data;
      say(`    the host's last sample: engine ${health?.engineMB ?? "?"} MB in ${health?.engineSegments ?? "?"} segments, kept for the page after ${health?.keptMB ?? "?"} MB, keeping ${health?.keeping ?? "?"}, let go by ${health?.notKept ?? "?"}`);
      const grew = last.held - first.held;
      const got = last.got - first.got;
      if (engineMiB) {
        // Each engine full from the first sample on: what is held stays put.
        say(`${grew < 40 ? "PASS" : "FAIL"} what is held stops growing once the engines are full (${grew.toFixed(0)} MB more held for ${got.toFixed(0)} MB more downloaded)`);
      } else {
        say(`${grew - got < 30 ? "PASS" : "FAIL"} it holds no more than it downloads (${grew.toFixed(0)} MB more held for ${got.toFixed(0)} MB more downloaded)`);
      }
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer joining a film already playing, whose picture stops just after it
   * starts: getting going, it catches up on its own, and the host — the room —
   * plays on. On 13 October jordan joined, stopped two seconds in, and the
   * whole room waited nineteen seconds for it, the host with forty in hand.
   *
   * `afterS`: stopping that long after it starts instead, never having had
   * much in hand — on 14 October jordan, back from a pop-out, stopped at 33
   * seconds and the room held thirty for it, the host with a minute in hand.
   */
  async function runJoinerStalls(afterS = 0) {
    setRunning(true);
    const out: string[] = [afterS
      ? `— a viewer joining a film already playing, its picture stopping ${afterS}s after it starts, little ever in hand —`
      : "— a viewer joining a film already playing, its picture stopping just after it starts —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      latest.clear();
      events.clear();
      await api("/api/test/reset");
      viewerQuery = "&latejoin";
      setHostOn(false);
      setFrames(nextFrames(currentGen));
      setHostOn(true);
      await waitFor(() => { const h = latest.get("u-host"); return !!h && !h.paused && h.pos > 20; }, 90_000, "the host 20s in");
      // Its connection a little faster than the film, so it has seconds in
      // hand rather than the rest of the film, as a joiner on a real one does.
      await api("/api/test/pace?user=u-viewer&ms=2600");
      const joinedAt = Date.now();
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "press", press: ["Join"] }, "*");
      await waitFor(() => firstPlay("u-viewer"), 60_000, "the viewer to play");
      if (afterS) {
        await pause(afterS * 1000);
        const most = Math.max(0, ...(events.get("u-viewer") ?? []).filter((e) => e.t > joinedAt && typeof e.data.inHandS === "number").map((e) => Number(e.data.inHandS)));
        say(`    the joiner ${afterS}s in, the most it said it had in hand ${most.toFixed(1)}s`);
      }
      // Its next segments held back as soon as it plays.
      await api("/api/test/stall?user=u-viewer&ms=12000");
      await pause(25_000);
      const host = events.get("u-host") ?? [];
      const held = host.filter((e) => e.t > joinedAt && /holding for the room/.test(e.msg));
      say(`${held.length === 0 ? "PASS" : "FAIL"} the host never holds for the joiner (${held.length})`);
      const stopped = host.filter((e) => e.t > joinedAt && e.tag === "Video" && /buffer starved/.test(e.msg));
      say(`${stopped.length === 0 ? "PASS" : "FAIL"} nor stops (${stopped.length})`);
      const asked = (events.get("u-viewer") ?? []).filter((e) => /asking the room to wait for it/.test(e.msg));
      say(`${asked.length === 0 ? "PASS" : "FAIL"} the joiner, getting going, doesn't ask the room to wait (${asked.length})`);
      await pause(10_000);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      // A few seconds behind after its stop, it closes the gap by playing a
      // little faster once it has six seconds in hand (SOFT_SYNC_MIN_BUFFER_S),
      // which on a connection this close to the film's own speed takes a while.
      say(`${Math.abs(v.pos - h.pos) < 4 && !v.paused && !h.paused ? "PASS" : "FAIL"} and it plays on with the host, within the few seconds it closes unseen (${(v.pos - h.pos).toFixed(2)}s apart)`);
      const caught = (events.get("u-viewer") ?? []).filter((e) => e.t > joinedAt && /catching up with the room|heartbeat drift correction|going past it/.test(e.msg));
      say(`    caught up: ${caught.map((e) => e.msg).join("; ") || "no need"}`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = "";
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The viewer's picture stopping mid-film for want of data, while the host's
   * plays on: the room waits for the host's picture alone, so it plays on, and
   * the viewer — on its own loading screen meanwhile — comes back in step, in
   * one move: nothing shown twice, no stops and starts to get there.
   */
  /**
   * Viewers far from the bot and from each other, as the room's people are —
   * all over the world, not on one network: each with its own delay on the
   * room's messages each way, jitter on top, now and then a spike holding
   * everything behind it, a clock seconds off the room's, and downloads at its
   * own speed, each with its own wait for a first byte. Three viewers and the
   * host, through a start, a skip each way, a pause, and a viewer leaving and
   * coming back; each judged, settled, on where its picture is against the
   * host's — within the room's 0.15 s.
   */
  async function runFarAway() {
    setRunning(true);
    const out: string[] = ["— viewers far away: delays, jitter, spikes, clocks off, slow downloads —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const keepHost = hostQuery;
    const keepViewer = viewerQuery;
    const far = [
      { user: "u-viewer", where: "near: 90 ms, clock 3.2 s fast, 8 Mbps a download", net: "90,30", clock: 3200, flow: "kbps=8000&latencyMs=90" },
      { user: "u-viewer2", where: "far, congested: 180 ms and up to 120 more, 2.5 s spikes, clock 7.4 s slow, 5 Mbps a download", net: "180,120,20,2500", clock: -7400, flow: "kbps=5000&latencyMs=250" },
      // Fast enough for the stream, as each is: one that can't keep up is a
      // matter of its stream ("Slow connection", "Very slow viewer"), not of
      // how far away it is.
      // (At 6 Mbps a download its segments of the 8 Mbps copy took 6 s each.)
      // Over HTTP/2 (test/h2-front.mjs), as through Discord's proxy: over the
      // dev server's HTTP/1.1 Chrome ran six of its downloads at once, its
      // segments came in at 5 Mbps, and it was 7.7 s from the host ten
      // seconds in (15 December).
      { user: "u-viewer3", where: "farthest: 320 ms, clock 61 s fast, 12 Mbps a download, slow to get going", net: "320,60", clock: 61000, flow: "kbps=12000&latencyMs=400&slowMs=600" },
    ];
    const viewers = far.map((f) => f.user);
    const SYNC_S = 0.15;
    /** Where a player's picture is at `at`, from its last report. */
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    const gapOf = (u: string, at: number) => {
      const host = latest.get("u-host");
      const r = latest.get(u);
      return host && r ? posAt(r, at) - posAt(host, at) : NaN;
    };
    // Every viewer's place as it reported it, all through, for moves back —
    // its own reports, not carried on between them: carried on, a pause read
    // as a step back.
    const trail = new Map<string, Array<{ t: number; pos: number }>>(viewers.map((u) => [u, []]));
    // This check's players' reports only, once they are up (trailGen): the
    // last one of the check before, still in `latest` as this one began, read
    // as a step back of 213 s after "Landing after a slow skip" (16 December).
    let trailGen: string | null = null;
    const trailer = window.setInterval(() => {
      for (const u of viewers) {
        const r = latest.get(u) as (Report & { gen?: string }) | undefined;
        const t = trail.get(u)!;
        if (r && trailGen !== null && r.gen === trailGen && t[t.length - 1]?.t !== r.t) t.push({ t: r.t, pos: r.pos });
      }
    }, 100);
    /** Each viewer's worst gap to the host over `ms`. */
    const judge = async (what: string, ms = 3000) => {
      const worst = new Map<string, number>(viewers.map((u) => [u, 0]));
      for (const end = Date.now() + ms; Date.now() < end; await pause(100)) {
        const now = Date.now();
        for (const u of viewers) {
          const g = Math.abs(gapOf(u, now));
          worst.set(u, Math.max(worst.get(u)!, Number.isNaN(g) ? Infinity : g));
        }
      }
      for (const u of viewers) {
        const g = worst.get(u)!;
        say(`${g <= SYNC_S ? "PASS" : "FAIL"} ${what}: ${u} within 0.15 s of the host (at most ${g.toFixed(2)}s apart)`);
      }
    };
    try {
      // The long copy, 8 Mbps: the two-minute one ran out before the end.
      await api("/api/test/reset?stream=copy4long");
      await api("/api/test/flow?user=u-host&latencyMs=40");
      for (const f of far) {
        await api(`/api/test/flow?user=${f.user}&${f.flow}`);
        say(`    ${f.user}: ${f.where}`);
      }
      hostQuery = "&net=40,10";
      // Their sound quiet throughout, so the nudge plays as it would in a
      // quiet stretch of a film: it closes what a step used to (17 December).
      viewerQuery = `&net=${far[0].net}&clock=${far[0].clock}&quiet`;
      setHostOn(false);
      setFrames(nextFrames);
      await pause(100);
      const gen = currentGen;
      trailGen = String(gen);
      const farSrc = (i: number, again = "") =>
        `${location.protocol}//${i === 1 ? `v2.localhost:${Number(port) + 1}` : `v3.localhost:${port}`}/test/sync-player.html?user=${far[i].user}&autojoin${extra}&net=${far[i].net}&clock=${far[i].clock}&quiet${again}&gen=${gen}`;
      setMoreViewers([farSrc(1), farSrc(2)]);
      await waitFor(() => viewers.every((u) => latest.get(u)?.joined), 60_000, "the viewers to join");
      setHostOn(true);
      await waitFor(() => ["u-host", ...viewers].every((u) => firstPlay(u)), 90_000, "everyone to start");
      await pause(10_000);
      await judge("ten seconds in");

      say("… the host skips a minute ahead");
      for (let i = 0; i < 6; i++) hostKey("ArrowRight");
      await pause(15_000);
      await judge("after the skip ahead");

      say("… the host pauses");
      hostKey(" ");
      await pause(5_000);
      {
        // Behind where the host paused: there. Ahead — the pause reached it
        // that much after the host — it keeps its place, as nothing is shown
        // twice, and starts late by as much (judged after the pause).
        const now = Date.now();
        for (const u of viewers) {
          const r = latest.get(u);
          const g = gapOf(u, now);
          say(`${r?.paused && g >= -SYNC_S ? "PASS" : "FAIL"} paused: ${u} paused with the host, not behind it by more than 0.15 s (${r?.paused ? "paused" : "playing"}, ${g >= 0 ? `${g.toFixed(2)}s ahead` : `${(-g).toFixed(2)}s behind`})`);
        }
      }
      say("… and plays again");
      hostKey(" ");
      await pause(8_000);
      await judge("after the pause");

      say("… the host goes back half a minute");
      const backAt = Date.now();
      for (let i = 0; i < 3; i++) hostKey("ArrowLeft");
      await pause(15_000);
      await judge("after going back");

      say("… the farthest viewer leaves and comes back");
      setMoreViewers([farSrc(1), ""]);
      await pause(3_000);
      const rejoinAt = Date.now();
      setMoreViewers([farSrc(1), farSrc(2, "&again=1")]);
      await waitFor(() => events.get("u-viewer3")?.find((e) => e.t > rejoinAt && e.tag === "Video" && e.msg === "playing"), 60_000, "the farthest viewer back");
      await pause(15_000);
      await judge("with the farthest viewer back");
      await pause(10_000);
      await judge("ten seconds on", 5_000);

      window.clearInterval(trailer);
      for (const u of viewers) {
        const t = trail.get(u)!;
        const back = t.slice(1).map((p, i) => ({ t: p.t, d: p.pos - t[i].pos }))
          .filter((x) => x.d < -0.05 && !(x.t >= backAt && x.t < backAt + 12_000) && !(u === "u-viewer3" && x.t >= rejoinAt - 3_000 && x.t < rejoinAt + 20_000));
        say(`${back.length === 0 ? "PASS" : "FAIL"} ${u} never sent back but by the host's going back${back.length ? ` (${back.map((x) => x.d.toFixed(2)).join(", ")}s)` : ""}`);
      }
      const spikes = (events.get("u-viewer2") ?? []).filter((e) => e.msg === "a spike on the room's messages").length;
      say(`    u-viewer2 had ${spikes} spikes on its messages`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      window.clearInterval(trailer);
      hostQuery = keepHost;
      viewerQuery = keepViewer;
      setMoreViewers([]);
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The host switching devices — its page gone and back, as another device or
   * a pop-out is — with a co-host in the room. On 11 December the co-host lost
   * the role when the host came back: it stood in for the host meanwhile, and
   * the host's return took its co-host away with the stand-in (sync.ts
   * standIn). It keeps it now, and the host is the host again.
   */
  /**
   * A viewer waiting ahead of the room when the host's picture stops and the
   * room stands for it. On 12 December, in Discord, a viewer of Endgame in 4K
   * stopped, went 20 s past the room to wait, and the host's picture stopped
   * just then; the room stood 30 s for it and went on from where it had
   * stopped, and the viewer waited the 20 s out ahead of it — 34 s of the film
   * it never saw. It goes back to where the room stands instead, fetching what
   * it jumped over as it does for a pause, and starts with the host.
   */
  /**
   * A viewer that ends up ahead of the room or behind it, within a few
   * seconds: it plays on, its speed nudged (lib/softSync), and is never
   * stood still for the room nor stepped over what it holds. On 17 December,
   * after the bot's container was reloaded, a viewer 4 s ahead of the host
   * stood 4 s for it; the user would rather a larger offset closed by the
   * nudge than a freeze or a skip. The fixture's sound is a tone that is never
   * quiet, so the nudge is only wanted here, never played: the gap stays.
   */
  async function runAheadOrBehind() {
    setRunning(true);
    const out: string[] = ["— a viewer ahead of the room or behind it plays on, nudged —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    const keepViewer = viewerQuery;
    try {
      // Its sound quiet throughout, so the nudge plays as it would in a
      // quiet stretch of a film.
      viewerQuery = `${keepViewer}&quiet`;
      await startOnce("stream=copy", {});
      await pause(20_000);
      // Ahead only: put back by a seek of its own, a player waits on its
      // decoder there and is caught up as a picture that stopped is, which is
      // not this. Behind the room, within the band, is "Viewers far away".
      const gapNow = () => {
        const now = Date.now();
        return posAt(latest.get("u-viewer")!, now) - posAt(latest.get("u-host")!, now);
      };
      const startedAt = Date.now();
      for (const [byS, label] of [[3, "3 s ahead"], [3, "3 s more ahead"]] as const) {
        const at = Date.now();
        (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "jump", byS }, "*");
        await pause(1_000);
        const firstGap = gapNow();
        await pause(8_000);
        const ev = (events.get("u-viewer") ?? []).filter((e) => e.t > at && e.t < at + 9_000);
        const stops = ev.filter((e) => e.tag === "Video" && e.msg === "pause");
        const moves = ev.filter((e) => e.tag === "Sync" && /holding till it gets here|^catching up with the room|waiting for it here|starting as the room gets here/.test(e.msg) ||
          e.tag === "Viewer" && /heartbeat drift correction|going past it to wait/.test(e.msg));
        // Wanted since the first jump: one already playing is kept, its speed
        // changed, and says nothing.
        const nudge = [...(events.get("u-viewer") ?? [])].reverse().find((e) => e.t > startedAt && e.t < at + 9_000 && e.tag === "Sync" && /^a speed nudge wanted/.test(e.msg));
        const h = latest.get("u-host")!;
        const v = latest.get("u-viewer")!;
        const now = Date.now();
        const gap = posAt(v, now) - posAt(h, now);
        const ahead = gap > 0.15;
        const behind = gap < -0.15;
        say(`${label}: the viewer ${gap >= 0 ? `${gap.toFixed(2)}s ahead of` : `${(-gap).toFixed(2)}s behind`} the host 9 s on`);
        say(`${!v.paused && !h.paused ? "PASS" : "FAIL"} both playing`);
        say(`${stops.length === 0 ? "PASS" : "FAIL"} the viewer's picture never stood still (${stops.length})`);
        say(`${moves.length === 0 ? "PASS" : "FAIL"} nor waited for the room or was moved${moves.length ? ` (${moves.map((e) => e.msg).join("; ")})` : ""}`);
        if (ahead || behind) {
          const rate = nudge ? Number(nudge.data.rate) : NaN;
          say(`${nudge && (ahead ? rate < 1 : rate > 1) ? "PASS" : "FAIL"} a nudge ${ahead ? "slower" : "faster"} wanted for it (${nudge ? rate : "none"})`);
        }
        const closed = firstGap - gap;
        say(`${closed >= 0.2 ? "PASS" : "FAIL"} and the gap closing by the nudge: ${firstGap.toFixed(2)}s to ${gap.toFixed(2)}s in 8 s`);
      }
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = keepViewer;
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * A viewer a tenth of a second from the room, where it was left until
   * 22 December: closed by one nudge from 0.05 s on (lib/softSync), and left
   * at that, however quiet the film stays.
   */
  async function runSmallOffset() {
    setRunning(true);
    const out: string[] = ["— a viewer 0.1 s ahead of the room: one nudge, and level —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    const keepViewer = viewerQuery;
    /** The gap over two seconds, its middle reading. */
    const gapOver = async () => {
      const seen: number[] = [];
      for (let i = 0; i < 20; i++) {
        const now = Date.now();
        seen.push(posAt(latest.get("u-viewer")!, now) - posAt(latest.get("u-host")!, now));
        await pause(100);
      }
      return seen.sort((a, b) => a - b)[10];
    };
    try {
      viewerQuery = `${keepViewer}&quiet`;
      await startOnce("stream=copy", {});
      await pause(18_000);
      const before = await gapOver();
      const at = Date.now();
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "drift", byS: 0.1 - before }, "*");
      await pause(1_000);
      const jumped = await gapOver();
      await pause(24_000);
      const after = await gapOver();
      await pause(10_000);
      const since = (events.get("u-viewer") ?? []).filter((e) => e.t > at);
      const nudges = since.filter((e) => e.tag === "Sync" && /^a speed nudge wanted/.test(e.msg));
      const ends = since.filter((e) => e.tag === "Sync" && /^a speed nudge ended/.test(e.msg));
      const stops = since.filter((e) => e.tag === "Video" && e.msg === "pause");
      const last = await gapOver();
      say(`${before.toFixed(3)}s off after its start, put to ${jumped.toFixed(3)}s, ${after.toFixed(3)}s off 27 s on and ${last.toFixed(3)}s 39 s on`);
      say(`${jumped > 0.06 && jumped < 0.14 ? "PASS" : "FAIL"} put about where it was meant`);
      say(`${nudges.length === 1 ? "PASS" : "FAIL"} one nudge (${nudges.map((e) => `${((e.t - at) / 1000).toFixed(1)}s ${JSON.stringify(e.data)}`).join("; ") || "none"})`);
      say(`${ends.length === 1 ? "PASS" : "FAIL"} that ended itself (${ends.map((e) => `${((e.t - at) / 1000).toFixed(1)}s ${JSON.stringify(e.data)}`).join("; ") || "never"})`);
      say(`${Math.abs(after) <= 0.05 && Math.abs(last) <= 0.05 ? "PASS" : "FAIL"} within 0.05 s of the host after it, and still`);
      say(`${stops.length === 0 ? "PASS" : "FAIL"} its picture never stood still (${stops.length})`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      viewerQuery = keepViewer;
      (window as unknown as { results?: string[] }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * "Buffering a lot?" asked of whoever is short of the film, each by its own
   * connection: of a viewer beside a host as short, whose picture stops first
   * and holds the room (22 December: the host asked four times, the viewer
   * never), and not of one that only waits for its host.
   */
  async function runBothShort() {
    setRunning(true);
    const out: string[] = ["— asked about quality, each for its own connection —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const offered = (user: string) => (events.get(user) ?? []).find((e) => e.tag === "Player" && /^buffering a lot, offering/.test(e.msg));
    const shown = (user: string) => /Buffering a lot\?/.test(latest.get(user)?.text ?? "");
    const query = "stream=copy4long&event=1&eventS=300&fresh=1&notes=1";
    try {
      // 8 Mbps of film for each of two, out of 8 Mbps in all, from the start:
      // slowed later, they had a minute of it in hand to live off.
      await startOnce(query, {}, 8_000);
      const at = Date.now();
      let bothSeen = false;
      for (const end = at + 150_000; Date.now() < end; await pause(250)) {
        bothSeen ||= shown("u-host") && shown("u-viewer");
        if (offered("u-host") && offered("u-viewer") && bothSeen) break;
      }
      await api("/api/test/upload?kbps=0");
      for (const user of ["u-host", "u-viewer"]) {
        const e = offered(user);
        say(`${e ? "PASS" : "FAIL"} both short: the ${user.slice(2)} is asked (${e ? `${((e.t - at) / 1000).toFixed(0)} s after, ${JSON.stringify(e.data)}` : "not in 150 s"})`);
      }
      say(`${bothSeen ? "PASS" : "FAIL"} and both see it at once`);

      // The host's segments of 4 s of film, 6.5 s each; the viewer's as fast as they come.
      await startOnce(query, {}, 0, "", async () => { await api("/api/test/pace?user=u-host&ms=6500"); });
      const only = Date.now();
      for (const end = only + 150_000; Date.now() < end && !offered("u-host"); await pause(250));
      await pause(15_000);
      await api("/api/test/pace?user=u-host&ms=0");
      const h = offered("u-host");
      const v = offered("u-viewer");
      say(`${h ? "PASS" : "FAIL"} the host alone short: it is asked (${h ? `${((h.t - only) / 1000).toFixed(0)} s after` : "not in 150 s"})`);
      say(`${!v ? "PASS" : "FAIL"} and the viewer waiting for it isn't${v ? ` (${JSON.stringify(v.data)})` : ""}`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await api("/api/test/upload?kbps=0").catch(() => {});
      await api("/api/test/pace?user=u-host&ms=0").catch(() => {});
      (window as unknown as { results?: string[] }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The seek bar's thumbnails with both players short of the film all along:
   * on 22 December, on Dune in 4K, each held the other's back and six of 13
   * never had them all. All of them now, by 105 s after the picture, or 120
   * with it stopped as a pass comes due (lib/previewTurn).
   */
  async function runThumbnailsBothShort() {
    setRunning(true);
    const out: string[] = ["— thumbnails with both players short of the film —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const of = (user: string, msg: RegExp) => (events.get(user) ?? []).filter((e) => e.tag === "Preview" && msg.test(e.msg));
    try {
      await startOnce("stream=copy4long&event=1&eventS=300&fresh=1&notes=1&previews=1", {}, 8_000);
      const at = Date.now();
      const users = ["u-host", "u-viewer"];
      for (const end = at + 150_000; Date.now() < end && !users.every((u) => of(u, /^frames complete/).length); await pause(250));
      for (const user of users) {
        const done = of(user, /^frames complete/)[0];
        const began = firstPlay(user) ?? at;
        const asked = of(user, /^pass requested/).map((e) => `${((e.t - began) / 1000).toFixed(0)} s${e.data.overS ? ` over ${e.data.overS} s` : ""}, ${e.data.bufferS} s in hand`);
        const took = done ? (done.t - began) / 1000 : Infinity;
        say(`${took <= 125 ? "PASS" : "FAIL"} the ${user.slice(2)} has them all (${done ? `${took.toFixed(0)} s after its picture` : "not in 150 s"}; passes asked at ${asked.join("; ") || "none"})`);
        say(`${of(user, /^pass requested/).some((e) => e.data.overS) ? "PASS" : "FAIL"} some of them by their time being up`);
      }
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await api("/api/test/upload?kbps=0").catch(() => {});
      (window as unknown as { results?: string[] }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  async function runHostStopsWhileViewerAhead() {
    setRunning(true);
    const out: string[] = ["— the host's picture stops while a viewer waits ahead of the room —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const after = (user: string, t: number, msg: RegExp) => (events.get(user) ?? []).filter((e) => e.t >= t && msg.test(e.msg));
    try {
      await startOnce("stream=copy4long&event=1&eventS=300&fresh=1", {}, 40_000);
      await pause(10_000);
      const stalledAt = Date.now();
      // The host's downloads from here a little faster than the film: after
      // the skip it starts with a few seconds in hand and gains little, so a
      // hold stops its picture within seconds.
      await api("/api/test/pace?user=u-host&ms=3700");
      // The viewer's slower than the film, and held past the host's start:
      // its picture there comes in after the room has gone on, and it goes
      // past the room to wait, as after its download hung in Discord.
      await api("/api/test/pace?user=u-viewer&ms=7000");
      await api("/api/test/stall?user=u-viewer&ms=16000");
      // Three minutes on: past all either holds.
      for (let i = 0; i < 18; i++) hostKey("ArrowRight");
      say("… the host skips three minutes on; the viewer's picture there comes late");
      const landed = await waitFor(() => after("u-viewer", stalledAt, /going past it to wait there/)[0], 90_000, "the viewer to go past the room");
      // Its downloads at full speed once the room stands: its network was
      // fine in Discord, only a download had hung.
      void waitFor(() => after("u-host", landed.t, /^host's picture not ready/)[0], 60_000, "")
        .then(() => api("/api/test/pace?user=u-viewer&ms=0")).catch(() => {});
      await api("/api/test/stall?user=u-host&ms=30000");
      const heldHostAt = Date.now();
      say(`    the viewer went ${(Number(landed.data.toS) - Number(landed.data.roomS)).toFixed(1)}s past the room; holding the host's downloads 30 s`);
      const stood = await waitFor(() => after("u-host", heldHostAt, /^host's picture not ready/)[0], 30_000, "the host's picture to stop");
      const stoodAtS = Number(stood.data.posS);
      const viewerWaitsAt = latest.get("u-viewer")?.pos ?? NaN;
      say(`    the room stood at ${stoodAtS.toFixed(1)}s, ${((stood.t - heldHostAt) / 1000).toFixed(1)}s on; the viewer at ${viewerWaitsAt.toFixed(1)}s`);
      const ran = await waitFor(() => after("u-host", stood.t, /^the room runs/)[0], 60_000, "the room to run again");
      await pause(6_000);
      const back = after("u-viewer", stood.t, /what was jumped over is in, back to/);
      const fetching = after("u-viewer", stood.t, /fetching what was jumped over/);
      const viewerPlays = after("u-viewer", ran.t - 500, /^playing$/)[0];
      say(`${!(viewerWaitsAt > stoodAtS + 1) ? "    (the viewer wasn't ahead when the room stood: nothing to fetch)" : `${fetching.length > 0 ? "PASS" : "FAIL"} the viewer fetches what it jumped over while the room stands (${fetching.length})`}`);
      if (viewerWaitsAt > stoodAtS + 1) say(`${back.length > 0 ? "PASS" : "FAIL"} and goes back to where the room stands (${back.map((e) => e.msg.replace(/^.*back to /, "")).join(", ") || "never"})`);
      const fromS = viewerPlays ? Number(viewerPlays.data.posS) : NaN;
      say(`${fromS <= stoodAtS + 0.5 ? "PASS" : "FAIL"} it starts from where the room went on from, not past it (${fromS.toFixed(2)}s against ${stoodAtS.toFixed(2)}s)`);
      // Each player where its last report puts it now, over three seconds.
      const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
      let worst = 0;
      for (const end = Date.now() + 3000; Date.now() < end; await pause(100)) {
        const h = latest.get("u-host");
        const v = latest.get("u-viewer");
        const g = h && v && !v.paused ? Math.abs(posAt(v, Date.now()) - posAt(h, Date.now())) : Infinity;
        worst = Math.max(worst, g);
      }
      say(`${worst <= 0.15 ? "PASS" : "FAIL"} and plays within 0.15 s of the host (at most ${worst.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      await api("/api/test/pace?user=u-host&ms=0").catch(() => {});
      await api("/api/test/pace?user=u-viewer&ms=0").catch(() => {});
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  async function runCoHostThroughHostReload() {
    setRunning(true);
    const out: string[] = ["— a co-host through the host's device switch —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const posAt = (r: Report, at: number) => r.pos + (!r.paused && r.ready >= 3 ? (at - r.t) / 1000 : 0);
    try {
      await api("/api/test/reset");
      setHostOn(false);
      setFrames(nextFrames);
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      setHostOn(true);
      await waitFor(() => firstPlay("u-host") && firstPlay("u-viewer"), 60_000, "both to start");
      await pause(4_000);
      hostFixture()?.actions?.sendSetCoHost("u-viewer", true);
      await waitFor(() => latest.get("u-viewer")?.coHost, 10_000, "the viewer to be made co-host");
      say("    the viewer made co-host");
      const reloadAt = Date.now();
      const win = hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
      win?.sessionStorage.setItem("pdt:test:poppedOut", "1");
      win?.location.reload();
      say("… the host's page gone and back, as a device switch is");
      const roles: Array<{ t: number; coHost: boolean; host: boolean }> = [];
      let hostBackAt = 0;
      while (Date.now() - reloadAt < 40_000) {
        await pause(200);
        const v = latest.get("u-viewer");
        if (v) roles.push({ t: Date.now(), coHost: !!v.coHost, host: !!v.isHost });
        const h = latest.get("u-host");
        const reloaded = (events.get("u-host") ?? []).some((e) => e.t > reloadAt && e.tag === "HLS" && e.msg === "starting session");
        if (!hostBackAt && reloaded && h?.isHost && !h.paused && h.ready >= 3) hostBackAt = Date.now();
        if (hostBackAt && Date.now() - hostBackAt > 5_000) break;
      }
      say(`${hostBackAt ? "PASS" : "FAIL"} the host is the host again, playing (${hostBackAt ? `${((hostBackAt - reloadAt) / 1000).toFixed(1)}s after` : "never"})`);
      const v = latest.get("u-viewer");
      say(`${v?.coHost && !v.isHost ? "PASS" : "FAIL"} the viewer is co-host once the host is back (co-host ${String(v?.coHost)}, host ${String(v?.isHost)})`);
      const lost = roles.filter((r) => hostBackAt && r.t > hostBackAt && !r.coHost).length;
      say(`${hostBackAt && lost === 0 ? "PASS" : "FAIL"} and keeps it (${lost} samples without it after the host was back)`);
      await pause(5_000);
      const now = Date.now();
      const h2 = latest.get("u-host");
      const v2 = latest.get("u-viewer");
      const gap = h2 && v2 ? Math.abs(posAt(v2, now) - posAt(h2, now)) : NaN;
      say(`${gap <= 0.15 ? "PASS" : "FAIL"} and they play on together (${gap.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      try { (hostFrame.current?.contentWindow as (Window & typeof globalThis) | null | undefined)?.sessionStorage.removeItem("pdt:test:poppedOut"); } catch { /* gone */ }
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  async function runViewerStall() {
    setRunning(true);
    const out: string[] = ["— the viewer's picture stopping mid-film —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    latest.clear();
    events.clear();
    const { samples, stop } = sampleBoth();
    try {
      await api("/api/test/reset");
      // The viewer's connection a little faster than the stream, so its buffer stays short.
      await api("/api/test/pace?user=u-viewer&ms=2600");
      setHostOn(false);
      setFrames(nextFrames);
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      setHostOn(true);
      await waitFor(() => firstPlay("u-host") && firstPlay("u-viewer"), 60_000, "both to start");
      await pause(8_000);
      say("… holding the viewer's stream back for 20s");
      const from = samples.length;
      await api("/api/test/stall?user=u-viewer&ms=20000");
      const stoppedAt = await waitFor(() => {
        const v = latest.get("u-viewer");
        return v && !v.paused && v.ready < 3 ? v.t : null;
      }, 40_000, "the viewer's picture to stop");
      const backAt = await waitFor(() => {
        const v = latest.get("u-viewer");
        return v && v.t > stoppedAt + 3000 && !v.paused && v.ready >= 3 ? v.t : null;
      }, 60_000, "the viewer's picture to come back");
      await pause(10_000);
      stop();
      const during = samples.slice(from);
      const held = during.filter((s) => s.t > stoppedAt && (s.host.paused || s.host.waiting)).length;
      say(`${held === 0 ? "PASS" : "FAIL"} the host plays on while the viewer's picture is stopped (${held} samples held)`);
      const own = during.filter((s) => s.t > stoppedAt && s.t < backAt && s.viewer.loading).length;
      say(`${own > 0 ? "PASS" : "FAIL"} the viewer on its own loading screen meanwhile`);
      const back = during.slice(1).map((s, i) => s.viewer.pos - during[i].viewer.pos).filter((d) => d < -0.05);
      say(`${back.length === 0 ? "PASS" : "FAIL"} never sent back${back.length ? ` (${back.map((d) => d.toFixed(2)).join(", ")}s)` : ""}`);
      // Back in step the moment its picture moves again, not behind and then
      // moved: a picture moving before and after a jump is a stutter.
      const backSample = during.find((s) => s.t >= backAt);
      const backApart = backSample ? Math.abs(backSample.viewer.pos - backSample.host.pos) : NaN;
      say(`${backApart < 1 ? "PASS" : "FAIL"} its picture comes back in step with the room (${backApart.toFixed(2)}s apart)`);
      const moving = during.filter((s) => s.t > backAt);
      const jumps = moving.slice(1).map((s, i) => s.viewer.pos - moving[i].viewer.pos).filter((d) => d > 1.5);
      say(`${jumps.length === 0 ? "PASS" : "FAIL"} and isn't moved again once it plays${jumps.length ? ` (${jumps.map((d) => d.toFixed(2)).join(", ")}s)` : ""}`);
      const asked = (events.get("u-viewer") ?? []).some((e) => /asking the room to wait for it/.test(e.msg));
      say(`${!asked ? "PASS" : "FAIL"} without asking the room to wait for it`);
      const end = during[during.length - 1];
      const apart = Math.abs(end.viewer.pos - end.host.pos);
      say(`${apart < 1 && !end.viewer.paused && !end.host.paused ? "PASS" : "FAIL"} and they play on together (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      stop();
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * The viewer's picture stopping with the buffer in front of it, as a decoder
   * can: on 16 October one viewer's stuck three seconds into every episode,
   * ten seconds in hand, and the whole room stopped two seconds for it each
   * time. The room plays on, and the viewer is going again, in step, at once.
   */
  async function runViewerFreeze() {
    setRunning(true);
    const out: string[] = ["— the viewer's picture stuck with the buffer ahead of it —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    latest.clear();
    events.clear();
    const { samples, stop } = sampleBoth();
    try {
      await api("/api/test/reset");
      setHostOn(false);
      setFrames(nextFrames);
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      setHostOn(true);
      await waitFor(() => firstPlay("u-host") && firstPlay("u-viewer"), 60_000, "both to start");
      await pause(8_000);
      const from = samples.length;
      const frozenAt = Date.now();
      const frozenPos = latest.get("u-viewer")!.pos;
      (viewerFrame.current?.contentWindow as Window | null | undefined)?.postMessage({ kind: "freeze" }, "*");
      say(`… the viewer's picture stuck at ${frozenPos.toFixed(1)}s with the buffer ahead`);
      const goingAt = await waitFor(() => {
        const v = latest.get("u-viewer");
        return v && v.t > frozenAt + 300 && v.ready >= 3 && !v.paused && v.pos > frozenPos + 0.3 ? v.t : null;
      }, 30_000, "the viewer's picture to go again");
      await pause(8_000);
      stop();
      const during = samples.slice(from);
      const held = during.filter((s) => s.t > frozenAt && (s.host.paused || s.host.waiting)).length;
      say(`${held === 0 ? "PASS" : "FAIL"} the host plays on (${held} samples held)`);
      say(`${goingAt - frozenAt < 1500 ? "PASS" : "FAIL"} the viewer is going again within a second and a half (${goingAt - frozenAt} ms)`);
      const back = during.slice(1).map((s, i) => s.viewer.pos - during[i].viewer.pos).filter((d) => d < -0.05);
      say(`${back.length === 0 ? "PASS" : "FAIL"} never sent back${back.length ? ` (${back.map((d) => d.toFixed(2)).join(", ")}s)` : ""}`);
      const moves = (events.get("u-viewer") ?? []).filter((e) => e.t > frozenAt && /catching up with the room|stepping it|drift correction|correcting to room|going past it/.test(e.msg));
      say(`${moves.length === 1 ? "PASS" : "FAIL"} in one move (${moves.map((e) => e.msg).join("; ") || "none"})`);
      const asked = (events.get("u-viewer") ?? []).some((e) => e.t > frozenAt && /asking the room to wait for it/.test(e.msg));
      say(`${!asked ? "PASS" : "FAIL"} without asking the room to wait for it`);
      const end = during[during.length - 1];
      const apart = Math.abs(end.viewer.pos - end.host.pos);
      say(`${apart < 1 && !end.viewer.paused && !end.host.paused ? "PASS" : "FAIL"} and they play on together (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      stop();
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  /**
   * Both players on one connection a little slower than the film — a copy of
   * 8 Mbps, the bot's upload 14 Mbps between the two: started with three
   * seconds in hand, each stopped every twenty-odd seconds, and every stop is
   * the room's. They wait a little longer to start, for more in hand — ten
   * seconds more at most (lib/readyCushion) — and stop once at most in the
   * minute after; then, having stopped, they wait for more again.
   */
  async function runSlowLink() {
    setRunning(true);
    const out: string[] = ["— a connection a little slower than the film —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    try {
      const r = await startOnce("stream=copy4", {}, 14_000);
      say(`started ${r.startS.toFixed(1)}s after play, host ${r.hostAheadS.toFixed(1)}s in hand, viewer ${r.viewerAheadS.toFixed(1)}s, ${r.apartMs} ms apart`);
      say(`    the viewer started ${r.apartMs} ms after the host, the room waiting for nobody but it`);
      say(`${r.hostAheadS >= 6 ? "PASS" : "FAIL"} with more in hand than the three seconds it used to start on (${r.hostAheadS.toFixed(1)}s)`);
      const startedAt = Date.now();
      await pause(60_000);
      // A stop anybody sees: half a second or more, which the loading screen
      // goes up for, until the picture plays again. The element also says it
      // is waiting for a few milliseconds at a segment that comes just in time.
      const stops = (user: string) => {
        const video = (events.get(user) ?? []).filter((e) => e.t > startedAt && e.tag === "Video");
        return video.filter((e, i) => /waiting \(buffer starved\)/.test(e.msg) &&
          (video.slice(i + 1).find((n) => n.msg === "playing")?.t ?? Infinity) - e.t >= 500).length;
      };
      say(`${stops("u-host") <= 1 && stops("u-viewer") <= 1 ? "PASS" : "FAIL"} and each stops once at most in the minute after (host ${stops("u-host")}, viewer ${stops("u-viewer")})`);
      const h = latest.get("u-host")!;
      const v = latest.get("u-viewer")!;
      say(`${Math.abs(v.pos - h.pos) < 1 && !h.paused && !v.paused ? "PASS" : "FAIL"} and they are together (${Math.abs(v.pos - h.pos).toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  async function run() {
    setRunning(true);
    const out: string[] = ["— the host's stream held back —"];
    const say = (line: string) => { out.push(line); setLines([...out]); };
    setLines([...out]);
    const samples: Sample[] = [];
    let sampler = 0;
    latest.clear();
    events.clear();
    try {
      await api("/api/test/reset");
      // The host's connection: one 3s segment every 2.6s, a little faster
      // than it plays. And its stream slow to start.
      await api("/api/test/pace?user=u-host&ms=2600");
      await api("/api/test/stall?user=u-host&ms=5000");
      setHostOn(false);
      setFrames(nextFrames);
      say("… click Join in the viewer's frame");
      await waitFor(() => latest.get("u-viewer")?.joined, 60_000, "the viewer to join");
      setHostOn(true);
      await waitFor(() => latest.has("u-host"), 20_000, "the host to load");
      sampler = window.setInterval(() => {
        const host = latest.get("u-host");
        const viewer = latest.get("u-viewer");
        if (host && viewer) samples.push({ t: Date.now(), host, viewer });
      }, 200);

      const hostStarted = await waitFor(() => firstPlay("u-host"), 45_000, "the host to start");
      const viewerStarted = await waitFor(() => firstPlay("u-viewer"), 45_000, "the viewer to start");
      say(`${Math.abs(viewerStarted - hostStarted) < 700 ? "PASS" : "FAIL"} the viewer and the host start together (viewer ${viewerStarted - hostStarted} ms after)`);
      // "Loading…" while its own picture loads; "Waiting for host…" once it is
      // in, with enough of it in hand to go on, and the host's isn't.
      const heldBeforeStart = samples.some((s) => s.viewer.waiting &&
        (s.viewer.text.includes("Loading…") || (s.viewer.text.includes("Waiting for host…") && s.viewer.own === "ready")));
      say(`${heldBeforeStart ? "PASS" : "FAIL"} and the viewer's screen says "Loading…" or "Waiting for host…" while it waits`);
      // "Waiting for host…" only on the viewer, and only with enough of its own picture in hand (15 December).
      const wordy = samples.filter((s) => /Downloading at|Everyone starts|connection is/.test(s.viewer.text + s.host.text) ||
        /Waiting for/.test(s.host.text) || (/Waiting for/.test(s.viewer.text) && s.viewer.own !== "ready")).length;
      say(`${wordy === 0 ? "PASS" : "FAIL"} and nothing more than that (${wordy} samples said more)`);

      await pause(12_000);
      say("… holding the host's stream back for 8s");
      // (Then for 25s: see below.)
      await api("/api/test/stall?user=u-host&ms=8000");
      const stallFrom = samples.length;
      {
        // What it went on with is picture enough to ride a hold like that out
        // (lib/readyCushion); a longer one stops it.
        await pause(12_000);
        const shortStops = samples.slice(stallFrom).filter((s) => !s.host.paused && s.host.ready < 3).length;
        say(`${shortStops <= 2 ? "PASS" : "FAIL"} the host rides that out on what it has in hand (stopped in ${shortStops} samples)`);
        say("… and back for 25s");
        await api("/api/test/stall?user=u-host&ms=25000");
        const longFrom = samples.length;
        const hostStalled = await waitFor(() => {
          const h = latest.get("u-host");
          return h && !h.paused && h.ready < 3 ? h.t : null;
        }, 40_000, "the host's picture to stop");
        say(`(the host's picture stopped ${Math.round((hostStalled - samples[longFrom].t) / 100) / 10}s after)`);
        await waitFor(() => { const h = latest.get("u-host"); return h && h.ready >= 3 && !h.paused; }, 45_000, "the host to go on");
        await pause(12_000);
        window.clearInterval(sampler);
      }

      const during = samples.slice(stallFrom);
      const maxAhead = Math.max(...during.map((s) => s.viewer.pos - s.host.pos));
      say(`${maxAhead < 1.5 ? "PASS" : "FAIL"} the viewer is never more than a moment ahead of the host (at most ${maxAhead.toFixed(2)}s)`);
      {
        const held = during.some((s) => s.viewer.paused && s.viewer.waiting);
        say(`${held ? "PASS" : "FAIL"} the viewer holds while the host's picture is stopped`);
        const toldWhy = during.some((s) => /Waiting for host…/.test(s.viewer.text));
        say(`${toldWhy ? "PASS" : "FAIL"} and the viewer's screen says it is waiting for the host`);
      }

      const back = samples.slice(1)
        .map((s, i) => s.viewer.pos - samples[i].viewer.pos)
        .filter((d) => d < -0.05);
      say(`${back.length === 0 ? "PASS" : "FAIL"} the viewer is never sent back${back.length ? ` (${back.map((d) => d.toFixed(2)).join(", ")}s)` : ""}`);
      const rewinds = (events.get("u-viewer") ?? []).filter((e) =>
        /drift correction|correcting to room position/.test(e.msg) && Number(e.data.toS) < Number(e.data.fromS));
      say(`${rewinds.length === 0 ? "PASS" : "FAIL"} no correction moves the viewer backwards (${rewinds.length})`);

      const end = samples[samples.length - 1];
      const apart = Math.abs(end.viewer.pos - end.host.pos);
      say(`${apart < 1 ? "PASS" : "FAIL"} back together after the stall (${apart.toFixed(2)}s apart)`);
    } catch (err) {
      say(`FAIL ${String(err)}`);
    } finally {
      window.clearInterval(sampler);
      (window as unknown as { results?: string[]; events?: typeof events }).results = out;
      (window as unknown as { events?: typeof events }).events = events;
      setRunning(false);
    }
  }

  return (
    <>
      <div className="bar">
        <button disabled={running} onClick={() => void run()}>{running ? "Running…" : "Run"}</button>
        <button disabled={running} onClick={() => void runSeeks()}>Seeks and pauses</button>
        <button disabled={running} onClick={() => void runSlowViewer(5000)}>Slow viewer</button>
        <button disabled={running} onClick={() => void runSkipBeforeFirstSegment()}>Skip before a viewer's first segment</button>
        <button disabled={running} onClick={() => void runSlowViewer(20000)}>Very slow viewer</button>
        <button disabled={running} onClick={() => void runViewerStall()}>Viewer stalls</button>
        <button disabled={running} onClick={() => void runFarAway()}>Viewers far away</button>
        <button disabled={running} onClick={() => void runCoHostThroughHostReload()}>Co-host through the host's device switch</button>
        <button disabled={running} onClick={() => void runHostFarAway()}>Host far away</button>
        <button disabled={running} onClick={() => void runAheadOrBehind()}>Viewer ahead or behind plays on</button>
        <button disabled={running} onClick={() => void runSmallOffset()}>Viewer a tenth of a second off</button>
        <button disabled={running} onClick={() => void runBothShort()}>Asked about quality</button>
        <button disabled={running} onClick={() => void runThumbnailsBothShort()}>Thumbnails, both short</button>
        <button disabled={running} onClick={() => void runHostStopsWhileViewerAhead()}>Host stops while a viewer waits ahead</button>
        <button disabled={running} onClick={() => void runViewerFreeze()}>Viewer's picture freezes</button>
        <button disabled={running} onClick={() => void runSlowLink()}>Slow connection</button>
        <button disabled={running} onClick={() => void runStartup()}>Start-up</button>
        <button disabled={running} onClick={() => void runCopySkip()}>Skip in a copy</button>
        <button disabled={running} onClick={() => void runCopySkipInPlace()}>Skip ahead inside a copy</button>
        <button disabled={running} onClick={() => void runCopySkipInPlace(8_000)}>Skip ahead inside a copy, slow</button>
        <button disabled={running} onClick={() => void runCopySkipInPlace(30_000, 180)}>Skip far ahead inside a copy</button>
        <button disabled={running} onClick={() => void runSkipToSliver(false)}>Skip to a segment's last moments</button>
        <button disabled={running} onClick={() => void runSkipToSliver(true)}>Skip to a segment's last moments, rebuilt</button>
        <button disabled={running} onClick={() => void runStartAtSliver()}>Resume in a segment's last moments</button>
        <button disabled={running} onClick={() => void runPlexLength()}>Plex's length far too long</button>
        <button disabled={running} onClick={() => void runControlsClick()}>Clicks on the controls</button>
        <button disabled={running} onClick={() => void runLandAfterSlowSkip()}>Landing after a slow skip</button>
        <button disabled={running} onClick={() => void runPictureAfterRoom("start")}>Viewer's picture after the room starts</button>
        <button disabled={running} onClick={() => void runPictureAfterRoom("skip")}>Viewer's picture after the room skips on</button>
        <button disabled={running} onClick={() => void runPictureLittleLate()}>Viewer's picture a little late after a skip</button>
        <button disabled={running} onClick={() => void runPictureMomentLate()}>Viewer's picture a moment late after a skip</button>
        <button disabled={running} onClick={() => void runLateJoin()}>Late joiner</button>
        <button disabled={running} onClick={() => void runNewJoiner(null)}>New joiner, fast</button>
        <button disabled={running} onClick={() => void runNewJoiner(3000)}>New joiner, modest</button>
        <button disabled={running} onClick={() => void runHandToJoiner()}>Host handed to a joiner</button>
        <button disabled={running} onClick={() => void runSkipBurst()}>Skips in a burst, in a copy</button>
        <button disabled={running} onClick={() => void runPopOut("host")}>Host pops out</button>
        <button disabled={running} onClick={() => void runPopOut("viewer")}>Viewer pops out</button>
        <button disabled={running} onClick={() => void runPopOut("host", "slow")}>Host pops out, slow back</button>
        <button disabled={running} onClick={() => void runPopOut("host", "long")}>Host pops out, long back</button>
        <button disabled={running} onClick={() => void runPopOutCache()}>Pop out, from the cache</button>
        <button disabled={running} onClick={() => void runPopOutCache("viewer")}>Viewer pops out, from the cache</button>
        <button disabled={running} onClick={() => void runPopOutCache("viewer", true)}>Viewer pops out, browser's cache let go</button>
        <button disabled={running} onClick={() => void runPopOutOwnTracks()}>Viewer pops out, own tracks</button>
        <button disabled={running} onClick={() => void runHostBackOwnStream()}>Host back where it can't play the room's stream</button>
        <button disabled={running} onClick={() => void runHostBackOwnStream(true)}>Host back on a stream that barely keeps up</button>
        <button disabled={running} onClick={() => void runJoinWhileAhead()}>Join while ahead</button>
        <button disabled={running} onClick={() => void runHostFarViewerNear()}>Host far, viewer near, one upload</button>
        <button disabled={running} onClick={() => void runSameColo()}>Two behind one location</button>
        <button disabled={running} onClick={() => void runNextTitle()}>Next title, together</button>
        <button disabled={running} onClick={() => void runJoinerStalls()}>Joiner stalls</button>
        <button disabled={running} onClick={() => void runJoinerStalls(35)}>Joiner stalls later</button>
        <button disabled={running} onClick={() => void runMemory()}>Memory over a long copy</button>
        <button disabled={running} onClick={() => void runMemory(60)}>Memory, engine full</button>
        <button disabled={running} onClick={() => void runMemory(60, "&parts=0")}>Memory, engine full, no parts</button>
        <button disabled={running} onClick={() => void runMemory(60, "", true)}>Memory, engine full, skipping</button>
        <button disabled={running} onClick={() => void runMemory(60, "", true, 12000)}>Memory, engine full, skipping, slow</button>
        <button disabled={running} onClick={() => void runMemory(60, "&parts=0", true)}>Memory, engine full, skipping, no parts</button>
        <button disabled={running} onClick={() => void runAlonePopOut()}>Host alone pops out</button>
        <button disabled={running} onClick={() => void runPreviewAhead()}>Preview frames from the title's page</button>
        <button disabled={running} onClick={() => void runPausedJoinPreviews()}>Joining a paused room: preview frames</button>
        <button disabled={running} onClick={() => void runSkipThenPause()}>Skip then pause</button>
        <button disabled={running} onClick={() => void runNextDuringSkip()}>Next during a skip</button>
        <button disabled={running} onClick={() => void runKeyframeStart()}>Keyframe start</button>
        <button disabled={running} onClick={() => void runBufferedSkip()}>Skip in the buffer</button>
        <button disabled={running} onClick={() => void runRewind()}>Rewind</button>
        <button disabled={running} onClick={() => void runSlowHostRewind()}>Host's rewind slow to show</button>
        <button disabled={running} onClick={() => void runSlowHostRewind(1800)}>Host's rewind very slow to show</button>
        <button disabled={running} onClick={() => void runClockSet()}>Clocks set while playing</button>
        <button disabled={running} onClick={() => void runSeekingWords()}>Seeking words</button>
        <button disabled={running} onClick={() => void runMessages()}>Messages</button>
        <button disabled={running} onClick={() => void runHostLeavesHdr(false)}>Host's screen leaves HDR</button>
        <button disabled={running} onClick={() => void runHostLeavesHdr(true)}>Host's screen leaves HDR, viewer in SDR</button>
        <button disabled={running} onClick={() => void runSubtitleReads()}>Subtitles as read</button>
        <pre id="results">{lines.join("\n")}</pre>
      </div>
      {frames > 0 && (
        <div className="frames" key={frames}>
          {/* The viewer first, so it is in the room when the host starts. */}
          <iframe ref={viewerFrame} title="viewer" src={src(frames).viewer} allow="autoplay" />
          {hostOn ? <iframe ref={hostFrame} title="host" src={src(frames).host} allow="autoplay" /> : <div />}
          {moreViewers.map((address) => address && <iframe key={address} title="another viewer" src={address} allow="autoplay" />)}
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Runner />);
