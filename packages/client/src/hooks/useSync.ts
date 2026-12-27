import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { recentSeeksMs, usualFindMs } from "../lib/roomWait";
import { apiGet, getSessionToken, leaveStreamsRunning } from "../lib/api";
import { endedBy, type Refused } from "../lib/refusals";
import { START_AHEAD_MAX_MS, localStartOf, localTimeOf, localTimeOfStart, messageTooOld, noteRoundTrip, noteServerTime, serverClockKnown, serverNow, shortestRoundTripMs } from "../lib/serverClock";
import { hdrScreenQuery, playerCaps, type Cap } from "../lib/codecs";
import { MARKS_CLEARED_EVENT, forgetMarksBefore } from "../lib/codecMarks";
import { TEN_BIT_EVENT } from "../lib/tenBit";
import { adoptSitting, preferredQuality, setSittingSink } from "../lib/quality";
import { castFromRoom, type RoomCast } from "../lib/castInScene";
import { logEvent, logWarn } from "../lib/log";
import { takePlayCause, takeSeekCause } from "../lib/commandCause";
import { answersSent, transportReply, type SentTransport } from "../lib/transportFence";
import { SnapshotFence, keepOwnWord } from "../lib/snapshotFence";
import { fromMessage as fromHostRequest, type HostRequestView } from "../lib/hostRequest";

const MAX_RECONNECT_ATTEMPTS = 20;
/** Suggestions held for the host. Bounded so a viewer holding the button down
 *  can't grow this without limit on someone else's machine. */
const MAX_SUGGESTIONS = 20;

export interface QueueItem {
  ratingKey: string;
  title: string;
  type: string;
  thumb: string | null;
  subtitles: boolean;
  parentTitle?: string;
  /** Show name on server-sourced items (auto-resolved next episodes). Client-built
   *  items put the show in parentTitle instead — see lib/format.ts. */
  showTitle?: string;
  parentIndex?: number;
  index?: number;
  year?: number;
}

/**
 * A viewer asking whoever is driving to pause or resume.
 *
 * Reaches the host and any co-host, and reaches them as a question — nothing
 * about the room changes until one of them presses their own pause. Only ever
 * present on a client that can act on it.
 */
export interface TransportRequest {
  action: "pause" | "resume";
  fromUsername: string;
  fromUserId: string;
  /** By this client's clock, for expiring a request nobody answered. */
  at: number;
}

export interface SuggestionItem {
  ratingKey: string;
  title: string;
  type: string;
  thumb: string | null;
  year?: number;
  /** Episode context, so the host sees "Show — S1E4 · Name" rather than a bare
   *  episode title. Without these an episode suggestion is unidentifiable. */
  showTitle?: string;
  parentTitle?: string;
  parentIndex?: number;
  index?: number;
  /** Set by the server from the sender's session — the client never sends this itself. */
  fromUsername?: string;
}

/**
 * The stream this client is on, and the tracks it is for.
 *
 * A room is one timeline with a transcode per set of tracks anyone has chosen.
 * Everyone starts on the host's; picking different audio or subtitles moves you
 * onto the stream that serves them, or starts one if nobody has it.
 *
 * `isOwner` means this client drives that transcode — starts it, restarts it for
 * a seek it can't serve in place, and keeps it alive. It says nothing about
 * control of the room.
 */
/** A switch a stream is rebuilt for — "reload" for anything else that
 *  rebuilds the host's mid-film: their screen leaving HDR, a recovery. */
export type Switching = "audio" | "subtitle" | "quality" | "reload";
const switchingOf = (v: unknown): Switching | null =>
  v === "audio" || v === "subtitle" || v === "quality" || v === "reload" ? v : null;

export interface StreamVariant {
  /** The title this assignment is for. Lets anything acting on a change of
   *  title tell a fresh assignment from the one left over from the last one —
   *  the two arrive in separate messages and not always in the same frame. */
  ratingKey: string | null;
  variantKey: string;
  audioStreamId: number;
  /** The subtitle this client sees, 0 for none — drawn by this player, unless
   *  it is the one the stream burns in. */
  subtitleStreamId: number;
  /**
   * The subtitle burned into the stream's picture, 0 for none. Only a subtitle
   * a player can't draw (a picture format, or text that failed to load) is
   * ever burned in, so people drawing different subtitles share one stream.
   */
  burnedSubtitleId: number;
  /** The most the stream may be, kbps, or 0 for whatever the server sends
   *  everyone — see lib/quality.ts. */
  quality: number;
  /** Null when the stream has no transcode yet, which is the owner's cue to
   *  start one and report it back with sendVariantSession. */
  hlsSessionId: string | null;
  sessionOffset: number;
  isOwner: boolean;
  /**
   * Set on the stream a viewer is given on joining when it is their own choice
   * coming back to them — after a pop-out or a dropped connection — rather than
   * the host's. Its quality is theirs, not the default a new player starts at.
   */
  returning?: boolean;
}

