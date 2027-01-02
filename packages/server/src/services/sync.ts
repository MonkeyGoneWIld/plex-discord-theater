import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { Server } from "http";
import { countAsSigned, isValidSession, getSessionGuildIds, getSessionUserId, sessionPermitted, sessionHasInstance } from "../middleware/auth.js";
import { proxyAuthRefusal, proxyAuthRequired, proxyKeyOnItsWay } from "../middleware/proxy-auth.js";
import { noteSocket } from "./visits.js";
import { ACCESS_SETTINGS, instanceLocation, mayOpen, openToAll, type Access } from "./guild-access.js";
import { settingsLost } from "./settings-store.js";
import { onSettings } from "./live-settings.js";
import { endEmptyInstances, instancePermitted, instanceState, openInstance, endingRefusal, seenInstance, wouldBePermitted } from "./open-instances.js";
import { instanceHosts, updateInstanceHost, touchInstance } from "../routes/discord.js";
import {
  declineRequest, dropRequest, handedOver, hostRequestsOn, hostWentAway, mayReclaim, newHostRequests, startRequest, viewFor, whyNot,
  type HostRequests,
} from "./hostRequests.js";
import { plexFetch } from "./plex.js";
import { durationFor, fileOfSession, sessionNeeds, sessionWithheld, getPlexTranscodeKey, getSessionClientId, getSessionRatingKey, markTranscodeStopped, notifyPlexStopped, isSessionStopping, markSessionStopping, clearSessionStopping, terminatePlexSession, pingPlexTranscode, stopTranscodeSession, protectSession, releaseSession } from "../routes/plex.js";
import { recordProgress, shouldRecordHistory } from "./watch-history.js";
import { pushProgressToPlex } from "./plex-accounts.js";
import { episodesInSameFile } from "./episode-files.js";
import { logEvent } from "./logger.js";
import { directStreamBandwidth, updateDirectStreamPosition } from "./direct-stream.js";
import { ALL_CAPS, NO_CAPS, PLAYER_CAPS, type PlayerCap, type PlayerCaps } from "./ffmpeg/plan.js";
import { ffmpegBandwidth, ffmpegSessionKnown, isFfmpegSession, updateFfmpegPosition } from "./ffmpeg/engine.js";
import { plexClientIdOf, startPlexReports, type ReportState, type StreamNow } from "./ffmpeg/plex-report.js";
import { qualityKbps } from "./media-versions.js";
import { adminHooks, type TransportType } from "./admin-hooks.js";
import { noteSegmentFetch, sharesCache } from "./cache-links.js";
import { codecMarksResetAt } from "./codec-marks.js";
import { titlesPlayingFrom } from "./title-rules.js";
import { onOtherPlexServer } from "./plex-server.js";
import { randomUUID } from "node:crypto";

/** This start of the server, for its players to tell a restart: see the room's "state". */
const SERVER_BOOT = randomUUID();

/** Interval between WebSocket pings to detect dead connections. */
const WS_PING_INTERVAL_MS = 30_000;

/**
 * Keep a former host eligible to reclaim ownership briefly after a socket
 * closes. Mobile Discord and browser networking can drop a WebSocket for a few
 * seconds while the client is still present and about to reconnect.
 */
const HOST_RECONNECT_GRACE_MS = 15_000;

/**
 * A host who was the last one out of a room that then ended (nothing playing
 * to hold it for), and when. Whoever comes in next is host, and hands it back
 * if this host comes back within HOST_RECONNECT_GRACE_MS, as a host whose
 * connection dropped gets it back from their successor.
 */
const lastHostOut = new Map<string, { userId: string; at: number }>();

/**
 * The close code for a connection the same account has opened another in place
 * of. A page told this stays closed (the client's useSync): with an ordinary
 * one it dialled again at once and put the newer one out, which did the same,
 * and two devices swapped places every second, the room moving between them.
 */
export const REPLACED_CLOSE = 4001;

/** How long a room with people in it goes without a host before one of them is: the time a host has to be back after a restart. */
const HOSTLESS_FOR_MS = Number(process.env.PDT_HOSTLESS_MS) || 90_000;

/**
 * How long a viewer's own stream — their own audio, a subtitle burned in, their
 * own quality — is kept for them once their connection has closed, for them to
 * come back to rather than to the host's. A network blip, or Discord reloading
 * the activity to pop it out, is back well inside it; see Room.away.
 */
const AWAY_HOLD_MS = Number(process.env.PDT_AWAY_HOLD_MS) || 15_000;

/**
 * The only thing a WebSocket message may be bigger than, and only a little: a
 * queue of a hundred titles is about 50 KB. Left to the library it was 100 MB,
 * which one signed-in client could send a few of at once and run the bot out
 * of memory, ending every room.
 */
const WS_MAX_PAYLOAD_BYTES = 1024 * 1024;

/**
 * How long a room everybody has left keeps its stream, and its place in it.
 * Discord reloads an activity to pop it out of its window and back, and a
 * host watching alone is everybody: on 12 October jordan popped out alone,
 * the transcode was killed as the socket closed, and the page that came back
 * 3.6 seconds later found nothing playing. Long enough for a slow reload.
 */
const EMPTY_ROOM_HOLD_MS = Number(process.env.PDT_EMPTY_ROOM_HOLD_MS) || 30_000;

/** Messages one connection may send per MSG_WINDOW_MS before the rest are
 *  dropped. Sized well above anything a person can produce — see the budget
 *  check in the connection handler. */
const MSG_BUDGET = 120;
const MSG_WINDOW_MS = 10_000;

/**
 * Stop a Plex transcode using the mapped Plex internal key.
 * Our session UUID differs from Plex's internal transcode key, so we use
 * the mapping populated when the manifest was first fetched.
 */
async function killPlexTranscode(hlsSessionId: string | null): Promise<void> {
  if (!hlsSessionId) return;

  // Made here, by ffmpeg: stopped here, with nothing to tell Plex — stopped
  // already, too (ffmpegSessionKnown).
  if (ffmpegSessionKnown(hlsSessionId)) {
    markTranscodeStopped(hlsSessionId);
    return;
  }

  if (isSessionStopping(hlsSessionId)) {
    console.log("[Sync] Stop skipped for", hlsSessionId.substring(0, 8), "(already stopping via HTTP)");
    return;
  }

  markSessionStopping(hlsSessionId);

  try {
    const plexKey = getPlexTranscodeKey(hlsSessionId);
    const clientId = getSessionClientId(hlsSessionId);
    const ratingKey = getSessionRatingKey(hlsSessionId) || null;
    try {
      // Which identifier `stop` wants is not a settled question — see
      // transcodeControl in routes/plex.ts. This tries ours and falls back to
      // the Plex transcode key, because keying it on ours alone was answered
      // with a 404 every single time in a day of real traffic, which means
      // nothing here was stopping anything.
      const res = await stopTranscodeSession(hlsSessionId, clientId);
      console.log("[Sync] Stop transcode", hlsSessionId.substring(0, 8),
        plexKey ? "(plex key known)" : "(no plex key mapping)",
        "→", res.status);
    } catch (err) {
      console.error("[Sync] Stop transcode error:", err);
    }

    markTranscodeStopped(hlsSessionId);
    await notifyPlexStopped(ratingKey, hlsSessionId);
    if (plexKey) {
      await terminatePlexSession(plexKey);
    }
  } finally {
    clearSessionStopping(hlsSessionId);
  }
}

interface QueueItem {
  ratingKey: string;
  title: string;
  type: string;
  thumb: string | null;
  subtitles: boolean;
  parentTitle?: string;
  /** Show name for server-sourced items — see client lib/format.ts on the two
   *  conventions. Type-level only here; queue items are stored opaquely. */
  showTitle?: string;
  parentIndex?: number;
  index?: number;
  year?: number;
}

/**
 * One stream, and the audio + subtitle pair it exists for.
 *
 * A room used to be one Plex transcode that everybody watched. It is now one
 * *timeline* — position, playing, seeks, all still room-wide — with a transcode
 * per combination of tracks anyone has chosen. Everyone starts on the host's;
 * choosing different subtitles forks you onto another; choosing a combination
 * somebody already has puts you on theirs rather than starting a third.
 *
 * Only the tracks vary — and the quality, for someone whose connection can't
 * keep up and has asked for less. Position never does, which is what keeps a
 * room in sync across several streams: a seek is a room command, and each
 * variant's owner applies it to its own transcode.
 */
interface Variant {
  /** `audio:subtitle`, plus `@quality` when it has one — see variantKeyOf. */
  key: string;
  /** Plex stream ids. 0 means "whatever the file defaults to" for audio, and
   *  "none" for subtitles, which is what the client sends before it knows.
   *
   *  The subtitle is the one burned into this stream's picture, and only that.
   *  A subtitle each player draws for itself — a sidecar, or text Plex reads
   *  out of the file — is nothing to do with the stream: everyone on it can
   *  draw a different one, or none, and changing it restarts nothing. Which one
   *  a client draws is RoomClient.subtitleStreamId. */
  audioStreamId: number;
  subtitleStreamId: number;
  /** The most this stream may be, kbps (QUALITY_LEVELS_KBPS), or 0 for the
   *  server's own choice. Set by a viewer for themselves, never by the host
   *  for anyone else. */
  quality: number;
  hlsSessionId: string | null;
  /** Where this transcode was started — per stream, since two variants forked at
   *  different moments have transcoded from different points. */
  sessionOffset: number;
  /**
   * Whoever drives this stream: starts the transcode, restarts it for a seek it
   * can't serve in place, and keeps it alive.
   *
   * The host owns the host's variant, which is the old arrangement exactly. A
   * viewer who forks owns theirs. Ownership is about the transcode and nothing
   * else — it grants no control over the room.
   */
  ownerUserId: string | null;
  /**
   * When everyone watching this stream stepped out of the player, or null while
   * somebody still has it open. See IDLE_STREAM_GRACE_MS.
   */
  idleSince: number | null;
}

/** Tracks identify a stream, so they are its key — the audio, and the subtitle
 *  burned into it (0 when the picture is clean) — and so does a quality
 *  ceiling, when there is one. */
function variantKeyOf(audioStreamId: number, subtitleStreamId: number, quality = 0): string {
  return quality ? `${audioStreamId}:${subtitleStreamId}@${quality}` : `${audioStreamId}:${subtitleStreamId}`;
}

/**
 * On the end of a stream's key, the stream of the same tracks for whoever on
 * it can't decode what it needs — HEVC or AV1, Opus or FLAC: H.264 and AAC in
 * MPEG-TS, which every player plays, and theirs alone — see seatOf.
 */
const H264_TWIN = "/h264";
const isH264Twin = (key: string) => key.endsWith(H264_TWIN);

/**
 * On the end of a stream's key, the stream of the same tracks for whoever on
 * it lacks only a screen that shows HDR: what their player decodes, made for a
 * screen in SDR — on the ffmpeg engine the HEVC labelled for the browser to map
 * (FFMPEG_HDR_ON_SDR_NITS), not the twin's H.264. Theirs alone — see seatOf.
 */
const SDR_COPY = "/sdr";

/**
 * On the end of a stream's key, the stream of the same tracks for whoever on
 * it decodes HEVC but not AV1 smoothly: H.265 of its own, not the twin's
 * H.264, which would take from them the picture their player does play.
 */
const HEVC_OWN = "/hevc";

/**
 * On the end of a stream's key, the stream of the same tracks for whoever on
 * it plays HEVC but drops frames on a 10-bit picture: HEVC Main, 8 bits, as
 * Plex's own HEVC is. On 29 October casey's laptop dropped 9–39% of the
 * frames of 10-bit HEVC in five sessions of fourteen, and never more than
 * 2.2% of 8-bit; Deadpool in Plex's 8-bit HEVC on main, none.
 */
const EIGHT_BIT = "/8bit";

/** The streams of their own a player is put on, short of something a stream needs (ownStreamFor). */
/**
 * On the end of a stream's key, the stream of the same picture for whoever on
 * it can't decode its sound and has no AAC above stereo either (Android's,
 * PlayerCaps.surround): the picture copied as it is, the sound made for their
 * player — Opus 5.1, or stereo. The AYN Thor heard nothing of AAC 5.1 on 14
 * December; the H.264 twin would have re-encoded a picture it plays, and
 * carried the same AAC 5.1.
 */
const SOUND_OWN = "/sound";

/** What a stream needs of its players for its sound. */
const SOUND_CAPS: ReadonlySet<PlayerCap> = new Set<PlayerCap>(["opus", "flac", "ac3", "eac3", "surround"]);

const OWN_STREAMS = [SDR_COPY, HEVC_OWN, EIGHT_BIT, SOUND_OWN] as const;
const ownStreamOf = (key: string) => OWN_STREAMS.find((s) => key.endsWith(s)) ?? null;

/**
 * The stream of its own for someone short of `lacked` of what a stream
 * needs: the SDR copy for a screen in SDR alone, HEVC for a player short of AV1,
 * 10 bits or 4K but not of HEVC (at 1080p, by its caps: mayStart), 8-bit if
 * 10 bits are what it lacks; the same picture with sound of its own for a
 * player with no AAC above stereo short only of the sound (SOUND_OWN). Null
 * for the twin: short of HEVC, or, with AAC 5.1, of the sound.
 */
/** What a player that decodes HEVC is given its own HEVC stream for, lacking it. */
const OWN_HEVC_FOR: ReadonlySet<PlayerCap> = new Set<PlayerCap>(["av1", "vp9", "hi10", "tenBit", "hdr", "uhd"]);

function ownStreamFor(client: RoomClient, lacked: readonly PlayerCap[]): (typeof OWN_STREAMS)[number] | null {
  // Short of AAC above stereo: every stream of one's own is made for one's own
  // player, sound and all, so that is no reason for the twin. Short only of
  // the sound, the same picture with sound of their own.
  if (!client.caps.surround) {
    if (lacked.length > 0 && lacked.every((c) => SOUND_CAPS.has(c))) return SOUND_OWN;
    lacked = lacked.filter((c) => c !== "surround");
  }
  if (lacked.length > 0 && lacked.every((c) => c === "hdr")) return SDR_COPY;
  if (!client.caps.hevc || !lacked.every((c) => OWN_HEVC_FOR.has(c))) return null;
  return lacked.includes("tenBit") || !client.caps.tenBit ? EIGHT_BIT : HEVC_OWN;
}

/**
 * The subtitle a choice burns into the stream: the subtitle itself, unless the
 * client said it draws that one — then none, and the client shares the stream
 * with everyone else on that audio.
 */
function burnedSubtitle(subtitleStreamId: number, drawn: unknown): number {
  return drawn === true ? 0 : subtitleStreamId;
}

/** A stream id from a client message, or null when it isn't one. */
function trackId(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e9 ? v : null;
}

interface RoomClient {
  ws: WebSocket;
  userId: string;
  username: string | null;
  isHost: boolean;
  /** Granted by the host; allows transport control (pause/resume/seek) only. */
  isCoHost: boolean;
  /** The activity sees this player away (its lib/away): hidden, or nothing touched while paused. */
  activityAway?: boolean;
  /** When this client last asked the host to pause or resume. See
   *  TRANSPORT_REQUEST_COOLDOWN_MS. */
  lastTransportRequestAt?: number;
  /**
   * How long a word from here takes to reach this client, ms: half the
   * shortest round trip its clock has read (its lib/serverClock), as it says
   * with each "clock". Undefined until it has said. See hostStartsAt.
   */
  tripMs?: number;
  /**
   * How long this client's player usually takes to find a picture it holds
   * after a skip, ms — the middle of its last three (its lib/roomWait
   * usualFindMs), as it says with each "clock". A start after a skip is
   * dated for it too (hostStartsAt): on 17 December, in Discord, a viewer
   * took 0.24 s to find a picture it had, heard of the skip as the room ran,
   * and came in 0.22 s behind it.
   */
  findMs?: number;
  /**
   * Whether this client currently has the player open.
   *
   * Reported by the client on entering and leaving playback — the room's
   * `ratingKey` says something is playing, not who is actually watching it.
   * Used to order host succession: handing the room to someone sitting on the
   * library, while people are mid-film, stops the film for all of them.
   */
  isWatching: boolean;
  /**
   * The host's, once its picture is where the room's is: started here by it,
   * or caught up with a room that played on without it (a heartbeat that
   * isn't `catchingUp`). Only then is the room's stream its to drive.
   */
  drivesRoom?: boolean;
  /** When this connection joined — the last tie-break in succession, so the
   *  successor is at least predictable rather than whatever the Set yields. */
  joinedAt: number;
  /** Which stream this client is watching. Null before playback starts. */
  variantKey: string | null;
  /**
   * The subtitle this client sees, 0 for none: either drawn by its own player
   * over a clean stream, or the one its stream burns in (then the same as the
   * stream's). The first is per person, so people sharing a stream can each
   * read a different one.
   */
  subtitleStreamId: number;
  /** The quality ceiling this client asked for, kbps, or 0. Their own, kept
   *  when the host carries them to other tracks. */
  quality: number;
  /**
   * What this client's player decodes beyond H.264 and AAC: HEVC, and AV1,
   * Opus and FLAC in fragmented MP4; and whether its screen shows HDR
   * (plan.ts PlayerCaps.hdr). Reported on joining, and withdrawn ("caps") if
   * a stream it was told it could play turns out not to decode, or the screen
   * stops showing HDR. A client that never says counts as no.
   */
  caps: PlayerCaps;
  /** Whether its player decodes AV1 on the GPU: a re-encode for it may be AV1. */
  av1Encode: boolean;
  /** Its browser as it says on joining (user agent, 200 characters at most):
   *  which Discord app, or browser, on which system. For the dashboard. */
  device: string | null;
  /**
   * Whether this client's player is short of picture — joining, back from a
   * pop-out, its picture stopped: under fifteen seconds in hand — and needs
   * the bot's upload more than a player well ahead does. See "loading".
   */
  loading?: boolean;
  /** What this client was last told of everybody else (sharedLoading), as sent. */
  toldOthersLoading?: string;
  /**
   * Where this client's segments come from and how far it has them — its
   * "hand" message: the Cloudflare location in front of it (the code in its
   * answers' CF-Ray), the stream, and the last segment it has whole. Players
   * on one stream whose locations share Discord's cache share what the first
   * of them fetches (trailFor).
   */
  hand?: { colo: string | null; session: string | null; sn: number | null; at: number; inHandS?: number };
}

/**
 * Messages a co-host may send. Everything else — starting a title, stopping,
 * queue changes, role changes — stays host-only. Deliberately narrow: a co-host
 * can steer playback but never change what is playing or who controls the room.
 *
 * "play-item" is a request, not an action: starting a title is host-only, so the
 * host is the one that performs the work.
 *
 * Track selection is deliberately absent, and is not host-only either — it is
 * handled before this check, as something anyone may do, because it now changes
 * only the sender's own stream. A co-host used to be able to change the
 * subtitles for the entire room; they can change their own, and the host's
 * change carries only to the people actually watching the host's stream.
 */
const CO_HOST_ALLOWED_TYPES = new Set(["pause", "resume", "seek", "play-item"]);

/**
 * What a command may say it came from, for the Theater Dashboard's history:
 * which button a seek was, whether a stop left a finished title, how the next
 * title was chosen. Anything else is dropped, since the client says it.
 */
const CAUSES = {
  seek: new Set(["skip intro", "skip credits", "timeline", "jump back", "jump forward"]),
  stop: new Set(["closed", "finished"]),
  play: new Set(["picked", "next episode", "previous episode", "up next", "end screen", "queue", "co-host"]),
};
const causeOf = (kind: keyof typeof CAUSES, v: unknown): string | null =>
  typeof v === "string" && CAUSES[kind].has(v) ? v : null;

/** A co-host's request for a title, by room, until the host plays it: who asked. */
const playItemAsks = new WeakMap<object, { ratingKey: string; username: string | null; at: number }>();
const PLAY_ITEM_ASK_MS = 120_000;

/**
 * How often one viewer may ask the host to pause or resume.
 *
 * The request is a card on somebody else's screen while they are watching
 * something, so the cost of it is theirs rather than the sender's. Enforced
 * here rather than only in the button, because the button is the client's and
 * the host's peace is not.
 */
const TRANSPORT_REQUEST_COOLDOWN_MS = 5000;

/**
 * Who inherits the room when the host goes, best first.
 *
 * The order is co-host → someone watching → everyone else, and within each band
 * whoever joined earliest. It used to be "any co-host, otherwise
 * `clients.values().next().value`" — the first entry of a Set, which is
 * insertion order and therefore effectively arbitrary from the room's point of
 * view: the successor could be the person who joined thirty seconds ago and is
 * still browsing the library, while three people sat watching the film. A host
 * who isn't in the player is a host who can't pause, seek or answer a stall, and
 * whose next action is likely to end the stream for everyone.
 */
function successionRank(c: RoomClient, hostVariantKey: string | null): number {
  // Three independent bits, most significant first, so the bands come out in
  // the order the room wants:
  //   same stream as the outgoing host  >  co-host  >  watching  >  joined first
  //
  // Same stream outranks co-host deliberately. Whoever inherits the room keeps
  // watching what they were already watching, and a host whose stream is the
  // one most of the room is on can change tracks for that group — a host parked
  // on a stream of their own can only ever change their own. Handing the role to
  // a co-host in another language would quietly strand everybody else.
  const sameStream = hostVariantKey != null && c.variantKey === hostVariantKey ? 0 : 4;
  return sameStream + (c.isCoHost ? 0 : 2) + (c.isWatching ? 0 : 1);
}

function pickSuccessor(
  clients: Iterable<RoomClient>,
  hostVariantKey: string | null,
): RoomClient | null {
  let best: RoomClient | null = null;
  for (const c of clients) {
    if (!best) { best = c; continue; }
    const d = successionRank(c, hostVariantKey) - successionRank(best, hostVariantKey);
    if (d < 0 || (d === 0 && c.joinedAt < best.joinedAt)) best = c;
  }
  return best;
}

interface RoomState {
  ratingKey: string | null;
  title: string | null;
  subtitles: boolean;
  playing: boolean;
  position: number;
  /**
   * Whether a real playhead has confirmed `position` since it was last set.
   *
   * `play` announces where a transcode was *asked* to begin, seconds before any
   * frame of it exists. Treating that as a running clock and extrapolating from
   * it means the room advances through a load the host hasn't finished — and if
   * nothing ever reconciles the two, the room stays ahead of the host by
   * however long that load took, for the rest of the film. Measured at 12.7s in
   * one session, with viewers glued to the clock and the host alone behind it.
   *
   * So an announced position is provisional: the room sits on it until the
   * host's first heartbeat says a playhead is really there. Everything that
   * carries an observed or chosen position — a heartbeat, a seek, the host's
   * own pause — confirms it.
   */
  positionConfirmed: boolean;
  /**
   * The host's picture isn't ready: the stream it has just announced hasn't
   * shown a frame yet, or it has stalled waiting for data. One of the things
   * the room waits for — see `waiting`.
   */
  hostWaiting: boolean;
  /**
   * The room's clock is stopped and everybody holds where they are: the
   * host's picture isn't ready — its stream is starting, it has a seek or a
   * resume to load, or it has stalled. See setHostWaiting.
   *
   * The room is the host, and waits for nobody else. Viewers used to start a
   * film before it whenever their segments arrived first, and run on through
   * its stalls and get sent back. Then everybody waited for every viewer's
   * picture, at each start, skip and resume for up to ten seconds, and for
   * one that stopped mid-film for up to thirty: on 16 October one viewer's
   * picture stuck three seconds into every episode, with ten seconds in hand,
   * and stopped the room each time. A viewer whose picture isn't there when
   * the room runs catches up with it (the client's catchUpWithRoom).
   */
  waiting: boolean;
  /** What the room is waiting for the host for, as updateWaiting was told: "a stream is starting", "a seek"… */
  waitingWhy: string | null;
  /** Names the latest moment the room waits for the host's picture, so a
   *  viewer is placed for each start once (the client's placeForRoomStart). */
  gatherSeq: number;
  /** Whether that moment is still waited for. */
  gatherOpen: boolean;
  /** The moment everybody was last told about — see updateWaiting. */
  gatherAnnounced: number;
  /**
   * What the host's stream is being rebuilt for while the room waits for it
   * mid-film — a switch of its own ("audio", "subtitle", "quality") or
   * anything else ("reload") — for whoever holds for it to say so (the
   * client's SyncState.hostSwitching). Null while the room runs.
   */
  hostSwitching: string | null;
  /** The reason everybody was last told about — see updateWaiting. */
  hostSwitchingAnnounced: string | null;
  /**
   * The room's stream carries on from the one before it under the host's
   * picture (the play handler's `continues`): told to whoever comes back to
   * the room after it was announced, for a player still on the old stream
   * to go on into it the same way. Until the next play or stop.
   */
  streamContinues?: boolean;
  /**
   * Where the host has just skipped to, while its picture gets there — see
   * the heartbeat. A host that has to rebuild its stream for a skip still
   * shows the place it is leaving until the new one is in, and the room took
   * a report of that for the host's playhead: it went back, and the rebuilt
   * stream waited there for a picture it doesn't have. Null once the host's
   * picture is at the new place, or SEEK_HOLD_MS after the skip.
   */
  seekHold: { target: number; at: number; logged: boolean } | null;
  updatedAt: number;
  transportRevision: number;
  transportChangedAt: number;
  hostHeartbeatAt: number | null;
  awaitingHostTransport: boolean;
  hlsSessionId: string | null;
  /**
   * The offset the current transcode was started at.
   *
   * Plex transcodes linearly from here, so nothing before it exists — which is
   * what tells a client whether a backward seek can be served in place or needs
   * a restart. The host knows this because it asked for the offset; anyone who
   * joins mid-stream or inherits the session on a handover does not, and used to
   * assume 0 and sit out a six-second stall on every backward seek.
   */
  sessionOffset: number;
  browseContext: string | null;
  queue: QueueItem[];
  /**
   * Every stream the room is running, by track pair. Empty when nothing plays.
   *
   * `hlsSessionId` and `sessionOffset` above stay the *host's* stream: they are
   * what a fresh joiner starts on and what the room announces, and keeping them
   * meaningful means nothing that only cares about "the room's stream" had to
   * learn about variants.
   */
  variants: Map<string, Variant>;
  /** The stream the host is watching — the one their track changes carry to. */
  hostVariantKey: string | null;
  /** And the subtitle the host sees, which is where a joiner starts. */
  hostSubtitleId: number;
}

