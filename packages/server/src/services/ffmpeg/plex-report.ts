/**
 * Plex's Now Playing for the streams ffmpeg makes — and so Tautulli's and
 * Tracearr's, which read it.
 *
 * Plex lists what it is serving. A stream made here from the file is nothing
 * it serves, so it is told, as a player playing the file directly tells it:
 * POST /:/timeline, under PLEX_TOKEN's account as Plex mode's own timelines
 * are, on a player of its own, "Plex Discord Theater". Phase 0 (17 October)
 * saw such a stream in Now Playing within 2 s, as Direct Play, at the file's
 * bitrate — Plex can't know what ffmpeg made of it — and with no Session id,
 * so Tautulli offers no Terminate for it and Plex never says it was ended:
 * it is stopped from the activity.
 *
 * One row a room and title, however many streams the room makes of it (a
 * variant each: tracks, quality, what a player can decode) — through the new
 * session every seek starts it on, which reported as a session of its own
 * would be a stop and a new play in Tautulli's history at every seek. Each is reported from the room's clock, so a pop-out
 * or a host gone quiet doesn't stop the reports: every EVERY_MS while it
 * plays, is paused or waits for somebody's picture (buffering), and at once
 * when that changes, it jumps (a seek) or it goes on as another stream;
 * "stopped" once it has been gone
 * GONE_MS — longer than a seek's restart takes — so Tautulli writes its row.
 *
 * A report names the title, and has no field for which of its files is playing:
 * Plex then shows the first it has, so a film kept in 1080p and 4K read as 4K
 * while the room watched the 1080p copy. Its own players say which in the
 * decision they ask for before they play, and so does this (nameFile), for a
 * title with more than one file.
 *
 * FFMPEG_REPORT_TO_PLEX=0 says nothing to Plex at all.
 */
import { plexFetch } from "../plex.js";
import { logEvent } from "../logger.js";

export type ReportState = "playing" | "paused" | "buffering";

/** A stream ffmpeg is making for a room, as the room has it now. */
export interface StreamNow {
  /** Its room and title: the same through every seek's new session, and for each of the room's streams. */
  key: string;
  sessionId: string;
  ratingKey: string;
  positionS: number;
  state: ReportState;
}

/** How often a stream that hasn't changed is reported. */
const EVERY_MS = 10_000;
/** How often the rooms are looked at, for a change to report at once. */
const LOOK_MS = 1_000;
/** A jump in the position, against where the last report's clock has it, that is reported at once. */
const JUMP_S = 5;
/** Gone this long before Plex hears it stopped: a seek's restart is back sooner. */
const GONE_MS = 15_000;
/**
 * A "stopped" Plex didn't take is sent again after each of these. Plex keeps a
 * paused stream in Now Playing until it is told it stopped, and drops it on
 * its own only hours later: Ali G on 8 November, paused, then left, stayed
 * there for hours. It was told once, and a report that failed was said in the
 * log only the first time, so nothing showed it. Exported for the tests.
 */
export const STOP_RETRY_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000];

interface Reported {
  ratingKey: string;
  /** What Plex knows it by, from the first session it was reported on. */
  clientId: string;
  sessionIdentifier: string;
  /** The session it is on now. */
  sessionId: string;
  positionS: number;
  seenAt: number;
  postedAt: number;
  postedState: ReportState | null;
  postedPositionS: number;
  /** The session the last report was made on. */
  postedOn: string | null;
  /** The report on its way to Plex, if one is. */
  posting: Promise<void> | null;
  /** The file Plex has been told is playing, by its place in the title's files, and the session that was settled for. */
  file: number | null;
  fileOn: string | null;
}

/** Which of a title's files a session plays, as Plex counts them; null when there is only the one. */
type FileOf = (ratingKey: string, sessionId: string) => Promise<number | null>;

const reported = new Map<string, Reported>();
let source: (() => StreamNow[]) | null = null;
let durationOf: ((ratingKey: string) => Promise<number | undefined>) | null = null;
let fileOf: FileOf | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
/** What has gone wrong already, said once each. */
const said = new Set<string>();

/** FFMPEG_REPORT_TO_PLEX: on unless 0, false, off or no. Whether the engine is on doesn't come into it: one of its streams plays on after it is turned off. */
export function reportsToPlex(): boolean {
  const v = process.env.FFMPEG_REPORT_TO_PLEX?.trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off" || v === "no");
}

/**
 * Report what `streams` says is playing. `duration` gives a title's length in
 * ms, which Plex tracks progress against, and `file` which of its files a
 * session plays. A test calls plexReportTick itself.
 */
export function reportFrom(
  streams: () => StreamNow[],
  duration: (ratingKey: string) => Promise<number | undefined>,
  file?: FileOf,
): void {
  source = streams;
  durationOf = duration;
  fileOf = file ?? null;
}

