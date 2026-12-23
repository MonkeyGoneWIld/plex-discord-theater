/**
 * The ffmpeg playback engine: streams this server makes from the file itself,
 * rather than asking Plex's transcoder for them (PLAYBACK_ENGINE=ffmpeg).
 *
 * Each stream (a session id, which the room and its players share) has one
 * run at a time: one ffmpeg, started where the player asked — the start, or a
 * seek's `?offset=` — writing numbered MPEG-TS segments into a folder of its
 * own and announcing each one on stdout when it is complete; or fragmented
 * MP4 ones and the init segment they share, for AV1 and for Opus or FLAC kept
 * as they are (plan.ts). Every segment is measured as it arrives
 * (ts-timestamps.ts, mp4-timestamps.ts) and listed at its true length, in
 * film time, in an EVENT playlist the same shape as a Plex copy's
 * (measured-playlist.ts) — so the player, its seeks and its pop-outs treat the
 * two the same. A seek past what is listed restarts the run there, as it does
 * for a Plex copy.
 *
 * The run goes on flat out to the end of the film: a copy is done in a minute
 * or two, a re-encode in ten to thirty, and from then on a seek anywhere plays
 * at once, from here. Plex's copies are held a few minutes ahead because Plex
 * ends a session that reaches the end of the file; nothing here does.
 * FFMPEG_LOOKAHEAD holds a run that far ahead of whoever is watching instead
 * (SIGSTOP), carrying on once they near it. A start goes first: runs already
 * well ahead of their watchers give way to it for a few seconds (giveWay).
 * Everything a run wrote is kept, on disk in STREAM_CACHE_DIR, until the
 * stream ends, so going back is served from here.
 *
 * A run started mid-film — a resume, a seek — makes what it skipped as well,
 * once it has reached the end of the file: a second ffmpeg, from the start of
 * the film up to where the run's picture begins (Before). A seek back into
 * that is then served from what was made, as is any restart into the run's
 * own stretch: the run under a new key, listed whole, rather than a new
 * ffmpeg (rekey). A run that dies
 * answers 410 for its playlist, which the player meets by restarting where it
 * is; a title that keeps dying is left to Plex.
 *
 * The URLs are Plex-shaped — /video/:/transcode/universal/session/<key>/base/
 * — with a key of this server's own, so the segment route and the player
 * work unchanged. Nothing with one of these keys
 * is ever sent to Plex.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { firstKeyframe, videoSpan } from "../ts-timestamps.js";
import { initTracks, mp4Span, type Mp4Track } from "../mp4-timestamps.js";
import { directStreamCacheDir, type CopiedSegment } from "../direct-stream.js";
import { measuredPlaylist, round3, type MeasuredSegment } from "../measured-playlist.js";
import { logEvent } from "../logger.js";
import { adminHooks } from "../admin-hooks.js";
import { LruMap } from "../lru.js";
import { streamBandwidth, type Bandwidth } from "../stream-bandwidth.js";
import { ffmpegPath, lookaheadS, maxEncodes } from "./config.js";
import { cpuUse, gpuUse, readUse, sampleGpu, useFigures, type GpuSample } from "./gpu-use.js";
import { dropHot, hotSegment, keepHot } from "./hot-segments.js";
import { labelInitForHdr, labelInitForSdr, type HdrMeta } from "./hdr-init.js";
import { COPY_CLOCK_OFFSET_S } from "./plan.js";
import { splitSegment } from "./split-segment.js";

/** How far past the watcher a run is when its speed is logged, unless
 *  FFMPEG_LOOKAHEAD pauses it before. */
const SPEED_AFTER_S = 180;
/** Runs this far past their watchers give way to a start (giveWay)... */
const GIVE_WAY_AHEAD_S = 90;
/** ...until it has this much made past where it started, */
const GIVE_WAY_UNTIL_S = 60;
/** or for this long at most: their watchers are still 70 s from their edge. */
const GIVE_WAY_MAX_MS = 20_000;
/** Seconds listed before the first playlist is handed out — see direct-stream.ts. */
const READY_SPAN_S = 30;
/**
 * A re-encode's: four segments. It went out with the next segment listed, one
 * or two, and a player started on those knew nothing of the rest until hls.js
 * next read the playlist: on 18 October every start of one went on 1 to 3 s
 * in hand and stopped a few seconds later. Thirty seconds cost 3.5 s before
 * the first picture on Intel's GPU, too long; twelve is about 1.5 s.
 */
const READY_SPAN_ENCODE_S = 12;
/** How long the first playlist waits for READY_SPAN_S: inside hls.js's 10 s. */
const READY_TIMEOUT_MS = 6_000;
/** How long a start waits for the first segment before leaving the stream to Plex. */
const FIRST_SEGMENT_TIMEOUT_MS = Number(process.env.PDT_FFMPEG_FIRST_SEGMENT_MS) || 10_000;
/** Never advertised lower than this. */
const MIN_TARGET_DURATION = 6;
/** A run nobody has asked about for this long is stopped: the room's own
 *  keep-alive comes every 30 s, so this only catches what everything forgot. */
const IDLE_MS = 10 * 60_000;
/** A run started closer than this to the start of the film leaves what is
 *  before it to a restart: a few seconds aren't worth a second ffmpeg. */
const BEFORE_FROM_S = 10;
/** How long a run made whole — Before and all — is kept once its session
 *  stops, for a new session of its driver's to take over (takeOver). The
 *  player asks for that new one straight after it stops the old. */
const SPARE_MS = 15_000;
/** A run still being made is taken over for a place up to this far past what
 *  it has made: it gets there before a new one would start. */
const TAKE_OVER_AHEAD_S = 30;
/** Runs of one title that die within this long of each other leave it to Plex. */
const CRASH_WINDOW_MS = 15 * 60_000;
const CRASHES_TO_REFUSE = 2;

const CACHE_DIR = path.join(directStreamCacheDir(), "ffmpeg");
// Whatever a server that stopped without ending its streams left behind.
try {
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
} catch {
  // Not there.
}

/** An fMP4 run's init segment (init.mp4): served at `path`, and its tracks. */
interface Init {
  path: string;
  file: string;
  bytes: number;
  tracks: Mp4Track[];
  /** HDR labelled for each screen: a screen in HDR's own (hdr-init.ts), as its file is a screen in SDR's. */
  forHdr: Uint8Array | null;
}

interface Segment extends MeasuredSegment {
  file: string;
  init: Init | null;
}

/**
 * What a run started mid-film skipped: the same stream from the start of the
 * film up to where the run's picture begins, made once the run has reached
 * the end of the file. Its segments are the run's, under its key ("b" before
 * their numbers), but listed only once all of it is made, and only under a
 * new key (rekey): a playlist grows at its end, never at its start.
 */