/**
 * How the host or a co-host changed, for the Theater Dashboard's history:
 * `by` is who had the role or gave it (the host before, the host granting
 * co-host, the host who left), `to` who got it; both by name.
 */
export interface RoleWhy {
  at: number;
  why: "handed over" | "request accepted" | "request not answered" | "taken back" | "host left" | "host not back"
    | "host back" | "nobody was host" | "co-host given" | "co-host removed";
  by: string | null;
  to: string | null;
  /** The host was away from the Discord window when a request for the role went unanswered. */
  away?: boolean;
}

function noteRole(room: Room, why: RoleWhy["why"], by: RoomClient | string | null, to: RoomClient | string | null, away = false): void {
  const name = (c: RoomClient | string | null) => (c === null || typeof c === "string" ? c : c.username ?? c.userId);
  room.roleWhy = { at: Date.now(), why, by: name(by), to: name(to), ...(away ? { away: true } : {}) };
}

interface Room {
  clients: Set<RoomClient>;
  state: RoomState;
  /** Former host may reclaim ownership until this timer expires. */
  hostReconnect?: { client: RoomClient; timer: ReturnType<typeof setTimeout> };
  /**
   * Co-host grants, by Discord user id.
   *
   * Deliberately not on RoomClient alone: that object dies with the socket, so
   * a co-host who blinked — a dropped WebSocket, a tab reload, Discord
   * backgrounding the activity — came back a plain viewer with their controls
   * silently gone, and nothing on screen said why. The role belongs to the
   * person, not to the connection.
   */
  coHostIds: Set<string>;
  /** "Cast in this scene" as the host last set it, for everybody here, and when; null until they have. */
  cast: { on: boolean; at: number } | null;
  /**
   * Who stands in as host while the host is away (handOverRoom), and whether
   * they were a co-host before: when the host comes back and takes the room
   * again, that is what they go back to. On 11 December the host moved to
   * another device, the co-host stood in for the nine seconds that took, and
   * came out of it a plain viewer, their controls gone.
   */
  standIn?: { userId: string; wasCoHost: boolean };
  /** The latest change of host or co-host and how it came about, for the dashboard. */
  roleWhy?: RoleWhy;
  /** Last forced history write for this room — see persistProgress. */
  lastForcedPersistAt: number;
  /** Everybody has left, and the room is kept for them — see holdEmptyRoom. */
  emptyHold?: ReturnType<typeof setTimeout>;
  /** Since when it has had people in it and no host, and nobody on the way back to being it: see HOSTLESS_FOR_MS. */
  hostlessSince?: number;
  /**
   * Whose Activity the held room was, and where: noted when it is held,
   * because opening the Activity again registers the new instance by
   * deleting the old one's record — see carryHeldRoom.
   */
  heldFor?: { hostUserId: string; guildId: string | null; channelId: string | null };
  /**
   * Everybody who has been in the room, by Discord user id: any of them back to
   * it while it is held carries it on, not only its host — see carryHeldRoom.
   */
  members: Set<string>;
  /**
   * Viewers whose connection closed while they were on a choice of their own,
   * by Discord user id: what they were on, kept AWAY_HOLD_MS for them to come
   * back to. Without it a viewer back from a blip or a pop-out was put on the
   * host's stream, their own audio and quality gone, and had to pick them again
   * mid-film.
   */
  away: Map<string, AwayViewer>;
  /** Asking an away host for the role: services/hostRequests. */
  hostRequests: HostRequests;
  /** Pairs of Cloudflare locations tried together in this room, and since when (mayTry). */
  cacheTrials: Map<string, number>;
  hostRequestTimer?: ReturnType<typeof setTimeout>;
}

/** A viewer's own choice of stream and subtitle — see ownChoiceOf. */
interface OwnChoice {
  /** The title it is a stream of. */
  ratingKey: string | null;
  variantKey: string;
  subtitleStreamId: number;
  quality: number;
  /** The host's stream, which is the room's too — see hostChoiceOf. */
  host?: true;
}

interface AwayViewer extends OwnChoice {
  timer: ReturnType<typeof setTimeout>;
}

/** Ceiling on remembered co-host grants, so a room can't accumulate them without
 *  bound across a long session with many joiners. */
const MAX_CO_HOSTS = 50;

const rooms = new Map<string, Room>();

/** Transport age never advances on position-only heartbeats. */
function setTransport(room: Room, playing: boolean): void {
  if (room.state.playing !== playing) {
    room.state.transportRevision++;
    room.state.transportChangedAt = performance.now();
    console.debug("[QbtIntegration] transport", {
      revision: room.state.transportRevision, playing,
    });
  }
  room.state.playing = playing;
}

/** How long after a skip the room keeps to where it went, whatever the host
 *  says — see RoomState.seekHold. A rebuild for a skip takes seconds. */
const SEEK_HOLD_MS = 30_000;
/** A host report this far from where it skipped to is the place it left. */
const SEEK_HOLD_SLACK_S = 10;
/**
 * A playing host's heartbeat is counted on from when it says it was sent;
 * one this late or later is logged. Past the longest, the stamp is not
 * believed.
 */
const LATE_HEARTBEAT_MS = 1_000;
const LATE_HEARTBEAT_MAX_MS = 30_000;


function closeGather(room: Room): void {
  room.state.gatherOpen = false;
}

/**
 * A moment the room starts again from: a stream starting, a seek, a resume,
 * a stall of the host's. The clock runs once the host's picture is ready —
 * see RoomState.waiting.
 */
function openGather(room: Room): void {
  room.state.gatherSeq++;
  room.state.gatherOpen = true;
}

/**
 * Whether the room is waiting, worked out again; and everybody told when that
 * changes, or there is a new gather for them to answer. The clock is anchored
 * where it stands as it stops and as it starts again, so the time spent
 * waiting is never counted as played.
 */
function updateWaiting(room: Room, roomId: string | null, why: string, hostOnWord = false): void {
  const s = room.state;
  const running = s.playing && !!s.ratingKey;
  if (!running || !s.hostWaiting) closeGather(room);
  const waiting = running && s.hostWaiting;
  const changed = waiting !== s.waiting;
  // The room starting again that the host starts with as it hears it: from
  // waiting for its picture, or a resume — see hostStartsAt.
  // After a skip, everybody else has a picture to find there too (RoomClient.findMs).
  const afterSkip = changed && !waiting && /skip|seek/.test(s.waitingWhy ?? "");
  const allowance = running && !waiting && (hostOnWord || changed) ? startAllowance(room, afterSkip) : null;
  const startsAt = allowance ? Date.now() + allowance.ms : null;
  // A reason is for a wait, and goes with it.
  if (!waiting) s.hostSwitching = null;
  if (changed) {
    // Before the flag flips, so the clock is read as it was running.
    if (waiting) s.position = interpolatedPosition(s);
    s.updatedAt = startsAt ?? Date.now();
    s.waiting = waiting;
    s.waitingWhy = waiting ? why : null;
    // Not "running" for a room that has just stopped or paused: it isn't.
    logEvent("Sync", waiting ? "room waiting" : running ? "room running" : "room no longer waiting", {
      room: roomId?.substring(0, 8) ?? "?",
      ...(waiting ? { why, for: "the host", ...(s.hostSwitching ? { switching: s.hostSwitching } : {}) } : {}),
      posS: Number(s.position.toFixed(2)),
      ...(allowance ? { startsInMs: allowance.ms, ...(allowance.findMs ? { forFindMs: allowance.findMs } : {}) } : {}),
    });
  }
  // Not while paused or stopped: the pause or stop says so itself, and a
  // "running" sent ahead of it would start everybody for a moment.
  // And when the reason for a wait comes after the wait — the host stalled,
  // then rebuilt its stream. Only while it waits: the clock stands still
  // then, and its position is where it stands.
  if (running && (changed || s.gatherAnnounced !== s.gatherSeq || (waiting && s.hostSwitchingAnnounced !== s.hostSwitching))) {
    s.gatherAnnounced = s.gatherSeq;
    s.hostSwitchingAnnounced = s.hostSwitching;
    if (startsAt !== null) s.updatedAt = startsAt;
    sendToAll(room, {
      type: "room-waiting", waiting, position: s.position, gather: s.gatherSeq, switching: s.hostSwitching, serverNow: Date.now(),
      ...(startsAt !== null ? { startsAt } : {}),
    });
  }
}

/**
 * The longest a host's way from here is counted as, ms: past it, its picture
 * is not waited for but caught up with by its heartbeats, as before.
 */
const HOST_TRIP_MAX_MS = 1_000;

/**
 * When, by this server's clock, the host's picture starts on a word sent now:
 * its way from here later (RoomClient.tripMs). The room's clock runs from
 * then, and every player starts then, or catches up with it.
 *
 * The host starts when it hears the room run — after waiting for its own
 * picture, after a resume, after a co-host's skip — so the room did, a trip
 * after the server said so. Counted from the saying, everybody else was that
 * far ahead of the host: on 12 December, Discord's proxy 0.13 s each way, a
 * co-host's picture after its own skip played 0.2 s ahead of the host's and
 * stopped for it four seconds on, twice.
 */
function hostStartsAt(room: Room): number {
  return Date.now() + startAllowance(room, false).ms;
}

/**
 * How far on from now a start is dated (hostStartsAt): the host's way, or the
 * furthest watching player's (to START_TRIP_MAX_MS) — and after a skip, its
 * time to find the picture there on top (RoomClient.findMs, to
 * START_FIND_MAX_MS), so that it is in as the room runs rather than a moment
 * after, a catch-up move later. A device slower than that still catches up
 * by itself: the room doesn't wait longer for one player.
 */
function startAllowance(room: Room, afterSkip: boolean): { ms: number; findMs: number; othersMs: number } {
  let tripMs = 0;
  for (const c of room.clients) if (c.isHost && typeof c.tripMs === "number") tripMs = c.tripMs;
  // And far enough on for everybody else watching to hear of it first, to
  // within START_TRIP_MAX_MS: the host waits for it then too (the client's
  // steerHost). Dated for the host's way alone, a viewer further than the
  // host heard of the start after it, and started that much behind — 0.11 s
  // for one 150 ms away with the host 40 (harness "Host's rewind very slow
  // to show", 16 December).
  let othersMs = 0;
  let findMs = 0;
  for (const c of room.clients) {
    if (c.isHost || !c.isWatching) continue;
    const trip = typeof c.tripMs === "number" ? Math.min(c.tripMs, START_TRIP_MAX_MS) : 0;
    const find = afterSkip && typeof c.findMs === "number" ? Math.min(c.findMs, START_FIND_MAX_MS) : 0;
    if (trip + find > othersMs) {
      othersMs = trip + find;
      findMs = find;
    }
  }
  const ms = Math.min(Math.max(tripMs, othersMs, 0), HOST_TRIP_MAX_MS);
  return { ms, findMs: ms === othersMs ? findMs : 0, othersMs };
}
/**
 * How far ahead of the host's picture its pause is set, ms (the client's
 * lib/roomFrame): its way here and the furthest watching player's way from
 * here, each to START_TRIP_MAX_MS, and PAUSE_SPARE_MS for the trip being a
 * little longer than the shortest one read. Every player then hears of it
 * before it gets there, and stops on the frame as the host does, rather than
 * going back to it after: on 17 December the viewer heard of the host's
 * pause 257 ms after it, 0.25 s past the host's frame. Nobody else watching,
 * none: the host's picture stops as it is pressed.
 */
function hostPauseLeadMs(room: Room, host: RoomClient): number {
  let othersMs = -1;
  for (const c of room.clients) {
    if (c === host || !c.isWatching) continue;
    othersMs = Math.max(othersMs, typeof c.tripMs === "number" ? Math.min(c.tripMs, START_TRIP_MAX_MS) : 0);
  }
  if (othersMs < 0) return 0;
  const hostMs = typeof host.tripMs === "number" ? Math.min(host.tripMs, START_TRIP_MAX_MS) : 0;
  return Math.min(hostMs + othersMs + PAUSE_SPARE_MS, PAUSE_LEAD_MAX_MS);
}
/**
 * How far ahead of the room's clock a co-host's pause is set, ms: the
 * furthest way from here of everybody it stops, the host and the co-host
 * included, and PAUSE_SPARE_MS. The host's picture stops on the frame too,
 * so its next word on where it stopped agrees with everybody's.
 */
function roomPauseLeadMs(room: Room): number {
  let ms = 0;
  for (const c of room.clients) {
    if (!c.isHost && !c.isWatching) continue;
    ms = Math.max(ms, typeof c.tripMs === "number" ? Math.min(c.tripMs, START_TRIP_MAX_MS) : 0);
  }
  return Math.min(ms + PAUSE_SPARE_MS, PAUSE_LEAD_MAX_MS);
}
/** Spare on a pause's lead for a trip longer than the shortest read, ms. */
const PAUSE_SPARE_MS = 80;
/**
 * The furthest a pause is set ahead, ms: a player further away than this
 * hears of it past the frame and goes back to it.
 */
const PAUSE_LEAD_MAX_MS = 700;

/**
 * The furthest a start is put off for a viewer's way to it, ms. One further
 * than this starts that much late and catches up, rather than the room
 * waiting longer for it at every start.
 */
const START_TRIP_MAX_MS = 400;
/**
 * The most of a player's time to find its picture after a skip that a start
 * is put off for (RoomClient.findMs): most find it in a tenth of a second,
 * and one that takes a second catches up rather than holding everybody.
 */
const START_FIND_MAX_MS = 400;

/** What a host's stream can be rebuilt for — see RoomState.hostSwitching. */
const SWITCHINGS = ["audio", "subtitle", "quality", "reload"];
const switchingOf = (v: unknown): string | null =>
  typeof v === "string" && SWITCHINGS.includes(v) ? v : null;

/**
 * Whether the host's picture is ready — see RoomState.hostWaiting. Its
 * stalling is a moment the room starts again from, as a seek is.
 */
function setHostWaiting(room: Room, roomId: string | null, waiting: boolean, why: string, hostOnWord = false): void {
  if (room.state.hostWaiting !== waiting) {
    room.state.hostWaiting = waiting;
    if (waiting && !room.state.gatherOpen && room.state.playing) openGather(room);
  }
  updateWaiting(room, roomId, why, hostOnWord);
}

/**
 * Whether any room is playing a title right now. The cache warmer holds its
 * Plex work while one is, since it runs against the same Plex server that is
 * transcoding the stream. A paused room doesn't count.
 */
export function anyRoomPlaying(): boolean {
  for (const room of rooms.values()) {
    if (room.state.playing && room.state.ratingKey) return true;
  }
  return false;
}

/** Full private snapshot. A participant must have an open player and live socket. */
export function getQbtManagerStreams() {
  const now = performance.now();
  return [...rooms].flatMap(([roomId, room]) => [...room.state.variants.values()]
    .filter((variant) => variant.hlsSessionId && room.state.ratingKey)
    .map((variant) => ({
      room_id: roomId,
      variant_id: variant.key,
      hls_session_id: variant.hlsSessionId!,
      plex_transcode_key: getPlexTranscodeKey(variant.hlsSessionId!) ?? null,
      rating_key: room.state.ratingKey!,
      state: room.state.playing ? "playing" : "paused",
      state_revision: room.state.transportRevision,
      state_age_seconds: Math.max(0, now - room.state.transportChangedAt) / 1000,
      viewer_count: new Set([...room.clients].filter((client) =>
        client.ws.readyState === WebSocket.OPEN && client.isWatching && client.variantKey === variant.key
      ).map((client) => client.userId)).size,
      host_heartbeat_age_seconds: room.state.hostHeartbeatAt === null ? null :
        Math.max(0, now - room.state.hostHeartbeatAt) / 1000,
      ...ffmpegStreamFacts(roomId, room, variant),
      ...copyFacts(variant),
    })));
}

/**
 * What the manager is told of a stream ffmpeg makes, which Plex can't tell it
 * (Phase 6): its bitrate, measured here (ffmpegBandwidth), and the player it
 * is reported to Plex as (plex-report.ts), whose row in Plex's sessions is
 * its room's: one for every stream the room makes of the title, which the
 * manager counts each on its own figure. Nothing for one of Plex's, so
 * neither a manager that predates these nor Plex mode sees any change.
 */
function ffmpegStreamFacts(roomId: string, room: Room, variant: Variant): {
  engine?: "ffmpeg";
  bandwidth_kbps?: number;
  bandwidth_source?: "measured" | "target";
  plex_client_id?: string | null;
} {
  const sid = variant.hlsSessionId;
  if (!sid || !room.state.ratingKey || !ffmpegSessionKnown(sid)) return {};
  const clientId = plexClientIdOf(ffmpegStreamKey(roomId, room.state.ratingKey));
  if (!isFfmpegSession(sid)) {
    // Its run stopped, and the next one not taken up yet. A host alone on its
    // variant who seeks past what is made, or whose player recovers, stops the
    // old session before asking for the new one, and the variant stays on the
    // old one until the new manifest is in and 'play' or 'variant-session'
    // says so: half a second to three. Plex lists the reporter's row all the
    // while — it hears "stopped" only GONE_MS on — and a poll that found no
    // plex_client_id then left that row to be counted as a stream of its own,
    // remote, with no bandwidth Plex knows: the minimum budget, until the next
    // poll. So the player still, while the reporter holds it, and no
    // bandwidth, there being no run to measure: the manager keeps what it had
    // for the session, or matches Plex as before, and the row stays claimed.
    // A seek's run that never started, its session left to Plex, is told so
    // too for those seconds: Plex's then, matched by its session all the
    // same, and only the label wrong.
    return clientId === null ? {} : { engine: "ffmpeg", plex_client_id: clientId };
  }
  const bandwidth = ffmpegBandwidth(sid);
  return {
    engine: "ffmpeg",
    ...(bandwidth ? { bandwidth_kbps: bandwidth.kbps, bandwidth_source: bandwidth.source } : {}),
    plex_client_id: clientId,
  };
}

/** A room's title, as Plex's Now Playing has it: one row however many
 *  streams the room makes of it, through every seek's new session. */
function ffmpegStreamKey(instanceId: string, ratingKey: string): string {
  return `${instanceId}:${ratingKey}`;
}

/**
 * What ffmpeg is making that somebody watches, for Plex's Now Playing
 * (ffmpeg/plex-report.ts): one a room and title, keyed so that a seek's new
 * session is the same row. A room watching on two streams — a viewer on an
 * 8-bit stream of their own beside the host's 10-bit copy, as Ghost Stories
 * on 10 November — was two rows of the same title on the same player name,
 * which read as one stream shown twice. The host's stream while it is one of
 * ffmpeg's, the host's while they are away from the player too, as the room
 * keeps it for them; otherwise the first one somebody watches.
 */
function ffmpegStreamsNow(): StreamNow[] {
  const out: StreamNow[] = [];
  for (const [instanceId, room] of rooms) {
    const s = room.state;
    if (!s.ratingKey) continue;
    const live = [...s.variants.values()].filter((v) =>
      v.hlsSessionId !== null && isFfmpegSession(v.hlsSessionId) &&
      (v.key === s.hostVariantKey || membersOf(room, v.key).some((c) => c.isWatching)));
    const v = live.find((x) => x.key === s.hostVariantKey) ?? live[0];
    if (!v?.hlsSessionId) continue;
    const state: ReportState = !s.playing ? "paused" : s.waiting || !s.positionConfirmed ? "buffering" : "playing";
    out.push({ key: ffmpegStreamKey(instanceId, s.ratingKey), sessionId: v.hlsSessionId, ratingKey: s.ratingKey, positionS: interpolatedPosition(s), state });
  }
  return out;
}

/**
 * What the manager is told of a Direct Stream copy, which Plex can't tell it:
 * what one viewer downloads, the file's average (direct-stream.ts). Plex's figure
 * for a copy is how fast it hands this server the segments over the LAN — on
 * 18 October 121 Mbps for a film of 1 to 5 — and the manager, taking it,
 * cut qBittorrent's upload to its minimum. Nothing for a re-encode of Plex's,
 * whose figure is the stream's, so a manager that predates these sees no
 * change.
 */
function copyFacts(variant: Variant): {
  engine?: "plex";
  bandwidth_kbps?: number;
  bandwidth_source?: "measured" | "target";
} {
  const sid = variant.hlsSessionId;
  if (!sid) return {};
  const bandwidth = directStreamBandwidth(sid);
  return bandwidth ? { engine: "plex", bandwidth_kbps: bandwidth.kbps, bandwidth_source: bandwidth.source } : {};
}


/**
 * Keep-alive timers, one per *stream* rather than one per room.
 *
 * A room can be running several transcodes at once — one per set of tracks
 * somebody chose — and Plex reaps any of them that stops being pinged. Keying
 * this by room kept exactly one alive and let the rest die under whoever was
 * watching them.
 */
const sessionPingIntervals = new Map<string, ReturnType<typeof setInterval>>();

/** Consecutive "no such session" answers before the room stops pinging. Two,
 *  not one, so a single odd response can't silence a live session's keep-alive. */
const PING_GONE_LIMIT = 2;

/** Shape of the session ids this server mints — see crypto.randomUUID on the
 *  client. Used to reject anything else before it reaches a Plex query param. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function startSessionPing(instanceId: string, hlsSessionId: string): void {
  stopSessionPing(hlsSessionId);
  let gone = 0;
  const interval = setInterval(() => {
    // Where the room is, for a copy, which measures only so far past whoever
    // is watching (direct-stream.ts, LEAD_S) and hears where that is from the
    // ping of the page driving it — which a page coming back may not have
    // started. The room's clock is always there.
    const room = rooms.get(instanceId);
    if (room?.state.ratingKey && room.state.playing) {
      updateDirectStreamPosition(hlsSessionId, interpolatedPosition(room.state));
      updateFfmpegPosition(hlsSessionId, interpolatedPosition(room.state));
    }
    pingPlexTranscode(hlsSessionId)
      .then((alive) => {
        // Plex has discarded this transcode. Nothing will bring it back, so the
        // timer is only generating rejected round trips and misleading warnings
        // — one evening's log had 36 of them across four dead sessions.
        gone = alive ? 0 : gone + 1;
        if (gone < PING_GONE_LIMIT) return;
        logEvent("Sync", "stopping keep-alive for a session Plex has dropped", {
          room: instanceId.substring(0, 8),
          session: hlsSessionId.substring(0, 8),
        });
        stopSessionPing(hlsSessionId);
      })
      .catch(() => {});
  }, 30_000);
  interval.unref();
  sessionPingIntervals.set(hlsSessionId, interval);
}

function stopSessionPing(hlsSessionId: string): void {
  const interval = sessionPingIntervals.get(hlsSessionId);
  if (interval) {
    clearInterval(interval);
    sessionPingIntervals.delete(hlsSessionId);
  }
}

/**
 * The Discord user currently hosting whichever room is streaming `sessionId`,
 * or null when no room is using it.
 *
 * Exists so the transcode-stop endpoint can refuse a teardown from someone who
 * is no longer the host. Handing over the host role and closing the tab in the
 * same breath used to kill the stream for everyone: the outgoing host's tab
 * unmounted while it still believed it owned the session — the demotion message
 * had not arrived yet — and its cleanup DELETEd a transcode the new host had
 * just adopted.
 */
/**
 * Is anyone else still watching this stream?
 *
 * A stream can now have an audience of its own, so "the person who started it is
 * leaving" is no longer a reason to stop it. Someone who forks onto the dub and
 * then closes the player would otherwise take every other viewer of that dub
 * down with them — and so would a host handing over the role and closing the tab,
 * with the new host still on the stream they were both watching.
 */
/**
 * Whether a transcode may be started for `userId`, as `sessionId`, of
 * `ratingKey` — see the master playlist route in routes/plex.ts.
 *
 * The session id is the player's own, made up before it asks, so anybody
 * signed in could have a transcode started under any id they liked, one after
 * another, without being in a room at all. Now only somebody in a room —
 * connected to it, or in the grace a host or a viewer gets while their
 * connection is made again — and only for what that room plays: a stream it
 * already runs, whatever its host starts, and a stream of its title that this
 * person drives.
 */
export function mayStartTranscode(userId: string | null, ratingKey: string, sessionId: string): boolean {
  if (!userId) return false;
  for (const room of rooms.values()) {
    const client = [...room.clients].find((c) => c.userId === userId);
    const hostComingBack = room.hostReconnect?.client.userId === userId;
    if (!client && !hostComingBack && !room.away.has(userId)) continue;
    const s = room.state;
    const variants = [...s.variants.values()];
    if (s.hlsSessionId === sessionId || variants.some((v) => v.hlsSessionId === sessionId)) return true;
    if (client?.isHost || hostComingBack) return true;
    if (ratingKey === s.ratingKey && variants.some((v) => v.ownerUserId === userId)) return true;
  }
  return false;
}