export interface SyncState {
  transportRevision?: number;
  connected: boolean;
  ratingKey: string | null;
  title: string | null;
  subtitles: boolean;
  playing: boolean;
  position: number;
  hostDisconnected: boolean;
  hlsSessionId: string | null;
  /** null = no override (use initial value from useDiscord), true = promoted to host by server */
  isHost: boolean | null;
  /** Display name of the current host — shown to viewers so they know who's hosting.
   *  Requires the server to include `hostUsername` in "state", "host-promoted",
   *  and "host-changed" messages. */
  hostUsername: string | null;
  /** Increments only on explicit commands (play/pause/resume/seek), not heartbeats */
  commandSeq: number;
  /**
   * Increments each time the server sends a full room snapshot — i.e. on every
   * (re)join.
   *
   * A snapshot bumps `commandSeq` too, because a viewer has to act on it. The
   * host must not: it *is* the authority for position and play state, and its
   * own last report is what the snapshot echoes back. After a socket blip that
   * echo is stale — up to a heartbeat old, or worse if the host paused while
   * disconnected and the room never heard — and applying it un-paused the host
   * or dragged its playhead backwards. This lets the player tell the two apart.
   */
  stateSeq: number;
  /**
   * Offset the current transcode was started at. Nothing before it exists, so a
   * seek behind it needs a restart rather than an in-place jump — which a client
   * that didn't start the session (a joiner, or a promoted host) has no other
   * way to know.
   */
  sessionOffset: number;
  /** Increments for each seek this client is told of — anybody's but its own
   *  — so it can say somebody is seeking without inferring it from position
   *  jumps. */
  seekSeq: number;
  /** Whether that seek was the host's, rather than a co-host's. */
  seekByHost: boolean;
  /**
   * The last seek heard was the host's start landing on the next keyframe
   * (Player, skipLanding), not a skip: it moves everybody there, and says
   * nothing of a seek — a resume read "Host is seeking…" through its loading
   * on 17 December.
   */
  seekStart: boolean;
  /**
   * When the server took the last seek heard, in this player's time
   * (lib/serverClock localTimeOf): set against when this player sent a skip of
   * its own, it says which of the two the room went with — the later one
   * (Player, the seekSeq effect; 17 December).
   */
  seekPlacedAt: number;
  /**
   * The last seek heard was the host's skip into what it holds, with the
   * room's start dated by it (`startsAt`): the room runs from then, with no
   * wait and no second word. A follower goes there and starts then.
   */
  seekDated: boolean;
  /**
   * Whether the host made it somewhere it already had the picture for. The
   * room waits for the host's picture there all the same (heldSkipWait), from
   * a host page that says it holds for its skips: a skip it went straight on
   * from ran the room's clock from the skip, ahead of the host by as long as
   * its picture took — 1.8 s for a rewind into what its loader held, in
   * Discord on 16 December, the viewer standing 4.2 s.
   */
  seekReady: boolean;
  /**
   * The room waiting for the host's picture after its skip to somewhere it
   * had it (seekReady): a moment, as a rule. Nobody whose own picture there
   * is in hand shows the loading screen for it until HELD_SKIP_QUIET_MS
   * (Player); the picture stays where it is with "Host is seeking…". Until
   * the room runs again, or anything else happens to it.
   */
  heldSkipWait: boolean;
  /**
   * After a skip the room went straight on from (seekReady), whether the host
   * has since said where its picture is, with it moving (its heartbeat at
   * once when it does, Player's hostSeekBeatRef). Until then the room's clock
   * runs from the skip, but the host's own seek takes a moment, and the room
   * is in truth that far behind the clock: on 12 December, in Discord, a
   * rewind of the host's into what its loader held took 0.46 s to show in
   * 4K, a viewer's picture came in 0.19 s "behind" the clock before the
   * host's word did, went 0.38 s on to it, and held 0.28 s three seconds
   * later when the word put it ahead. True otherwise.
   */
  hostMovedSinceSkip: boolean;
  /** Timestamp of the last host command — used to detect stale state on reconnect */
  lastCommandAt: number;
  /**
   * When `position` was last reported, by this client's clock.
   *
   * `position` is a snapshot, not a live value: heartbeats carry it every five
   * seconds, so by the time anyone reads it it is up to five seconds old and on
   * average half that. Anything that wants to know where the room *is* — as
   * opposed to where it was last seen — has to carry it forward, which needs
   * this. See roomPositionNow.
   */
  positionAt: number;
  /**
   * The room is waiting: its clock stands still and everybody — the host
   * included — holds where they are, because the host's picture isn't ready:
   * its stream has just started, it has a seek or a resume to load, or it has
   * stalled. The server decides, and says so with "room-waiting".
   *
   * Never for anybody else's. Viewers used to start a film before the host
   * whenever their segments arrived first; then the room waited for every
   * viewer's picture at each start, skip and resume, and for a viewer's that
   * stopped mid-film — one viewer's stuck picture held everybody. Now a viewer
   * whose picture isn't there when the room runs catches up with it (Player's
   * catchUpWithRoom).
   */
  hostWaiting: boolean;
  /**
   * What the host is switching, while the room waits for the host's stream to
   * come back for it: their own quality, or tracks this player wasn't moved
   * onto, or "reload" for anything else that rebuilt the host's stream
   * mid-film — what a player holding for the room says, rather than
   * "Buffering…" as if the wait were its own. Null otherwise, and once the
   * room runs.
   */
  hostSwitching: Switching | null;
  /**
   * Names the latest moment the room waits for the host's picture, from the
   * server — when a viewer is placed for the room's start (Player's
   * placeForRoomStart).
   */
  gatherSeq: number;
  /**
   * Whether anybody else in the room is short of picture — joining, back from
   * a pop-out, its picture stopped — as the server says ("others-loading"). A
   * player well ahead eases off the bot meanwhile: see Player's easingOffRef.
   */
  othersLoading: boolean;
  /** And whether that is the host, whose stops are the room's: the others give
   *  way to it sooner (Player's easingOffRef). */
  hostLoading: boolean;
  /**
   * Another player on this stream, sharing Discord's cache with this one, has its
   * segments whole up to `upTo` (the server's trailFor): fetched after it, the
   * ones up to there come from Discord's cache at that location, not out of
   * the bot's upload. Null with nobody to trail.
   */
  trail: { session: string; upTo: number } | null;
  /**
   * When this player heard the server had restarted, while it was playing:
   * the room it came back to was a new one, empty, and what was playing here
   * is kept — the picture goes on from what it holds — until the host says it
   * again (RESTART_HOLD_MS at most). Null otherwise. See the "state" handler.
   */
  serverRestartedAt: number | null;
  /**
   * Counts the times the room's title was ended here by the room: a stop, or
   * a restart of the server nothing carried on from. Not a title missing from
   * what a room made again says, which a host's player has it play again.
   */
  titleEndedSeq: number;
  /**
   * The host's last "play" carries on from the stream before it under the
   * host's picture (the server's play, `continues`): whoever is on the old
   * stream goes on into the new one without a rebuild — Player, carrying on.
   */
  continues: boolean;
  /**
   * The least picture in hand of every other player watching, whole seconds,
   * as the server says ("others-loading"): each fetches only so far past it
   * (Player's evenShareCap), for the bot's upload to go to whoever has least.
   * Null with nobody else; undefined from a server that doesn't say, when the
   * old rule goes (othersLoading).
   */
  othersLeastS?: number | null;
  /** True if the WebSocket closed due to authentication failure (code 1008) */
  authFailed: boolean;
  /** The activity may no longer be used here, with the server's words for why (lib/refusals): it is over for
   *  everyone in it, and has to be started again. */
  accessEnded: Refused | null;
  /** Something the server has to tell everybody here, and when it did. */
  notice: { text: string; at: number } | null;
  /** True if max reconnect attempts exhausted. `retryConnection` clears it. */
  reconnectFailed: boolean;
  /** What the host is currently browsing, or null if playing/idle */
  browseContext: string | null;
  queue: QueueItem[];
  /** Titles viewers have suggested — populated on the host's client only.
   *  Requires the server to relay "suggest" messages from a viewer to the
   *  host as a "suggestion" message: { type: "suggestion", item: {...} }. */
  suggestions: SuggestionItem[];
  /**
   * The most recent unanswered pause/resume request, on a host or co-host.
   *
   * One at a time rather than a list. Two people asking for the same thing is
   * one question, and a queue of them would be a stack of cards over somebody's
   * film — each of which is answered by the same single press.
   */
  transportRequest: TransportRequest | null;
  /** Asking an away host for the role: this player's view (lib/hostRequest). */
  hostRequest: HostRequestView | null;
  /** Everyone currently in the room, with their roles. Refreshed by the server
   *  on join, leave, and any role change. */
  participants: Participant[];
  /** Whether *this* client is a co-host (transport control, granted by the host).
   *  Always false for the host, whose rights already supersede it. */
  isCoHost: boolean;
  /**
   * Which stream this client should be playing. Null before playback starts.
   *
   * `seq` increments on every assignment, including one that repoints the same
   * variant at a new session after its owner restarted the transcode — the
   * player has to act on that even though nothing else about it changed.
   */
  variant: (StreamVariant & { seq: number }) | null;
  /** A co-host asked to advance to the next item. Only the host acts on it,
   *  since starting a title is host-only. `seq` re-fires the effect on repeats. */
  playItemRequest: { ratingKey: string; seq: number } | null;
}

/**
 * A report that shows the room standing still rather than playing.
 *
 * Carrying a position forward by wall time assumes the host is playing at 1x
 * between reports. A host whose transcode has starved reports the same number
 * every five seconds, and adding wall time to it invents progress nobody made:
 * viewers run on past a host that is frozen, then get pulled back when it
 * recovers. It has not paused — it reports `playing: true` throughout — so only
 * the numbers say so.
 *
 * Deliberately a narrow test rather than a ratio. Extrapolation can only ever
 * be one report's worth wrong and re-anchors on the next one, so there is
 * nothing to be gained by catching partial stalls and something to lose by
 * misreading a late heartbeat — which still carries real progress — as a
 * frozen one. Advancing by almost nothing over a whole interval is unambiguous.
 */
function looksStalled(advancedS: number, elapsedS: number): boolean {
  return elapsedS > 2 && advancedS < 0.5;
}

/**
 * When the room runs from, by this device's clock, by a word that it runs: the
 * start the server dated for the host's picture (`startsAt`, lib/serverClock
 * localTimeOfStart), or when the word was sent (localStartOf).
 */
function startOf(msg: Record<string, unknown>): number {
  if (typeof msg.startsAt === "number") return localTimeOfStart(msg.startsAt);
  return typeof msg.serverNow === "number" ? localStartOf(msg.serverNow) : Date.now();
}

/**
 * How long till the room starts, seconds: a start the server dated for the
 * host's picture is ahead of a player nearer the server than the host
 * (startOf); roomPositionNow counts it already.
 */
/**
 * How far on the host dates the room's start after a skip of its into what it
 * holds, ms (services/sync.ts startAllowance, said to the host with each
 * "clock"): for everybody watching to hear of it and find their picture.
 * Null till the server has said, or from a server that doesn't.
 */
let skipStartMs: number | null = null;
export function skipStartAllowanceMs(): number | null {
  return skipStartMs;
}
/**
 * How far ahead of the host's picture its pause is set, ms (services/sync.ts
 * hostPauseLeadMs, said to the host with each "clock"; lib/roomFrame). 0 with
 * nobody else watching; null till the server has said, or from a server that
 * doesn't, and the host's picture stops as it is pressed.
 */
let pauseLeadMs: number | null = null;
export function hostPauseLeadMs(): number | null {
  return pauseLeadMs;
}

export function roomStartsInS(state: Pick<SyncState, "playing" | "positionAt"> & { hostWaiting?: boolean }): number {
  if (!state.playing || !state.positionAt || state.hostWaiting) return 0;
  return Math.max(0, state.positionAt - Date.now()) / 1000;
}

/**
 * How far into the film the room is *now*, rather than at its last report.
 *
 * Mirrors the server's own interpolation, including the cap: past thirty
 * seconds without a report the room isn't playing in any useful sense — stalled,
 * buffering, or gone — and elapsed wall time stops describing it, so the last
 * confirmed position is the more honest answer.
 *
 * Except to a host catching up with the room (Player's hostCatchUpRef), which
 * hears no reports — it is the one who makes them — and keeps the room's
 * clock itself meanwhile: `capS` Infinity.
 */
export function roomPositionNow(
  state: Pick<SyncState, "position" | "playing" | "positionAt"> & { hostWaiting?: boolean },
  capS = 30,
): number {
  // Waiting for the host's picture is the room standing still — see hostWaiting.
  if (!state.playing || !state.positionAt || state.hostWaiting) return state.position;
  const elapsed = (Date.now() - state.positionAt) / 1000;
  // A start dated ahead, for when the host's picture goes (startOf): the room
  // gets to `position` then, so it is as far short of it as the time still to
  // go — which is how long a player there waits for it (roomStartsInS).
  if (elapsed < 0) return elapsed >= -START_AHEAD_MAX_MS / 1000 ? Math.max(0, state.position + elapsed) : state.position;
  if (elapsed > capS) return state.position;
  return state.position + elapsed;
}

export interface Participant {
  userId: string;
  username: string | null;
  isHost: boolean;
  isCoHost: boolean;
}

export type GotSegment = [sn: number, colo: string, askedAgoMs: number, inAgoMs: number, bytes: number, hitBytes: number];