interface Before {
  proc: ChildProcess | null;
  dir: string;
  /** Where it stops, film time: where the run's picture starts. */
  toS: number;
  segments: Segment[];
  /** Its own init segment, as fMP4; listed as "binit.mp4". */
  init: Init | null;
  /** The segments ffmpeg has announced, as fMP4 (announced). */
  seen: Set<string>;
  /** Its segments' clock minus film time, fixed by the first. */
  clockOffset: number | null;
  ended: boolean;
  failed: string | null;
  /** Stopped with its run. */
  stopped: boolean;
  /** SIGSTOPped while a stream starts (giveWay): how many. */
  yielding: number;
  queue: Promise<void>;
  stdoutRest: string;
  stderrTail: string[];
  startedAt: number;
}

interface Run {
  key: string;
  sessionId: string;
  ratingKey: string;
  codec: string;
  /** A re-encode, not a copy: holds one of FFMPEG_MAX_ENCODES. */
  encode: boolean;
  /** Its caller has another way of making it, to try next: failing before a segment says nothing of the title. */
  firstTry: boolean;
  /** Segments in fragmented MP4 (plan.ts fmp4SegmentArgs), not MPEG-TS. */
  fmp4: boolean;
  /** HDR labelled for each screen: the peak a screen in SDR's init says, nits (hdr-init.ts). */
  sdrPeakNits: number | null;
  /** What a screen in HDR's init says of the film's HDR, when ffprobe could tell. */
  hdrMeta: Promise<HdrMeta | null> | null;
  /** Its init segment, once ffmpeg has written it. */
  init: Init | null;
  /** The segments ffmpeg has announced, as fMP4 (announced). */
  seen: Set<string>;
  /** What one viewer downloads of it as planned, kbps, when known — see ffmpegBandwidth. */
  targetKbps: number | null;
  /** Without one, the average of the first of it made, worked out once — see ffmpegBandwidth. */
  averageKbps: number | null;
  dir: string;
  baseDir: string;
  /** The same stream's arguments from the start of the film up to `toS`: for its Before. */
  fromStart: ((toS: number) => string[]) | null;
  /** Those arguments, which are the same for every run of the same stream
   *  wherever it starts: a restart into one is served from what it made. */
  same: string | null;
  /** What it skipped, being made or made; null until it reaches the end of the file. */
  before: Before | null;
  /** Where the run was asked to start, film time. */
  offsetS: number;
  proc: ChildProcess | null;
  /** SIGSTOPped: FFMPEG_LOOKAHEAD ahead of the watcher. */
  paused: boolean;
  /** SIGSTOPped for a while, while other streams start (giveWay): how many. */
  yielding: number;
  /** How fast it got ahead of the watcher has been said. */
  speedSaid: boolean;
  /** Stopped by us: its exit is nothing to report. */
  stopped: boolean;
  /** Its session stopped while it was being made: kept going for SPARE_MS,
   *  for its driver's next session to take over (stopRun). */
  leaving?: boolean;
  segments: Segment[];
  byPath: Map<string, Segment>;
  /** The segments' clock minus film time, fixed by the first. */
  clockOffset: number | null;
  ended: boolean;
  failed: string | null;
  targetDuration: number;
  handedOut: boolean;
  /** The watcher's position, film time. */
  positionS: number;
  waiters: Array<() => void>;
  /** Segments are measured one after another, in the order ffmpeg finished them. */
  queue: Promise<void>;
  stdoutRest: string;
  stderrTail: string[];
  startedAt: number;
  /** A re-encode's GPU counts at its first segment, to say what it used — see gpu-use.ts. */
  gpuAtStart: GpuSample | null;
  /** And lately, for what it used by the time it ended, when they can't be read any more. */
  gpuLately: GpuSample | null;
  /** For the dashboard: where it had made the film to, and its counts, a few seconds ago (ffmpegProgress). */
  probe?: { at: number; edge: number; sample: GpuSample | null; speedX: number | null; cores: number | null; gpu: Array<{ engine: string; share: number }> | null };
  lastAlive: number;
}

const runs = new Map<string, Run>();
const bySession = new Map<string, Run>();
/** Keys of runs that have ended: their URLs answer 410, never anything from Plex. */
const retired = new LruMap<string, number>(2_000);
/** Sessions whose runs have ended: a stop or a ping for one is nothing of Plex's. */
const retiredSessions = new LruMap<string, number>(2_000);
/** Runs made whole whose sessions stopped, by session, kept SPARE_MS. */
const spare = new Map<string, Run>();
/** When each title's runs died, recently. */
const crashes = new Map<string, number[]>();

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const short = (id: string) => id.substring(0, 8);

function notify(run: Run): void {
  for (const resolve of run.waiters.splice(0)) resolve();
}

function published(run: Run): Segment[] {
  return run.ended ? run.segments : run.segments.slice(0, -1);
}

function ready(run: Run): boolean {
  if (run.ended || run.failed) return true;
  const list = published(run);
  const last = list[list.length - 1];
  return !!last && last.end - Math.max(run.offsetS, list[0].start) >= (run.encode ? READY_SPAN_ENCODE_S : READY_SPAN_S);
}

/** What a re-encode used of the GPU and the CPU since its first segment, and how fast it read, for the log. */
function use(run: Run, now: GpuSample | null): { gpu: string; cpu: string; read: string } {
  return { gpu: gpuUse(run.gpuAtStart, now), cpu: cpuUse(run.gpuAtStart, now), read: readUse(run.gpuAtStart, now) };
}

/** Where the run has made the film to, film time. */
function edgeOf(run: Run): number {
  return run.segments[run.segments.length - 1]?.end ?? run.offsetS;
}

/** How much it has made and how fast, for the log. */
function speed(run: Run): { madeS: number; tookS: number; speedX: number } {
  const madeS = edgeOf(run) - (run.segments[0]?.start ?? run.offsetS);
  const tookS = (Date.now() - run.startedAt) / 1000;
  return { madeS: round3(madeS), tookS: round3(tookS), speedX: Math.round((madeS / Math.max(tookS, 0.001)) * 10) / 10 };
}

/**
 * Say how fast the run got well ahead of the watcher, once: on Intel's GPU a
 * 1080p re-encode runs many times faster than the film plays, on the CPU a
 * few. With FFMPEG_LOOKAHEAD, pause it there and carry on once the watcher
 * nears it — within a sixth of it, 30 s at most.
 */