export function sessionHasOtherWatchers(sessionId: string, userId: string | null): boolean {
  for (const room of rooms.values()) {
    for (const v of room.state.variants.values()) {
      if (v.hlsSessionId !== sessionId) continue;
      return membersOf(room, v.key).some((c) => c.userId !== userId);
    }
  }
  return false;
}

/**
 * The streams of `ratingKey` that `userId` drives in their room now. A new
 * one of theirs replaces one of these: a seek to before where a stream began
 * starts it again under a new session (Player.tsx).
 */
export function streamsDrivenBy(userId: string | null, ratingKey: string): string[] {
  if (!userId) return [];
  const found = new Set<string>();
  for (const room of rooms.values()) {
    const s = room.state;
    if (s.ratingKey !== ratingKey) continue;
    for (const v of s.variants.values()) if (v.hlsSessionId && v.ownerUserId === userId) found.add(v.hlsSessionId);
    const host = [...room.clients].some((c) => c.userId === userId && c.isHost) || room.hostReconnect?.client.userId === userId;
    if (host && s.hlsSessionId) found.add(s.hlsSessionId);
  }
  return [...found];
}

/**
 * What a transcode started by this user may use beyond H.264 and AAC — HEVC,
 * AV1, Opus, FLAC: whatever their player decodes, unless the stream they
 * drive is one for people who can't (a twin, which is H.264 and AAC).
 *
 * Their own player, not everybody's in the room. Each stream is for whoever
 * on it can play it, the way somebody listening to other audio has a stream of
 * their own: anyone who can't decode what a stream needs is put on its twin,
 * and anyone who can is put on a copy of their own when the stream they are
 * on was re-encoded only because its driver couldn't take the file as it is —
 * the host as much as anybody (seatOf, sortByCaps). A user in no room gets
 * H.264 and AAC; there is nobody to ask.
 *
 * `ratingKey`: the title it is for. The stream they are on counts only for its
 * own title: until a new one is started the room is still on the last, and an
 * HEVC episode after an H.264 one with AC3 sound was started in H.264 and then
 * again as it is (23 December).
 */
export function mayStart(userId: string, ratingKey?: string): PlayerCaps & { av1Encode: boolean } {
  const may = { ...ALL_CAPS, av1Encode: true };
  let found = false;
  for (const room of rooms.values()) {
    for (const c of room.clients) {
      if (c.userId !== userId) continue;
      found = true;
      const on = ratingKey === undefined || room.state.ratingKey === ratingKey ? c.variantKey : null;
      const twin = on !== null && isH264Twin(on);
      // The twin is H.264 and AAC for anyone: its AAC above stereo only if
      // its driver decodes that (PlayerCaps.surround).
      for (const cap of PLAYER_CAPS) if ((twin && cap !== "surround") || !c.caps[cap]) may[cap] = false;
      if (twin || !c.av1Encode) may.av1Encode = false;
      // Whoever drives it now, it is for screens in SDR, players short of
      // AV1, or of 10 bits.
      const own = on !== null ? ownStreamOf(on) : null;
      if (own === SDR_COPY) may.hdr = false;
      if (own === HEVC_OWN || own === EIGHT_BIT) may.av1 = may.av1Encode = false;
      if (own === EIGHT_BIT) may.tenBit = may.hdr = false;
    }
  }
  return found ? may : { ...NO_CAPS, av1Encode: false };
}

/** Whether a transcode started by this user may be HEVC — see mayStart. */
export function mayStartHevc(userId: string): boolean {
  return mayStart(userId).hevc;
}

/** What a stream needs its players to decode beyond H.264 and AAC. */
function needsOf(v: Variant | undefined): PlayerCap[] {
  return v?.hlsSessionId ? sessionNeeds(v.hlsSessionId) : [];
}

/** What a stream was re-encoded for want of, only because of its driver. */
function withheldOf(v: Variant | undefined): PlayerCap[] {
  return v?.hlsSessionId ? sessionWithheld(v.hlsSessionId) : [];
}

const lacksAny = (client: RoomClient, caps: readonly PlayerCap[]) => caps.some((c) => !client.caps[c]);

/** What a stream needs of its players for its picture, rather than its sound. */
const PICTURE_CAPS: ReadonlySet<PlayerCap> = new Set<PlayerCap>(["hevc", "av1", "vp9", "hi10", "tenBit", "hdr", "uhd"]);

/** For the log: why people on `from` were given another stream. */
function whyMoved(from: Variant): string {
  return isH264Twin(from.key)
    ? `${withheldOf(from).join("+")} withheld for its driver`
    : needsOf(from).join("+") || "its twin is running";
}

const plainKeyOf = (key: string) => {
  const own = isH264Twin(key) ? H264_TWIN : ownStreamOf(key);
  return own ? key.slice(0, -own.length) : key;
};

/**
 * The stream a client goes on when it is put on `key`. For someone who can't
 * decode what a stream needs (HEVC, AV1, Opus, FLAC), its twin — H.264 and
 * AAC. For someone who can, the stream itself — or, when that is a twin made
 * only because whoever brought it up couldn't take the file as it is, and
 * this player can, the stream it is the twin of: a copy, theirs to bring up if
 * nobody has yet. On 14 October jordan hosted from Firefox, which can't
 * decode HEVC, and casey, who can, watched a 12 Mbps re-encode of an HEVC
 * film. A stream not running while its twin is: the twin, unless the twin
 * holds back from this player something it would have in a copy.
 *
 * Someone short only of a screen that shows HDR goes on the SDR copy instead
 * of the twin, which would take from them HEVC and their audio as well: on
 * 29 October Windows HDR switched off mid-film moved its viewer from the HDR
 * copy to an H.264 re-encode the server had tone-mapped, not the labelled
 * HEVC they got starting on a screen in SDR. A stream not running while its
 * SDR copy is: the copy, on the twin's terms — not for a screen that shows HDR.
 *
 * The same for a player that plays HEVC but not AV1 smoothly, or not 10 bits:
 * H.265 of its own (ownStreamFor), not H.264.
 *
 * Only once a stream is known: one not yet running may well come up as what
 * everyone can play, and then everyone shares it.
 *
 * What a twin holds back is its picture, when that was re-encoded for want of
 * something this player has: the sound of a copy is made for whoever brings it
 * up. On 2 November sam hosted Rain Man from Vesktop, short of HEVC and
 * E-AC3, and jordan, short of E-AC3 alone, watched the H.264 re-encode
 * rather than a copy of their own with the sound made AAC, as theirs had been
 * a minute before. Held back only sound, the twin holds it back from a player
 * that decodes it, as before.
 */
function seatOf(room: Room, client: RoomClient, key: string): string {
  const plain = plainKeyOf(key);
  const twinKey = plain + H264_TWIN;
  const twin = room.state.variants.get(twinKey);
  const holdsBack = (s: Variant | undefined) => {
    const withheld = withheldOf(s);
    const picture = withheld.filter((c) => PICTURE_CAPS.has(c));
    return withheld.length > 0 && !lacksAny(client, picture.length > 0 ? picture : withheld);
  };
  /** The twin — or, for a player with no AAC above stereo when the twin's
   *  sound is that, a stream of its own made for it, sound and all. */
  const twinFor = () => (!client.caps.surround && needsOf(twin).includes("surround") ? plain + SOUND_OWN : twinKey);
  if (key === twinKey) return holdsBack(twin) ? plain : twinFor();
  /** Short of `lacked` on the stream at `from`: one of their own, or the twin. */
  const elsewhere = (from: string, lacked: PlayerCap[]) => {
    const own = ownStreamFor(client, lacked);
    return own && plain + own !== from ? seatOf(room, client, plain + own) : twinFor();
  };
  const v = room.state.variants.get(key);
  if (key !== plain) {
    const lacked = needsOf(v).filter((c) => !client.caps[c]);
    return lacked.length === 0 ? key : elsewhere(key, lacked);
  }
  if (v?.hlsSessionId) {
    const lacked = needsOf(v).filter((c) => !client.caps[c]);
    return lacked.length === 0 ? key : elsewhere(key, lacked);
  }
  for (const own of OWN_STREAMS) {
    const s = room.state.variants.get(plain + own);
    if (s?.hlsSessionId && !lacksAny(client, needsOf(s)) && !holdsBack(s)) return plain + own;
  }
  return twin?.hlsSessionId && !holdsBack(twin) ? twinFor() : key;
}

/**
 * Whether a stream's needs leave it one any player takes, as the twin is:
 * AAC above stereo counts as nothing here — every player but Android's
 * decodes it, and those have a stream of their own (seatOf).
 */
const nothingSpecial = (needs: readonly PlayerCap[]) => needs.every((c) => c === "surround");

/** Give a stream another key, everyone on it and waiting to come back to it with it. */
function rekeyVariant(room: Room, v: Variant, key: string): void {
  const old = v.key;
  room.state.variants.delete(old);
  v.key = key;
  room.state.variants.set(key, v);
  for (const c of room.clients) if (c.variantKey === old) c.variantKey = key;
  for (const a of room.away.values()) if (a.variantKey === old) a.variantKey = key;
  if (room.state.hostVariantKey === old) room.state.hostVariantKey = key;
}

/** The room's stream is the host's, wherever the host goes. */
function followHost(room: Room, v: Variant): void {
  room.state.hostVariantKey = v.key;
  if (v.hlsSessionId) {
    room.state.hlsSessionId = v.hlsSessionId;
    room.state.sessionOffset = v.sessionOffset;
  }
}

/**
 * Now that `v` has a transcode: everyone on it who would be better on another
 * stream by what their player decodes goes there (seatOf) — each told the
 * stream they are on now, the first of them to bring it up, or following it
 * if somebody already has. Everyone else stays and hears nothing.
 *
 * A stream made H.264 and AAC only because its driver couldn't take the file
 * as it is takes its twin's key first, leaving the plain one for a copy. On 14 October jordan
 * joined a room playing a copy of an HEVC film and the whole room went over to
 * a 12 Mbps re-encode for them; later the same evening, jordan hosting from
 * Firefox, everybody else watched one.
 */
function sortByCaps(room: Room, roomId: string, v: Variant): void {
  const withheld = withheldOf(v);
  const plain = !isH264Twin(v.key) && !ownStreamOf(v.key);
  if (plain && withheld.length > 0 && nothingSpecial(needsOf(v)) && !room.state.variants.has(v.key + H264_TWIN)) {
    rekeyVariant(room, v, v.key + H264_TWIN);
  } else if (plain && needsOf(v).includes("hevc") && withheld.some((c) => c !== "hdr" && OWN_HEVC_FOR.has(c))) {
    // HEVC only because its driver is short of AV1, VP9, 10 bits or 4K: the same.
    const own = withheld.includes("tenBit") ? EIGHT_BIT : HEVC_OWN;
    if (!room.state.variants.has(v.key + own)) rekeyVariant(room, v, v.key + own);
  }
  const movers = membersOf(room, v.key).filter((c) => seatOf(room, c, v.key) !== v.key);
  if (movers.length === 0) return;
  // Before they go: a stream left by its last player is gone below, and what
  // it needed with it, and the log said "its twin is running" of a host moved
  // off HDR (29 October).
  const why = whyMoved(v);
  for (const c of movers) {
    const to = assignVariant(room, c, v.audioStreamId, v.subtitleStreamId, v.quality, false);
    if (c.isHost) followHost(room, to);
  }
  settleLeftStream(room, v.key);
  const to = new Set<string>();
  for (const c of movers) {
    const t = room.state.variants.get(c.variantKey!)!;
    to.add(t.key);
    sendTo(c.ws, variantMessage(t, t.ownerUserId === c.userId, room.state.ratingKey, c.subtitleStreamId));
  }
  logEvent("Sync", "a stream of their own, by what each can play", {
    room: roomId.substring(0, 8),
    from: v.key,
    to: [...to].join(","),
    who: movers.map((c) => c.username ?? c.userId).join(","),
    why,
  });
}

/**
 * What a player may say it plays again after saying it couldn't: what it
 * found it couldn't decode, or couldn't keep up with, and remembered (the
 * client's lib/codecMarks) until the mark lapsed or was cleared — by the
 * viewer in Settings, or for every device by the admin
 * (clearEveryDevicesCodecMarks). Not "hdr": that is the screen's, said when
 * it changes, and coming back to HDR takes a rejoin.
 */
const GIVEN_BACK: ReadonlySet<PlayerCap> = new Set<PlayerCap>(["hevc", "av1", "opus", "flac", "ac3", "eac3", "tenBit", "uhd", "hi10", "vp9", "surround"]);

/**
 * A player that plays more than it did: onto the stream it would be on had it
 * joined so (seatOf from the stream's plain key) — off an 8-bit re-encode of
 * its own, back to the copy everyone else is on. Nothing moves when it is
 * where it would be anyway.
 */
function reseatByCaps(room: Room, roomId: string, client: RoomClient): void {
  const on = client.variantKey ? room.state.variants.get(client.variantKey) : undefined;
  if (!on || !room.state.ratingKey) return;
  const best = seatOf(room, client, plainKeyOf(on.key));
  if (best === on.key) return;
  const to = assignVariant(room, client, on.audioStreamId, on.subtitleStreamId, on.quality);
  if (to.key === on.key) return;
  if (client.isHost) followHost(room, to);
  sendTo(client.ws, variantMessage(to, to.ownerUserId === client.userId, room.state.ratingKey, client.subtitleStreamId));
  logEvent("Sync", "a stream of their own, by what each can play", {
    room: roomId.substring(0, 8), from: on.key, to: to.key, who: client.username ?? client.userId, why: "plays more again",
  });
}

/**
 * The admin cleared every device's codec marks (services/codec-marks.ts):
 * each player connected hears it now, and the rest on joining. Each tells
 * the room what it plays again, and goes back to the stream it can play.
 */
export function clearEveryDevicesCodecMarks(at: number): number {
  let told = 0;
  for (const room of rooms.values()) {
    for (const c of room.clients) {
      sendTo(c.ws, { type: "codec-marks-reset", at });
      told++;
    }
  }
  logEvent("Sync", "every device's codec marks cleared", { at: new Date(at).toISOString(), told });
  return told;
}

/** A room as the admin page shows it (admin/data.ts): plain data, nothing live. */
export interface AdminRoom {
  id: string;
  ratingKey: string | null;
  title: string | null;
  playing: boolean;
  positionS: number;
  waiting: boolean;
  /** While it waits: what for, and the host's track change behind it ("audio", "subtitle", "quality", "reload"). */
  waitingWhy: string | null;
  switching: string | null;
  hostWaiting: boolean;
  /** Seconds since the last play, pause or seek. */
  stateAgeS: number;
  /** Seconds since the host's last heartbeat; null before the first. */
  hostHeartbeatAgeS: number | null;
  hostVariantKey: string | null;
  hostSubtitleId: number;
  coHostIds: string[];
  /** The latest change of host or co-host and how it came about. */
  roleWhy: RoleWhy | null;
  queue: Array<{ ratingKey: string; title: string; type: string }>;
  /** Nobody is in it now, and it is kept for them to come back to. */
  held: boolean;
  /** Who a held room is kept for; null once anybody is back in it. */
  heldFor: { hostUserId: string; guildId: string | null; channelId: string | null } | null;
  clients: Array<{
    userId: string;
    username: string | null;
    role: "host" | "co-host" | "viewer";
    connected: boolean;
    watching: boolean;
    away: boolean;
    loading: boolean;
    joinedAt: number;
    variantKey: string | null;
    subtitleStreamId: number;
    quality: number;
    caps: PlayerCap[];
    av1Encode: boolean;
    /** Its browser's user agent: which Discord app, or browser, on which system. */
    device: string | null;
    /** The Cloudflare location its segments come through, as it last said (RoomClient.hand): "YYZ". */
    colo?: string | null;
  }>;
  /** Viewers who left a stream of their own a moment ago, kept for them. */
  away: Array<{ userId: string; ratingKey: string | null; variantKey: string; quality: number }>;
  variants: Array<{
    key: string;
    audioStreamId: number;
    subtitleStreamId: number;
    quality: number;
    hlsSessionId: string | null;
    sessionOffset: number;
    ownerUserId: string | null;
    /** Seconds nobody has watched it; null while somebody does. */
    idleS: number | null;
  }>;
}

/** Every room, for the admin page. */
export function adminRooms(now = Date.now()): AdminRoom[] {
  const tick = performance.now();
  return [...rooms].map(([id, room]) => {
    const s = room.state;
    // room.heldFor stays on the room after its host is back: the page said
    // "empty and held for its host" over a film two people were watching.
    const held = room.emptyHold !== undefined && room.clients.size === 0;
    return {
      id,
      ratingKey: s.ratingKey,
      title: s.title,
      playing: s.playing,
      positionS: interpolatedPosition(s),
      waiting: s.waiting,
      waitingWhy: s.waiting ? s.waitingWhy : null,
      switching: s.waiting ? s.hostSwitching : null,
      hostWaiting: s.hostWaiting,
      stateAgeS: Math.max(0, tick - s.transportChangedAt) / 1000,
      hostHeartbeatAgeS: s.hostHeartbeatAt === null ? null : Math.max(0, tick - s.hostHeartbeatAt) / 1000,
      hostVariantKey: s.hostVariantKey,
      hostSubtitleId: s.hostSubtitleId,
      coHostIds: [...room.coHostIds],
      roleWhy: room.roleWhy ?? null,
      queue: s.queue.map((q) => ({ ratingKey: q.ratingKey, title: q.title, type: q.type })),
      held,
      heldFor: held ? room.heldFor ?? null : null,
      clients: [...room.clients].map((c) => ({
        userId: c.userId,
        username: c.username,
        role: c.isHost ? "host" : c.isCoHost ? "co-host" : "viewer",
        connected: c.ws.readyState === WebSocket.OPEN,
        watching: c.isWatching,
        away: c.activityAway === true,
        loading: c.loading === true,
        joinedAt: c.joinedAt,
        variantKey: c.variantKey,
        subtitleStreamId: c.subtitleStreamId,
        quality: c.quality,
        caps: PLAYER_CAPS.filter((cap) => c.caps[cap]),
        av1Encode: c.av1Encode,
        device: c.device,
        colo: c.hand?.colo ?? null,
      })),
      away: [...room.away].map(([userId, a]) => ({
        userId, ratingKey: a.ratingKey, variantKey: a.variantKey, quality: a.quality,
      })),
      variants: [...s.variants.values()].map((v) => ({
        key: v.key,
        audioStreamId: v.audioStreamId,
        subtitleStreamId: v.subtitleStreamId,
        quality: v.quality,
        hlsSessionId: v.hlsSessionId,
        sessionOffset: v.sessionOffset,
        ownerUserId: v.ownerUserId,
        idleS: v.idleSince === null ? null : Math.max(0, now - v.idleSince) / 1000,
      })),
    };
  });
}

/**
 * Where the room playing this stream of this title is now; null when none is.
 * For a stream asked for with no place, that isn't running any more.
 */
export function roomPositionForSession(sessionId: string, ratingKey: string): number | null {
  for (const room of rooms.values()) {
    const s = room.state;
    if (s.ratingKey !== ratingKey) continue;
    if (s.hlsSessionId === sessionId || [...s.variants.values()].some((v) => v.hlsSessionId === sessionId)) {
      return interpolatedPosition(s);
    }
  }
  return null;
}

/** Whether any room has this stream: the host's, or anybody's of their own. */
export function roomHasStream(sessionId: string): boolean {
  for (const { state: s } of rooms.values()) {
    if (s.hlsSessionId === sessionId || [...s.variants.values()].some((v) => v.hlsSessionId === sessionId)) return true;
  }
  return false;
}

export function sessionHostUserId(sessionId: string): string | null {
  for (const room of rooms.values()) {
    // Whoever drives this particular stream. With one transcode per set of
    // tracks, "the host" is no longer the answer: a viewer watching in another
    // language owns their own stream and is the only client entitled to tear it
    // down — while having no claim at all on the host's.
    for (const v of room.state.variants.values()) {
      if (v.hlsSessionId === sessionId) return v.ownerUserId;
    }
    if (room.state.hlsSessionId !== sessionId) continue;
    for (const c of room.clients) if (c.isHost) return c.userId;
    return null;
  }
  return null;
}

let wss: WebSocketServer | null = null;
let cleanupInterval: ReturnType<typeof setInterval> | null = null;

function getOrCreateRoom(instanceId: string): Room {
  let room = rooms.get(instanceId);
  if (!room) {
    room = {
      clients: new Set(),
      hostReconnect: undefined,
      state: {
        ratingKey: null,
        title: null,
        subtitles: false,
        playing: false,
        position: 0,
        positionConfirmed: false,
        hostWaiting: false,
        waiting: false,
        waitingWhy: null,
        gatherSeq: 0,
        gatherOpen: false,
        gatherAnnounced: 0,
        hostSwitching: null,
        hostSwitchingAnnounced: null,
        seekHold: null,
        updatedAt: Date.now(),
        transportRevision: 0,
        transportChangedAt: performance.now(),
        hostHeartbeatAt: null,
        awaitingHostTransport: false,
        hlsSessionId: null,
        sessionOffset: 0,
        browseContext: null,
        queue: [],
        variants: new Map(),
        hostVariantKey: null,
        hostSubtitleId: 0,
      },
      coHostIds: new Set(),
      cast: null,
      lastForcedPersistAt: 0,
      members: new Set(),
      away: new Map(),
      hostRequests: newHostRequests(),
      cacheTrials: new Map(),
    };
    rooms.set(instanceId, room);
  }
  return room;
}

/**
 * Write to one socket, swallowing a failure.
 *
 * readyState is checked first, but it can change between that check and the
 * write — the peer closing mid-loop is ordinary. An unhandled throw here
 * escapes the ws emitter as an uncaughtException, and the logger deliberately
 * rethrows those, so one dead socket would end the process and every watch
 * party on it.
 */
function safeSend(ws: WebSocket, data: string): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(data);
  } catch {
    // The socket died underneath us; its close handler does the cleanup.
  }
}

function broadcast(room: Room, sender: WebSocket, msg: object): void {
  const data = JSON.stringify(msg);
  for (const client of room.clients) {
    if (client.ws !== sender) safeSend(client.ws, data);
  }
}

/** Send to every client in the room, including the one that triggered it. */
function sendToAll(room: Room, msg: object): void {
  const data = JSON.stringify(msg);
  for (const client of room.clients) safeSend(client.ws, data);
}

function participantsOf(room: Room) {
  return [...room.clients].map((c) => ({
    userId: c.userId,
    username: c.username,
    isHost: c.isHost,
    isCoHost: c.isCoHost,
  }));
}

/** Push the roster to everyone — call after any membership or role change. */
function broadcastParticipants(room: Room): void {
  sendToAll(room, { type: "participants", participants: participantsOf(room) });
  sendHostRequests(room);
}

/**
 * Hand the host role from `from` to `target`: by the host (promote-host), or
 * by a request for it (services/hostRequests). `why` is for the log.
 */
function transferHost(room: Room, roomId: string, from: RoomClient, target: RoomClient, why: string): void {
  // Bank the outgoing host's position before the roles swap. Their
  // close handler won't do it — by then `isHost` is false, so the
  // branch that persists progress is skipped and the watch they were
  // in the middle of would resume from wherever they last happened to
  // be written, or not at all.
  persistProgress(room, undefined, "always");

  // Hand over. The outgoing host keeps transport control as a co-host:
  // passing the role is usually "you drive for a bit", not "I am done
  // here", and dropping straight to a plain viewer took the pause button
  // off the person who had been running the room a second earlier. The
  // new host can still remove it from the people panel like any other
  // grant.
  noteRole(room, why as RoleWhy["why"], from, target, why === "request not answered" && from.activityAway === true);
  from.isHost = false;
  from.isCoHost = true;
  room.coHostIds.add(from.userId);
  target.isHost = true;
  target.isCoHost = false;
  room.standIn = undefined;
  // Host outranks co-host, so the grant is spent rather than remembered
  // — otherwise handing the role back would silently restore it.
  room.coHostIds.delete(target.userId);
  // The new host's picture is its own, and its heartbeat says.
  setHostWaiting(room, roomId, false, "new host");

  // "The host's stream" follows the host. Without this the room went on
  // treating the *previous* host's stream as the one a host track change
  // carries to, so the new host's next change reached straight into an
  // audience they had nothing to do with — while leaving the people
  // actually watching with them untouched.
  let transferredVariant: Variant | null = null;
  if (target.variantKey) {
    room.state.hostVariantKey = target.variantKey;
    const hv = room.state.variants.get(target.variantKey);
    if (hv) {
      // Hosting and driving the host stream have to move together.
      // Leaving the old driver here produced an impossible client
      // state after a manual handoff: `isHost=true` but
      // `variant.isOwner=false`. The promoted host could change its
      // local item with Next, but only a stream owner creates and
      // announces the new transcode, so the room stayed on the old
      // episode while their UI walked through later ones. Its track
      // ids consequently belonged to another episode too, leaving no
      // audio or subtitle row selected in the switcher.
      hv.ownerUserId = target.userId;
      transferredVariant = hv;
      room.state.hostSubtitleId = target.subtitleStreamId;
      room.state.subtitles = target.subtitleStreamId !== 0;
      if (hv.hlsSessionId) {
        room.state.hlsSessionId = hv.hlsSessionId;
        room.state.sessionOffset = hv.sessionOffset;
      }
    }
  }

  const instance = instanceHosts.get(roomId);
  if (instance) instance.hostUserId = target.userId;
  updateInstanceHost(roomId, target.userId);

  // Handover is a prime suspect for a stream dying: the promoted client
  // adopts a transcode it didn't start, and its idea of the position
  // comes from room state rather than its own playhead.
  logEvent("Sync", "host transferred", {
    room: roomId.substring(0, 8),
    from: from.username ?? from.userId,
    why,
    to: target.username ?? target.userId,
    roomPosS: room.state.position,
    session: room.state.hlsSessionId?.substring(0, 8) ?? "none",
  });

  sendTo(target.ws, { type: "host-promoted", hostUsername: target.username });
  for (const c of room.clients) {
    if (c !== target) sendTo(c.ws, { type: "host-changed", hostUsername: target.username });
  }
  // Tell every watcher who drives this still-running stream now. The
  // new host adopts it in place; the old driver stops acting as owner.
  if (transferredVariant) announceVariant(room, transferredVariant);
  broadcastParticipants(room);
}