export interface SyncActions {
  /**
   * `position` is where the room should be — normally the offset the transcode
   * was started at (resume or seek-restart), so viewers land there rather than
   * at 0:00. Omit for a plain start.
   *
   * `sessionOffset` is where the transcode itself begins, which is usually the
   * same number and isn't when the host re-announces a running session it has
   * already played some of. They are separated because the two mean different
   * things to a client that didn't start the session: one is where to seek to,
   * the other is the floor below which no segments exist.
   */
  sendPlay: (
    ratingKey: string,
    title: string,
    subtitles: boolean,
    hlsSessionId: string,
    position?: number,
    sessionOffset?: number,
    /** The tracks this stream is for — it becomes the room's default variant,
     *  and the one everybody who hasn't chosen otherwise watches. */
    audioStreamId?: number,
    subtitleStreamId?: number,
    /**
     * Whether the room should be running once it has this stream. Defaults to
     * true, which is what announcing a stream nearly always means; false is a
     * rebuild that has to be described without being started — a host seeking
     * or changing tracks while paused.
     */
    playing?: boolean,
    /** Whether the subtitle is drawn by the player rather than burned into
     *  this stream — see StreamVariant.burnedSubtitleId. */
    subtitleDrawn?: boolean,
    /** The quality ceiling the stream was started at — StreamVariant.quality. */
    quality?: number,
    /** The stream has no picture moving yet — see SyncState.hostWaiting. */
    waiting?: boolean,
    /** What the host restarted it for — see SyncState.hostSwitching. */
    switching?: Switching | null,
    /** It carries on from the stream before under the host's picture — see SyncState.continues. */
    continues?: boolean,
  ) => void;
  /**
   * `atOnce`: this player's picture stops now, as the host's does. A co-host's
   * stops with the room's answer instead — lib/pressIntent pausesAtOnce.
   */
  sendPause: (position: number, atOnce?: boolean) => void;
  /**
   * `waiting`: resumed onto a picture that isn't ready yet — the host's
   * readiness, for the room. `hold`: this player holds until the room says it
   * runs, which a resume always answers — SyncState.hostWaiting.
   */
  sendResume: (position: number, waiting?: boolean, hold?: boolean) => void;
  /** `hold`: as for sendResume. Only while the room is playing, since only
   *  then does a seek get an answer. `ready`: the host has the picture there
   *  already — see SyncState.seekReady. */
  sendSeek: (position: number, hold?: boolean, ready?: boolean, start?: boolean, startsInMs?: number) => void;
  /** Whether this player is short of picture, for the others to ease off the
   *  bot meanwhile — see SyncState.othersLoading. Said again on reconnecting. */
  sendLoading: (short: boolean) => void;
  /** Where this player's segments come from (the Cloudflare location in their
   *  answers) and the last of the stream's it has whole — see SyncState.trail. */
  /** `got`: the segments had since the last one: [number, location, ms since asked for, ms since in, bytes, of them from Discord's cache]. */
  sendHand: (colo: string | null, session: string | null, sn: number | null, inHandS?: number, got?: GotSegment[]) => void;
  /** `cause`: closing the player, or the title finishing — for the Theater Dashboard's events. */
  sendStop: (cause?: "closed" | "finished") => void;
  /** `waiting`: the host's picture isn't ready — SyncState.hostWaiting.
   *  `switching`: what it is rebuilt for, while it waits — hostSwitching. */
  /** `moving`: the picture is playing as this is read, so the server may count on from when it was sent. */
  /** `catchingUp`: the room's place, said by a host that isn't there yet — its stream isn't its to drive till it is. */
  sendHeartbeat: (position: number, playing: boolean, waiting?: boolean, switching?: Switching | null, moving?: boolean, catchingUp?: boolean) => void;
  acknowledgeTransport: (revision: number) => void;
  sendBrowse: (context: string) => void;
  /** The host's choice of "Cast in this scene", for everybody in the room (lib/castInScene). */
  sendCast: (on: boolean) => void;
  sendQueueAdd: (item: QueueItem) => void;
  sendQueueRemove: (ratingKey: string) => void;
  sendQueueClear: () => void;
  sendQueueReorder: (queue: QueueItem[]) => void;
  /** Viewer → host: suggest a title. No-op (safe to call) for the host. */
  sendSuggest: (item: SuggestionItem) => void;
  /** Host: dismiss a suggestion from the list once seen/handled. */
  sendDismissSuggestion: (ratingKey: string) => void;
  /**
   * Viewer → host and co-hosts: ask for a pause or a resume.
   *
   * Safe to call from anyone; it changes nothing on its own. The server drops
   * one sent too soon after the last, so the button need not be the only thing
   * standing between a viewer and somebody else's screen.
   */
  sendTransportRequest: (action: "pause" | "resume") => void;
  /** Host or co-host: clear the request card, whether or not it was acted on. */
  clearTransportRequest: () => void;
  /** Host: hand the host role to someone else. The sender drops to a plain viewer. */
  sendPromoteHost: (userId: string) => void;
  /** Host: grant or revoke transport control for a viewer. */
  sendSetCoHost: (userId: string, value: boolean) => void;
  /** Not the host: ask for the role (lib/hostRequest). */
  sendHostRequest: () => void;
  /** Host: answer a request for the role. `present`: by using the activity. */
  answerHostRequest: (accept: boolean) => void;
  /** A host the role was taken from while away: take it back. */
  reclaimHost: () => void;
  /** Whether this player looks away from the activity (lib/away). */
  sendActivityAway: (away: boolean) => void;
  /** Host or co-host: request a subtitle track. The host applies it. */
  /**
   * "Put me on these tracks."
   *
   * Anyone may call it. The server decides the scope: the host's choice carries
   * to everyone seeing exactly what the host sees, anyone else's moves only
   * them. The answer comes back as a `variant`.
   *
   * `drawn` says this player draws the subtitle itself, which keeps it on the
   * same stream — changing it restarts nothing. Otherwise the subtitle is
   * burned in, which takes a stream of its own. So does a `quality` ceiling,
   * which is this client's alone: the host's carries to nobody.
   */
  sendSetTracks: (audioStreamId: number, subtitleStreamId: number, drawn: boolean, quality?: number) => void;
  /** Stream owner → room: the transcode I just brought up for my variant. */
  sendVariantSession: (hlsSessionId: string, sessionOffset: number) => void;
  /** Withdraw codecs reported on joining (lib/codecs), after a stream that
   *  used them failed to decode here: this player moves onto one without. */
  sendCodecsUnsupported: (caps: Cap[]) => void;
  /** Co-host: ask the host to advance to the next item. */
  sendPlayItem: (ratingKey: string) => void;
  /**
   * Tell the room whether this client has the player open.
   *
   * Only used to order host succession — someone watching inherits before
   * someone browsing, because a host who isn't in the player can't pause, seek
   * or answer a stall, and their next move usually ends the stream for
   * everyone. Not reflected in the roster.
   */
  sendWatching: (value: boolean) => void;
  /**
   * Start reconnecting again after the automatic attempts were exhausted.
   *
   * Without this, twenty failed retries left the app permanently showing
   * "please close and restart the activity" — which, in a Discord Activity,
   * means leaving the call and coming back. A network that recovers a minute
   * later had no way to be noticed.
   */
  retryConnection: () => void;
  /**
   * Connect again now rather than at the next try of the backoff: the bot is
   * known to answer again — a stream's keep-alive just did, after a restart.
   * The tries were 15 s apart by the end of a minute's restart, and a player
   * carrying on through it needs the room for its new stream.
   */
  reconnectNow: () => void;
}

interface UseSyncOptions {
  instanceId: string | null;
  userId: string | null;
  username: string | null;
  enabled: boolean;
}

const INITIAL_STATE: SyncState = {
  connected: false,
  ratingKey: null,
  title: null,
  subtitles: false,
  playing: false,
  position: 0,
  hostDisconnected: false,
  hlsSessionId: null,
  isHost: null,
  hostUsername: null,
  suggestions: [],
  transportRequest: null,
  hostRequest: null,
  commandSeq: 0,
  stateSeq: 0,
  sessionOffset: 0,
  seekSeq: 0,
  seekByHost: true,
  seekStart: false,
  seekPlacedAt: 0,
  seekDated: false,
  seekReady: false,
  heldSkipWait: false,
  hostMovedSinceSkip: true,
  lastCommandAt: 0,
  positionAt: 0,
  hostWaiting: false,
  hostSwitching: null,
  gatherSeq: 0,
  othersLoading: false,
  hostLoading: false,
  trail: null,
  serverRestartedAt: null,
  titleEndedSeq: 0,
  continues: false,
  authFailed: false,
  accessEnded: null,
  notice: null,
  reconnectFailed: false,
  browseContext: null,
  queue: [],
  participants: [],
  isCoHost: false,
  variant: null,
  playItemRequest: null,
};

/** How long after holding for the room's answer a heartbeat reply is not
 *  taken as one — see heldForAnswerAtRef. */
const HOLD_ANSWER_GRACE_MS = 3000;

/**
 * How long what plays is kept through a server restart for the host to say it
 * again — SyncState.serverRestartedAt. The host says it once it is back in
 * the room with a stream of its own again: on 17 December that was 8 s after
 * the server was, and its stream a few seconds more.
 */
const RESTART_HOLD_MS = 60_000;

/** The server's close code for an activity that may no longer be used where it is (services/sync.ts). */
const ACCESS_ENDED_CLOSE = 4403;
/** The server's, for a connection the same account has opened another in place of (sync.ts REPLACED_CLOSE). */
const REPLACED_CLOSE = 4001;