function throttle(run: Run): void {
  if (!run.proc || run.proc.exitCode !== null || run.stopped || run.yielding > 0) return;
  const edge = edgeOf(run);
  const lead = lookaheadS();
  const far = edge > run.positionS + (lead ?? SPEED_AFTER_S);
  if (far && !run.speedSaid) {
    run.speedSaid = true;
    logEvent("FFmpeg", lead === null
      ? "3 minutes ahead of the watcher, going on to the end"
      : "far enough ahead of the watcher, paused until they near it", {
      session: short(run.sessionId), encode: run.encode, aheadS: round3(edge - run.positionS), ...speed(run),
      ...(run.encode && run.proc.pid ? use(run, sampleGpu(run.proc.pid)) : {}),
    });
  }
  // No SIGSTOP on Windows, where only development runs: the run goes on to the end there.
  if (process.platform === "win32") return;
  try {
    if (lead !== null && !run.paused && far) {
      run.proc.kill("SIGSTOP");
      run.paused = true;
    } else if (run.paused && (lead === null || edge < run.positionS + lead - Math.min(30, lead / 2))) {
      run.proc.kill("SIGCONT");
      run.paused = false;
    }
  } catch {
    // Gone already.
  }
}

/**
 * Hold the runs already well ahead of their watchers (GIVE_WAY_AHEAD_S) while
 * `run` makes its first minute, GIVE_WAY_MAX_MS at most. With every run going
 * flat out to the end, the one a viewer is waiting on would otherwise share
 * the GPU and the disk with others nobody needs yet: a seek's first picture
 * should cost what it did when they were paused.
 */
async function giveWay(run: Run): Promise<void> {
  if (process.platform === "win32") return;
  const held: Array<Run | Before> = [...runs.values()].filter((o) => o !== run && !o.paused && !o.stopped && !o.ended && !o.failed &&
    o.proc?.exitCode === null && (o.yielding > 0 || edgeOf(o) > o.positionS + GIVE_WAY_AHEAD_S));
  // And whatever is making what a run skipped, which nobody is waiting on.
  for (const o of runs.values()) if (o.before && making(o.before)) held.push(o.before);
  if (!held.length) return;
  for (const o of held) {
    try {
      if (o.yielding === 0) o.proc!.kill("SIGSTOP");
      o.yielding++;
    } catch {
      // Gone already.
    }
  }
  const startedAt = Date.now();
  const deadline = startedAt + GIVE_WAY_MAX_MS;
  while (!run.stopped && !run.failed && !run.ended && edgeOf(run) - run.offsetS < GIVE_WAY_UNTIL_S && Date.now() < deadline) {
    await Promise.race([new Promise<void>((r) => run.waiters.push(r)), sleep(500)]);
  }
  for (const o of held) {
    if (o.yielding === 0 || --o.yielding > 0 || o.stopped) continue;
    try {
      o.proc!.kill("SIGCONT");
    } catch {
      // Gone already.
    }
    if ("key" in o) throttle(o);
  }
  logEvent("FFmpeg", "others gave way to a start", {
    session: short(run.sessionId), held: held.length, ms: Date.now() - startedAt, madeS: round3(edgeOf(run) - run.offsetS),
  });
}

function fail(run: Run, why: string): void {
  if (run.failed || run.stopped) return;
  run.failed = why;
  const times = (crashes.get(run.ratingKey) ?? []).filter((t) => Date.now() - t < CRASH_WINDOW_MS);
  // One tried first, with another way of making the same stream after it,
  // hasn't failed the title: counted, a film whose codec the GPU can't decode
  // played off the CPU and went to Plex from its second start on.
  if (!(run.firstTry && run.segments.length === 0)) {
    times.push(Date.now());
    crashes.set(run.ratingKey, times);
  }
  logEvent("FFmpeg", "run failed", {
    session: short(run.sessionId), ratingKey: run.ratingKey, why, segments: run.segments.length,
    fromS: run.offsetS, stderr: run.stderrTail.slice(-6).join(" | ") || "none",
    leftToPlex: times.length >= CRASHES_TO_REFUSE,
  });
  adminHooks.processing({ at: Date.now(), kind: "stream failed", hlsSessionId: run.sessionId, ratingKey: run.ratingKey,
    ms: Date.now() - run.startedAt, ok: false, detail: { encode: run.encode, why, fromS: round3(run.offsetS), segments: run.segments.length } });
  try {
    run.proc?.kill("SIGKILL");
  } catch {
    // Gone already.
  }
  notify(run);
}

/**
 * The segment a line of ffmpeg's stdout announces, if any: the segment
 * muxer's list has one line per segment ("00004.ts,16.0,20.0"); the HLS
 * muxer, for fMP4, reprints its playlist after each, the newest last, so a
 * name not seen before is a new segment.
 */
function announced(line: string, fmp4: boolean, seen: Set<string>): string | null {
  const text = line.trim();
  if (!fmp4) return text.split(",")[0]?.trim() || null;
  if (!/^\d+\.m4s$/.test(text) || seen.has(text)) return null;
  seen.add(text);
  return text;
}

/** An fMP4 run's init segment from its folder, served as `servedAs`; null
 *  until ffmpeg has written one that can be read. HDR labelled for each screen
 *  is labelled there first, for a screen in SDR, and kept as a screen in HDR's
 *  own beside it (hdr-init.ts): nothing has been sent of it yet. */
async function readInit(run: Run, dir: string, servedAs: string): Promise<Init | null> {
  const file = path.join(dir, "init.mp4");
  try {
    let data: Uint8Array = await fs.promises.readFile(file);
    const tracks = initTracks(data);
    if (!tracks) return null;
    let forHdr: Uint8Array | null = null;
    if (run.sdrPeakNits !== null) {
      const meta = await run.hdrMeta;
      const labelled = labelInitForSdr(data, run.sdrPeakNits);
      if (labelled) {
        forHdr = (meta ? labelInitForHdr(data, meta) : null) ?? data;
        await fs.promises.writeFile(file, labelled);
        data = labelled;
      }
      logEvent("FFmpeg", labelled ? "HDR labelled for each screen" : "couldn't label HDR for a screen in SDR: its init left as it was", {
        session: short(run.sessionId), init: path.basename(servedAs), bytes: data.length,
        ...(labelled ? {
          sdr: `${run.sdrPeakNits} nits`,
          hdr: meta ? `the film's${meta.mdcv ? ` ${Math.round(meta.mdcv[8] / 10_000)}-nit mastering` : ""}${meta.clli ? ` MaxCLL ${meta.clli[0]}` : ""}` : "as written",
        } : {}),
      });
    }
    return { path: servedAs, file, bytes: data.length, tracks, forHdr };
  } catch {
    return null;
  }
}

/**
 * Where a segment's picture and sound start and end, on its own clock: from
 * its packets for MPEG-TS, and from its boxes and its run's init for fMP4,
 * where hls.js lines a segment up by the earliest decode time of its tracks
 * rather than by presentation times (mp4-timestamps.ts) — which is where it
 * is listed.
 */
function spanOf(data: Buffer, init: Init | null): { start: number; end: number; audioStart: number | null; listFrom: number | null } | null {
  if (!init) {
    const span = videoSpan(data);
    return span ? { ...span, listFrom: null } : null;
  }
  const span = mp4Span(init.tracks, data);
  return span ? { ...span, listFrom: span.alignStart } : null;
}