/**
 * Each player's view of asking for the host role (services/hostRequests). A
 * request whose asker has gone, or whose host is no longer the host, ends here.
 */
function sendHostRequests(room: Room): void {
  const hr = room.hostRequests;
  const host = [...room.clients].find((c) => c.isHost) ?? null;
  const a = hr.active;
  if (a && (!hostRequestsOn() || !host || host.userId !== a.hostId || ![...room.clients].some((c) => c.userId === a.requesterId))) {
    dropRequest(hr);
    clearTimeout(room.hostRequestTimer);
    logEvent("Sync", hostRequestsOn() ? "a request for the host role ended: who asked left, or the role moved" : "a request for the host role ended: they were turned off", { requester: a.requesterName ?? a.requesterId });
    const roomId = [...rooms].find(([, r]) => r === room)?.[0];
    if (roomId) {
      adminHooks.hostRequest({ at: Date.now(), roomId, outcome: "ended", userId: a.requesterId, username: a.requesterName ?? null,
        hostId: a.hostId, hostName: [...room.clients].find((c) => c.userId === a.hostId)?.username ?? null,
        why: !hostRequestsOn() ? "turned off" : [...room.clients].some((c) => c.userId === a.requesterId) ? "host changed" : "asker left" });
    }
  }
  const now = Date.now();
  for (const c of room.clients) {
    sendTo(c.ws, viewFor(hr, c.userId, { isHost: c.isHost, hasHost: !!host, now }));
  }
}

/** The countdown on a request for the host role, to its end. */
function timeHostRequest(room: Room, roomId: string): void {
  clearTimeout(room.hostRequestTimer);
  const a = room.hostRequests.active;
  if (!a) return;
  room.hostRequestTimer = setTimeout(() => {
    const now = Date.now();
    const hr = room.hostRequests;
    if (hr.active !== a) return;
    if (now < a.endsAt) { timeHostRequest(room, roomId); return; }
    const host = [...room.clients].find((c) => c.isHost && c.userId === a.hostId);
    const asker = [...room.clients].find((c) => c.userId === a.requesterId);
    if (!host || !asker) { sendHostRequests(room); return; }
    logEvent("Sync", "the host didn't answer a request for the role: passing it on", {
      room: roomId.substring(0, 8), from: host.username ?? host.userId, to: asker.username ?? asker.userId,
      away: !!host.activityAway,
    });
    handedOver(hr, now, host.userId);
    transferHost(room, roomId, host, asker, "request not answered");
  }, Math.max(0, a.endsAt - Date.now()) + 50);
}

function sendTo(ws: WebSocket, msg: object): void {
  safeSend(ws, JSON.stringify(msg));
}

/**
 * Tell each client whether anybody else in the room is short of picture, when
 * that changes for them. A player well ahead eases off the bot while somebody
 * is (Player's easingOffRef): every player's downloads come out of the bot's
 * one upload, and on 13 October everybody joining or coming back from a
 * pop-out had a third to half of it, beside a player filling its buffer two
 * minutes ahead at full speed.
 */
/** How long a player's word on how far it has a stream counts for trailing it (trailFor). */
const TRAIL_FRESH_MS = 6_000;
/** How long two locations are tried together to find out whether they share, before they are left alone (cache-links.ts). */
const TRIAL_MS = 60_000;

/**
 * Whether a player may leave a segment to another to fetch first, at a
 * location nobody knows yet to share Discord's cache with its own or not. It
 * is tried, for a minute at most and never by the host, whose stops are
 * everybody's: the one behind waits only with plenty in hand, and what the
 * cache answers it says which it is.
 */
function mayTry(room: Room, c: RoomClient, from: string, to: string, now: number): boolean {
  if (c.isHost) return false;
  const key = [from, to].sort().join(" ");
  const since = room.cacheTrials.get(key) ?? now;
  room.cacheTrials.set(key, since);
  return now - since < TRIAL_MS;
}

/**
 * For a player on a stream another player who shares Discord's cache with it
 * (cache-links.ts) has further on: the last segment that one has whole. Whatever
 * the first of them fetches from the bot the others get from the cache — a
 * HIT, at the location's speed, nothing out of the bot's upload. On 12
 * December the host and a viewer behind one location had 74% of their parts
 * from the cache; on 21 December two viewers in Montreal and Toronto, not
 * then known to share, still had 46% each. Level, the host leads, or else the one
 * with the lower id: two fetching side by side would each have every part
 * from the bot. A
 * faster one behind a slower one isn't held to its pace — the player waits
 * a few seconds at most for a segment (Player's TRAIL_WAIT_MS), then fetches
 * it itself and leads from there. Null for the one in front, or with nobody
 * beside it.
 */
function trailFor(room: Room, c: RoomClient, now: number): { session: string; upTo: number } | null {
  const h = c.hand;
  if (!h?.colo || !h.session || h.sn === null || now - h.at > TRAIL_FRESH_MS) return null;
  let upTo: number | null = null;
  // Beside somebody known to share, one only tried says nothing: what that one
  // has may not be in this one's cache.
  let tried: number | null = null;
  for (const o of room.clients) {
    const oh = o.hand;
    if (o === c || !oh || oh.session !== h.session || !oh.colo || oh.sn === null || now - oh.at > TRAIL_FRESH_MS) continue;
    const shares = sharesCache(oh.colo, h.colo, now);
    if (shares === "no" || (shares === "unknown" && !mayTry(room, c, oh.colo, h.colo, now))) continue;
    const level = oh.sn === h.sn && !c.isHost && (o.isHost || o.userId < c.userId);
    if (oh.sn <= h.sn && !level) continue;
    if (shares === "yes") upTo = Math.max(upTo ?? oh.sn, oh.sn);
    else tried = Math.max(tried ?? oh.sn, oh.sn);
  }
  upTo ??= tried;
  return upTo === null ? null : { session: h.session, upTo };
}

/**
 * What each player is told of the others, for sharing the bot's one upload
 * (the client's Player, easingOffRef): whether anybody else is short of
 * picture, whether that is the host — whose stops are everybody's, so the
 * others give way to it sooner — and, beside another player on its stream
 * who shares Discord's cache with it, how far that one has it (trailFor). Each told
 * only when that changes. `value` is what older players read.
 */
function tellLoading(room: Room): void {
  const now = Date.now();
  for (const c of room.clients) {
    const others = [...room.clients].some((o) => o !== c && o.loading === true);
    const host = [...room.clients].some((o) => o !== c && o.isHost && o.loading === true);
    const trail = trailFor(room, c, now);
    const least = leastInHandBesides(room, c, now);
    const told = JSON.stringify([others, host, trail, least]);
    const was = c.toldOthersLoading ?? JSON.stringify([false, false, null, null]);
    if (told === was) continue;
    const trailedBefore = (JSON.parse(was) as unknown[])[2] !== null;
    if (trailedBefore !== (trail !== null)) {
      logEvent("Sync", trail ? "fetching after a player who shares Discord's cache with it" : "fetching for itself again", {
        user: c.userId, colo: c.hand?.colo, ...(trail ? { upTo: trail.upTo } : {}),
      });
    }
    c.toldOthersLoading = told;
    sendTo(c.ws, { type: "others-loading", value: others, host, trail, least });
  }
}

/**
 * The segments a player has had since it last said: [number, location, how
 * long ago it asked and it was in, ms, bytes, those from Discord's cache].
 * Which locations share is learnt from them (cache-links.ts), and what the
 * cache did for the room counted (admin/recorder.ts CacheUse).
 */
function heardFetches(room: Room, roomId: string, client: RoomClient, session: string, got: unknown[]): void {
  const now = Date.now();
  for (const g of got.slice(0, 60)) {
    if (!Array.isArray(g) || g.length !== 6) continue;
    const [sn, colo, askedAgo, inAgo, bytes, hit] = g as unknown[];
    if (typeof colo !== "string" || !/^[A-Z]{3}$/.test(colo)) continue;
    if (![sn, askedAgo, inAgo, bytes, hit].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) continue;
    const [n, from, till, all, hitBytes] = [sn, askedAgo, inAgo, bytes, hit] as number[];
    if (!Number.isInteger(n) || from! < till! || all! > 1e9 || hitBytes! > all!) continue;
    noteSegmentFetch(session, n!, { userId: client.userId, colo, from: now - from!, till: now - till!, bytes: all!, hitBytes: hitBytes! }, now);
    if (adminHooks.on) {
      adminHooks.fetched({ roomId, userId: client.userId, variantKey: client.variantKey ?? "", session, sn: n!, colo, bytes: all!, hitBytes: hitBytes! });
    }
  }
}

/** How long a player's word on how much it has in hand counts for the others' share (leastInHandBesides). */
const IN_HAND_FRESH_MS = 6_000;

/**
 * The least picture in hand, in whole seconds, of every other player watching
 * — fresh, and not away — or null with none: each player fetches only so far
 * past it (the client's Player, evenShareCap), so that the bot's one upload
 * goes to whoever has least, wherever in the world it is. Fetching as fast as
 * each could, the nearest filled and the furthest didn't: on 17 December a
 * far host held 2 to 11 s, through two stops of the room, beside a viewer
 * with 16 to 20 fetching on.
 */
function leastInHandBesides(room: Room, c: RoomClient, now: number): number | null {
  let least: number | null = null;
  for (const o of room.clients) {
    const inHandS = o.hand?.inHandS;
    if (o === c || !o.isWatching || o.activityAway || typeof inHandS !== "number" || now - (o.hand?.at ?? 0) > IN_HAND_FRESH_MS) continue;
    least = Math.min(least ?? Infinity, Math.floor(inHandS));
  }
  return least;
}

/** Everyone currently watching one stream. */
function membersOf(room: Room, key: string): RoomClient[] {
  return [...room.clients].filter((c) => c.variantKey === key);
}

/** What a client needs to play a stream: which one, and whether they drive it. */
/**
 * A stream assignment, stamped with the title it is for.
 *
 * The title matters because a client is told about the item and about the
 * stream in two separate messages, and they do not always land in the same
 * frame. Without it, anything reacting to "I have been moved to a new title"
 * could read the assignment left over from the previous one and take it for the
 * new one's.
 */
function variantMessage(
  v: Variant,
  isOwner: boolean,
  ratingKey: string | null,
  /** The subtitle the receiver sees — see RoomClient.subtitleStreamId. */
  subtitleStreamId: number,
) {
  return {
    type: "variant",
    ratingKey,
    variantKey: v.key,
    audioStreamId: v.audioStreamId,
    subtitleStreamId,
    // What the stream itself burns in. A client draws its subtitle only when it
    // isn't this one, so nobody ever sees a line twice.
    burnedSubtitleId: v.subtitleStreamId,
    quality: v.quality,
    hlsSessionId: v.hlsSessionId,
    sessionOffset: v.sessionOffset,
    isOwner,
  };
}

/** Tell each member of a stream what it is now — including who drives it. */
function announceVariant(room: Room, v: Variant): void {
  for (const c of membersOf(room, v.key)) {
    sendTo(c.ws, variantMessage(v, c.userId === v.ownerUserId, room.state.ratingKey, c.subtitleStreamId));
  }
}

/**
 * Make sure a stream has someone driving it, who can.
 *
 * Only a player that is open restarts a stream, for a skip past what it has:
 * one whose driver was in the library stayed as it was, and everybody else on
 * it waited for a place that never came. And the host's stream is the host's
 * to drive while they watch it, as when the role is handed over (transferHost):
 * back from a pop-out they were host again with a viewer still driving, and a
 * restart of the server, which the one who is both carries the room over,
 * ended the party. But not before they have caught up (drivesRoom): a driver
 * whose picture runs dry on the way has the room wait for it at its last one,
 * as on 16 December, when a viewer stood 25.7 s for that. Otherwise it stays whose it is, or goes to whoever has been
 * in the room longest — the same tie-break succession uses, and for the same
 * reason: it has to be predictable rather than whatever the Set happens to yield.
 */
function ensureVariantOwner(room: Room, v: Variant): void {
  const members = membersOf(room, v.key);
  const watching = members.filter((c) => c.isWatching);
  const host = v.key === room.state.hostVariantKey ? watching.find((c) => c.isHost && c.drivesRoom) : undefined;
  const from = watching.length ? watching : members;
  if (!host && v.ownerUserId && from.some((c) => c.userId === v.ownerUserId)) return;
  let next = host ?? null;
  if (!next) for (const c of from) if (!next || c.joinedAt < next.joinedAt) next = c;
  v.ownerUserId = next?.userId ?? null;
}

/** The same as somebody opens or leaves the player, told to everybody on it when it changes hands. */
function settleDriver(room: Room, roomId: string, key: string): void {
  const v = room.state.variants.get(key);
  if (!v) return;
  const before = v.ownerUserId;
  ensureVariantOwner(room, v);
  if (v.ownerUserId === before) return;
  logEvent("Sync", "a stream's driver changed", {
    room: roomId.substring(0, 8), variant: key, from: before ?? "none", to: v.ownerUserId ?? "none",
  });
  announceVariant(room, v);
}

/**
 * End a stream's transcode and keep the stream itself, for the people still on
 * it: they are out of the player, and whoever drives it starts it again when
 * they come back. Forgotten altogether, with nothing said to them, they came
 * back to a stream that no longer was, and to "Stream lost" at every try.
 */
function restVariant(room: Room, v: Variant): void {
  const session = v.hlsSessionId;
  if (!session) return;
  v.hlsSessionId = null;
  stopSessionPing(session);
  releaseSession(session);
  killPlexTranscode(session).catch(() => {});
  if (room.state.hlsSessionId === session) room.state.hlsSessionId = null;
  announceVariant(room, v);
}

/** Tear a stream down: stop pinging it, stop protecting it, kill the transcode. */
function destroyVariant(room: Room, key: string): void {
  const v = room.state.variants.get(key);
  if (!v) return;
  room.state.variants.delete(key);
  if (room.state.hostVariantKey === key) room.state.hostVariantKey = null;
  if (!v.hlsSessionId) return;
  stopSessionPing(v.hlsSessionId);
  releaseSession(v.hlsSessionId);
  killPlexTranscode(v.hlsSessionId).catch(() => {});
}

function destroyAllVariants(room: Room): void {
  for (const key of [...room.state.variants.keys()]) destroyVariant(room, key);
  room.state.hostVariantKey = null;
}

/** Adopt a session as a stream's live transcode, replacing any previous one. */
function attachSession(room: Room, v: Variant, sessionId: string, offset: number, instanceId: string): void {
  const previous = v.hlsSessionId;
  if (previous && previous !== sessionId) {
    stopSessionPing(previous);
    releaseSession(previous);
    killPlexTranscode(previous).catch(() => {});
  }
  v.hlsSessionId = sessionId;
  v.sessionOffset = offset;
  protectSession(sessionId);
  startSessionPing(instanceId, sessionId);
  if (v.key === room.state.hostVariantKey) {
    // The room's own session stays the host's, so a fresh joiner and anything
    // that only knows about "the room's stream" still get the right answer.
    room.state.hlsSessionId = sessionId;
    room.state.sessionOffset = offset;
  }
}

/**
 * Put a client on a set of tracks, joining the stream that already serves them
 * or creating one if nobody has it.
 *
 * Joining rather than starting is the whole point of keying streams by their
 * tracks: a second person choosing the dub watches the first person's transcode
 * instead of asking Plex for an identical one.
 */
function assignVariant(
  room: Room,
  client: RoomClient,
  audioStreamId: number,
  subtitleStreamId: number,
  quality: number,
  /** Settle the stream the client left now. False when several are moving at
   *  once — see settleLeftStream. */
  settleLeft = true,
): Variant {
  const key = seatOf(room, client, variantKeyOf(audioStreamId, subtitleStreamId, quality));
  const previousKey = client.variantKey;
  let v = room.state.variants.get(key);
  if (!v) {
    v = {
      key,
      audioStreamId,
      subtitleStreamId,
      quality,
      hlsSessionId: null,
      // A fork inherits the room's clock and nothing else: the new transcode
      // starts where playback is, not where the stream it forked from began.
      sessionOffset: room.state.position,
      ownerUserId: client.userId,
      idleSince: null,
    };
    room.state.variants.set(key, v);
  }
  client.variantKey = key;
  ensureVariantOwner(room, v);

  if (settleLeft && previousKey && previousKey !== key) settleLeftStream(room, previousKey);
  return v;
}

/**
 * A stream somebody has just left: torn down if that was everybody, otherwise
 * handed to a new driver if it was the driver who left.
 *
 * When several people move together — a host taking their audience to new
 * tracks — this waits until all of them have: settled after the first, the
 * stream they are all leaving still had the others on it, and one of them was
 * told it now drove a stream it was about to be moved off.
 */
function settleLeftStream(room: Room, key: string): void {
  const old = room.state.variants.get(key);
  if (!old) return;
  if (membersOf(room, key).length === 0) {
    destroyVariant(room, key);
    return;
  }
  // The leaver may have been the one driving it. Only worth telling the
  // people still on it when that is what happened — their stream is
  // otherwise exactly as it was, and a re-announcement of it reads on the
  // client as a reason to rebuild.
  const before = old.ownerUserId;
  ensureVariantOwner(room, old);
  if (old.ownerUserId !== before) announceVariant(room, old);
}

/**
 * What a viewer chose for themselves, if anything: a stream other than the
 * host's, or the host's with a subtitle of their own drawn over it. Null for
 * the host, for somebody not on a stream, and for somebody simply following
 * the host — who, coming back, follows the host as it is by then.
 */
/**
 * Each player's quality as it last said (the client's lib/quality sitting), by
 * account and browser, handed back to the next page that account opens in that
 * browser: Firefox keeps nothing for the Activity between pages, and on
 * 4 November (run 29, C again) casey's 8 Mbps was gone after each pop-out,
 * the page opening at Original. Kept as sent, and read by the page by its own
 * rules — how long a sitting lasts, and which titles it is for. Held in memory
 * only, the most recent SITTINGS_MAX.
 */
const sittings = new Map<string, unknown>();
const SITTINGS_MAX = 500;
/** The key a sitting is kept under: the account, and the browser it is in. */
export function sittingKeyOf(userId: string, device: unknown): string | null {
  return userId && typeof device === "string" && device.length > 0 ? `${userId}|${device.slice(0, 200)}` : null;
}
/** Keep `value`, a sitting as a page sent it, under `key`. */
export function keepSitting(key: string, value: unknown): void {
  const json = JSON.stringify(value ?? null);
  if (json.length > 1000 || !value || typeof value !== "object") return;
  sittings.delete(key);
  sittings.set(key, JSON.parse(json) as unknown);
  if (sittings.size > SITTINGS_MAX) {
    const oldest = sittings.keys().next().value;
    if (oldest !== undefined) sittings.delete(oldest);
  }
}
/** The sitting kept under `key`, if any. */
export function sittingFor(key: string | null): unknown {
  return key === null ? null : sittings.get(key) ?? null;
}
/** For tests: forget every sitting, as a server just started has none. */
export function forgetSittings(): void {
  sittings.clear();
}

function ownChoiceOf(room: Room, client: RoomClient): OwnChoice | null {
  if (client.isHost || !client.variantKey) return null;
  const s = room.state;
  if (client.variantKey === s.hostVariantKey && client.subtitleStreamId === s.hostSubtitleId) return null;
  return {
    ratingKey: s.ratingKey,
    variantKey: client.variantKey,
    subtitleStreamId: client.subtitleStreamId,
    quality: client.quality,
  };
}

/**
 * What the host had, for them to come back to as a viewer does to theirs: the
 * stream, the subtitle drawn over it and the quality it was made at. Run 29, C:
 * casey, hosting Snowden on an 8 Mbps stream of their own, popped the
 * activity out; their stream was stopped the moment the room was handed over,
 * and back 7 s later they were given a new one at the default quality, their
 * Firefox page having kept nothing of the one before (no storage there).
 */
function hostChoiceOf(room: Room, client: RoomClient): OwnChoice | null {
  if (!client.isHost || !client.variantKey) return null;
  return {
    ratingKey: room.state.ratingKey,
    variantKey: client.variantKey,
    subtitleStreamId: client.subtitleStreamId,
    quality: client.quality,
    host: true,
  };
}

/** Put a viewer back on their own choice, if its stream is still running for
 *  the same title. Whether they were. */
function landOnOwnChoice(room: Room, client: RoomClient, choice: OwnChoice): boolean {
  const v = room.state.variants.get(choice.variantKey);
  if (!v || choice.ratingKey !== room.state.ratingKey) return false;
  client.variantKey = v.key;
  client.subtitleStreamId = choice.subtitleStreamId;
  client.quality = choice.quality;
  ensureVariantOwner(room, v);
  return true;
}

/**
 * Keep a viewer's own choice, and the stream it is, for AWAY_HOLD_MS after
 * their connection closed. Unclaimed by then, the stream goes as it would have
 * when they left: torn down if nobody else is on it.
 */
function holdAwayViewer(room: Room, roomId: string, client: RoomClient, choice: OwnChoice): void {
  const before = room.away.get(client.userId);
  if (before) clearTimeout(before.timer);
  const timer = setTimeout(() => {
    if (room.away.get(client.userId)?.timer !== timer) return;
    room.away.delete(client.userId);
    // The room may have moved to another instance since (carryHeldRoom): it is
    // the room that matters, not the id it was under.
    if (![...rooms.values()].includes(room) || choice.ratingKey !== room.state.ratingKey) return;
    if (choice.variantKey === room.state.hostVariantKey) return;
    settleLeftStream(room, choice.variantKey);
  }, AWAY_HOLD_MS);
  timer.unref?.();
  room.away.set(client.userId, { ...choice, timer });
  logEvent("Sync", "keeping a viewer's own stream for them to come back to", {
    room: roomId.substring(0, 8),
    who: client.username ?? client.userId,
    variant: choice.variantKey,
    subtitle: choice.subtitleStreamId,
    holdMs: AWAY_HOLD_MS,
  });
}

/** Forget everybody kept for — the room is going. */
function clearAway(room: Room): void {
  for (const a of room.away.values()) clearTimeout(a.timer);
  room.away.clear();
}

/**
 * How far the room position may be advanced past its last report.
 *
 * The host heartbeats every 5s, so a gap much beyond that means it isn't
 * reporting — stalled, buffering, or gone — and the elapsed wall time no longer
 * describes playback. Extrapolating anyway sent a joiner to a position minutes
 * past anything transcoded: they seek into nothing, stall, and are then dragged
 * back by the next heartbeat. Past this bound the last confirmed position is
 * the more honest answer, and the next heartbeat corrects it within seconds.
 */
const MAX_EXTRAPOLATION_S = 30;

/**
 * How long a stream is held for someone who has stepped out of the player.
 *
 * Leaving the player is not leaving the room: people come out to browse the
 * queue or check what else is on, and going back in used to cost a whole fresh
 * transcode — ten to fifteen seconds of loading for something that had been
 * running seconds earlier. The stream is kept so the walk back is instant.
 *
 * Bounded, because "kept" would otherwise mean "forever": somebody who wanders
 * off leaves a transcode running on the server for the rest of the evening. Long
 * enough to cover any real detour, short enough that a forgotten tab costs a few
 * minutes of CPU rather than a night of it.
 */
const IDLE_STREAM_GRACE_MS = Number(process.env.PDT_IDLE_STREAM_GRACE_MS) || 5 * 60 * 1000;
/** How often streams are looked over for IDLE_STREAM_GRACE_MS, and rooms
 *  whose instance has gone are cleared. */
const STREAM_SWEEP_MS = Number(process.env.PDT_STREAM_SWEEP_MS) || 5 * 60 * 1000;

/**
 * A playback position from a client message, or the fallback if it is unusable.
 *
 * `msg.position ?? state.position` was not enough: `??` only rejects null and
 * undefined, so NaN, Infinity, a negative number and a string all passed
 * straight into room state — and room state is broadcast to everyone. One
 * malformed message from any client with transport rights poisoned the position
 * for the whole room, and NaN in particular propagates through every later
 * interpolation and drift check.
 */