/** reportFrom, looked at every LOOK_MS: the engine can be turned on, and off, while the server runs. */
export function startPlexReports(
  streams: () => StreamNow[],
  duration: (ratingKey: string) => Promise<number | undefined>,
  file: FileOf,
): void {
  reportFrom(streams, duration, file);
  if (timer) return;
  timer = setInterval(() => void plexReportTick(), LOOK_MS);
  timer.unref();
}

function sayOnce(cause: string, msg: string, fields: Record<string, unknown>): void {
  if (said.has(cause)) return;
  said.add(cause);
  logEvent("PlexReport", msg, fields);
}

/** The player a title is reported on, the same in everything Plex is told of it. */
function playerHeaders(r: Reported): Record<string, string> {
  return {
    "X-Plex-Session-Identifier": r.sessionIdentifier,
    "X-Plex-Client-Identifier": r.clientId,
    "X-Plex-Device-Name": "Discord Theater",
    "X-Plex-Platform": "Chrome",
    "X-Plex-Device": "Browser",
  };
}

/** The file Plex settled on in its answer, for the log: "1080" or "4k". */
function chosenIn(decision: string): string {
  try {
    const { MediaContainer } = JSON.parse(decision) as {
      MediaContainer?: { Metadata?: Array<{ Media?: Array<{ selected?: boolean; videoResolution?: string }> }> };
    };
    return MediaContainer?.Metadata?.[0]?.Media?.find((m) => m.selected)?.videoResolution ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Tell Plex which of a title's files is playing, before the report that puts
 * it in Now Playing, and again when the room changes to another copy. This is
 * the decision a player asks for that plays the file as it is and has settled
 * that for itself (hasMDE), so Plex starts nothing for it. One that didn't get
 * there is tried again with the next report.
 */
async function nameFile(r: Reported): Promise<void> {
  const session = r.sessionId;
  if (!fileOf || r.fileOn === session) return;
  try {
    const file = await fileOf(r.ratingKey, session);
    if (file !== null && file !== r.file) {
      const res = await plexFetch(
        "/video/:/transcode/universal/decision",
        {
          hasMDE: "1",
          path: `/library/metadata/${r.ratingKey}`,
          mediaIndex: String(file),
          partIndex: "0",
          directPlay: "1",
          directStream: "1",
          directStreamAudio: "1",
          // The bot draws them itself. Left unsaid, Plex refuses a title that has a
          // subtitle selected (400), and goes on showing its first file.
          subtitles: "none",
          protocol: "http",
          // As Plex mode has it: not counted against what Plex may send outside.
          location: "lan",
          transcodeSessionId: r.sessionIdentifier,
        },
        playerHeaders(r),
      );
      const body = await res.text().catch(() => "");
      if (res.status >= 500) return;
      if (res.ok) {
        logEvent("PlexReport", "told Plex which version is playing", {
          session: session.substring(0, 8), ratingKey: r.ratingKey, mediaIndex: file, plexHas: chosenIn(body),
        });
      } else {
        sayOnce(`file ${res.status}`, "Plex refused to be told which version is playing; it may show another one", {
          status: res.status, ratingKey: r.ratingKey, mediaIndex: file,
        });
      }
      r.file = file;
    }
    r.fileOn = session;
  } catch {
    // Plex is away, which the report after this one says.
  }
}

/** Null when Plex took it; otherwise why not. */
async function post(r: Reported, state: ReportState | "stopped", positionS: number): Promise<string | null> {
  const failed = await postState(r, state, positionS);
  // It may have been started again, and know nothing of the file any more.
  if (failed) r.file = r.fileOn = null;
  return failed;
}

async function postState(r: Reported, state: ReportState | "stopped", positionS: number): Promise<string | null> {
  if (state !== "stopped") await nameFile(r);
  try {
    const duration = await durationOf?.(r.ratingKey).catch(() => undefined);
    const res = await plexFetch(
      "/:/timeline",
      {
        ratingKey: r.ratingKey,
        key: `/library/metadata/${r.ratingKey}`,
        state,
        time: String(Math.max(0, Math.round(positionS * 1000))),
        duration: duration ? String(duration) : "0",
        identifier: "com.plexapp.plugins.library",
      },
      playerHeaders(r),
      "POST",
    );
    const body = await res.text().catch(() => "");
    if (!res.ok) {
      sayOnce(`status ${res.status}`, "Plex refused a timeline report; streams may not show in Now Playing", {
        status: res.status, body: body.slice(0, 160) || "none",
      });
      return `status ${res.status}`;
    } else if (/terminationCode|terminationText/.test(body)) {
      // Never seen in Phase 0, where Tautulli had nothing to terminate with.
      sayOnce(`terminated ${r.clientId}`, "Plex says a stream was ended there; it plays on until stopped from the activity", {
        client: r.clientId, ratingKey: r.ratingKey, body: body.slice(0, 200),
      });
    }
    return null;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    sayOnce("unreachable", "couldn't tell Plex what is playing", { error });
    return error;
  }
}

/** Look at what is playing and tell Plex what has changed — every LOOK_MS; exported for the tests. */
export async function plexReportTick(now = Date.now()): Promise<void> {
  // Turned off with streams showing: each is told to have stopped, below.
  if (!source || (!reportsToPlex() && !reported.size)) return;
  const posts: Promise<void>[] = [];
  let streams: StreamNow[];
  try {
    streams = reportsToPlex() ? source() : [];
  } catch {
    return;
  }
  for (const s of streams) {
    let r = reported.get(s.key);
    if (!r) {
      r = {
        ratingKey: s.ratingKey,
        clientId: `plex-discord-theater-${s.sessionId}`,
        sessionIdentifier: s.sessionId,
        sessionId: s.sessionId,
        positionS: s.positionS,
        seenAt: now,
        postedAt: 0,
        postedState: null,
        postedPositionS: 0,
        postedOn: null,
        posting: null,
        file: null,
        fileOn: null,
      };
      reported.set(s.key, r);
      logEvent("PlexReport", "showing a stream in Plex's Now Playing", {
        session: s.sessionId.substring(0, 8), ratingKey: s.ratingKey, client: r.clientId,
      });
    }
    r.sessionId = s.sessionId;
    r.positionS = s.positionS;
    r.seenAt = now;
    if (r.posting) continue;
    const clockS = r.postedState === "playing" ? r.postedPositionS + (now - r.postedAt) / 1000 : r.postedPositionS;
    const due = r.postedState !== s.state || r.postedOn !== s.sessionId || Math.abs(s.positionS - clockS) > JUMP_S || now - r.postedAt >= EVERY_MS;
    if (!due) continue;
    r.postedAt = now;
    r.postedOn = s.sessionId;
    r.postedState = s.state;
    r.postedPositionS = s.positionS;
    const it = r;
    it.posting = post(it, s.state, s.positionS).then(() => {}).finally(() => { it.posting = null; });
    posts.push(it.posting);
  }
  for (const [key, r] of reported) {
    if (now - r.seenAt < GONE_MS) continue;
    reported.delete(key);
    logEvent("PlexReport", "telling Plex a stream stopped", {
      session: r.sessionId.substring(0, 8), ratingKey: r.ratingKey, client: r.clientId, atS: Math.round(r.positionS),
    });
    posts.push(postStopped(r));
  }
  await Promise.all(posts);
}

/** "stopped", once a report still on its way has got there: one landing after
 *  it put the stream back in Now Playing. Sent again until Plex takes it
 *  (STOP_RETRY_MS), every failure said; `again` says none is sent again. */
function postStopped(r: Reported, again = true, attempt = 0): Promise<void> {
  return (r.posting ?? Promise.resolve()).then(async () => {
    const failed = await post(r, "stopped", r.positionS);
    const fields = { session: r.sessionId.substring(0, 8), ratingKey: r.ratingKey, client: r.clientId, attempt: attempt + 1 };
    if (!failed) {
      if (attempt > 0) logEvent("PlexReport", "Plex took a stream's stop, sent again", fields);
      return;
    }
    const wait = again ? STOP_RETRY_MS[attempt] : undefined;
    logEvent("PlexReport", wait === undefined
      ? "Plex didn't take a stream's stop; it may show in Now Playing until Plex drops it"
      : "Plex didn't take a stream's stop; sending it again", { ...fields, error: failed, ...(wait ? { inS: wait / 1000 } : {}) });
    if (wait === undefined) return;
    setTimeout(() => void postStopped(r, again, attempt + 1), wait).unref?.();
  });
}

/**
 * The player a room's title (StreamNow.key) is reported to Plex as: its
 * Player@machineIdentifier in /status/sessions, the same through every seek.
 * Null before its first report, and with FFMPEG_REPORT_TO_PLEX off. For the
 * upload budget (routes/qbt-manager.ts), which takes that row of Plex's as
 * the Theater's own rather than counting the stream twice — the same row for
 * every stream of the room's, each of which the manager counts on its own figure.
 */
export function plexClientIdOf(key: string): string | null {
  if (!reportsToPlex()) return null;
  return reported.get(key)?.clientId ?? null;
}

/** Tell Plex everything reported has stopped: the server is going down. */
export async function reportAllStopped(): Promise<void> {
  if (!reportsToPlex()) return;
  const all = [...reported.values()];
  reported.clear();
  await Promise.all(all.map((r) => postStopped(r, false)));
}