type Span = NonNullable<ReturnType<typeof spanOf>>;

/** A segment as listed, in film time: its span on the run's clock less `clockOffset`. */
function segmentOf(servedAs: string, file: string, bytes: number, span: Span, clockOffset: number, init: Init | null): Segment {
  const videoStart = span.start - clockOffset;
  const audioStart = span.audioStart === null ? null : span.audioStart - clockOffset;
  return {
    path: servedAs,
    file,
    start: span.listFrom !== null ? span.listFrom - clockOffset
      : audioStart === null ? videoStart : Math.min(videoStart, audioStart),
    end: span.end - clockOffset,
    videoStart,
    audioStart,
    bytes,
    init,
  };
}

/** The sizes a copy's segments are cut by, when a test sets them (splitSizesForTests). */
let splitSizes: { pieceBytes?: number; splitOverBytes?: number } = {};

/** For tests: the sizes a copy's segments are cut by (split-segment.ts), scaled to a test film. */
export function splitSizesForTests(sizes: { pieceBytes?: number; splitOverBytes?: number }): void {
  splitSizes = sizes;
}

/** A piece's name after its segment's: 00004aa.m4s, 00004ab.m4s… */
const pieceName = (i: number) => String.fromCharCode(97 + Math.floor(i / 26) % 26, 97 + (i % 26));

/**
 * A copy's segment too big to list whole, cut into pieces (split-segment.ts),
 * each written beside it; or the segment itself. With `notBeforeS` (on the
 * run's clock), no cut before there.
 */
async function piecesOf(
  run: Run, name: string, file: string, data: Buffer, init: Init | null, notBeforeS?: number,
): Promise<Array<{ name: string; file: string; data: Buffer }>> {
  const whole = [{ name, file, data }];
  if (run.encode) return whole;
  const pieces = splitSegment(data, init?.tracks ?? null, { ...splitSizes, notBeforeS });
  if (!pieces) return whole;
  const ext = path.extname(name);
  const out = pieces.map((piece, i) => {
    const pieceAs = `${path.basename(name, ext)}${pieceName(i)}${ext}`;
    return { name: pieceAs, file: path.join(path.dirname(file), pieceAs), data: piece };
  });
  try {
    await Promise.all(out.map((p) => fs.promises.writeFile(p.file, p.data)));
  } catch {
    return whole;
  }
  fs.promises.unlink(file).catch(() => {});
  const span = spanOf(data, init);
  logEvent("FFmpeg", "a segment too big to list whole, cut into pieces", {
    session: short(run.sessionId), segment: path.basename(name), lengthS: span ? round3(span.end - span.start) : "?",
    MB: round3(data.length / 1e6), pieces: pieces.length,
  });
  return out;
}

/** One segment ffmpeg has finished: measured, and listed. */
async function measure(run: Run, name: string): Promise<void> {
  if (run.stopped || run.failed) return;
  const file = path.join(run.dir, path.basename(name));
  let data: Buffer;
  try {
    data = await fs.promises.readFile(file);
  } catch {
    return;
  }
  if (run.fmp4 && !run.init) {
    run.init = await readInit(run, run.dir, `${run.baseDir}init.mp4`);
    if (!run.init) {
      fail(run, "ffmpeg wrote no init segment that can be read");
      return;
    }
  }
  const span = spanOf(data, run.init);
  if (!span) {
    logEvent("FFmpeg", "a segment had no video in it", { session: short(run.sessionId), segment: name, bytes: data.length });
    return;
  }
  const first = run.clockOffset === null;
  if (run.clockOffset === null) {
    // The segments carry the film's own time plus COPY_CLOCK_OFFSET_S (plan.ts).
    // The first one opens on the keyframe at or before where the run was asked
    // to start; if it doesn't fit that, it is taken to begin there instead, and
    // said so.
    const filmStart = span.start - COPY_CLOCK_OFFSET_S;
    const plausible = filmStart <= run.offsetS + 1 && filmStart >= run.offsetS - 30;
    run.clockOffset = plausible ? COPY_CLOCK_OFFSET_S : span.start - run.offsetS;
    logEvent("FFmpeg", "first segment", {
      session: short(run.sessionId), ratingKey: run.ratingKey, fromS: run.offsetS,
      encode: run.encode, startS: round3(span.start), clockOffsetS: round3(run.clockOffset), assumed: !plausible,
      audioLeadS: span.audioStart === null ? "none" : round3(span.start - span.audioStart),
      ms: Date.now() - run.startedAt,
    });
    adminHooks.processing({ at: Date.now(), kind: "first segment", hlsSessionId: run.sessionId, ratingKey: run.ratingKey,
      ms: Date.now() - run.startedAt, ok: true, detail: { encode: run.encode, fromS: round3(run.offsetS) } });
    if (run.encode && run.proc?.pid) run.gpuAtStart = sampleGpu(run.proc.pid);
    // A plain I-frame where a copy opens: an open-GOP Blu-ray, which browsers
    // can't start from in MPEG-TS (keyframes.ts). One the file's own check
    // found goes in fMP4 (plan.ts planCopy openGop); this is for one it missed.
    if (!run.encode && !run.fmp4 && run.codec === "h264" && firstKeyframe(data) === "not-idr" && !run.handedOut) {
      fail(run, "its keyframes aren't IDR frames (open GOP)");
      return;
    }
  }
  // The run's first opens on the keyframe before where the player starts:
  // the piece the player starts in keeps it, a second past there.
  const clockOffset = run.clockOffset;
  const pieces = await piecesOf(run, name, file, data, run.init, first ? run.offsetS + clockOffset + 1 : undefined);
  if (run.stopped || run.failed) return;
  for (const piece of pieces) {
    const pieceSpan = piece.data === data ? span : spanOf(piece.data, run.init);
    if (!pieceSpan) continue;
    const seg = segmentOf(`${run.baseDir}${path.basename(piece.name)}`, piece.file, piece.data.length, pieceSpan, clockOffset, run.init);
    run.segments.push(seg);
    run.byPath.set(seg.path, seg);
    keepHot(piece.file, piece.data);
  }
  throttle(run);
  notify(run);
}