export function useSync({ instanceId, userId, username, enabled }: UseSyncOptions): {
  state: SyncState;
  actions: SyncActions;
} {
  const [state, setState] = useState<SyncState>(INITIAL_STATE);
  /** The state as last rendered, for a message handler to decide by. */
  const stateRef = useRef(state);
  stateRef.current = state;
  const wsRef = useRef<WebSocket | null>(null);
  /**
   * The role this player was last told it has, so each change is logged once.
   * Run 29, B: the server made casey host when the host left, twice, yet
   * their page still offered "Suggest to host" and the People list showed no
   * host; nothing on the player's side said what it had been told.
   */
  const toldRoleRef = useRef<{ isHost: boolean; host: string | null } | null>(null);
  const noteRole = (isHost: boolean | undefined, host: string | null, via: string, people?: number) => {
    if (isHost === undefined) return;
    const was = toldRoleRef.current;
    if (was && was.isHost === isHost && was.host === host) return;
    toldRoleRef.current = { isHost, host };
    logEvent("Sync", isHost ? "this player is the host" : "this player is not the host", {
      via, host: host ?? "none", ...(people !== undefined ? { people } : {}),
    });
  };
  const appliedTransportRevision = useRef<number | undefined>(undefined);
  /**
   * When this client last started holding for an answer from the room — a
   * play, seek or resume of its own. A heartbeat reply sent before the room
   * heard it would otherwise say "not waiting" and let the picture go early.
   */
  const heldForAnswerAtRef = useRef(0);
  /** The newest transport revision heard from the room. */
  const knownRevisionRef = useRef<number | undefined>(undefined);
  /**
   * This player's own last pause, resume or play, until the room answers it:
   * a reply sent before the room heard it must not undo it (lib/transportFence).
   */
  const sentTransportRef = useRef<SentTransport | null>(null);
  /** The room's snapshot against this player's own word on what plays — see lib/snapshotFence. */
  const snapshotFenceRef = useRef(new SnapshotFence());
  /** Which start of the server this player last heard from — see SyncState.serverRestartedAt. */
  const serverBootRef = useRef<string | null>(null);
  /** Lets go of what was kept through a server restart once RESTART_HOLD_MS is up. */
  const restartHoldTimerRef = useRef<number | null>(null);
  const endRestartHold = () => {
    if (restartHoldTimerRef.current !== null) window.clearTimeout(restartHoldTimerRef.current);
    restartHoldTimerRef.current = null;
  };
  /** What this player last said of its picture being short — said again to a
   *  new connection, which the server knows nothing of. */
  const loadingRef = useRef(false);
  const retryRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Connects again at once, while the connection is down — see reconnectNow. */
  const connectNowRef = useRef<(() => void) | null>(null);
  // Bumped by retryConnection. It is a dependency of the connect effect, so a
  // bump tears the old socket down and starts the whole sequence again from a
  // clean attempt count — which is exactly what a manual retry should mean.
  const [reconnectNonce, setReconnectNonce] = useState(0);
  // Read at join time rather than depended on. A change here is cosmetic — it is
  // the display name in the roster — and having it in the effect's deps meant
  // any change tore the socket down mid-party and rejoined, which evicts the old
  // connection and re-broadcasts the roster for nothing.
  const usernameRef = useRef(username);
  usernameRef.current = username;

  const send = useCallback((msg: object) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
      snapshotFenceRef.current.sent((msg as { type?: string }).type);
    }
  }, []);

  /**
   * Codecs this device was kept off (lib/codecMarks), cleared here or by the
   * server: told to the room again, as many as it decodes, for it to go back
   * to the stream everyone else is on. Only these: the room was told the rest
   * on joining.
   */
  const restoreCodecs = useCallback((caps: Cap[], by: string) => {
    if (caps.length === 0) return;
    const now = playerCaps();
    const back = caps.filter((c) => now[c]);
    logEvent("Codecs", "kept off no longer: telling the room this device plays them again", { caps: caps.join(","), back: back.join(",") || "none", by });
    if (back.length) send({ type: "caps", ...Object.fromEntries(back.map((cap) => [cap, true])) });
  }, [send]);
  useEffect(() => {
    const onCleared = (e: Event) => restoreCodecs((e as CustomEvent<Cap[]>).detail ?? [], "this viewer's, in Settings");
    window.addEventListener(MARKS_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(MARKS_CLEARED_EVENT, onCleared);
  }, [restoreCodecs]);
  // 10 bits made 8 for this viewer, or as they are again (lib/tenBit).
  useEffect(() => {
    const onTenBit = () => {
      const { tenBit, hi10 } = playerCaps();
      logEvent("Codecs", tenBit ? "10-bit video as it is again, as this viewer chose" : "10-bit video made 8-bit for this viewer, as they chose");
      send({ type: "caps", tenBit, hi10 });
    };
    window.addEventListener(TEN_BIT_EVENT, onTenBit);
    return () => window.removeEventListener(TEN_BIT_EVENT, onTenBit);
  }, [send]);

  const actions: SyncActions = useMemo(
    () => ({
      // ── Transport: send, and apply to ourselves ─────────────────
      //
      // The server excludes the sender from its broadcasts, so a client never
      // hears its own commands back. sendStop has always compensated for that
      // (see its note below); the rest did not, and `playing` in particular
      // stayed at its `false` initial value on whoever was hosting, for the
      // whole session — the host announces "play" and is the one client not
      // told about it.
      //
      // That was invisible until someone else sent a command. Player.tsx
      // applies room state to the element on every command it receives:
      //
      //     if (syncState.playing && video.paused) video.play();
      //     else if (!syncState.playing && !video.paused) video.pause();
      //
      // so the moment a co-host seeked, the host — believing the room to be
      // paused, because nothing had ever told it otherwise — paused itself,
      // while the co-host, who never paused anything, played on. Same for a
      // co-host's pause and resume: every one of them stopped the host.
      //
      // Optimistically applying what we just sent is the fix, and it is the
      // truthful thing to store: we know what we asked the room to do.
      sendPlay: (
        ratingKey: string,
        title: string,
        subtitles: boolean,
        hlsSessionId: string,
        position?: number,
        sessionOffset?: number,
        audioStreamId?: number,
        subtitleStreamId?: number,
        playing = true,
        subtitleDrawn = false,
        quality = preferredQuality(),
        waiting = false,
        switching: Switching | null = null,
        continues = false,
      ) => {
        // What started this title, if a control said (lib/commandCause): the
        // first play of it only, so a rebuild says nothing.
        const cause = takePlayCause(ratingKey);
        send({
          type: "play", ratingKey, title, subtitles, hlsSessionId, position, sessionOffset,
          audioStreamId, subtitleStreamId, playing, subtitleDrawn, quality, waiting, switching,
          ...(cause ? { cause } : {}),
          ...(continues ? { continues: true } : {}),
        });
        endRestartHold();
        if (playing) heldForAnswerAtRef.current = Date.now();
        sentTransportRef.current = { playing, revision: knownRevisionRef.current, at: Date.now() };
        setState((prev) => {
          // Restarting what is already running — a track change, or a seek that
          // needed a new transcode — rather than starting something. A rebuild
          // announced as paused is still a restart: the room did not move, it
          // was simply already stopped when we rebuilt.
          const restart = prev.ratingKey === ratingKey && (prev.playing || !playing);
          return {
            ...prev,
            // What we have just told the room is playing. Leaving these out made
            // the host the one client that didn't know: the server excludes a
            // sender from its own broadcast, so nothing else was ever going to
            // tell it. With `ratingKey` null, every "is the room already running
            // this?" test on the host answered no — including the one that lands
            // a rebuild on the room's clock. So the host alone never landed, and
            // came back from each of its own track changes exactly as far behind
            // the room as that change had taken to load. It never caught up, and
            // the gaps added together over an evening.
            ratingKey,
            title,
            subtitles,
            hlsSessionId,
            // What we just told the room, which is not always "run it" — see
            // the `playing` parameter.
            playing,
            // A restart does not move the room, so it must not move our copy of
            // it either. `position` here is where this transcode was asked to
            // begin, which is behind the clock by the length of the load.
            position: restart ? prev.position : (position ?? 0),
            // A genuine start is a request, not an observation: no frame of it
            // exists yet, so there is nothing to carry forward from and 0 says
            // "don't extrapolate". Mirrors the server's positionConfirmed.
            positionAt: restart ? prev.positionAt : 0,
            sessionOffset: sessionOffset ?? position ?? 0,
            // A stream the room is to run starts with everybody together: the
            // room always answers whether it is waiting, and this player holds
            // until it does. Not one carrying on under the picture: the room
            // goes on with it and nobody waits.
            hostWaiting: !continues && (playing || waiting),
            serverRestartedAt: null,
            continues: false,
          };
        });
      },
      sendPause: (position: number, atOnce = true) => {
        send({ type: "pause", position });
        sentTransportRef.current = { playing: false, revision: knownRevisionRef.current, at: Date.now() };
        if (!atOnce) return;
        setState((prev) => ({ ...prev, playing: false, position, positionAt: Date.now(), hostWaiting: false, heldSkipWait: false }));
      },
      sendResume: (position: number, waiting?: boolean, hold = false) => {
        send({ type: "resume", position, waiting: waiting === true });
        if (hold) heldForAnswerAtRef.current = Date.now();
        sentTransportRef.current = { playing: true, revision: knownRevisionRef.current, at: Date.now() };
        setState((prev) => ({
          ...prev, playing: true, position, positionAt: Date.now(),
          // The room answers a resume with whether it is waiting; until then,
          // whoever asked to hold does.
          hostWaiting: hold || prev.hostWaiting,
          heldSkipWait: false,
        }));
      },
      // Deliberately does not touch `playing`: a seek says where, not whether.
      // `hold`: this player waits for the room to say it runs, and the room
      // waits for this host's picture — said with the seek (waiting), so the
      // server stops the clock with it rather than at the next heartbeat.
      sendSeek: (position: number, hold = false, ready = false, start = false, startsInMs?: number) => {
        const cause = takeSeekCause();
        // A start dated with the skip (the host's into what it holds): it plays then.
        const dated = !hold && ready && typeof startsInMs === "number" ? Math.round(startsInMs) : null;
        send({ type: "seek", position, ...(ready ? { ready: true } : {}), ...(hold ? { waiting: true } : {}), ...(start ? { start: true } : {}), ...(dated !== null ? { startsInMs: dated } : {}), ...(cause ? { cause } : {}) });
        if (hold) heldForAnswerAtRef.current = Date.now();
        setState((prev) => ({
          ...prev, position, positionAt: Date.now() + (dated ?? 0),
          hostWaiting: (hold && prev.playing) || prev.hostWaiting,
          heldSkipWait: hold && ready && prev.playing,
        }));
      },
      sendStop: (cause?: "closed" | "finished") => {
        send({ type: "stop", ...(cause ? { cause } : {}) });
        // Optimistically clear local playback state. The server excludes the
        // sender from the "stop" broadcast, so without this the stopping host
        // keeps a stale ratingKey and would look like a live stream to the
        // rejoin banner / host pull-in.
        setState((prev) => ({
          ...prev,
          ratingKey: null,
          title: null,
          hlsSessionId: null,
          // And the stream it named. The server tears every variant down on a
          // stop; a client that kept one held a session id for a transcode that
          // no longer exists, and the next thing it played adopted that id
          // instead of announcing itself. See announceStream.
          variant: null,
          playing: false,
          position: 0,
        }));
      },
      acknowledgeTransport: (revision: number) => { appliedTransportRevision.current = revision; },
      sendHeartbeat: (position: number, playing: boolean, waiting = false, switching: Switching | null = null, moving = false, catchingUp = false) => {
        send({
          type: "heartbeat", position, playing, waiting, transportRevision: appliedTransportRevision.current,
          // Whether its picture is moving: not while a seek of its own is
          // still on the way (SyncState.hostMovedSinceSkip).
          moving: moving && !waiting,
          ...(catchingUp ? { catchingUp: true } : {}),
          ...(waiting && switching ? { switching } : {}),
          // When it was read, by the server's clock: one that is a while
          // arriving is counted on from then rather than taken for now.
          ...(moving && !waiting && serverClockKnown() ? { sentAt: Math.round(serverNow()) } : {}),
        });
        // Kept locally too. The server excludes a sender from its own
        // broadcast, and the host is the only client that heartbeats — so the
        // host's copy of the room's position stopped updating the moment it
        // took the role, and anything reading it got a number frozen minutes
        // ago. It is reporting the room's clock, so it may as well hold it.
        setState((prev) => {
          if (prev.transportRevision !== undefined && prev.transportRevision !== appliedTransportRevision.current) return prev;
          // The same test viewers apply to the heartbeats they receive. It
          // matters here too: this is the number the host's own next rebuild
          // lands on, and a stalled host should come back where it stopped
          // rather than somewhere it never reached.
          const now = Date.now();
          const elapsed = prev.positionAt ? (now - prev.positionAt) / 1000 : 0;
          const stalled = looksStalled(position - prev.position, elapsed);
          // Whether the room waits is the room's to say ("room-waiting"): the
          // host's own picture being ready doesn't mean everybody's is.
          return { ...prev, position, playing, positionAt: stalled || prev.hostWaiting ? 0 : now };
        });
      },
      sendLoading: (short: boolean) => {
        loadingRef.current = short;
        send({ type: "loading", value: short });
      },
      sendHand: (colo: string | null, session: string | null, sn: number | null, inHandS?: number, got?: GotSegment[]) =>
        send({ type: "hand", colo, session, sn, ...(inHandS !== undefined ? { inHandS } : {}), ...(got?.length ? { got } : {}) }),
      sendBrowse: (context: string) => send({ type: "browse", context }),
      sendCast: (on: boolean) => send({ type: "cast", on }),
      sendQueueAdd: (item: QueueItem) => send({ type: "queue-add", item }),
      sendQueueRemove: (ratingKey: string) => send({ type: "queue-remove", ratingKey }),
      sendQueueClear: () => send({ type: "queue-clear" }),
      sendQueueReorder: (queue: QueueItem[]) => send({ type: "queue-reorder", queue }),
      sendSuggest: (item: SuggestionItem) => send({ type: "suggest", item }),
      sendDismissSuggestion: (ratingKey: string) => send({ type: "suggest-dismiss", ratingKey }),
      sendTransportRequest: (action: "pause" | "resume") =>
        send({ type: "request-transport", action }),
      // Local only: the request never became room state, so there is nothing to
      // tell anyone about putting it down.
      clearTransportRequest: () => setState((prev) => ({ ...prev, transportRequest: null })),
      sendPromoteHost: (targetUserId: string) => send({ type: "promote-host", userId: targetUserId }),
      sendSetCoHost: (targetUserId: string, value: boolean) =>
        send({ type: "set-cohost", userId: targetUserId, value }),
      sendHostRequest: () => send({ type: "host-request" }),
      answerHostRequest: (accept: boolean) => send({ type: "host-request-answer", accept }),
      reclaimHost: () => send({ type: "host-reclaim" }),
      sendActivityAway: (away: boolean) => send({ type: "activity-away", away }),
      // The viewer's own quality goes with every track change, unasked: the
      // server takes a missing one as "no ceiling", so a subtitle change would
      // otherwise put them back on the full-rate stream.
      sendSetTracks: (audioStreamId: number, subtitleStreamId: number, drawn: boolean, quality = preferredQuality()) =>
        send({ type: "set-tracks", audioStreamId, subtitleStreamId, drawn, quality }),
      sendVariantSession: (hlsSessionId: string, sessionOffset: number) =>
        send({ type: "variant-session", hlsSessionId, sessionOffset }),
      sendCodecsUnsupported: (caps: Cap[]) =>
        send({ type: "caps", ...Object.fromEntries(caps.map((cap) => [cap, false])) }),
      sendPlayItem: (ratingKey: string) => send({ type: "play-item", ratingKey }),
      sendWatching: (value: boolean) => send({ type: "watching", value }),
      retryConnection: () => {
        retryRef.current = 0;
        setState((prev) => ({ ...prev, reconnectFailed: false }));
        setReconnectNonce((n) => n + 1);
      },
      reconnectNow: () => connectNowRef.current?.(),
    }),
    [send],
  );

  // A screen that stops showing HDR — HDR switched off, or the window taken
  // to a screen in SDR — takes back "hdr", which moves this player onto a
  // stream the server tone-mapped for it (codecs.ts Caps.hdr). Coming the
  // other way it stays where it is: SDR shows as it should on any screen, and
  // the room is told on joining again.
  useEffect(() => {
    if (!enabled) return;
    const screen = hdrScreenQuery();
    if (!screen) return;
    const onChange = () => {
      if (!screen.matches) send({ type: "caps", hdr: false });
    };
    screen.addEventListener?.("change", onChange);
    return () => screen.removeEventListener?.("change", onChange);
  }, [enabled, send]);

  useEffect(() => {
    let active = true;

    if (!enabled || !instanceId || !userId) return;

    /** Over, and said so: nothing dials again from here. */
    const accessEnded = (why: Refused) => {
      active = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      logEvent("Sync", "the activity ended: it may no longer be used here", { why: why.code });
      // Nothing is playing here any more, for the presence too.
      setState({ ...INITIAL_STATE, accessEnded: why });
    };

    function connect() {
      const token = getSessionToken();
      if (!token) return;

      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${location.host}/ws?token=${encodeURIComponent(token)}`);
      wsRef.current = ws;
      // The server's clock by round trip (lib/serverClock): a few asks once
      // joined, then every five seconds — a clock set between two asks is
      // read wrong till the next, and a host's heartbeats with it (every 15
      // until 16 December).
      let clockAsks = 0;
      const askClock = () => {
        if (!active || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) return;
        // With the shortest trip read so far, for the server to date a start
        // by the host's way to it (services/sync.ts hostStartsAt).
        const rttMs = shortestRoundTripMs();
        // And how long its player takes to find a picture after a skip, for
        // a start after one to be dated for it too (startAllowance).
        const findMs = usualFindMs(recentSeeksMs());
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "clock", t0: Date.now(), ...(rttMs !== null ? { rttMs } : {}), ...(findMs !== null ? { findMs } : {}) }));
        }
        clockAsks += 1;
        window.setTimeout(askClock, clockAsks < 5 ? 500 : 5_000);
      };

      let opened = false;
      ws.addEventListener("open", () => {
        if (!active) return;
        opened = true;
        window.setTimeout(askClock, 1_000);
        retryRef.current = 0;
        appliedTransportRevision.current = undefined;
        snapshotFenceRef.current.opened();
        ws.send(
          JSON.stringify({
            type: "join",
            sessionToken: token,
            instanceId,
            userId,
            username: usernameRef.current,
            // What this player may be sent beyond H.264 and AAC — see the
            // server's mayStart: hevc, av1, opus, flac, ac3, eac3, hdr and
            // av1Encode.
            ...playerCaps(),
            // Which browser, for the quality kept for it (lib/quality setSittingSink).
            device: navigator.userAgent.slice(0, 200),
          }),
        );
        setSittingSink((sitting) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "sitting", value: sitting }));
        });
        if (loadingRef.current) ws.send(JSON.stringify({ type: "loading", value: true }));
        setState((prev) => ({ ...prev, connected: true, hostDisconnected: false }));
      });

      ws.addEventListener("message", (event) => {
        if (!active) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }

        // The server's time, for what other devices are shown — see serverClock.
        if (typeof msg.serverNow === "number") noteServerTime(msg.serverNow);
        if (typeof msg.transportRevision === "number") {
          knownRevisionRef.current = Math.max(knownRevisionRef.current ?? msg.transportRevision, msg.transportRevision);
          setState((prev) => ({ ...prev, transportRevision: msg.transportRevision as number }));
        }
        switch (msg.type) {
          case "clock":
            if (typeof msg.t0 === "number" && typeof msg.serverNow === "number") noteRoundTrip(msg.t0, msg.serverNow);
            skipStartMs = typeof msg.skipStartMs === "number" && Number.isFinite(msg.skipStartMs) ? msg.skipStartMs : null;
            pauseLeadMs = typeof msg.pauseLeadMs === "number" && Number.isFinite(msg.pauseLeadMs) ? msg.pauseLeadMs : null;
            break;
          case "transport-state": {
            const revision = typeof msg.transportRevision === "number" ? msg.transportRevision : undefined;
            const sent = sentTransportRef.current;
            if (transportReply(sent, revision, Boolean(msg.playing), Date.now(), HOLD_ANSWER_GRACE_MS) === "stale") {
              logEvent("Sync", "a reply from before this player's own pause or resume, not taken", {
                said: msg.playing ? "playing" : "paused",
                revision: revision ?? "none",
                sentAtRevision: sent?.revision ?? "none",
                sinceSentMs: sent ? Date.now() - sent.at : "n/a",
              });
              break;
            }
            if (answersSent(sent, revision)) sentTransportRef.current = null;
            if (!msg.playing && typeof msg.position === "number") {
              logEvent("Sync", "the room's answer: paused", { atS: Number(msg.position.toFixed(3)), revision: revision ?? "none" });
            }
            setState((prev) => ({
              ...prev,
              playing: Boolean(msg.playing),
              // The reply to a pause says where the room stops: for a
              // co-host's, a trip ahead of where its picture was (lib/roomFrame).
              ...(!msg.playing && typeof msg.position === "number" && Number.isFinite(msg.position)
                ? { position: msg.position, positionAt: Date.now() }
                : {}),
              // The reply to a heartbeat says whether the room is waiting too,
              // which mends a "room-waiting" that went missing.
              ...(typeof msg.waiting === "boolean" && Date.now() - heldForAnswerAtRef.current > HOLD_ANSWER_GRACE_MS
                ? { hostWaiting: msg.waiting }
                : {}),
            }));
            break;
          }
          case "state": {
            if (msg.sitting) adoptSitting(msg.sitting);
            // What the host has set for everybody, before this one came.
            castFromRoom((msg.cast as RoomCast | null | undefined) ?? null, true);
            // Every device's codec marks cleared on the server since this one
            // last heard: what it was kept off, the room may give it again.
            if (typeof msg.codecMarksResetAt === "number") restoreCodecs(forgetMarksBefore(msg.codecMarksResetAt), "the server cleared every device's");
            const roster = (msg.participants as Participant[]) || [];
            noteRole(
              roster.find((p) => p.userId === userId)?.isHost,
              roster.find((p) => p.isHost)?.username ?? null,
              "state",
              roster.length,
            );
            // The room from before this player's own word on what plays — see
            // lib/snapshotFence. Its roster, queue and the rest are taken; what
            // plays, where and whether, and the stream, stay as this player
            // said: the room's answers to that come after this.
            const saidSince = snapshotFenceRef.current.arrived();
            if (saidSince) {
              logEvent("Sync", "the room's snapshot came after this player's own word on what plays, keeping that", {
                roomRatingKey: (msg.ratingKey as string) || "none",
                roomPlaying: Boolean(msg.playing),
              });
            }
            /**
             * The server restarted: the room this player is back in was made
             * again, and has nothing in it. What was playing here goes on from
             * what the player holds until the host says it again — carrying on
             * into a new stream under its picture (Player) — rather than being
             * taken for the room stopping. On 17 December the empty room closed
             * Blah's player 12 s after the server came back, at 1419.09 with
             * 45 s in hand, and it came back on the host's new stream at
             * 1408.92: 10.2 s seen twice, after 11.4 s of loading.
             */
            const boot = typeof msg.boot === "string" ? msg.boot : null;
            const restarted = boot !== null && serverBootRef.current !== null && boot !== serverBootRef.current;
            if (boot !== null) serverBootRef.current = boot;
            if (msg.ratingKey) endRestartHold();
            const had = stateRef.current;
            const keepThroughRestart = (restarted || had.serverRestartedAt !== null) && !msg.ratingKey && !!had.ratingKey;
            if (keepThroughRestart && had.serverRestartedAt === null) {
              logEvent("Sync", "the server restarted: what plays here goes on until the host says it again", {
                ratingKey: had.ratingKey ?? "none",
                playing: had.playing,
                session: had.hlsSessionId?.substring(0, 8) ?? "none",
                keepS: RESTART_HOLD_MS / 1000,
              });
              endRestartHold();
              restartHoldTimerRef.current = window.setTimeout(() => {
                restartHoldTimerRef.current = null;
                if (!active) return;
                logWarn("Sync", "nobody said what plays after the server restarted: the room is empty");
                setState((prev) => (prev.serverRestartedAt === null ? prev : {
                  ...prev,
                  ratingKey: null,
                  title: null,
                  playing: false,
                  position: 0,
                  positionAt: Date.now(),
                  hostWaiting: false,
                  hostSwitching: null,
                  hlsSessionId: null,
                  sessionOffset: 0,
                  variant: null,
                  commandSeq: prev.commandSeq + 1,
                  titleEndedSeq: prev.titleEndedSeq + 1,
                  serverRestartedAt: null,
                  continues: false,
                }));
              }, RESTART_HOLD_MS);
            }
            setState((prev) => {
              if (keepThroughRestart && prev.ratingKey) {
                const roster = (msg.participants as Participant[]) || [];
                return {
                  ...prev,
                  serverRestartedAt: prev.serverRestartedAt ?? Date.now(),
                  stateSeq: prev.stateSeq + 1,
                  transportRevision: prev.transportRevision,
                  hostUsername: (msg.hostUsername as string) || prev.hostUsername,
                  participants: roster,
                  isCoHost: roster.find((p) => p.userId === userId)?.isCoHost ?? false,
                  isHost: roster.find((p) => p.userId === userId)?.isHost ?? prev.isHost,
                };
              }
              const next: SyncState = {
                ...prev,
                ratingKey: (msg.ratingKey as string) || null,
                title: (msg.title as string) || null,
                subtitles: Boolean(msg.subtitles),
                playing: Boolean(msg.playing),
                position: (msg.position as number) ?? 0,
                positionAt: Date.now(),
                hostWaiting: msg.waiting === true,
                // Joining while the host's stream is rebuilt mid-film.
                hostSwitching: msg.waiting === true ? switchingOf(msg.switching) : null,
                gatherSeq: typeof msg.gather === "number" ? msg.gather : prev.gatherSeq,
                hlsSessionId: (msg.hlsSessionId as string) || null,
                sessionOffset: (msg.sessionOffset as number) ?? 0,
                commandSeq: prev.commandSeq + 1,
                stateSeq: prev.stateSeq + 1,
                lastCommandAt: (msg.lastCommandAt as number) ?? Date.now(),
                browseContext: (msg.browseContext as string) || null,
                queue: (msg.queue as QueueItem[]) || [],
                // The stream a joiner lands on — the host's. Absent from an older
                // server, in which case the player falls back to hlsSessionId.
                // An explicit null means nothing is playing, and has to be taken
                // as such: keeping the last one left a reconnecting client holding
                // a stream id the room had already torn down. Only a server that
                // doesn't send the field at all — which this one always does —
                // falls back to what we had.
                variant:
                  msg.variant === undefined
                    ? prev.variant
                    : msg.variant === null
                      ? null
                      : {
                          ...(msg.variant as Omit<StreamVariant, "isOwner"> & { isOwner: boolean }),
                          // Absent from a server older than quality ceilings.
                          quality: ((msg.variant as { quality?: number }).quality) ?? 0,
                          seq: (prev.variant?.seq ?? 0) + 1,
                        },
                hostUsername: (msg.hostUsername as string) || prev.hostUsername,
                participants: (msg.participants as Participant[]) || [],
                isCoHost:
                  ((msg.participants as Participant[]) || []).find((p) => p.userId === userId)
                    ?.isCoHost ?? false,
                // Taken from the roster for the same reason isCoHost is. Without
                // it a client that reconnects after being promoted — its socket
                // blipped at the same moment the previous host's dropped — is
                // told it is the host by the roster and ignores it, then sits
                // there with no transport controls over a room it owns.
                isHost:
                  ((msg.participants as Participant[]) || []).find((p) => p.userId === userId)
                    ?.isHost ?? prev.isHost,
                serverRestartedAt: null,
                // Back after the host carried on into a new stream: this
                // player, still on the old one, goes on into it the same way.
                continues: msg.continues === true,
              };
              return keepOwnWord(next, prev, saidSince);
            });
            break;
          }
          case "codec-marks-reset": {
            if (typeof msg.at === "number") restoreCodecs(forgetMarksBefore(msg.at), "the server cleared every device's");
            break;
          }
          case "others-loading": {
            const othersLoading = msg.value === true;
            const hostLoading = msg.host === true;
            const t = msg.trail as { session?: unknown; upTo?: unknown } | null | undefined;
            const trail = t && typeof t.session === "string" && typeof t.upTo === "number" ? { session: t.session, upTo: t.upTo } : null;
            const othersLeastS = !("least" in msg) ? undefined : typeof msg.least === "number" && Number.isFinite(msg.least) ? msg.least : null;
            setState((prev) => (prev.othersLoading === othersLoading && prev.hostLoading === hostLoading &&
              prev.trail?.session === trail?.session && prev.trail?.upTo === trail?.upTo && prev.othersLeastS === othersLeastS
              ? prev
              : { ...prev, othersLoading, hostLoading, trail, othersLeastS }));
            break;
          }
          case "host-request": {
            const hostRequest = fromHostRequest(msg as Record<string, unknown>, Date.now());
            setState((prev) => ({ ...prev, hostRequest }));
            break;
          }
          case "participants": {
            const participants = (msg.participants as Participant[]) || [];
            noteRole(
              participants.find((p) => p.userId === userId)?.isHost,
              participants.find((p) => p.isHost)?.username ?? null,
              "roster",
              participants.length,
            );
            setState((prev) => ({
              ...prev,
              participants,
              // Re-derive our own role from the roster so a revoked co-host
              // loses their controls without needing a separate message. Do
              // the same for host status: a roster is authoritative after a
              // reconnect, and relying only on a separate host-changed event
              // could leave the local role stale if those messages raced.
              isCoHost: participants.find((p) => p.userId === userId)?.isCoHost ?? false,
              isHost: participants.find((p) => p.userId === userId)?.isHost ?? prev.isHost,
            }));
            break;
          }
          case "cohost-changed":
            setState((prev) => ({ ...prev, isCoHost: Boolean(msg.isCoHost) }));
            break;
          case "variant":
            // Which stream to play. Arrives on assignment and again whenever
            // its owner repoints it at a new transcode, so `seq` moves even
            // when nothing but the session id has.
            //
            // Not one for a title while nothing plays here: that is the
            // stream a stop has just ended, said again by the server in
            // answer to something sent before the stop (see sendStop) — and
            // the next title took it up, session, tracks and all.
            setState((prev) => (prev.ratingKey === null && typeof msg.ratingKey === "string" ? prev : {
              ...prev,
              variant: {
                ratingKey: (msg.ratingKey as string) ?? null,
                variantKey: msg.variantKey as string,
                audioStreamId: (msg.audioStreamId as number) ?? 0,
                subtitleStreamId: (msg.subtitleStreamId as number) ?? 0,
                burnedSubtitleId: (msg.burnedSubtitleId as number) ?? 0,
                quality: (msg.quality as number) ?? 0,
                hlsSessionId: (msg.hlsSessionId as string) || null,
                sessionOffset: (msg.sessionOffset as number) ?? 0,
                isOwner: Boolean(msg.isOwner),
                seq: (prev.variant?.seq ?? 0) + 1,
              },
            }));
            break;
          case "play-item":
            setState((prev) => ({
              ...prev,
              playItemRequest: {
                ratingKey: msg.ratingKey as string,
                seq: (prev.playItemRequest?.seq ?? 0) + 1,
              },
            }));
            break;
          case "play":
            endRestartHold();
            setState((prev) => ({
              ...prev,
              serverRestartedAt: null,
              // Carrying on from the stream before under the host's picture.
              continues: msg.continues === true,
              ratingKey: (msg.ratingKey as string) || null,
              title: (msg.title as string) || null,
              subtitles: Boolean(msg.subtitles),
              hlsSessionId: (msg.hlsSessionId as string) || null,
              sessionOffset: (msg.sessionOffset as number) ?? 0,
              // An announcement isn't always "run it": a host that rebuilds while
              // paused announces the new stream paused. Taken as playing
              // regardless, it started everyone else's picture while the host's
              // sat still. Absent, from an older server, it means playing.
              playing: msg.playing !== false,
              // Somebody's picture hasn't started yet — see hostWaiting.
              hostWaiting: msg.waiting === true,
              hostSwitching: switchingOf(msg.switching),
              gatherSeq: typeof msg.gather === "number" ? msg.gather : prev.gatherSeq,
              // Non-zero when the host resumed from history or restarted the
              // transcode at a seek target; 0 for a plain start.
              position: (msg.position as number) ?? 0,
              // A restart carries the room's live clock, so it keeps running
              // from here. A genuine start carries the offset a transcode was
              // asked for, which nothing is playing yet — carrying that forward
              // means chasing a position the host hasn't reached, into a
              // transcode that hasn't produced it. Same rule as the server's
              // positionConfirmed; 0 means "don't extrapolate this".
              positionAt:
                prev.playing && prev.ratingKey === ((msg.ratingKey as string) || null)
                  ? Date.now()
                  : 0,
              hostDisconnected: false,
              hostMovedSinceSkip: true,
              heldSkipWait: false,
              commandSeq: prev.commandSeq + 1,
              browseContext: null,
            }));
            break;
          case "pause":
            setState((prev) => ({
              ...prev,
              playing: false,
              position: (msg.position as number) ?? prev.position,
              positionAt: Date.now(),
              hostWaiting: false,
              hostMovedSinceSkip: true,
              heldSkipWait: false,
              commandSeq: prev.commandSeq + 1,
            }));
            break;
          case "resume":
            setState((prev) => ({
              ...prev,
              playing: true,
              position: (msg.position as number) ?? prev.position,
              // From when the host starts on it (startOf).
              positionAt: startOf(msg),
              hostWaiting: msg.waiting === true,
              hostMovedSinceSkip: true,
              heldSkipWait: false,
              gatherSeq: typeof msg.gather === "number" ? msg.gather : prev.gatherSeq,
              commandSeq: prev.commandSeq + 1,
            }));
            break;
          case "room-waiting": {
            // The room stopping for somebody's picture, or starting again —
            // see hostWaiting. The position is where it stands still, or where
            // it starts from; the clock runs from now.
            const waiting = msg.waiting === true;
            setState((prev) => ({
              ...prev,
              hostWaiting: waiting,
              // The wait for the host's picture after its skip goes on, or is over.
              heldSkipWait: waiting && prev.heldSkipWait,
              // Standing still, or run from the host's picture: nothing more to hear.
              hostMovedSinceSkip: true,
              // The room running again is the host's stream back. Said with
              // the wait when the host's stream is rebuilt mid-film.
              hostSwitching: waiting ? switchingOf(msg.switching) ?? prev.hostSwitching : null,
              gatherSeq: typeof msg.gather === "number" ? msg.gather : prev.gatherSeq,
              position: typeof msg.position === "number" ? msg.position : prev.position,
              positionAt: waiting ? 0 : startOf(msg),
            }));
            break;
          }
          case "seek": {
            // The host holding for its own skip: the room waits for its
            // picture from now, stood at the place (RoomState.hostWaiting).
            // Said with the seek, so nothing here runs the clock from the skip
            // in the moment before the "room-waiting" that follows it.
            const waits = msg.waiting === true;
            // The host's skip into what it holds, its start dated with it.
            const dated = !waits && typeof msg.startsAt === "number";
            setState((prev) => ({
              ...prev,
              position: (msg.position as number) ?? prev.position,
              positionAt: waits ? 0 : dated ? localTimeOfStart(msg.startsAt as number) : typeof msg.serverNow === "number" ? localStartOf(msg.serverNow) : Date.now(),
              commandSeq: prev.commandSeq + 1,
              seekSeq: prev.seekSeq + 1,
              seekByHost: msg.byHost !== false,
              seekStart: msg.start === true,
              seekPlacedAt: typeof msg.serverNow === "number" ? localTimeOf(msg.serverNow) : Date.now(),
              seekDated: dated,
              seekReady: msg.ready === true,
              // Waited for, the room runs from the host's picture: nothing
              // more to hear. Dated, the room runs from the date.
              hostMovedSinceSkip: waits || dated || msg.ready !== true,
              ...(waits ? { hostWaiting: true } : dated ? { hostWaiting: false } : {}),
              heldSkipWait: waits && msg.ready === true,
              hostSwitching: null,
            }));
            break;
          }
          case "stop":
            endRestartHold();
            setState((prev) => ({
              ...prev,
              serverRestartedAt: null,
              titleEndedSeq: prev.titleEndedSeq + 1,
              continues: false,
              ratingKey: null,
              title: null,
              hlsSessionId: null,
              // Same reasoning as sendStop above: the stream is gone, so the
              // variant naming it has to go too.
              variant: null,
              sessionOffset: 0,
              playing: false,
              position: 0,
              hostWaiting: false,
              heldSkipWait: false,
              hostSwitching: null,
              commandSeq: prev.commandSeq + 1,
              browseContext: null,
              // `queue` is deliberately left alone — the server keeps it across
              // a stop now, and clearing it here would put this client out of
              // step with the room the moment anything was queued.
            }));
            break;
          case "heartbeat": {
            // Placed when the server sent it, not when it came: the way here is
            // counted too, as the server counts the host's way to it (sentAt),
            // so the room is read to within hundredths (lib/serverClock
            // localTimeOf; 3 December, within 0.15 s) — however late it came.
            const heardAt = Date.now();
            const sentAt = typeof msg.serverNow === "number" ? localTimeOf(msg.serverNow, heardAt) : heardAt;
            // Where the room will be at a start it dated, still to come: from
            // then (startOf), as the "room-waiting" that started it says.
            const placedAt = typeof msg.startsAt === "number" ? localTimeOfStart(msg.startsAt, heardAt) : sentAt;
            // Too old to say where the room is now: the next one will.
            if (messageTooOld(sentAt, heardAt)) {
              logEvent("Sync", "a heartbeat too old to go by, not taken", { lateMs: heardAt - sentAt });
              break;
            }
            // Only update position — no commandSeq bump, so drift correction won't fire
            setState((prev) => {
              const reported = (msg.position as number) ?? prev.position;
              // Between the two reports as sent, not as heard: one held up on
              // the way would otherwise read as the room standing still.
              const elapsed = prev.positionAt ? (placedAt - prev.positionAt) / 1000 : 0;
              const stalled = looksStalled(reported - prev.position, elapsed);
              const waiting = msg.waiting === true;
              return {
                ...prev,
                position: reported,
                // 0 means "don't carry this forward" — see roomPositionNow and
                // looksStalled. Every heartbeat decides again, so a stall costs
                // the extrapolation only for as long as it lasts. The first
                // report after the host stops waiting runs from here, though it
                // is bound to look stalled: the room stood still on purpose.
                positionAt: waiting || (stalled && !prev.hostWaiting) ? 0 : placedAt,
                hostWaiting: waiting,
                heldSkipWait: waiting && prev.heldSkipWait,
                // The host's picture moving where it skipped to — said by the
                // host (absent, from a server before it, taken as so).
                hostMovedSinceSkip: prev.hostMovedSinceSkip || (!waiting && msg.moving !== false),
                playing: msg.playing !== false,
                // Self-heal: if our "what's playing" state was cleared (e.g. a stray
                // stop during a host handoff), recover it from the heartbeat so the
                // rejoin path works again. Only fill when missing, to avoid churn
                // and spurious re-navigation while already watching.
                ...(prev.ratingKey == null && msg.ratingKey
                  ? {
                      ratingKey: msg.ratingKey as string,
                      title: (msg.title as string) || null,
                      subtitles: Boolean(msg.subtitles),
                      hlsSessionId: (msg.hlsSessionId as string) || null,
                      sessionOffset: (msg.sessionOffset as number) ?? 0,
                    }
                  // The session id can go missing on its own — a stray stop, or a
                  // heartbeat that arrived before the "play" that announced the
                  // restart. Without it a viewer has nothing to attach hls.js to
                  // and sits on black with the room playing around them.
                  : prev.hlsSessionId == null && msg.hlsSessionId
                    ? {
                        hlsSessionId: msg.hlsSessionId as string,
                        sessionOffset: (msg.sessionOffset as number) ?? prev.sessionOffset,
                      }
                    : {}),
              };
            });
            break;
          }
          case "cast":
            castFromRoom({ on: msg.on === true, at: Number(msg.at) || 0 }, false);
            break;
          case "browse":
            setState((prev) => ({
              ...prev,
              browseContext: (msg.context as string) || null,
            }));
            break;
          case "host-info":
            setState((prev) => ({
              ...prev,
              hostUsername: (msg.hostUsername as string) || null,
            }));
            break;
          case "queue-updated":
            setState((prev) => ({
              ...prev,
              queue: (msg.queue as QueueItem[]) || [],
            }));
            break;
          case "suggestion": {
            const suggestion = msg.item as SuggestionItem | undefined;
            if (!suggestion?.ratingKey) break;
            setState((prev) => ({
              ...prev,
              // Oldest out once full, and never the same title twice — so a
              // viewer pressing Suggest repeatedly moves their entry rather
              // than stacking copies of it on the host's screen.
              suggestions: [
                ...prev.suggestions.filter((e) => e.ratingKey !== suggestion.ratingKey),
                suggestion,
              ].slice(-MAX_SUGGESTIONS),
            }));
            break;
          }
          case "transport-request": {
            const action = msg.action;
            if (action !== "pause" && action !== "resume") break;
            setState((prev) => ({
              ...prev,
              transportRequest: {
                action,
                fromUsername: typeof msg.fromUsername === "string" ? msg.fromUsername : "Someone",
                fromUserId: typeof msg.fromUserId === "string" ? msg.fromUserId : "",
                at: Date.now(),
              },
            }));
            break;
          }
          case "suggestion-dismissed":
            setState((prev) => ({
              ...prev,
              suggestions: prev.suggestions.filter((s) => s.ratingKey !== msg.ratingKey),
            }));
            break;
          case "access-ended":
            accessEnded({ code: String(msg.code ?? ""), message: String(msg.message ?? "") });
            break;
          case "notice":
            if (typeof msg.text === "string" && msg.text) setState((prev) => ({ ...prev, notice: { text: String(msg.text), at: Date.now() } }));
            break;
          case "host-reconnected":
            setState((prev) => ({ ...prev, hostDisconnected: false }));
            break;
          case "host-promoted":
            noteRole(true, (msg.hostUsername as string) || null, "host-promoted");
            setState((prev) => ({
              ...prev,
              isHost: true,
              // Host rights supersede co-host; clear it so the UI doesn't
              // briefly show both badges before the roster arrives.
              isCoHost: false,
              hostDisconnected: false,
              hostUsername: (msg.hostUsername as string) || prev.hostUsername,
            }));
            break;
          case "host-changed":
            noteRole(false, (msg.hostUsername as string) || null, "host-changed");
            setState((prev) => ({
              ...prev,
              isHost: false,
              hostDisconnected: false,
              hostUsername: (msg.hostUsername as string) || prev.hostUsername,
            }));
            break;
        }
      });

      ws.addEventListener("close", (event) => {
        if (!active) return;
        // An old one of this page's, closing after the next was opened.
        if (wsRef.current && wsRef.current !== ws) return;
        wsRef.current = null;
        // Nobody to ease off the bot for, as far as this player can know.
        setState((prev) => ({ ...prev, connected: false, othersLoading: false, hostLoading: false, trail: null, othersLeastS: undefined }));

        // Close code 1008 = policy violation (auth failure) — don't retry,
        // the session token is invalid and reconnecting will loop forever
        if (event.code === 1008) {
          console.error("[Sync] Auth failure (1008), not reconnecting:", event.reason);
          setState((prev) => ({ ...prev, authFailed: true }));
          return;
        }

        if (event.code === ACCESS_ENDED_CLOSE) return;

        // Dialling again would put the newer one out, which would dial again.
        if (event.code === REPLACED_CLOSE) {
          logEvent("Sync", "the same account has the activity open somewhere else, which has taken over");
          leaveStreamsRunning();
          accessEnded({ code: "opened-elsewhere", message: "You opened this activity on another device or in another window. Select Try again to continue here instead." });
          return;
        }

        // Turned away before it opened: a socket can't say why, so the server
        // is asked. It ended while this page was away, perhaps, and dialling
        // on would end in "couldn't reconnect".
        if (!opened && retryRef.current > 0) {
          void apiGet("/api/access").catch((err: unknown) => {
            const why = endedBy(err);
            if (why && active) accessEnded(why);
          });
        }

        // Cap reconnect attempts to prevent infinite loops
        if (retryRef.current >= MAX_RECONNECT_ATTEMPTS) {
          console.error("[Sync] Max reconnect attempts reached, giving up");
          setState((prev) => ({ ...prev, reconnectFailed: true }));
          return;
        }

        // Reconnect with exponential backoff, jittered.
        //
        // Without the jitter every client in the room retries on the same
        // schedule — they were all disconnected by the same event, so they all
        // start their timers within milliseconds of each other. The server then
        // takes the whole room's reconnects, joins and state sends in one burst
        // at 1s, again at 2s, again at 4s. Spreading each delay by ±25% costs
        // nothing and turns the burst back into arrivals.
        const base = Math.min(1000 * Math.pow(2, retryRef.current), 15000);
        const delay = Math.round(base * (0.75 + Math.random() * 0.5));
        retryRef.current++;
        retryTimerRef.current = setTimeout(connect, delay);
      });

      ws.addEventListener("error", () => {
        // close event will fire after this, triggering reconnect
      });
    }

    connect();
    connectNowRef.current = () => {
      const ws = wsRef.current;
      if (!active || (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING))) return;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      logEvent("Sync", "the bot answers again: connecting to the room now, not at the next try");
      connect();
    };

    return () => {
      active = false;
      connectNowRef.current = null;
      endRestartHold();
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [enabled, instanceId, userId, reconnectNonce]);

  return { state, actions };
}