function safePosition(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** Longest queue the server will hold. The client can only add one at a time;
 *  this bounds a malformed or hostile `queue-reorder`, which replaces the lot. */
const MAX_QUEUE = 100;

/**
 * Rebuild a queue entry from scratch, keeping only known fields at sane sizes.
 *
 * The queue is echoed to every client, so an unvalidated object here is a
 * broadcast of whatever was sent — the same reasoning that already applies to
 * "suggest". Returns null when the entry can't be trusted at all.
 */
function sanitizeQueueItem(raw: unknown): QueueItem | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown, max: number) =>
    typeof v === "string" && v.length <= max ? v : undefined;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;

  const ratingKey = str(o.ratingKey, 50);
  const title = str(o.title, 500);
  if (!ratingKey || !title) return null;

  return {
    ratingKey,
    title,
    type: str(o.type, 30) ?? "movie",
    thumb: str(o.thumb, 500) ?? null,
    subtitles: Boolean(o.subtitles),
    parentTitle: str(o.parentTitle, 500),
    showTitle: str(o.showTitle, 500),
    parentIndex: num(o.parentIndex),
    index: num(o.index),
    year: num(o.year),
  };
}

function interpolatedPosition(state: RoomState): number {
  if (!state.playing) return state.position;
  // Nothing is known to be playing at `position` yet — see positionConfirmed.
  // Running the clock through a load the host hasn't finished is how the room
  // ends up permanently ahead of the person it is supposed to be following.
  if (!state.positionConfirmed) return state.position;
  // Somebody's picture isn't ready, so the room's isn't moving — see waiting.
  if (state.waiting) return state.position;
  const elapsed = (Date.now() - state.updatedAt) / 1000;
  if (elapsed > MAX_EXTRAPOLATION_S) return state.position;
  return state.position + Math.max(0, elapsed);
}

/**
 * Shortest gap between two *forced* history writes for the same room.
 *
 * Forcing bypasses the history service's own throttle, which is right for the
 * final position of a watch and wrong as a response to every transport command:
 * pause, seek and stop each force one, and a co-host holding the scrub bar (or a
 * client sending seeks in a loop) turned that into a SQLite write per message.
 * Teardown paths pass `always` so the last position is still never lost.
 */
const FORCED_PERSIST_MIN_INTERVAL_MS = 2_000;

/**
 * Save the room's position for everyone who is actually watching.
 *
 * The host's playhead is still the single room timeline, but every unique
 * Discord user with the player open gets that progress in their own history.
 * `extraUserId` preserves the departing host's final position after their
 * socket has already been removed from room.clients.
 *
 * Unforced calls are throttled inside the history service; pause, seek, stop and
 * disconnect force a write so the final position always lands. Fire-and-forget:
 * a history failure must never interfere with playback.
 */
function persistProgress(
  room: Room,
  extraClient: Pick<RoomClient, "userId" | "isHost"> | undefined,
  force: boolean | "always",
): void {
  const ratingKey = room.state.ratingKey;
  if (!ratingKey) return;
  let forced = force !== false;
  if (force === true) {
    const now = Date.now();
    if (now - room.lastForcedPersistAt < FORCED_PERSIST_MIN_INTERVAL_MS) forced = false;
    else room.lastForcedPersistAt = now;
  } else if (force === "always") {
    room.lastForcedPersistAt = Date.now();
  }
  const viewers = new Map<string, boolean>();
  for (const client of room.clients) {
    if (!client.isWatching) continue;
    viewers.set(client.userId, (viewers.get(client.userId) ?? false) || client.isHost);
  }
  if (extraClient) {
    viewers.set(
      extraClient.userId,
      (viewers.get(extraClient.userId) ?? false) || extraClient.isHost,
    );
  }
  const position = interpolatedPosition(room.state);
  // A multi-episode file (S02E18-E19) is one playback of every episode in it,
  // so each one is recorded — the way Plex marks them all played — and the next
  // episode offered after it is the one after the whole file. A failed lookup
  // records just the episode that was asked for, as before.
  const recordFor = (userId: string) => (ratingKeys: string[]) => {
    for (const key of ratingKeys) {
      recordProgress(userId, key, position, { force: forced })
        .then((entry) => {
          if (!entry) return;
          return pushProgressToPlex(userId, entry, forced).catch((err) => {
            console.warn("[Plex Account] Live progress sync failed for", userId.substring(0, 8), err);
          });
        })
        .catch((err) => console.error("[History] Failed to record progress:", err));
    }
  };
  for (const [userId, userIsHost] of viewers) {
    if (!shouldRecordHistory(userId, userIsHost)) continue;
    const record = recordFor(userId);
    episodesInSameFile(ratingKey)
      .then((episodes) => record(episodes.length > 1 ? episodes.map((e) => e.ratingKey) : [ratingKey]))
      .catch(() => record([ratingKey]));
  }
}

/**
 * Where the room actually is, for a transport command that carries a position
 * from someone who is not the host.
 *
 * A co-host's `position` is *their* playhead, which is not the room's. It lags
 * by whatever their buffer is behind, and if their stream has stalled it can lag
 * by minutes. Writing it into room state broadcast that number to everyone: a
 * co-host pressing pause dragged every viewer backwards to wherever the co-host
 * happened to be, and the host's next heartbeat then dragged them forward again.
 * That is the "it jumped back in time" report, and the yo-yo after it.
 *
 * A *seek* is different and keeps the sender's number — it is a deliberate
 * target, not an observation. Only pause and resume, which are about *whether*
 * rather than *where*, fall back to the room's own interpolated position.
 */
function positionForCommand(
  room: Room,
  client: RoomClient,
  raw: unknown,
): number {
  if (client.isHost) return safePosition(raw, room.state.position);
  return interpolatedPosition(room.state);
}

/**
 * One who stood in as host steps back as the host takes the room again: to
 * co-host if that is what they were before (Room.standIn), else a viewer.
 */
function stepBackFromStandingIn(room: Room, client: RoomClient): void {
  const was = room.standIn?.userId === client.userId && room.standIn.wasCoHost;
  client.isCoHost = was;
  if (was) room.coHostIds.add(client.userId);
  else room.coHostIds.delete(client.userId);
  room.standIn = undefined;
}

/**
 * Hand the room to a successor when its host is gone and others are still in
 * it: same stream first, then co-host, then whoever is watching — see
 * pickSuccessor. The outgoing host's stream is the one to match, since that is
 * what the room is mostly on.
 */
function handOverRoom(room: Room, roomId: string, leftVariantKey: string | null, leftName: string, keepLeft = false): void {
  const newHost = pickSuccessor(room.clients, leftVariantKey)!;
  // Called with "nobody, in time" when a room held for its host is handed on without them.
  const notBack = leftName === "nobody, in time";
  noteRole(room, notBack ? "host not back" : "host left", notBack ? null : leftName, newHost);
  // Standing in, for a host who may be back: what they were, to go back to.
  room.standIn = { userId: newHost.userId, wasCoHost: newHost.isCoHost || room.coHostIds.has(newHost.userId) };
  newHost.isHost = true;
  newHost.isCoHost = false;
  room.coHostIds.delete(newHost.userId);
  // Whatever the old host was waiting for went with it. The new host's
  // picture is its own, and its heartbeat says.
  setHostWaiting(room, roomId, false, "new host");

  // "The host's stream" is by definition the one the host is watching.
  // A successor who was on another stream keeps it, and nobody is moved
  // to join them: their tracks are their own choice, and reaching for
  // everyone else's picture on the way in would be the opposite of
  // inheriting the room.
  const inheritedKey = newHost.variantKey ?? leftVariantKey;
  if (inheritedKey) {
    room.state.hostVariantKey = inheritedKey;
    const hv = room.state.variants.get(inheritedKey);
    if (hv) {
      ensureVariantOwner(room, hv);
      if (hv.hlsSessionId) {
        room.state.hlsSessionId = hv.hlsSessionId;
        room.state.sessionOffset = hv.sessionOffset;
      }
      room.state.hostSubtitleId = newHost.subtitleStreamId;
      room.state.subtitles = newHost.subtitleStreamId !== 0;
      announceVariant(room, hv);
    }
  }
  // The stream the outgoing host was driving, if they were the only one
  // on it and it isn't the one inherited above, has nobody left — unless it
  // is kept for them to come back to (hostChoiceOf), settled if they don't.
  if (!keepLeft && leftVariantKey && leftVariantKey !== inheritedKey &&
      membersOf(room, leftVariantKey).length === 0) {
    destroyVariant(room, leftVariantKey);
  }

  const instance = instanceHosts.get(roomId);
  if (instance) {
    instance.hostUserId = newHost.userId;
  }
  updateInstanceHost(roomId, newHost.userId);

  logEvent("Sync", "host left, promoting successor", {
    room: roomId.substring(0, 8),
    left: leftName,
    promoted: newHost.username ?? newHost.userId,
    // Which band they came from, so a surprising successor can be
    // explained rather than guessed at.
    because: newHost.variantKey === leftVariantKey ? "same-stream"
      : newHost.isCoHost ? "co-host"
      : newHost.isWatching ? "watching" : "only-candidate",
    variant: newHost.variantKey ?? "none",
    streams: room.state.variants.size,
    remaining: room.clients.size,
    roomPosS: room.state.position,
    session: room.state.hlsSessionId?.substring(0, 8) ?? "none",
  });

  sendTo(newHost.ws, { type: "host-promoted", hostUsername: newHost.username });

  for (const c of room.clients) {
    if (c !== newHost) {
      sendTo(c.ws, { type: "host-changed", hostUsername: newHost.username });
    }
  }
}

/**
 * Move the room held for a host who closed the Activity alone (holdEmptyRoom)
 * to the instance they have just opened it in, `toId`, if it is in the same
 * voice channel.
 *
 * Discord keeps an Activity's instance through a pop-out, but gives it a new
 * one once the last person in it has closed it. In run 29 (A8, 4 November) a
 * host alone on Rain Man closed the Activity and opened it again 14, 7 and 8 s
 * later; each time they came to an empty room under the new instance while
 * theirs waited under the old one until it ended, and they had to start the
 * film again. Moved, it is the room a pop-out comes back to: its stream, its
 * place, and the host carrying on from it.
 */
function carryHeldRoom(
  toId: string,
  to: { guildId: string | null; channelId: string | null },
  userId: string,
): void {
  if (!to.channelId) return;
  let held: [string, Room] | null = null;
  for (const [id, r] of rooms) {
    if (id === toId || !r.emptyHold || r.clients.size > 0) continue;
    // Not instanceHosts: the new instance's registration has already deleted
    // the old one's record (run 29, A8 retest, Rain Man reopened 10 s later).
    // Its host, or anybody who was in it: everybody out, Discord ends the
    // instance, and whoever opens the Activity again has a new one (18
    // November: a viewer back 20 s later, the film started over).
    const was = r.heldFor;
    if (!was || (was.hostUserId !== userId && !r.members.has(userId))) continue;
    if (was.channelId !== to.channelId || was.guildId !== to.guildId) continue;
    held = [id, r];
  }
  if (!held) return;
  const [fromId, room] = held;
  rooms.delete(fromId);
  rooms.set(toId, room);
  // A new activity: none of the old one's requests or waits (hostRequests).
  clearTimeout(room.hostRequestTimer);
  room.hostRequests = newHostRequests();
  // Its streams' pings find the room by its instance.
  for (const v of room.state.variants.values()) {
    if (v.hlsSessionId) startSessionPing(toId, v.hlsSessionId);
  }
  logEvent("Sync", room.heldFor?.hostUserId === userId
    ? "the host opened the Activity again, and their room comes with them"
    : "one who was in the room opened the Activity again, and the room comes with them", {
    from: fromId.substring(0, 8),
    to: toId.substring(0, 8),
    ratingKey: room.state.ratingKey,
    roomPosS: Number(room.state.position.toFixed(2)),
  });
}

/** Whether a room everybody has just left has anything to keep for them. */
function holdsWhenEmpty(room: Room): boolean {
  return !!room.state.ratingKey && (!!room.state.hlsSessionId || room.state.variants.size > 0);
}

/**
 * Everybody has left a room with something playing: keep it, stream and all,
 * for EMPTY_ROOM_HOLD_MS — the time a reload of the activity takes, which is
 * what a pop-out is. Its clock stops where it is, as for a host whose picture
 * has (hostWaiting), so the one who comes back carries on from where they
 * left, and starts it again when their picture is ready. Nobody back by then,
 * and it ends as it always did; somebody else in instead, and they have it.
 */
function holdEmptyRoom(room: Room, roomId: string, leftName: string): void {
  setHostWaiting(room, roomId, true, "everybody left");
  const instance = instanceHosts.get(roomId);
  room.heldFor = instance
    ? { hostUserId: instance.hostUserId, guildId: instance.guildId, channelId: instance.channelId }
    : undefined;
  logEvent("Sync", "last client left, holding the room for them to come back", {
    room: roomId.substring(0, 8),
    left: leftName,
    session: room.state.hlsSessionId?.substring(0, 8) ?? "none",
    roomPosS: Number(room.state.position.toFixed(2)),
    holdS: EMPTY_ROOM_HOLD_MS / 1000,
  });
  room.emptyHold = setTimeout(() => {
    room.emptyHold = undefined;
    if (rooms.get(roomId) !== room) return;
    if (room.clients.size > 0) {
      if ([...room.clients].some((c) => c.isHost)) return;
      handOverRoom(room, roomId, room.state.hostVariantKey, "nobody, in time");
      broadcastParticipants(room);
      return;
    }
    endRoomStream(room, roomId, "nobody came back, killing transcode", leftName);
    // Whoever comes in next is host, as after a host who left with nothing
    // playing: named still, with nobody to say they had gone, the old one kept
    // the next person from starting anything, or from asking to.
    const host = instanceHosts.get(roomId)?.hostUserId ?? room.heldFor?.hostUserId;
    if (host) lastHostOut.set(roomId, { userId: host, at: Date.now() });
    closeGather(room);
    clearAway(room);
    destroyAllVariants(room);
    rooms.delete(roomId);
  }, EMPTY_ROOM_HOLD_MS);
  room.emptyHold.unref?.();
}

/** Nothing playing in the room any more, and every stream of it ended. */
function stopPlayback(room: Room, roomId: string): void {
  const stoppingSessionId = room.state.hlsSessionId;
  for (const c of room.clients) c.variantKey = null;
  destroyAllVariants(room);
  room.state.ratingKey = null;
  room.state.streamContinues = false;
  room.state.title = null;
  room.state.hlsSessionId = null;
  room.state.sessionOffset = 0;
  setTransport(room, false);
  room.state.position = 0;
  room.state.seekHold = null;
  room.state.hostWaiting = false;
  updateWaiting(room, roomId, "stopped");
  room.state.updatedAt = Date.now();
  if (stoppingSessionId) killPlexTranscode(stoppingSessionId).catch(() => {});
}

/** The room's streams, stopped: every one, not only the host's — anyone
 *  watching in another language had a transcode of their own, and it
 *  outlives them otherwise. */
function endRoomStream(room: Room, roomId: string, why: string, leftName: string): void {
  const disconnectedSessionId = room.state.hlsSessionId;
  logEvent("Sync", why, {
    room: roomId.substring(0, 8),
    left: leftName,
    session: disconnectedSessionId?.substring(0, 8) ?? "none",
    roomPosS: room.state.position,
  });
  setTransport(room, false);
  room.state.hlsSessionId = null;
  room.state.sessionOffset = 0;
  destroyAllVariants(room);
  killPlexTranscode(disconnectedSessionId).catch(() => {});
}

/**
 * A room nobody hosts, for a minute and a half with people in it, is handed to
 * one of them, as when a host leaves. Its host was away as the server started
 * again, say, and never came back: the record names them, everyone waits for
 * them, and a role nobody has can't be asked for.
 */
function giveRoomAHost(room: Room, roomId: string, now = Date.now()): void {
  if (room.emptyHold || room.hostReconnect || [...room.clients].some((c) => c.isHost)) {
    room.hostlessSince = undefined;
    return;
  }
  room.hostlessSince ??= now;
  if (now - room.hostlessSince < HOSTLESS_FOR_MS) return;
  room.hostlessSince = undefined;
  handOverRoom(room, roomId, room.state.hostVariantKey, "nobody, in time");
  broadcastParticipants(room);
}

/** How often each room is asked whether it may carry on where it is. */
const ACCESS_CHECK_MS = 10_000;

/**
 * Rooms that may no longer be used where they are: an activity an allowed
 * user started in another server, its time up, or one whose server or user
 * was taken off the lists. Everyone in it is told why, and it ends: nothing is
 * held for anyone to come back to. Whoever is in the others is said to be
 * there, which is what keeps theirs open.
 */
export function checkRoomsAccess(): void {
  for (const [roomId, room] of [...rooms]) {
    const guildId = instanceHosts.get(roomId)?.guildId ?? instanceLocation(roomId)?.guildId ?? null;
    if (room.clients.size > 0) {
      // In a personal chat its time counts while somebody is there who may not start it (open-instances.ts).
      seenInstance(roomId, undefined, !guildId && !openToAll(null) && [...room.clients].some((c) => !mayOpen(c.userId, null, serversOf(c))));
      // In use, so not stale: a party of more than a day nobody new had come
      // into lost its registration, and whoever reconnected was refused.
      touchInstance(roomId);
      giveRoomAHost(room, roomId);
    }
    if (instancePermitted(roomId, guildId)) continue;
    const refusal = endingRefusal(roomId, guildId);
    logEvent("Sync", "the room ends: it may no longer be used where it is", {
      room: roomId.substring(0, 12), why: refusal.code, people: room.clients.size,
    });
    const clients = [...room.clients];
    const host = clients.find((c) => c.isHost && c.isWatching);
    if (host) persistProgress(room, host, "always");
    sendToAll(room, { type: "access-ended", code: refusal.code, message: refusal.error });
    if (adminHooks.on) {
      for (const c of clients) {
        adminHooks.visit({ at: Date.now(), step: "ended", via: "discord", visitId: null, userId: c.userId, username: c.username, guildId, channelId: null, roomId,
          status: 403, code: refusal.code, message: refusal.error, ip: null, country: null, agent: null, path: null });
      }
    }
    if (room.emptyHold) clearTimeout(room.emptyHold);
    room.emptyHold = undefined;
    endRoomStream(room, roomId, "access ended, killing transcode", host?.username ?? "everyone");
    closeGather(room);
    clearAway(room);
    // Gone before the sockets close, so their closing has no room to hand over or hold.
    rooms.delete(roomId);
    room.clients.clear();
    for (const c of clients) c.ws.close(ACCESS_ENDED_CLOSE, "Access ended");
  }
  endEmptyInstances();
}
/** The socket's close code for it, so a page doesn't dial again. */
const ACCESS_ENDED_CLOSE = 4403;
let accessTimer: ReturnType<typeof setInterval> | null = null;
onSettings(ACCESS_SETTINGS, () => {
  if (!accessTimer) return;
  adoptRooms();
  checkRoomsAccess();
});

/**
 * Who may start it changed while people watch: a room with somebody in it who
 * may counts as opened by them, the host before the others. Where anybody
 * might, nobody was said to have opened anything; the owner adding themselves
 * as the first allowed user would have ended every room there was, their own
 * first.
 */
function adoptRooms(): void {
  for (const [roomId, room] of rooms) {
    const where = instanceHosts.get(roomId);
    const guildId = where?.guildId ?? instanceLocation(roomId)?.guildId ?? null;
    if (instancePermitted(roomId, guildId) || instanceState(roomId) === "timeout") continue;
    const inOrder = [...room.clients].sort((a, b) => Number(b.isHost) - Number(a.isHost));
    for (const c of inOrder) {
      const as = mayOpen(c.userId, guildId, serversOf(c));
      if (!as) continue;
      openInstance({ instanceId: roomId, guildId, channelId: where?.channelId ?? null, openedBy: c.userId, viaGuild: as.viaGuild });
      break;
    }
  }
}

/** The rooms with people in them, by where they are, that the lists as `next` has them would end. */
export function roomsEndedBy(next: Access): Array<{ guildId: string | null; people: number }> {
  return [...rooms].flatMap(([roomId, room]) => {
    if (!room.clients.size) return [];
    const guildId = instanceHosts.get(roomId)?.guildId ?? instanceLocation(roomId)?.guildId ?? null;
    const people = [...room.clients].map((c) => ({ userId: c.userId, servers: serversOf(c) }));
    return !instancePermitted(roomId, guildId) || wouldBePermitted(roomId, guildId, people, next) ? []
      : [{ guildId, people: new Set(people.map((p) => p.userId)).size }];
  });
}

/** Who is connected, and in how many rooms something is playing. */
export function peopleNow(): { people: number; playing: number } {
  const all = [...rooms.values()];
  return {
    people: new Set(all.flatMap((r) => [...r.clients].map((c) => c.userId))).size,
    playing: all.filter((r) => r.clients.size > 0 && r.state.ratingKey).length,
  };
}
titlesPlayingFrom(() => [...rooms.values()].flatMap((r) => (r.state.ratingKey ? [r.state.ratingKey] : [])));

/** The sessions behind the open sockets. */
const socketTokens = new Map<WebSocket, string>();
/** The Discord servers somebody in a room is in, as Discord said when they signed in. */
function serversOf(c: { ws: WebSocket }): string[] {
  return getSessionGuildIds(socketTokens.get(c.ws) ?? "") ?? [];
}
onSettings(["DISCORD_PROXY_AUTH"], () => {
  if (!proxyAuthRequired()) return;
  const n = countAsSigned(socketTokens.values());
  if (n) console.log(`[ProxyAuth] requests through Discord are required from now on; ${n} people already inside go on as they are`);
});

// Host requests turned on or off: everybody's People tab, and a request under way ends.
onSettings(["HOST_REQUESTS"], () => {
  for (const room of rooms.values()) sendHostRequests(room);
});

// Another Plex server (plex-server.ts): what a room has on isn't in this
// library, and its number is some other title's there. Everyone is told, and
// back in the library; what was queued and suggested goes with it.
onOtherPlexServer(() => {
  for (const [roomId, room] of rooms) {
    room.state.queue = [];
    if (room.state.ratingKey) {
      // Its last minute isn't kept: history asks Plex what a number is, and this Plex would answer with another title.
      stopPlayback(room, roomId);
      sendToAll(room, { type: "stop" });
      sendToAll(room, { type: "notice", text: LIBRARY_CHANGED });
    }
    sendToAll(room, { type: "queue-updated", queue: [] });
  }
});
const LIBRARY_CHANGED = "The media library has changed. Please choose a title to continue watching.";