function stopRun(run: Run, why: string, keep = false): void {
  if (keep && !run.stopped && !run.failed && !run.ended && !run.leaving && run.proc?.exitCode === null) {
    // Still being made: its ffmpeg goes on for SPARE_MS, for the next session
    // of its driver's to take over — Discord's pop-out reloads the page, which
    // stops its stream and asks for it again straight after. Project Hail
    // Mary's pop-out (run 23) began again from nothing.
    // Its key and session are done with, as a stopped run's are.
    run.leaving = true;
    const sessionId = run.sessionId;
    runs.delete(run.key);
    if (bySession.get(sessionId) === run) bySession.delete(sessionId);
    retired.set(run.key, Date.now());
    retiredSessions.set(sessionId, Date.now());
    spare.set(sessionId, run);
    logEvent("FFmpeg", "run kept going for its driver's next session", {
      session: short(sessionId), why, segments: run.segments.length, keepS: SPARE_MS / 1000,
    });
    setTimeout(() => {
      if (spare.get(sessionId) !== run) return;
      spare.delete(sessionId);
      run.leaving = false;
      stopRun(run, why);
    }, SPARE_MS).unref();
    return;
  }
  // Before it goes, while its files are open.
  const used = run.gpuAtStart && run.proc?.pid && run.proc.exitCode === null ? use(run, sampleGpu(run.proc.pid)) : null;
  run.stopped = true;
  try {
    run.proc?.kill("SIGKILL");
  } catch {
    // Gone already.
  }
  if (run.before) {
    run.before.stopped = true;
    try {
      run.before.proc?.kill("SIGKILL");
    } catch {
      // Gone already.
    }
  }
  runs.delete(run.key);
  if (bySession.get(run.sessionId) === run) bySession.delete(run.sessionId);
  retired.set(run.key, Date.now());
  retiredSessions.set(run.sessionId, Date.now());
  notify(run);
  logEvent("FFmpeg", "run stopped", {
    session: short(run.sessionId), why, segments: run.segments.length,
    reachedS: round3(run.segments[run.segments.length - 1]?.end ?? run.offsetS),
    ...used,
  });
  dropHot(run.dir);
  if (keep && run.ended && !run.failed && run.before?.ended) {
    // The player stops its old session before it asks for the new one.
    const sessionId = run.sessionId;
    spare.set(sessionId, run);
    setTimeout(() => {
      if (spare.get(sessionId) !== run) return;
      spare.delete(sessionId);
      removeDir(run.dir);
    }, SPARE_MS).unref();
    return;
  }
  removeDir(run.dir);
}

/** A run's files, gone. Asked again while a killed ffmpeg still holds or
 *  writes one: on Windows the first try failed, and its folder stayed. Its
 *  session's folder goes too once no other run's is in it: bot 2 had
 *  gathered 22 empty ones (run 23). */
function removeDir(dir: string): void {
  void fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    .then(() => path.dirname(dir) !== CACHE_DIR && path.dirname(path.dirname(dir)) === CACHE_DIR
      ? fs.promises.rmdir(path.dirname(dir)) : undefined)
    .catch(() => {});
}

/** Whether a run's Before is being made. */
function making(b: Before): boolean {
  return !b.ended && !b.failed && !b.stopped && b.proc?.exitCode === null;
}

/**
 * Once a run started mid-film has reached the end of the file, make what it
 * skipped (Before). A re-encode's waits for a free encode slot, asked again
 * every 15 s, and takes none: a start is never left to Plex for one.
 */
function startBefore(run: Run): void {
  const first = run.segments[0];
  if (run.before || !run.fromStart || !run.ended || run.stopped || run.failed || !first || first.videoStart < BEFORE_FROM_S) return;
  if (run.encode) {
    const busy = ffmpegEncodesRunning() + [...runs.values()].filter((o) => o.encode && o.before && making(o.before)).length;
    if (busy >= maxEncodes()) return;
  }
  const b: Before = {
    proc: null, dir: path.join(run.dir, "before"), toS: first.videoStart, segments: [], init: null, seen: new Set(),
    clockOffset: null, ended: false, failed: null, stopped: false, yielding: 0, queue: Promise.resolve(), stdoutRest: "",
    stderrTail: [], startedAt: Date.now(),
  };
  run.before = b;
  const said = { session: short(run.sessionId), ratingKey: run.ratingKey, encode: run.encode, toS: round3(b.toS) };
  try {
    fs.mkdirSync(b.dir, { recursive: true });
    b.proc = spawn(ffmpegPath(), run.fromStart(b.toS), { cwd: b.dir, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    b.failed = err instanceof Error ? err.message : String(err);
    logEvent("FFmpeg", "couldn't start making what was before where the run started", { ...said, why: b.failed });
    return;
  }
  logEvent("FFmpeg", "making what was before where the run started", said);
  b.proc.stdout?.on("data", (d: Buffer) => {
    const lines = (b.stdoutRest + d.toString()).split("\n");
    b.stdoutRest = lines.pop() ?? "";
    for (const line of lines) {
      const name = announced(line, run.fmp4, b.seen);
      if (name) b.queue = b.queue.then(() => measureBefore(run, b, name));
    }
  });
  b.proc.stderr?.on("data", (d: Buffer) => {
    for (const line of d.toString().split("\n")) if (line.trim()) b.stderrTail.push(line.trim().slice(0, 300));
    if (b.stderrTail.length > 30) b.stderrTail.splice(0, b.stderrTail.length - 30);
  });
  b.proc.on("error", (err) => {
    if (!b.stopped && !b.ended) b.failed = `ffmpeg: ${err.message}`;
  });
  b.proc.on("close", (code, signal) => {
    void b.queue.then(() => {
      if (b.stopped) return;
      const last = b.segments[b.segments.length - 1];
      // It has to meet the run's first segment: a hole between them would be
      // jumped, and a stretch twice over is a second to fetch for nothing. A
      // frame or two over is how a copy cut in decode order ends.
      b.failed = b.failed ?? (code !== 0 ? `ffmpeg exited ${code ?? signal}`
        : !last ? "it made nothing"
        : last.end < b.toS - 0.1 || last.end > b.toS + 1 ? `it ended at ${round3(last.end)} s` : null);
      b.ended = !b.failed;
      logEvent("FFmpeg", b.ended ? "made what was before where the run started" : "couldn't make what was before where the run started", {
        ...said, segments: b.segments.length, tookS: round3((Date.now() - b.startedAt) / 1000),
        ...(b.failed ? { why: b.failed, stderr: b.stderrTail.slice(-3).join(" | ") || "none" } : {}),
      });
    });
  });
}

/** One segment of a Before: measured, and kept for when it is listed. */
async function measureBefore(run: Run, b: Before, name: string): Promise<void> {
  if (b.stopped || b.failed) return;
  const file = path.join(b.dir, path.basename(name));
  let data: Buffer;
  try {
    data = await fs.promises.readFile(file);
  } catch {
    return;
  }
  if (run.fmp4 && !b.init) {
    b.init = await readInit(run, b.dir, `${run.baseDir}binit.mp4`);
    if (!b.init) {
      b.failed = "ffmpeg wrote no init segment that can be read";
      return;
    }
  }
  const span = spanOf(data, b.init);
  if (!span) return;
  // From the start of the film, on the run's clock (measure).
  if (b.clockOffset === null) {
    const filmStart = span.start - COPY_CLOCK_OFFSET_S;
    b.clockOffset = filmStart <= 1 && filmStart >= -30 ? COPY_CLOCK_OFFSET_S : span.start;
  }
  // The run has that already.
  if (span.start - b.clockOffset >= b.toS - 0.001) return;
  const clockOffset = b.clockOffset;
  for (const piece of await piecesOf(run, name, file, data, b.init)) {
    const pieceSpan = piece.data === data ? span : spanOf(piece.data, b.init);
    if (!pieceSpan || pieceSpan.start - clockOffset >= b.toS - 0.001) continue;
    b.segments.push(segmentOf(`${run.baseDir}b${path.basename(piece.name)}`, piece.file, piece.data.length, pieceSpan, clockOffset, b.init));
  }
}

/**
 * Whether a restart at `offsetS` can be served from what this run made: the
 * same stream, made from before there to the end of the file. A spare one too.
 * Taken over by a new session of its driver's (`taking`), one still being made
 * too, up to a little past what it has made.
 */
function servesFrom(run: Run, same: string | null, offsetS: number, taking = false): boolean {
  if (same === null || run.same !== same || run.failed) return false;
  if (run.stopped && spare.get(run.sessionId) !== run) return false;
  if (!run.ended && !(taking && offsetS <= edgeOf(run) + TAKE_OVER_AHEAD_S)) return false;
  return offsetS >= (run.before?.ended ? 0 : run.segments[0]?.start ?? Infinity);
}

/**
 * A new session of the stream a driver replaces — a seek to before where a
 * stream began starts it again under a new session (Player.tsx) — takes over
 * what the old one made, running or spare, when it is the same stream made
 * that far. Hot Fuzz and 1917 on 22 October: made whole, and never used. One
 * still being made too, its ffmpeg and all, when the place is in what it has
 * or will soon: a pop-out's new page (stopRun).
 */
function takeOver(sessionId: string, replaces: string[], same: string | null, offsetS: number): string | null {
  for (const id of replaces) {
    const run = bySession.get(id) ?? spare.get(id);
    if (!run || id === sessionId || !servesFrom(run, same, offsetS, true)) continue;
    run.leaving = false;
    if (spare.get(id) === run) {
      spare.delete(id);
      run.stopped = false;
    } else {
      bySession.delete(id);
      retiredSessions.set(id, Date.now());
    }
    logEvent("FFmpeg", "a new session takes over what the one it replaces made", {
      session: short(sessionId), from: short(id), ratingKey: run.ratingKey,
    });
    run.sessionId = sessionId;
    bySession.set(sessionId, run);
    return rekey(run, offsetS);
  }
  return null;
}

/**
 * A restart into what this session's run has made, served from it: the run
 * under a new key, listed whole — what it skipped first, once that is made —
 * and started where the player asked. Its old key answers 410, as a replaced
 * run's does.
 */
function rekey(run: Run, offsetS: number): string {
  const key = randomUUID();
  const baseDir = `/video/:/transcode/universal/session/${key}/base/`;
  const b = run.before;
  const joined = !!b?.ended && run.segments[0] !== b.segments[0];
  if (joined) {
    // Listed from its picture: a re-encode's copied sound opens a second or so
    // before it (1.2 s in the tests), and what was made before has that sound
    // already. Listed from the sound, it began before the last of those, which
    // went out with a length below zero.
    run.segments[0].start = run.segments[0].videoStart;
    run.segments = [...b!.segments, ...run.segments];
  }
  const moved = (seg: { path: string }) => {
    seg.path = baseDir + seg.path.slice(seg.path.lastIndexOf("/") + 1);
  };
  run.segments.forEach(moved);
  b?.segments.forEach(moved);
  // The init segments their segments share, once each.
  if (run.init) moved(run.init);
  if (b?.init) moved(b.init);
  run.byPath = new Map(run.segments.map((seg) => [seg.path, seg]));
  runs.delete(run.key);
  retired.set(run.key, Date.now());
  logEvent("FFmpeg", "a restart served from what was made", {
    session: short(run.sessionId), ratingKey: run.ratingKey, fromS: offsetS, wasFromS: run.offsetS,
    listedFromS: round3(run.segments[0]?.start ?? 0), joinedBefore: joined, segments: run.segments.length,
  });
  run.key = key;
  run.baseDir = baseDir;
  run.offsetS = offsetS;
  run.positionS = offsetS;
  run.handedOut = false;
  run.targetDuration = MIN_TARGET_DURATION;
  run.lastAlive = Date.now();
  runs.set(key, run);
  return key;
}

// ─── Public API ─────────────────────────────────────────────────

/**
 * Start a run for `sessionId` — replacing the one it has — with ffmpeg
 * `args` (plan.ts), and wait for its first segment. Fails without one in
 * FIRST_SEGMENT_TIMEOUT_MS, or if ffmpeg dies first, so the caller can leave
 * the stream to Plex. A restart into what the session's run has made of the
 * same stream is served from that instead (rekey).
 */
export async function startFfmpegRun(o: {
  sessionId: string;
  ratingKey: string;
  codec: string;
  encode?: boolean;
  /** Its arguments make fragmented MP4 (plan.ts fmp4SegmentArgs), not MPEG-TS. */
  fmp4?: boolean;
  /** HDR labelled for each screen: the peak to label a screen in SDR's init, nits (plan.ts sdrPeakNits). */
  sdrPeakNits?: number | null;
  /** The film's HDR, for a screen in HDR's init (probe.ts probeHdrMeta). */
  hdrMeta?: Promise<HdrMeta | null> | null;
  /** A copy's: the file's average. A re-encode's: its video target and its sound. */
  targetKbps?: number | null;
  offsetS: number;
  args: string[];
  /** The same stream's arguments from the start of the film up to `toS`: see Before. */
  fromStart?: (toS: number) => string[];
  /** The sessions of the streams its driver has, which this one replaces: see takeOver. */
  replaces?: string[];
  /** See Run.firstTry. */
  firstTry?: boolean;
}): Promise<{ ok: true; key: string } | { ok: false; why: string; gaveUp?: boolean }> {
  const previous = bySession.get(o.sessionId);
  const same = o.fromStart ? o.fromStart(0).join("\n") : null;
  if (previous && servesFrom(previous, same, o.offsetS)) return { ok: true, key: rekey(previous, o.offsetS) };
  const taken = previous ? null : takeOver(o.sessionId, o.replaces ?? [], same, o.offsetS);
  if (taken) return { ok: true, key: taken };
  if (previous) stopRun(previous, "restarted");
  const key = randomUUID();
  const dir = path.join(CACHE_DIR, o.sessionId.replace(/[^\w-]/g, "_"), key);
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch (err) {
    return { ok: false, why: `couldn't make ${dir}: ${err instanceof Error ? err.message : String(err)}` };
  }
  const run: Run = {
    key, sessionId: o.sessionId, ratingKey: o.ratingKey, codec: o.codec, encode: !!o.encode, firstTry: !!o.firstTry,
    fmp4: !!o.fmp4, sdrPeakNits: o.fmp4 && o.sdrPeakNits ? o.sdrPeakNits : null, hdrMeta: o.hdrMeta ?? null, init: null, seen: new Set(),
    targetKbps: o.targetKbps && o.targetKbps > 0 ? o.targetKbps : null, averageKbps: null, dir,
    baseDir: `/video/:/transcode/universal/session/${key}/base/`,
    fromStart: o.fromStart ?? null, same, before: null,
    offsetS: o.offsetS, proc: null, paused: false, yielding: 0, speedSaid: false, stopped: false,
    segments: [], byPath: new Map(), clockOffset: null, ended: false, failed: null,
    targetDuration: MIN_TARGET_DURATION, handedOut: false, positionS: o.offsetS,
    waiters: [], queue: Promise.resolve(), stdoutRest: "", stderrTail: [], gpuAtStart: null, gpuLately: null,
    startedAt: Date.now(), lastAlive: Date.now(),
  };
  runs.set(key, run);
  bySession.set(o.sessionId, run);

  let proc: ChildProcess;
  try {
    proc = spawn(ffmpegPath(), o.args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    stopRun(run, "couldn't start ffmpeg");
    return { ok: false, why: `couldn't start ffmpeg: ${err instanceof Error ? err.message : String(err)}` };
  }
  run.proc = proc;
  void giveWay(run);
  proc.stdout?.on("data", (d: Buffer) => {
    const text = run.stdoutRest + d.toString();
    const lines = text.split("\n");
    run.stdoutRest = lines.pop() ?? "";
    for (const line of lines) {
      const name = announced(line, run.fmp4, run.seen);
      if (name) run.queue = run.queue.then(() => measure(run, name));
    }
  });
  proc.stderr?.on("data", (d: Buffer) => {
    for (const line of d.toString().split("\n")) {
      if (line.trim()) run.stderrTail.push(line.trim().slice(0, 300));
    }
    if (run.stderrTail.length > 30) run.stderrTail.splice(0, run.stderrTail.length - 30);
  });
  proc.on("error", (err) => fail(run, `ffmpeg: ${err.message}`));
  proc.on("close", (code, signal) => {
    void run.queue.then(() => {
      if (run.stopped || run.failed) return;
      if (code === 0) {
        run.ended = true;
        const made = speed(run);
        logEvent("FFmpeg", "reached the end of the file", {
          session: short(run.sessionId), encode: run.encode, segments: run.segments.length,
          endS: round3(edgeOf(run)), ...made,
          ...(run.gpuLately ? use(run, run.gpuLately) : {}),
        });
        adminHooks.processing({ at: Date.now(), kind: "whole file", hlsSessionId: run.sessionId, ratingKey: run.ratingKey,
          ms: Math.round(made.tookS * 1000), ok: true,
          detail: { encode: run.encode, fromS: round3(run.offsetS), endS: round3(edgeOf(run)), madeS: made.madeS, speedX: made.speedX } });
        notify(run);
        startBefore(run);
      } else {
        fail(run, `ffmpeg exited ${code ?? signal}`);
      }
    });
  });

  // The first segment, or the reason there won't be one.
  const deadline = Date.now() + FIRST_SEGMENT_TIMEOUT_MS;
  while (run.segments.length === 0 && !run.failed && !run.ended && !run.stopped && Date.now() < deadline) {
    await Promise.race([new Promise<void>((r) => run.waiters.push(r)), sleep(250)]);
  }
  if (run.segments.length === 0) {
    const why = run.failed ?? (run.ended ? "ffmpeg wrote nothing" : `no segment in ${FIRST_SEGMENT_TIMEOUT_MS / 1000} s`);
    if (!run.stopped) stopRun(run, "never started");
    return { ok: false, gaveUp: run.failed !== null, why: `${why}${run.stderrTail.length ? ` (${run.stderrTail.slice(-2).join(" | ")})` : ""}` };
  }
  return { ok: true, key };
}

/** Re-encodes running — a paused one included, not one that has ended — but
 *  for this session's own, which a start replaces. One that has made the
 *  whole film frees its slot. */
export function ffmpegEncodesRunning(exceptSession?: string): number {
  let n = 0;
  for (const run of runs.values()) if (run.encode && !run.ended && !run.failed && run.sessionId !== exceptSession) n++;
  return n;
}

/** What the dashboard shows of a run: how fast it makes the film, how far ahead it is, what it uses. */
export interface FfmpegProgress {
  encode: boolean;
  /** "making", "paused" (far enough ahead), "giving way" (to another stream starting), "made" (to the end), "failed". */
  state: "making" | "paused" | "giving way" | "made" | "failed";
  /** Film seconds made for each second of clock, over its whole run and over the last few seconds. */
  speedX: number;
  recentX: number | null;
  /** How far past the watcher it has made the film, seconds. */
  aheadS: number;
  /** CPU cores' worth, and each GPU engine's share (a re-encode on the GPU), over the last few seconds. */
  cores: number | null;
  gpu: Array<{ engine: string; share: number }> | null;
}

const PROBE_EVERY_MS = 4_000;

/** For the Now Playing page: the run behind this session, if it is made here. */
export function ffmpegProgress(sessionId: string, now = Date.now()): FfmpegProgress | null {
  const run = bySession.get(sessionId);
  if (!run) return null;
  const edge = edgeOf(run);
  const p = run.probe;
  if (!p || now - p.at >= PROBE_EVERY_MS) {
    const sample = run.proc?.pid && run.proc.exitCode === null ? sampleGpu(run.proc.pid) : null;
    const spanS = p ? (now - p.at) / 1000 : 0;
    const figures = p ? useFigures(p.sample, sample) : { cores: null, gpu: null };
    run.probe = { at: now, edge, sample, speedX: p && spanS > 0 ? Math.round(((edge - p.edge) / spanS) * 10) / 10 : null,
      cores: figures.cores, gpu: run.encode ? figures.gpu : null };
  }
  const state = run.failed ? "failed" : run.ended ? "made" : run.yielding > 0 ? "giving way" : run.paused ? "paused" : "making";
  return { encode: run.encode, state, speedX: speed(run).speedX, recentX: run.probe!.speedX, aheadS: round3(edge - run.positionS),
    cores: run.probe!.cores, gpu: run.probe!.gpu };
}

/** Whether this session's stream is made here, by ffmpeg. */
export function isFfmpegSession(sessionId: string): boolean {
  return bySession.has(sessionId);
}

/**
 * Whether this session's stream is or was made here: one stopped already is
 * still nothing of Plex's. Stopped twice — its owner's page and the room both
 * stop a stream left behind — the second went to Plex, which answered 404 to a
 * "stopped" for ratingKey 0.
 */
export function ffmpegSessionKnown(sessionId: string): boolean {
  return bySession.has(sessionId) || retiredSessions.has(sessionId);
}

/** Whether a URL's key is a run's of this engine. */
export function isFfmpegKey(key: string): boolean {
  return runs.has(key);
}

/** Whether a key was one of this engine's, now ended: answered 410. */
export function ffmpegKeyRetired(key: string): boolean {
  return retired.has(key);
}

/** Whether any run is playing this title. */
export function ffmpegTitleStreaming(ratingKey: string): boolean {
  for (const run of runs.values()) if (run.ratingKey === ratingKey) return true;
  return false;
}

/** Whether this title has died in ffmpeg often enough lately to leave it to Plex. */
export function ffmpegRefused(ratingKey: string): boolean {
  const times = (crashes.get(ratingKey) ?? []).filter((t) => Date.now() - t < CRASH_WINDOW_MS);
  return times.length >= CRASHES_TO_REFUSE;
}

/**
 * What one viewer of this session's stream downloads, kbps, for the upload
 * budget (routes/qbt-manager.ts): one figure for the stream — a copy's file
 * average, a re-encode's video target and its sound — see stream-bandwidth.ts.
 * Plex has none to give: Phase 0 (17 October) saw a stream made here listed
 * as Direct Play at the file's bitrate, which a re-encode's is nothing like,
 * with no Session — so no bandwidth, and no id to match it by.
 */
export function ffmpegBandwidth(sessionId: string, now = Date.now()): Bandwidth | null {
  const run = bySession.get(sessionId);
  return run ? streamBandwidth(run, now) : null;
}

/**
 * A run's playlist — see measured-playlist.ts. Null for no such run, or one
 * that died (the player restarts where it is); "retry" while nothing is
 * listed yet.
 */
export async function ffmpegPlaylist(
  key: string,
  urlFor: (path: string, bytes: number) => string,
): Promise<string | "retry" | null> {
  const run = runs.get(key);
  if (!run || run.failed) return null;
  run.lastAlive = Date.now();
  // Every segment written wakes the waiters, so this looks again after each
  // one until READY_SPAN_S (a re-encode's READY_SPAN_ENCODE_S) is listed. A
  // single wait went out at the next segment: on 18 October every re-encode's
  // first playlist still listed one or two, and every start and skip stopped
  // 3 s in.
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (!ready(run) && !run.stopped && Date.now() < deadline) {
    await Promise.race([new Promise<void>((r) => run.waiters.push(r)), sleep(deadline - Date.now())]);
  }
  if (run.failed || run.stopped) return null;
  const list = published(run);
  if (list.length === 0 && !run.ended) return "retry";
  const { text, targetDuration } = measuredPlaylist({
    segments: run.segments,
    published: list.length,
    offsetS: run.offsetS,
    ended: run.ended,
    targetDuration: run.targetDuration,
    urlFor,
  });
  run.targetDuration = targetDuration;
  run.handedOut = true;
  return text;
}

/** A run's segment, from its folder: "gone" once the run has let it go. An
 *  init asked for a screen in HDR is that screen's own, if it has one. */
export function ffmpegSegment(key: string, segPath: string, screen: "sdr" | "hdr" = "sdr"): CopiedSegment | "gone" | null {
  const run = runs.get(key);
  if (!run) return null;
  // An fMP4 run's init segment, or its Before's.
  const init = [run.init, run.before?.init].find((i) => i?.path === segPath);
  const forHdr = screen === "hdr" ? init?.forHdr : null;
  if (forHdr) {
    run.lastAlive = Date.now();
    return { bytes: forHdr.length, read: async (start, end) => Buffer.from(forHdr.subarray(start, end)) };
  }
  const seg: { file: string; bytes: number } | undefined = init ?? run.byPath.get(segPath);
  if (!seg) return null;
  run.lastAlive = Date.now();
  // In memory while rooms are on it (hot-segments.ts); its file otherwise.
  const kept = hotSegment(seg.file);
  if (kept) return { bytes: kept.length, read: async (start, end) => kept.subarray(start, end) };
  if (!fs.existsSync(seg.file)) return "gone";
  return {
    bytes: seg.bytes,
    read: async (start, end) => {
      const handle = await fs.promises.open(seg.file, "r");
      try {
        const out = Buffer.alloc(Math.max(0, end - start));
        const { bytesRead } = await handle.read(out, 0, out.length, start);
        return out.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
  };
}

/** Where this session's run is with what it skipped (Before), for the tests:
 *  "none", "making", "made", or why it couldn't. */
export function ffmpegBeforeState(sessionId: string): string {
  const b = bySession.get(sessionId)?.before;
  return !b ? "none" : b.ended ? "made" : b.failed ? `failed: ${b.failed}` : "making";
}

/** Where the watcher is, from the driver's pings and the room's clock. */
export function updateFfmpegPosition(sessionId: string, positionS: number): void {
  const run = bySession.get(sessionId);
  if (!run || !Number.isFinite(positionS) || positionS < 0) return;
  run.positionS = positionS;
  run.lastAlive = Date.now();
  throttle(run);
}

/** The room's keep-alive: false once the stream is gone, so it stops asking. */
export function keepFfmpegAlive(sessionId: string): boolean {
  const run = bySession.get(sessionId);
  if (!run) return false;
  run.lastAlive = Date.now();
  return true;
}

export function stopFfmpegSession(sessionId: string, why = "stopped"): void {
  const run = bySession.get(sessionId);
  if (run) stopRun(run, why, true);
}

export function stopAllFfmpegSessions(why = "stopped"): number {
  const all = [...bySession.values()];
  for (const run of all) stopRun(run, why);
  // And those kept going for a session to come.
  for (const [id, run] of [...spare]) {
    if (!run.leaving) continue;
    spare.delete(id);
    run.leaving = false;
    stopRun(run, why);
  }
  return all.length;
}

// What every other stop missed; the pause catching up with a watcher whose
// pings stopped coming while the room's clock went on; what a re-encode
// has used so far, for when it ends; and a Before that waited for a slot.
setInterval(() => {
  const now = Date.now();
  for (const run of [...runs.values()]) {
    if (now - run.lastAlive > IDLE_MS) {
      stopRun(run, "nobody asked for it in 10 minutes");
      continue;
    }
    throttle(run);
    if (run.gpuAtStart && run.proc?.pid && run.proc.exitCode === null) run.gpuLately = sampleGpu(run.proc.pid) ?? run.gpuLately;
    // A re-encode's, once an encode slot is free.
    if (run.ended && !run.before) startBefore(run);
  }
}, 15_000).unref();