export function attachWebSocketServer(server: Server): void {
  accessTimer = setInterval(checkRoomsAccess, ACCESS_CHECK_MS);
  accessTimer.unref();
  wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });

  startPlexReports(ffmpegStreamsNow, durationFor, fileOfSession);

  server.on("upgrade", (req, socket, head) => {
    // Before anything else is known of whoever asks. "//" is no address, and
    // neither were some Host headers this went by: thrown here, that was
    // nobody's to catch, and ended the server for everyone (23 December).
    let url: URL;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      socket.destroy();
      return;
    }
    const wait = proxyKeyOnItsWay(req.headers, url.searchParams.get("token") ?? undefined);
    if (!wait) return open();
    // Nobody else listens to it yet, and one that breaks off meanwhile would take the server down.
    const broke = () => { socket.destroy(); };
    socket.on("error", broke);
    void wait.then(() => {
      socket.off("error", broke);
      if (!socket.destroyed) open();
    });
    function open(): void {
      // Through Discord's proxy only, when DISCORD_PROXY_AUTH asks for it.
      if (proxyAuthRefusal(req.headers, url.searchParams.get("token") ?? undefined)) {
        noteSocket(req);
        socket.destroy();
        return;
      }
      if (url.pathname !== "/ws") {
        noteSocket(req);
        socket.destroy();
        return;
      }
      // The settings lost and not confirmed yet, who may use this isn't known
      // (settings-store.ts): closed here as the pages and the API are.
      if (settingsLost()) {
        socket.destroy();
        return;
      }
      // Validate session token at upgrade time.
      // The join message also validates, but rejecting early avoids allocating
      // a WebSocket for unauthenticated connections.
      const wsToken = url.searchParams.get("token");
      if (!wsToken || !sessionPermitted(wsToken)) {
        noteSocket(req);
        socket.destroy();
        return;
      }
      wss!.handleUpgrade(req, socket, head, (ws) => {
        socketTokens.set(ws, wsToken);
        ws.once("close", () => socketTokens.delete(ws));
        wss!.emit("connection", ws, req);
      });
    }
  });

  wss.on("connection", (ws) => {
    let client: RoomClient | null = null;
    let roomId: string | null = null;
    /** Where this page's quality is kept — see sittings. */
    let sittingKey: string | null = null;

    let alive = true;

    // Per-connection message budget.
    //
    // Nothing bounded how fast one client could send, and the handlers behind
    // this are not free: a seek writes to SQLite and broadcasts to the whole
    // room, a queue-reorder rebuilds and re-broadcasts up to 100 items. One
    // authenticated client in a loop was enough to saturate a room's traffic
    // and the history database with it. Real use is nowhere near this — a
    // heartbeat every 5s, and a burst of scrub commands at worst — so the
    // budget is generous and only a machine will ever reach it.
    let msgTokens = MSG_BUDGET;
    let msgWindowAt = Date.now();
    let throttleLoggedAt = 0;
    const withinBudget = (): boolean => {
      const now = Date.now();
      const elapsed = now - msgWindowAt;
      if (elapsed >= MSG_WINDOW_MS) {
        msgWindowAt = now;
        msgTokens = MSG_BUDGET;
      }
      if (msgTokens > 0) {
        msgTokens--;
        return true;
      }
      if (now - throttleLoggedAt > 10_000) {
        throttleLoggedAt = now;
        logEvent("Sync", "client exceeded message budget, dropping", {
          user: client?.userId ?? "unauthenticated",
          room: roomId?.substring(0, 8) ?? "none",
          budget: MSG_BUDGET,
          windowMs: MSG_WINDOW_MS,
        });
      }
      return false;
    };

    const pingTimer = setInterval(() => {
      if (!alive) {
        console.log("[Sync] Terminating unresponsive WebSocket",
          client?.userId?.substring(0, 8) ?? "(unauthenticated)");
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, WS_PING_INTERVAL_MS);

    ws.on("pong", () => {
      alive = true;
    });

    const handleMessage = (raw: RawData) => {
      if (!withinBudget()) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      // JSON.parse succeeds on `null`, `5` and `"hi"` as readily as on an
      // object. Reading `.type` off the first of those throws a TypeError —
      // which, before the wrapper below, meant any authenticated client could
      // end the whole server (and every watch party on it) by sending the four
      // characters `null`.
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const msg = parsed as Record<string, unknown>;

      const type = typeof msg.type === "string" ? msg.type : "";

      // First message must be join
      if (type === "join") {
        // Once: a second one left the first behind in its room for good, a
        // host or a viewer nobody was at the other end of.
        if (client) {
          ws.close(1008, "Already joined");
          return;
        }
        // Typed rather than asserted: everything below indexes maps and slices
        // strings with these, and a non-string that happened to survive the
        // truthiness check would throw inside the handler rather than be
        // refused here.
        const token = typeof msg.sessionToken === "string" ? msg.sessionToken : "";
        const instanceId = typeof msg.instanceId === "string" ? msg.instanceId : "";
        const userId = typeof msg.userId === "string" ? msg.userId : "";
        sittingKey = sittingKeyOf(userId, msg.device);
        const rawUsername = msg.username;
        const username =
          typeof rawUsername === "string" && rawUsername.length > 0 && rawUsername.length <= 100
            ? rawUsername
            : null;

        if (!token || !instanceId || !userId) {
          sendTo(ws, { type: "error", message: "Missing join fields" });
          ws.close(1008, "Missing join fields");
          return;
        }

        if (!isValidSession(token)) {
          sendTo(ws, { type: "error", message: "Invalid session" });
          ws.close(1008, "Invalid session");
          return;
        }

        // Verify userId matches the authenticated Discord identity
        const verifiedUserId = getSessionUserId(token);
        if (!verifiedUserId || verifiedUserId !== userId) {
          sendTo(ws, { type: "error", message: "userId mismatch" });
          ws.close(1008, "userId mismatch");
          return;
        }

        // Only a room /register let this session into (ALLOWED_GUILD_IDS):
        // a session from one server can't walk into another's party.
        if (!sessionHasInstance(token, instanceId)) {
          sendTo(ws, { type: "error", message: "Not permitted in this server" });
          ws.close(1008, "Not permitted");
          return;
        }

        const instance = instanceHosts.get(instanceId);
        if (!instance) {
          sendTo(ws, { type: "error", message: "Unknown instance" });
          ws.close(1008, "Unknown instance");
          return;
        }

        // Someone is using this instance, so it isn't stale. Without this the
        // 24h TTL counted from first registration and reaped live parties.
        touchInstance(instanceId);
        seenInstance(instanceId);

        // The host opening the Activity again after closing it alone: the
        // room held for them is under the instance they closed — see
        // carryHeldRoom.
        if (!rooms.has(instanceId) && instance.hostUserId === userId) carryHeldRoom(instanceId, instance, userId);

        const room = getOrCreateRoom(instanceId);
        const reconnectingHost = room.hostReconnect;
        const reclaimingHost = reconnectingHost?.client.userId === userId;
        let isHost = instance.hostUserId === userId || reclaimingHost;

        // Somebody is always host. The host closing the Activity as a viewer
        // was still loading into it (run 29, B: jordan at 06:03:14, casey
        // in 3 s later) left the room to end with nobody in it, and the viewer
        // came into a new one as its only person and not its host, the record
        // still naming the one who had gone: "Host: —", and "Suggest to host"
        // with nobody to suggest to. A room held for its host (emptyHold)
        // waits for them, and is handed over if they don't come back.
        // Only when the host named for it left it last: a viewer in before
        // the host has arrived is waiting for them, not standing in for them.
        const out = lastHostOut.get(instanceId);
        if (out && isHost && out.userId === userId) lastHostOut.delete(instanceId);
        const hostBackInTime = !isHost && !!out && out.userId === userId
          && Date.now() - out.at <= HOST_RECONNECT_GRACE_MS;
        const nobodyHost = !room.emptyHold
          && !!out && out.userId === instance.hostUserId && out.userId !== userId
          && ![...room.clients].some((c) => c.isHost && c.userId !== userId);
        // One who was in a room held for its host, back to it first with
        // nobody else there: it carries on for them, as host, rather than
        // waiting out the hold for the host.
        const backFirst = !isHost && !!room.emptyHold && room.clients.size === 0 && room.members.has(userId);
        if (hostBackInTime || (!isHost && (nobodyHost || backFirst))) {
          const holder = [...room.clients].find((c) => c.isHost && c.userId !== userId) ?? null;
          noteRole(room, hostBackInTime ? "host back" : "nobody was host", hostBackInTime ? holder : null, username ?? userId);
          if (hostBackInTime) {
            lastHostOut.delete(instanceId);
            for (const existing of room.clients) {
              if (!existing.isHost) continue;
              existing.isHost = false;
              stepBackFromStandingIn(room, existing);
            }
          }
          isHost = true;
          instance.hostUserId = userId;
          updateInstanceHost(instanceId, userId);
          logEvent("Sync", hostBackInTime
            ? "the host is back in time, and is host again"
            : backFirst ? "one who was in the room is back to it first, and is host"
            : "nobody was host, so the one who came in is", {
            room: instanceId.substring(0, 8),
            user: username ?? userId,
          });
        }
        // The host back to a room held for them — see holdEmptyRoom. It
        // waits for their picture, which they say when it is ready.
        const tookHeld = !!room.emptyHold && isHost;
        if (room.emptyHold && isHost) {
          clearTimeout(room.emptyHold);
          room.emptyHold = undefined;
          logEvent("Sync", "the host came back to a room held for them", {
            room: instanceId.substring(0, 8),
            user: username ?? userId,
            roomPosS: Number(room.state.position.toFixed(2)),
          });
        }

        // A host reconnecting during the grace window reclaims the role that
        // was immediately handed to the successor.
        if (reclaimingHost && reconnectingHost) {
          clearTimeout(reconnectingHost.timer);
          room.hostReconnect = undefined;
          // The successor has been the active host since the disconnect. Move
          // that role back before adding the reconnecting socket, so the room
          // never has two hosts even for one roster broadcast.
          noteRole(room, "host back", [...room.clients].find((c) => c.isHost && c.userId !== userId) ?? null, username ?? userId);
          for (const existing of room.clients) {
            if (!existing.isHost) continue;
            existing.isHost = false;
            stepBackFromStandingIn(room, existing);
          }
          instance.hostUserId = userId;
          updateInstanceHost(instanceId, userId);
          logEvent("Sync", "host reconnected during grace", {
            room: instanceId.substring(0, 8),
            user: username ?? userId,
          });
        }

        // What this viewer had chosen for themselves, to come back to: from
        // the connection this one replaces — Discord's pop-out opens the new
        // page before the old one has gone — or from the room, which kept it
        // when their connection closed (holdAwayViewer).
        let choice: OwnChoice | null = null;
        let choiceFrom: "the connection it replaces" | "the room" = "the connection it replaces";

        // Evict stale connection from the same user (e.g. browser reconnected
        // before Node processed the close event for the old socket)
        for (const existing of room.clients) {
          if (existing.userId === userId) {
            // Before anything below forgets it. Dropped without the stream it
            // was on being settled, which kept a stream nobody was on running
            // until the room ended — now it is the stream they come back to.
            choice = ownChoiceOf(room, existing) ?? hostChoiceOf(room, existing);
            existing.isHost = false; // prevent close handler from triggering host-left logic
            room.clients.delete(existing);
            existing.ws.close(REPLACED_CLOSE, "Replaced by new connection");
            break;
          }
        }
        const away = room.away.get(userId);
        if (away) {
          clearTimeout(away.timer);
          room.away.delete(userId);
          if (!choice) {
            choice = away;
            choiceFrom = "the room";
          }
        }

        // Roles are restored from the room, not defaulted: see Room.coHostIds.
        // Host supersedes co-host, so the two are never both set.
        client = {
          ws,
          userId,
          username,
          isHost,
          isCoHost: !isHost && room.coHostIds.has(userId),
          // Assume not watching until the client says otherwise. It sends
          // "watching" as soon as the player mounts, which for someone joining
          // a live room is immediately after this.
          isWatching: false,
          joinedAt: Date.now(),
          // A joiner watches what the host watches. Choosing otherwise is a
          // deliberate act ("set-tracks"), never the starting position.
          variantKey: room.state.hostVariantKey,
          subtitleStreamId: room.state.hostVariantKey ? room.state.hostSubtitleId : 0,
          // A joiner asks for their own quality once they are in, if they
          // have one; until then they watch what the host does.
          quality: 0,
          // 10 bits unless said otherwise: a player before it was asked plays them.
          caps: Object.fromEntries(PLAYER_CAPS.map((cap) => [cap, cap === "tenBit" || cap === "uhd" || cap === "surround" ? msg[cap] !== false : msg[cap] === true])) as unknown as PlayerCaps,
          av1Encode: msg.av1 === true && msg.av1Encode === true,
          device: typeof msg.device === "string" && msg.device.length > 0 ? msg.device.slice(0, 200) : null,
        };
        roomId = instanceId;
        room.clients.add(client);
        room.members.add(userId);
        // Somebody else than the one who drove it, taking a held room: its
        // stream is theirs to drive now, with nobody else on it to.
        if (tookHeld && client.variantKey) {
          const held = room.state.variants.get(client.variantKey);
          if (held) ensureVariantOwner(room, held);
        }

        // Back to their own stream, if it is still running for this title.
        // Otherwise on the host's like anybody joining, and the one they left
        // goes as it would have when they left.
        // The host comes back to theirs as host, and the room's stream is
        // theirs again, as it was before they went.
        const returned = choice !== null && (!isHost || choice.host === true) && landOnOwnChoice(room, client, choice);
        if (returned && isHost && client.variantKey && client.variantKey !== room.state.hostVariantKey) {
          const own = room.state.variants.get(client.variantKey);
          if (own) {
            followHost(room, own);
            room.state.hostSubtitleId = client.subtitleStreamId;
            room.state.subtitles = client.subtitleStreamId !== 0;
          }
        }
        if (returned && choice) {
          logEvent("Sync", "a viewer came back to their own stream", {
            room: instanceId.substring(0, 8),
            who: username ?? userId,
            variant: choice.variantKey,
            subtitle: choice.subtitleStreamId,
            from: choiceFrom,
          });
        } else if (choice && choice.variantKey !== room.state.hostVariantKey) {
          settleLeftStream(room, choice.variantKey);
        }
        // Onto the stream this player can play, if the one it landed on isn't
        // — the host's, or its own coming back to it from another device:
        // jordan moved from Firefox to Discord for Windows on 14 October
        // and came back to the H.264 stream Firefox had needed (seatOf). Said
        // in the state below, the one word they need.
        // The 8-bit stream is for whoever asked for 8 bits (lib/tenBit in the
        // client): somebody joining who takes 10 goes by the film's own stream.
        const landedOn = client.variantKey ? room.state.variants.get(client.variantKey) : undefined;
        const seatFrom = landedOn && client.caps.tenBit && landedOn.key.endsWith(EIGHT_BIT) ? plainKeyOf(landedOn.key) : landedOn?.key;
        if (landedOn && seatOf(room, client, seatFrom!) !== landedOn.key) {
          // Before the move, as in sortByCaps.
          const why = whyMoved(landedOn);
          const to = assignVariant(room, client, landedOn.audioStreamId, landedOn.subtitleStreamId, landedOn.quality);
          if (isHost) followHost(room, to);
          logEvent("Sync", "a stream of their own, by what each can play", {
            room: instanceId.substring(0, 8),
            from: landedOn.key,
            to: to.key,
            who: username ?? userId,
            why,
            running: to.hlsSessionId !== null,
          });
        }

        // If the host is (re)joining and there are other clients, refresh their
        // view of who the host is (covers a reclaim after a socket drop, a host
        // joining on a new device, or a stale/missing hostUsername).
        if (isHost && room.clients.size > 1) {
          broadcast(room, ws, { type: "host-reconnected" });
          broadcast(room, ws, { type: "host-info", hostUsername: username });
          if (reclaimingHost) {
            sendTo(ws, { type: "host-promoted", hostUsername: username });
            broadcast(room, ws, { type: "host-changed", hostUsername: username });
          }
        }

        // Send current state to newly joined client
        const hostClient = [...room.clients].find((c) => c.isHost);
        const landed = client.variantKey ? room.state.variants.get(client.variantKey) : undefined;
        sendTo(ws, {
          type: "state",
          // The quality this account last had in this browser.
          sitting: sittingFor(sittingKey),
          // When every device's codec marks were last cleared: one marked
          // before then plays them again (clearEveryDevicesCodecMarks).
          codecMarksResetAt: codecMarksResetAt(),
          // This server's clock, which a client's own may be well off: its
          // presence timer goes by this one (client lib/serverClock).
          serverNow: Date.now(),
          // Which start of this server it is: a player that hears another
          // than before knows the room it comes back to was made again, and
          // what it was playing goes on until its host says it again.
          boot: SERVER_BOOT,
          ratingKey: room.state.ratingKey,
          title: room.state.title,
          subtitles: room.state.subtitles,
          playing: room.state.playing,
          position: interpolatedPosition(room.state),
          waiting: room.state.waiting,
          // What the host's stream is being rebuilt for, while the room waits.
          switching: room.state.waiting ? room.state.hostSwitching : null,
          gather: room.state.gatherSeq,
          hlsSessionId: room.state.hlsSessionId,
          sessionOffset: room.state.sessionOffset,
          // Carrying on from the stream before it — see RoomState.streamContinues.
          ...(room.state.streamContinues ? { continues: true } : {}),
          lastCommandAt: room.state.updatedAt,
          transportRevision: room.state.transportRevision,
          browseContext: room.state.browseContext,
          // The host's choice of "Cast in this scene", which is everybody's.
          cast: room.cast,
          queue: room.state.queue,
          hostUsername: hostClient?.username ?? null,
          participants: participantsOf(room),
          // Which stream to play and which tracks it is for: the host's, or
          // the viewer's own coming back to it. Null when nothing is playing;
          // an older client ignores it and behaves exactly as before.
          variant: landed
            ? {
                ...variantMessage(
                  landed,
                  // A joiner doesn't drive the host's stream — unless it is
                  // theirs, coming back to a room held for them (holdEmptyRoom),
                  // or their own one, coming back to it. Told otherwise, the page
                  // that came back never pinged it, and a copy measures only so
                  // far past the last ping: on 12 October casey's stopped
                  // three minutes after the pop-out, and the room starved at its
                  // end until the stream was restarted.
                  landed.ownerUserId === client.userId,
                  room.state.ratingKey,
                  client.subtitleStreamId,
                ),
                // Their own choice, quality and all, which a page that has just
                // opened takes as its own rather than asking for its default.
                ...(returned ? { returning: true } : {}),
              }
            : null,
        });

        // Everyone else needs to see the new arrival in their roster
        broadcastParticipants(room);
        // And the new arrival whether anybody is short of picture.
        tellLoading(room);

        return;
      }

      // All subsequent messages require a joined client
      if (!client || !roomId) {
        sendTo(ws, { type: "error", message: "Must join first" });
        return;
      }

      const room = rooms.get(roomId);
      if (!room) return;

      /**
       * "I can't decode HEVC (AV1, Opus, FLAC) after all" — sent by a player
       * whose stream failed with a codec error — or "my screen doesn't show
       * HDR any more", by one whose window went to a screen in SDR, or whose
       * HDR was switched off. Anyone may send it, about
       * themselves only. Only the withdrawal does anything: a client can't
       * talk the room into a codec, because that is decided when each
       * transcode starts.
       */
      if (type === "caps") {
        let withdrawn = false;
        const given: PlayerCap[] = [];
        for (const cap of PLAYER_CAPS) {
          if (msg[cap] === true && !client.caps[cap] && GIVEN_BACK.has(cap)) {
            client.caps[cap] = true;
            given.push(cap);
          }
          if (msg[cap] !== false || !client.caps[cap]) continue;
          client.caps[cap] = false;
          withdrawn = true;
        }
        if (!client.caps.av1) client.av1Encode = false;
        if (given.length > 0) {
          logEvent("Sync", "a player plays these again, its marks cleared", {
            room: roomId.substring(0, 8), who: client.username ?? client.userId, caps: given.join(","),
          });
          reseatByCaps(room, roomId, client);
        }
        if (!withdrawn) return;
        const on = client.variantKey ? room.state.variants.get(client.variantKey) : undefined;
        if (on) sortByCaps(room, roomId, on);
        return;
      }

      // Am I in the player? Allowed for anyone, and deliberately not part of
      // the roster broadcast — it exists to order host succession, and pushing
      // a roster update every time somebody opened or closed the player would
      // be a lot of traffic for something nobody sees.
      if (type === "sitting") {
        if (sittingKey) keepSitting(sittingKey, msg.value);
        return;
      }
      if (type === "watching") {
        client.isWatching = msg.value !== false;
        // Back in the player: whatever countdown was running on their stream
        // stops. See IDLE_STREAM_GRACE_MS.
        if (client.isWatching && client.variantKey) {
          const v = room.state.variants.get(client.variantKey);
          if (v) v.idleSince = null;
        }
        if (client.variantKey) settleDriver(room, roomId, client.variantKey);
        return;
      }

      /**
       * "My picture is short" — under fifteen seconds in hand — or "not any
       * more". Anyone may say it, about themselves; everybody else hears
       * whether anybody is ("others-loading"), and those well ahead ease off
       * the bot meanwhile.
       */
      if (type === "loading") {
        client.loading = msg.value === true;
        tellLoading(room);
        return;
      }

      // Where its segments come from and how far it has them: see RoomClient.hand.
      if (type === "hand") {
        const colo = typeof msg.colo === "string" && /^[A-Z]{3}$/.test(msg.colo) ? msg.colo : null;
        const session = typeof msg.session === "string" && /^[\w-]{1,64}$/.test(msg.session) ? msg.session : null;
        const sn = typeof msg.sn === "number" && Number.isInteger(msg.sn) && msg.sn >= 0 ? msg.sn : null;
        if (colo !== (client.hand?.colo ?? null)) {
          logEvent("Sync", "segments come through a Cloudflare location", {
            user: client.userId, colo: colo ?? "none",
            beside: [...room.clients].filter((o) => o !== client && colo && o.hand?.colo === colo).map((o) => o.userId).join(",") || undefined,
          });
        }
        // And how much it has in hand, s: for the others' share (leastInHandBesides).
        const inHandS = typeof msg.inHandS === "number" && Number.isFinite(msg.inHandS) && msg.inHandS >= 0 ? Math.min(msg.inHandS, 999) : undefined;
        client.hand = { colo, session, sn, at: Date.now(), ...(inHandS !== undefined ? { inHandS } : {}) };
        if (Array.isArray(msg.got) && session) heardFetches(room, roomId, client, session, msg.got);
        tellLoading(room);
        return;
      }

      /**
       * "I want these tracks."
       *
       * Allowed for anyone, because it no longer speaks for the room: it moves
       * the sender onto the stream that serves those tracks, starting one only
       * if nobody has it. The host is the exception, and only in scope — their
       * change carries to everyone watching *their* stream, which is what makes
       * the host's choice the room's default without making it a decree. A
       * co-host's change moves the co-host and nobody else.
       */
      if (type === "set-tracks") {
        const audioStreamId = trackId(msg.audioStreamId);
        const subtitleStreamId = trackId(msg.subtitleStreamId);
        if (audioStreamId === null || subtitleStreamId === null) return;
        if (!room.state.ratingKey) return;

        // A subtitle the client draws itself doesn't change the stream, so
        // choosing one keeps everybody on the same transcode — only a subtitle
        // that has to be burned in (a picture format) puts someone on their own.
        const burned = burnedSubtitle(subtitleStreamId, msg.drawn);
        // Absent from an older client, which never sets one: no ceiling.
        const quality = qualityKbps(msg.quality);
        // Where each of them lands — an H.264 twin for whoever can't play
        // the stream those tracks are on (seatOf).
        const keyFor = (m: RoomClient) => seatOf(room, m, variantKeyOf(audioStreamId, burned, m.quality));
        const targetKey = seatOf(room, client, variantKeyOf(audioStreamId, burned, quality));
        const hostKey = room.state.hostVariantKey;
        const hostVariant = hostKey ? room.state.variants.get(hostKey) : undefined;
        // The host takes their audience with them: everyone seeing exactly what
        // the host sees, at whatever quality each of them chose. Someone on the
        // host's tracks who picked their own subtitle made a choice, and the
        // host's doesn't override it. Everyone else moves alone — and so does
        // the host when only their quality changed, which is theirs alone.
        const hostSees = client.subtitleStreamId;
        const tracksChange = !hostVariant ||
          hostVariant.audioStreamId !== audioStreamId ||
          hostVariant.subtitleStreamId !== burned ||
          hostSees !== subtitleStreamId;
        const audience = client.isHost && hostVariant && tracksChange
          ? [...room.clients].filter((m) => {
              const v = m.variantKey ? room.state.variants.get(m.variantKey) : undefined;
              return m !== client && v !== undefined &&
                v.audioStreamId === hostVariant.audioStreamId &&
                v.subtitleStreamId === hostVariant.subtitleStreamId &&
                m.subtitleStreamId === hostSees;
            })
          : [];
        // Whoever asked first, so that a stream nobody has yet is theirs to
        // bring up. In the room's order, the host's new stream went to
        // whoever had joined first — a viewer drove it, and the host followed.
        const movers = [client, ...audience];
        client.quality = quality;
        if (movers.every((m) => m.variantKey === keyFor(m) && m.subtitleStreamId === subtitleStreamId)) return;

        const fromKey = client.variantKey;
        const fromSubtitle = client.subtitleStreamId;
        const left = new Set<string>();
        const targets = new Set<string>();
        for (const m of movers) {
          if (m.variantKey && m.variantKey !== keyFor(m)) left.add(m.variantKey);
          targets.add(assignVariant(room, m, audioStreamId, burned, m.quality, false).key);
          m.subtitleStreamId = subtitleStreamId;
        }
        for (const key of left) if (!targets.has(key)) settleLeftStream(room, key);
        const target = room.state.variants.get(targetKey)!;

        if (client.isHost) {
          room.state.hostVariantKey = targetKey;
          room.state.hostSubtitleId = subtitleStreamId;
          room.state.subtitles = subtitleStreamId !== 0;
          if (target.hlsSessionId) {
            room.state.hlsSessionId = target.hlsSessionId;
            room.state.sessionOffset = target.sessionOffset;
          }
        }

        logEvent("Sync", "tracks changed", {
          room: roomId.substring(0, 8),
          by: client.username ?? client.userId,
          role: client.isHost ? "host" : client.isCoHost ? "cohost" : "viewer",
          from: `${fromKey ?? "none"}/${fromSubtitle}`,
          to: `${targetKey}/${subtitleStreamId}`,
          moved: movers.length,
          // Same stream, different subtitle: nothing restarts.
          sameStream: fromKey === targetKey,
          joinedExisting: target.hlsSessionId !== null,
          streams: room.state.variants.size,
        });

        // Everyone on the stream, each with their own subtitle — so the people
        // who were already on it hear nothing they need to act on. One stream
        // per quality among the people who moved.
        for (const key of targets) announceVariant(room, room.state.variants.get(key)!);
        return;
      }

      /**
       * "Put me back on whatever the host is watching."
       *
       * The tracks are the host's, and only the server knows what they are — a
       * client is told its own stream and nobody else's. Offered when someone's
       * own stream can't keep up: the host's is, by definition, already running,
       * so joining it costs nothing and starts nothing.
       */
      if (type === "rejoin-host") {
        const hostKey = room.state.hostVariantKey;
        const hostVariant = hostKey ? room.state.variants.get(hostKey) : undefined;
        if (!hostVariant) return;
        // The host's tracks at this client's own quality — the host's stream
        // itself unless they asked for less than the host is watching.
        const to = seatOf(room, client, variantKeyOf(hostVariant.audioStreamId, hostVariant.subtitleStreamId, client.quality));
        if (client.variantKey === to) return;
        const from = client.variantKey;
        const target = assignVariant(room, client, hostVariant.audioStreamId, hostVariant.subtitleStreamId, client.quality);
        client.subtitleStreamId = room.state.hostSubtitleId;
        logEvent("Sync", "client rejoined the host's stream", {
          room: roomId.substring(0, 8),
          who: client.username ?? client.userId,
          from: from ?? "none",
          to,
        });
        // Only the client that moved. Nothing changed for the people already on
        // this stream, and a re-announcement of a stream they are already
        // playing is noise they have to reason about.
        sendTo(client.ws, variantMessage(target, target.ownerUserId === client.userId, room.state.ratingKey, client.subtitleStreamId));
        return;
      }

      /**
       * A stream's driver reporting the transcode it just brought up.
       *
       * Sent on every start and restart of a stream that isn't the host's
       * opening one (which arrives as "play"), so the people following it can
       * move onto the new session rather than fetching segments from a
       * transcode that no longer exists.
       */
      if (type === "variant-session") {
        const key = client.variantKey;
        if (!key) return;
        const v = room.state.variants.get(key);
        // Only the driver may repoint a stream. Anyone else claiming to have
        // started one is either confused or malicious, and the cost of
        // believing them is everybody on that stream losing their picture.
        if (!v || v.ownerUserId !== client.userId) return;
        const sid =
          typeof msg.hlsSessionId === "string" && UUID_RE.test(msg.hlsSessionId)
            ? msg.hlsSessionId
            : null;
        if (!sid) return;
        // The stream it already is, announced again by a driver that has
        // taken it up — a page back from a pop-out — which doesn't know where
        // it began and says 0:00. Where a transcode began can't have moved.
        const again = sid === v.hlsSessionId;
        const offset = again ? v.sessionOffset : safePosition(msg.sessionOffset, room.state.position);
        attachSession(room, v, sid, offset, roomId);
        logEvent("Sync", again ? "stream taken up again by its driver" : "stream restarted", {
          room: roomId.substring(0, 8),
          by: client.username ?? client.userId,
          variant: key,
          session: sid.substring(0, 8),
          offsetS: offset,
        });
        sortByCaps(room, roomId, v);
        announceVariant(room, v);
        return;
      }

      // Asking for the host role (services/hostRequests): any joined client.
      if (type === "activity-away") {
        client.activityAway = msg.away === true;
        if (client.isHost && client.activityAway && hostWentAway(room.hostRequests, Date.now())) {
          timeHostRequest(room, roomId);
          sendHostRequests(room);
        }
        return;
      }
      if (type === "host-request") {
        const now = Date.now();
        const host = [...room.clients].find((c) => c.isHost) ?? null;
        if (whyNot(room.hostRequests, client.userId, { isHost: client.isHost, hasHost: !!host, now }) || !host) {
          sendHostRequests(room);
          return;
        }
        const a = startRequest(room.hostRequests, { id: client.userId, name: client.username }, host.userId, !!host.activityAway, now);
        logEvent("Sync", "a request for the host role", {
          room: roomId.substring(0, 8), by: client.username ?? client.userId, host: host.username ?? host.userId,
          away: !!host.activityAway, waitS: Math.round((a.endsAt - now) / 1000),
        });
        adminHooks.hostRequest({ at: now, roomId, outcome: "asked", userId: client.userId, username: client.username ?? null,
          hostId: host.userId, hostName: host.username ?? null, away: !!host.activityAway, waitS: Math.round((a.endsAt - now) / 1000) });
        timeHostRequest(room, roomId);
        sendHostRequests(room);
        return;
      }
      if (type === "host-request-answer") {
        const a = room.hostRequests.active;
        if (!client.isHost || !a || a.hostId !== client.userId) return;
        // Only the host's own Accept or Decline answers. A page from before
        // 11 November said no by itself when the host touched anything
        // (`present`): that isn't an answer.
        if ((msg.accept !== true && msg.accept !== false) || msg.present === true) return;
        const now = Date.now();
        const asker = [...room.clients].find((c) => c.userId === a.requesterId);
        clearTimeout(room.hostRequestTimer);
        if (msg.accept === true && asker) {
          logEvent("Sync", "the host gave the role to who asked", { room: roomId.substring(0, 8), to: asker.username ?? asker.userId });
          handedOver(room.hostRequests, now, null);
          transferHost(room, roomId, client, asker, "request accepted");
          return;
        }
        declineRequest(room.hostRequests, now);
        logEvent("Sync", "the host declined a request for the role", {
          room: roomId.substring(0, 8), by: a.requesterName ?? a.requesterId,
        });
        adminHooks.hostRequest({ at: now, roomId, outcome: "declined", userId: a.requesterId, username: a.requesterName ?? null,
          hostId: client.userId, hostName: client.username ?? null });
        sendHostRequests(room);
        return;
      }
      if (type === "host-reclaim") {
        const now = Date.now();
        const host = [...room.clients].find((c) => c.isHost) ?? null;
        if (!host || host === client || !mayReclaim(room.hostRequests, client.userId, now)) return;
        logEvent("Sync", "the host the role was taken from took it back", { room: roomId.substring(0, 8), by: client.username ?? client.userId });
        handedOver(room.hostRequests, now, null);
        transferHost(room, roomId, host, client, "taken back");
        return;
      }

      // Anyone's clock, read by round trip: the server's time, back at once
      // with the sender's own stamp, so the sender can tell how long the way
      // took and place the server's clock in the middle of it (the client's
      // lib/serverClock). The room is held within 0.15 s by it (3 December).
      if (type === "clock") {
        if (typeof msg.t0 === "number" && Number.isFinite(msg.t0)) {
          // And to the host, how far on a skip of its into what it holds
          // starts: its own way here, and then everybody else's way and time
          // to find their picture (startAllowance). It dates its own start by
          // it, counted from sending the skip (the seek, `startsInMs`).
          // And how far ahead of its picture its pause is set (hostPauseLeadMs).
          sendTo(ws, {
            type: "clock", t0: msg.t0, serverNow: Date.now(),
            ...(client.isHost ? {
              skipStartMs: Math.min((client.tripMs ?? 0) + startAllowance(room, true).othersMs, HOST_TRIP_MAX_MS),
              pauseLeadMs: hostPauseLeadMs(room, client),
            } : {}),
          });
        }
        // And how long the way is, by the shortest trip it has read — see
        // RoomClient.tripMs.
        const rttMs = msg.rttMs;
        if (typeof rttMs === "number" && Number.isFinite(rttMs) && rttMs >= 0 && rttMs <= 10_000) {
          client.tripMs = Math.round(rttMs / 2);
        }
        // And how long its player takes to find a picture after a skip — see RoomClient.findMs.
        const findMs = msg.findMs;
        if (typeof findMs === "number" && Number.isFinite(findMs) && findMs >= 0 && findMs <= 10_000) {
          client.findMs = Math.round(findMs);
        }
        return;
      }

      // Viewer → host: suggest a title. Allowed for any joined client (host
      // or viewer), unlike the rest of the control messages below.
      if (type === "suggest") {
        const item = msg.item as
          | {
              ratingKey?: string; title?: string; type?: string; thumb?: string | null;
              year?: number; showTitle?: string; parentTitle?: string;
              parentIndex?: number; index?: number;
            }
          | undefined;
        if (!item || typeof item.ratingKey !== "string" || typeof item.title !== "string") return;
        if (item.ratingKey.length > 50 || item.title.length > 500) return;

        // Whitelisted rebuild, so nothing the client sends reaches the host
        // unvalidated. The episode fields are carried so the host can tell which
        // show a suggested episode belongs to.
        const str = (v: unknown, max: number) =>
          typeof v === "string" && v.length <= max ? v : undefined;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

        const suggestion = {
          ratingKey: item.ratingKey,
          title: item.title,
          type: typeof item.type === "string" ? item.type : "movie",
          thumb: typeof item.thumb === "string" ? item.thumb : null,
          year: num(item.year),
          showTitle: str(item.showTitle, 500),
          parentTitle: str(item.parentTitle, 500),
          parentIndex: num(item.parentIndex),
          index: num(item.index),
          fromUsername: client.username ?? "Someone",
        };
        for (const c of room.clients) {
          if (c.isHost) {
            sendTo(c.ws, { type: "suggestion", item: suggestion });
          }
        }
        return;
      }

      /**
       * Viewer → host and co-hosts: "could you pause this?"
       *
       * Open to any joined client, like "suggest" and for the same reason: it
       * changes nothing. Nobody is paused by asking. The room's state is not
       * touched here at all — whoever receives this presses their own pause,
       * which is the message that actually does something and which already
       * carries every check it needs.
       *
       * Co-hosts are included because they can act on it; a request that only
       * reaches a host who has stepped away is a request that goes nowhere.
       */
      if (type === "request-transport") {
        const action = msg.action;
        if (action !== "pause" && action !== "resume") return;

        const now = Date.now();
        const last = client.lastTransportRequestAt ?? 0;
        if (now - last < TRANSPORT_REQUEST_COOLDOWN_MS) return;
        client.lastTransportRequestAt = now;

        logEvent("Sync", "transport requested", {
          by: client.username ?? client.userId,
          action,
        });

        for (const c of room.clients) {
          // Not back to the sender, even if they somehow hold a role: a card
          // asking yourself for something is nonsense.
          if (c === client) continue;
          if (c.isHost || c.isCoHost) {
            sendTo(c.ws, {
              type: "transport-request",
              action,
              fromUsername: client.username ?? "Someone",
              fromUserId: client.userId,
            });
          }
        }
        return;
      }

      // Remaining messages are host-only, except that a co-host may also send
      // transport commands. This is the single authority for control rights —
      // client-side gating is UX only and must never be trusted.
      if (!client.isHost && !(client.isCoHost && CO_HOST_ALLOWED_TYPES.has(type))) return;

      // Where the room was when the command came, for the admin page's history.
      let commandFromS = 0;
      // A command the room acted on, told to the admin page's recorder (admin/
      // recorder.ts), if it records: one refused or malformed isn't.
      const by = client;
      const inRoom = roomId;
      const heard = (t: TransportType, ratingKey = room.state.ratingKey, title = room.state.title,
        more: { cause?: string | null; rebuild?: boolean; askedBy?: string | null } = {}) => {
        if (!adminHooks.on) return;
        adminHooks.transport({
          at: Date.now(), roomId: inRoom, type: t, userId: by.userId, username: by.username ?? null,
          role: by.isHost ? "host" : by.isCoHost ? "co-host" : "viewer",
          fromS: commandFromS, toS: room.state.position, ratingKey, title, ...more,
        });
      };

      // Every transport command, with the position the sender attached *and* the
      // room's current one. A command whose position lags the room is the exact
      // shape of the bug where a stale value reached the host and restarted its
      // transcode — invisible unless both numbers are recorded side by side.
      if (type === "play" || type === "pause" || type === "resume" || type === "seek" || type === "stop") {
        commandFromS = interpolatedPosition(room.state);
        const sent = typeof msg.position === "number" ? msg.position : null;
        logEvent("Sync", `command ${type}`, {
          room: roomId.substring(0, 8),
          from: client.username ?? client.userId ?? "?",
          role: client.isHost ? "host" : client.isCoHost ? "cohost" : "viewer",
          sentPosS: sent === null ? "none" : sent,
          roomPosS: room.state.position,
          driftS: sent === null ? "n/a" : sent - room.state.position,
          roomPlaying: room.state.playing,
          session: room.state.hlsSessionId?.substring(0, 8) ?? "none",
        });
      }

      switch (type) {
        case "play": {
          client.drivesRoom = true;
          // The transcode may start at an offset — resuming from watch history,
          // or a seek that needed a restart. Carrying it here means viewers
          // joining on this announcement land at the right place immediately
          // instead of starting at 0:00 until the next heartbeat corrects them.
          const startPosition =
            typeof msg.position === "number" && Number.isFinite(msg.position) && msg.position > 0
              ? msg.position
              : 0;
          // Validated like every other handler in this file. It's host-only
          // so this isn't an escalation, but the title is echoed to the whole
          // room and hlsSessionId ends up in a Plex query parameter, and this
          // was the one place taking either on trust.
          //
          // A malformed message is DROPPED rather than applied with nulls.
          // Writing null into room state here is indistinguishable from a stop:
          // it clears what everyone is watching and broadcasts a "play" with
          // nothing to play, which is a worse outcome than ignoring the message
          // and leaving the room exactly as it was.
          const rk = typeof msg.ratingKey === "string" && /^\d+$/.test(msg.ratingKey)
            ? msg.ratingKey : null;
          const itemChanged = rk !== room.state.ratingKey;
          // Captured before `playing` is overwritten below — a restart is only a
          // restart if the room was already running this title.
          const wasPlaying = room.state.playing;
          const sid = typeof msg.hlsSessionId === "string" && UUID_RE.test(msg.hlsSessionId)
            ? msg.hlsSessionId : null;
          if (!rk || !sid) {
            logEvent("Sync", "ignoring malformed play", {
              room: roomId.substring(0, 8),
              from: client.username ?? client.userId,
              badRatingKey: !rk,
              badSessionId: !sid,
            });
            break;
          }
          /**
           * A stream carrying on from the one before under the host's picture:
           * the host lost the bot to a restart, played on from what it held,
           * and went into a new stream of the same film without stopping (the
           * client's Player, carrying on). The room goes on from where the
           * host is, at once: nobody is gathered and nobody waits, and those
           * still on the old stream carry on into this one the same way.
           */
          const continues = msg.continues === true && client.isHost;
          room.state.ratingKey = rk;
          room.state.streamContinues = continues;
          room.state.title =
            typeof msg.title === "string" ? msg.title.slice(0, 500) : null;
          room.state.subtitles = Boolean(msg.subtitles);
          room.state.hlsSessionId = sid;
          // Announcing a stream is not always asking for it to run. A host that
          // seeks while paused rebuilds its transcode at the new position and
          // has to tell the room about it, and that announcement used to start
          // the film: the room went paused → playing on a seek nobody asked to
          // resume. Absent means playing, which is what every other sender of
          // this message means by it.
          setTransport(room, msg.playing !== false);
          // A restart of something the room is already watching must not move
          // the clock. `startPosition` is where the restarting client was when
          // it *began* loading, seconds ago — writing it back rewinds everyone
          // else by the length of that load, which is the whole reason a track
          // change used to cost the room five seconds. Re-anchoring on the
          // clock's own current value keeps it running across the gap.
          //
          // A different title, or a room that wasn't playing, is a real start
          // and does set the clock.
          const restartOfLiveItem = !itemChanged && wasPlaying;
          // Except a clock behind where the restarted stream even begins:
          // nothing exists there, and everybody would wait on it for ever. That
          // is the clock being wrong, not the restart.
          const clock = interpolatedPosition(room.state);
          const clockBeforeStream = startPosition > clock + SEEK_HOLD_SLACK_S;
          if (restartOfLiveItem && clockBeforeStream) {
            logEvent("Sync", "the room's clock is before the restarted stream begins, moving it there", {
              room: roomId.substring(0, 8),
              clockS: Number(clock.toFixed(2)),
              streamStartS: startPosition,
            });
          }
          room.state.position = continues ? startPosition : restartOfLiveItem && !clockBeforeStream ? clock : startPosition;
          // Anchored now, with the position — before anything below reads the
          // clock. The waiting that a start opens stops the clock where it
          // stands, and it stood at `clock` plus the time since the last
          // anchor again: the time since the host's last heartbeat counted
          // twice. On a host's audio switch the room waited seven seconds
          // ahead of the host, everybody else loaded that place, and then
          // went back to meet the host.
          room.state.updatedAt = Date.now();
          if (itemChanged) room.state.seekHold = null;
          // A restart carries the clock forward, so whatever confirmed it still
          // does. A genuine start is only a request: `startPosition` is where a
          // transcode was asked to begin, and no frame of it exists yet. The
          // host's first heartbeat confirms it, within five seconds.
          // Carrying on, it is where the host's picture is.
          room.state.positionConfirmed = continues || (restartOfLiveItem && room.state.positionConfirmed);
          // A stream announced before it has shown a frame — which is every
          // start, since the host announces as soon as the playlist is in. The
          // host's next heartbeat says when its picture is ready, and the room
          // starts with it; anybody whose picture isn't there yet catches up.
          if (room.state.playing && !continues) openGather(room);
          // What the host restarted it for — their own quality, say, or
          // anything else that rebuilt it mid-film — for whoever is held
          // waiting for it without having been moved: see the client's
          // SyncState.hostSwitching. Only for a restart; said already, with
          // the wait, by a host that said so as its rebuild began.
          const switching = restartOfLiveItem
            ? switchingOf(msg.switching) ?? (room.state.waiting ? room.state.hostSwitching : null)
            : null;
          if (msg.waiting === true && !continues) room.state.hostSwitching = switching;
          setHostWaiting(room, roomId, msg.waiting === true && !continues, "a stream is starting");
          // Where Plex was asked to start transcoding. Usually the same as the
          // position, and deliberately a separate field because it isn't when a
          // host re-announces a session it has already played some of: the room
          // should land on the playhead, but nothing below the *offset* exists
          // to seek to. Everyone who joins or inherits this session needs the
          // latter — see RoomState.sessionOffset.
          room.state.sessionOffset =
            typeof msg.sessionOffset === "number" &&
            Number.isFinite(msg.sessionOffset) &&
            msg.sessionOffset >= 0
              ? msg.sessionOffset
              : startPosition;
          room.state.browseContext = null;

          // A different title replaces every stream the room was running; the
          // same title is the host restarting its own (a seek that needed a new
          // transcode), and must leave everyone else's alone.
          if (itemChanged) destroyAllVariants(room);

          const audioStreamId = trackId(msg.audioStreamId) ?? 0;
          const subtitleStreamId = trackId(msg.subtitleStreamId) ?? 0;
          const burned = burnedSubtitle(subtitleStreamId, msg.subtitleDrawn);
          // The host's own ceiling, which their start was made at.
          const quality = qualityKbps(msg.quality);
          client.quality = quality;
          // A start made H.264 and AAC only because the host can't take the
          // file as it is goes by its twin's key, the plain one being for a
          // copy (sortByCaps) — and a restart of it must not land on the copy
          // somebody else drives. Nor a restart on the SDR copy the host's
          // screen going to SDR put them on (seatOf) on the HDR one, or on the
          // HEVC one their player's dropped frames put them on on AV1 or 10 bits.
          const plainKey = variantKeyOf(audioStreamId, burned, quality);
          const ownNow = !itemChanged && client.variantKey?.startsWith(plainKey) ? ownStreamOf(client.variantKey) : null;
          const stillOwn = ownNow !== null && client.variantKey === plainKey + ownNow &&
            !sessionNeeds(sid).includes(ownNow === SDR_COPY ? "hdr" : ownNow === HEVC_OWN ? "av1" : ownNow === SOUND_OWN ? "surround" : "tenBit");
          const hostKey = stillOwn
            ? plainKey + ownNow
            : sessionWithheld(sid).length > 0 && nothingSpecial(sessionNeeds(sid))
            ? plainKey + H264_TWIN
            : plainKey;
          let hostVariant = room.state.variants.get(hostKey);
          if (!hostVariant) {
            hostVariant = {
              key: hostKey,
              audioStreamId,
              subtitleStreamId: burned,
              quality,
              hlsSessionId: null,
              sessionOffset: room.state.sessionOffset,
              ownerUserId: client.userId,
              idleSince: null,
            };
            room.state.variants.set(hostKey, hostVariant);
          }
          hostVariant.ownerUserId = client.userId;
          const hostWasOn = client.variantKey;
          // The host's audio track named now, where its stream was filed under
          // none (0) — announced before its player had the title's tracks — is
          // the same stream: whoever followed it goes with the host. Left on
          // the old one, they were its driver once the host moved off it, and
          // the first of them rebuilt it at the room's place: a second
          // transcode, its picture 6.7 s out of step with the host's (16
          // December, "Skip to a segment's last moments, rebuilt", 0:0 → 421:0).
          const wasOn = hostWasOn && hostWasOn !== hostKey ? room.state.variants.get(hostWasOn) : undefined;
          if (!itemChanged && wasOn && wasOn.audioStreamId === 0 && audioStreamId !== 0 &&
              wasOn.subtitleStreamId === burned && wasOn.quality === quality) {
            for (const c of room.clients) if (c !== client && c.variantKey === hostWasOn) c.variantKey = hostKey;
          }
          client.variantKey = hostKey;
          client.subtitleStreamId = subtitleStreamId;
          room.state.hostVariantKey = hostKey;
          room.state.hostSubtitleId = subtitleStreamId;
          if (itemChanged) {
            // Everyone lands on the host's stream for a new title, whatever
            // they were listening to during the last one — and on the host's
            // subtitle, since stream ids belong to the file that just ended.
            for (const c of room.clients) {
              c.variantKey = hostKey;
              c.subtitleStreamId = subtitleStreamId;
            }
          }
          attachSession(room, hostVariant, sid, room.state.sessionOffset, roomId);

          broadcast(room, ws, {
            type: "play",
            switching,
            transportRevision: room.state.transportRevision,
            ratingKey: room.state.ratingKey,
            title: room.state.title,
            subtitles: room.state.subtitles,
            hlsSessionId: room.state.hlsSessionId,
            // The room's clock, which for a restart is unchanged — so nobody
            // acts on this beyond picking up the new session id.
            position: room.state.position,
            sessionOffset: room.state.sessionOffset,
            // Whether to run it: a stream rebuilt while paused is announced
            // paused, and has to reach everyone that way.
            playing: room.state.playing,
            waiting: room.state.waiting,
            gather: room.state.gatherSeq,
            ...(continues ? { continues: true } : {}),
          });
          if (continues) {
            logEvent("Sync", "the host carries on into a new stream under its picture: the room goes on from where it is", {
              room: roomId.substring(0, 8),
              session: sid.substring(0, 8),
              posS: Number(room.state.position.toFixed(2)),
              playing: room.state.playing,
            });
          }
          sendTo(ws, { type: "transport-state", playing: room.state.playing, transportRevision: room.state.transportRevision });
          // Everyone on the host's stream — which for a new title is everyone —
          // needs the session as well as the announcement: everyone who can
          // play it, that is, and the rest a stream of their own.
          sortByCaps(room, roomId, hostVariant);
          // Off the stream it asked for, to that one's twin (see hostKey):
          // whoever came with it gets a driver of their own for it.
          if (!itemChanged && hostWasOn && hostWasOn !== hostKey) settleLeftStream(room, hostWasOn);
          announceVariant(room, hostVariant);
          // A new title: how it was chosen, and for a co-host's request, who
          // asked. The same title again is its stream rebuilt — a track change,
          // a seek's restart, a re-announcement — and nobody started anything.
          const ask = playItemAsks.get(room);
          const askedBy = itemChanged && ask && ask.ratingKey === rk && Date.now() - ask.at < PLAY_ITEM_ASK_MS ? ask.username : null;
          if (itemChanged) playItemAsks.delete(room);
          heard("play", undefined, undefined, itemChanged && !continues
            ? { cause: askedBy ? "co-host" : causeOf("play", msg.cause), askedBy }
            : { rebuild: true });
          break;
        }
        case "pause": {
          // Where the room is as the command arrives, read before the transport
          // changes: a co-host's is the room's clock, which runs only while the
          // room plays. Read after, it was the host's last report, up to a
          // heartbeat behind where the room stood.
          // A co-host's is set a trip ahead of the room's clock, as the host's
          // own is ahead of its picture (hostPauseLeadMs): everybody stops on
          // that frame as they come to it, the host too (roomPauseLeadMs).
          const running = !client.isHost && room.state.playing && !room.state.waiting && !!room.state.ratingKey;
          const leadMs = running ? roomPauseLeadMs(room) : 0;
          const pausedAt = positionForCommand(room, client, msg.position) + leadMs / 1000;
          if (leadMs > 0) {
            logEvent("Sync", "a co-host's pause, set ahead for everybody to stop on", {
              room: roomId.substring(0, 8), posS: Number(pausedAt.toFixed(3)), leadMs,
            });
          }
          setTransport(room, false);
          room.state.position = pausedAt;
          // Only the host's pause carries an observed playhead; a co-host's is
          // served from the room's own clock and so confirms nothing.
          if (client.isHost) room.state.positionConfirmed = true;
          // Paused is not waiting: the host's resume says whether it is.
          if (client.isHost) room.state.hostWaiting = false;
          updateWaiting(room, roomId, "paused");
          room.state.updatedAt = Date.now();
          persistProgress(room, undefined, true);
          room.state.awaitingHostTransport = !client.isHost;
          // With where it stops, for a co-host: the pause it sent was where
          // its own picture was, and it stops where the room does.
          sendTo(ws, { type: "transport-state", playing: room.state.playing, transportRevision: room.state.transportRevision, position: room.state.position });
          broadcast(room, ws, { type: "pause", position: room.state.position, transportRevision: room.state.transportRevision });
          heard("pause");
          break;
        }
        case "resume": {
          // Read while the room is still paused, so a co-host's resume starts
          // the clock where the pause stopped it. Read after the transport
          // changed, the clock counted the pause as played: on 18 November at
          // 18:54 UTC a co-host paused at 384.54 and resumed 3.4 s later, the
          // room resumed at 387.93, and every player but the host was moved
          // 3.4 s ahead of it.
          const resumedAt = positionForCommand(room, client, msg.position);
          setTransport(room, true);
          room.state.position = resumedAt;
          if (client.isHost) room.state.positionConfirmed = true;
          room.state.updatedAt = Date.now();
          // The room starts again with the host's picture. A host resuming onto
          // a picture it hasn't got yet — pressed play straight after a seek —
          // is waiting until it has; a co-host's resume says nothing about it.
          // The host starts as it hears the room run, its own resume
          // included (Player, sendRoomResume): so does the room — hostStartsAt.
          openGather(room);
          if (client.isHost) setHostWaiting(room, roomId, msg.waiting === true, "resumed", true);
          else updateWaiting(room, roomId, "resumed", true);
          room.state.awaitingHostTransport = !client.isHost;
          sendTo(ws, { type: "transport-state", playing: room.state.playing, transportRevision: room.state.transportRevision });
          broadcast(room, ws, {
            type: "resume", position: room.state.position, transportRevision: room.state.transportRevision,
            waiting: room.state.waiting, gather: room.state.gatherSeq, serverNow: Date.now(),
            ...(room.state.waiting ? {} : { startsAt: room.state.updatedAt }),
          });
          heard("resume");
          break;
        }
        case "seek": {
          // The one command that keeps a non-host's number: a seek target is a
          // decision, not an observation. See positionForCommand.
          room.state.position = safePosition(msg.position, room.state.position);
          // A seek target is a decision about where the room is, so it is the
          // truth by construction — nothing has to observe it first.
          room.state.positionConfirmed = true;
          room.state.updatedAt = Date.now();
          room.state.seekHold = { target: room.state.position, at: performance.now(), logged: false };
          persistProgress(room, undefined, true);
          // The host's skip to somewhere it already has the picture for, with
          // the room running. Only the host's, since the room is the host: a
          // co-host's buffer says nothing about it.
          const ready = msg.ready === true && client.isHost && room.state.playing && !room.state.waiting;
          // The host holding for its own skip, as it says (Player,
          // handleHostSeek): the room waits for its picture there from now,
          // its clock stood at the place, and runs from when the host says
          // its picture is ready (hostStartsAt) — everybody together. A skip
          // somewhere it had, too: the room went straight on from those,
          // its clock running from the skip, and the host's picture came as
          // much as 1.8 s later — a rewind into what its loader held, in
          // Discord on 16 December; the viewer judged against the clock,
          // went 2.5 s past where the host was and stood 4.2 s in all.
          // Viewers whose picture there is in hand show no loading screen
          // for it a while (Player, HELD_SKIP_QUIET_MS). A page from before
          // says nothing, and its skips go as before.
          const holds = msg.waiting === true && client.isHost && room.state.playing && !!room.state.ratingKey;
          // The host's start landing on the next keyframe, not a skip: said,
          // so nobody shows "Host is seeking…" for it (the client's
          // SyncState.seekStart; a resume, 17 December).
          const start = msg.start === true && client.isHost;
          // The host's skip into what it holds, its picture there already in
          // and dated by itself (`startsInMs`, from its clock's skipStartMs):
          // the room runs from then, said with the skip — no wait, and no
          // second word to wait for. On 17 December the host's skip into
          // what both players held had its picture in 44 ms, and the word
          // that the room ran reached it 3 s later and the viewer 4.6 s
          // later, queued behind the segments both were fetching; the viewer
          // stood on its picture 8 s.
          const datedMs = ready && !holds && typeof msg.startsInMs === "number" && Number.isFinite(msg.startsInMs)
            ? Math.min(Math.max(0, msg.startsInMs), HOST_TRIP_MAX_MS) : null;
          const startsAt = datedMs !== null ? Date.now() + Math.max(0, datedMs - (client.tripMs ?? 0)) : null;
          if (startsAt !== null) {
            room.state.updatedAt = startsAt;
            logEvent("Sync", "room running from the host's skip into what it holds", {
              room: roomId?.substring(0, 8) ?? "?", posS: Number(room.state.position.toFixed(2)),
              startsInMs: startsAt - Date.now(),
            });
          }
          broadcast(room, ws, {
            type: "seek", position: room.state.position, byHost: client.isHost, ready, ...(holds ? { waiting: true } : {}), ...(start ? { start: true } : {}), serverNow: Date.now(),
            ...(startsAt !== null ? { startsAt } : {}),
          });
          // Otherwise the room starts from the new place with the host's
          // picture. Answered with "room-waiting" even when the host doesn't
          // wait, which is what a host holding for it is waiting to hear.
          //
          // Somebody else's skip waits for the host's word: only the host
          // knows whether it has the new place or has to rebuild its stream
          // for it, and it says at once (Player, answerSkipFromElsewhere).
          // Running on before then, everybody else played what their own
          // stream had there: on 11 December a co-host's skip to 15:19, before
          // the start of the host's stream, had the co-host play from 15:53
          // until the rebuild was announced.
          if (room.state.playing && (!ready || holds)) {
            openGather(room);
            if (holds) setHostWaiting(room, roomId, true, ready ? "the host's skip, to somewhere it holds" : "the host's skip");
            else if (client.isHost) updateWaiting(room, roomId, "a seek");
            else setHostWaiting(room, roomId, true, "somebody else's seek");
          }
          heard("seek", undefined, undefined, { cause: causeOf("seek", msg.cause) });
          break;
        }
        case "play-item": {
          // A co-host asking the host to switch to a specific item — used for
          // both next and previous episode. Sent only to the host, not
          // broadcast: a request nobody else can act on has no business reaching
          // viewers (same reasoning as "suggest"). No room state changes here —
          // the host's follow-up "play" does that.
          const ratingKey = msg.ratingKey;
          if (typeof ratingKey !== "string" || ratingKey.length > 50 || !/^\d+$/.test(ratingKey)) break;
          playItemAsks.set(room, { ratingKey, username: client.username ?? null, at: Date.now() });
          for (const c of room.clients) {
            if (c.isHost) sendTo(c.ws, { type: "play-item", ratingKey });
          }
          break;
        }
        case "stop": {
          // Save where we got to before the state is torn down — this is the
          // moment most resumes are created from. "always", because this is a
          // teardown and the final position must not lose to the forced-write
          // floor after a pause a moment earlier.
          persistProgress(room, undefined, "always");
          const stoppedKey = room.state.ratingKey;
          const stoppedTitle = room.state.title;
          // Its transcode dies server-side, even if viewers are still
          // fetching segments (their hls.js takes a moment to tear down).
          stopPlayback(room, roomId);
          // The queue deliberately survives.
          //
          // It used to be cleared here, which discarded everything the room had
          // lined up the moment one title ended — and the host never saw it
          // happen, because the server excludes the sender from its own
          // broadcast: their panel still listed items the server had already
          // thrown away. A queue is what to watch *next*; finishing the current
          // thing is the moment it matters most.
          broadcast(room, ws, { type: "stop" });
          heard("stop", stoppedKey, stoppedTitle, { cause: causeOf("stop", msg.cause) });
          break;
        }
        case "heartbeat": {
          if (!room.state.ratingKey) break;
          room.state.hostHeartbeatAt = performance.now();
          const playing = msg.playing !== false;
          const hasRevision = Number.isSafeInteger(msg.transportRevision);
          // Current clients can fence by revision. Legacy clients must first echo
          // the accepted cohost state before another native state change is trusted.
          if ((hasRevision && msg.transportRevision !== room.state.transportRevision) ||
              (!hasRevision && room.state.awaitingHostTransport && playing !== room.state.playing)) {
            console.debug("[QbtIntegration] ignored stale host heartbeat", {
              room: roomId, expectedRevision: room.state.transportRevision,
              receivedRevision: msg.transportRevision ?? null, playing,
            });
            sendTo(ws, { type: room.state.playing ? "resume" : "pause", position: room.state.position,
              transportRevision: room.state.transportRevision });
            break;
          }
          room.state.awaitingHostTransport = false;
          if (!client.drivesRoom && msg.waiting !== true && msg.catchingUp !== true) {
            client.drivesRoom = true;
            if (client.variantKey) settleDriver(room, roomId, client.variantKey);
          }
          /**
           * The room's position is the host's playhead, in both directions.
           *
           * Only the host heartbeats, and the host is not a client the room is
           * checking up on — it is the thing everyone else is watching. So a
           * report that is *behind* is not a client falling behind the room, it
           * is the room being wrong.
           *
           * This was once second-guessed: reports more than a few seconds
           * behind were discarded, on the theory that a client mid-load
           * shouldn't drag everybody back. The theory was right and the subject
           * was wrong — the client mid-load is never the one heartbeating,
           * because the heartbeat is gated on the element having media. What it
           * discarded instead was the host having stalled, and every stall then
           * became a permanent gap between the host and the room. One session
           * logged the room sitting exactly 12.73s ahead of its own host for
           * the length of a film, with a viewer who switched subtitles landing
           * neatly on the clock and therefore 12.73s ahead of the host too.
           *
           * A host mid-restart has no media, so its ordinary heartbeats stop —
           * which is the case that rule was reaching for. Mid-film it says so
           * once as the rebuild begins, with where its last picture was and
           * `waiting`, and the room waits there: the clock running on across
           * the gap, with the host landing on it, skipped the length of the
           * load for everybody (the client's rebuildHoldRef).
           */
          let reported = safePosition(msg.position, room.state.position);
          // Where a playing host was when it sent this, which may be a while
          // ago: on 18 November one arrived 7 s late, the room went back 7.7 s
          // to it, a viewer held there for it and then jumped 7 s on again.
          // Every one is counted on from when it was sent, the way's ordinary
          // tenth or two included: the host stamps it by a clock read by round
          // trip (the client's lib/serverClock), and a room held within 0.15 s
          // can't leave out the way here (3 December).
          const lateMs = typeof msg.sentAt === "number" && Number.isFinite(msg.sentAt) ? Date.now() - msg.sentAt : 0;
          if (playing && msg.waiting !== true && lateMs > 0 && lateMs <= LATE_HEARTBEAT_MAX_MS) {
            reported += lateMs / 1000;
          }
          if (playing && msg.waiting !== true && lateMs >= LATE_HEARTBEAT_MS && lateMs <= LATE_HEARTBEAT_MAX_MS) {
            logEvent("Sync", "the host's heartbeat came late, counted on from when it was sent", {
              room: roomId.substring(0, 8),
              lateMs,
              sentPosS: Number(safePosition(msg.position, room.state.position).toFixed(2)),
              nowS: Number(reported.toFixed(2)),
            });
          }
          // Except a host still getting to where it skipped: its report is the
          // place it is leaving — see RoomState.seekHold.
          const hold = room.state.seekHold;
          if (hold) {
            const far = Math.abs(reported - hold.target) > SEEK_HOLD_SLACK_S;
            if (performance.now() - hold.at > SEEK_HOLD_MS) {
              room.state.seekHold = null;
            } else if (far) {
              if (!hold.logged) {
                hold.logged = true;
                logEvent("Sync", "keeping the room where the host skipped to, its report is the place it left", {
                  room: roomId.substring(0, 8),
                  reportedS: Number(reported.toFixed(2)),
                  skippedToS: Number(hold.target.toFixed(2)),
                });
              }
              reported = interpolatedPosition(room.state);
            } else if (msg.waiting !== true) {
              room.state.seekHold = null;
            }
          }
          // Silent while playback is ordinary — the room and the host agree to
          // within the half-second of network between them. A gap this size is
          // the host having restarted, stalled or seeked, and it is the first
          // thing worth knowing when the evening goes wrong.
          const gap = reported - interpolatedPosition(room.state);
          if (Math.abs(gap) > 5) {
            logEvent("Sync", "room moving to meet the host", {
              room: roomId.substring(0, 8),
              from: client.username ?? client.userId,
              byS: Number(gap.toFixed(2)),
              toS: Number(reported.toFixed(2)),
            });
          }
          // The host's own word on where its picture is, replacing whatever the
          // clock had run on to since the last report — first, so a stop is
          // anchored where its picture stopped.
          room.state.position = reported;
          room.state.positionConfirmed = true;
          room.state.updatedAt = Date.now();
          setTransport(room, msg.playing !== false);
          // What its stream is being rebuilt for, said as the rebuild begins —
          // see hostSwitching. Kept by the heartbeats that follow, which don't
          // say it again.
          if (msg.waiting === true && switchingOf(msg.switching)) room.state.hostSwitching = switchingOf(msg.switching);
          // Whether the host's picture is ready — see hostWaiting. Absent, from
          // a client that predates it, means it is.
          setHostWaiting(room, roomId, msg.waiting === true, switchingOf(msg.switching)
            ? "the host's stream is being rebuilt" : "the host is waiting for its stream");
          // With whether the room is waiting, so a host that missed the word it
          // was holding for hears it within a heartbeat.
          sendTo(ws, { type: "transport-state", playing: room.state.playing, transportRevision: room.state.transportRevision, waiting: room.state.waiting, serverNow: Date.now() });
          // Throttled inside the history service — this fires every 5s per room.
          persistProgress(room, undefined, false);
          broadcast(room, ws, {
            type: "heartbeat",
            serverNow: Date.now(),
            // The start this one dated, still to come (hostStartsAt): the
            // place is where the room will be then, not now. Placed at its
            // sending, a viewer ran the room from the host's word that its
            // picture was ready, and started its way ahead of the host.
            ...(room.state.updatedAt > Date.now() ? { startsAt: room.state.updatedAt } : {}),
            transportRevision: room.state.transportRevision,
            position: room.state.position,
            playing: room.state.playing,
            waiting: room.state.waiting,
            // Whether the host's picture is moving, as it says: a host still
            // getting to where it skipped isn't, and the room's clock is
            // ahead of it till it is (the client's hostMovedSinceSkip).
            moving: msg.moving !== false,
            // Carry the "what's playing" snapshot so a viewer whose ratingKey
            // got cleared (e.g. a stray stop during a host handoff) can self-heal
            // from the next heartbeat instead of being stuck with no way to rejoin.
            ratingKey: room.state.ratingKey,
            title: room.state.title,
            subtitles: room.state.subtitles,
            hlsSessionId: room.state.hlsSessionId,
            sessionOffset: room.state.sessionOffset,
          });
          break;
        }
        case "browse": {
          // Broadcast verbatim to every client, so it gets the same length cap
          // as every other free-text field that crosses the room.
          room.state.browseContext =
            typeof msg.context === "string" && msg.context.length <= 300 ? msg.context : null;
          broadcast(room, ws, { type: "browse", context: room.state.browseContext });
          break;
        }
        // "Cast in this scene", turned on or off by the host for everybody in
        // the room and whoever joins later (client lib/castInScene). Only the
        // host's own: a co-host drives the film, not what others see over it.
        case "cast": {
          if (!client.isHost || typeof msg.on !== "boolean") break;
          room.cast = { on: msg.on, at: Math.max(Date.now(), (room.cast?.at ?? 0) + 1) };
          sendToAll(room, { type: "cast", ...room.cast });
          break;
        }
        // Every queue mutation answers with the server's copy, to everyone
        // including the sender — the sender most of all. A rejected item (bad
        // shape, duplicate, queue full) used to produce no reply at all, so a
        // client that had already drawn it optimistically kept showing an entry
        // the server never accepted.
        case "queue-add": {
          const item = sanitizeQueueItem(msg.item);
          if (item) {
            // Prevent duplicate items in the queue
            const alreadyQueued = room.state.queue.some((q) => q.ratingKey === item.ratingKey);
            if (!alreadyQueued && room.state.queue.length < MAX_QUEUE) {
              room.state.queue.push(item);
            }
          }
          sendToAll(room, { type: "queue-updated", queue: room.state.queue });
          break;
        }
        case "queue-remove": {
          const ratingKey = typeof msg.ratingKey === "string" ? msg.ratingKey : "";
          if (!ratingKey) break;
          room.state.queue = room.state.queue.filter((q) => q.ratingKey !== ratingKey);
          sendToAll(room, { type: "queue-updated", queue: room.state.queue });
          break;
        }
        case "queue-clear": {
          room.state.queue = [];
          sendToAll(room, { type: "queue-updated", queue: room.state.queue });
          break;
        }
        case "queue-reorder": {
          // Rebuilt rather than trusted: this replaces the whole queue, so an
          // unchecked array is an arbitrary payload echoed to every client.
          room.state.queue = Array.isArray(msg.queue)
            ? msg.queue
                .slice(0, MAX_QUEUE)
                .map(sanitizeQueueItem)
                .filter((q): q is QueueItem => q !== null)
            : [];
          sendToAll(room, { type: "queue-updated", queue: room.state.queue });
          break;
        }
        case "promote-host": {
          // Host only — a co-host must never be able to seize or reassign the role.
          if (!client.isHost) break;
          const targetId = msg.userId as string;
          const target = [...room.clients].find((c) => c.userId === targetId);
          if (!target || target === client) break;

          transferHost(room, roomId, client, target, "handed over");
          break;
        }
        case "set-cohost": {
          if (!client.isHost) break;
          const targetId = typeof msg.userId === "string" ? msg.userId : "";
          const target = [...room.clients].find((c) => c.userId === targetId);
          // The host is already above co-host, so toggling it on themself is a no-op.
          if (!target || target.isHost) break;

          const value = Boolean(msg.value);
          // Recorded on the room as well as the connection, so the grant
          // survives the socket — see Room.coHostIds.
          if (value) {
            if (room.coHostIds.size >= MAX_CO_HOSTS && !room.coHostIds.has(targetId)) break;
            room.coHostIds.add(targetId);
          } else {
            room.coHostIds.delete(targetId);
          }
          if (value !== target.isCoHost) noteRole(room, value ? "co-host given" : "co-host removed", client, target);
          target.isCoHost = value;
          sendTo(target.ws, { type: "cohost-changed", isCoHost: target.isCoHost });
          broadcastParticipants(room);
          break;
        }
        case "suggest-dismiss": {
          // Suggestions aren't persisted in room state (ephemeral, host-only) —
          // just echo back to the host so their client can drop it from the list.
          const ratingKey = msg.ratingKey as string;
          if (ratingKey) {
            sendTo(ws, { type: "suggestion-dismissed", ratingKey });
          }
          break;
        }
      }
    };

    /**
     * Nothing thrown while handling one client's message may be allowed to
     * reach the emitter.
     *
     * `ws` emits synchronously, so an exception in the handler above escapes as
     * an uncaughtException — and services/logger.ts deliberately rethrows those
     * to preserve Node's default crash behaviour. One malformed message, or one
     * socket dying at an awkward moment, would therefore take down every room
     * on the server rather than the one connection that caused it.
     */
    ws.on("message", (raw: RawData) => {
      try {
        handleMessage(raw);
      } catch (err) {
        logEvent("Sync", "message handler threw", {
          room: roomId?.substring(0, 8) ?? "none",
          user: client?.userId ?? "unauthenticated",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    // A connection that fails — a message over WS_MAX_PAYLOAD_BYTES, a frame
    // that isn't valid WebSocket, a reset — says so with an "error" the
    // library throws when nothing is listening: an uncaught exception, which
    // ends the process and every room on it. The library closes the socket
    // itself, and "close" below does the rest.
    ws.on("error", (err) => {
      logEvent("Sync", "a connection failed, closing it", {
        user: client?.userId ?? "unauthenticated",
        room: roomId?.substring(0, 8) ?? "none",
        error: err.message,
      });
    });

    ws.on("close", () => {
      clearInterval(pingTimer);
      if (!client || !roomId) return;
      // Capture the narrowed values before defining deferred cleanup. The
      // outer variables are mutable because they are assigned during join, so
      // TypeScript cannot safely carry their non-null narrowing into the
      // nested function or timer callback.
      const closingClient = client;
      const closingRoomId = roomId;
      const room = rooms.get(closingRoomId);
      if (!room) return;

      const finalizeClose = () => {
        if (!room.clients.has(closingClient)) return;
        room.clients.delete(closingClient);

      // A choice of their own is kept for them to come back to, and the stream
      // it is with it, even with nobody else on it — see holdAwayViewer.
      const choice = ownChoiceOf(room, closingClient);
      if (choice) holdAwayViewer(room, closingRoomId, closingClient, choice);
      // The host's, kept the same way once the room is handed over below.
      const hostChoice = choice ? null : hostChoiceOf(room, closingClient);
      // The stream they were watching may now be empty, or may have just lost
      // the client that was driving it. Done before succession so the successor
      // is chosen against an accurate picture of who is on what.
      const leftVariantKey = closingClient.variantKey;
      closingClient.variantKey = null;
      if (leftVariantKey && room.clients.size > 0) {
        const left = room.state.variants.get(leftVariantKey);
        if (left) {
          if (membersOf(room, leftVariantKey).length === 0) {
            // Nobody is left watching it. Never the host's own stream while the
            // room lives on — a successor inherits that below — and not one
            // kept for the viewer who left, which holdAwayViewer settles if
            // they don't come back.
            if (!choice && (leftVariantKey !== room.state.hostVariantKey || !closingClient.isHost)) {
              destroyVariant(room, leftVariantKey);
            }
          } else if (left.ownerUserId === closingClient.userId) {
            ensureVariantOwner(room, left);
            announceVariant(room, left);
            logEvent("Sync", "stream driver left, promoting a watcher", {
              room: closingRoomId.substring(0, 8),
              variant: leftVariantKey,
              to: left.ownerUserId ?? "none",
            });
          }
        }
      }

      if (closingClient.isHost) {
        // Attribute the position to the host who is leaving, before a successor
        // takes over the instance record. Closing the tab is the other common
        // way a watch ends, so this is as important as the explicit stop path.
        persistProgress(room, closingClient.isWatching ? closingClient : undefined, "always");

        if (room.clients.size > 0) {
          handOverRoom(room, closingRoomId, leftVariantKey, closingClient.username ?? closingClient.userId, hostChoice !== null);
          if (hostChoice) holdAwayViewer(room, closingRoomId, closingClient, hostChoice);
        } else if (holdsWhenEmpty(room)) {
          holdEmptyRoom(room, closingRoomId, closingClient.username ?? closingClient.userId);
        } else {
          endRoomStream(room, closingRoomId, "last client left, killing transcode", closingClient.username ?? closingClient.userId);
          lastHostOut.set(closingRoomId, { userId: closingClient.userId, at: Date.now() });
        }
      }

      if (room.clients.size === 0 && !room.emptyHold) {
        // Paired with rooms.delete everywhere, not just on the host's exit: a
        // duplicate-connection eviction clears isHost, so the last client out
        // isn't always flagged as one, and the interval then pinged Plex every
        // 30s for a room that no longer existed.
        closeGather(room);
        clearAway(room);
        destroyAllVariants(room);
        rooms.delete(closingRoomId);
      } else {
        // Someone left — refresh everyone's roster
        broadcastParticipants(room);
        // They may have been the one short of picture.
        tellLoading(room);
        // The room may have been waiting for them.
        if (room.state.gatherOpen) updateWaiting(room, closingRoomId, "a player left");
      }
      };

      // Transfer ownership immediately, as before, so the room never waits on
      // a disconnected socket. Keep a short-lived marker so the original host
      // can reclaim the role if this was only a transient network drop.
      if (closingClient.isHost && !room.hostReconnect) {
        finalizeClose();
        if (room.clients.size === 0) return;
        const timer = setTimeout(() => {
          if (room.hostReconnect?.client !== closingClient) return;
          room.hostReconnect = undefined;
        }, HOST_RECONNECT_GRACE_MS);
        room.hostReconnect = { client: closingClient, timer };
        logEvent("Sync", "host socket closed, waiting for reconnect", {
          room: closingRoomId.substring(0, 8),
          host: closingClient.username ?? closingClient.userId,
          graceMs: HOST_RECONNECT_GRACE_MS,
        });
        return;
      }

      finalizeClose();
    });
  });

  // Cleanup rooms whose instance has expired every 5 minutes
  cleanupInterval = setInterval(() => {
    // Streams nobody has had open for a while. A variant survives its watchers
    // stepping out of the player on purpose — see IDLE_STREAM_GRACE_MS — but not
    // indefinitely.
    //
    // A stream with nobody on it at all is idle too. It used to be passed
    // over, and one a viewer's old connection was dropped from without its
    // stream being settled ran on, kept alive by the bot's own pings, until
    // the room ended. Except the host's, which a host away from the room comes
    // back to, and one kept for a viewer coming back (holdAwayViewer).
    const now = Date.now();
    for (const [instanceId, room] of rooms) {
      const kept = new Set([...room.away.values()].map((a) => a.variantKey));
      for (const [key, variant] of [...room.state.variants]) {
        const members = membersOf(room, key);
        const watching = members.some((c) => c.isWatching);
        const waitedFor = kept.has(key) || (members.length === 0 && key === room.state.hostVariantKey);
        // Or at rest already, for the people on it: see restVariant.
        if (watching || waitedFor || (members.length > 0 && !variant.hlsSessionId)) {
          variant.idleSince = null;
          continue;
        }
        if (variant.idleSince === null) {
          variant.idleSince = now;
          continue;
        }
        if (now - variant.idleSince < IDLE_STREAM_GRACE_MS) continue;
        logEvent("Sync", "dropping a stream nobody came back to", {
          room: instanceId.substring(0, 8),
          variant: key,
          idleMinutes: Math.round((now - variant.idleSince) / 60000),
        });
        if (members.length) restVariant(room, variant);
        else destroyVariant(room, key);
      }
    }
    for (const [instanceId, room] of rooms) {
      if (!instanceHosts.has(instanceId) && room.clients.size === 0) {
        // Same reasoning as the close handler: the intervals outlive the room
        // otherwise, pinging Plex for something that is gone.
        clearAway(room);
        destroyAllVariants(room);
        rooms.delete(instanceId);
      }
    }
  }, STREAM_SWEEP_MS);
  cleanupInterval.unref();
}

export function closeWebSocketServer(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
  if (accessTimer) clearInterval(accessTimer);
  accessTimer = null;
  if (wss) {
    for (const client of wss.clients) {
      client.close(1001, "Server shutting down");
    }
    wss.close();
    wss = null;
  }
  for (const sessionId of [...sessionPingIntervals.keys()]) {
    stopSessionPing(sessionId);
  }
  rooms.clear();
}
