import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import Hls, { M3U8Parser, type LevelDetails } from "hls.js";
import { Controls, PlayerTopBar, type ControlsHandle } from "./Controls";
import { useCastList } from "./CastInScene";
import { castFound, castNow, useCastInScene, useCastShown, type CastPerson } from "../lib/castInScene";
import { StatsOverlay } from "./StatsOverlay";
import { TrackSwitcher } from "./TrackSwitcher";
import { QueuePanel } from "./QueuePanel";
import { NextUpButton } from "./NextUpButton";
import { EndCard } from "./EndCard";
import { PeoplePanel } from "./PeoplePanel";
import { SkipMarkerButton } from "./SkipMarkerButton";
import { TransportRequestCard } from "./TransportRequestCard";
import { SubtitleLayer } from "./SubtitleLayer";
import { PictureSubtitleLayer } from "./PictureSubtitleLayer";
import { StyledSubtitleLayer } from "./StyledSubtitleLayer";
import { SubtitleSettings } from "./SubtitleOffset";
import { ZoomPanel } from "./ZoomPanel";
import { hlsMasterUrl, pingSession, stopSession, getSessionToken, fetchPlayedThreshold, fetchMeta, fetchSiblingEpisodes, invalidateMeta, versionOf, fetchSessionVersion, mediaIndexHolding, audioLanguage } from "../lib/api";
import { formatMediaTitle } from "../lib/format";
import { logEvent, logWarn, logError } from "../lib/log";
import { takePageStalls, watchPageStalls } from "../lib/pageStalls";
import { memoryShortAtBytes } from "../lib/memoryCeiling";
import {
  DepthWatch, TEN_BIT_TICKS, declineTenBit, decodingOf, depthRecord, eightBitOf, mayAskTenBit, setTenBitTranscoded, tenBitCause,
} from "../lib/tenBit";
import { capsUsed, frameTransfer, hdrScreen, hdrScreenQuery, markUnplayable, type Cap } from "../lib/codecs";
import { cantKeepUp, DROP_TICK_S, nextDropRun, paintRate, type DropTick } from "../lib/frameDrops";
import { lookVerdict, STUCK_TICK_S, stuckLongEnough, stuckSince, type PictureLook } from "../lib/stuckPicture";
import { splitCodecs } from "../lib/codecName";
import { loadVolume, saveVolume, VOLUME_CHOSEN_EVENT } from "../lib/volume";
import { readSameLanguageAhead, readSubtitlesAhead } from "../lib/subtitleReadAhead";
import { plainLinesDraw } from "../lib/subtitleCues";
import {
  beginQualitySession,
  carryQualityTo,
  lowerQualityFor,
  preferredQuality,
  qualityChangesStream,
  qualityForTracks,
  qualityLabel,
  endQualitySession,
  setPreferredQuality,
  usePreferredQuality,
} from "../lib/quality";
import { readStreamNotes, type StreamNotes } from "../lib/streamNotes";
import { getLevel, setLevel, MAX_LEVEL, routeOf, keepBoostRunning, releaseBoost } from "../lib/audioBoost";
import { carryTrackPrefs, describeWatched, endTrackSitting, isCommentary, mergeTrackPrefs, saveTrackPrefs, startingAudioPref, startingSubtitlePref, titleTrackPrefs, tracksForNewItem, type TrackPrefs } from "../lib/trackPrefs";
import type { PlexItem, PlexMeta, SkipMarker } from "../lib/api";
import { DEFAULT_PLAYED_THRESHOLD, isWatchedThrough } from "../lib/watchedThrough";
import { hostPauseLeadMs, roomPositionNow, roomStartsInS, skipStartAllowanceMs } from "../hooks/useSync";
import { DEFAULT_FRAME_S, ON_FRAME_S, frameLength, hostPauseAtS, runOnToS, stopsOnThisFrame } from "../lib/roomFrame";
import { IN_STEP_S, apartBeats, nudgedRate } from "../lib/softSync";
import { dropNudge, wantNudge, wantedRate } from "../lib/quietSound";
import { evenShare } from "../lib/evenShare";
import { START_AHEAD_MAX_MS, shortestRoundTripMs } from "../lib/serverClock";
import { FIRST_GO_MAX_LEAD_S, HLS_LOOKUP_TOLERANCE_S, heldNothingYet, secondGoLanding,playAskingWhenRefused, LAND_FASTEST_WITHIN_MS, LAND_INTO_SEGMENT_S, LAND_LOOK_AHEAD_S, MAX_WAIT_FOR_ROOM_S, SLOW_SEEK_MS, cameFromCache, catchUpLeadS, keyframeLanding, landingBySize, landingBySizeOf, landingBytesPerS, landingFor, recentSeeksMs, recentSegmentBytesPerS, recentSegmentMs, rememberSeekMs, rememberSegmentMs, resumeAheadAt, aimedCatchUp, decodeCostPerS, recentSeekCosts, rememberSeekCost, type TimedSeek, roomWaitOutcome, seekLeadS, seekTimed, seeksSlow, settleForward, transferMs, firstGoLimitS, waitsForRoom, stopIsFirstGo, lateStartS, playsOnFromHeld } from "../lib/roomWait";
import { MAX_START_BACK_S, READY_AHEAD_S, READY_TOLERANCE_S, enoughToStart, landingShortOfEnd, nextSegmentInS, pictureStartFor, pictureAfterSeek } from "../lib/copyStart";
import { pausesAtOnce } from "../lib/pressIntent";
import { dropParkedPreview } from "../lib/previewKeep";
import { LOOK_AHEAD_S, RECENT_STOPS_MS, comingInBytesPerS, readiness, type Readiness } from "../lib/readyCushion";
import { bufferedRanges, coveredAheadS, heldRanges, JOIN_TOLERANCE_S, type HeldSegment } from "../lib/bufferAhead";
import { backfillShare, backfillTitle, catchingUpTitle, loadingScreenSays, loadingTitle, waitingForHostTitle } from "../lib/loadingMessage";
import { safeBackCutS, skipCutS } from "../lib/bufferTrim";
import { rebuildToAdopt } from "../lib/adoptStream";
import { HEAVY_SLOTS, heavyAtOnce, mbpsComing, partsShare } from "../lib/heavyStream";
import { MAX_PARTS, PARTS_AT_ONCE_BESIDE, edgeCacheOf, edgeColo, edgeTotals, resetEdgeTotals, takeEdgeBytes, fetchInPartsLater, firstByteMs, inBrowserCache, installSegmentParts, keepLater, partBytesAt, partsFor, partsPeak, partsUnderWay, pumpSegmentParts, refusedStatus, segmentBytesOf, segmentProgress, takePartsInFlight } from "../lib/segmentParts";
import { NEXT_NEEDED_SLACK_S, nextNeededSegment, type ListedSegment } from "../lib/nextNeeded";
import { keepWithinBuffer } from "../lib/browserBuffer";
import { guardPieceLoads, keyframeGroups, leadInBytes, loadNextFromKeyframe, opensOnKeyframe } from "../lib/keyframeGroups";
import { keepStats, stopKeepingSegments } from "../lib/segmentKeep";
import { fragLoadFailure, freshUrl, mayEndAtBreak, waitsToPlay } from "../lib/segmentRetry";
import { SegmentLoader, type ListedFragment } from "../lib/segmentLoader";
import { notePlayCause, noteSeekCause, type PlayCause } from "../lib/commandCause";
import { axisZoomScale, zoomKey } from "../lib/videoZoom";
import { useVideoZoom } from "../lib/useVideoZoom";
import { HANDHELD, useMediaQuery, PHONE_QUERY } from "../lib/useMediaQuery";
import { clampPipRect, pipDockForRect, releasePipDock, startPipMotion, samplePipMotion, PIP_MARGIN, PIP_DRAG_SLOP, type PipDock, type PipRect } from "../lib/pipMotion";
import type { SyncState, SyncActions, QueueItem, Switching } from "../hooks/useSync";
import type { PreviewStatus } from "../lib/previewStatus";
import type { LastSegment } from "./StatsOverlay";
import type { SubtitleLoadStatus, SubtitleShown } from "../lib/subtitleStatus";
import { START_WATCH_S, type SyncInfo } from "../lib/statsHealth";
import { readAssignment } from "../lib/trackMove";
import { addSample, connectionKbps, OFFER_WINDOW_MS, offerLower, shortWhileHeld, starvedNow, takeOfferDown } from "../lib/bufferingOffer";
import { ownStreamStart } from "../lib/ownStreamStart";
import type { InviteResult } from "../hooks/useDiscord";

const PING_INTERVAL_MS = 10_000; // 10s — matches Plex API recommendation for LAN timeline updates

/**
 * Carrying on through a server restart (spliceRef): the picture a player has
 * to hold ahead to go on into a new stream without a rebuild, and the least,
 * waiting for that stream, below which it gives way to the rebuild it would
 * have been.
 */
/** Further from the room's frame than this, a paused follower is left where it is: going back that far would play it all again. */
const PAUSE_FRAME_MAX_S = 10;
/**
 * Playing on to the room's frame, the clock's stop this long after the frame
 * should have come, for a page drawing no frames (hidden): the frame's own
 * stop comes first wherever frames are drawn.
 */
const RUN_ON_BACKSTOP_MS = 250;
/** Held up on the way to the room's frame, the longest it waits on for it before stopping where the room did. */
const RUN_ON_WAIT_MAX_MS = 5000;
/** The element's speed, for timing a run on to the room's frame. */
function rateOf(video: HTMLVideoElement): number {
  return video.playbackRate > 0 ? video.playbackRate : 1;
}
/** Whether the browser itself holds the picture at `t`, so that going there shows it at once. */
function heldInBrowserAt(video: HTMLVideoElement, t: number): boolean {
  const b = video.buffered;
  for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.001 && b.end(i) >= t + 0.05) return true;
  return false;
}
const CARRY_ON_MIN_HELD_S = 6;
const CARRY_ON_LAST_S = 2.5;
/** How far before the end of what the host holds the stream it carries on
 *  into starts: its segment there is in its first, whichever way it is cut. */
const CARRY_ON_BACK_S = 8;
/** At most this long to be back in the room and to have the new stream's
 *  playlist reach the end of the picture held. */
const CARRY_ON_MAX_MS = 60_000;

/** Going on into a new stream of the same film without a rebuild — see spliceRef. */
type Splice = (to: { sessionId: string; offsetS?: number; seq?: number }) => Promise<boolean>;

const waitMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A master playlist's first stream: its playlist's URL, against the master's,
 * and its codecs. The master itself when it is a stream's own playlist.
 */
function firstVariantOf(text: string, masterUrl: string): { url: string; codecs: string | null } | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
    const codecs = /CODECS="([^"]*)"/.exec(lines[i])?.[1] ?? null;
    for (let j = i + 1; j < lines.length; j++) {
      const uri = lines[j].trim();
      if (!uri || uri.startsWith("#")) continue;
      return { url: new URL(uri, masterUrl).href, codecs };
    }
    return null;
  }
  return text.includes("#EXTINF") ? { url: masterUrl, codecs: null } : null;
}
const HEARTBEAT_INTERVAL_MS = 5_000;
const DRIFT_THRESHOLD_S = 2;
/**
 * How far off a freshly joined stream may settle before it is corrected once.
 *
 * Landing behind is the normal outcome of joining: the room's position has to be
 * carried forward to now, and however well that is done, several seconds pass
 * between asking for the manifest and the first frame — during which the room
 * moves on. Nothing afterwards fixed it, because a couple of seconds is under
 * the hard-sync threshold and the room only re-corrects on an explicit command,
 * so a joiner sat permanently behind until somebody happened to seek.
 *
 * Tight enough that nobody notices the offset, loose enough not to fire on the
 * ordinary jitter between a heartbeat and the element's own clock.
 */
const JOIN_SETTLE_TOLERANCE_S = 0.75;
/** Buffer below which a stream is starving rather than merely behind. */
const STARVED_BUFFER_S = 1.5;

/**
 * How long an unanswered pause request stays on screen.
 *
 * It is a question about this moment. Left up, it becomes a button sitting in
 * the corner of somebody's film that pauses it twenty minutes later for a
 * reason nobody remembers.
 */
const TRANSPORT_REQUEST_TTL_MS = 45_000;

/**
 * Shortcuts that must not act again while the key is held.
 *
 * Every one of them is a toggle, and a toggle on auto-repeat flips its own
 * state as fast as the OS sends the event — around thirty times a second.
 * Holding space did not pause, it strobed, and each flip went out to everyone
 * in the room as a pause or a resume.
 *
 * The arrows are deliberately not in here. Holding one of those is a feature:
 * seeking stacks the repeats into a single jump (see queueSkip) and volume
 * ramps smoothly, which is what holding a key is supposed to feel like.
 */
const NO_REPEAT_KEYS = new Set([" ", "m", "M", "i", "I"]);
/**
 * Drift past which a viewer is yanked into place with a seek rather than eased
 * there — see the soft-sync constants below.
 *
 * This used to be 3s and it was the *only* correction: under it nothing
 * happened, so a room settled at whatever offset it had drifted to and stayed
 * there, and over it every heartbeat could fire a seek, which throws away the
 * fragment in flight and rebuffers. Two or three viewers hovering around the
 * threshold produced a stutter each, every few seconds, for the whole film.
 */
const HARD_SYNC_DRIFT_S = 4;
/**
 * How far ahead of the room a viewer plays on, slowed by the speed nudge
 * (lib/softSync) till the room is level, rather than standing still for it.
 * Past this it is the room having gone somewhere else, and it waits for it
 * (lib/roomWait). Standing still, its picture froze while everybody else's
 * played: on 17 December, after the bot's container was reloaded, a viewer
 * 4 s ahead of the host stood 4 s, and the user would rather have the offset
 * closed by the nudge.
 */
const AHEAD_NUDGE_MAX_S = 10;
/**
 * How long the host's picture has, after its skip into what it holds, to be
 * there before the room is told the skip with a dated start
 * (handleHostSeek). Slower than this, the room waits for it as before.
 */
const DATED_SKIP_FIND_MAX_MS = 1_000;
/**
 * The least a dated skip's start is put off, ms: for the others' pictures
 * there, which take a moment to decode however near they are, when the
 * server knows of no time of theirs to find one yet (its allowance 2 ms in
 * the harness's first rewind, 17 December, the viewer's picture 0.1 s on).
 */
const DATED_SKIP_MIN_MS = 200;
/**
 * Within this of the room a viewer has landed in step: a wait ahead of the
 * room ends inside it, and a catch-up landing past the room by more waits
 * there. It was 0.35 s, which left a viewer that far ahead every time a wait
 * ended. What is left of it the speed nudge closes, from 0.05 s on
 * (lib/softSync).
 */
const SYNC_TOLERANCE_S = IN_STEP_S;
/** A wait ahead of the room shorter than this says nothing of catching up — see the loading text. */
const CATCH_UP_COUNT_MIN_S = 1;
/**
 * How long the host's picture has to be stopped before the room is told to
 * wait for it. Long enough to let a seek inside the buffer or a decoder hiccup
 * pass without stopping everyone, short enough that nobody gets more than a
 * moment ahead of the host.
 */
const HOST_WAIT_AFTER_MS = 300;
/** The longest the host stands still on its own word that the room waits for
 *  it, before the room has said so back. Past it, it goes on as it hears. */
const HOST_WORD_BACK_MS = 3_000;
/**
 * How long a viewer's picture is stopped, with the room playing on, before it
 * catches up with the room — see catchUpAfterStop. Stuck with the picture in
 * front of it, a decoder that has lost its place, which waits for nothing; or
 * with none, waiting on the network, when a stop of a moment — a segment that
 * comes just in time — is over before then.
 */
const STUCK_CATCH_UP_AFTER_MS = 500;
const STARVED_CATCH_UP_AFTER_MS = 1_000;
/**
 * How long after catching up, its picture not moving since, a viewer the room
 * has gone past again catches up again: the part it went to hasn't come — the
 * network is out for longer than the lead it went ahead by. Nothing has been
 * shown since, so this shows nothing twice; the picture comes back once, in
 * step, whenever the network does.
 */
const CATCH_UP_AGAIN_MS = 3_000;
/**
 * How far behind the room a stream's first picture may come in and play on
 * from where it is, the soft sync below closing the gap unseen. Further
 * behind, it goes to where the room is first — see catchUpWithRoom.
 */
const LATE_START_S = 1;
/** How long after moving a late picture for a skip one in behind again by less than LATE_START_S plays on from where it is. */
const LANDING_MOVED_ONCE_MS = 10_000;
/**
 * A picture in behind the room by a moment after a skip, with too little held
 * where the room is to step there yet: held, unseen, for its download, looked
 * at this often, and no longer than this before it plays on from where it is.
 */
const STEP_HOLD_TICK_MS = 150;
const STEP_HOLD_MAX_MS = 4_000;
/** How long after a follower's play for the room its start is still checked for lateness (startWithRoom). */
const PLAY_FOR_ROOM_CHECK_MS = 3_000;
/**
 * How long a viewer's picture, in after a skip the room went straight on
 * from, waits for the host's word on where its own picture is before being
 * judged against the room's clock without it (SyncState.hostMovedSinceSkip).
 * The host's seek took 0.46 s in 4K in Discord, and its word a tenth or two
 * more to come.
 */
const HOST_WORD_WAIT_MS = 1_500;
/**
 * A follower held back to start with the room starts when the timer set for
 * it runs out — unless the room's clock has moved meanwhile (a heartbeat, the
 * host's word after a skip) and it is still this far ahead: then it waits the
 * rest, up to START_RECHECKS times.
 */
const START_STILL_AHEAD_S = 0.04;
const START_RECHECKS = 3;
/** What a viewer whose decoder has stopped is told (lib/stuckPicture): only a
 *  restart of what plays it gets that back. */
const STUCK_PICTURE_TEXT = /discord\//i.test(typeof navigator === "undefined" ? "" : navigator.userAgent)
  ? "The picture has stopped on this device, though the video is here. Quit Discord fully (right-click its icon by the clock, then Quit Discord) and open it again."
  : "The picture has stopped on this device, though the video is here. Close the app fully and open it again.";
/** How long "Host is seeking…" shows, at least, for a skip that needs no loading. */
const HOST_SEEKING_FLASH_MS = 1400;
/**
 * How long a skip's target is held on the bar, and "Host is seeking…" on the
 * loading screen, when nothing says the picture has got there — a backstop
 * for a load that never completes. The picture arriving ends both sooner. At
 * twenty seconds, a viewer whose skip took thirty-eight watched its bar go
 * back to 0:00 and its screen say "Buffering…" for the second half.
 */
const SEEK_TARGET_HOLD_MS = 90_000;
/**
 * The longest this player's own skip is taken to be gathering presses (Player
 * ownSkipRef): sent 0.7 s after the last press (Controls SKIP_STACK_MS), so
 * only a key held this long runs past it — a backstop for a skip that is never
 * sent.
 */
const OWN_SKIP_GATHER_MAX_MS = 10_000;
/** How far before the held target the element may be and have got there (restartingTo): a keyframe's rounding. */
const HELD_TARGET_BEFORE_S = 1.5;
/** And past it: a catch-up onto the next keyframe past where the room has got to. */
const HELD_TARGET_PAST_S = 15;
/** Playing elsewhere than the held target this long, the bar goes by the element again: nothing is heading there. */
const HELD_TARGET_ELSEWHERE_MS = 4_000;
/**
 * How far behind where the room waits a player may be and still start from
 * where it is. Further back than this, it goes to the room's place first;
 * nearer, the ordinary drift handling closes the gap without a jump.
 */
const GATHER_BEHIND_TOLERANCE_S = HARD_SYNC_DRIFT_S;
/**
 * A held picture that has the data in front of it and still won't say it is
 * ready, for this long, has lost its place in the buffer — see the hold in
 * the loading poll — and is nudged.
 */
const HELD_STUCK_NUDGE_MS = 1000;
/**
 * A seek still going on this long, in front of a stream's first picture with
 * its segment in, is not going to finish — see lib/copyStart pictureAfterSeek
 * — and goes to where the picture starts.
 */
const SEEK_IN_FRONT_STEP_MS = 500;
/** How often a follower waiting for the room checks whether it has arrived. */
const WAIT_FOR_ROOM_POLL_MS = 250;
/**
 * How long after a seek a rebuild still counts as part of it. A follower is
 * only ever put back where it was before a rebuild when nothing has sent the
 * room anywhere — see `aheadAtRebuildRef`.
 */
const SEEK_REBUILD_WINDOW_MS = 10_000;
// Minimum spacing between viewer drift corrections. Heartbeats land every 5s,
// and a correction that fires faster than the media can service it cancels the
// fragment load that would have satisfied the previous one.
const DRIFT_CORRECTION_COOLDOWN_MS = 8_000;
/** The least time between two of a viewer's steps to the room on heartbeats (see the heartbeat effect). */
const BEHIND_STEP_EVERY_MS = 30_000;
/** A host catching up with a playing room drives it once this close to its clock, */
const HOST_CATCH_UP_STEP_S = 0.75;
/**
 * or after this long regardless — from where the room is, never pulling it
 * back. The room plays on all the while, on the clock the catching-up host
 * keeps for it (sendHostHeartbeat), so nobody waits on the catch-up however
 * long it takes; it was twenty seconds when the room's clock ran down without
 * the host's word.
 */
const HOST_CATCH_UP_MAX_MS = 60_000;
/**
 * In hand, under which a player is short of picture — joining, back from a
 * pop-out, its picture stopped — and tells the room, for the others to ease
 * off the bot meanwhile (easingOffRef); and from which it is not any more.
 *
 * It used to stop saying so after a minute, for a connection that never got
 * ahead of the film; on 12 December that let a viewer behind a VPN near the
 * bot fill 150 s at 30 to 56 Mbps while the host, on the same Wi-Fi, sat at 0
 * to 35 s on 10 to 28 — the host said it was short at 19:19:51, stopped
 * saying so a minute later with 4.9 s in hand, and the others went back to
 * full speed. Now it says so as long as it is: the others keep what they
 * have — they only stop growing it past CAP_WHILE_OTHERS_SHORT_S.
 */
const SHORT_OF_PICTURE_S = 15;
const PICTURE_ENOUGH_S = 25;
/**
 * The same for the host, sooner: the host's stops are everybody's — the room
 * waits for its picture — so it tells the others at 20 s, and they give way
 * to it from less (EASE_OFF_FOR_HOST_FROM_S, CAP_WHILE_HOST_SHORT_S). Not so
 * much that theirs run short: they keep 17 s or more at full speed.
 */
const HOST_SHORT_OF_PICTURE_S = 20;
const HOST_PICTURE_ENOUGH_S = 30;
/**
 * While somebody else is short, the most a player fetches ahead of its
 * picture — 40 s, or 30 while it is the host — rather than the 150 its
 * loader would: what it has it keeps, and the bot's upload goes to whoever
 * needs it. Under it, as before, it fetches one download at a time
 * (easingOffRef).
 */
const CAP_WHILE_OTHERS_SHORT_S = 40;
const CAP_WHILE_HOST_SHORT_S = 30;
/** The host's own, while a viewer is short: a little more, since its stops
 *  hold everybody — not so much the viewer goes without. */
const HOST_CAP_WHILE_OTHERS_SHORT_S = 50;
/** In hand, from which a player eases off the bot for another that is short
 *  of picture — as soon as it has picture enough itself — and under which it
 *  stops, whoever is short, still clear of being short itself. It was 45 s:
 *  on 17 October, two players starting streams of their own at once (a
 *  quality change, a Firefox viewer's H.264) shared the upload until the
 *  first had 45 s, and the other waited 26 s for its first picture, or ran
 *  dry twice. */
const EASE_OFF_FROM_S = PICTURE_ENOUGH_S;
const EASE_OFF_UNTIL_S = 20;
/** The same, when it is the host that is short. */
const EASE_OFF_FOR_HOST_FROM_S = 20;
const EASE_OFF_FOR_HOST_UNTIL_S = 17;
/** The host's own, while a viewer is short: from more, and back to full
 *  speed while it still has more than HOST_SHORT_OF_PICTURE_S — easing off
 *  never makes the host short itself. */
const HOST_EASE_OFF_FROM_S = 30;
const HOST_EASE_OFF_UNTIL_S = 25;
/**
 * Sharing Discord's cache with another player on its stream, a
 * player leaves the segments past what that one has whole for it to fetch
 * first (SyncState.trail) — they come from Discord's cache there then, out of
 * nothing of the bot's upload — while it has at least this much in hand (the
 * host more: its stops are everybody's). Under it, it fetches them itself.
 * Not from fifteen: on one upload barely carrying two, neither got there, and
 * the two had every part from the bot side by side. Level, the host leads.
 */
const TRAIL_WHILE_IN_HAND_S = 6;
const HOST_TRAIL_WHILE_IN_HAND_S = HOST_SHORT_OF_PICTURE_S;
/** The longest a segment waits for the one ahead to fetch it: then this player
 *  fetches it itself, and leads from there — a slower player ahead never
 *  holds a faster one to its pace. A leader with three segments under way at
 *  once, on an upload twice the film's speed, has each in about five seconds. */
const TRAIL_WAIT_MS = 8_000;
/** How often a player tells the room where its segments come from and how far it has them. */
const HAND_EVERY_MS = 2_000;
/** Picture enough in hand for a segment beside the one the picture needs next
 *  to download at full speed beside it — see partsAtOnce. */
const TWO_AT_FULL_SPEED_FROM_S = 12;
/** How often a catching-up host may move its picture, and how long what is
 *  coming in has to reach the room's place before it goes past it instead. */
const HOST_CATCH_UP_ACT_MS = 2_000;
/** Ahead of the room a held jump lands, for the seek's own moment. */
const HOST_CATCH_UP_JUMP_S = 0.3;
// How long a viewer may sit seeking with no buffer progress before we stop
// re-seeking and rebuild the HLS pipeline instead.
const SEEK_STALL_REBUILD_MS = 15_000;
const MAX_VIEWER_RETRIES = 3;
const MAX_NETWORK_RETRIES = 5;
/** Consecutive hls.js media-error recoveries before we stop nudging and rebuild. */
const MAX_MEDIA_ERROR_RECOVERIES = 3;

/**
 * How often to check whether the playhead has stopped moving with nothing
 * buffered in front of it, and how many checks in a row it takes to act.
 *
 * The health sampler already spotted this condition and logged it, once, and
 * then left the stream wedged — it is a diagnostic, on a ten second tick,
 * which is far too slow to be a remedy. This is the remedy, on its own timer.
 *
 * Two consecutive checks rather than one: a single tick can catch a legitimate
 * gap — the moment after a seek, a fragment boundary — and restarting the
 * loader for that would cost more than it saved.
 */
const WEDGE_CHECK_MS = 2_000;
const WEDGE_CHECKS_BEFORE_ACTING = 2;

/**
 * Attempts before giving the stream back to the error paths, and the quiet
 * period that earns a fresh budget.
 *
 * Same shape as the media-error escalation above, for the same reason: a
 * stream that recovers, breaks, recovers, forever is worse than one that
 * fails, because nobody is told.
 */
const MAX_WEDGE_RECOVERIES = 3;
const WEDGE_RESET_MS = 60_000;
/**
 * A hole in the buffer this close ahead of a wedged playhead is jumped rather
 * than waited out. Seen with Direct Stream, where one copied segment can be
 * 12 MB: a load cut short left the buffer ending a tenth of a second past the
 * playhead with the next ninety appended beyond a three-second gap, and the
 * old remedy — a 0.1s seek — landed in the gap and sat "seeking" for good.
 */
const MAX_HOLE_JUMP_S = 10;
/**
 * How long a playhead stuck with bytes still arriving is left to the download.
 * A big Direct Stream segment on a slow connection can take this long; past it
 * the bytes are evidently not the ones it is waiting for — a viewer sat
 * "seeking" for twenty-five seconds while segments it couldn't use came in.
 */
const WEDGE_DOWNLOAD_GRACE_MS = 15_000;
/**
 * How long a stream that has not shown its first frame yet is left alone.
 *
 * A stream starting from 0:00 never counted, but one resuming part-way in
 * starts with the playhead already there, and looked wedged from the first
 * tick: a resumed film whose first two copied segments took half a minute to
 * arrive had its loader restarted three times while they were still coming,
 * one more and the host would have thrown the transcode away and started
 * another. Nothing is wedged before anything has arrived; it is loading.
 */
const WEDGE_COLD_START_GRACE_MS = 45_000;
/**
 * A playhead that stops with plenty buffered in front of it.
 *
 * hls.js only nudges a stall that sits at a hole in the buffer; with one
 * unbroken range ahead it reports the stall and leaves it. A host sat frozen
 * for ten seconds like that with half a minute of picture loaded, and every
 * viewer with it. A small step forward — the same step hls.js takes at a
 * hole — gets the decoder going again.
 */
const STUCK_WITH_BUFFER_NUDGE_S = 0.1;
/**
 * How long a playhead sits in front of a hole — with what comes after it
 * already buffered — before it is jumped, downloads or not. No download fills
 * a hole the loader has already gone past. Deadpool started at 3:39 sat
 * twenty seconds in front of each of two, both times with bytes still coming
 * in for segments further on.
 */
const HOLE_JUMP_AFTER_MS = 3_000;

/**
 * Buffering that keeps coming back is a connection that can't carry the
 * stream, and the answer to that is a lower quality — see lib/quality.ts and,
 * for when it is offered and taken down again, lib/bufferingOffer.ts.
 */
/** Not counted: the first seconds of a stream, which are loading, not stalling. */
const REBUFFER_STARTUP_MS = 10_000;
/** A check this long after the last one, made every second: the page slept, and wakes with nothing in hand. */
const REBUFFER_SLEPT_MS = 3_000;
/** How long "not now" holds. */
const REBUFFER_SNOOZE_MS = 10 * 60_000;
/** How long the word on where to undo a transcode of 10-bit video stays up. */
const TEN_BIT_NOTICE_MS = 12_000;

/**
 * How far into an episode the next one's subtitles are read ahead, as a share
 * of its runtime: late enough that it is probably being watched through, early
 * enough to leave Plex the minutes a big file takes.
 */
const NEXT_EPISODE_READ_AHEAD_AT = 0.75;
/**
 * A buffer in good enough shape to spare Plex for reading subtitles out of a
 * file — the title's other ones in the same language, or the next episode's:
 * this far ahead (or three quarters of the stream's whole window, for a heavy
 * one held to less — see lib/browserBuffer), for DECENT_BUFFER_FOR_MS, with no
 * stall for DECENT_BUFFER_AFTER_STALL_MS. Each read is Plex going through the
 * whole film, and doing it while the stream struggles made the struggle worse.
 */
const DECENT_BUFFER_S = 30;
/** Stopped with this much loaded ahead, in one piece, a picture isn't waiting for data. */
const HELD_UP_WITH_S = 5;
const DECENT_BUFFER_FOR_MS = 10_000;
const DECENT_BUFFER_AFTER_STALL_MS = 30_000;

/** Clean playback for this long means the next media error starts a fresh budget. */
const MEDIA_ERROR_RESET_MS = 60_000;
/**
 * The same, for the rebuild budgets behind it — a viewer's retries and the
 * host's transcode restarts. These used to refill on every fragment that
 * downloaded, which proves the network works and nothing about whether the
 * fragment plays: a stream whose segments arrive but won't decode recovered,
 * failed and recovered again forever, a few times a second, detaching the
 * picture each time.
 */
const FATAL_ERROR_RESET_MS = 60_000;
/** How close the playhead must come to a stream's break to have reached it — timeupdate fires about four times a second. */
const BREAK_REACHED_SLACK_S = 0.3;
/**
 * How near the end, seconds of runtime, a stream that breaks may be ended
 * there (brokenStreamCanEnd). The Queen's Gambit's broke 65 s short; Coyote
 * vs. Acme's 7 minutes short was a piece read on its own, not a tail.
 */
const BREAK_TAIL_S = 180;
/** How far short of a fragment, or of a stalled playhead, the picture may stop and still be what it ran out of. */
const PICTURE_END_SLACK_S = 10;
// After an in-place seek to an unbuffered position, how long to wait for
// segments before giving up and restarting the transcode at the target.
const SEEK_STALL_TIMEOUT_MS = 6_000;
/**
 * Past it, a copied stream whose segments are still coming in — bytes within
 * SEEK_STILL_ARRIVING_MS — waits on, looked at again every SEEK_RECHECK_MS,
 * for up to SEEK_ARRIVING_MAX_MS in all: its segment is big, not missing.
 */
const SEEK_STILL_ARRIVING_MS = 1_500;
const SEEK_RECHECK_MS = 1_000;
const SEEK_ARRIVING_MAX_MS = 20_000;
/**
 * And while the segment the skip went to is itself one of them, up to this
 * long: its download is the skip's, and a rebuild would start it over. Two
 * players skipping on one 8 Mbps connection, with a copy of 8 between them,
 * had theirs in 21 seconds — and rebuilt at 20, the skip took 50.
 */
const SEEK_TARGET_ARRIVING_MAX_MS = 60_000;
/**
 * The skip's own segment growing within this long is coming in, whatever
 * else has had bytes lately. Its parts share the connection with every other
 * download, the other players' too, and on 16 December over HTTP/2 a host's
 * skip segment, 45% in, had nothing for 3.5 s while the viewer's turns came:
 * looked at for bytes in the last 1.5 s, the skip rebuilt the stream at 6 s
 * and both players fetched it again from the start.
 */
const SEEK_TARGET_QUIET_MS = 5_000;
// How far past the delivered buffer an unbuffered forward seek may reach before
// we skip the in-place attempt and restart the transcode outright. Plex
// transcodes linearly, so a large forward jump lands past the transcode head —
// those segments don't exist yet and never arrive, so the in-place seek can only
// stall. Modest jumps stay in-place: Plex has usually transcoded a bit ahead of
// what hls.js has buffered, and the stall timeout recovers if it hasn't.
const FAR_SEEK_THRESHOLD_S = 120;
/**
 * How far back a copied stream (DIRECT_STREAM) can be sought without a restart,
 * when this player doesn't hold the picture there itself: anywhere in it. The
 * server keeps every segment of a copy until the stream ends
 * (services/direct-stream.ts) — unless DIRECT_STREAM_CACHE_MB limits it, when
 * one it has let go answers 410 and the player restarts there.
 */
const COPY_BACK_WINDOW_S = Infinity;
// Quiet window before a seek actually tears the transcode down. Long enough to
// swallow a burst of scrub clicks, short enough that a single deliberate seek
// still feels immediate. The room is told about the seek straight away — only
// the local restart waits.
const SEEK_RESTART_DEBOUNCE_MS = 350;
/**
 * How long a committed restart may go unanswered before we stop treating it as
 * in flight. Past this the manifest isn't coming and a later seek must not be
 * held back waiting for it.
 */
const RESTART_PENDING_MAX_MS = 20_000;
/**
 * Longest a newer seek target will wait for an in-flight restart to produce its
 * manifest before tearing it down anyway.
 *
 * The whole point is not to kill a transcode Plex is still spinning up. In one
 * captured minute two people scrubbed at roughly one seek every 400ms and the
 * player started thirteen transcodes, eleven of which were destroyed before
 * Plex had even answered the manifest request — the shortest lived four
 * milliseconds. Plex still forks an encoder for each of those, and `stop`
 * doesn't reach them (see the server's transcode control), so they linger.
 */
const RESTART_INFLIGHT_MAX_WAIT_MS = 5_000;
// Cadence of the periodic player health sample. Matches the ping interval so
// client and server lines interleave one-for-one in the merged log.
const HEALTH_SAMPLE_MS = 10_000;
// Media kept behind and ahead of the playhead. These bound how much decoded
// video sits in the SourceBuffer, which is the tab's dominant memory cost:
// Discord runs this in an Electron renderer, and at these bitrates an untrimmed
// buffer reached ~3GB and took the tab out with
// "RangeError: Array buffer allocation failed" roughly once an hour.
// BACK_BUFFER_S is the back window when a stream's bitrate isn't known (see
// backBufferFor); FORWARD_BUFFER_FLUSH_S mirrors maxBufferLength, so trimming
// never fights the loader for ground it is actively trying to fill.
const BACK_BUFFER_S = 30;
const FORWARD_BUFFER_FLUSH_S = 120;
/** Without data to play for this long, the loading screen goes up. */
const LOADING_SCREEN_AFTER_MS = 500;
/**
 * How long the room may wait for the host's picture after its skip to
 * somewhere it had it (SyncState.heldSkipWait) before anybody whose own
 * picture there is in hand shows the loading screen for it. The host's
 * picture is usually there in a tenth or two, and the room runs a round trip
 * after; it took 1.8 s for a rewind into what the host's loader held, in
 * Discord on 16 December, and the host goes on once it has a few seconds of
 * it in hand (readyToGo) — in the harness's "Host's rewind very slow to
 * show", every hand-over from its loader as slow, 3.6 to 4 s in all. Until
 * then the picture stays as it is, with "Host is seeking…" — the room's
 * wait, past this, is "Waiting for host…".
 */
const HELD_SKIP_QUIET_MS = 5_000;
/** A dated start this near, or nearer, the host starts on at once — see steerHost. */
const HOST_START_EARLY_S = 0.03;
/** The longest a player landing past the room looks in the browser's cache for
 *  what it will play there — see the landing on LEVEL_LOADED. A look is a
 *  moment; past this it lands as though nothing were held. */
const CACHE_LOOK_MS = 300;
/**
 * The segment loader's memory, MiB (lib/segmentLoader): what has been downloaded, ahead of the
 * playhead and behind it, kept here as well as in the browser's own buffer,
 * which Chrome holds to about 150 MB of video whatever a page asks. Anything
 * in here goes into that buffer in milliseconds, so this is what a skip or a
 * rewind plays from without loading.
 *
 * Discord's desktop window dies around 3 GB, so 2 GB leaves about a gigabyte
 * for everything else — the browser's buffer, the page, the artwork. A phone
 * has less to give, and keeps 1 GB. At 10
 * Mbps 2 GB is about 25 minutes of film; at 25 Mbps about 10.
 */
const ENGINE_MEMORY_MIB = /Android|iPhone|iPad|iPod/i.test(typeof navigator === "undefined" ? "" : navigator.userAgent) ? 1024 : 2048;
/** ENGINE_MEMORY_MIB, or what the test player sets (test/sync-player ?engineMiB=),
 *  or what is left of it once memory has run short (MEMORY_SHORT_SHARE). */
let engineMemoryCutMiB: number | null = null;
const engineMemoryMiB = () => engineMemoryCutMiB ?? (globalThis as { __pdtEngineMiB?: number }).__pdtEngineMiB ?? ENGINE_MEMORY_MIB;
/**
 * The share of the page's memory past which it gives some back: nothing more
 * kept for the page after this one (lib/segmentKeep), and half as much kept
 * by the segment loader, which lets go of what has been watched first. On 14
 * October Troy's page reached 3.85 GB of its 4.29 two hours in, still
 * climbing, 1.5 GB more than the loader may keep — the window is the whole
 * page, and running out takes the film with it. And never past where a
 * Discord window dies, about 3 GB (lib/memoryCeiling).
 */
const MEMORY_SHORT_SHARE = 0.75;

// Don't bother flushing slivers — avoids issuing a remove on every tick for a
// second or two of overshoot.
const BUFFER_TRIM_SLACK_S = 10;
/**
 * How much has been watched the browser's buffer keeps, in bytes rather than
 * seconds: the buffer has a size limit, around 150 MB of video, and what is
 * behind the playhead takes from what can be ahead of it — thirty seconds of a
 * 30 Mbps Blu-ray is over 100 MB. A stream up to about 10 Mbps keeps its
 * thirty, a 20 Mbps one fifteen, a 30 Mbps one ten.
 *
 * It was 15 MB, which kept eight seconds of Spider-Man: Far from Home, and in
 * practice three to six once the buffer filled — so every press of the back
 * key loaded again, and the room waited for it. Ahead gives the room up: the
 * segment loader keeps fetching its own 150 seconds ahead into memory whatever
 * the browser's buffer holds (lib/bufferAhead).
 */
const MSE_BACK_BUDGET_BYTES = 60_000_000;
/** Peaks run well over a stream's average; the back buffer is sized for them. */
const BITRATE_PEAK_FACTOR = 1.5;
const MIN_BACK_BUFFER_S = 5;
/** The longest a switch is said for — see switchingFor. */
const SWITCH_SAID_MAX_MS = 60_000;

/** What the screen says while a stream is rebuilt for other tracks, or
 *  rebuilt mid-film for anything else ("reload"). */
function switchingText(kind: Switching, byHost: boolean): string {
  if (kind === "reload") return byHost ? "Host is reloading the video…" : "Reloading the video…";
  const what = kind === "audio" ? "audio" : kind === "quality" ? "quality" : "subtitles";
  return byHost ? `Host is switching ${what}…` : `Switching ${what}…`;
}

/** The back buffer for a stream of `kbps`; the fixed one when unknown. */
function backBufferFor(kbps: number | null | undefined): number {
  if (!kbps || !(kbps > 0)) return BACK_BUFFER_S;
  const bytesPerS = (kbps * 1000 * BITRATE_PEAK_FACTOR) / 8;
  return Math.round(Math.min(BACK_BUFFER_S, Math.max(MIN_BACK_BUFFER_S, MSE_BACK_BUDGET_BYTES / bytesPerS)));
}

/**
 * Whether the picture is actually moving: playing, with the data to go on.
 * What the host reports to the room as not waiting — see SyncState.hostWaiting.
 */
function pictureMoving(video: HTMLVideoElement | null): boolean {
  return !!video && !video.paused && !video.ended && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
}

/**
 * Ready to go on: the picture at the playhead is in, and a few seconds after
 * it — what a player tells the room before it starts again (see
 * SyncState.hostWaiting). Paused or not, since a player holding for the room
 * is paused. A few seconds rather than one frame, so that starting together
 * isn't followed straight away by stopping together.
 */
function pictureReady(video: HTMLVideoElement | null): boolean {
  if (!video || video.seeking || video.ended || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return false;
  return enoughAhead(video);
}

/** Whether there is enough picture in front of the playhead to start on, seeking or not — see lib/copyStart. */
function enoughAhead(video: HTMLVideoElement): boolean {
  return enoughAheadAt(video, video.currentTime);
}

/** The same, from `t`. */
function enoughAheadAt(video: HTMLVideoElement, t: number): boolean {
  const range = bufferedRangeAt(video, t);
  const left = Number.isFinite(video.duration) ? video.duration - t - 0.25 : Infinity;
  return enoughToStart(range ? Math.max(0, range.end - t) : 0, left);
}

/**
 * How long a seek to a picture held here is taken to be just that — the last
 * frame still on screen while the new one decodes — before it counts as a
 * stall.
 */
const BUFFERED_SEEK_GRACE_MS = 3000;

/**
 * Whether the element is in the middle of a seek to a picture held here —
 * `heldAt` says, see pictureHeldAt — and has been for less than
 * BUFFERED_SEEK_GRACE_MS. `seekingSince` is when it began.
 */
function seekingInBuffer(video: HTMLVideoElement, seekingSince: number, heldAt: (t: number) => boolean): boolean {
  return video.seeking && heldAt(video.currentTime) && Date.now() - seekingSince < BUFFERED_SEEK_GRACE_MS;
}

/** The stretch of buffered picture that holds `t`, or null. */
function bufferedRangeAt(video: HTMLVideoElement, t: number): { start: number; end: number } | null {
  const { buffered } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (t >= buffered.start(i) - 0.1 && t <= buffered.end(i) + 0.1) return { start: buffered.start(i), end: buffered.end(i) };
  }
  return null;
}

/**
 * What the log calls a stream whose playlist grows as it is made: a copy, or
 * one the ffmpeg engine re-encodes. Both are handled alike (copiedStreamRef);
 * on 18 October a re-encode logged as "Direct Stream" and "copied stream" hid
 * which one the buffering was on.
 */
function streamName(notes: StreamNotes | null): string {
  return notes?.video === "transcode" ? "re-encoded stream" : "copied stream";
}

/** Put playback back to normal speed. Safe to call on anything, including null. */
/**
 * Whether Plex's length for a title is wrong for the file a stream measured
 * to its end: over twice as long, and by ten minutes or more. Twice, and not
 * less, so that the first of a film's two files (Plex adds them up) is never
 * taken for the whole.
 */
function plexLengthWrong(plexS: number, fileS: number): boolean {
  return plexS > fileS * 2.2 && plexS - fileS >= 600;
}

function resetPlaybackRate(video: HTMLVideoElement | null): void {
  if (video) dropNudge(video);
}

/** A nudge's speed, played only while the sound is quiet (lib/quietSound). */
function nudgePlaybackRate(video: HTMLVideoElement, rate: number, aheadNow: () => number | null): void {
  wantNudge(video, rate, aheadNow);
}

/** Whether the video has enough buffered data at `t` to play from there. */
/**
 * How long since bytes of any segment last came in, ms: what the loader has
 * had (`lastChunkAt`, Date.now()), or any segment's parts — whose bytes reach
 * the loader only as the first of them is in (lib/segmentParts partBytesAt).
 */
function msSinceBytes(lastChunkAt: number): number {
  const parts = partBytesAt();
  return Math.min(Date.now() - lastChunkAt, parts === undefined ? Infinity : performance.now() - parts);
}

function isPositionBuffered(video: HTMLVideoElement, t: number): boolean {
  const { buffered } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (t >= buffered.start(i) - 0.1 && t < buffered.end(i) - 0.3) return true;
  }
  return false;
}

/**
 * Convert a server-resolved episode into a QueueItem for playback.
 *
 * Copies `showTitle` rather than folding it into `parentTitle`: server items put
 * the season in parentTitle and the show in showTitle, so collapsing them would
 * render "Season 2 — S2E1 · Title". See lib/format.ts.
 */
/**
 * Copy the frame currently on screen into an offscreen canvas.
 *
 * Every path that rebuilds the HLS pipeline detaches the media element, which
 * paints black until the replacement has decoded its first frame. Holding the
 * last frame over that gap is what makes a rebuild read as a pause rather than
 * as the stream dying. Returns null when there is nothing to copy — before the
 * first frame, or when the element has already been torn down.
 */
function captureFrame(video: HTMLVideoElement | null): HTMLCanvasElement | null {
  if (!video || video.videoWidth === 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  try {
    ctx.drawImage(video, 0, 0);
  } catch {
    // Tainted or not yet renderable — no frame is better than a broken one.
    return null;
  }
  return canvas;
}

function toQueueItem(ep: PlexItem | null, subtitles: boolean): QueueItem | null {
  if (!ep) return null;
  return {
    ratingKey: ep.ratingKey,
    title: ep.title,
    type: ep.type,
    thumb: ep.thumb,
    subtitles, // inherit the current burn-in setting
    parentTitle: ep.parentTitle,
    showTitle: ep.showTitle,
    parentIndex: ep.parentIndex,
    index: ep.index,
    year: ep.year,
  };
}

/**
 * End of the furthest buffered range — approximates how far Plex has delivered.
 * Null when nothing is buffered at all.
 *
 * The null matters. This used to fall back to `currentTime`, which reads as a
 * real boundary but isn't one: mid-restart the element is empty and sitting at
 * 0, so every seek target measured against it looked like a jump of the target's
 * full value and took the "far forward, must restart" branch. That turned a
 * burst of scrub clicks into a restart per click, each killing the transcode
 * before it produced a segment. Callers now have to say what "unknown" means
 * for them.
 */
function bufferedEnd(video: HTMLVideoElement): number | null {
  const { buffered } = video;
  return buffered.length > 0 ? buffered.end(buffered.length - 1) : null;
}

/**
 * Where the picture stops, for a stream with nothing to show from `fromS` on:
 * the end of the buffered range that runs up to it. The element reports only
 * what it has both picture and sound for, so that range stops at the last
 * video frame even when sound was buffered past it. Null when no buffered range
 * ends close enough before `fromS` to be the one it ran out of.
 */
function pictureEndsAtS(video: HTMLVideoElement | null, fromS: number): number | null {
  if (!video) return null;
  const { buffered } = video;
  for (let i = buffered.length - 1; i >= 0; i--) {
    if (buffered.start(i) > fromS + 0.5) continue;
    const end = buffered.end(i);
    return end >= fromS - PICTURE_END_SLACK_S ? Math.min(end, fromS) : null;
  }
  return null;
}

/** Where the next buffered range starts after `t`, or null if none does. */
function nextBufferedStart(video: HTMLVideoElement, t: number): number | null {
  const { buffered } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) > t + 0.1) return buffered.start(i);
  }
  return null;
}

/**
 * A seek that landed a moment in front of the picture — between a segment's
 * listed start and its first frame — moved onto it. The element never
 * finishes seeking there, and hls.js steps over such a gap only while playing,
 * so a player paused for the room sat in front of it for good, while its
 * readiness counted the picture as in hand (a gap this small is a segment
 * edge to coveredAheadS). On 23 October a skip back in The Punisher landed at
 * 32:29.70, the picture began at 32:29.82, and host and viewer sat there with
 * 40 s downloaded until the host rebuilt the stream 20 s later. A gap this
 * small is no segment missing — that would be seconds — so nothing is skipped.
 */
function stepOntoPicture(video: HTMLVideoElement): boolean {
  if (!video.seeking) return false;
  const t = video.currentTime;
  const { buffered } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.end(i) <= t) continue;
    const start = buffered.start(i);
    if (start <= t || start - t > JOIN_TOLERANCE_S) return false;
    logEvent("Seek", "the picture starts a moment after where the seek landed, going there", {
      fromS: Number(t.toFixed(2)),
      toS: Number(start.toFixed(2)),
      paused: video.paused,
    });
    video.currentTime = start + 0.05;
    return true;
  }
  return false;
}

/** Seconds of contiguous buffer ahead of the current playhead (0 if none). */
function bufferAheadSeconds(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (currentTime >= buffered.start(i) - 0.1 && currentTime <= buffered.end(i) + 0.1) {
      return Math.max(0, buffered.end(i) - currentTime);
    }
  }
  return 0;
}

/**
 * Everything worth knowing about the playhead at the instant something
 * happened. Attached to every teardown/restart log so a stop in the file can be
 * read without guessing what the player looked like when it was decided.
 */
function snapshot(video: HTMLVideoElement | null): Record<string, unknown> {
  if (!video) return { video: "none" };
  const { buffered } = video;
  // bufStartS/bufSpanS are the memory numbers. bufAheadS only describes what is
  // still to play; what actually occupies the SourceBuffer — and killed the tab
  // at ~3GB — is everything from bufStartS to bufEndS. A bufStartS that stays
  // near the session's start offset while playback advances means eviction is
  // not happening, which is precisely the thing that needs to be visible.
  const bufStart = buffered.length > 0 ? buffered.start(0) : null;
  const bufEnd = bufferedEnd(video);
  return {
    posS: video.currentTime,
    bufAheadS: bufferAheadSeconds(video),
    bufStartS: bufStart ?? "none",
    bufEndS: bufEnd ?? "none",
    bufSpanS: bufStart !== null && bufEnd !== null ? bufEnd - bufStart : "none",
    ranges: buffered.length,
    paused: video.paused,
    seeking: video.seeking,
    readyState: video.readyState,
    networkState: video.networkState,
    // Only when it isn't 1, so the ordinary case stays quiet and a line with
    // rateX in it means soft drift correction was actively pulling.
    ...(video.playbackRate !== 1 ? { rateX: video.playbackRate } : {}),
    // A nudge waiting for quiet, or playing in it (lib/quietSound).
    ...(wantedRate(video) !== 1 ? { nudgeX: wantedRate(video) } : {}),
    ...(video.error ? { mediaError: `${video.error.code}: ${video.error.message}` } : {}),
  };
}

/**
 * Chromium's non-standard heap counters, when the embedder exposes them.
 *
 * Directional rather than exact: much of what this player holds lives in
 * ArrayBuffers and the MSE SourceBuffer, which Chrome accounts for outside the
 * JS heap, so this under-reports true tab footprint. What it is good for is the
 * shape of the curve — a number that climbs across a session and never comes
 * down is the signature that was missing while the tab kept dying at ~3 GB with
 * nothing in the log to show for it.
 */
function heapSample(): Record<string, unknown> {
  const mem = (performance as Performance & {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
  }).memory;
  if (!mem) return {};
  return {
    heapUsedMB: mem.usedJSHeapSize / 1e6,
    heapLimitMB: mem.jsHeapSizeLimit / 1e6,
  };
}

/**
 * The segments of the stream playing, in film time — what a cut behind the
 * playhead has to respect. See lib/bufferTrim.
 */
function levelFragments(hls: Hls): Array<{ start: number; duration: number; gap?: boolean }> | null {
  const level = hls.levels[hls.currentLevel] ?? hls.levels[hls.loadLevel] ?? hls.levels[0];
  return level?.details?.fragments ?? null;
}

/**
 * Where a skip to `atS` lands: on the next segment's keyframe when `atS`
 * leaves only a sliver of its own (lib/roomWait landingFor), so that the one
 * segment is enough to start on. A segment is fetched whole: on 22 October a
 * skip back in 1917, whose keyframes are ten seconds apart, landed a second
 * from the end of one, fetched its 16 MB for that second, and the room waited
 * six more for the next. Never further than the segments listed. A title
 * started part-way in lands the same way: 1917 resumed at 16:26.6 later that
 * day, 2.85 s before a keyframe, and the room waited 7.4 s for a second
 * 13 MB segment.
 */
function skipLanding(atS: number, fragments: ReadonlyArray<{ start: number; duration: number; url?: string; gap?: boolean }> | null): number {
  // By keyframe groups: a copy's long segment comes in pieces (lib/keyframeGroups).
  const listed = keyframeGroups(fragments)?.filter((f) => !f.gap) ?? [];
  const last = listed[listed.length - 1];
  return last ? landingFor(atS, listed, last.start + last.duration - 1) : atS;
}

/**
 * Segments with the sizes a copy's playlist gives them (n=), for lib/roomWait's
 * landingBySize: those in the browser's cache marked `cached`, and each piece of
 * a copy's long segment with the pieces before it that have to come first.
 */
function sizedSegments(
  fragments: ReadonlyArray<{ start: number; duration: number; url?: string }> | null,
  cached?: ReadonlySet<number>,
): Array<{ start: number; duration: number; bytes: number | null; cached?: boolean; leadInBytes: number | null }> | null {
  if (!fragments) return null;
  const sized = fragments.map((f, k) => ({
    start: f.start, duration: f.duration, url: f.url, bytes: segmentBytesOf(f.url ?? ""), ...(cached?.has(k) ? { cached: true } : {}),
  }));
  const leadIn = leadInBytes(sized);
  return sized.map(({ url: _url, ...s }, k) => ({ ...s, leadInBytes: leadIn[k] }));
}

/**
 * Where a cut behind the playhead may end, at most `wantS`: never into the
 * segment before the one playing, since Chrome carries every cut on to the
 * next keyframe — see lib/bufferTrim. A copy's long segment comes in pieces,
 * and only the first of each opens on a keyframe, so it goes by keyframe
 * groups (lib/keyframeGroups). Without the segments, half a minute back,
 * which clears the longest gap between keyframes there is.
 */
function backCutS(hls: Hls, nowS: number, wantS: number): number | null {
  const fragments = levelFragments(hls);
  if (!fragments) return Math.min(wantS, nowS - BACK_BUFFER_S);
  return safeBackCutS(keyframeGroups(fragments), nowS, wantS);
}


/**
 * Drop buffered media more than backS behind the playhead, returning what
 * was trimmed. Nothing ahead of it.
 *
 * hls.js's own back-buffer eviction is switched off (backBufferLength is
 * Infinity): it cuts a fixed distance behind the playhead, which on a heavy
 * copied film lands inside the stretch being played — see lib/bufferTrim.
 * This cuts only as far as is safe. `BUFFER_FLUSHING` with a falsy `type` is
 * the same public event hls.js's own path raises, and it queues behind
 * in-flight appends.
 */
function trimMediaBuffer(hls: Hls, video: HTMLVideoElement, backS: number): Record<string, unknown> | null {
  const { buffered } = video;
  if (buffered.length === 0) return null;
  const now = video.currentTime;
  // This stream's back window — see backBufferFor — cut short of the segment
  // before the one playing. Nothing ahead of the playhead is cut: hls.js
  // fetches no more than maxBufferLength ahead, and what is cut ahead and
  // fetched again comes back with a hole where it meets what was kept
  // (lib/bufferTrim). Snowden stopped at 2:06:55 on 3 November where this cut
  // two minutes ahead, the last segment it had fetched.
  const backTarget = backCutS(hls, now, now - backS);
  const start = buffered.start(0);
  const end = buffered.end(buffered.length - 1);

  const trimmed: Record<string, unknown> = {};
  if (backTarget !== null && backTarget > start + BUFFER_TRIM_SLACK_S) {
    hls.trigger(Hls.Events.BUFFER_FLUSHING, { startOffset: 0, endOffset: backTarget, type: null });
    trimmed.backFromS = start;
    trimmed.backToS = backTarget;
  }
  return Object.keys(trimmed).length > 0 ? { ...trimmed, spanBeforeS: end - start } : null;
}

/**
 * Pull the integer segment index out of an HLS segment URL — Plex's segments
 * end in `00179.ts` (optionally `media-00179.ts`, optionally `?query`), the
 * ffmpeg engine's fMP4 ones in `00179.m4s`, and the pieces it cuts a long one
 * into in `00179aa.m4s`, `00179ab.m4s`…, each read as the segment's number.
 * Returns -1 when the shape is unfamiliar, so callers can log "unknown"
 * rather than NaN.
 */
function segIndexFromUrl(url: string | undefined | null): number {
  if (!url) return -1;
  const m = url.match(/(\d+)(?:[a-z]{2})?\.(?:ts|m4s)(?:[?#&]|$)/);
  return m ? parseInt(m[1], 10) : -1;
}

/**
 * hls.js's stream-controller state and current fragment, read defensively off
 * fields hls.js does not expose in its types. This is the one signal that
 * distinguishes "the loader stopped asking for fragments" from "it is stuck
 * waiting on one" when a stall throws no error — see the stall watchdog.
 */
function hlsLoadingState(hls: unknown): Record<string, unknown> {
  const sc = (hls as { streamController?: {
    state?: string;
    fragCurrent?: { sn?: number; url?: string };
  } })?.streamController;
  if (!sc) return { hlsState: "unknown" };
  return {
    hlsState: sc.state ?? "unknown",
    hlsFragSn: sc.fragCurrent?.sn ?? "none",
    hlsFragSeg: segIndexFromUrl(sc.fragCurrent?.url),
  };
}

interface PlayerProps {
  item: PlexItem;
  isHost: boolean;
  /** Our own Discord user id — lets the people panel label and skip ourselves. */
  selfUserId?: string | null;
  sharePresenceDetails: boolean;
  onSharePresenceDetails: (share: boolean) => void;
  subtitles: boolean;
  /** Seconds to start at, from the initiating host's personal history. Consumed once, on mount:
   *  a later item (queue advance, next episode) starts from the beginning. */
  resumePosition?: number;
  onBack: () => void;
  /** Where an episode goes when it finishes, or when the end card is dismissed:
   *  the show's page. Omit to fall back to a plain back. */
  onFinished?: (item: PlexItem) => void;
  /** Opens Discord's invite dialog for this activity's channel. Omit to hide. */
  onInvite?: () => Promise<InviteResult>;
  /** Which of the item's files to play, for a title Plex holds more than one of.
   *  Set only by the host's detail view; a viewer leaves it undefined and the
   *  server plays whichever file the session was started on. */
  mediaIndex?: number;
  /** Tracks chosen on the detail page, naming the stream this client opens on.
   *  Only the client that starts the room has them. */
  audioStreamId?: number;
  subtitleStreamId?: number;
  syncState?: SyncState;
  syncActions?: SyncActions;
  onPlayNext?: (item: QueueItem) => void;
  /** Full player or the Activity's own persistent, video-only PiP surface. */
  presentation?: "full" | "pip";
  /** Move to browsing without invoking the player's leave/stop path. */
  onMinimize?: () => void;
  /** Restore PiP to the full player. Invoked only by an intentional double-click. */
  onRestore?: () => void;
  /** Opens a cast member's page, with the player going on in PiP. */
  onOpenPerson?: (person: { name: string; thumb?: string | null }) => void;
  /** Discord shows the Activity small: in its own picture-in-picture, or as a
   *  tile in a call's grid (useDiscord). The picture is copied onto a canvas
   *  then, as in this player's PiP — see the <video>. */
  smallInDiscord?: boolean;
}

const PIP_DEFAULT_ASPECT = 16 / 9;
const PIP_MIN_WIDTH = 240;
const PIP_MAX_WIDTH = 1200;
const PIP_MAX_VIEWPORT_FRACTION = 0.8;

function pipBounds(aspect = PIP_DEFAULT_ASPECT): { viewportWidth: number; viewportHeight: number; minWidth: number; maxWidth: number } {
  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 720 : window.innerHeight;
  const phone = typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches;
  const maxWidth = Math.max(1, Math.min(
    PIP_MAX_WIDTH,
    phone ? viewportWidth - PIP_MARGIN * 2 : viewportWidth * PIP_MAX_VIEWPORT_FRACTION,
    (viewportHeight - PIP_MARGIN * 2) * aspect,
  ));
  return {
    viewportWidth,
    viewportHeight,
    minWidth: Math.min(phone ? 160 : PIP_MIN_WIDTH, maxWidth),
    maxWidth,
  };
}

function defaultPipWidth(aspect = PIP_DEFAULT_ASPECT): number {
  const { viewportWidth, minWidth, maxWidth } = pipBounds(aspect);
  const phone = typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches;
  return Math.min(maxWidth, Math.max(minWidth, viewportWidth * (phone ? 0.62 : 0.3)));
}

function dockPip({ edge, offset }: PipDock, width: number, aspect = PIP_DEFAULT_ASPECT): PipRect {
  const { viewportWidth, viewportHeight, minWidth, maxWidth } = pipBounds(aspect);
  const nextWidth = Math.min(maxWidth, Math.max(minWidth, width));
  const height = nextWidth / aspect;
  const horizontalTravel = Math.max(0, viewportWidth - nextWidth - PIP_MARGIN * 2);
  const verticalTravel = Math.max(0, viewportHeight - height - PIP_MARGIN * 2);
  const clampedOffset = Math.max(0, Math.min(1, offset));
  return {
    left: edge === "left"
      ? PIP_MARGIN
      : edge === "right"
        ? viewportWidth - nextWidth - PIP_MARGIN
        : PIP_MARGIN + horizontalTravel * clampedOffset,
    top: edge === "top"
      ? PIP_MARGIN
      : edge === "bottom"
        ? viewportHeight - height - PIP_MARGIN
        : PIP_MARGIN + verticalTravel * clampedOffset,
    width: nextWidth,
    height,
  };
}

function defaultPipDock(): PipDock {
  return { edge: "bottom", offset: 1 };
}

/**
 * How much of a title a host on their own must have watched for Back to keep
 * it in PiP. Less than that, and Back ends the stream: PiP is for coming back
 * to something you have been watching, not for a title you have only just
 * opened. Watched means time spent playing, not where the playhead is.
 */
const PIP_MIN_WATCHED_SHARE = 0.25;

export function Player({ item, isHost, selfUserId = null, sharePresenceDetails, onSharePresenceDetails, subtitles, resumePosition, mediaIndex, audioStreamId, subtitleStreamId, onBack, onFinished, onInvite, syncState, syncActions, onPlayNext, presentation = "full", onMinimize, onRestore, onOpenPerson, smallInDiscord = false }: PlayerProps) {
  const isPip = presentation === "pip";
  /** isPip, for the health sample's timer. */
  const isPipRef = useRef(isPip);
  isPipRef.current = isPip;
  const pipPhone = useMediaQuery(PHONE_QUERY);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  /** This user, for callbacks that outlive a render — see holdsForHeldSkip. */
  const selfUserIdRef = useRef(selfUserId);
  selfUserIdRef.current = selfUserId;
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [buffering, setBuffering] = useState(true);
  // "Host is seeking…", raised on each seek somebody else makes and cleared
  // once the picture is back (see effect below).
  const [hostSeeking, setHostSeeking] = useState(false);
  /** The last seek this player has heard of — see the effect below. */
  const seenSeekSeqRef = useRef(syncState?.seekSeq ?? 0);
  /** Whether the loading screen came up for the seek hostSeeking is about. */
  const seekLoadingSeenRef = useRef(false);
  const hostSeekingAtRef = useRef(0);
  /**
   * The first moments of a seek heard (HOST_SEEKING_FLASH_MS), when "Host is
   * seeking…" is said whatever else is true. After them a viewer whose own
   * picture is in, waiting for the host's, says "Waiting for host…" instead:
   * on 17 December viewers read "Host is seeking…" all through the wait for a
   * host that had long since skipped.
   */
  const [seekFlash, setSeekFlash] = useState(false);
  /**
   * A seek heard is about somebody else's skip: this player's own, after it,
   * puts an end to what is said of it. On 17 December, the host and its
   * co-host skipping by turns, each read the other's "…is seeking" over a
   * skip of its own.
   */
  /**
   * This player's own skip: since when it has been gathering presses (the
   * controls send them as one a moment after the last, Controls
   * SKIP_STACK_MS), and when it was sent. A seek somebody else made that the
   * server took before this player's own reached it is overtaken by it — the
   * room goes where the later one sends it — so it says nothing of itself
   * here and leaves the bar alone: on 17 December the host, skipping after its
   * co-host, read "Co-host is seeking…" over the start of its own skip. One
   * the server took after this player's is the room's, and is said as ever.
   */
  const ownSkipRef = useRef<{ gatheringSince: number | null; sentAt: number }>({ gatheringSince: null, sentAt: 0 });
  const clearHeardSeek = useCallback(() => {
    setHostSeeking(false);
    setSeekFlash(false);
    seekLoadingSeenRef.current = false;
  }, []);
  /** This player sends a seek of its own: what it heard of another's is done with. */
  const forgetHeardSeek = useCallback(() => {
    clearHeardSeek();
    ownSkipRef.current = { gatheringSince: null, sentAt: Date.now() };
  }, [clearHeardSeek]);
  /** This player begins a skip of its own, sent a moment later (Controls onSkipStarted). */
  const ownSkipStarted = useCallback(() => {
    clearHeardSeek();
    ownSkipRef.current = { ...ownSkipRef.current, gatheringSince: Date.now() };
  }, [clearHeardSeek]);
  const [showTrackSwitcher, setShowTrackSwitcher] = useState(false);
  const [trackSwitching, setTrackSwitching] = useState<"audio" | "subtitle" | "quality" | null>(null);
  /** The switch is the host's, which took this player with it. */
  const [trackSwitchByHost, setTrackSwitchByHost] = useState(false);
  /**
   * The switch the stream is being rebuilt for, and when it began: said on the
   * loading screen until a stream built since then has shown a picture. The
   * freeze-frame above goes as soon as the new stream's playlist is in — for
   * a player following the host that is almost at once — and the rest of the
   * wait read "Loading…", with nothing to say the host had switched anything.
   *
   * From when it began, because a switch is often heard in two steps — the
   * new tracks, then the stream for them once whoever drives it has it up —
   * and in between the old stream is still on screen. Lifted when "the
   * picture is back", it was lifted in that gap, by the picture it replaces.
   */
  const [switchingFor, setSwitchingFor] = useState<{ kind: "audio" | "subtitle" | "quality"; byHost: boolean; since: number } | null>(null);
  /** The same, for the effects that act on it in the commit that set it. */
  const switchingForRef = useRef<typeof switchingFor>(null);
  const sayingSwitch = (next: typeof switchingFor) => {
    switchingForRef.current = next;
    setSwitchingFor(next);
  };
  /** A switch begun, here or by the host: the frame held over it, and said. */
  const beginSwitch = (kind: "audio" | "subtitle" | "quality", byHost: boolean) => {
    canvasRef.current = captureFrame(videoRef.current) ?? canvasRef.current;
    setTrackSwitching(kind);
    setTrackSwitchByHost(byHost);
    sayingSwitch({ kind, byHost, since: Date.now() });
  };
  /** When the stream that last showed a picture was built — see switchingFor. */
  const [streamShownAt, setStreamShownAt] = useState(0);
  const streamBuiltAtRef = useRef(0);
  /**
   * This stream's start, for Stats for nerds and the logs: from asking for it
   * to its picture playing with the loading screen down, and its stops while
   * playing in the START_WATCH_S after (lib/statsHealth startSummary).
   */
  const startRef = useRef<{
    builtAt: number; tookMs: number | null; playingAt: number; stops: number; stoppedMs: number; stopSince: number; told: boolean;
  } | null>(null);
  // Transient play/pause acknowledgement. `at` is part of the key so a rapid
  // second toggle restarts the animation instead of being swallowed by React
  // seeing the same value.
  const [tapAck, setTapAck] = useState<{ kind: "play" | "pause"; at: number } | null>(null);
  // Target of an in-flight seek-restart, or null when playback is settled. The
  // scrub bar reads this so it stays where the viewer aimed instead of snapping
  // to 0:00 while the replacement transcode spins up.
  const [restartingTo, setRestartingTo] = useState<number | null>(null);
  /** restartingTo, for the element's handlers. */
  const restartingToRef = useRef<number | null>(null);
  restartingToRef.current = restartingTo;
  /**
   * Whether the element has got to where the bar holds (restartingTo), or
   * near past it, as a catch-up's keyframe puts it. A picture that came in
   * elsewhere — an earlier skip's, finishing — doesn't let the bar go: on 17
   * December, skips coming thick from the host and its co-host, an earlier
   * one's playing put the bar back to where it was, and the host's skip never
   * showed on it.
   */
  const atHeldTarget = useCallback((video: HTMLVideoElement): boolean => {
    const t = restartingToRef.current;
    return t === null || (video.currentTime >= t - HELD_TARGET_BEFORE_S && video.currentTime <= t + HELD_TARGET_PAST_S);
  }, []);
  // Whether the last frame is standing in for a stream that is being rebuilt.
  // Cleared the moment real frames resume — see the `playing` handler.
  const [holdingFrame, setHoldingFrame] = useState(false);
  /**
   * Legacy room queue state, which currently has nothing to open it.
   *
   * Its button lived at the right-hand end of the control bar and was taken out
   * when that bar was rearranged. The protocol remains compatible with rooms
   * that already contain queued items, but this client no longer offers an Add
   * to Queue action or a queue-management surface.
   *
   * Left wired so restoring an opener is one line, wherever it should go.
   */
  const [showQueuePanel, setShowQueuePanel] = useState(false);
  const [showPeoplePanel, setShowPeoplePanel] = useState(false);
  const [showStats, setShowStats] = useState(false);
  /** The server's account of the stream playing — see StreamNotes. */
  const [streamNotes, setStreamNotes] = useState<StreamNotes | null>(null);
  const streamNotesRef = useRef<StreamNotes | null>(null);
  /** This viewer's quality ceiling — see lib/quality.ts. */
  const quality = usePreferredQuality();
  /** A lower quality to suggest, after a lot of buffering; null when not. */
  const [offerLowerQuality, setOfferLowerQuality] = useState<number | null>(null);
  const offerLowerQualityRef = useRef<number | null>(null);
  offerLowerQualityRef.current = offerLowerQuality;
  /** 10-bit video dropping frames here, and certainly because it is 10-bit (lib/tenBit): the question, then
   *  a word on where to undo a yes. */
  const [tenBitAsk, setTenBitAsk] = useState<"ask" | "done" | null>(null);
  /** When this player last stalled for want of data, for taking the hint down
   *  once it has stopped — see lib/bufferingOffer, takeOfferDown. */
  const lastStarvedAtRef = useRef(0);
  useEffect(() => {
    if (tenBitAsk !== "done") return;
    const t = setTimeout(() => setTenBitAsk(null), TEN_BIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [tenBitAsk]);
  /** The seconds this player spent starved, recently — see lib/bufferingOffer. */
  const starvedSecondsRef = useRef<number[]>([]);
  /** Until when starving isn't counted: a stream starting, or "not now". */
  const rebufferQuietUntilRef = useRef(0);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const initialPipDockRef = useRef<PipDock>(defaultPipDock());
  const [pipDock, setPipDock] = useState<PipDock>(initialPipDockRef.current);
  const pipDockRef = useRef(pipDock);
  pipDockRef.current = pipDock;
  const [pipAspect, setPipAspect] = useState(PIP_DEFAULT_ASPECT);
  const pipAspectRef = useRef(pipAspect);
  pipAspectRef.current = pipAspect;
  const [pipRect, setPipRect] = useState<PipRect>(() => dockPip(initialPipDockRef.current, defaultPipWidth()));
  const pipRectRef = useRef(pipRect);
  pipRectRef.current = pipRect;
  const [pipInteracting, setPipInteracting] = useState(false);
  const pipDragRef = useRef<{ pointerId: number; startX: number; startY: number; rect: PipRect; restingRect: PipRect; moved: boolean } | null>(null);
  const pipResizeRef = useRef<{ pointerId: number; startX: number; width: number; rect: PipRect; handle: "top-left" | "top-right" | "bottom-left" | "bottom-right" } | null>(null);
  const lastPipDragAtRef = useRef(0);
  const pipMotionRef = useRef(startPipMotion(0, 0, 0));
  const pipTouchRef = useRef<{
    kind: "drag" | "pinch";
    startX: number;
    startY: number;
    distance: number;
    width: number;
    rect: PipRect;
    restingRect: PipRect;
    moved: boolean;
  } | null>(null);
  const [pipControlsVisible, setPipControlsVisible] = useState(false);
  const [pipPlaying, setPipPlaying] = useState(false);
  // Next item to offer, auto-resolved from the series. Queue takes precedence
  // over this at render time — a queued item is a deliberate choice, this is a guess.
  const [nextEpisode, setNextEpisode] = useState<PlexItem | null>(null);
  // Previous episode, for the control-bar back button. Not used by the card.
  const [prevEpisode, setPrevEpisode] = useState<PlexItem | null>(null);
  // Whether there is a series around this item. Separate from having a next or
  // a previous episode, because a film and the last episode of a show both have
  // neither, and only one of them should be showing episode buttons at all.
  const [inSeries, setInSeries] = useState(false);
  const [nearEnd, setNearEnd] = useState(false);
  // The item has genuinely finished, as opposed to merely being close to the
  // end. Drives the end-of-playback screen; nearEnd only drives the corner card.
  const [playbackEnded, setPlaybackEnded] = useState(false);
  // Where the title's content really ends, when its stream turns out to stop
  // short of the runtime the playlist was built for — see endAtBreak in the HLS
  // effect. Null for an ordinary stream. The ref is for listeners.
  const [contentEndsAtS, setContentEndsAtS] = useState<number | null>(null);
  const contentEndsAtRef = useRef<number | null>(null);
  contentEndsAtRef.current = contentEndsAtS;
  // Whether the "what comes after this" lookup has answered. The end screen has
  // to wait for it: an item that ends before the answer arrives would otherwise
  // look like it has no next episode and close the player on a series.
  const [siblingsResolved, setSiblingsResolved] = useState(false);
  // Which item the card was dismissed for. Compared against the live ratingKey,
  // so it self-clears on advance rather than latching.
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const nextEpisodeRef = useRef<PlexItem | null>(null);
  nextEpisodeRef.current = nextEpisode;
  const prevEpisodeRef = useRef<PlexItem | null>(null);
  prevEpisodeRef.current = prevEpisode;

  const settlePip = useCallback((rect: PipRect, withMomentum = false) => {
    const aspect = pipAspectRef.current;
    const { viewportWidth, viewportHeight } = pipBounds(aspect);
    const viewport = { width: viewportWidth, height: viewportHeight };
    const dock = withMomentum
      ? releasePipDock(rect, viewport, pipDockRef.current.edge, pipMotionRef.current, performance.now())
      : pipDockForRect(rect, viewport, pipDockRef.current.edge);
    const snapped = dockPip(dock, rect.width, aspect);
    pipDockRef.current = dock;
    pipRectRef.current = snapped;
    setPipDock(dock);
    setPipRect(snapped);
    setPipInteracting(false);
  }, []);

  const startPipVelocity = useCallback((x: number, y: number) => {
    pipMotionRef.current = startPipMotion(x, y, performance.now());
  }, []);

  const updatePipVelocity = useCallback((x: number, y: number) => {
    samplePipMotion(pipMotionRef.current, x, y, performance.now());
  }, []);

  // CSS settling has a destination state ahead of the visible position. A new
  // grab must begin at the visible rectangle so it can interrupt the animation.
  const grabPipRect = useCallback((): PipRect => {
    const visible = zoomRootRef.current?.getBoundingClientRect();
    const rect = visible && visible.width > 0
      ? { left: visible.left, top: visible.top, width: visible.width, height: visible.height }
      : pipRectRef.current;
    pipRectRef.current = rect;
    setPipRect(rect);
    setPipInteracting(true);
    return rect;
  }, []);

  const startPipDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPip || event.button !== 0 || event.pointerType === "touch") return;
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || target.closest("button, [role='separator'], [data-pip-interactive]")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const restingRect = pipRectRef.current;
    const rect = grabPipRect();
    startPipVelocity(event.clientX, event.clientY);
    pipDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect,
      restingRect,
      moved: false,
    };
  }, [isPip, grabPipRect, startPipVelocity]);

  const movePip = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pipDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    updatePipVelocity(event.clientX, event.clientY);
    if (!drag.moved && Math.hypot(dx, dy) < PIP_DRAG_SLOP) return;
    drag.moved = true;
    event.preventDefault();
    lastPipDragAtRef.current = Date.now();
    const { viewportWidth, viewportHeight } = pipBounds(pipAspectRef.current);
    const next = clampPipRect({
      ...drag.rect,
      left: drag.rect.left + dx,
      top: drag.rect.top + dy,
    }, { width: viewportWidth, height: viewportHeight });
    pipRectRef.current = next;
    setPipRect(next);
  }, [updatePipVelocity]);

  const endPipDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pipDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    pipDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.moved) {
      lastPipDragAtRef.current = Date.now();
      settlePip(pipRectRef.current, event.type === "pointerup");
    } else {
      // A click during settling pauses it only while pressed. If no drag
      // follows, finish the original docking rather than strand PiP mid-screen.
      pipRectRef.current = drag.restingRect;
      setPipRect(drag.restingRect);
      setPipInteracting(false);
    }
  }, [settlePip]);

  const startPipResize = useCallback((event: ReactPointerEvent<HTMLDivElement>, handle: "top-left" | "top-right" | "bottom-left" | "bottom-right") => {
    if (!isPip || event.button !== 0 || event.pointerType === "touch") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = grabPipRect();
    pipResizeRef.current = { pointerId: event.pointerId, startX: event.clientX, width: rect.width, rect, handle };
    lastPipDragAtRef.current = Date.now();
  }, [isPip, grabPipRect]);

  const movePipResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const resize = pipResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    const growsRight = resize.handle.endsWith("right");
    const rawWidth = resize.width + (event.clientX - resize.startX) * (growsRight ? 1 : -1);
    const aspect = pipAspectRef.current;
    const { minWidth, maxWidth } = pipBounds(aspect);
    const width = Math.min(maxWidth, Math.max(minWidth, rawWidth));
    const height = width / aspect;
    const right = resize.rect.left + resize.rect.width;
    const bottom = resize.rect.top + resize.rect.height;
    const next = {
      left: growsRight ? resize.rect.left : right - width,
      top: resize.handle.startsWith("bottom") ? resize.rect.top : bottom - height,
      width,
      height,
    };
    pipRectRef.current = next;
    setPipRect(next);
  }, []);

  const endPipResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const resize = pipResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    pipResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    settlePip(pipRectRef.current);
  }, [settlePip]);

  const restoreFromPip = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || target.closest("button, [role='separator'], [data-pip-interactive]")) return;
    event.preventDefault();
    event.stopPropagation();
    // A drag produces click events on some webviews. Only a clean double-click
    // is allowed to restore the full player.
    if (Date.now() - lastPipDragAtRef.current < 350) return;
    onRestore?.();
  }, [onRestore]);

  useEffect(() => {
    if (!isPip) return;
    const onResize = () => setPipRect((rect) => dockPip(pipDock, rect.width, pipAspectRef.current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [isPip, pipDock]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const updateAspect = () => {
      if (!(video.videoWidth > 0) || !(video.videoHeight > 0)) return;
      const nextAspect = video.videoWidth / video.videoHeight;
      if (!Number.isFinite(nextAspect) || nextAspect <= 0) return;
      pipAspectRef.current = nextAspect;
      setPipAspect(nextAspect);
      setPipRect((rect) => dockPip(pipDock, rect.width, nextAspect));
    };
    video.addEventListener("loadedmetadata", updateAspect);
    video.addEventListener("resize", updateAspect);
    updateAspect();
    return () => {
      video.removeEventListener("loadedmetadata", updateAspect);
      video.removeEventListener("resize", updateAspect);
    };
  }, [item.ratingKey, pipDock]);

  useEffect(() => {
    const root = zoomRootRef.current;
    if (!isPip || !root) return;
    const distance = (touches: TouchList) => {
      const a = touches[0];
      const b = touches[1] ?? a;
      return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    };
    const isControl = (target: EventTarget | null) =>
      target instanceof Element && !!target.closest("button, [data-pip-control], [data-pip-interactive]");
    const start = (event: TouchEvent) => {
      if (isControl(event.target) || event.touches.length === 0) {
        pipTouchRef.current = null;
        return;
      }
      if (event.touches.length >= 2) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const restingRect = pipRectRef.current;
        const rect = grabPipRect();
        pipTouchRef.current = {
          kind: "pinch",
          startX: 0,
          startY: 0,
          distance: distance(event.touches),
          width: rect.width,
          rect,
          restingRect,
          moved: false,
        };
        return;
      }
      const touch = event.touches[0];
      const restingRect = pipRectRef.current;
      const rect = grabPipRect();
      startPipVelocity(touch.clientX, touch.clientY);
      pipTouchRef.current = {
        kind: "drag",
        startX: touch.clientX,
        startY: touch.clientY,
        distance: 0,
        width: rect.width,
        rect,
        restingRect,
        moved: false,
      };
    };
    const move = (event: TouchEvent) => {
      let gesture = pipTouchRef.current;
      if (!gesture || isControl(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.touches.length >= 2) {
        if (gesture.kind !== "pinch") {
          gesture = {
            ...gesture,
            kind: "pinch",
            distance: distance(event.touches),
            width: pipRectRef.current.width,
            rect: pipRectRef.current,
          };
          pipTouchRef.current = gesture;
        }
        const ratio = gesture.distance > 0 ? distance(event.touches) / gesture.distance : 1;
        const aspect = pipAspectRef.current;
        const { viewportWidth, viewportHeight, minWidth, maxWidth } = pipBounds(aspect);
        const width = Math.min(maxWidth, Math.max(minWidth, gesture.width * ratio));
        const height = width / aspect;
        const centerX = gesture.rect.left + gesture.rect.width / 2;
        const centerY = gesture.rect.top + gesture.rect.height / 2;
        const next = {
          left: Math.min(viewportWidth - width, Math.max(0, centerX - width / 2)),
          top: Math.min(viewportHeight - height, Math.max(0, centerY - height / 2)),
          width,
          height,
        };
        gesture.moved = gesture.moved || Math.abs(width - gesture.width) > 2;
        pipRectRef.current = next;
        setPipRect(next);
        return;
      }
      if (gesture.kind !== "drag" || event.touches.length !== 1) return;
      const touch = event.touches[0];
      updatePipVelocity(touch.clientX, touch.clientY);
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (!gesture.moved && Math.hypot(dx, dy) < PIP_DRAG_SLOP) return;
      gesture.moved = true;
      const { viewportWidth, viewportHeight } = pipBounds(pipAspectRef.current);
      const next = clampPipRect({
        ...gesture.rect,
        left: gesture.rect.left + dx,
        top: gesture.rect.top + dy,
      }, { width: viewportWidth, height: viewportHeight });
      pipRectRef.current = next;
      setPipRect(next);
    };
    const end = (event: TouchEvent) => {
      const gesture = pipTouchRef.current;
      if (!gesture || (event.type !== "touchcancel" && event.touches.length > 0)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      pipTouchRef.current = null;
      if (gesture.moved || gesture.kind === "pinch") {
        lastPipDragAtRef.current = Date.now();
        settlePip(pipRectRef.current, gesture.kind === "drag" && event.type !== "touchcancel");
      } else {
        setPipInteracting(false);
        if (event.type === "touchcancel") {
          pipRectRef.current = gesture.restingRect;
          setPipRect(gesture.restingRect);
        } else onRestore?.();
      }
    };
    root.addEventListener("touchstart", start, { passive: false, capture: true });
    root.addEventListener("touchmove", move, { passive: false, capture: true });
    root.addEventListener("touchend", end, { passive: false, capture: true });
    root.addEventListener("touchcancel", end, { passive: false, capture: true });
    return () => {
      root.removeEventListener("touchstart", start, true);
      root.removeEventListener("touchmove", move, true);
      root.removeEventListener("touchend", end, true);
      root.removeEventListener("touchcancel", end, true);
    };
  }, [isPip, onRestore, grabPipRect, settlePip, startPipVelocity, updatePipVelocity]);

  useEffect(() => {
    if (!isPip) return;
    const cancel = () => {
      if (!pipDragRef.current && !pipTouchRef.current && !pipResizeRef.current) return;
      pipDragRef.current = null;
      pipTouchRef.current = null;
      pipResizeRef.current = null;
      settlePip(pipRectRef.current);
    };
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [isPip, settlePip]);

  useEffect(() => {
    pipDragRef.current = null;
    pipTouchRef.current = null;
    pipResizeRef.current = null;
    if (!isPip) return;
    // Every minimize is a fresh PiP session. Placement and size are deliberately
    // reset instead of carrying an old drag from another title or device size.
    const dock = defaultPipDock();
    const rect = dockPip(dock, defaultPipWidth(pipAspectRef.current), pipAspectRef.current);
    pipDockRef.current = dock;
    setPipDock(dock);
    pipRectRef.current = rect;
    setPipRect(rect);
    setPipInteracting(false);
    // Developer note: PiP is video-only. Close every optional player surface;
    // the end card below is the sole intentional exception.
    setShowTrackSwitcher(false);
    setShowQueuePanel(false);
    setShowPeoplePanel(false);
    setShowStats(false);
    setShowSubtitleOffset(false);
    setShowZoomPanel(false);
    setConfirmingEnd(false);
  }, [isPip]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const update = () => setPipPlaying(!video.paused && !video.ended);
    update();
    video.addEventListener("play", update);
    video.addEventListener("pause", update);
    video.addEventListener("ended", update);
    return () => {
      video.removeEventListener("play", update);
      video.removeEventListener("pause", update);
      video.removeEventListener("ended", update);
    };
  }, [item.ratingKey]);
  /** Bytes of video received on this stream, for the health log. */
  const receivedRef = useRef(0);
  /** The stream's segment loader (lib/segmentLoader), for the health log. */
  const segmentLoaderRef = useRef<SegmentLoader | null>(null);
  // Rolling record of the segment loader's activity, filled from its
  // onSegment* events below. A silent mid-video stall parks the buffer with
  // no error thrown, and the health sample alone can't say whether the loader
  // stopped fetching segments or hls.js stopped appending them. This captures
  // the last thing the loader actually did so the stall watchdog can
  // attribute the freeze to one side or the other.
  const engineLoaderRef = useRef({
    lastStartSeg: -1, lastLoadedSeg: -1, lastErrorSeg: -1,
    lastEventAt: 0, lastError: null as string | null,
    starts: 0, loaded: 0, errors: 0, aborts: 0,
    // When the last bytes of any segment arrived. A playhead waiting on a big
    // segment that is still coming in is slow, not wedged.
    lastChunkAt: 0,
    /** When a download last failed, other than by being called off. */
    lastErrorAt: 0,
  });
  /** Bytes arriving, as [when, bytes] per chunk — see connectionKbps — and
   *  when the stream they are for started. */
  const downloadSamplesRef = useRef<Array<[number, number]>>([]);
  const downloadSinceRef = useRef(0);
  /** The segments the loader is fetching, by URL, as [start, end] in film
   *  time — see the in-place seek's watchdog. */
  const inFlightRef = useRef(new Map<string, [number, number]>());
  /**
   * How fast each of a stream's first segments came, bits a second by URL,
   * timed from when the loader asked for it — what the "segment in" log
   * says, and what a copy's start goes by (see the keyframe start).
   */
  const firstSegmentSpeedRef = useRef(new Map<string, number>());
  /** The last segment in: how big, how long from the loader asking for it,
   *  and whether it was in the browser's cache — for Stats for nerds. */
  const lastSegmentRef = useRef<LastSegment | null>(null);
  /**
   * How long the last segment to come over the connection took, and how fast
   * things were coming in then — not one out of the browser's cache, which
   * says nothing of the connection (lib/roomWait cameFromCache) — for how far
   * past the room a follower lands (catchUpLeadS, landingBySize).
   */
  const networkSegmentMsRef = useRef<number | null>(null);
  const networkBytesPerSRef = useRef<number | null>(null);
  /**
   * While another player in the room is short of picture — joining, back from
   * a pop-out, its picture stopped (SyncState.othersLoading) — this one, with
   * plenty in hand, eases off the bot: one download at a time, a part at a
   * time. Every player's downloads come out of the bot's one upload; on 13
   * October, every time somebody joined or came back, the other went on
   * filling its buffer up to two minutes ahead at full speed beside them, and
   * they had a third to half of it — 6 to 30 Mbps, where alone they'd had 48 —
   * and took 12 to 34 seconds to be back in the film.
   */
  const easingOffRef = useRef(false);
  /** While somebody else is short, how far ahead it fetches at most — see CAP_WHILE_OTHERS_SHORT_S. Null: as far as ever. */
  const fetchCapRef = useRef<number | null>(null);
  /** Leaving segments past those of another player it shares Discord's cache with for that one to fetch first — see TRAIL_WHILE_IN_HAND_S. */
  const trailingRef = useRef(false);
  /** The segments had through Discord's proxy since the room was last told: what of each its cache answered (sendHand). */
  const gotSegmentsRef = useRef<Array<{ session: string; sn: number; colo: string; askedAt: number; inAt: number; bytes: number; hitBytes: number }>>([]);
  /** This stream's segments the loader has had whole (hls.js's sequence numbers), for the room — see handUpTo. */
  const loadedSnsRef = useRef(new Set<number>());
  /** Whether this player has told the room it is short of picture — see SHORT_OF_PICTURE_S. */
  const shortToldRef = useRef(false);
  /** The stream's way of putting its downloads to the mode easingOffRef says. */
  const applyDownloadsRef = useRef<(() => void) | null>(null);
  /**
   * What has come in, and for how long anything was coming in at all — the
   * speed of the connection while it is in use, which Stats for nerds plots.
   * hls.js's own estimate is a guess, worked out from what it was handed, and
   * read 5 Mbps through whole evenings of stalls; and what
   * arrives in a window drops to nothing whenever the buffer is full.
   */
  const downloadMeterRef = useRef({ bytes: 0, activeMs: 0, inFlight: 0, activeSince: 0 });
  const downloadMeter = useCallback(() => {
    const m = downloadMeterRef.current;
    return { bytes: m.bytes, activeMs: m.activeMs + (m.inFlight > 0 ? performance.now() - m.activeSince : 0) };
  }, []);
  /** The download meter read every quarter second, [when, bytes, ms with
   *  anything in flight], the last fifteen seconds of it: the speed things
   *  come in at, which readyToGo goes by. */
  const meterReadingsRef = useRef<Array<[number, number, number]>>([]);
  /** The segments that came from the bot in the last minute, for a landing's speed (lib/roomWait landingBytesPerS). */
  const botSegmentsRef = useRef<Array<{ at: number; bytes: number; ms: number }>>([]);
  /** The speed a landing past the room goes by — see lib/roomWait landingBytesPerS. */
  const landingSpeed = useCallback((again = false) => {
    const now = Date.now();
    const windowBps = comingInBytesPerS(meterReadingsRef.current, now) ?? networkBytesPerSRef.current;
    const bps = landingBytesPerS(windowBps, botSegmentsRef.current, now, again);
    logEvent("Sync", "the speed a landing goes by", {
      mbps: bps === null ? null : Number(((bps * 8) / 1e6).toFixed(1)),
      windowMbps: windowBps === null ? null : Number(((windowBps * 8) / 1e6).toFixed(1)),
      again,
    });
    return bps;
  }, []);
  /** When the picture has stopped for want of data while playing, lately —
   *  each stop asks for more in hand before going on (lib/readyCushion). */
  const stopsRef = useRef<number[]>([]);
  /** Stops while playing on this title — not a seek's wait — for Stats for nerds. */
  const stallStatsRef = useRef({ key: "", count: 0, totalMs: 0, since: 0 });
  /** When this stream's playlist came in, 0 before; and whether its picture
   *  has moved since — for what the loading screen says. */
  const manifestParsedAtRef = useRef(0);
  const pictureShownRef = useRef(false);
  /**
   * Set while this follower's stream, started where the room stood
   * (startByRoom), has its playlist and none of its picture in yet: given the
   * room as a seek just put it, loads from there if that is outside the
   * segment it is fetching (the stream effect; called for every seek heard).
   * On 17 December the host's resume landed
   * on the next keyframe 113 ms after a viewer's playlist came: the first
   * segment had been asked for from where the room was, 7.8 MB the room never
   * played, and the one it started in came after it, the picture 3 s late.
   */
  const followRoomUntilFirstInRef = useRef<((r: SyncState) => void) | null>(null);
  /**
   * Since the picture last moved: whether this player was sent somewhere new
   * (a seek of any kind), and whether the room ran on while it had nothing to
   * play there. A picture that then comes in is one nobody here has seen, and
   * late: it goes to where the room is before it is shown (onPlaying), however
   * little it is behind. On 11 December a viewer's picture after each of two
   * skips came in 2.3 and 2.8 s after the host's; under the 4 s a seek was
   * kept for, it played on that far behind, and the nudge, which plays only
   * while the film is quiet, took three minutes to close it.
   */
  const newPlaceRef = useRef(false);
  /** Seeks so far, for the poll that clears newPlaceRef: see there. */
  const seeksSeenRef = useRef(0);
  const wentOnWithoutRef = useRef(false);
  /**
   * The segments the loader holds, by URL, as [start, end] in film time:
   * everything it has fetched, which it keeps until the playhead has passed
   * it, whatever the browser's own buffer can take. See downloadedAheadS.
   */
  const engineHeldRef = useRef(new Map<string, HeldSegment>());
  /**
   * Whether the picture at `t` is held here: in the browser's buffer, or in
   * the loader's memory, which hands it over the moment it is asked — a
   * rewind past what the browser kept plays from there in a moment, without
   * loading anything (lib/bufferAhead).
   */
  const pictureHeldAt = useCallback((video: HTMLVideoElement, t: number): boolean => {
    if (isPositionBuffered(video, t)) return true;
    return heldRanges(engineHeldRef.current).some(([start, end]) => t >= start - 0.1 && t < end - 0.3);
  }, []);
  /** Whether enough picture is held here from `t` to start on — see pictureHeldAt. */
  const enoughHeldAt = useCallback((video: HTMLVideoElement, t: number): boolean => {
    const ranges = [...bufferedRanges(video.buffered), ...heldRanges(engineHeldRef.current)];
    const left = Number.isFinite(video.duration) ? video.duration - t - 0.25 : Infinity;
    return enoughToStart(coveredAheadS(t, ranges), left);
  }, []);
  /** Seconds downloaded past the playhead — see lib/bufferAhead. */
  /** Whether another player in the room is short of picture — see easingOffRef. */
  const othersShort = useCallback((): boolean => !!syncStateRef.current?.othersLoading, []);
  const downloadedAheadS = useCallback((): number => {
    const video = videoRef.current;
    if (!video || video.readyState === HTMLMediaElement.HAVE_NOTHING) return 0;
    const now = video.currentTime;
    return coveredAheadS(now, [...bufferedRanges(video.buffered), ...heldRanges(engineHeldRef.current)]);
  }, []);
  /**
   * Whether this player has picture enough in hand to go — to start, to start
   * again after it stopped, or back from a pop-out — and the room with it:
   * the next minute's segments in before the picture gets to them at the
   * speed things come in at, or plenty in hand whatever is coming, and more
   * for having stopped lately. See lib/readyCushion. Null while the picture
   * at the playhead, and a few seconds of it, isn't in the browser yet.
   * `patient`: nobody waits on this answer — a host catching up, the room
   * playing on without it — so it is never "waited long enough for more".
   */
  const readyToGo = useCallback((video: HTMLVideoElement | null, patient = false): Readiness | null => {
    const now = Date.now();
    // A wait is looked at every quarter second while it lasts; a gap is a new one.
    const wait = cushionWaitRef.current;
    if (now - wait.lastAt > 1_000) {
      wait.since = 0;
      wait.wentOn = null;
    }
    wait.lastAt = now;
    if (!video || !pictureReady(video)) {
      wait.since = 0;
      wait.wentOn = null;
      return null;
    }
    const nowS = video.currentTime;
    const held = engineHeldRef.current;
    const ranges = [...bufferedRanges(video.buffered), ...heldRanges(held)];
    const heldToS = nowS + coveredAheadS(nowS, ranges);
    const holds = (start: number, end: number) => ranges.some(([a, b]) => a <= start + 0.1 && b >= end - 0.3);
    const fragments = hlsRef.current ? levelFragments(hlsRef.current) : null;
    const upcoming = fragments
      ? fragments
        .filter((f) => f.start + f.duration > heldToS + 0.05 && f.start < nowS + LOOK_AHEAD_S && !holds(f.start, f.start + f.duration))
        .map((f) => ({ start: f.start, duration: f.duration, bytes: segmentBytesOf((f as { url?: string }).url ?? "") }))
      : null;
    let heldBytes = 0;
    let heldS = 0;
    for (const [start, end, bytes] of held.values()) {
      if (end > start) {
        heldBytes += bytes;
        heldS += end - start;
      }
    }
    stopsRef.current = stopsRef.current.filter((t) => now - t < RECENT_STOPS_MS);
    const r = readiness({
      nowS,
      heldToS,
      leftS: Number.isFinite(video.duration) ? video.duration - nowS - 0.25 : Infinity,
      upcoming,
      bytesPerS: comingInBytesPerS(meterReadingsRef.current, now),
      bytesPerFilmS: heldS > 0 ? heldBytes / heldS : null,
      stops: stopsRef.current.length,
      fallbackS: catchUpLeadS(networkSegmentMsRef.current ?? recentSegmentMs()),
      // A skip's wait counts no stops — but not on a stream re-encoded as it
      // plays, whose next segments come no faster than they are made and
      // shared out: see lib/readyCushion.
      skip: skipWaitRef.current && streamNotesRef.current?.video !== "transcode",
      waitedS: wait.since && !patient ? (now - wait.since) / 1000 : 0,
    });
    // Waiting for more than the least, from when it had the least — and once
    // gone on, gone on: a player that said it was ready after waiting its
    // longest, and the next moment that it wasn't, held the room as long again.
    // So for any ready: the next minute's lateness, from a speed measured
    // over the last few seconds, sat on the line after a skip in Project Hail
    // Mary on 23 October — in time, then 1.3 s late a quarter second later —
    // and each answer reached the room after the one before had: it ran,
    // waited, ran and waited again within half a second.
    if (r.why === "short of the least in hand") {
      wait.since = 0;
      wait.wentOn = null;
      return r;
    }
    if (!wait.since) wait.since = now;
    if (r.ready) wait.wentOn = r;
    else if (wait.wentOn) return wait.wentOn;
    return r;
  }, []);
  /** Since when this player has had the least in hand and waited for more, and
   *  when that was last looked at; and what said it could go on, once one did
   *  — see readyToGo. */
  const cushionWaitRef = useRef<{ since: number; lastAt: number; wentOn: Readiness | null }>({ since: 0, lastAt: 0, wentOn: null });
  /**
   * Whether the picture being waited for is a skip's: from a skip — the
   * host's own, or the room's — until the picture moves at the place it went
   * to, however long that takes to load (see lib/readyCushion). On 8 Mbps a
   * skip took long enough that it was taken for a stop's wait, and waited for
   * a stop's worth in hand.
   */
  const skipWaitRef = useRef(false);
  /** What a wait for more in hand was last said to be for — said once a wait. */
  const cushionSaidRef = useRef<Readiness | null>(null);
  /** Say when a player with its picture in waits for more before going on, and when it has enough. */
  const noteReadiness = useCallback((r: Readiness | null) => {
    const waiting = cushionSaidRef.current;
    if (r && !r.ready && !waiting) {
      cushionSaidRef.current = r;
      logEvent("Load", "picture in, waiting for more in hand before going on", {
        why: r.why,
        inHandS: Number(r.inHandS.toFixed(1)),
        leastS: r.leastS,
        ...(r.lateS !== null ? { nextMinuteLateS: Number(r.lateS.toFixed(1)) } : {}),
        stops: stopsRef.current.length,
      });
    } else if (r?.ready && waiting) {
      cushionSaidRef.current = null;
      logEvent("Load", "enough in hand to go on", {
        why: r.why,
        inHandS: Number(r.inHandS.toFixed(1)),
        ...(r.lateS !== null ? { nextMinuteLateS: Number(r.lateS.toFixed(1)) } : {}),
      });
    } else if (!r) {
      cushionSaidRef.current = null;
    }
  }, []);
  // Stall-watchdog bookkeeping: currentTime at the previous health tick, and
  // whether the current stall episode has already been logged — a multi-minute
  // freeze must produce one diagnostic, not one per tick.
  const lastTickTimeRef = useRef(-1);
  const stallLoggedRef = useRef(false);
  // The wedge watchdog's own state: consecutive stuck checks, where the
  // playhead was when we last looked, how many times we have intervened, and
  // when the last intervention was.
  const wedgeTicksRef = useRef(0);
  const wedgeLastPosRef = useRef(-1);
  const wedgeRecoveriesRef = useRef(0);
  const wedgeLastAtRef = useRef(0);
  /** When the playhead last started being stuck, or 0 while it isn't. */
  const wedgeStuckSinceRef = useRef(0);
  /** Where the wedge watchdog last rebuilt the stream: stuck there again, it may end the title. */
  const wedgeRebuiltAtRef = useRef<number | null>(null);
  // Plex intro/credits markers for the current item, and whichever one the
  // playhead currently sits inside (null when outside every window).
  const [markers, setMarkers] = useState<SkipMarker[]>([]);
  const [activeMarker, setActiveMarker] = useState<SkipMarker | null>(null);
  // Plex part id for hover-preview frames, or null when this item has none.
  const [previewPartId, setPreviewPartId] = useState<number | null>(null);
  // Plex part id of the file playing, once it is known which that is.
  const [filePartId, setFilePartId] = useState<number | null>(null);
  // How far the preview frames and a drawn subtitle have come, kept up to
  // date by the seek bar and the subtitle layer for Stats for nerds.
  const previewStatusRef = useRef<PreviewStatus | null>(null);
  const subtitleStatusRef = useRef<SubtitleLoadStatus | null>(null);
  /**
   * The player is going away, as opposed to rebuilding.
   *
   * React runs cleanups in the order the effects were declared, so this one —
   * declared above the HLS effect — has already run by the time that effect's
   * cleanup asks. It is the difference between "replace this transcode" and
   * "this person walked out of the room", which look identical from inside the
   * cleanup and want opposite things.
   */
  const unmountingRef = useRef(false);
  useEffect(() => () => { unmountingRef.current = true; }, []);

  // A join seek has happened and its startup cost hasn't been measured yet.
  // One-shot: cleared by the first frames that follow it.
  const joinSettleRef = useRef(false);
  // When this client's stream started running dry, or null while it is healthy.
  const starvedSinceRef = useRef<number | null>(null);
  // The variant this client has already acted on, so an assignment that moves it
  // somewhere new can be told from a re-announcement of the same stream.
  const appliedVariantKeyRef = useRef<string | null>(null);
  /** The title that variant was for: another title's tracks are another file's. */
  const appliedVariantTitleRef = useRef<string | null>(null);
  // The title this player opened on, and the last one whose tracks were restored
  // — see the track-restore effect. Both are per-mount, and the player is not
  // remounted between episodes, so "opened on" really does mean the episode this
  // viewer walked in during.
  const openedOnRatingKeyRef = useRef(item.ratingKey);
  const restoredTracksForRef = useRef<string | null>(null);
  /**
   * The streams this client is on, and the ones it was on for the title before.
   *
   * The second is what a new episode is matched against. It is a better source
   * than the stored preference: it is per room and per client, it cannot be
   * overwritten by another show, and it is true of somebody who never opened a
   * picker at all — the preference only knows about people who did.
   */
  const watchingRef = useRef<{ ratingKey: string; audioStreamId: number; subtitleStreamId: number } | null>(null);
  const wasWatchingRef = useRef<{ ratingKey: string; audioStreamId: number; subtitleStreamId: number } | null>(null);
  // Portable descriptions captured against the file this client is actually
  // playing. Unlike a later metadata lookup, this cannot decode an old stream
  // id against the wrong media version.
  const watchedTrackPrefsRef = useRef<{ ratingKey: string; prefs: TrackPrefs } | null>(null);
  // Set when this client asked for the change itself — it already has its own
  // overlay up, and shouldn't be told it was moved.
  const askedForTracksRef = useRef(false);
  // This item's metadata, kept so the version-dependent parts of it can be
  // re-resolved without refetching (and without blanking the skip markers)
  // when the session's file turns out to be a different one.
  const [itemMeta, setItemMeta] = useState<PlexMeta | null>(null);
  const itemMetaRef = useRef<PlexMeta | null>(null);
  itemMetaRef.current = itemMeta;
  /**
   * How far this client's own subtitles are shifted, in milliseconds.
   *
   * Per viewer and per sitting: it describes one badly-timed subtitle file, not
   * the person watching, so it is neither sent to the room nor remembered past
   * the player. It survives an episode change on purpose — a release that is
   * half a second out is usually half a second out for the whole season.
   */
  const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(0);
  const [showSubtitleOffset, setShowSubtitleOffset] = useState(false);
  const [showZoomPanel, setShowZoomPanel] = useState(false);
  const zoomPhone = useMediaQuery(PHONE_QUERY);
  const zoomRootRef = useRef<HTMLDivElement>(null);
  /** Where the press of the click under way landed — see the player box's onClick. */
  const pressedOnRef = useRef<EventTarget | null>(null);
  const zoomMeta = itemMeta?.ratingKey === item.ratingKey ? itemMeta : null;
  // The title as the control bar shows it — set where that is computed, below.
  const displayTitleRef = useRef(formatMediaTitle(item));
  const zoomItem = { ...item, type: zoomMeta?.type ?? item.type, grandparentRatingKey: item.grandparentRatingKey ?? zoomMeta?.grandparentRatingKey };
  const zoomPreferenceKey = zoomItem.type === "episode" && !zoomItem.grandparentRatingKey ? null : zoomKey(zoomItem);
  const [zoomNotice, setZoomNotice] = useState<string | null>(null);
  const zoomNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fillGestureAnimating, setFillGestureAnimating] = useState(false);
  const fillAnimationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showZoomNotice = useCallback((message: string) => {
    setZoomNotice(message);
    if (message === "Fill Screen" && zoomPhone) {
      setFillGestureAnimating(true);
      if (fillAnimationTimer.current) clearTimeout(fillAnimationTimer.current);
      fillAnimationTimer.current = setTimeout(() => setFillGestureAnimating(false), 340);
    }
    if (zoomNoticeTimer.current) clearTimeout(zoomNoticeTimer.current);
    zoomNoticeTimer.current = setTimeout(() => setZoomNotice(null), 1500);
  }, [zoomPhone]);
  useEffect(() => {
    setZoomNotice(null);
    return () => {
      if (zoomNoticeTimer.current) clearTimeout(zoomNoticeTimer.current);
      if (fillAnimationTimer.current) clearTimeout(fillAnimationTimer.current);
    };
  }, [zoomPreferenceKey]);
  const { mode: zoomMode, zoom, setMode: setZoomMode, setZoom } = useVideoZoom(zoomRootRef, zoomPreferenceKey, showZoomNotice, !isPip);
  const [axisScale, setAxisScale] = useState(1);
  useEffect(() => {
    const root = zoomRootRef.current;
    const video = videoRef.current;
    if (!root || !video) return;
    const resize = () => setAxisScale(axisZoomScale(
      zoomMode, root.clientWidth, root.clientHeight, video.videoWidth, video.videoHeight,
    ));
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    video.addEventListener("loadedmetadata", resize);
    video.addEventListener("resize", resize);
    resize();
    return () => {
      observer.disconnect();
      video.removeEventListener("loadedmetadata", resize);
      video.removeEventListener("resize", resize);
    };
  }, [zoomMode, item.ratingKey]);
  const zoomPictureStyle: React.CSSProperties = {
    objectFit: ["normal", "manual", "width", "height"].includes(zoomMode) ? "contain" : "cover",
    transform: zoomMode === "manual" ? `scale(${zoom / 100})`
      : zoomMode === "width" || zoomMode === "height" ? `scale(${axisScale})`
      : zoomMode === "21:9" ? "scale(1.33)"
      : zoomMode === "fill" && fillGestureAnimating ? "scale(0.92)" : undefined,
    transformOrigin: "center",
    transition: zoomPhone && zoomMode === "fill" ? "transform 340ms ease-out" : undefined,
  };
  /** In a PiP, this player's or Discord's, the picture is copied onto a canvas
   *  over the video, a frame at a time, and that is what shows — see the
   *  <video>. */
  const copyPicture = isPip || smallInDiscord;
  const pictureCopyRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    const canvas = pictureCopyRef.current;
    const ctx = canvas?.getContext("2d", { alpha: false });
    if (!copyPicture || !video || !canvas || !ctx) return;
    const byFrame = typeof video.requestVideoFrameCallback === "function";
    let stopped = false;
    let pending: number | null = null;
    let copied = false;
    const copy = () => {
      pending = null;
      if (stopped) return;
      const { videoWidth, videoHeight } = video;
      if (videoWidth > 0 && videoHeight > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        // As sharp as it is shown, and never past the film's own size.
        const dpr = window.devicePixelRatio || 1;
        const scale = Math.min(1, Math.max((canvas.clientWidth * dpr) / videoWidth, (canvas.clientHeight * dpr) / videoHeight));
        const width = Math.max(1, Math.round(videoWidth * scale));
        const height = Math.max(1, Math.round(videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        try {
          ctx.drawImage(video, 0, 0, width, height);
          if (!copied) {
            copied = true;
            // Whether the copy has a picture in it, from an 8 x 8 of it.
            const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
            let lit = -1;
            if (probe) {
              probe.canvas.width = probe.canvas.height = 8;
              probe.drawImage(canvas, 0, 0, 8, 8);
              const px = probe.getImageData(0, 0, 8, 8).data;
              lit = 0;
              for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 48) lit++;
            }
            logEvent("Player", "picture copied onto a canvas", {
              why: isPip ? "pip" : "small in Discord", width, height, byFrame, litOf64: lit,
            });
          }
        } catch {
          // Not drawable yet; the next frame is.
        }
      }
      next();
    };
    const next = () => {
      if (stopped || pending !== null) return;
      pending = byFrame ? video.requestVideoFrameCallback(copy) : requestAnimationFrame(copy);
    };
    // A frame shown with no new one presented, as after a seek while paused,
    // and a new stream's first, which a callback asked of the old one may miss.
    const now = () => {
      if (pending !== null) {
        if (byFrame) video.cancelVideoFrameCallback(pending);
        else cancelAnimationFrame(pending);
        pending = null;
      }
      copy();
    };
    const events = ["loadeddata", "seeked", "playing", "resize"];
    for (const name of events) video.addEventListener(name, now);
    copy();
    return () => {
      stopped = true;
      for (const name of events) video.removeEventListener(name, now);
      if (pending !== null) {
        if (byFrame) video.cancelVideoFrameCallback(pending);
        else cancelAnimationFrame(pending);
      }
    };
  }, [copyPicture, isPip]);
  /** A sidecar that could not be read, so the offer to adjust it is withdrawn
   *  rather than left pointing at subtitles that never arrived. */
  const [sidecarFailed, setSidecarFailed] = useState(false);
  // How the ASS subtitle drawn here is drawn, as StyledSubtitleLayer found it:
  // as its script has it, or as plain lines in this viewer's look.
  const [assLook, setAssLook] = useState<{ id: number; look: "text" | "styled" } | null>(null);
  // Whether StyledSubtitleLayer has a drawing up — see lib/subtitleCues plainLinesDraw.
  const [styledUp, setStyledUp] = useState(false);
  const handleAssLook = useCallback((id: number, look: "text" | "styled") => {
    setAssLook((prev) => (prev?.id === id && prev.look === look ? prev : { id, look }));
  }, []);
  // The live session, in state as well as in a ref — the ref is for the
  // listeners, this is what the version lookup below keys on.
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  // The file the session is actually playing, per the server, with the session
  // and title it answers for. Only consulted when this client wasn't the one
  // that chose it, which is everyone except the host who pressed Play — a
  // co-host, a viewer, and a host who was promoted into a stream already
  // running, or a window popped out of Discord.
  const [sessionVersion, setSessionVersion] = useState<{ sessionId: string; ratingKey: string; index: number | null } | null>(null);
  const [recovering, setRecovering] = useState(false);
  // Every automatic recovery has been spent and the session is torn down: the
  // only ways forward are the manual Retry button or leaving.
  const [playbackDead, setPlaybackDead] = useState(false);
  const recoveryAttemptRef = useRef(0);
  const recoveryPositionRef = useRef(0);
  const MAX_RECOVERY_ATTEMPTS = 2;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const retryCountRef = useRef(0);
  const hlsDeadRef = useRef(false);
  const networkRetryRef = useRef(0);
  // Media-error recovery budget, and when the last one fired — see the
  // MEDIA_ERROR branch of the fatal-error handler.
  const mediaErrorCountRef = useRef(0);
  const lastMediaErrorAtRef = useRef(0);
  const lastFatalErrorAtRef = useRef(0);
  // The fragment the last fatal load error was for, and on which stream — see
  // the NETWORK_ERROR branch of the fatal-error handler.
  const lastFatalFragRef = useRef<{ hls: unknown; sn: number } | null>(null);
  // Whether a stream that can't go on may just end here — see brokenStreamCanEnd.
  // A ref because the HLS error handler outlives the render it was made in.
  const brokenStreamCanEndRef = useRef<(breakAtS: number) => boolean>(() => false);
  const pendingStopRef = useRef<Promise<void> | null>(null);
  const bufferCleanupRef = useRef<(() => void) | null>(null);
  // Offset for the next transcode start. Seeded with the resume position so a
  // title's first session starts there; the HLS effect clears it after each use,
  // so restarts begin at 0 unless a seek sets it again.
  const resumeAtS = resumePosition && resumePosition > 0 ? resumePosition : null;
  const seekOffsetRef = useRef<number | null>(resumeAtS);
  /** Where the stream being brought up starts, once seekOffsetRef is spent —
   *  see hostPositionForRoom. */
  const restartTargetRef = useRef<number | null>(null);
  /**
   * Host: where its last picture was, while its own stream is rebuilt
   * mid-film — a track or quality switch, its screen leaving HDR, a recovery.
   * The room waits there for it, and it starts again from exactly there: see
   * the HLS start. Null otherwise, and once the room runs again.
   */
  const rebuildHoldRef = useRef<number | null>(null);
  /** Whether the next stream this player brings up is for a skip — see
   *  skipLanding. Spent with seekOffsetRef. */
  const restartForSkipRef = useRef(false);
  // Last position this client is confident playback actually reached for the
  // current item. Updated only from a video that is genuinely playing, so it is
  // never polluted by the transient 0 a torn-down element reports mid-restart.
  // This is what a restart resumes from when no explicit offset is pending.
  const lastGoodPositionRef = useRef(resumeAtS ?? 0);
  // A new item must not inherit the previous one's position. Done during render
  // for the same reason subtitlesOnRef is: the HLS effect reads it, and an
  // effect-based reset would land after the transcode had already started.
  //
  // It takes the new item's resume position, too. The player is not remounted
  // for a new title — choosing one from the picture in picture hands this same
  // instance a new item — so the seeding above, which only runs on mount, used
  // to be the only place a resume position was ever read, and a title resumed
  // from PiP started at 0:00. Every other way of changing title (next episode,
  // following the host, rejoining) passes no resume position, so they still
  // start clean.
  const lastGoodItemRef = useRef(item.ratingKey);
  if (lastGoodItemRef.current !== item.ratingKey) {
    lastGoodItemRef.current = item.ratingKey;
    lastGoodPositionRef.current = resumeAtS ?? 0;
    seekOffsetRef.current = resumeAtS;
  }
  /**
   * Record a position, but only from a video that actually has media loaded.
   * The guard is the whole point: mid-restart the element reports
   * currentTime 0 with readyState 0, and trusting that would overwrite a real
   * position with the very zero this ref exists to defend against.
   */
  const noteGoodPosition = useCallback((video: HTMLVideoElement | null) => {
    if (!video) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (!(video.currentTime > 0)) return;
    lastGoodPositionRef.current = video.currentTime;
  }, []);
  /**
   * The playhead as the room should hear it, or a restart should begin from.
   *
   * An element with no media reads 0 — mid recoverMediaError, mid-rebuild — and
   * that 0 used to go out as if it were real: a pause pressed during a media
   * error told the room the film was back at the start, and a recovery restarted
   * the transcode there. The heartbeat was already gated on this; these weren't.
   */
  const positionForRoom = useCallback((): number => {
    const video = videoRef.current;
    if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return video.currentTime;
    return lastGoodPositionRef.current;
  }, []);
  // Offset the current transcode session started at — Plex has no segments
  // before this position, so seeks behind it always need a restart.
  // Note: a promoted host inherits the stream without knowing the original
  // offset (stays 0); the stall-timeout fallback still recovers in that case.
  const sessionStartOffsetRef = useRef(0);
  /**
   * Whether the stream is a copied one — Plex's original video, played through
   * a playlist the server builds as it measures the segments, which therefore
   * grows as it plays (services/direct-stream.ts). Known from the playlist's
   * EVENT type; Plex's own playlists have none. The ffmpeg engine's
   * re-encodes are listed the same way, as they are made, and are handled as
   * copies too: what the log calls them is the server's word (streamName).
   */
  const copiedStreamRef = useRef(false);
  /** Where that playlist ends for now, in film time; null once it is complete. */
  const playlistEdgeRef = useRef<number | null>(null);
  /** The file's own length, from such a playlist once it is complete — see itemDurationS. */
  const [fileLength, setFileLength] = useState<{ ratingKey: string; s: number } | null>(null);
  /** Whether the current stream has shown a frame here yet. */
  const streamShownRef = useRef(false);
  /** When this stream's first picture came (Date.now()), 0 before it: a stop soon after is a first go (lib/roomWait stopIsFirstGo). */
  const streamShownAtMsRef = useRef(0);
  /** The title's runtime, kept current every render — see itemDurationS. */
  const runtimeRef = useRef(0);
  // seekSeq of the last seek this client has already acted on. Seeded from the
  // room's current value so a seek that happened before we joined isn't replayed
  // against us on the first command we see.
  const appliedSeekSeqRef = useRef(syncState?.seekSeq ?? 0);
  // Same idea for room snapshots — see the command effect and the host re-assert.
  const appliedStateSeqRef = useRef(syncState?.stateSeq ?? 0);
  const seekStallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Backstop that releases the scrub bar after a co-host's own seek — see
  // handleSeekCommand.
  const coHostSeekHoldRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Previous value of the HLS effect's dependency array, so a restart can name
  // the dep that triggered it rather than just appearing in the log.
  const hlsDepsRef = useRef<Record<string, unknown> | null>(null);
  const healthIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** The wedge watchdog's timer — see WEDGE_CHECK_MS. */
  const wedgeIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // When the viewer first noticed it was seeking without getting anywhere, and
  // when it last actually moved the playhead to follow the room. Together these
  // stop the heartbeat from cancelling its own seek every 5s.
  const stalledSeekSinceRef = useRef<number | null>(null);
  const lastDriftCorrectionRef = useRef(0);
  /**
   * A follower stopped to let the room catch up — see lib/roomWait.
   * `atS` is where it stopped and `roomAtS` where the room was at the time.
   * `guess` while `atS` is a joiner's first guess, before its playlist's
   * segments say where it lands: no countdown is shown from it.
   */
  // forData: the wait is a stall's, its picture having stopped for want of
  // data (catchUpAfterStop) — what "Buffering a lot?" counts.
  const roomWaitRef = useRef<{ atS: number; roomAtS: number; since: number; guess?: boolean; pictureAt?: number; forData?: boolean } | null>(null);
  const [waitingForRoom, setWaitingForRoom] = useState(false);
  /**
   * A window the browser won't start with sound: Firefox's, popped out of
   * Discord, before anything has been clicked in it. Its play() was refused,
   * and the picture sat paused behind the loading screen, its buffer full,
   * until play was pressed: on 4 November casey's pop-outs at 09:16:31 and
   * 09:17:55 sat 51 and 15 s, where the same page back in Discord played at
   * once. It starts without sound instead, which every browser allows, and the
   * sound comes back with the first click or key in the window, which does
   * nothing else.
   *
   * A browser that won't start it even without sound asks for a click in the
   * middle of the picture, where the loading screen was (playRefused) — see
   * playAskingWhenRefused.
   */
  const [soundHeldBack, setSoundHeldBack] = useState(false);
  const [playRefused, setPlayRefused] = useState(false);
  /** This device's decoder has stopped, on a stream with nothing lighter: the
   *  viewer is told to restart Discord (lib/stuckPicture). */
  const [decoderStuck, setDecoderStuck] = useState(false);
  const decoderStuckRef = useRef(false);
  const askedForClickRef = useRef(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const startWithoutSound = playAskingWhenRefused<HTMLMediaElement>(HTMLMediaElement.prototype.play, {
      soundHeldBack: () => {
        logEvent("Video", "the browser won't start this window with sound: starting it without, until a click or key here", {});
        setSoundHeldBack(true);
      },
      refused: () => {
        if (askedForClickRef.current) return;
        askedForClickRef.current = true;
        logEvent("Video", "the browser won't start this window even without sound: asking for a click", {});
        setPlayRefused(true);
      },
    });
    video.play = startWithoutSound;
    const started = () => {
      askedForClickRef.current = false;
      setPlayRefused(false);
    };
    video.addEventListener("playing", started);
    return () => {
      video.removeEventListener("playing", started);
      if (video.play === startWithoutSound) delete (video as unknown as { play?: unknown }).play;
    };
  }, []);
  useEffect(() => {
    // Asked for a click to start, the click is the button's to take.
    if (!soundHeldBack || playRefused) return;
    const swallow = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    const giveBack = (e: Event) => {
      const video = videoRef.current;
      if (video) video.muted = false;
      setSoundHeldBack(false);
      logEvent("Video", "sound on, with a click or key in the window", {});
      // Only the sound: not a pause of the picture clicked, or of the room.
      swallow(e);
      if (e.type === "pointerdown") window.addEventListener("click", swallow, { capture: true, once: true });
    };
    window.addEventListener("pointerdown", giveBack, true);
    window.addEventListener("keydown", giveBack, true);
    return () => {
      window.removeEventListener("pointerdown", giveBack, true);
      window.removeEventListener("keydown", giveBack, true);
    };
  }, [soundHeldBack, playRefused]);
  /** The backfill under way, for the loading screen — see the backfill
   *  effect: the stretch it fetches, `fromS` to `toS`; `reachedS`, how far
   *  back what is in goes; `partS`, the film in hand of the segment coming. */
  const backfillRef = useRef<{ fromS: number; toS: number; reachedS: number; partS: number; shown: number } | null>(null);
  const [backfilling, setBackfilling] = useState(false);
  /** Whether the loading screen was up at the last render — see keptUp. */
  const loadingUpRef = useRef(false);
  /**
   * Where a follower was when its stream was torn down, if that was ahead of
   * the room. Read once by the next manifest, so following the host onto a
   * restarted transcode — most often one restarted because it froze — puts
   * this player back where it was, rather than on the room's clock behind it.
   */
  const aheadAtRebuildRef = useRef<{ ratingKey: string; atS: number; roomAtS: number } | null>(null);
  /**
   * A follower put back where it was by that, no more than AHEAD_NUDGE_MAX_S
   * ahead of the room: it showed what lies before there in the stream before
   * this one, so the room's start doesn't send it back over it. It plays on
   * from there and the nudge closes the lead. For the seek it was put back in.
   * On 17 December, after the test bot restarted, Blah came back 2.2 s ahead
   * of the host's rebuilt stream and was sent back to the room's start, to
   * see those 2.2 s twice.
   */
  const keptLeadRef = useRef<{ ratingKey: string; seekSeq: number } | null>(null);
  const keepsLeadOverRoom = (sync: SyncState | null | undefined): boolean =>
    !!sync && keptLeadRef.current !== null && keptLeadRef.current.ratingKey === sync.ratingKey &&
    keptLeadRef.current.seekSeq === sync.seekSeq;
  /** When anything last sent this player, or the room, somewhere by seeking. */
  const lastSeekAtRef = useRef(0);
  /** Host: what the room was last told about this player's picture — see
   *  SyncState.hostWaiting and reportHostPicture. */
  const hostToldWaitingRef = useRef(false);
  /** When it last told the room to wait, having run dry: until the room says
   *  so back, or HOST_WORD_BACK_MS, what the room says is from before it. */
  const hostRanDryAtRef = useRef(0);
  /** Whether it stands still for having run dry, the room not yet waiting as
   *  far as it has heard. For whoever presses pause it is playing, as in
   *  every other wait for the room: taken for paused, a press in that moment
   *  was a press on play, and the film went on. */
  const hostRanDryRef = useRef(false);
  const [hostRanDry, setHostRanDry] = useState(false);
  const noteHostRanDry = useCallback((dry: boolean) => {
    if (hostRanDryRef.current === dry) return;
    hostRanDryRef.current = dry;
    setHostRanDry(dry);
  }, []);
  /** The film plays at more than the usual downloads bring in (lib/heavyStream). */
  const heavyFilmRef = useRef(false);
  /** How much of what has been watched the browser's buffer keeps, seconds —
   *  this stream's, from backBufferFor. */
  const backWindowRef = useRef(BACK_BUFFER_S);
  /**
   * Host: paused on the room's account, holding while the room waits — see
   * steerHost. The room is playing all the while, and the heartbeat says so.
   */
  const hostHeldRef = useRef(false);
  /**
   * Host: taking over a room that is already playing — back from a pop-out
   * within the grace, say — and not yet playing in step with it. Until it is,
   * it follows the room's clock as a viewer joining would (lands a little
   * ahead and waits there) and tells the room nothing, so the clock runs on
   * and nobody else stops. On 12 October jordan popped the activity out as
   * host, came back to a stream that had played on under casey, reported
   * 0:00 while it loaded, and the room went there and waited 21 seconds for
   * it. See steerHost.
   */
  const hostCatchUpRef = useRef(false);
  const hostCatchUpSinceRef = useRef(0);
  /** When a catch-up last moved the picture, and since when it has been
   *  playing behind the room without the room's place held — see steerHost. */
  const hostCatchUpActedAtRef = useRef(0);
  const hostCatchUpBehindSinceRef = useRef(0);
  /** When a catch-up last ended in step with the room — a host that runs dry
   *  within HOST_CATCH_UP_MAX_MS of it catches up again (steerHost). */
  const hostCaughtUpAtRef = useRef(0);
  /** Whether this catch-up has said it is in step but short of what keeps it going. */
  const hostCatchUpShortSaidRef = useRef(false);
  /** Frames shown and dropped at the last health sample — see there. */
  const frameCountRef = useRef<{ shown: number; dropped: number; at: number } | null>(null);
  /**
   * What this player gives up of the picture on this stream should its
   * decoder fall behind — AV1, or HEVC: a device that decodes it, but too
   * slowly, drops a steady share of its frames. When every tick of a run
   * drops them, with nothing else to blame (frameDrops.ts), the room puts
   * this player on a lighter stream of its own, and this device remembers it
   * (markUnplayable): it is not offered that picture again until the mark
   * lapses. 10 bits are given up only by the viewer, who is asked (tenBit.ts).
   */
  const pictureCapRef = useRef<Cap | null>(null);
  /** The stream's video codec, as its segments say it. */
  const pictureCodecRef = useRef<string | null>(null);
  /** What this stream's bit depth has played like here (lib/tenBit), and whether 10 bits have been judged on it. */
  const depthWatchRef = useRef<DepthWatch | null>(null);
  const tenBitJudgedRef = useRef(false);
  /** The screen this player's init segment was last asked for (xhrSetup): HDR
   *  labelled for each screen is asked for again when the screen changes. */
  const initScreenRef = useRef<"sdr" | "hdr" | null>(null);
  const droppedWindowsRef = useRef<DropTick[]>([]);
  /**
   * When anything but decoding last could have dropped frames — the page
   * hidden or shown, focus lost or back, a resize, fullscreen or picture-in-
   * picture, a seek, a pause, a stream loading — and whether focus is
   * elsewhere now (tabbed out): no tick counts across either (frameDrops.ts).
   * A stall is not one: a decoder falling behind stalls with the buffer full,
   * as the laptop did every few seconds on 29 October, and a tick of one has
   * too few frames due to count anyway.
   */
  const dropDisturbedAtRef = useRef(0);
  const unfocusedRef = useRef(false);
  /**
   * Times the page has painted while the picture played: a page held to 15
   * frames a second drops frames whatever the stream, and no lighter one
   * helps (frameDrops.ts). Counted only while playing, so a paused player
   * doesn't paint for nothing.
   */
  const paintsRef = useRef(0);
  useEffect(() => {
    const video = videoRef.current;
    let frame = 0;
    const paint = () => { paintsRef.current++; frame = requestAnimationFrame(paint); };
    const start = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; };
    video?.addEventListener("playing", start);
    video?.addEventListener("pause", stop);
    video?.addEventListener("ended", stop);
    if (video && !video.paused) start();
    return () => {
      stop();
      video?.removeEventListener("playing", start);
      video?.removeEventListener("pause", stop);
      video?.removeEventListener("ended", stop);
    };
  }, []);
  useEffect(() => {
    const video = videoRef.current;
    const disturbed = () => { dropDisturbedAtRef.current = performance.now(); };
    const blur = () => { unfocusedRef.current = true; disturbed(); };
    const focus = () => { unfocusedRef.current = false; disturbed(); };
    const onVideo = ["seeking", "pause", "loadstart", "enterpictureinpicture", "leavepictureinpicture"];
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    window.addEventListener("resize", disturbed);
    document.addEventListener("visibilitychange", disturbed);
    document.addEventListener("fullscreenchange", disturbed);
    for (const e of onVideo) video?.addEventListener(e, disturbed);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
      window.removeEventListener("resize", disturbed);
      document.removeEventListener("visibilitychange", disturbed);
      document.removeEventListener("fullscreenchange", disturbed);
      for (const e of onVideo) video?.removeEventListener(e, disturbed);
    };
  }, []);
  /**
   * Every DROP_TICK_S of play: whether this device's decoder keeps up with
   * the picture (pictureCapRef, frameDrops.ts). Eight seconds of it falling
   * behind, with the page painting freely, moves this player onto a lighter
   * stream and keeps it off that picture on this device from then on; of a
   * 10-bit picture, thirty, and the viewer is asked (lib/tenBit).
   */
  const dropTickRef = useRef<{ shown: number; dropped: number; paints: number; at: number } | null>(null);
  /** 4K given up on this device for dropping frames: what drops next is the codec's. */
  const uhdDroppedRef = useRef(false);
  useEffect(() => {
    /** Thirty seconds of a 10-bit picture dropping frames: asked about if 10 bits are certainly why. Once a stream. */
    const judgeTenBit = (run: DropTick[], pixels: number) => {
      const v = videoRef.current;
      const codec = pictureCodecRef.current;
      if (!v || !codec) return;
      tenBitJudgedRef.current = true;
      const seconds = run.reduce((n, t) => n + t.seconds, 0);
      const shown = run.reduce((n, t) => n + t.shown, 0);
      const dropped = run.reduce((n, t) => n + t.dropped, 0);
      const fps = (shown + dropped) / seconds;
      const [width, height] = [v.videoWidth, v.videoHeight];
      void Promise.all([decodingOf(codec, width, height, fps), decodingOf(eightBitOf(codec), width, height, fps)]).then(([ten, eight]) => {
        // Another stream since.
        if (pictureCodecRef.current !== codec || !tenBitJudgedRef.current) return;
        const cause = tenBitCause({ rate: pixels * fps, record: depthRecord(), ten, eight });
        const ask = cause.sure && mayAskTenBit();
        logWarn("Video", ask ? "10-bit video drops frames on this device, and 8-bit wouldn't: asking the viewer whether they want it transcoded"
          : cause.sure ? "10-bit video drops frames on this device; the viewer said no to a transcode within the week"
          : "10-bit video drops frames on this device, but it isn't certain that 10 bits are why: left as it is", {
          why: cause.why, codec, size: `${width}x${height}`, framesShown: shown, framesDropped: dropped,
          droppedPct: Math.round((100 * dropped) / (shown + dropped)), pageFps: run.map((t) => paintRate(t.painted, t.seconds)).join(","),
          tenBit: ten ? `${ten.smooth ? "smooth" : "not smooth"}, ${ten.powerEfficient ? "GPU" : "CPU"}` : "unknown",
          eightBit: eight ? `${eight.smooth ? "smooth" : "not smooth"}, ${eight.powerEfficient ? "GPU" : "CPU"}` : "unknown",
        });
        if (ask) setTenBitAsk("ask");
      });
    };
    const timer = setInterval(() => {
      const v = videoRef.current;
      const quality = v?.getVideoPlaybackQuality?.();
      if (!v || !quality) { dropTickRef.current = null; return; }
      const at = performance.now() / 1000;
      const now = { shown: quality.totalVideoFrames - quality.droppedVideoFrames, dropped: quality.droppedVideoFrames, paints: paintsRef.current, at };
      const last = dropTickRef.current;
      dropTickRef.current = now;
      // Above 1080p, 4K is given up first: the same codec at 1080p may well
      // keep up (PlayerCaps.uhd). Once, then the codec, as before.
      const pictureCap: Cap | null = (v.videoWidth > 2048 || v.videoHeight > 1200) && !uhdDroppedRef.current
        ? "uhd" : pictureCapRef.current;
      // Not across a rebuilt stream, whose count starts again, nor a timer
      // that ran late (a hidden page), which isn't a tick of play.
      if (!last || now.shown < last.shown || now.dropped < last.dropped) return;
      const seconds = at - last.at;
      if (seconds < 0.75 * DROP_TICK_S || seconds > 1.5 * DROP_TICK_S) return;
      const clean = !v.paused && !v.seeking && !document.hidden && !unfocusedRef.current &&
        Math.abs(v.playbackRate - 1) <= 0.1 && performance.now() - dropDisturbedAtRef.current > (seconds + 1) * 1000;
      const tick: DropTick = { shown: now.shown - last.shown, dropped: now.dropped - last.dropped, painted: now.paints - last.paints, seconds, at, clean };
      const pixels = v.videoWidth * v.videoHeight;
      depthWatchRef.current?.tick(tick, pixels);
      if (!pictureCap) return;
      const tenBit = pictureCap === "tenBit" || pictureCap === "hi10";
      const run = nextDropRun(droppedWindowsRef.current, tick, tenBit ? TEN_BIT_TICKS : undefined);
      droppedWindowsRef.current = run;
      if (!cantKeepUp(run, tenBit ? TEN_BIT_TICKS : undefined)) return;
      if (tenBit) {
        droppedWindowsRef.current = [];
        if (!tenBitJudgedRef.current) judgeTenBit(run, pixels);
        return;
      }
      if (pictureCap === "uhd") uhdDroppedRef.current = true;
      else pictureCapRef.current = null;
      droppedWindowsRef.current = [];
      const shown = run.reduce((n, t) => n + t.shown, 0);
      const dropped = run.reduce((n, t) => n + t.dropped, 0);
      logWarn("Video", "frames dropping as this device decodes the picture — asking the room for a stream without its codec, and keeping this device off it", {
        codec: pictureCap, framesShown: shown, framesDropped: dropped,
        droppedPct: Math.round((100 * dropped) / (shown + dropped)),
        eachPct: run.map((t) => Math.round((100 * t.dropped) / (t.shown + t.dropped))).join(","),
        pageFps: run.map((t) => paintRate(t.painted, t.seconds)).join(","),
      });
      markUnplayable([pictureCap], "dropped frames");
      syncActionsRef.current?.sendCodecsUnsupported([pictureCap]);
    }, DROP_TICK_S * 1000);
    return () => clearInterval(timer);
  }, []);
  /**
   * Every STUCK_TICK_S: whether this device's decoder has stopped giving
   * pictures with the video in hand (lib/stuckPicture). STUCK_S of it gives
   * up the codec the picture is on — AV1, or all of HEVC: a stopped decoder
   * costs a restart, so 8 bits of it aren't tried first — on this device, as
   * frames dropping does. On H.264, with nothing lighter, or once that is
   * given up and the picture is still stuck, the viewer is told to restart
   * Discord: its decoder is shared by every page it opens, and nothing else
   * gets it back.
   */
  const pictureLookRef = useRef<PictureLook | null>(null);
  const stuckSinceRef = useRef<number | null>(null);
  useEffect(() => {
    const timer = setInterval(() => {
      const v = videoRef.current;
      const quality = v?.getVideoPlaybackQuality?.();
      if (!v || !quality) { pictureLookRef.current = null; stuckSinceRef.current = null; return; }
      const now: PictureLook = {
        at: performance.now() / 1000, hidden: document.hidden, paused: v.paused, seeking: v.seeking,
        readyState: v.readyState, hasVideo: v.videoWidth > 0, aheadS: bufferAheadSeconds(v), time: v.currentTime,
        shown: quality.totalVideoFrames - quality.droppedVideoFrames, dropped: quality.droppedVideoFrames,
      };
      const last = pictureLookRef.current;
      pictureLookRef.current = now;
      if (last && decoderStuckRef.current && lookVerdict(last, now) === "moving") {
        decoderStuckRef.current = false;
        setDecoderStuck(false);
        logEvent("Video", "the picture is moving again on this device");
      }
      const since = stuckSince(stuckSinceRef.current, last, now);
      stuckSinceRef.current = since;
      if (!last || since === null || !stuckLongEnough(since, now)) return;
      stuckSinceRef.current = null;
      const cap = pictureCapRef.current;
      const takeBack: Cap[] = cap === "av1" || cap === "vp9" || cap === "hi10" ? [cap] : cap === "hevc" || cap === "tenBit" ? ["hevc"] : [];
      const facts = {
        how: lookVerdict(last, now), codec: cap ?? "h264", stuckS: Math.round(now.at - since), framesShown: now.shown,
        ...snapshot(v),
      };
      if (takeBack.length) {
        pictureCapRef.current = null;
        logWarn("Video", "the picture is stuck on this device with the video in hand — asking the room for a stream without its codec, and keeping this device off it", facts);
        markUnplayable(takeBack, "picture stuck");
        syncActionsRef.current?.sendCodecsUnsupported(takeBack);
        return;
      }
      if (decoderStuckRef.current) return;
      decoderStuckRef.current = true;
      logWarn("Video", "the picture is stuck on this device with the video in hand, with nothing lighter to play — telling the viewer to restart Discord", facts);
      setDecoderStuck(true);
    }, STUCK_TICK_S * 1000);
    return () => clearInterval(timer);
  }, []);
  /** Paints at the last health sample, and when — the page's own frame rate, for the log. */
  const healthPaintsRef = useRef<{ paints: number; at: number } | null>(null);
  // The page standing still, said as it happens and counted in each sample
  // (lib/pageStalls).
  useEffect(() => { watchPageStalls(); }, []);
  /** Sound decoded by the last health sample, and where the clock was — see there. */
  const audioDecodedRef = useRef<{ bytes: number; at: number } | null>(null);
  /** Whether the stream playing has sound at all, from the codecs in its segments. */
  const streamHasAudioRef = useRef(false);
  /** Rebuilds this stream has had for playing without sound — see the health sample. */
  const silentRebuildsRef = useRef(0);
  /** Whether a seek sent from here holds this player until the room says it
   *  runs: only while the room is playing, which is when it answers one. */
  const holdsForSeek = useCallback(
    () => !!syncStateRef.current?.playing && !!syncStateRef.current.connected,
    [],
  );
  /**
   * Whether a skip of the host's to somewhere it has the picture holds the
   * room for its picture (handleHostSeek): with anybody else in the room.
   * Alone, nobody is out of step with it, and it goes straight on.
   */
  const holdsForHeldSkip = useCallback(
    () => holdsForSeek() && (syncStateRef.current?.participants ?? []).some((p) => p.userId !== selfUserIdRef.current),
    [holdsForSeek],
  );
  /**
   * Resume the room, and start this picture when the room does.
   *
   * Everybody starts again together (SyncState.hostWaiting), so the picture
   * here holds until the room says it runs — which it always answers a resume
   * with. Without a connection there is nobody to answer, so it just plays. A
   * host says whether its own picture is ready to go on — after a seek it
   * often isn't yet.
   */
  const sendRoomResume = useCallback((position: number) => {
    const video = videoRef.current;
    const hold = !!syncStateRef.current?.connected;
    if (!hold) video?.play().catch(() => {});
    if (!isHostRef.current) {
      syncActionsRef.current?.sendResume(position, undefined, hold);
      return;
    }
    const r = readyToGo(video);
    noteReadiness(r);
    const waiting = !r?.ready;
    hostToldWaitingRef.current = waiting;
    if (hold) hostHeldRef.current = true;
    syncActionsRef.current?.sendResume(position, waiting, hold);
  }, []);
  /**
   * A pause set ahead of where the picture is (lib/roomFrame): this player
   * plays on to the room's frame and stops on it as it is shown, as every
   * other player does, so that nothing goes back. Null while none is.
   */
  const plannedStopRef = useRef<{ atS: number; seekSeq: number | undefined; cancel: () => void } | null>(null);
  /** Stop playing on to the room's frame: the room started again, or went somewhere; or, `pauseNow`, stop here. */
  const cancelPlannedStop = useCallback((why: string, pauseNow: boolean) => {
    const stop = plannedStopRef.current;
    if (!stop) return;
    plannedStopRef.current = null;
    stop.cancel();
    const video = videoRef.current;
    logEvent("Sync", "no longer playing on to the room's frame", {
      why, atS: Number(stop.atS.toFixed(3)), ...(video ? snapshot(video) : {}),
    });
    if (pauseNow && video && !video.paused) video.pause();
  }, []);
  /**
   * Play on to `atS` and stop on the frame showing it — see plannedStopRef.
   * By the frames as they are shown, the stop is the frame itself; and by the
   * clock a moment after, for a page drawing none, whose picture goes back
   * to the frame unseen. False when this player isn't playing towards it
   * (lib/roomFrame runOnToS): it stops where it is.
   */
  const stopOnRoomFrame = useCallback((video: HTMLVideoElement, atS: number, why: string): boolean => {
    const armed = plannedStopRef.current;
    if (armed && Math.abs(armed.atS - atS) < 0.0005) return true;
    if (armed) {
      plannedStopRef.current = null;
      armed.cancel();
    }
    if (video.paused || video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return false;
    const runOnS = runOnToS(video.currentTime, atS);
    if (runOnS === null) return false;
    const byFrame = typeof video.requestVideoFrameCallback === "function";
    const startedAt = performance.now();
    let frameS = DEFAULT_FRAME_S;
    let lastFrameAt: number | null = null;
    // When this page last drew a frame of it: one drawing none (hidden, or a
    // frame Chrome doesn't draw off screen) is stopped by the clock on time.
    let drawnAt: number | null = null;
    let frameCall: number | null = null;
    let backstop: ReturnType<typeof setTimeout> | null = null;
    // Sent somewhere on the way — a skip pressed while the host's picture
    // plays on — or stopped by something else: that stands, and the frame's
    // stop would undo it. Stopped where it went, with the room paused.
    const leftOff = (e: Event) => {
      if (plannedStopRef.current !== stop) return;
      plannedStopRef.current = null;
      cancel();
      logEvent("Sync", "no longer playing on to the room's frame", { why: e.type === "seeking" ? "the picture went somewhere" : "the picture stopped", atS: Number(atS.toFixed(3)), ...snapshot(video) });
      if (e.type === "seeking" && !syncStateRef.current?.playing && !video.paused) video.pause();
    };
    const cancel = () => {
      if (frameCall !== null) video.cancelVideoFrameCallback(frameCall);
      if (backstop !== null) clearTimeout(backstop);
      frameCall = null;
      backstop = null;
      video.removeEventListener("seeking", leftOff);
      video.removeEventListener("pause", leftOff);
    };
    const stop = { atS, seekSeq: syncStateRef.current?.seekSeq, cancel };
    const finish = (how: string) => {
      if (plannedStopRef.current !== stop) return;
      plannedStopRef.current = null;
      cancel();
      // Stopped by something else on the way: that stands.
      if (video.paused) return;
      const pastS = video.currentTime - atS;
      resetPlaybackRate(video);
      video.pause();
      // To the room's place itself, inside the frame now shown — the same
      // frame, so nothing moves — and back to it for a page that drew none
      // and played past it. Where every player is, so that the host's word
      // on where it stopped, and the room's, are the frame's.
      if (Math.abs(video.currentTime - atS) > 0.0005) video.currentTime = atS;
      logEvent("Sync", "stopped on the room's frame", {
        why, how, atS: Number(atS.toFixed(3)), pastS: Number(pastS.toFixed(3)),
        frameMs: Math.round(frameS * 1000), ranMs: Math.round(performance.now() - startedAt),
      });
    };
    if (byFrame) {
      const onFrame = (_now: number, frame: VideoFrameCallbackMetadata) => {
        frameCall = null;
        if (plannedStopRef.current !== stop) return;
        drawnAt = performance.now();
        frameS = frameLength(lastFrameAt, frame.mediaTime, frameS);
        lastFrameAt = frame.mediaTime;
        if (stopsOnThisFrame(frame.mediaTime, frameS, atS)) finish("on its frame");
        else frameCall = video.requestVideoFrameCallback(onFrame);
      };
      frameCall = video.requestVideoFrameCallback(onFrame);
    }
    // By the clock, as the frame should come. Frames being drawn, the frame's
    // own stop is given a moment more; none drawn, the clock stops it now
    // (on the rig, a player off screen ran 0.25 s past the frame waiting for
    // one). Short of it still, the picture held up for its next segment, it
    // waits on for the frame — a few seconds, then stops where the room did.
    let graceGiven = false;
    const byClock = () => {
      backstop = null;
      if (plannedStopRef.current !== stop) return;
      const now = performance.now();
      const shortS = atS - video.currentTime;
      if (byFrame && shortS > frameS && now - startedAt < RUN_ON_WAIT_MAX_MS) {
        backstop = setTimeout(byClock, (shortS / rateOf(video)) * 1000);
        return;
      }
      const drawing = drawnAt !== null && now - drawnAt < RUN_ON_BACKSTOP_MS;
      if (byFrame && drawing && !graceGiven) {
        graceGiven = true;
        backstop = setTimeout(byClock, RUN_ON_BACKSTOP_MS);
        return;
      }
      finish(drawing || !byFrame ? "by the clock" : "by the clock, no frames drawn");
    };
    backstop = setTimeout(byClock, (runOnS / rateOf(video)) * 1000);
    video.addEventListener("seeking", leftOff);
    video.addEventListener("pause", leftOff);
    plannedStopRef.current = stop;
    logEvent("Sync", "playing on to the room's frame", {
      why, atS: Number(atS.toFixed(3)), runOnS: Number(runOnS.toFixed(3)), ...snapshot(video),
    });
    return true;
  }, []);
  /**
   * The host's pause, or a co-host's taken by the host: the room's frame, a
   * trip ahead of the host's picture with anybody else watching
   * (hostPauseLeadMs), played on to; or here, stopped at once. Where the
   * room stops, to tell it.
   */
  const pauseHostForRoom = useCallback((video: HTMLVideoElement, here: number): number => {
    if (plannedStopRef.current) return plannedStopRef.current.atS;
    const atS = hostPauseAtS(here, hostPauseLeadMs(), video.playbackRate);
    if (atS > here && Math.abs(here - video.currentTime) < 0.25 && stopOnRoomFrame(video, atS, "the host's pause")) return atS;
    video.pause();
    return here;
  }, [stopOnRoomFrame]);
  /** Stop here until the room gets here. Safe to call again while waiting. */
  const waitForRoom = useCallback((video: HTMLVideoElement, roomS: number, why: string) => {
    resetPlaybackRate(video);
    if (!roomWaitRef.current) {
      logEvent("Sync", "ahead of the room, waiting for it here instead of going back", {
        why,
        aheadS: Number((video.currentTime - roomS).toFixed(2)),
        roomPosS: Number(roomS.toFixed(2)),
        ...snapshot(video),
      });
      roomWaitRef.current = { atS: video.currentTime, roomAtS: roomS, since: Date.now() };
      setWaitingForRoom(true);
    }
    if (!video.paused) video.pause();
  }, []);
  /** End a wait for the room. Whether to play again is the caller's to decide. */
  const stopWaitingForRoom = useCallback((why: string) => {
    const wait = roomWaitRef.current;
    if (!wait) return;
    roomWaitRef.current = null;
    setWaitingForRoom(false);
    logEvent("Sync", "done waiting for the room", {
      why,
      waitedMs: Date.now() - wait.since,
      // Of it, with its picture in: "Catching up to host" on the screen.
      withPictureMs: wait.pictureAt ? Date.now() - wait.pictureAt : 0,
      atS: Number(wait.atS.toFixed(2)),
    });
  }, []);
  /** A paused follower's start held back to the room's beat — see startWithRoom. */
  const lateStartRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelLateStart = useCallback(() => {
    if (lateStartRef.current === null) return;
    clearTimeout(lateStartRef.current);
    lateStartRef.current = null;
  }, []);
  /**
   * Start a paused follower `aheadS` ahead of the room: when the room gets to
   * where it is (lib/roomWait lateStartS), or at once if it is level, behind,
   * or further ahead than `upToS`. Still paused till then, so nothing shows;
   * whatever stops or holds the room meanwhile stops this too.
   */
  const startWithRoom = useCallback((video: HTMLVideoElement, aheadS: number, upToS: number, why: string) => {
    cancelLateStart();
    const lateS = lateStartS(aheadS, upToS);
    if (lateS === 0) {
      playForRoom(video, why);
      return;
    }
    logEvent("Sync", "starting as the room gets here", { why, aheadS: Number(lateS.toFixed(2)), ...snapshot(video) });
    let firstDueAt = 0;
    const startAt = (waitS: number, rechecks: number, anchor: number) => {
      lateStartRef.current = setTimeout(() => {
        lateStartRef.current = null;
        const sync = syncStateRef.current;
        if (!sync?.playing || sync.hostWaiting || roomWaitRef.current || !video.paused) return;
        firstDueAt ||= Date.now();
        // A skip the room went straight on from, the host's word on where its
        // picture is still to come: the room's clock is ahead of the room
        // till it does (SyncState.hostMovedSinceSkip) — waited for.
        if (sync.seekReady && !sync.hostMovedSinceSkip && Date.now() - firstDueAt < HOST_WORD_WAIT_MS) {
          startAt(0.05, rechecks, anchor);
          return;
        }
        // The room's clock put somewhere else since the wait was set — a
        // heartbeat, the host's word on where its picture is after a skip:
        // still ahead of it, the rest of the way, not ahead of the room from
        // here on. On 12 December a viewer started for the room by the
        // clock of the host's skip, 0.26 s before the host's picture got
        // there, and held again three seconds later.
        const stillS = video.currentTime - roomPositionNow(sync);
        if (sync.positionAt && sync.positionAt !== anchor && rechecks > 0 && stillS > START_STILL_AHEAD_S && stillS < upToS) {
          logEvent("Sync", "still ahead of the room by its clock now, waiting the rest", { why, aheadS: Number(stillS.toFixed(2)) });
          startAt(stillS, rechecks - 1, sync.positionAt);
          return;
        }
        playForRoom(video, why);
      }, waitS * 1000);
    };
    startAt(lateS, START_RECHECKS, syncStateRef.current?.positionAt ?? 0);
  }, [cancelLateStart]);
  /**
   * A follower's play for the room — and, once its picture moves, a check that
   * it moved in time. A picture idle through a long hold can take half a
   * second to get going again: on 11 December a viewer started for the room
   * after a 25 s hold played 0.51 s after the room got there, and played on
   * that far behind (harness "Run"). A moment behind, it is closed then, in
   * what it holds (catchUpWithRoom), before anything more is seen.
   */
  const playForRoomRef = useRef<{ at: number; why: string } | null>(null);
  const catchUpWithRoomRef = useRef<((why: string) => boolean) | null>(null);
  const playForRoom = (video: HTMLVideoElement, why: string) => {
    const asked = { at: performance.now(), why };
    playForRoomRef.current = asked;
    video.addEventListener("playing", () => {
      if (playForRoomRef.current !== asked) return;
      playForRoomRef.current = null;
      const sync = syncStateRef.current;
      if (!sync?.playing || sync.hostWaiting || isHostRef.current || performance.now() - asked.at > PLAY_FOR_ROOM_CHECK_MS) return;
      const behindS = roomPositionNow(sync) - video.currentTime;
      if (!(behindS > SYNC_TOLERANCE_S && behindS < LATE_START_S)) return;
      logEvent("Sync", "its picture started late for the room", {
        why,
        tookMs: Math.round(performance.now() - asked.at),
        behindS: Number(behindS.toFixed(2)),
      });
      catchUpWithRoomRef.current?.("its picture started late for the room");
    }, { once: true });
    video.play().catch(() => {});
  };
  useEffect(() => cancelLateStart, [cancelLateStart]);
  // Pending debounce for a seek-driven transcode restart, and whether one has
  // been committed but not yet produced a manifest. Both mean the video element
  // is not describing a live transcode.
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartPendingRef = useRef(false);
  /** Whether the element was paused when the pipeline was last torn down.
   *  Null on a first build, and after being consumed. */
  const pausedBeforeRebuildRef = useRef<boolean | null>(null);
  /**
   * The element's play state before a recovery tore its stream down, for the
   * cleanup that follows: the host's wedge and loader restarts call
   * destroyLocal first and rebuild after, and the element was emptied, so
   * paused, by the time the cleanup looked. With the room saying it plays that did no
   * harm; after the test bot restarted on 17 December the room came back
   * empty and paused, the host's rebuild held paused, said so, and the room
   * stood at 21:12 with both pictures ready.
   */
  const pausedAtTeardownRef = useRef<boolean | null>(null);
  // When the in-flight restart was committed, and when we first started holding
  // a newer target back for it. Both exist so neither wait can last forever —
  // see isRestartPending and the commit below.
  const restartPendingSinceRef = useRef(0);
  const restartDeferredSinceRef = useRef(0);
  /**
   * Is a restart committed and still waiting on its manifest?
   *
   * Time-bounded, because the alternative to a stuck `false` (a restart storm,
   * below) is a stuck `true`, which would route every seek for the rest of the
   * session through the restart path. A manifest that hasn't arrived in
   * RESTART_PENDING_MAX_MS isn't coming.
   */
  const isRestartPending = useCallback(
    () =>
      restartPendingRef.current &&
      Date.now() - restartPendingSinceRef.current < RESTART_PENDING_MAX_MS,
    [],
  );
  /** Mark a restart as committed (or not) — keeps the timestamp honest. */
  const setRestartPending = useCallback((pending: boolean) => {
    restartPendingRef.current = pending;
    if (pending) restartPendingSinceRef.current = Date.now();
  }, []);
  /**
   * Where the host tells the room its picture is.
   *
   * Mid-rebuild — a skip past what a copied stream has measured, a track
   * change, a recovery — that is where the rebuild goes, not where the element
   * is: it still shows the old stream, or nothing, and its last good position
   * is the one being left. Reported, the room took it for the host's playhead
   * and went back there. Backrooms skipped to 25:54, the host told the room it
   * was at 0:59, and the rebuilt stream, which starts at 25:54, then waited at
   * 0:59 for a picture that was never coming. The server counts on this
   * (services/sync.ts, the heartbeat).
   */
  const hostPositionForRoom = useCallback((): number => {
    // Playing on to the room's frame: that is where the room is.
    if (plannedStopRef.current) return plannedStopRef.current.atS;
    // Catching up with the room, the room's clock is the place, as the
    // heartbeat says (sendHostHeartbeat): a pause pressed while waiting ahead
    // of it would have put everybody where this player waits.
    const sync = syncStateRef.current;
    if (hostCatchUpRef.current && sync?.playing && !sync.hostWaiting) return roomPositionNow(sync, Infinity);
    if (restartTimerRef.current !== null || isRestartPending()) {
      return seekOffsetRef.current ?? restartTargetRef.current ?? positionForRoom();
    }
    const v = videoRef.current;
    // A seek in place is already where it is going, with or without frames.
    if (v?.seeking && v.readyState >= HTMLMediaElement.HAVE_METADATA) return v.currentTime;
    // Nothing of this title played here yet — a page just opened, its stream
    // still starting: the room's place, not the 0 this page has. On 4
    // November casey, back as host in a pop-out, pressed play before its
    // picture came, and the room went from 27:41 to 0 and then to 20:40, the
    // start of its stream.
    if (heldNothingYet(v, lastGoodPositionRef.current) && sync && sync.ratingKey === itemRef.current.ratingKey) {
      return roomPositionNow(sync, Infinity);
    }
    return positionForRoom();
  }, [isRestartPending, positionForRoom]);
  /**
   * Host: tell the room, the moment it changes, whether this player's picture
   * is moving. The room's clock stops and everybody holds while it isn't, so
   * nobody is ever ahead of the host — see SyncState.hostWaiting.
   */
  const reportHostPicture = useCallback((waiting: boolean) => {
    if (hostToldWaitingRef.current === waiting) return;
    hostToldWaitingRef.current = waiting;
    const v = videoRef.current;
    if (!v) return;
    const position = hostPositionForRoom();
    logEvent("Sync", waiting ? "host's picture not ready, the room waits for it" : "host's picture ready", {
      ...snapshot(v),
      posS: Number(position.toFixed(2)),
    });
    syncActionsRef.current?.sendHeartbeat(position, !v.paused || hostHeldRef.current, waiting);
  }, [hostPositionForRoom]);
  /**
   * The host's answer to a skip somebody else made — a co-host's. The room
   * waits for it (services/sync.ts, the seek): only the host knows whether
   * it has the new place, so it says at once, ready or not. Rebuilding its
   * stream for it, it isn't, and the rebuilt stream's announcement goes on
   * from there. Judged as the hold for the room judges it (readyToGo, see
   * steerHost), so the word given here is not taken back a moment later.
   * Ready is said even when nothing changed since the last word, since the
   * room is waiting to hear it; not ready arms the word the hold gives once
   * the picture is in.
   */
  const answerSkipFromElsewhere = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const rebuilding = restartTimerRef.current !== null || isRestartPending();
    const ready = !rebuilding && !!readyToGo(v)?.ready;
    if (!ready) {
      reportHostPicture(true);
      return;
    }
    hostToldWaitingRef.current = false;
    const position = hostPositionForRoom();
    logEvent("Sync", "host's picture ready where the room was sent", {
      ...snapshot(v),
      posS: Number(position.toFixed(2)),
    });
    syncActionsRef.current?.sendHeartbeat(position, true, false);
  }, [hostPositionForRoom, reportHostPicture, isRestartPending, readyToGo]);
  // Set once the master manifest for the current session actually goes out, so
  // teardown can tell a real session from an id the server never heard about.
  const sessionRegisteredRef = useRef(false);
  // Reaches the controls' skip accumulator, so the arrow keys stack the same way
  // the ±10s buttons do instead of seeking on every press.
  const controlsRef = useRef<ControlsHandle>(null);

  /**
   * The host's heartbeat: where its picture is — or, while it catches up with a
   * room that played on without it (hostCatchUpRef), where the room is, by the
   * clock it keeps for it. Silent then, the room's clock stopped thirty seconds
   * after the host's last word — the server's and every player's — and went
   * back to it: on 13 October casey, back from a pop-out and catching up for
   * longer than that, saw the room's clock go half a minute back, followed it
   * there, and drove everybody back with it.
   */
  const sendHostHeartbeat = useCallback(() => {
    const v = videoRef.current;
    // Playing on to the room's frame, the room paused there: its word comes
    // as it stops (the acknowledgement), not one that says it plays.
    if (plannedStopRef.current) return;
    if (hostCatchUpRef.current) {
      const sync = syncStateRef.current;
      if (sync?.playing && !sync.hostWaiting && sync.ratingKey) {
        syncActionsRef.current?.sendHeartbeat(roomPositionNow(sync, Infinity), true, false, null, false, true);
      }
      return;
    }
    if (v && v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      syncActionsRef.current?.sendHeartbeat(hostPositionForRoom(), !v.paused || hostHeldRef.current, hostToldWaitingRef.current, null,
        !v.paused && !v.seeking);
    }
  }, [hostPositionForRoom]);
  const sendHostHeartbeatRef = useRef(sendHostHeartbeat);
  /** The paused transport revision the host last said where its picture stopped for — see the acknowledgement. */
  const pausedBeatRevisionRef = useRef<number | undefined>(undefined);
  sendHostHeartbeatRef.current = sendHostHeartbeat;
  /**
   * When the host last skipped, until its picture moves again: then the room
   * is told where it is at once (onPlaying), not at the next heartbeat. The
   * room's clock runs from the skip, and the host's own seek takes a moment:
   * up to five seconds the room was that far ahead of the host, and a viewer
   * whose seek was quicker played on 0.45 s ahead of it (harness "Rewind",
   * 11 December).
   */
  const hostSeekBeatRef = useRef(0);

  // Stable refs so the HLS effect doesn't re-run when these change
  const itemRef = useRef(item);
  itemRef.current = item;

  // The seek bar's frames kept while the controls are away go with the
  // player — a moment after it, so controls mounting again in its place can
  // take them first (lib/previewKeep).
  useEffect(() => () => { setTimeout(dropParkedPreview, 0); }, []);

  const syncActionsRef = useRef(syncActions);
  syncActionsRef.current = syncActions;
  const syncStateRef = useRef(syncState);
  syncStateRef.current = syncState;

  // Refs for isHost/ownsSession so the main HLS effect doesn't re-run on promotion.
  // The promoted host should keep the existing HLS stream, not tear it down.
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  /** Where this player is against the room, for Stats for nerds — see SyncInfo. */
  const statsSync = useCallback((): SyncInfo | null => {
    const sync = syncStateRef.current;
    const video = videoRef.current;
    if (!sync?.ratingKey || !video) return null;
    const host = isHostRef.current;
    const sameTitle = sync.ratingKey === itemRef.current.ratingKey;
    const roomS = sync.playing ? roomPositionNow(sync) : sync.position;
    const stalls = stallStatsRef.current;
    const live = stalls.key === itemRef.current.ratingKey;
    const start = startRef.current;
    const now = Date.now();
    return {
      role: host ? "host" : sync.isCoHost ? "co-host" : "viewer",
      driftS: host || !sameTitle ? null : video.currentTime - roomS,
      rate: video.playbackRate,
      waitingForRoom: !!roomWaitRef.current,
      roomPlaying: sync.playing,
      stalls: live
        ? { count: stalls.count, totalMs: stalls.totalMs + (stalls.since ? performance.now() - stalls.since : 0) }
        : { count: 0, totalMs: 0 },
      start: start ? {
        tookS: start.tookMs === null ? null : start.tookMs / 1000,
        stops: start.stops,
        stoppedS: (start.stoppedMs + (start.stopSince ? now - start.stopSince : 0)) / 1000,
        watching: !!start.playingAt && now - start.playingAt < START_WATCH_S * 1000,
      } : null,
    };
  }, []);
  const ownsSessionRef = useRef(isHost);

  // Whether the transcode should burn in subtitles.
  //
  // The `subtitles` prop is fixed at play time, but subtitles can be switched
  // mid-episode. Restarting with the launch-time value meant that picking a
  // track after starting with subtitles off set the stream in Plex and then
  // asked for subtitles=none anyway — so nothing was burned in and none
  // appeared. This follows the live selection instead.
  const subtitlesOnRef = useRef(subtitles);
  // The chosen file, for the same reason: the HLS effect reads it, and it must
  // not be a dependency — it never changes for a mounted player, and adding it
  // to the deps would only give a restart another way to fire.
  const mediaIndexRef = useRef(mediaIndex);
  mediaIndexRef.current = mediaIndex;
  // A new item resets to whatever that item was launched with. Done during
  // render rather than in an effect so the value is correct before the HLS
  // effect reads it, without an extra render or a second transcode start.
  const subtitlesItemRef = useRef(item.ratingKey);
  // Which streams this room is actually on, so a request for the one already
  // playing doesn't cost everyone a transcode restart. Null means "not known
  // yet" — the first selection of a session always applies. Reset with the item,
  // alongside the burn-in flag, for the same reason.
  const currentAudioStreamRef = useRef<number | null>(null);
  const currentSubtitleStreamRef = useRef<number | null>(null);

  /**
   * A new title is a new set of stream ids. Forget the last one's.
   *
   * Plex numbers audio and subtitle streams per media part, so an id from the
   * episode that just finished names nothing in the one starting. This player
   * is not remounted between episodes — the view stack swaps the item underneath
   * it — so without this the refs below survive the change, and everything
   * downstream of them inherits ids belonging to the previous file: the manifest
   * request sends them to Plex, which quietly falls back to the part's defaults;
   * the announcement puts them in the room's variant; and the switcher ticks a
   * row that has nothing to do with what is playing. That is the "shows Japanese
   * while English plays, and changing it does nothing" report.
   *
   * Resetting to the props leaves an episode change in exactly the state a fresh
   * mount would be: whatever the incoming item resolved (see handlePlayNext), or
   * nothing, in which case the manifest request omits them and Plex chooses.
   *
   * Declared above the stream-assignment and HLS effects so it runs before
   * either reads these — effects fire in source order within a commit.
   */
  useEffect(() => {
    currentAudioStreamRef.current = audioStreamId ?? null;
    currentSubtitleStreamRef.current = subtitleStreamId ?? null;
    subtitlesOnRef.current = subtitles;
    appliedVariantKeyRef.current = null;
    // A new title loads as a new title, whatever was being switched on the last.
    setTrackSwitching(null);
    sayingSwitch(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.ratingKey]);
  if (subtitlesItemRef.current !== item.ratingKey) {
    subtitlesItemRef.current = item.ratingKey;
    subtitlesOnRef.current = subtitles;
    currentAudioStreamRef.current = null;
    currentSubtitleStreamRef.current = null;
  }

  // Transport rights: the host, plus anyone the host has granted co-host.
  // Note this is UX only — the server independently enforces the same rule.
  // Session ownership stays strictly host-only (ownsSessionRef above): a co-host
  // never pings or stops the Plex transcode.
  const canControl = isHost || (syncState?.isCoHost ?? false);
  const transportRequest = canControl ? syncState?.transportRequest ?? null : null;
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;

  // Whether this Player mounted as host. Still used for the decisions that are
  // genuinely about how this client started — which session it adopts, and
  // whether a recovery restart should trust room position over its own playhead.
  const mountedAsHostRef = useRef(isHost);

  /**
   * The stream this client is on — which tracks, which transcode, and whether
   * this client is the one driving it.
   *
   * A room is one timeline with a transcode per set of tracks anyone chose.
   * Everything below that used to ask "am I the host?" to decide whether it owns
   * a transcode now asks this instead: a viewer watching in another language
   * drives their own stream and must restart it for a seek that can't be served
   * in place, exactly as the host does for theirs. Room control is a separate
   * question and still belongs to isHost / canControl.
   */
  const variant = syncState?.variant ?? null;
  const variantRef = useRef(variant);
  variantRef.current = variant;
  /**
   * Subtitles that failed to load here, by stream id (unique across titles), so
   * choosing one again asks for it burned in rather than trying to draw it.
   */
  const failedSubtitlesRef = useRef(new Set<number>());
  /**
   * What the stream this client last started burns in, until the room's
   * assignment says — a host starting a title has no assignment for it yet.
   * The ref is the same answer for the announcement that follows the start.
   */
  const [startedBurnedSubtitle, setStartedBurnedSubtitle] = useState(0);
  const sessionBurnedRef = useRef(0);
  /** The quality ceiling the stream this client last started was made at, for
   *  the announcement that follows the start. */
  const sessionQualityRef = useRef(0);

  // The room's stream, which is the host's. Still the fallback for a client that
  // has not been assigned a variant — an older server, or the moment before the
  // first assignment lands.
  const roomSessionId = variant?.hlsSessionId ?? syncState?.hlsSessionId ?? null;

  /**
   * The session this client should be playing when it doesn't own one.
   *
   * This used to be `mountedAsHost ? null : room.hlsSessionId`, so that
   * promotion couldn't flip it to null and tear a working stream down. That
   * covered promotion and missed the opposite case entirely: a host who hands
   * the role over keeps `mountedAsHost` forever, so it went on requesting
   * segments from a session the new host had already replaced. Those 410, the
   * viewer-retry path exhausts itself, and the rebuild picks
   * `sessionOwner ? newUuid : viewerHlsSessionId` — which for a demoted host is
   * null. "No session id yet, waiting for sync", forever. Whoever gave up the
   * host role was left on black with no way back short of leaving and rejoining.
   *
   * Latching on "the room has moved to a session we are not on" says the same
   * thing about promotion (a host follows nothing, so this never moves) while
   * also being true after a handover: nothing changes at the moment of
   * demotion — the ex-host is already on the right session — and when the new
   * host does restart, the ex-host follows it like any other viewer.
   */
  const [followSessionId, setFollowSessionId] = useState<string | null>(
    isHost ? null : roomSessionId,
  );
  /**
   * A switch heard before its stream was up — the new tracks first, the
   * stream a moment later, once whoever drives it has it running — and so
   * lifted from the picture at the first, which went on playing. Its frame is
   * held again as this player moves onto that stream.
   */
  const holdFrameForSwitch = () => {
    const switching = switchingForRef.current;
    if (!switching) return;
    canvasRef.current = captureFrame(videoRef.current) ?? canvasRef.current;
    setTrackSwitching(switching.kind);
    setTrackSwitchByHost(switching.byHost);
  };
  /**
   * Going on into a new stream of the same film without a rebuild: the
   * picture this player holds plays on, and hls.js takes the new stream's
   * playlist in place of the old one's and goes on loading from the end of
   * what the browser holds, in its segments. Every stream of a title is
   * stamped in the film's own time (the server's plan.ts -copyts, Plex's
   * clock), so the new one's segments land just where the old one's would
   * have. Null with no stream here to go on from. Set by the stream effect.
   *
   * For a server restart. Nothing of a stream is left on the bot after one,
   * and its player used to be rebuilt at once: on 17 December the host, at
   * 23:28.9 with 48 s in hand, threw that away and stood 21.7 s while it was
   * back in the room and had a new stream's picture, and Blah, 10.2 s ahead
   * of it with 45 s in hand, was put back to meet it. Now the host plays on
   * and goes on into a new stream behind its picture, and everybody on the
   * old one follows it the same way (carryOntoRoomStream).
   */
  const spliceRef = useRef<Splice | null>(null);
  /** Since when the host has been carrying on through a server restart, until it is on its new stream. */
  const carryingOnSinceRef = useRef<number | null>(null);
  /** The room's new stream this player is going on into without a rebuild, while it does. */
  const carryingOntoRef = useRef<string | null>(null);
  /**
   * The room's stream this follower went on into without a rebuild, which
   * `followSessionId` doesn't name — setting it rebuilds — so that a rebuild
   * after it, for anything, is onto this one and not the stream before it,
   * which the bot no longer has. Cleared whenever the room moves it on.
   */
  const carriedOnToRef = useRef<string | null>(null);
  /**
   * Loading stopped while the bot was out of reach, its picture playing on
   * from what it held — set by the fatal-error handler (ridingOut) — to be
   * taken up again when the bot is back and nothing else takes it up.
   */
  const rodeOutRef = useRef<{ hls: Hls; since: number } | null>(null);
  /**
   * Whether the bot is out of reach for this player, or its stream is being
   * replaced under its picture: the connection to the room down, the server
   * restarted with nothing said of what plays yet, or a stream being carried
   * on into. A segment that fails then is the bot, not the stream, and a
   * rebuild would throw away what is held for a stream nobody can make.
   */
  const ridingOut = (): boolean => {
    const sync = syncStateRef.current;
    return !sync?.connected || sync.serverRestartedAt !== null ||
      carryingOnSinceRef.current !== null || carryingOntoRef.current !== null;
  };
  /**
   * The room's stream moved on to one that carries on from this one under
   * the host's picture (SyncState.continues): go on into it without a rebuild,
   * with picture enough held to. True when that is under way, or this player
   * is on it already; false to move onto it the usual way.
   */
  const carryOntoRoomStream = (to: string): boolean => {
    if (carryingOntoRef.current === to) return true;
    const sync = syncStateRef.current;
    const v = videoRef.current;
    const splice = spliceRef.current;
    if (!sync?.continues || sync.hlsSessionId !== to || !splice || !v || !sessionIdRef.current ||
      v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
    const heldS = bufferAheadSeconds(v);
    if (heldS < CARRY_ON_LAST_S) {
      logEvent("HLS", "the host's stream carries on into a new one, and this player holds too little to go with it: moving onto it", {
        heldAheadS: Number(heldS.toFixed(2)),
      });
      return false;
    }
    carryingOntoRef.current = to;
    logEvent("HLS", "the host's stream carries on into a new one: going on into it here, without a rebuild", {
      from: sessionIdRef.current.substring(0, 8),
      to: to.substring(0, 8),
      heldAheadS: Number(heldS.toFixed(2)),
    });
    void splice({ sessionId: to }).then((ok) => {
      if (carryingOntoRef.current !== to) return;
      carryingOntoRef.current = null;
      if (ok) {
        carriedOnToRef.current = to;
        return;
      }
      carriedOnToRef.current = null;
      holdFrameForSwitch();
      setFollowSessionId(to);
      if (hlsDepsRef.current?.followSessionId === to) setRetryKey((k) => k + 1);
    });
    return true;
  };
  // Read inside the stream-assignment effect, which must not re-run when this
  // changes — it is the thing doing the changing.
  const followSessionIdRef = useRef(followSessionId);
  followSessionIdRef.current = followSessionId;
  useEffect(() => {
    // Owners lead; everyone else follows. This used to be "hosts lead", which is
    // the same thing while a room has one stream and wrong the moment it has
    // two: a viewer driving their own transcode would have chased the host's.
    if (ownsSessionRef.current) return;
    if (!roomSessionId || roomSessionId === sessionIdRef.current) return;
    if (carryOntoRoomStream(roomSessionId)) return;
    logEvent("HLS", "following the room onto a new session", {
      from: sessionIdRef.current?.substring(0, 8) ?? "none",
      to: roomSessionId.substring(0, 8),
    });
    holdFrameForSwitch();
    carriedOnToRef.current = null;
    setFollowSessionId((prev) => (prev === roomSessionId ? prev : roomSessionId));
  }, [roomSessionId, isHost]);

  // A host who mounts into an already-live stream (e.g. promoted while not in
  // the player) adopts that running session instead of starting a second
  // transcode. Captured once at mount and consumed on first use, so later
  // restarts (subtitle burn-in, retries) mint a fresh session as normal.
  const adoptSessionIdRef = useRef(mountedAsHostRef.current ? (syncState?.hlsSessionId ?? null) : null);
  // True while playing an adopted session: skip the position-resetting "play"
  // broadcast, and seek to the room's current position on load like a viewer.
  const didAdoptRef = useRef(false);
  /**
   * The stream this player drives, kept through a rebuild of its own for its
   * screen leaving or entering HDR: the same stream, only its init asked for
   * again. A new one put everybody on it, and nothing they had held carried
   * over: on 4 November (F8) the host's screen went back to HDR and a viewer
   * threw away 112 s of picture to load the same film again. One-shot.
   */
  const keepSessionForScreenRef = useRef<string | null>(null);
  /**
   * Whether this player has started a stream since it mounted. A host's first
   * one, in a room playing on without it, is it taking the room over, and it
   * catches up with the room (hostCatchUpRef) — its later ones, a seek or a
   * track change, are the room going with it.
   */
  const streamedHereRef = useRef(false);

  /**
   * Take up or hand back the driving of a stream, as the server assigns it.
   *
   * Ownership is no longer implied by hosting: forking onto your own tracks
   * makes you the driver of that stream, joining somebody else's makes you a
   * follower on it, and a host who ends up on a stream someone else already
   * drives is a follower too. The ping below keeps whatever this client drives
   * alive; the heartbeat stays host-only, because the room has one timeline and
   * the host is the one who reports it.
   */
  useEffect(() => {
    if (!variant) return;
    const wasOwner = ownsSessionRef.current;
    ownsSessionRef.current = variant.isOwner;
    if (variant.isOwner && !wasOwner) {
      logEvent("Player", "now driving this stream", {
        variant: variant.variantKey,
        session: variant.hlsSessionId?.substring(0, 8) ?? "none",
      });
      if (pingIntervalRef.current === null) {
        pingIntervalRef.current = setInterval(() => {
          if (!sessionIdRef.current) return;
          const v = videoRef.current;
          const pinged = sessionIdRef.current;
          pingSession(
            pinged,
            v ? v.currentTime * 1000 : undefined,
            v ? !v.paused : undefined,
            v ? bufferAheadSeconds(v) : undefined,
          ).then((answer) => onPingAnswer(pinged, answer.known)).catch(() => {});
        }, PING_INTERVAL_MS);
      }
    } else if (!variant.isOwner && wasOwner) {
      logEvent("Player", "no longer driving this stream", { variant: variant.variantKey });
      // Still on it, though: a rebuild from here on is of this stream. Nothing
      // said so for one who had started it here, and the first fatal error,
      // or a move to a screen in HDR, left them on the loading screen for good.
      if (sessionIdRef.current) carriedOnToRef.current = sessionIdRef.current;
      if (pingIntervalRef.current !== null) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
    }
  }, [variant?.seq, variant?.isOwner, variant?.variantKey]);

  /**
   * Act on a stream assignment.
   *
   * Two cases: the stream has no transcode yet, which means this client was made
   * its driver and has to bring one up; or it has one this client isn't playing,
   * which means following it. Both go through the same rebuild the rest of the
   * player uses, so a fork behaves exactly like any other restart.
   *
   * The tracks are recorded either way, because they are what the switcher
   * checkmarks and the duplicate-selection guard compare against — and after a
   * host-scoped change they moved without this client asking.
   */
  useEffect(() => {
    const v = variantRef.current;
    if (!v) return;
    // A stream of another title is nothing to this one: the one the last
    // title left, said again by the server after this player had stopped it.
    // On 14 October casey left a film and started Pirates of the Caribbean
    // twenty seconds later, and the new title took up the old one's stream —
    // its session, and its audio and subtitle, which Pirates doesn't have:
    // no subtitle was ticked, and choosing one restarted the stream.
    if (v.ratingKey && v.ratingKey !== item.ratingKey) return;
    // The room's stream when this player mounted (adoptSessionIdRef) is this
    // player's to take up only when it is the one it is put on. On 18 October
    // jordan came back as host in Firefox, which can't play the room's HEVC,
    // and was put on an H.264 stream of its own — but took up the room's
    // anyway, started it again as that, and casey, watching the copy, was
    // left on a stream that was gone.
    if (adoptSessionIdRef.current && adoptSessionIdRef.current !== v.hlsSessionId) {
      logEvent("HLS", "not taking up the room's stream: this player is on another", {
        variant: v.variantKey,
        room: adoptSessionIdRef.current.substring(0, 8),
        own: v.hlsSessionId?.substring(0, 8) ?? "none yet",
      });
      adoptSessionIdRef.current = null;
    }
    // Bank what this client is on, per title. Rolled over rather than
    // overwritten, because the moment a new title arrives the previous pair is
    // the only record of what the person was actually watching.
    if (v.ratingKey) {
      const now = {
        ratingKey: v.ratingKey,
        audioStreamId: v.audioStreamId,
        subtitleStreamId: v.subtitleStreamId,
      };
      const held = watchingRef.current;
      if (held && held.ratingKey !== v.ratingKey) wasWatchingRef.current = held;
      watchingRef.current = now;
    }
    const prevAudio = currentAudioStreamRef.current;
    const prevSubtitle = currentSubtitleStreamRef.current;
    const { movedBy, stillAsked } = readAssignment(
      {
        variantKey: appliedVariantKeyRef.current,
        ratingKey: appliedVariantTitleRef.current,
        audioStreamId: prevAudio,
        subtitleStreamId: prevSubtitle,
        asked: askedForTracksRef.current,
      },
      v,
    );
    appliedVariantKeyRef.current = v.variantKey;
    appliedVariantTitleRef.current = v.ratingKey;
    askedForTracksRef.current = stillAsked;

    currentAudioStreamRef.current = v.audioStreamId || null;
    currentSubtitleStreamRef.current = v.subtitleStreamId;
    subtitlesOnRef.current = v.subtitleStreamId !== 0;
    // A stream that has just been rebuilt is not starving yet.
    starvedSinceRef.current = null;
    setError(null);

    // The host changed tracks and took this client with them. Without this the
    // rebuild that follows is a bare loading spinner with no explanation — the
    // film simply stops for five seconds. Say which of the two it was, the same
    // way it reads for whoever asked.
    if (movedBy) {
      logEvent("Player", "host moved this client onto other tracks", {
        to: v.variantKey,
        audioChanged: prevAudio !== (v.audioStreamId || null),
        subtitleChanged: prevSubtitle !== v.subtitleStreamId,
      });
      beginSwitch(movedBy, true);
    }

    if (v.isOwner) {
      if (!v.hlsSessionId) {
        // A fork inherits the room's clock and nothing else — see the server's
        // assignVariant. Start the new transcode where playback actually is.
        const video = videoRef.current;
        const at = video && video.currentTime > 0
          ? video.currentTime
          : syncStateRef.current?.position ?? 0;
        seekOffsetRef.current = at;
        logEvent("HLS", "starting a stream for these tracks", {
          variant: v.variantKey, atS: at,
        });
        setRetryKey((k) => k + 1);
        return;
      }
      if (!sessionIdRef.current) {
        // Handed a running stream while not playing anything — the driver left
        // and this client inherited it. Adopt the transcode the rest of its
        // audience is already watching instead of minting a second one.
        logEvent("HLS", "adopting the stream this client now drives", {
          variant: v.variantKey, session: v.hlsSessionId.substring(0, 8),
        });
        adoptSessionIdRef.current = v.hlsSessionId;
        // The stream effect takes this up when it runs. On mount it hasn't
        // run yet and will, so asking for a rebuild as well made two runs:
        // the first adopted the stream, and the second, 14 ms later, tore it
        // down for a new one from 0:00. A host back in a room held for them
        // at 0:43 waited 28.9 s on 11 November, and the room moved back 12 s
        // to meet them.
        if (rebuildToAdopt(hlsDepsRef.current !== null)) setRetryKey((k) => k + 1);
        return;
      }
      // A stream this client drives, which already has a transcode. Whatever
      // session the server names here came *from* this client, so following it
      // is following an echo — and a stale one whenever a restart has been
      // coalesced, because the announcement of the transcode being replaced
      // arrives after the replacement was minted. That was a loop: adopt the old
      // session, rebuild, announce the new one, adopt the older one again. One
      // client got through sixteen transcodes in forty-five seconds.
      //
      // The owner's own sessionIdRef is the truth. Nothing to do.
      setTrackSwitching(null);
      return;
    }
    if (v.hlsSessionId && v.hlsSessionId !== sessionIdRef.current) {
      /**
       * Ask for the rebuild once, whichever way it has to be asked.
       *
       * Two things can make the HLS effect run: pointing `followSessionId` at a
       * different session, or bumping `retryKey`. Doing both is not belt and
       * braces, it is two rebuilds — the effect consumes the first, then the
       * second render arrives with a new retry key and it tears the stream down
       * and builds it again twenty milliseconds later. Every host track change
       * cost each follower two teardowns and a round of abandoned segment
       * fetches.
       *
       * The retry key is still needed, though, for the case it was added for:
       * `followSessionId` is never cleared, so a client that leaves a stream and
       * is later put back on it is already pointed there. Assigning a value that
       * is already set changes nothing, the effect never re-runs, and the player
       * sits on a transcode it abandoned.
       *
       * Which of the two applies is not a question about the state — it is a
       * question about what the effect has already *done*, and the effect
       * records that: `hlsDepsRef` holds the dependencies of its last run. If it
       * has already built for this session then no assignment will move it and
       * the retry key is the only lever left. If it hasn't, it is either about
       * to run or will as soon as the assignment lands, and forcing it as well
       * only makes it do the work twice.
       */
      if (carryOntoRoomStream(v.hlsSessionId)) {
        setTrackSwitching(null);
        return;
      }
      const alreadyBuiltForThis = hlsDepsRef.current?.followSessionId === v.hlsSessionId;
      logEvent("HLS", "moving onto this stream's transcode", {
        variant: v.variantKey,
        to: v.hlsSessionId.substring(0, 8),
        alreadyFollowed: followSessionIdRef.current === v.hlsSessionId,
        // Which lever this took. "state" is the ordinary path; "forced" is the
        // return to an abandoned stream. Never both.
        asking: alreadyBuiltForThis ? "forced" : "state",
      });
      // Where the host's picture is now, for the room to wait at while it
      // comes onto this one (rebuildHoldRef): by the time the stream goes,
      // the element no longer says.
      if (isHostRef.current) noteGoodPosition(videoRef.current);
      holdFrameForSwitch();
      carriedOnToRef.current = null;
      setFollowSessionId(v.hlsSessionId);
      if (alreadyBuiltForThis) setRetryKey((k) => k + 1);
      return;
    }
    // Neither branch fired, so nothing is being rebuilt and the freeze-frame
    // over the switch has nothing left to cover. Lifting it here rather than on
    // every assignment keeps it up for the whole of a real swap — the rebuild
    // clears it when frames actually resume.
    setTrackSwitching(null);
    // On the stream this player was already playing when the switch began,
    // nothing is rebuilt and the switch is over. Without a stream yet,
    // whoever drives it is still bringing it up, and the switch is said until
    // this player is on it — as it is through a rebuild already under way.
    const switching = switchingForRef.current;
    if (v.hlsSessionId && switching && streamBuiltAtRef.current < switching.since) sayingSwitch(null);
  }, [variant?.seq, item.ratingKey]);

  /**
   * Take your own audio and subtitles into the next episode.
   *
   * A new title puts the whole room back on the host's stream — it has to, since
   * every stream the room was running belonged to a file that is no longer
   * playing. For the host that is the end of it: their choice travels with the
   * item (see handlePlayNext). For everybody else it meant losing theirs at the
   * end of every episode and picking it again, which is not a preference so much
   * as a chore.
   *
   * So each viewer re-establishes its own, the same way the choice was carried
   * in the first place: by language, against whatever the new file actually
   * holds. Ids cannot be reused — they belong to the part — and a language can
   * simply be absent from one episode of a season and present in the next.
   *
   * Where the new file has nothing matching, the host's track stands. That is
   * the one sensible fallback: it is what the room is on, it certainly exists,
   * and the alternative is silence or a language nobody asked for. A deliberate
   * "None" for subtitles is honoured as a choice rather than read as a failure
   * to match.
   *
   * Only on a *change* of title. A viewer joining mid-film is a different
   * situation — they asked for this stream by walking into it — and forking
   * everyone the moment they arrive would cost the server a transcode per
   * person for something nobody asked for.
   */
  useEffect(() => {
    const v = variantRef.current;
    if (!v || isHost) return;
    // The title this player opened on. Not an advance, so nothing to restore.
    if (item.ratingKey === openedOnRatingKeyRef.current) return;
    // The assignment has to be for *this* title. The item and the stream arrive
    // in two messages, and when they land in separate frames this effect runs
    // once with the previous episode's assignment still in hand — which is both
    // the wrong thing to fall back to and, because the attempt was recorded
    // below, the end of it: the real assignment arrived to an effect that had
    // already decided it was done. Tracks came out differently depending on how
    // the two messages happened to be batched.
    if (v.ratingKey !== item.ratingKey) return;
    if (restoredTracksForRef.current === item.ratingKey) return;
    // Claimed before the fetch, so a second variant landing mid-flight doesn't
    // start a duplicate lookup and a duplicate fork.
    restoredTracksForRef.current = item.ratingKey;

    const was = wasWatchingRef.current;
    // Snapshot before awaiting the new episode's metadata. Its own metadata
    // effect may finish during that wait and replace the ref with the new pair.
    const observedBeforeAdvance = watchedTrackPrefsRef.current;
    // Dropped only for another title, or with the player: another assignment
    // for this one can land meanwhile, and dropped for that, with the title
    // claimed above, the look-up was never made again.
    const over = () => !videoRef.current || itemRef.current.ratingKey !== item.ratingKey || isHostRef.current;
    (async () => {
      let outcome = "no source";
      let want = { audioStreamId: v.audioStreamId, subtitleStreamId: v.subtitleStreamId };
      let wantDrawn = false;
      try {
        // The file the stream given here plays: the one its audio track is in,
        // stream ids belonging to one file — else the default. The host may be
        // on a show's 4K copy (rememberTitleVersion), and matching against any
        // other file would be comparing against streams nobody is playing.
        const newMeta = await fetchMeta(item.ratingKey);
        const given = newMeta.versions?.find((f) => f.audioTracks.some((t) => t.id === v.audioStreamId));
        const version = versionOf(newMeta, given?.mediaIndex);

        /**
         * What this client was watching, described so it can be looked for here.
         *
         * The previous episode's own track list turns the pair of ids into a
         * language and a flavour. That is a better source than the stored
         * preference, which is one global slot shared by every show and
         * overwritten by whoever last opened a picker — and which knows nothing
         * at all about somebody who never opened one. The preference stays as
         * the fallback for the first episode of a sitting, where there is no
         * previous one to read.
         */
        const own = titleTrackPrefs(newMeta);
        const saved = {
          audio: own.audio ?? startingAudioPref(),
          subtitle: own.subtitle ?? startingSubtitlePref(),
        };
        let source = saved;
        if (was) {
          if (observedBeforeAdvance?.ratingKey === was.ratingKey) {
            source = mergeTrackPrefs(observedBeforeAdvance.prefs, saved);
            outcome = "from tracks observed on last episode, with saved fallback";
          } else try {
            // The file it was on, by its audio track, as above.
            const wasMeta = await fetchMeta(was.ratingKey);
            const before = versionOf(wasMeta, wasMeta.versions?.find((f) => f.audioTracks.some((t) => t.id === was.audioStreamId))?.mediaIndex);
            source = mergeTrackPrefs(describeWatched(before, was), saved);
            outcome = "from last episode, with saved fallback";
          } catch {
            // The new episode's metadata is enough to apply the saved choice.
            // A transient miss for the old episode must not discard it too.
            outcome = "from saved preference (last episode lookup failed)";
          }
        } else {
          outcome = "from saved preference";
        }

        // A track picked for this show — in the player or on its page — is
        // what its next episode starts on, over what the last one was on: as
        // only that, it was a general choice, which subtitles only for
        // foreign audio turned off. On 15 December For All Mankind's forced
        // English, picked on S4E4 and again on S4E5, was gone on S4E5 and
        // S4E6. A commentary carries this way too, the only way one does.
        source = { audio: own.audio ?? source.audio, subtitle: own.subtitle ?? source.subtitle };
        want = tracksForNewItem(version, source, v);
        wantDrawn = want.subtitleStreamId !== 0 &&
          version.subtitleTracks.find((t) => t.id === want.subtitleStreamId)?.external === true &&
          !failedSubtitlesRef.current.has(want.subtitleStreamId);
      } catch {
        outcome = "lookup failed";
      }
      if (over()) return;
      const on = variantRef.current?.ratingKey === item.ratingKey ? variantRef.current : v;

      // Already what the room put us on — our tracks and the host's agree, or
      // this episode carries neither. Forking would buy a second transcode of
      // the same two tracks.
      const same = want.audioStreamId === on.audioStreamId
        && want.subtitleStreamId === on.subtitleStreamId;
      // Logged either way. Silence here is what made the last round of this
      // guesswork rather than diagnosis: "nothing happened" and "nothing needed
      // to happen" looked identical from the outside.
      logEvent("Player", same ? "keeping the room's tracks" : "restoring own tracks on the new episode", {
        ratingKey: item.ratingKey,
        was: was ? `${was.audioStreamId}:${was.subtitleStreamId}@${was.ratingKey}` : "none",
        from: on.variantKey,
        to: `${want.audioStreamId}:${want.subtitleStreamId}`,
        source: outcome,
      });
      if (same) return;

      // Ours, not something the host did to us — so the "moved onto other
      // tracks" overlay stays out of it.
      askedForTracksRef.current = true;
      syncActionsRef.current?.sendSetTracks(want.audioStreamId, want.subtitleStreamId, wantDrawn);
    })();
  }, [item.ratingKey, variant?.seq, isHost]);

  // Handle promotion: start heartbeat when a viewer becomes host mid-playback.
  useEffect(() => {
    if (!isHost || heartbeatIntervalRef.current !== null) return;
    // A host defines the room's position rather than chasing it, so whatever
    // the drift corrector was holding stops here.
    resetPlaybackRate(videoRef.current);

    // Promotion changes who is allowed to stop the transcode and where a
    // recovery restart takes its position from, so it's a turning point for
    // anything that goes wrong afterwards.
    logEvent("Player", "promoted to host mid-playback", {
      session: sessionIdRef.current?.substring(0, 8) ?? "none",
      mountedAsHost: mountedAsHostRef.current,
      roomPosS: syncStateRef.current?.position ?? "none",
      hadPingInterval: pingIntervalRef.current !== null,
      ...snapshot(videoRef.current),
    });

    // Keeping the transcode alive belongs to whoever drives it, which is a
    // separate question from hosting now — see the stream-assignment effect.

    // A viewer holding for the old host — its picture had stopped, or this
    // one was ahead of it — is the one everybody follows now, so it plays.
    // Its picture is reported fresh from here: see reportHostPicture.
    hostToldWaitingRef.current = false;
    {
      const v = videoRef.current;
      const sync = syncStateRef.current;
      /**
       * Handed the room before its own picture is moving: a joiner given host
       * a second or two in, still loading, or holding just past the room until
       * it gets there. It was told to play only if its picture was in at that
       * instant, and nothing told it later, so it sat paused; its first
       * heartbeat said so, and the room paused for everybody. On 16 October
       * casey handed jordan the room twice as they joined, and it stood
       * 12.6 and 15 seconds until somebody pressed play. Such a host catches
       * up with the room as one taking over a playing room does
       * (hostCatchUpRef): the room plays on by its clock, a wait ahead of it
       * stays one, and it drives the room once its picture is in step. Only
       * for a handover: a player opened as host decides this as its stream
       * starts (the session effect), and has nothing to play yet here.
       */
      const handedTheRoom = !mountedAsHostRef.current && !!sessionIdRef.current;
      if (handedTheRoom && v && sync?.playing && !sync.hostWaiting && !pictureMoving(v) &&
          sync.ratingKey === itemRef.current.ratingKey && sync.position > DRIFT_THRESHOLD_S) {
        hostCatchUpRef.current = true;
        hostCatchUpSinceRef.current = Date.now();
        hostCatchUpActedAtRef.current = 0;
        hostCatchUpBehindSinceRef.current = 0;
        hostCatchUpShortSaidRef.current = false;
        logEvent("Sync", "the host now, with its picture not moving yet: the room plays on by its clock until it is in step", {
          waitingAheadOfRoom: !!roomWaitRef.current,
          roomPosS: Number(roomPositionNow(sync).toFixed(2)),
          ...snapshot(v),
        });
        if (!roomWaitRef.current && v.paused) v.play().catch(() => {});
      } else {
        stopWaitingForRoom("this player is the host now");
        // Held where the room waits, if it does: steerHost takes it from there.
        if (sync?.playing && sync.hostWaiting) hostHeldRef.current = true;
        else if (v && v.paused && sync?.playing && v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          v.play().catch(() => {});
        }
      }
    }

    // Start heartbeating to sync remaining viewers
    if (heartbeatIntervalRef.current === null) {
      heartbeatIntervalRef.current = setInterval(() => sendHostHeartbeatRef.current(), HEARTBEAT_INTERVAL_MS);
    }
  }, [isHost]);

  // Losing the host role no longer means losing your stream: whoever drives a
  // transcode is decided per stream by the server, and a demoted host who is
  // still the only one on their tracks goes on driving it. The stream-assignment
  // effect above is the single place that changes, and the server hands the role
  // to somebody else in the same breath as the handover — so nothing here has to
  // guess. Only the heartbeat, which belongs to the room rather than to a
  // stream, stops on demotion.
  useEffect(() => {
    if (isHost) return;
    if (heartbeatIntervalRef.current !== null) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
  }, [isHost]);

  const destroyLocal = useCallback(() => {
    // The element outlives every HLS rebuild, so a rate the drift corrector was
    // holding would carry into the replacement stream and quietly desync it in
    // the opposite direction.
    resetPlaybackRate(videoRef.current);
    if (seekStallTimerRef.current !== null) {
      clearTimeout(seekStallTimerRef.current);
      seekStallTimerRef.current = null;
    }
    if (pingIntervalRef.current !== null) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (heartbeatIntervalRef.current !== null) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    if (healthIntervalRef.current !== null) {
      clearInterval(healthIntervalRef.current);
      healthIntervalRef.current = null;
    }
    if (wedgeIntervalRef.current !== null) {
      clearInterval(wedgeIntervalRef.current);
      wedgeIntervalRef.current = null;
    }
    // Deliberately does NOT clear sessionRegisteredRef: the recovery paths call
    // this and then decide whether to stop the session, and they need the flag
    // to still describe the session they just tore down. The HLS effect resets
    // it when it mints the next id.
    if (bufferCleanupRef.current) {
      bufferCleanupRef.current();
      bufferCleanupRef.current = null;
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
  }, []);

  // Deliberately not folded into destroyLocal: that runs on every HLS rebuild,
  // and this timer has to survive one — the rebuild is the thing it's covering.
  useEffect(() => () => {
    if (coHostSeekHoldRef.current !== null) clearTimeout(coHostSeekHoldRef.current);
  }, []);

  // Tell the room this client is in the player, and that it has left on the way
  // out. Only used to order host succession — see sendWatching. Re-sent when the
  // socket comes back, since the server tracks this per connection and a
  // reconnect is a new one.
  useEffect(() => {
    if (!syncState?.connected) return;
    syncActionsRef.current?.sendWatching(true);
    return () => { syncActionsRef.current?.sendWatching(false); };
  }, [syncState?.connected]);

  // Apply the remembered volume, and persist any later change. One listener on
  // the element covers every source — the Controls slider, the mute button and
  // the keyboard shortcuts all go through setLevel, which fires volumechange
  // even for the part of the level video.volume cannot hold — so nothing else
  // needs to know about persistence.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setLevel(video, loadVolume());
    const onVolumeChange = () => saveVolume(getLevel(video));
    // Settings, opened over a minimised player.
    const onChosen = (e: Event) => {
      const level = (e as CustomEvent<number>).detail;
      if (Number.isFinite(level)) setLevel(video, level);
    };
    video.addEventListener("volumechange", onVolumeChange);
    window.addEventListener(VOLUME_CHOSEN_EVENT, onChosen);
    return () => {
      video.removeEventListener("volumechange", onVolumeChange);
      window.removeEventListener(VOLUME_CHOSEN_EVENT, onChosen);
      releaseBoost(video);
    };
  }, []);

  // HDR frames on a screen in SDR: the server tone-maps HDR for such a screen
  // (codecs.ts Caps.hdr), so these come only from a stream made before the
  // screen changed, and the browser draws them darker than they should be.
  // Logged once a stream's frames are in, and again only if that changes.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const screen = hdrScreenQuery();
    let told = "";
    const check = () => {
      const frames = frameTransfer(video);
      if (frames === null) return;
      const tell = frames === "sdr" || hdrScreen() ? "" : frames;
      if (tell === told) return;
      told = tell;
      if (tell) {
        logEvent("Player", "HDR on a screen in SDR, as the browser maps it", {
          session: sessionIdRef.current?.substring(0, 8),
          range: streamNotes?.range ?? "unknown",
          frames,
        });
      }
    };
    /**
     * HDR labelled for each screen, with the screen changed under it — HDR
     * switched on or off, or the window taken to another screen: the stream
     * is the same, and only its init is asked for again, for this screen
     * (xhrSetup). The host's starts again from its picture, the room waiting
     * there, as for a change of tracks; a viewer's, from where the room is.
     */
    const onScreen = () => {
      const now = hdrScreen() ? "hdr" : "sdr";
      if (!streamNotes?.perScreen || !sessionIdRef.current || initScreenRef.current === null || initScreenRef.current === now) return;
      logEvent("Player", "the screen changed under HDR labelled for each screen: its init asked for again", {
        session: sessionIdRef.current.substring(0, 8), from: initScreenRef.current, to: now,
        atS: Number(video.currentTime.toFixed(2)),
      });
      initScreenRef.current = now;
      if (ownsSessionRef.current) {
        noteGoodPosition(video);
        seekOffsetRef.current = video.currentTime;
        keepSessionForScreenRef.current = sessionIdRef.current;
      }
      holdFrameForSwitch();
      setRetryKey((k) => k + 1);
    };
    check();
    video.addEventListener("loadeddata", check);
    video.addEventListener("resize", check);
    screen?.addEventListener?.("change", check);
    screen?.addEventListener?.("change", onScreen);
    return () => {
      video.removeEventListener("loadeddata", check);
      video.removeEventListener("resize", check);
      screen?.removeEventListener?.("change", check);
      screen?.removeEventListener?.("change", onScreen);
    };
  }, [streamNotes]);

  /**
   * Host: hold the picture while the room waits, and go on when it runs.
   *
   * The room is the host, and it starts together: while it waits — for this
   * player's picture or anybody else's — this one holds too, telling the room
   * when its own picture is ready, and plays when the room says it runs. The
   * picture stopping is told to the room from here as well, within a fraction
   * of a second, so everybody holds with it.
   */
  /** The host's start for a start dated further off than its own way — see steerHost. */
  const hostStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * A skip of the host's into what it holds, waiting for its picture there
   * before the room is told (handleHostSeek): the start is dated from then.
   */
  const datedSkipRef = useRef<{ cancel: () => void } | null>(null);
  const cancelDatedSkip = useCallback(() => {
    datedSkipRef.current?.cancel();
    datedSkipRef.current = null;
  }, []);
  /**
   * Whether the picture has stopped at the end of what there is of a film that
   * plays at more than the usual downloads bring in (lib/heavyStream). It is
   * then a stop at once, for everybody, until there is enough to go on. The
   * piece it waits on is a second or two long: on 22 December Dune in 4K
   * stopped for 0.2 and 0.3 s, played 2.5 s between, and only then waited, for
   * the 15 s it needed from the first.
   */
  const ranOutOfHeavy = useCallback((v: HTMLVideoElement): boolean =>
    heavyFilmRef.current && streamShownRef.current && !v.seeking && !skipWaitRef.current &&
    coveredAheadS(v.currentTime, bufferedRanges(v.buffered)) < 0.3, []);
  const steerHostRef = useRef<(starved: boolean, starvedMs: number) => void>(() => {});
  const steerHost = useCallback((starved: boolean, starvedMs: number) => {
    const v = videoRef.current;
    const sync = syncStateRef.current;
    if (!v || !sync?.ratingKey || !sessionIdRef.current) return;
    if (hostCatchUpRef.current) {
      // Following the room's clock until this picture plays in step with it —
      // the clock this host keeps for the room meanwhile (sendHostHeartbeat).
      const roomS = sync.playing ? roomPositionNow(sync, Infinity) : sync.position;
      const offS = v.currentTime - roomS;
      const moving = pictureMoving(v);
      // In step, and with picture enough in front of it to keep going while
      // its next segment comes in — as long as its last took, and a little
      // more (catchUpLeadS) — or to start on at the least, as any player says
      // it is ready. Until then the room plays on without it. A host that took
      // the room over with half a second stopped at once, and the room —
      // everybody — with it; casey, back on 12 October with 2.9 s and
      // segments taking six to come, stopped it three seconds later.
      const leftS = Number.isFinite(v.duration) ? Math.max(0, v.duration - v.currentTime - 0.25) : Infinity;
      const cushionS = Math.min(Math.max(READY_AHEAD_S, catchUpLeadS(networkSegmentMsRef.current ?? recentSegmentMs())), leftS);
      const inStepNow = sync.playing && !sync.hostWaiting && moving && Math.abs(offS) < HOST_CATCH_UP_STEP_S &&
        enoughHeldAt(v, v.currentTime) && downloadedAheadS() + READY_TOLERANCE_S >= cushionS;
      /**
       * And with what keeps it going: the next minute in before the picture
       * gets to it, at the speed it comes in at, as a host's picture has to
       * be for the room to start again after it stopped (readyToGo) — waited
       * for as long as it takes, since nobody waits on it. On 18 October
       * jordan, back in Firefox on a re-encode coming in little faster
       * than it played, was in step with 8.8 s in hand, drove the room, ran
       * dry 9 s later, and the room waited 14 s for it.
       */
      const keepsGoing = inStepNow ? readyToGo(v, true) : null;
      const inStep = inStepNow && !!keepsGoing?.ready;
      if (inStepNow && !inStep && !hostCatchUpShortSaidRef.current) {
        hostCatchUpShortSaidRef.current = true;
        logEvent("Sync", "in step with the room, playing on with it until the next minute comes in time", {
          why: keepsGoing?.why ?? "picture not in",
          inHandS: keepsGoing ? Number(keepsGoing.inHandS.toFixed(1)) : 0,
          ...(keepsGoing?.lateS != null ? { nextMinuteLateS: Number(keepsGoing.lateS.toFixed(1)) } : {}),
        });
      }
      const tookMs = Date.now() - hostCatchUpSinceRef.current;
      if (inStep) {
        hostCatchUpRef.current = false;
        hostCaughtUpAtRef.current = Date.now();
        logEvent("Sync", "caught up with the room, driving it from here", {
          offS: Number(offS.toFixed(2)), tookMs, why: keepsGoing!.why, ...snapshot(v),
        });
        syncActionsRef.current?.sendHeartbeat(v.currentTime, true, false);
        return;
      }
      /**
       * Not in step, and out of time, or the room stopped running — paused,
       * or gathering everybody after a co-host's seek: go to where the room
       * is, and drive from there. Never the other way round — on 12 October
       * jordan's catch-up ran out 4.75 seconds behind, drove the room back
       * to its own picture, and casey, who had played on, was left five
       * seconds ahead and stopped to wait for it. A wait just ahead of the
       * room isn't cut short: the room is on its way (catchUpLeadS).
       */
      const stopped = !sync.playing || !!sync.hostWaiting;
      if (stopped || (tookMs > HOST_CATCH_UP_MAX_MS && !roomWaitRef.current)) {
        hostCatchUpRef.current = false;
        stopWaitingForRoom(stopped ? "the room stopped" : "catching up took too long");
        logEvent("Sync", stopped
          ? "the room stopped while catching up, driving it from where it stopped"
          : Math.abs(offS) < HOST_CATCH_UP_STEP_S
            ? "in step with the room but short of picture all this time, driving it from here"
            : "not caught up with the room in time, driving it from where it is", {
          offS: Number(offS.toFixed(2)), tookMs, ...snapshot(v),
        });
        if (Math.abs(offS) >= HOST_CATCH_UP_STEP_S && !v.seeking && !isRestartPending()) v.currentTime = roomS;
        if (!sync.playing && !v.paused) v.pause();
        return;
      }
      /**
       * Playing, but off the room's clock — it came in late, so it started
       * behind. Once the room's place is held here, with picture enough after
       * it to start on, it goes there: after a slow segment the next ones
       * often come fast, so they are given a moment to reach it. If they
       * don't, it goes a little past the room, to wait there while that part
       * comes, as a viewer joining does. Ahead, it waits. Once a moment, not
       * on every tick.
       */
      const behind = moving && !roomWaitRef.current && offS <= -HOST_CATCH_UP_STEP_S;
      if (!behind) hostCatchUpBehindSinceRef.current = 0;
      else if (!hostCatchUpBehindSinceRef.current) hostCatchUpBehindSinceRef.current = Date.now();
      if (moving && !roomWaitRef.current && Date.now() - hostCatchUpActedAtRef.current > HOST_CATCH_UP_ACT_MS) {
        if (behind && enoughHeldAt(v, roomS + HOST_CATCH_UP_JUMP_S)) {
          hostCatchUpActedAtRef.current = Date.now();
          hostCatchUpBehindSinceRef.current = 0;
          logEvent("Sync", "catching up: the room's place is held here, going to it", { offS: Number(offS.toFixed(2)), ...snapshot(v) });
          v.currentTime = roomS + HOST_CATCH_UP_JUMP_S;
        } else if (behind && Date.now() - hostCatchUpBehindSinceRef.current > HOST_CATCH_UP_ACT_MS) {
          hostCatchUpActedAtRef.current = Date.now();
          hostCatchUpBehindSinceRef.current = 0;
          const leadS = catchUpLeadS(networkSegmentMsRef.current ?? recentSegmentMs());
          const end = v.seekable.length ? v.seekable.end(v.seekable.length - 1) : Infinity;
          const frags = hlsRef.current ? levelFragments(hlsRef.current) : null;
          const limitS = Math.min(end - 1, roomS + MAX_WAIT_FOR_ROOM_S - 5);
          // Far enough for what it lands in to come first — lib/roomWait landingBySize.
          const bySize = landingBySizeOf(roomS + leadS, roomS, sizedSegments(frags), landingSpeed(), limitS);
          const landS = landingFor(bySize.atS, keyframeGroups(frags), limitS, bySize.checked);
          logEvent("Sync", "catching up: behind the room, going past it to wait there", {
            offS: Number(offS.toFixed(2)), leadS, toS: Number(landS.toFixed(2)), ...snapshot(v),
          });
          v.currentTime = landS;
          waitForRoom(v, roomS, "catching up: gone past the room");
        } else if (offS >= HOST_CATCH_UP_STEP_S) {
          hostCatchUpActedAtRef.current = Date.now();
          waitForRoom(v, roomS, "catching up: ahead of the room");
        }
      }
      return;
    }
    if (!sync.playing) {
      // Paused on purpose: the pause itself told the room, waiting included.
      noteHostRanDry(false);
      hostHeldRef.current = false;
      hostToldWaitingRef.current = false;
      return;
    }
    if (sync.hostWaiting) {
      if (!v.paused) {
        logEvent("Sync", "holding for the room", snapshot(v));
        v.pause();
      }
      noteHostRanDry(false);
      hostHeldRef.current = true;
      // Not ready while the stream is being rebuilt: what the element holds
      // is the stream being left, at the place being left.
      const rebuilding = restartTimerRef.current !== null || isRestartPending();
      const r = rebuilding ? null : readyToGo(v);
      if (!rebuilding) noteReadiness(r);
      // After a skip to somewhere it had the picture (SyncState.heldSkipWait)
      // as after any other: the few seconds readyToGo asks for in the browser,
      // not the picture alone with the rest in the loader's memory. Gone on
      // with 0.87 s in the browser, the host stopped 0.43 s for the loader's
      // next hand-over and the viewer went on 0.54 s ahead of it (harness
      // "Host's rewind very slow to show", 16 December).
      reportHostPicture(!r?.ready);
      return;
    }
    if (hostHeldRef.current) {
      // Run dry, and the word that the room waits not back yet: it runs only
      // as last heard.
      if (hostToldWaitingRef.current && Date.now() - hostRanDryAtRef.current < HOST_WORD_BACK_MS) return;
      // Not the stream a skip is about to replace: what it would play is from
      // before the skip, and its `playing` let go of the bar's hold on where
      // the skip goes. On 28 October, Deadpool on the Plex engine played on
      // from 3:35 for a moment after a skip to 1:00:20, and the bar then sat
      // at 0:00 for the four seconds the new stream took. The new one plays
      // when the room runs again, on the next tick after its manifest.
      if (restartTimerRef.current !== null || isRestartPending()) return;
      // A skip into what it holds, its picture there still to come: the room
      // hasn't been told yet, and its start is dated once it has.
      if (datedSkipRef.current) return;
      // A start dated for everybody watching to hear of it first (services/
      // sync.ts hostStartsAt), further off than this player's own way: then,
      // not as it is heard — the room's clock runs from then.
      const startsInS = roomStartsInS(sync);
      if (startsInS > HOST_START_EARLY_S) {
        if (hostStartTimerRef.current === null) {
          hostStartTimerRef.current = setTimeout(() => {
            hostStartTimerRef.current = null;
            if (isHostRef.current) steerHostRef.current(false, 0);
          }, startsInS * 1000);
        }
        return;
      }
      noteHostRanDry(false);
      hostHeldRef.current = false;
      rebuildHoldRef.current = null;
      if (v.paused) {
        logEvent("Sync", "the room runs, playing", snapshot(v));
        v.play().catch(() => {});
      }
      return;
    }
    if (pictureMoving(v)) reportHostPicture(false);
    else if (starved && starvedMs >= (ranOutOfHeavy(v) ? 0 : HOST_WAIT_AFTER_MS)) {
      /**
       * Run dry within a minute of catching up with a room it took over — a
       * device switch, a pop-out, a handover: it catches up again, the room
       * playing on by its clock, rather than the room waiting for it. Not a
       * seek of its own, which the room goes with, nor once the room waits.
       */
      const caughtUpAt = hostCaughtUpAtRef.current;
      if (caughtUpAt && Date.now() - caughtUpAt < HOST_CATCH_UP_MAX_MS && !v.seeking && !skipWaitRef.current &&
          !hostToldWaitingRef.current && restartTimerRef.current === null && !isRestartPending() &&
          sync.ratingKey === itemRef.current.ratingKey) {
        hostCaughtUpAtRef.current = 0;
        hostCatchUpRef.current = true;
        hostCatchUpSinceRef.current = Date.now();
        hostCatchUpActedAtRef.current = 0;
        hostCatchUpBehindSinceRef.current = 0;
        hostCatchUpShortSaidRef.current = false;
        logEvent("Sync", "ran dry soon after catching up with the room: catching up again, the room playing on", {
          sinceCaughtUpMs: Date.now() - caughtUpAt,
          roomPosS: Number(roomPositionNow(sync, Infinity).toFixed(2)),
          ...snapshot(v),
        });
        return;
      }
      if (hostToldWaitingRef.current) return;
      reportHostPicture(true);
      /**
       * Still from this moment, not from when the room says it back. On 22
       * December, Dune in 4K, the next piece came in between in three stops
       * of eight: the browser went on by itself with 1.2 to 1.7 s in hand,
       * this said the picture was ready, the hold said it was not, and the
       * answers crossed: it played for under a tenth of a second, twice,
       * before it stood still. Nothing is lost by it, since nothing was
       * playing, and it goes on once there is enough to (readyToGo).
       */
      if (sync.connected) {
        hostRanDryAtRef.current = Date.now();
        // One held at once is still a stop, for how much to have in hand
        // before going on (readyToGo): paused, the poll doesn't see it.
        if (Date.now() - (stopsRef.current.at(-1) ?? 0) > 1_000 && ranOutOfHeavy(v)) stopsRef.current.push(Date.now());
        noteHostRanDry(true);
        hostHeldRef.current = true;
        v.pause();
      }
    }
  }, [reportHostPicture, enoughHeldAt, downloadedAheadS, readyToGo, noteReadiness, waitForRoom, stopWaitingForRoom, isRestartPending, noteHostRanDry, ranOutOfHeavy]);
  steerHostRef.current = steerHost;
  useEffect(() => () => {
    if (hostStartTimerRef.current !== null) clearTimeout(hostStartTimerRef.current);
  }, []);

  /**
   * Everyone but the host, while the room waits for the host's picture: be
   * where the room will start from. A player well behind it goes there first —
   * the room starts from there, and starting from further back would only mean
   * catching up the moment it did — and a stream this player hasn't shown
   * anything of yet starts exactly where the room does, a little before as
   * well as after: the host may start a copy on its keyframe, a few seconds
   * before the point it was started from (see the start-gap check), and
   * nothing of it has been seen here to be seen twice. Not for a player waiting
   * ahead of the room on purpose, which has seen it — in the stream before
   * this one.
   */
  const placeForRoomStart = useCallback(() => {
    const v = videoRef.current;
    const sync = syncStateRef.current;
    if (!v || !sync?.playing || !sync.hostWaiting) return;
    if (sync.ratingKey !== itemRef.current.ratingKey || !sessionIdRef.current) return;
    // Not before the seek this wait is for has been acted on: the word that
    // the room waits and the seek itself come together, and this ran first.
    if (sync.seekSeq !== appliedSeekSeqRef.current) return;
    if (v.readyState < HTMLMediaElement.HAVE_METADATA || v.seeking || !(sync.position > 0)) return;
    const behindS = sync.position - v.currentTime;
    const startsHere = !streamShownRef.current && !roomWaitRef.current && !keepsLeadOverRoom(sync) &&
      behindS < -0.3 && behindS >= -MAX_START_BACK_S - 0.5;
    if (behindS <= GATHER_BEHIND_TOLERANCE_S && !startsHere) return;
    logEvent("Sync", "going to where the room starts from", {
      fromS: Number(v.currentTime.toFixed(2)),
      toS: Number(sync.position.toFixed(2)),
    });
    resetPlaybackRate(v);
    v.currentTime = sync.position;
  }, []);

  /**
   * Where a follower behind the room goes to wait for it: a little past it — as
   * far as the part it lands in needs to come in before the room gets there
   * (lib/roomWait landingBySize) — or null when the stream hasn't been made
   * that far yet. Landed on the room's own place, it played the half second
   * it had and stopped: a viewer that joined May at 3:03 on 12 October was
   * jumped nine seconds into a segment it hadn't got, stopped for six, and was
   * jumped again — three stops in twenty seconds.
   */
  /** This device's last few seeks to picture it had, ms — see seekLeadS. Read once. */
  const seeksMsRef = useRef<number[] | null>(null);
  const seeksMs = useCallback((): number[] => (seeksMsRef.current ??= recentSeeksMs()), []);
  /** The same with how far into their keyframe groups they went — see decodeCostPerS. Read once. */
  const seekCostsRef = useRef<TimedSeek[] | null>(null);
  const seekCosts = useCallback((): TimedSeek[] => (seekCostsRef.current ??= recentSeekCosts()), []);
  /**
   * The seek to picture held here under way, if any: where to, since when,
   * how far into its segment (seekTimed), and whether it is timed — only one
   * into the browser's own buffer, where the decoder is all it waits on (lib/
   * roomWait TimedSeek).
   */
  const heldSeekRef = useRef<{ t: number; at: number; fromKeyS: number | null; untimed?: boolean } | null>(null);
  /**
   * How far past the room a follower joining it lands, to wait there while
   * what it lands in comes: as far as its segments have been taking to come
   * in, here or on the page before (catchUpLeadS). With nothing known of its
   * connection — somebody joining for the first time in a while — on the
   * room's own place, and its first picture decides (the settle on it): in
   * step if what came in holds where the room has got to by then, else past
   * the room to wait while that comes, by how fast its first segments came.
   * On 28 October a viewer joining with nothing known landed by the old guess,
   * 6 s past the room (7.5 at the next segment), had its picture 1.7 s later,
   * its segments coming at 15.6 Mbps, and sat 7.3 s on "Catching up to host"
   * for nothing. A host catching up goes by the guess as before.
   */
  const joinLeadS = useCallback((): number => {
    const ms = networkSegmentMsRef.current ?? recentSegmentMs();
    if (isHostRef.current) return catchUpLeadS(ms);
    // A first go: no further than FIRST_GO_MAX_LEAD_S (lib/roomWait), however
    // slow the page before's last segment was.
    return ms === null ? 0 : Math.min(catchUpLeadS(ms), FIRST_GO_MAX_LEAD_S);
  }, []);
  /** Where past the room to land. A `firstGo` — the picture just in, after a
   *  join or a skip — no further than FIRST_GO_MAX_LEAD_S (lib/roomWait). */
  const landPastRoom = useCallback((video: HTMLVideoElement, roomS: number, again = false, firstGo = false): number | null => {
    const fresh = firstGo && !again;
    const leadS = Math.min(catchUpLeadS(networkSegmentMsRef.current ?? recentSegmentMs()), fresh ? FIRST_GO_MAX_LEAD_S : Infinity);
    const end = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : NaN;
    if (!Number.isFinite(end) || roomS + leadS >= end - 1) return null;
    const frags = hlsRef.current ? levelFragments(hlsRef.current) : null;
    const allS = Math.min(end - 1, roomS + MAX_WAIT_FOR_ROOM_S - 5);
    const limitS = fresh ? firstGoLimitS(allS, roomS) : allS;
    const sized = sizedSegments(frags);
    const speed = landingSpeed(again);
    const bySize = landingBySizeOf(roomS + leadS, roomS, sized, speed, limitS, fresh);
    // A second go no further than SECOND_GO_MAX_LEAD_S past the room (lib/roomWait).
    return again
      ? landingFor(secondGoLanding(bySize.atS, roomS, sized, speed), keyframeGroups(frags), limitS)
      : landingFor(bySize.atS, keyframeGroups(frags), limitS, bySize.checked);
  }, [landingSpeed]);

  /**
   * Everyone but the host: one move forward, to where the room is now.
   *
   * The room waits for the host's picture alone (SyncState.hostWaiting), never
   * for one viewer's: it plays on, and a viewer whose picture stopped, or whose
   * stream came in after the room had started, catches up with it. It used to
   * make everybody wait instead — on 16 October one viewer's picture stuck
   * three seconds into every episode, with ten seconds in hand, and the whole
   * room stopped for two seconds each time.
   *
   * Where the room is, if that is held here, at once — or where it will be
   * when the seek there is done, waiting there for it (seekLeadS) — and a
   * picture stuck with the buffer in front of it gets going again for the
   * seek, so one in step with the room, or ahead of it, takes the least step
   * that does that. Not held, a little past it, to wait there while that part
   * comes (landPastRoom). Forward only, so nothing is shown twice, and once,
   * so nothing stutters. Whether it moved. `heldOnly`: only where it is held —
   * a moment behind with nothing much in hand plays on rather than going
   * seconds past the room to wait.
   */
  const catchUpWithRoom = useCallback((why: string, again = false, firstGo = false, heldOnly = false): boolean => {
    const v = videoRef.current;
    const sync = syncStateRef.current;
    if (!v || isHostRef.current || !sync?.playing || sync.hostWaiting || !sync.connected) return false;
    if (sync.ratingKey !== itemRef.current.ratingKey || !sessionIdRef.current || roomWaitRef.current) return false;
    const roomS = roomPositionNow(sync);
    const hereS = v.currentTime;
    if (!(roomS > 0)) return false;
    /**
     * Enough of it held to start on, not a sliver: gone to the half second
     * left of a first segment, a joiner played it, stopped, and went past the
     * room after all (the "Viewer's picture after the room starts" check). Or
     * less than a start asks for, that lasts until the rest comes in at the
     * speed things come in at (lib/roomWait playsOnFromHeld). The speed read
     * once, and only if the first doesn't do.
     */
    let speed: number | null | undefined;
    const heldEnough = (t: number): boolean => {
      if (enoughHeldAt(v, t)) return true;
      if (!hlsRef.current) return false;
      const ranges = [...bufferedRanges(v.buffered), ...heldRanges(engineHeldRef.current)];
      const heldS = coveredAheadS(t, ranges);
      if (!(heldS > 0)) return false;
      if (speed === undefined) speed = landingSpeed(again);
      return playsOnFromHeld(t, t + heldS, sizedSegments(levelFragments(hlsRef.current)), speed);
    };
    /**
     * A moment behind (under LATE_START_S), with a second or more of picture
     * held from where the room is: there, inside what is held. Played on from
     * here instead it would reach the end of what it holds as soon, so the
     * step costs nothing a wait would spare; gone past the room instead, it
     * waited there for seconds. On 11 December a viewer's landing came in
     * 0.17 s after the room got there, 2.2 s held past it, and went 10.5 s past
     * the room to wait 8 s with its picture in (harness "Viewer's picture
     * after the room skips on").
     */
    const heldRangesNow = [...bufferedRanges(v.buffered), ...heldRanges(engineHeldRef.current)];
    const momentBehind = roomS > hereS && roomS - hereS < LATE_START_S && coveredAheadS(roomS, heldRangesNow) >= 1;
    const holds = (t: number): boolean => heldEnough(t) || (momentBehind && coveredAheadS(t, heldRangesNow) >= 1);
    if (holds(roomS) || (roomS <= hereS && bufferAheadSeconds(v) >= 1)) {
      const behind = roomS > hereS;
      // A device that decodes slowly lands on a keyframe (keyframeLanding);
      // the seek it is still on counts, as the catch-up after it gives it up.
      const under = heldSeekRef.current;
      const inFlightMs = v.seeking && under && !under.untimed ? performance.now() - under.at : 0;
      const groups = hlsRef.current ? keyframeGroups(levelFragments(hlsRef.current)) : null;
      // Where its decode gets it before the room, by how fast this device
      // decodes and how far into its keyframe group the place is — the seek
      // still under way counted in (lib/roomWait aimedCatchUp). One move: by
      // how long its last seek took instead, on 16 December in Discord, a
      // viewer aimed at a place deeper in the group than that seek went, came
      // in behind again, and moved again, two and three times after a skip.
      // Nothing known of its decoder yet: as before.
      const costs = inFlightMs > 0 && under ? [...seekCosts(), { ms: inFlightMs, fromKeyS: under.fromKeyS }] : seekCosts();
      const costPerS = behind ? decodeCostPerS(costs) : null;
      const aimed = costPerS !== null ? aimedCatchUp(roomS, groups, costPerS) : null;
      const byDecode = aimed !== null && holds(aimed.atS) ? aimed : null;
      const keyS = !byDecode && behind && groups && seeksSlow(seeksMs(), inFlightMs) ? keyframeLanding(roomS, groups) : null;
      const onKey = byDecode ? byDecode.onKey : keyS !== null && holds(keyS);
      const leadS = behind && !byDecode && !onKey ? seekLeadS(seeksMs()) : 0;
      const toS = byDecode ? byDecode.atS : onKey && keyS !== null ? keyS : leadS > 0 && holds(roomS + leadS) ? roomS + leadS : Math.max(roomS, hereS + 0.001);
      logEvent("Sync", byDecode
        ? byDecode.onKey ? "catching up with the room, onto the next keyframe past it, sooner than its decode gets past the room"
          : "catching up with the room, just past where it is, as far as its decode takes"
        : onKey ? "catching up with the room, onto the next keyframe past it, its seeks being slow" : "catching up with the room, where it is", {
        why,
        fromS: Number(hereS.toFixed(2)),
        toS: Number(toS.toFixed(2)),
        ...(toS > roomS ? { roomS: Number(roomS.toFixed(2)) } : {}),
        ...(byDecode && costPerS !== null ? { decodeSPerFilmS: Number(costPerS.toFixed(3)), ...(inFlightMs ? { seekUnderWayMs: Math.round(inFlightMs) } : {}) }
          : onKey ? { seeksMs: seeksMs().join("/"), ...(inFlightMs ? { seekUnderWayMs: Math.round(inFlightMs) } : {}) }
          : toS > roomS ? { seekLeadS: Number(leadS.toFixed(2)) } : {}),
        ...snapshot(v),
      });
      resetPlaybackRate(v);
      v.currentTime = toS;
      if (toS - roomS > SYNC_TOLERANCE_S) {
        waitForRoom(v, roomS, onKey ? "caught up on the next keyframe past the room" : "caught up where the room will be when the seek is done");
      }
      return true;
    }
    if (roomS <= hereS || heldOnly) return false;
    const landS = landPastRoom(v, roomS, again, firstGo);
    if (landS !== null) {
      logEvent("Sync", "catching up with the room, going past it to wait there", {
        why,
        fromS: Number(hereS.toFixed(2)),
        roomS: Number(roomS.toFixed(2)),
        toS: Number(landS.toFixed(2)),
        ...snapshot(v),
      });
      resetPlaybackRate(v);
      v.currentTime = landS;
      waitForRoom(v, roomS, "caught up past the room");
      return true;
    }
    // The room is at the edge of what has been made of this stream: there,
    // and the picture comes as it is made. A stream this player drives is
    // restarted there, since nothing past its edge exists to seek into.
    logEvent("Sync", "catching up with the room, at the edge of the stream", {
      why,
      fromS: Number(hereS.toFixed(2)),
      toS: Number(roomS.toFixed(2)),
      ...snapshot(v),
    });
    resetPlaybackRate(v);
    if (ownsSessionRef.current) handleHostSeekRef.current(roomS, false);
    else v.currentTime = roomS;
    return true;
  }, [enoughHeldAt, landPastRoom, landingSpeed, waitForRoom, seeksMs, seekCosts]);
  catchUpWithRoomRef.current = (why: string) => catchUpWithRoom(why, false, false, true);
  const catchUpLatestRef = useRef(catchUpWithRoom);
  catchUpLatestRef.current = catchUpWithRoom;

  /**
   * A picture in after a skip, behind the room by a moment (under
   * LATE_START_S), with less than a second held where the room is: held on
   * its frame, unseen, the loading screen up, until it holds enough there to
   * step to it inside what it has — or, the room by then a second or more on,
   * to go past it to wait as any catch-up that far does — then on with the
   * room, in one move. Played on from where it was instead, it stayed 0.54 s
   * behind the room for the next 17 s, the nudge playing only while the film
   * is quiet (harness "Viewers far away", 16 December: the far viewer's
   * picture in 0.53 s after the room ran on from the host's skip, 0.55 s held
   * past it). The room doesn't wait for it: only its own picture does.
   */
  const holdForStep = useCallback((video: HTMLVideoElement, why: string, seq: number) => {
    if (stepHoldRef.current) clearTimeout(stepHoldRef.current.timer);
    const since = Date.now();
    logEvent("Sync", "holding its picture till it can step to the room inside what it holds", {
      why,
      ...snapshot(video),
    });
    const tick = () => {
      stepHoldRef.current = null;
      const v = videoRef.current;
      const sync = syncStateRef.current;
      // Anything else since — a skip, a pause, the room waiting, a wait of its
      // own, or its picture played — has it from here.
      if (!v || v !== video || !sync || sync.seekSeq !== seq || !sync.playing || sync.hostWaiting ||
          roomWaitRef.current || !v.paused || isHostRef.current) return;
      const behindS = roomPositionNow(sync) - v.currentTime;
      if (catchUpLatestRef.current(why, !!caughtUpAtRef.current, true, behindS < LATE_START_S)) {
        landingMovedRef.current = { seq, at: Date.now() };
        caughtUpAtRef.current = Date.now();
        logEvent("Sync", "stepped to the room after holding its picture", {
          heldMs: Date.now() - since,
          behindS: Number(behindS.toFixed(2)),
        });
        if (!roomWaitRef.current && v.paused) v.play().catch(() => {});
        return;
      }
      if (Date.now() - since >= STEP_HOLD_MAX_MS) {
        logEvent("Sync", "held its picture as long as it waits for a step: on from where it is", {
          heldMs: Date.now() - since,
          behindS: Number(behindS.toFixed(2)),
          ...snapshot(v),
        });
        setBuffering(false);
        v.play().catch(() => {});
        return;
      }
      stepHoldRef.current = { timer: setTimeout(tick, STEP_HOLD_TICK_MS), seq };
    };
    stepHoldRef.current = { timer: setTimeout(tick, STEP_HOLD_TICK_MS), seq };
  }, []);
  useEffect(() => () => {
    if (stepHoldRef.current) clearTimeout(stepHoldRef.current.timer);
  }, []);

  /**
   * A viewer's picture in after a skip the room went straight on from, the
   * host's word on where its own picture is still to come
   * (SyncState.hostMovedSinceSkip): the room's clock runs from the skip, the
   * host's picture a moment later, so where the room is isn't known yet. Held
   * on its first frame till the word comes, or HOST_WORD_WAIT_MS on without
   * it, then one move: behind the room by its tolerance, to it
   * (catchUpWithRoom), before anything of the new place has moved; else on
   * with the room, as it gets there if it is ahead (startWithRoom). Played on
   * instead, a viewer whose picture came in before the host's had to stop
   * again for it once the word came; one that went by the clock went 0.38 s
   * on and stopped 0.28 s three seconds later (12 December, in Discord).
   */
  const hostWordWaitRef = useRef<{ at: number; seekSeq: number; why: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** The skip (seekSeq) a picture was last held for: once a skip, as the move after it puts this picture somewhere new again. */
  const hostWordHeldSeqRef = useRef(-1);
  const judgeOnHostWord = useCallback((how: string) => {
    const wait = hostWordWaitRef.current;
    if (!wait) return;
    hostWordWaitRef.current = null;
    clearTimeout(wait.timer);
    const video = videoRef.current;
    const sync = syncStateRef.current;
    // Moved on meanwhile — another skip, the room standing for the host or
    // paused, another title: what comes of that starts it.
    if (!video || !sync || isHostRef.current || sync.seekSeq !== wait.seekSeq || !sync.playing || sync.hostWaiting ||
        sync.ratingKey !== itemRef.current.ratingKey || roomWaitRef.current) return;
    const behindS = roomPositionNow(sync) - video.currentTime;
    logEvent("Sync", "judged against the room on the host's word", {
      how,
      waitedMs: Date.now() - wait.at,
      behindS: Number(behindS.toFixed(2)),
      ...(video.paused ? {} : { playing: true }),
    });
    if (behindS > SYNC_TOLERANCE_S && catchUpWithRoom(wait.why, !!caughtUpAtRef.current, true, behindS < LATE_START_S)) {
      caughtUpAtRef.current = Date.now();
      // Where the room is, with nothing to wait for there: on with it.
      if (!roomWaitRef.current && video.paused) playForRoom(video, wait.why);
      return;
    }
    if (video.paused) {
      startWithRoom(video, -behindS, HARD_SYNC_DRIFT_S, "its picture in before the host's word, on with the room");
    } else if (-behindS > SYNC_TOLERANCE_S && -behindS <= HARD_SYNC_DRIFT_S) {
      resetPlaybackRate(video);
      video.pause();
      startWithRoom(video, -behindS, HARD_SYNC_DRIFT_S, "ahead of the room by the host's word");
    }
  }, [catchUpWithRoom, startWithRoom]);
  const judgeOnHostWordRef = useRef(judgeOnHostWord);
  judgeOnHostWordRef.current = judgeOnHostWord;
  useEffect(() => {
    if (syncState?.hostMovedSinceSkip) judgeOnHostWord("the host's word came");
  }, [syncState?.hostMovedSinceSkip, judgeOnHostWord]);
  useEffect(() => () => {
    if (hostWordWaitRef.current) clearTimeout(hostWordWaitRef.current.timer);
    hostWordWaitRef.current = null;
  }, []);

  /**
   * Everyone but the host: a picture that stops while the room plays on
   * catches up with it (catchUpWithRoom) — stuck with the picture in front of
   * it after STUCK_CATCH_UP_AFTER_MS, waiting on the network after
   * STARVED_CATCH_UP_AFTER_MS. Once a stop, unless the room goes past where it
   * went before the picture there comes (CATCH_UP_AGAIN_MS). Not before its
   * stream has shown anything, which is its start (see onPlaying), nor while a
   * seek of anybody else's is on its way.
   */
  const caughtUpAtRef = useRef(0);
  /** The skip (seekSeq) a picture that came in behind the room was last moved for, and when — once a skip (onPlaying). */
  const landingMovedRef = useRef<{ seq: number; at: number } | null>(null);
  /** Heartbeats in a row that found this viewer a little apart from the room, and on which side (lib/softSync apartBeats). */
  const apartBeatsRef = useRef(0);
  /** The skip (seekSeq) that step was for: a new place gets its own (the heartbeat effect). */
  const behindStepSeqRef = useRef(-1);
  /** A picture in behind the room after a skip, held unseen till it can step there (onPlaying, holdForStep). */
  const stepHoldRef = useRef<{ timer: ReturnType<typeof setTimeout>; seq: number } | null>(null);
  const catchUpAfterStop = useCallback((starved: boolean, starvedMs: number) => {
    const v = videoRef.current;
    if (!v) return;
    if (pictureMoving(v)) {
      caughtUpAtRef.current = 0;
      return;
    }
    if (!starved || !streamShownRef.current) return;
    if (caughtUpAtRef.current) {
      const sync = syncStateRef.current;
      if (!sync || Date.now() - caughtUpAtRef.current < CATCH_UP_AGAIN_MS ||
          roomPositionNow(sync) - v.currentTime <= LATE_START_S) return;
    } else if (v.seeking) return;
    const stuck = bufferAheadSeconds(v) >= 1;
    if (starvedMs < (stuck ? STUCK_CATCH_UP_AFTER_MS : STARVED_CATCH_UP_AFTER_MS)) return;
    const why = caughtUpAtRef.current ? "the room went past where it caught up to before its picture came"
      : stuck ? "its picture stuck with the buffer ahead" : "its picture stopped for want of data";
    if (catchUpWithRoom(why, !!caughtUpAtRef.current, stopIsFirstGo(!!caughtUpAtRef.current, streamShownAtMsRef.current, Date.now()))) {
      caughtUpAtRef.current = Date.now();
      // Any wait now is this one's (catchUpWithRoom makes none while one is on).
      if (!stuck && roomWaitRef.current) roomWaitRef.current.forData = true;
    }
  }, [catchUpWithRoom]);

  /**
   * The loading screen whenever the picture should be moving and isn't.
   *
   * The element's `waiting` event raises it, but a stream that never gets
   * going sends one `waiting` at the very start and nothing after — so once
   * anything else took the screen down, a player could sit on black with no
   * sign it was doing anything. Checked here as well: playing, not ended, and
   * without the data to go on, for more than a moment. And while it holds for
   * the room, which from the chair is the same thing.
   *
   * Holding is also where the room is told about the host's picture
   * (steerHost), and where everybody else is placed for the room's start
   * (placeForRoomStart) or catches up with a room gone on (catchUpAfterStop).
   */
  const [roomHolding, setRoomHolding] = useState(false);
  useEffect(() => {
    let starvingSince = 0;
    let stopCounted = false;
    let seekingSince = 0;
    let holdingSince = 0;
    let heldStuckSince = 0;
    let heldNudges = 0;
    let seekInFrontSince = 0;
    let seekInFrontSteps = 0;
    // The seek count the picture was last seen moving at, -1 if it wasn't.
    let movingAtSeeks = -1;
    const id = window.setInterval(() => {
      const v = videoRef.current;
      const sync = syncStateRef.current;
      if (!v?.seeking) seekingSince = 0;
      else if (!seekingSince) seekingSince = Date.now();
      // Not a seek inside the buffer: the last frame stays up while it lands,
      // and a skip of ten seconds put the loading screen over it for half a
      // second — see seekingInBuffer.
      const starved = !!v && !v.paused && !v.ended && v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA &&
        !(v && seekingInBuffer(v, seekingSince, (t) => pictureHeldAt(v, t)));
      if (!starved) starvingSince = 0;
      else if (!starvingSince) starvingSince = Date.now();
      const starvedMs = starvingSince ? Date.now() - starvingSince : 0;
      // The room running on while this player has nothing to show: whatever
      // comes in next is late (newPlaceRef). And a picture moving again has
      // been seen where it is.
      if (starved && !isHostRef.current && sync?.playing && !sync.hostWaiting) wentOnWithoutRef.current = true;
      // Moving on this tick and the one before, with no seek between: not
      // the moment between a seek's `seeked` and its `playing`, when the
      // picture already counts as moving and onPlaying has still to judge
      // it. Cleared there, a viewer's landing after the host's rewind was
      // judged as one already watched (4 s, not 0.15), played on 0.41 s
      // ahead of the host and then stopped for the room (harness "Clocks set
      // while playing", 16 December).
      // A seek the room waited for the host through, into what the loader
      // held, waited on its download: on 16 December a viewer's landing
      // after the host's skip waited 5.1 s so, was taken for a slow decoder,
      // and its next catch-up went to the keyframe 5.6 s past the room and
      // stood there (harness "Skip in a copy"). Only seeks into the browser's
      // own buffer are timed now (onSeeking), the room waiting or not.
      const seeks = seeksSeenRef.current;
      if (v && !v.seeking && !v.paused && pictureMoving(v)) {
        if (movingAtSeeks === seeks) newPlaceRef.current = false;
        movingAtSeeks = seeks;
      } else movingAtSeeks = -1;
      if (starved && starvedMs >= LOADING_SCREEN_AFTER_MS) setBuffering(true);
      // A skip is over once the picture moves where it went — see skipWaitRef.
      if (v && !v.seeking && pictureMoving(v)) skipWaitRef.current = false;
      // The meter's reading, for the speed things come in at — see readyToGo.
      const meter = downloadMeter();
      const readings = meterReadingsRef.current;
      const at = Date.now();
      readings.push([at, meter.bytes, meter.activeMs]);
      while (readings.length > 1 && at - readings[0][0] > 15_000) readings.shift();
      // A stop while playing, for want of data — not a skip's load, nor a
      // stream's first frames — asks for more in hand before going on again.
      const stopped = starved && starvedMs >= HOST_WAIT_AFTER_MS && !v!.seeking && streamShownRef.current && !skipWaitRef.current;
      if (!stopped) stopCounted = false;
      else if (!stopCounted) {
        stopCounted = true;
        stopsRef.current.push(at);
      }
      // Paused on purpose — the room is — with a picture in front of it:
      // whatever put the loading screen up, a skip's load or a rebuild, is
      // over, and no `playing` is coming to say so. A host who skipped and
      // paused before the new place was in sat on "Loading…" for good, and
      // everybody else on "Host is seeking…".
      if (v && v.paused && !v.seeking && v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !sync?.playing) {
        setBuffering(false);
      }

      // A host's own wait for the room too, catching up with it: in Firefox
      // on 18 October it was a paused picture with a play button for twenty
      // seconds (hostCatchUpRef).
      const holding = !!sync?.playing && !!sync.ratingKey && (sync.hostWaiting || !!roomWaitRef.current);
      if (!holding) holdingSince = 0;
      else if (!holdingSince) holdingSince = Date.now();
      // The room waiting for the host's picture after its skip to somewhere
      // it had it, this player's own picture there in hand: a while longer.
      const quietMs = sync?.heldSkipWait && sync.hostWaiting && v && pictureHeldAt(v, v.currentTime)
        ? HELD_SKIP_QUIET_MS : LOADING_SCREEN_AFTER_MS;
      setRoomHolding(holding && Date.now() - holdingSince >= quietMs);

      /**
       * Held, with the picture in front of it, and still not ready. The same
       * lost place as the stall the wedge watchdog steps on from — see
       * lib/bufferTrim — except that a held picture isn't playing, so nothing
       * else would notice, and the room would wait on it. A step on the spot
       * makes Chrome find its place again.
       */
      const heldStuck = holding && !!v && v.paused && !v.seeking &&
        v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && bufferAheadSeconds(v) >= 1;
      if (!heldStuck) { heldStuckSince = 0; if (!holding) heldNudges = 0; }
      else if (!heldStuckSince) heldStuckSince = Date.now();
      else if (Date.now() - heldStuckSince >= HELD_STUCK_NUDGE_MS && heldNudges < 3) {
        heldNudges++;
        heldStuckSince = 0;
        logWarn("Stall", "held picture lost its place with the buffer ahead, stepping it", {
          attempt: heldNudges,
          ...snapshot(v),
        });
        v!.currentTime = v!.currentTime + 0.001;
      }

      // A seek gone in front of a stream's first picture, its segment in: to
      // where the picture starts, a moment on — see lib/copyStart
      // pictureAfterSeek. Paused, held or playing alike; nothing else steps a
      // seek.
      const pictureAt = v && v.seeking && v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
        ? pictureAfterSeek(v.currentTime, bufferedRanges(v.buffered), hlsRef.current ? keyframeGroups(levelFragments(hlsRef.current)) : null, MAX_HOLE_JUMP_S)
        : null;
      if (pictureAt === null) { seekInFrontSince = 0; if (!v?.seeking) seekInFrontSteps = 0; }
      else if (!seekInFrontSince) seekInFrontSince = Date.now();
      else if (Date.now() - seekInFrontSince >= SEEK_IN_FRONT_STEP_MS && seekInFrontSteps < 3) {
        seekInFrontSteps++;
        seekInFrontSince = 0;
        logWarn("Stall", "seeking in front of the stream's first picture, its segment in: going to it", {
          attempt: seekInFrontSteps,
          toS: Number(pictureAt.toFixed(2)),
          gapS: Number((pictureAt - v!.currentTime).toFixed(2)),
          ...snapshot(v),
        });
        v!.currentTime = pictureAt + 0.05;
      }

      if (isHostRef.current) steerHost(starved, starvedMs);
      else {
        catchUpAfterStop(starved, starvedMs);
        placeForRoomStart();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [steerHost, placeForRoomStart, catchUpAfterStop, downloadMeter]);

  /**
   * Short of picture, or with plenty to spare while somebody else is: told to
   * the room, and acted on — see SHORT_OF_PICTURE_S and easingOffRef. Twice a
   * second, and the downloads in parts given what they may now have.
   */
  useEffect(() => {
    let handAt = 0;
    let handSaid = "";
    /**
     * The last segment of the unbroken run this player has whole from its
     * picture on: what another player sharing Discord's cache can
     * have from the cache there. Not the furthest it has — downloads run side
     * by side, the third of three in before the second, and one trailing up to
     * the third asked for the second as the bot was still sending it: a miss.
     */
    const handUpTo = (): number | null => {
      const h = hlsRef.current;
      const v = videoRef.current;
      if (!h || !v) return null;
      const frags = levelFragments(h) as Array<{ start: number; duration: number; sn?: number | string }> | null;
      const at = frags?.find((f) => v.currentTime >= f.start && v.currentTime < f.start + f.duration);
      if (!at || typeof at.sn !== "number") return null;
      let sn = at.sn;
      while (loadedSnsRef.current.has(sn)) sn++;
      return sn > at.sn ? sn - 1 : null;
    };
    const id = window.setInterval(() => {
      const v = videoRef.current;
      const sync = syncStateRef.current;
      const streaming = !!v && !!hlsRef.current && !!sessionIdRef.current && !!sync?.ratingKey &&
        sync.ratingKey === itemRef.current.ratingKey;
      const inHandS = streaming ? downloadedAheadS() : 0;
      // Near the end there is no more to have.
      const leftS = v && v.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(v.duration)
        ? v.duration - v.currentTime
        : Infinity;
      const host = isHostRef.current;
      const shortUnder = host ? HOST_SHORT_OF_PICTURE_S : SHORT_OF_PICTURE_S;
      const enoughFrom = host ? HOST_PICTURE_ENOUGH_S : PICTURE_ENOUGH_S;
      let short = shortToldRef.current;
      if (!streaming || inHandS >= Math.min(enoughFrom, leftS - 1)) short = false;
      else if (!short && inHandS < Math.min(shortUnder, leftS - 1)) short = true;
      if (short !== shortToldRef.current) {
        shortToldRef.current = short;
        syncActionsRef.current?.sendLoading(short);
        logEvent("Load", short ? "short of picture, the others ease off the bot for it" : "no longer short of picture, as far as the others know", {
          inHandS: Number(inHandS.toFixed(1)),
          ...(host ? { as: "host" } : {}),
        });
      }
      // The host short: the others give way to it from less.
      const forHost = !host && !!sync?.hostLoading;
      let ease = easingOffRef.current;
      let cap: number | null;
      const leastS = sync?.othersLeastS;
      if (leastS !== undefined) {
        // Level with the others, wherever they are (lib/evenShare).
        const even = streaming ? evenShare(inHandS, leastS, host, shortUnder, ease) : { capS: null, ease: false };
        cap = even.capS;
        ease = even.ease;
      } else {
        // A server that doesn't say how much the others have: by whether anybody is short, as before.
        const easeFrom = host ? HOST_EASE_OFF_FROM_S : forHost ? EASE_OFF_FOR_HOST_FROM_S : EASE_OFF_FROM_S;
        const easeUntil = host ? HOST_EASE_OFF_UNTIL_S : forHost ? EASE_OFF_FOR_HOST_UNTIL_S : EASE_OFF_UNTIL_S;
        if (!sync?.othersLoading || !streaming || inHandS < easeUntil) ease = false;
        else if (inHandS >= easeFrom) ease = true;
        cap = !streaming || !sync?.othersLoading ? null
          : host ? HOST_CAP_WHILE_OTHERS_SHORT_S : forHost ? CAP_WHILE_HOST_SHORT_S : CAP_WHILE_OTHERS_SHORT_S;
      }
      if (cap !== fetchCapRef.current) {
        const was = fetchCapRef.current;
        fetchCapRef.current = cap;
        segmentLoaderRef.current?.schedule();
        if (leastS !== undefined) {
          // Said as it begins and ends, and as it moves by five seconds or more: not every second.
          if ((cap === null) !== (was === null) || Math.abs((cap ?? 0) - (was ?? 0)) >= 5) {
            logEvent("Load", cap === null ? "everybody has plenty: fetching as far ahead as ever" : `level with the others: fetching no more than ${cap} s ahead`, {
              inHandS: Number(inHandS.toFixed(1)), leastS: leastS ?? "nobody else", ...(host ? { as: "host" } : {}),
            });
          }
        } else if (cap !== null || ease !== easingOffRef.current) {
          logEvent("Load", cap === null ? "nobody short any more: fetching as far ahead as ever" : `somebody short: fetching no more than ${cap} s ahead`, {
            inHandS: Number(inHandS.toFixed(1)), ...(forHost ? { for: "the host" } : {}),
          });
        }
      }
      if (ease !== easingOffRef.current) {
        easingOffRef.current = ease;
        applyDownloadsRef.current?.();
        logEvent("Load", ease
          ? leastS !== undefined ? "easing off the bot for a player with less in hand" : "easing off the bot for another player short of picture"
          : "back to downloading at full speed", {
          inHandS: Number(inHandS.toFixed(1)),
          ...(leastS !== undefined ? { leastS: leastS ?? "nobody else" } : forHost ? { for: "the host" } : {}),
        });
      }
      // Where its segments come from, how far it has them, and what Discord's
      // cache answered: for those who share it to trail it, or it them.
      const trail = sync?.trail && sync.trail.session === sessionIdRef.current ? sync.trail : null;
      const trailing = !!trail && inHandS >= (host ? HOST_TRAIL_WHILE_IN_HAND_S : TRAIL_WHILE_IN_HAND_S);
      if (trailing !== trailingRef.current) {
        trailingRef.current = trailing;
        segmentLoaderRef.current?.schedule();
        logEvent("Load", trailing
          ? "fetching after another player who shares Discord's cache"
          : "fetching for itself again", { inHandS: Number(inHandS.toFixed(1)), colo: edgeColo(), ...(trail ? { upTo: trail.upTo } : {}) });
      }
      const upTo = streaming ? handUpTo() : null;
      const said = JSON.stringify([edgeColo(), streaming ? sessionIdRef.current : null, upTo]);
      // Only of the stream it is on: the room counts them to it.
      const got = gotSegmentsRef.current.filter((g) => g.session === sessionIdRef.current);
      if (streaming && (said !== handSaid || got.length > 0 || Date.now() - handAt >= HAND_EVERY_MS)) {
        handSaid = said;
        handAt = Date.now();
        // With how much it has in hand, for the others' share (lib/evenShare):
        // everything to the end of the film, as much as anybody could want.
        const handS = inHandS >= leftS - 1 ? 999 : Number(inHandS.toFixed(1));
        const now = performance.now();
        gotSegmentsRef.current = [];
        syncActionsRef.current?.sendHand(edgeColo(), sessionIdRef.current, upTo, handS,
          got.map((g) => [g.sn, g.colo, Math.round(now - g.askedAt), Math.round(now - g.inAt), g.bytes, g.hitBytes]));
      }
      applyDownloadsRef.current?.();
      pumpSegmentParts();
    }, 500);
    return () => {
      window.clearInterval(id);
      // Gone from the player: nobody need ease off for it.
      if (shortToldRef.current) {
        shortToldRef.current = false;
        syncActionsRef.current?.sendLoading(false);
      }
    };
  }, [downloadedAheadS]);

  // The room starting or stopping is acted on as soon as it is heard, not on
  // the next tick of the poll above.
  useEffect(() => {
    if (isHostRef.current) steerHost(false, 0);
    else placeForRoomStart();
  }, [syncState?.playing, syncState?.hostWaiting, syncState?.gatherSeq, isHost, steerHost, placeForRoomStart]);

  /**
   * Whether there is a picture at all. No picture is reason enough for the
   * loading screen, playing or not: a follower holding before its first frame,
   * or landing on a paused room, used to sit on plain black with nothing to
   * say it was doing anything.
   */
  const [noPicture, setNoPicture] = useState(true);
  /** Whether a viewer's own cushion was last judged while the room waited for the host — see forHost below. */
  const ownCushionSaidRef = useRef(false);
  /** Stopped with the room for its host, and short of data itself — see the loading text. */
  const heldShortRef = useRef(false);
  const [loadingText, setLoadingText] = useState(() => loadingTitle(false));
  /** Whether loadingText is a wait for the room, which a switch's words don't hide (loadingScreenSays). */
  const [loadingForRoom, setLoadingForRoom] = useState(false);
  /** Whether this player's own picture is in, enough to go on, and the room waits for the host's: "Waiting for host…" (seekFlash). */
  const [waitingOnHost, setWaitingOnHost] = useState(false);
  /**
   * Another title: nothing of it shown, and "Loading…" from its first frame.
   * The text is worked out every quarter second, and while a title plays it
   * stands at "Buffering…" (a picture shown); the loading screen went up for
   * the next title as the host started it, and for up to a quarter second
   * the viewer read "Buffering…" (harness "Messages", 16 December). Before
   * the frame is drawn, not after it.
   */
  useLayoutEffect(() => {
    pictureShownRef.current = false;
    setLoadingText(loadingTitle(false));
  }, [item.ratingKey]);
  useEffect(() => {
    let seekingSince = 0;
    // Whether the wait's count is up (see below).
    let counting = false;
    // Since when the picture has played away from the bar's held target (atHeldTarget).
    let heldElsewhereSince = 0;
    const id = window.setInterval(() => {
      const v = videoRef.current;
      if (!v?.seeking) seekingSince = 0;
      else if (!seekingSince) seekingSince = Date.now();
      // A seek inside the buffer leaves the last frame up — see seekingInBuffer.
      if (!v || !seekingInBuffer(v, seekingSince, (t) => pictureHeldAt(v, t))) {
        setNoPicture(!v || v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA);
      }
      // This stream's start: its picture in and the loading screen down —
      // playing, or still with a room that is paused — and, once they are
      // over, how its first seconds went (startRef).
      const start = startRef.current;
      if (start && v) {
        const now = Date.now();
        if (start.tookMs === null && !loadingUpRef.current && v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
            (!v.paused || !syncStateRef.current?.playing)) {
          start.tookMs = now - start.builtAt;
          start.playingAt = now;
          logEvent("Sync", v.paused ? "ready to play, the loading screen down, the room paused" : "playing, the loading screen down", {
            tookS: Number((start.tookMs / 1000).toFixed(1)),
            posS: Number(v.currentTime.toFixed(2)),
            session: sessionIdRef.current?.substring(0, 8),
          });
        } else if (start.playingAt && !start.told && now - start.playingAt >= START_WATCH_S * 1000) {
          start.told = true;
          const stoppedMs = start.stoppedMs + (start.stopSince ? now - start.stopSince : 0);
          logEvent("Sync", start.stops ? `stopped in its first ${START_WATCH_S} s` : `no stops in its first ${START_WATCH_S} s`, {
            stops: start.stops,
            stoppedS: Number((stoppedMs / 1000).toFixed(1)),
            startS: Number(((start.tookMs ?? 0) / 1000).toFixed(1)),
          });
        }
      }
      // Waiting ahead of a room that plays on: how long until it gets here.
      // Not from a joiner's first guess, which its segments then move: on 21
      // October a joiner read 16 s for a moment, then 6.
      const sync = syncStateRef.current;
      const wait = roomWaitRef.current;
      const leftS = wait && (!wait.guess || (v?.readyState ?? 0) >= HTMLMediaElement.HAVE_CURRENT_DATA) &&
        sync?.playing && sync.ratingKey && !sync.hostWaiting
        ? wait.atS - roomPositionNow(sync, isHostRef.current ? Infinity : undefined)
        : null;
      // Paused, fetching what it jumped over: how much of it is in.
      const fill = !sync?.playing && !isHostRef.current ? backfillRef.current : null;
      // Never back down, whatever a segment's arithmetic says meanwhile.
      if (fill) fill.shown = Math.max(fill.shown, backfillShare(fill));
      // Everybody but the host, its own picture in and enough of it in hand
      // to go on by the host's own rule (readyToGo), while the room waits for
      // the host's: the wait is the host's, not this player's. Short of that
      // itself, it says it is loading (loadingTitle): on 15 December viewers
      // read "Waiting for host…" at starts with a few seconds in hand, when
      // they would have stopped again had the room run.
      const hostsWait = !isHostRef.current && !!sync?.playing && !!sync.ratingKey && !!sync.hostWaiting &&
        !!v && !v.seeking && v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
      const ownReady = hostsWait ? readyToGo(v) : null;
      const forHost = hostsWait && !!ownReady?.ready;
      // Stopped for the host, and short itself: its own connection's doing as
      // much, which "Buffering a lot?" counts (lib/bufferingOffer).
      heldShortRef.current = !isHostRef.current && !!sync?.playing && !!sync.ratingKey && !!sync.hostWaiting && !!v && !v.seeking &&
        shortWhileHeld({ picture: hostsWait, ready: !!ownReady?.ready, bufferAheadS: bufferAheadSeconds(v), ended: v.ended });
      if (hostsWait) noteReadiness(ownReady);
      else if (ownCushionSaidRef.current) noteReadiness(null);
      ownCushionSaidRef.current = hostsWait;
      if (v) v.dataset.ownCushion = !hostsWait ? "" : forHost ? "ready" : "short";
      // The count only for a wait of a second and more, and then to its end:
      // a joiner a third of a second behind, gone to the room in one move,
      // waited a quarter of a second there, and "Catching up to host · 1 s"
      // came and went (harness "New joiner, fast", 11 December).
      counting = leftS !== null && leftS > 0 && (counting || leftS >= CATCH_UP_COUNT_MIN_S);
      // "Buffering…" once this stream's start is over (its picture played,
      // the loading screen down), not at its first frame: one that came in
      // behind the room is moved on to it under the loading screen, and for
      // that moment the words went from "Loading…" to "Buffering…" before
      // it played (harness "Messages", 16 December, twice in four runs).
      setLoadingText(fill ? backfillTitle(fill.shown)
        : counting && leftS !== null ? catchingUpTitle(leftS, isHostRef.current)
        : forHost ? waitingForHostTitle() : loadingTitle(pictureShownRef.current && start?.tookMs != null));
      setLoadingForRoom(!!fill || counting);
      setWaitingOnHost(forHost && !fill && !counting);
      // The bar held at a seek's target (restartingTo) with the picture
      // playing somewhere else a while: nothing is heading there any more, so
      // the bar goes by the element again (atHeldTarget).
      if (v && restartingToRef.current !== null && !v.paused && !v.seeking && v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
        restartTimerRef.current === null) {
        if (atHeldTarget(v)) heldElsewhereSince = 0;
        else if (!heldElsewhereSince) heldElsewhereSince = Date.now();
        else if (Date.now() - heldElsewhereSince >= HELD_TARGET_ELSEWHERE_MS) {
          heldElsewhereSince = 0;
          setRestartingTo(null);
        }
      } else heldElsewhereSince = 0;
    }, 250);
    return () => window.clearInterval(id);
  }, []);


  // Where Plex counts a title with no credits marker as watched, as a share of
  // its runtime. Only read when the host presses Back, so nothing waits on it;
  // Plex's default stands in until it lands.
  const playedThresholdRef = useRef(DEFAULT_PLAYED_THRESHOLD);
  useEffect(() => {
    fetchPlayedThreshold()
      .then((threshold) => { if (threshold > 0 && threshold <= 1) playedThresholdRef.current = threshold; })
      .catch(() => { /* keep the default */ });
  }, []);

  // Per-item metadata: intro/credits markers, and the part id for hover-preview
  // frames. The request runs for everyone — scrubbing previews are read-only, so
  // viewers get them — and the markers too, though only someone who can
  // control playback is offered the skip they drive (showSkip, showNextUp).
  //
  // Deliberately its own effect rather than part of the main HLS effect: that one
  // depends on retryKey, which handleSeekRestart bumps, so markers and the preview
  // part id would be refetched and blanked on every restart-seek. Keying on
  // item.ratingKey also covers queue auto-advance, which reuses this same Player.
  // Not on the role: casey, made host for the five seconds jordan was
  // popping the activity out on 12 October, lost the seek bar's preview frames
  // to the blanking this does, and was left with none.
  useEffect(() => {
    setMarkers([]);
    setActiveMarker(null);
    setPreviewPartId(null);
    setFilePartId(null);
    setItemMeta(null);
    let cancelled = false;
    fetchMeta(item.ratingKey)
      .then((meta) => {
        if (cancelled) return;
        setMarkers(meta.markers ?? []);
        // Everything that depends on *which file* is playing is resolved in the
        // effect below instead, so it can be redone when that answer changes
        // without refetching this or blanking the markers.
        setItemMeta(meta);
      })
      .catch(() => { /* both are optional — never surface an error over a working stream */ });
    return () => { cancelled = true; };
  }, [item.ratingKey]);

  /**
   * Ask the server which file this session is playing.
   *
   * Only the host's detail page chooses one, and only that client is told;
   * everyone else — co-hosts, viewers, and a host promoted into a stream
   * already running — arrives with nothing. Part ids and stream ids belong to a
   * file, so without this a co-host's track switcher lists the default copy's
   * subtitles while a different copy plays, and picking one addresses a file
   * nobody is watching.
   *
   * Safe to ask as soon as there is a session id: the host registers the index
   * by requesting the manifest and only announces the session to the room once
   * that manifest has parsed, so the answer is always already there.
   */
  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    const sessionId = activeSessionId;
    const ratingKey = item.ratingKey;
    // No answer still settles the question for this session, on what was known
    // before: a restart or a track change plays the same file as the stream it
    // replaced.
    const settle = (index: number | null) => setSessionVersion((was) => ({
      sessionId,
      ratingKey,
      index: index ?? (was?.ratingKey === ratingKey ? was.index : null),
    }));
    fetchSessionVersion(sessionId)
      .then((r) => { if (!cancelled) settle(r.mediaIndex); })
      .catch(() => { if (!cancelled) settle(null); });
    return () => { cancelled = true; };
  }, [activeSessionId]);

  /**
   * The file the room's stream plays, read off its tracks.
   *
   * Stream ids belong to one file, so the audio track the room is on names its
   * file — and that is known the moment the assignment arrives, where the
   * lookup above is a round trip later. Windows popped out of Discord asked for
   * the default copy's preview frames in that gap (Project Hail Mary and
   * Endgame on 28 October), then for the right ones.
   */
  const variantMediaIndex = useMemo(() => {
    if (!itemMeta || itemMeta.ratingKey !== item.ratingKey) return undefined;
    if (!variant || variant.ratingKey !== item.ratingKey) return undefined;
    return mediaIndexHolding(itemMeta, variant.audioStreamId, variant.burnedSubtitleId);
  }, [itemMeta, item.ratingKey, variant?.ratingKey, variant?.audioStreamId, variant?.burnedSubtitleId]);

  // What this client believes is playing: its own choice if it made one;
  // otherwise the server's answer for this stream; otherwise the file the
  // room's tracks belong to; otherwise the last answer for this title. Undefined
  // resolves to the item's default, which is the same file the server starts
  // when nobody has said otherwise.
  const knownVersion = sessionVersion?.ratingKey === item.ratingKey ? sessionVersion : null;
  const sessionAnswered = !!activeSessionId && knownVersion?.sessionId === activeSessionId;
  const effectiveMediaIndex = mediaIndex
    ?? (sessionAnswered ? knownVersion?.index : null)
    ?? variantMediaIndex
    ?? knownVersion?.index
    ?? undefined;
  // Whether that is an answer or only the default for want of one. Preview
  // frames wait for an answer rather than download a file nobody is watching.
  const versionSettled = mediaIndex != null || variantMediaIndex != null || !activeSessionId || sessionAnswered;
  // For the HLS effect, which must not re-run on it: the file a new stream of
  // this title is for when this client never chose one — see urlFor.
  const effectiveMediaIndexRef = useRef({ ratingKey: item.ratingKey, index: effectiveMediaIndex });
  effectiveMediaIndexRef.current = { ratingKey: item.ratingKey, index: effectiveMediaIndex };

  /**
   * The subtitle this client is on, and whether it is one we draw ourselves.
   *
   * `external` means it is text this player can fetch and draw: a sidecar, or
   * text Plex reads out of the file. Those are never burned into a stream — the
   * player decides which kind a subtitle is, and asks for a stream with one
   * burned in only when it can't draw it — so the people on one stream can
   * each draw a different subtitle, or none, and switching restarts nothing.
   * The one a stream does burn in is never drawn as well, so no line shows
   * twice.
   */
  const activeSubtitleId = variant?.subtitleStreamId ?? subtitleStreamId ?? 0;
  const burnedSubtitleId = variant && variant.ratingKey === item.ratingKey
    ? variant.burnedSubtitleId ?? 0
    : startedBurnedSubtitle;
  const burnedSubtitleRef = useRef(burnedSubtitleId);
  burnedSubtitleRef.current = burnedSubtitleId;
  const subtitleTracks =
    itemMeta && itemMeta.ratingKey === item.ratingKey
      ? versionOf(itemMeta, effectiveMediaIndex).subtitleTracks
      : null;
  const subtitleTracksRef = useRef(subtitleTracks);
  subtitleTracksRef.current = subtitleTracks;
  const activeSubtitleTrack = subtitleTracks?.find((t) => t.id === activeSubtitleId) ?? null;
  const drawnSubtitleId =
    activeSubtitleId !== 0 && activeSubtitleId !== burnedSubtitleId && activeSubtitleTrack?.external
      ? activeSubtitleId
      : null;
  // Pictures (PGS) rather than text: PictureSubtitleLayer draws it.
  const drawnPicture = drawnSubtitleId !== null && activeSubtitleTrack?.picture === true;
  // ASS: StyledSubtitleLayer draws it as its script has it, or, where it
  // can't, the text layer does. Until that is known — a moment, from the
  // server — the plain lines load but aren't shown, so it doesn't flash up plain.
  const drawnAss = drawnSubtitleId !== null && !drawnPicture && /^(ass|ssa)$/i.test(activeSubtitleTrack?.codec ?? "");
  const assLookHere = !drawnAss ? null : assLook?.id === drawnSubtitleId ? assLook.look : "pending";
  const drawnStyled = assLookHere === "styled";
  // As Stats for nerds tells it.
  const subtitleShown: SubtitleShown = activeSubtitleId === 0 ? "off"
    : activeSubtitleId === burnedSubtitleId ? "burned"
      : drawnSubtitleId !== null ? "drawn" : "switching";

  // A different subtitle file is a different set of timings, so an offset dialled
  // in for the last one means nothing here. The panel closes with it: it is only
  // ever opened against a particular subtitle.
  const offsetForRef = useRef<number | null>(null);
  useEffect(() => {
    if (offsetForRef.current === drawnSubtitleId) return;
    offsetForRef.current = drawnSubtitleId;
    setSidecarFailed(false);
    // Only "no subtitle to draw" clears it. Moving from one sidecar id to
    // another is almost always the next episode of the same release, where
    // carrying the offset is the entire point of it — Plex numbers streams per
    // media part, so the same subtitle track has a different id every episode.
    // Picking a genuinely different subtitle also keeps it, which is the one
    // case that is arguably wrong; Reset is one press away, and losing an
    // offset on an episode change is the more annoying of the two mistakes.
    if (drawnSubtitleId === null) {
      setShowSubtitleOffset(false);
      setSubtitleOffsetMs(0);
    }
  }, [drawnSubtitleId]);

  /**
   * A subtitle this player can't draw has to be burned into a stream instead.
   *
   * A picture subtitle (PGS, VobSub) is that from the start; text becomes it
   * when it fails to load here — Plex couldn't read it out of the file, or a
   * sidecar wasn't text after all. Either way it means asking the room for a
   * stream with it burned in, once per subtitle, which moves this client (and
   * nobody else) onto a stream of its own: a re-encode, since a burned subtitle
   * is part of the picture.
   */
  /**
   * Keep this client on a stream at its own quality.
   *
   * The room puts people on the host's stream — joining, a new title, going
   * back to the host's — and that is at the host's quality, not theirs. Someone
   * who has chosen another asks again for the same tracks at their own, which
   * gives them a stream of their own, or puts them on someone else's at it.
   * Declared before the burn-in request below: when both fire on one
   * assignment, the burn-in has to be the one the server hears last.
   */
  const qualityAskedRef = useRef<string | null>(null);
  // The show a title belongs to, for carrying a quality into its next episode.
  const showOf = (meta: { grandparentRatingKey?: string } | null | undefined): string | null =>
    meta?.grandparentRatingKey ?? null;
  /**
   * Whether this title keeps the quality chosen before it — see carryQualityTo.
   * Settled once its metadata says what show it is from; until then nothing
   * is asked for, so a stream at the wrong quality is never started and thrown
   * away.
   */
  const [qualityCheckedFor, setQualityCheckedFor] = useState<string | null>(null);
  useEffect(() => {
    if (itemMeta?.ratingKey !== item.ratingKey) return;
    const before = preferredQuality();
    const kept = carryQualityTo(item.ratingKey, showOf(itemMeta));
    if (before !== kept) {
      logEvent("Player", "quality back to Original for a different title", { from: before, ratingKey: item.ratingKey });
    }
    setQualityCheckedFor(item.ratingKey);
  }, [itemMeta, item.ratingKey]);
  // A player starts at the quality this viewer was watching at if they are
  // only just back — a pop-out, the Activity opened again — and otherwise at
  // their default in Settings (lib/quality, SITTING_GAP_MS); either way only
  // for the title it was chosen on and its show (carryQualityTo, above).
  // Tracks carried past a language chosen in Settings end with the player.
  useEffect(() => {
    const before = preferredQuality();
    beginQualitySession();
    if (preferredQuality() !== before) {
      logEvent("Player", "back at the quality it was watching at", { quality: preferredQuality() || "Original" });
    }
    return () => {
      endQualitySession();
      endTrackSitting();
    };
  }, []);
  // Back on a stream of its own after a reload — a pop-out — or a dropped
  // connection, at the quality it was watching at. That is this player's
  // quality now, not the default it opened at: asked for the default below, it
  // was taken straight off the stream it had just been given back. After the
  // effect above, which would otherwise put the default back on opening.
  useEffect(() => {
    const v = variantRef.current;
    if (!v?.returning || v.ratingKey !== item.ratingKey || v.quality === preferredQuality()) return;
    // Known once the stream's notes are in; a copy that is the same at both
    // keeps the quality chosen (qualityChangesStream).
    if (!streamNotes || !qualityChangesStream(streamNotes, v.quality, preferredQuality())) return;
    logEvent("Player", "back on its own stream, at the quality it was watching at", {
      variant: v.variantKey,
      quality: v.quality || "Original",
    });
    setPreferredQuality(v.quality, { ratingKey: item.ratingKey, show: item.grandparentRatingKey ?? null });
  }, [variant?.seq, item.ratingKey, streamNotes]);

  useEffect(() => {
    const v = variantRef.current;
    if (qualityCheckedFor !== item.ratingKey) return;
    // As it is now, not as this render had it: the effect above may have just
    // taken the quality of the stream this player came back to, and the
    // default it opened at would ask for that stream to be made again — what
    // a page that keeps nothing (Firefox, run 29, C) opens at every time.
    const want = preferredQuality();
    if (!v || v.ratingKey !== item.ratingKey || v.quality === want) return;
    // The same copy at both qualities is no reason to reload the room for it.
    // Asked once the stream's notes say what it is.
    if (!streamNotes || !qualityChangesStream(streamNotes, v.quality, want)) return;
    const key = `${v.variantKey}>${want}`;
    if (qualityAskedRef.current === key) return;
    qualityAskedRef.current = key;
    logEvent("Player", "asking for a stream at this quality", {
      from: v.variantKey,
      quality: want || "auto",
    });
    askedForTracksRef.current = true;
    syncActionsRef.current?.sendSetTracks(
      v.audioStreamId,
      v.subtitleStreamId,
      // Drawn here unless it is the one the stream burns in.
      v.subtitleStreamId !== 0 && v.burnedSubtitleId === 0,
      want,
    );
  }, [variant?.seq, quality, item.ratingKey, qualityCheckedFor, streamNotes]);

  /** When the offer of a lower quality went up, and how long it has been on a screen since. */
  const offerUpRef = useRef({ at: 0, seenMs: 0 });
  /** What the seconds counted were stalled on: a title, its tracks and a quality. */
  const starvedOnRef = useRef("");
  const starvedOnNow = useCallback(() =>
    `${itemRef.current.ratingKey}|${variantRef.current?.variantKey ?? ""}|${preferredQuality()}`, []);
  /**
   * Notice a connection that can't keep up, and offer a lower quality.
   *
   * Polled once a second while the room plays: a second spent with the
   * picture stopped for want of data counts, unless the stream has only just
   * started or the player is seeking — but a wait past the room for the data
   * a stall wanted counts, seeking or not, and so does a viewer's stop for its
   * host while it is short itself. When the stalls say the connection can't
   * carry the stream is lib/bufferingOffer's to say.
   */
  useEffect(() => {
    let lookedAt = Date.now();
    let stillAt = 0;
    const timer = setInterval(() => {
      const video = videoRef.current;
      const sync = syncStateRef.current;
      const now = Date.now();
      const sinceLookMs = now - lookedAt;
      lookedAt = now;
      // A page put to sleep looks again with nothing in hand, and no fault of its connection's.
      if (sinceLookMs > REBUFFER_SLEPT_MS) {
        rebufferQuietUntilRef.current = Math.max(rebufferQuietUntilRef.current, now + REBUFFER_STARTUP_MS);
      }
      if (!video) return;
      const ahead = bufferAheadSeconds(video);
      // What is really arriving, over the last three minutes of this stream
      // (lib/bufferingOffer, connectionKbps) — measured every second, which
      // keeps the samples to those minutes. hls.js's own estimate times
      // fragments the segment loader hands over from memory, and read 5000 kbps —
      // its default — through whole evenings of stalls.
      const measuredKbps = connectionKbps(downloadSamplesRef.current, now, downloadSinceRef.current) ?? 0;
      // Up, and no longer needed: the buffer has caught up. Checked whatever the
      // room is doing — a pause is exactly when a slow connection fills it.
      // But not while the film stands still with the room meant to play it.
      if (sync?.playing && (sync.hostWaiting || roomWaitRef.current)) stillAt = now;
      const offer = offerUpRef.current;
      if (offerLowerQualityRef.current !== null && !document.hidden && !isPipRef.current) offer.seenMs += Math.min(sinceLookMs, REBUFFER_SLEPT_MS);
      if (offerLowerQualityRef.current !== null &&
          takeOfferDown(Math.max(stillAt, lastStarvedAtRef.current), now, ahead, offer.seenMs)) {
        logEvent("Player", "buffering has stopped, taking the lower quality offer down", {
          bufferAheadS: Number(ahead.toFixed(1)),
          sinceStallS: Math.round((now - lastStarvedAtRef.current) / 1000),
          upS: Math.round((now - offer.at) / 1000),
          seenS: Math.round(offer.seenMs / 1000),
        });
        starvedSecondsRef.current = [];
        setOfferLowerQuality(null);
      }
      const starved = starvedNow({
        isHost: isHostRef.current,
        hostHoldingRoom: hostToldWaitingRef.current,
        roomPlaying: !!sync?.playing,
        paused: video.paused,
        seeking: video.seeking,
        bufferAheadS: ahead,
        readyState: video.readyState,
        waitingOutStall: !!roomWaitRef.current?.forData,
        loading: !streamShownRef.current || skipWaitRef.current,
        heldShort: heldShortRef.current,
      });
      if (starved === null) return;
      const recent = starvedSecondsRef.current.filter((t) => now - t < OFFER_WINDOW_MS);
      starvedSecondsRef.current = recent;
      if (now < rebufferQuietUntilRef.current) return;
      if (!starved) return;
      lastStarvedAtRef.current = now;
      recent.push(now);
      starvedOnRef.current = starvedOnNow();
      // Up already: it stays until answered or the buffering is over. Not
      // raised in the small picture, which doesn't show it: the seconds stay.
      if (offerLowerQualityRef.current !== null || isPipRef.current) return;
      const notes = streamNotesRef.current;
      const ceiling = preferredQuality();
      const nowKbps = Math.min(notes?.kbps ?? Infinity, ceiling || Infinity);
      if (!offerLower(recent, now, Number.isFinite(nowKbps) ? nowKbps : null, measuredKbps || null)) return;
      const suggest = lowerQualityFor(nowKbps, measuredKbps * 1000);
      if (suggest === null) return;
      logEvent("Player", "buffering a lot, offering a lower quality", {
        role: isHostRef.current ? "host" : "viewer",
        starvedS: recent.length,
        streamKbps: notes?.kbps ?? "unknown",
        measuredKbps,
        suggestKbps: suggest,
      });
      starvedSecondsRef.current = [];
      offerUpRef.current = { at: now, seenMs: 0 };
      setOfferLowerQuality(suggest);
    }, 1000);
    return () => clearInterval(timer);
  }, [starvedOnNow]);

  /**
   * Subtitles read ahead, once this player's buffer is in good shape (see
   * DECENT_BUFFER_S) and not before:
   *
   *   - this title's other subtitles in the same language as the one drawn
   *     here, up to three in all, so switching between them is instant;
   *   - past three quarters of an episode, the next one's — the subtitle that
   *     would be watched there and the others in its language — so moving on
   *     doesn't start with Plex reading through the file. Once per episode, by
   *     whoever could press Next.
   */
  const readAheadForRef = useRef<string | null>(null);
  const sameLanguageReadForRef = useRef<string | null>(null);
  const decentSinceRef = useRef(0);
  const drawnSubtitleIdRef = useRef<number | null>(null);
  drawnSubtitleIdRef.current = drawnSubtitleId;
  const readAheadMediaIndexRef = useRef(effectiveMediaIndex);
  readAheadMediaIndexRef.current = effectiveMediaIndex;
  useEffect(() => {
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video) return;
      // Whether the buffer is in good shape, and has been for a while. Paused,
      // a good one stays as it was: nothing drains. Not one that has been
      // emptied, by the stream being rebuilt under it — see the session start.
      const window = hlsRef.current?.config.maxBufferLength || FORWARD_BUFFER_FLUSH_S;
      const enough = bufferAheadSeconds(video) >= Math.min(DECENT_BUFFER_S, window * 0.75);
      if (!video.paused || !enough) {
        const healthy = enough && Date.now() - lastStarvedAtRef.current >= DECENT_BUFFER_AFTER_STALL_MS;
        if (!healthy) decentSinceRef.current = 0;
        else if (!decentSinceRef.current) decentSinceRef.current = Date.now();
      }
      if (!decentSinceRef.current || Date.now() - decentSinceRef.current < DECENT_BUFFER_FOR_MS) return;

      const drawn = drawnSubtitleIdRef.current;
      const here = itemRef.current.ratingKey;
      if (drawn !== null && sameLanguageReadForRef.current !== `${here}:${drawn}`) {
        sameLanguageReadForRef.current = `${here}:${drawn}`;
        logEvent("Subtitles", "buffer in good shape, reading this title's other subtitles in the same language", {
          ratingKey: here,
          streamId: drawn,
          bufAheadS: Math.round(bufferAheadSeconds(video)),
        });
        readSameLanguageAhead(here, drawn, readAheadMediaIndexRef.current);
      }

      const next = nextEpisodeRef.current;
      const runtime = runtimeRef.current;
      if (!next || !canControlRef.current || !(runtime > 0)) return;
      if (readAheadForRef.current === next.ratingKey) return;
      if (video.currentTime < runtime * NEXT_EPISODE_READ_AHEAD_AT) return;
      readAheadForRef.current = next.ratingKey;
      const watched = watchedTrackPrefsRef.current;
      const current = watched?.ratingKey === itemRef.current.ratingKey ? watched.prefs : null;
      logEvent("Subtitles", "reading the next episode's subtitles ahead", {
        next: next.ratingKey,
        atS: Math.round(video.currentTime),
      });
      void readSubtitlesAhead(next.ratingKey, "all", {
        ...(current?.subtitle && { pref: current.subtitle }),
        ...(current?.audio && { audio: current.audio }),
      });
    }, 2500);
    return () => clearInterval(timer);
  }, []);

  /** A quality chosen in the settings or from the buffering hint. */
  const handleQualityChange = useCallback((kbps: number) => {
    setOfferLowerQuality(null);
    starvedSecondsRef.current = [];
    if (kbps === preferredQuality()) return;
    logEvent("Player", "quality changed", {
      from: preferredQuality() || "auto",
      to: kbps || "auto",
      stream: variantRef.current?.variantKey ?? "none",
    });
    // Hold the frame over the swap, as a track change does — only when the
    // ask below goes out (see the quality effect above), or the overlay would
    // wait on a stream that never comes: Rain Man and Snowden (run 29, A8
    // retest), copies under 10 Mbps, sat a minute under "switching quality"
    // with the sound going on, no new stream asked for (qualityChangesStream).
    const v = variantRef.current;
    const notes = streamNotesRef.current;
    if (v && v.ratingKey === itemRef.current.ratingKey && notes && qualityChangesStream(notes, v.quality, kbps)) {
      beginSwitch("quality", false);
    }
    const meta = itemMetaRef.current?.ratingKey === itemRef.current.ratingKey ? itemMetaRef.current : null;
    // Chosen for this title, so nothing is left to settle before asking — even
    // if its metadata never arrived to settle it.
    setQualityCheckedFor(itemRef.current.ratingKey);
    setPreferredQuality(kbps, {
      ratingKey: itemRef.current.ratingKey,
      show: showOf(meta) ?? itemRef.current.grandparentRatingKey ?? null,
    });
  }, []);

  const burnAskedRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeSubtitleId === 0 || activeSubtitleId === burnedSubtitleId) return;
    // Not known yet; this runs again when the metadata arrives.
    if (!activeSubtitleTrack) return;
    if (activeSubtitleTrack.external && !sidecarFailed) return;
    const key = `${item.ratingKey}:${activeSubtitleId}`;
    if (burnAskedRef.current === key) return;
    burnAskedRef.current = key;
    if (sidecarFailed) failedSubtitlesRef.current.add(activeSubtitleId);
    logEvent("Subtitles", "asking for this subtitle burned in", {
      streamId: activeSubtitleId,
      why: activeSubtitleTrack.external ? "it couldn't be loaded here" : "a picture subtitle",
    });
    // The stream is rebuilt for it, and that is a subtitle switch to whoever
    // is watching — not the "Buffering…" it read as. Before the first picture
    // it is still the title loading.
    if (streamShownRef.current) beginSwitch("subtitle", false);
    askedForTracksRef.current = true;
    syncActionsRef.current?.sendSetTracks(
      variantRef.current?.audioStreamId ?? currentAudioStreamRef.current ?? 0,
      activeSubtitleId,
      false,
    );
  }, [activeSubtitleId, burnedSubtitleId, activeSubtitleTrack, sidecarFailed, item.ratingKey]);

  /**
   * Describe this client's live pair while its media version is still known.
   * Episode changes replace stream ids and metadata independently, so all three
   * rating-key guards are required before banking the answer for the next one.
   */
  useEffect(() => {
    const v = variantRef.current;
    if (
      !itemMeta
      || itemMeta.ratingKey !== item.ratingKey
      || v?.ratingKey !== item.ratingKey
    ) return;
    const prefs = describeWatched(versionOf(itemMeta, effectiveMediaIndex), v);
    if (!prefs.audio && !prefs.subtitle) return;
    watchedTrackPrefsRef.current = { ratingKey: item.ratingKey, prefs };
  }, [item.ratingKey, itemMeta, effectiveMediaIndex, variant?.seq]);

  /**
   * The parts of the metadata that belong to a file rather than to a title:
   * preview frames, and the stream ids the track switcher compares against.
   *
   * Its own effect so it re-runs when the session's file resolves a moment
   * after the metadata does, which is the ordinary order of events for anyone
   * who didn't press Play.
   */
  useEffect(() => {
    if (!itemMeta || !versionSettled) return;
    const version = versionOf(itemMeta, effectiveMediaIndex);
    // Null unless Plex actually has preview frames, so Controls renders a
    // plain timestamp rather than chasing images that don't exist.
    setPreviewPartId(version.previewThumbs ? version.partId : null);
    setFilePartId(version.partId ?? null);
    // Seed what's currently selected from Plex's own answer, so re-picking
    // the track already playing is recognised as a no-op the *first* time
    // as well as afterwards. Guarded on null so a selection made while this
    // was in flight wins. Subtitles fall back to 0, the switcher's "None".
    if (currentAudioStreamRef.current === null) {
      currentAudioStreamRef.current =
        version.audioTracks?.find((t) => t.selected)?.id ?? null;
    }
    if (currentSubtitleStreamRef.current === null) {
      currentSubtitleStreamRef.current =
        version.subtitleTracks?.find((t) => t.selected)?.id ?? 0;
    }
  }, [itemMeta, effectiveMediaIndex, versionSettled]);

  // Resolve the next episode in the series. Same effect discipline as markers
  // above: its own effect (so retryKey restarts don't blank it) keyed on
  // ratingKey (so it re-resolves after an advance, which reuses this Player).
  //
  // Deliberately not gated on item.type === "episode" — a co-host's item is a
  // synthesized stub with type "movie" and no indices, so gating here would
  // silently break the button for every co-host. The server decides instead and
  // returns { next: null } for anything that isn't an episode.
  useEffect(() => {
    setNextEpisode(null);
    setPrevEpisode(null);
    setInSeries(false);
    setDismissedFor(null);
    // A different title is a start, not a rebuild — whatever the last one was
    // doing has nothing to say about it.
    pausedBeforeRebuildRef.current = null;
    // Must reset: `ended` latches nearEnd true, and without clearing it here the
    // card would appear instantly at the start of the episode we just advanced to.
    setPlaybackEnded(false);
    setNearEnd(false);
    setContentEndsAtS(null);
    setSiblingsResolved(false);
    // Viewers resolve this too now. They can't act on it — the transport
    // buttons stay host-only — but the end-of-playback screen shows everyone
    // what follows, and without this a viewer reached the end of an episode and
    // was told there was nothing after it.
    let cancelled = false;
    fetchSiblingEpisodes(item.ratingKey)
      .then((r) => {
        if (cancelled) return;
        setNextEpisode(r.next);
        setPrevEpisode(r.prev);
        setInSeries(r.episode);
      })
      .catch(() => { /* optional polish — never surface an error over a working stream */ })
      .finally(() => { if (!cancelled) setSiblingsResolved(true); });
    return () => { cancelled = true; };
  }, [item.ratingKey]);

  /**
   * Put the request card down again, without anyone having to.
   *
   * Two ways it stops being a question. The room does what was asked, however
   * that happened — the host pressing pause for their own reasons answers
   * "could you pause?" just as well as pressing it for the person who asked.
   * Or long enough passes that it is no longer about this moment: a card that
   * outlives what prompted it is a card that gets pressed by accident twenty
   * minutes later.
   */
  useEffect(() => {
    if (!transportRequest) return;
    const roomPlaying = syncState?.playing ?? false;
    const satisfied = transportRequest.action === "pause" ? !roomPlaying : roomPlaying;
    if (satisfied) {
      syncActionsRef.current?.clearTransportRequest();
      return;
    }
    const timer = setTimeout(
      () => syncActionsRef.current?.clearTransportRequest(),
      TRANSPORT_REQUEST_TTL_MS,
    );
    return () => clearTimeout(timer);
  }, [transportRequest, syncState?.playing]);

  // Single HLS session — no mid-stream switching
  useEffect(() => {
    let mounted = true;
    // Where this stream stops being the title — set by endAtBreak, below, once
    // a fragment past the point the title counts as finished won't play.
    let breakAtS: number | null = null;
    // endAtBreak, for the stall watchdog, which lives outside the block that
    // defines it. Null until there is an hls.js stream to end.
    let endTitleAtBreak: ((atS: number) => boolean) | null = null;
    // This stream's way into a new one without a rebuild (spliceRef), to let
    // go of with it.
    let ownSplice: Splice | null = null;

    // Which dependency moved. This effect owns the whole HLS lifecycle, so
    // every restart in the log traces back to one of these — and "which one"
    // is otherwise unknowable from the outside.
    // `subtitles` is deliberately NOT here. It was the room's single burn-in
    // flag, which each client now has its own answer to — the variant's subtitle
    // track. Leaving it in meant a handover between two people on different
    // tracks flipped the room flag, and the outgoing host tore down a perfectly
    // good transcode and rebuffered for five seconds over a value it no longer
    // reads. subtitlesOnRef carries the real answer, and a genuine track change
    // rebuilds through the stream assignment.
    const deps = { ratingKey: item.ratingKey, followSessionId, retryKey };
    const prev = hlsDepsRef.current;
    const changed = prev
      ? (Object.keys(deps) as Array<keyof typeof deps>).filter((k) => deps[k] !== prev[k])
      : ["initial-mount"];
    const titleChanged = !!prev && prev.ratingKey !== item.ratingKey;
    // A new title starts clean. Everything else — a seek restart, a subtitle
    // change, a viewer following the host onto a new session — is the same
    // picture continuing, so the held frame stays up over the rebuild.
    if (titleChanged) {
      canvasRef.current = null;
      setHoldingFrame(false);
    }
    hlsDepsRef.current = deps;

    logEvent("HLS", "session effect running", {
      trigger: changed.join(",") || "none",
      ratingKey: item.ratingKey,
      retryKey,
      isHost: isHostRef.current,
      ownsSession: ownsSessionRef.current,
      mountedAsHost: mountedAsHostRef.current,
      pendingOffsetS: seekOffsetRef.current,
      adopting: adoptSessionIdRef.current?.substring(0, 8) ?? "no",
    });

    // Where this player's picture is, before the stream showing it goes — see
    // rebuildHoldRef.
    const shownBeforeS = videoRef.current && videoRef.current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      ? videoRef.current.currentTime : lastGoodPositionRef.current;
    destroyLocal();
    // Stats for nerds' Discord cache row is this stream's.
    resetEdgeTotals();

    // A stream's current driver normally decides who creates a session. A new
    // title is the exception: only the host can change what the room is
    // watching, so the host must lead that new transcode even if it happened to
    // be following somebody else's track variant on the preceding episode.
    // Without this, Next changed only the host's local item while it kept
    // replaying the old driver's session; successive clicks walked the UI
    // through several episodes without moving the room.
    const takingNewTitleAsHost = titleChanged && isHostRef.current;
    const sessionOwner = ownsSessionRef.current || takingNewTitleAsHost;
    if (takingNewTitleAsHost && !ownsSessionRef.current) {
      ownsSessionRef.current = true;
      logEvent("Player", "host taking ownership for a new title", {
        from: prev?.ratingKey ?? "none",
        to: item.ratingKey,
      });
    }
    let sessionId: string | null;
    // The one it drives, for this screen: see keepSessionForScreenRef.
    const keptForScreen = keepSessionForScreenRef.current !== null && sessionOwner && !titleChanged
      ? keepSessionForScreenRef.current : null;
    keepSessionForScreenRef.current = null;
    if (keptForScreen) {
      sessionId = keptForScreen;
      didAdoptRef.current = false;
    } else if (adoptSessionIdRef.current) {
      // Adopt the live stream we were promoted into — reuse its transcode and
      // sync to the room position rather than restarting from the top. One-shot.
      sessionId = adoptSessionIdRef.current;
      adoptSessionIdRef.current = null;
      didAdoptRef.current = true;
      // A room holding for this host, which has heard nothing from this page —
      // kept for it while it was away (sync.ts, holdEmptyRoom) — is told the
      // moment its picture is ready, rather than at its next heartbeat: back
      // from a pop-out with the picture it had kept, the host waited five
      // seconds on that with it ready to go.
      if (syncStateRef.current?.hostWaiting) hostToldWaitingRef.current = true;
    } else {
      didAdoptRef.current = false;
      // A follower's: the one it went on into under its picture, if it did (carriedOnToRef).
      // Else the one it follows, or is assigned: never none while the room has one.
      const assigned = variantRef.current?.ratingKey === item.ratingKey ? variantRef.current.hlsSessionId : null;
      sessionId = sessionOwner ? crypto.randomUUID() : carriedOnToRef.current ?? followSessionId ?? assigned;
    }

    // A host coming onto a stream it didn't start, in a room already playing
    // this title — back from a pop-out, adopting or following the stream the
    // room went on with — catches up with the room before it drives it: see
    // hostCatchUpRef. So does one starting its own here, for the first time:
    // back in a browser that can't play the room's, on a stream of its own
    // from where the room is. On 18 October jordan, back in Firefox, had
    // the room wait for that stream's picture instead, and casey stopped
    // with a minute and a half in hand. "For the first time": before any
    // picture of it here — the page's first go at a stream, on the room's
    // tracks, is let go for one of its own before it has shown anything, and
    // counted as a restart, that one was taken for a fresh start: on its
    // first keyframe, 1.9 s back, it moved the whole room there, and the
    // viewer, which won't go back over film, stopped 2.4 s for it (harness
    // "Host back where it can't play the room's stream", 12 December).
    const restartingOwn = sessionOwner && !didAdoptRef.current && streamedHereRef.current && streamShownRef.current;

    /**
     * Except the host's stream rebuilt mid-film, under its picture — its
     * tracks, its quality, its screen leaving HDR, a recovery — onto a stream
     * of its own or one somebody else already drives, and not for a skip: the
     * room waits at its last picture from now, and it starts again from
     * exactly there. Before, the room's clock ran on through the load and the
     * host landed on it, past what nobody had seen; a copy then went back to
     * its first keyframe, before what everybody had. On 29 October the
     * host's screen left HDR at 6:30.06, the room ran on to 6:31.26, and
     * everybody started again at 6:28.85. Said now, not when the stream is
     * in: the load is the gap. Kept by a rebuild that replaces one still
     * loading.
     */
    {
      const room = syncStateRef.current;
      const forSkipNext = restartForSkipRef.current && seekOffsetRef.current !== null;
      // Not a host catching up with a room playing on without it
      // (hostCatchUpRef), on a stream somebody else drives: its picture is
      // behind the room's, and a rebuild is one more go at catching up. Held
      // at its last picture instead, the room went back to it: on 16
      // December a host back from a pop-out ran dry, the room playing on; the
      // stall watchdog rebuilt its player 17 s later, the room was told to
      // wait at 31.9 s while at 49.6, and the viewer, which never goes back
      // over film, stood 25.7 s (harness "Host pops out, long back"). On a
      // stream of its own it starts again from its last picture, as before.
      const catchingUpOnOthers = hostCatchUpRef.current && !sessionOwner;
      const continuing = !!sessionId && isHostRef.current && streamedHereRef.current && !didAdoptRef.current &&
        !forSkipNext && !!prev && !titleChanged && !!room?.playing && room.ratingKey === item.ratingKey &&
        (streamShownRef.current || rebuildHoldRef.current !== null) && !catchingUpOnOthers;
      // Its own starts where the picture was (the offset, below).
      const atS = !continuing ? 0
        : sessionOwner ? seekOffsetRef.current ?? lastGoodPositionRef.current
        : rebuildHoldRef.current ?? shownBeforeS;
      rebuildHoldRef.current = atS > 0 ? atS : null;
      if (rebuildHoldRef.current !== null) {
        const switching = switchingForRef.current;
        const why: Switching = switching && !switching.byHost ? switching.kind : "reload";
        hostToldWaitingRef.current = true;
        logEvent("Sync", "the host's stream rebuilt mid-film: the room waits at its last picture", {
          atS: Number(atS.toFixed(2)),
          roomPosS: Number(roomPositionNow(room!).toFixed(2)),
          onto: sessionOwner ? "its own" : "one already running",
          for: why,
        });
        syncActionsRef.current?.sendHeartbeat(atS, true, true, why);
      }
    }
    {
      const room = syncStateRef.current;
      hostCatchUpRef.current = !!sessionId && isHostRef.current && !restartingOwn && rebuildHoldRef.current === null &&
        !!room?.playing && !room.hostWaiting && room.ratingKey === item.ratingKey && room.position > DRIFT_THRESHOLD_S;
      if (hostCatchUpRef.current) {
        hostCatchUpSinceRef.current = Date.now();
        hostCatchUpActedAtRef.current = 0;
        hostCatchUpBehindSinceRef.current = 0;
        hostCatchUpShortSaidRef.current = false;
        logEvent("Sync", "taking over a room that is playing: following its clock until in step", {
          roomPosS: Number(roomPositionNow(room!).toFixed(2)),
          adopted: didAdoptRef.current,
          ...(sessionOwner && !didAdoptRef.current ? { stream: "its own, started here" } : {}),
        });
      }
    }

    if (!sessionId) {
      // Viewer doesn't have a session ID yet — wait for sync
      logEvent("HLS", "no session id yet, waiting for sync", { isHost: isHostRef.current });
      return;
    }
    streamedHereRef.current = true;

    sessionIdRef.current = sessionId;
    // Mirrored into state so the version lookup above can key on it. Not a
    // dependency of this effect, so it can't restart the stream.
    setActiveSessionId(sessionId);
    // Fresh id, not yet known to the server. Set again once the manifest request
    // actually goes out.
    sessionRegisteredRef.current = false;
    // From here until MANIFEST_PARSED the element describes nothing: it has been
    // detached, so its position is 0, its buffer is empty and its duration is
    // NaN. Any seek that lands in this window has to be told that, or it will
    // measure itself against those zeros and destroy the transcode currently
    // being brought up. Set here rather than only at the commit site so it also
    // covers the rebuilds nothing debounced — a subtitle change, a new item, a
    // viewer following the host onto a new session.
    setRestartPending(true);

    // The pending offset is one-shot: read it, spend it. That's correct for a
    // single restart, but this effect can run twice in the same burst — a
    // subtitle toggle sets the offset and bumps retryKey, then the `subtitles`
    // prop lands in a later commit and re-runs us ~10ms behind. The second run
    // finds the offset already spent and, with a bare 0, asks Plex to transcode
    // from the top while the room is an hour and a half in. That is the
    // "playback jumped back to 0:00" report, and it happened eight times in one
    // stress-test session.
    //
    // So 0 is treated as "nothing pending" rather than "start at the
    // beginning", and we fall back to the last position known to be real for
    // *this* item. Only a genuine fresh start leaves the fallback empty.
    // `null` means nothing pending — a number, including 0, is a real target.
    //
    // These used to be the same value. Seeking to 00:00 set the pending offset
    // to 0, which the check below read as "no seek requested", so the restart
    // took the fallback and resumed at the position the viewer had just seeked
    // away from. Dragging the bar to the start visibly reloaded and then jumped
    // back to where it was.
    let offset = seekOffsetRef.current;
    seekOffsetRef.current = null;
    const forSkip = restartForSkipRef.current && offset !== null;
    restartForSkipRef.current = false;
    /** The first stream of a title, which lands like a skip's — see skipLanding. */
    const startingTitle = !prev || titleChanged;
    if (sessionOwner && offset === null) {
      // Its last picture of this title, or — a viewer that has shown none —
      // where the room is (lib/ownStreamStart).
      const room = syncStateRef.current;
      const start = ownStreamStart(lastGoodPositionRef.current, isHostRef.current,
        room && room.ratingKey === item.ratingKey ? roomPositionNow(room) : null);
      if (start) {
        logWarn("HLS", start.from === "room"
          ? "no pending offset for a stream of its own, starting where the room is"
          : "no pending offset on restart, resuming from last known position", {
          resumeAtS: Number(start.atS.toFixed(2)),
          session: sessionId.substring(0, 8),
        });
        offset = start.atS;
      }
    }
    const startOffset = offset ?? 0;
    // Onto somebody else's stream, where the picture stopped: rebuildHoldRef.
    restartTargetRef.current = rebuildHoldRef.current ?? startOffset;
    // The bar at where this stream starts until its picture is in: the element
    // says 0 meanwhile, and a change of quality or audio showed 0:00 through
    // its loading, as a resume and a viewer's join did (23 December). Not over
    // a skip's own target, which is there already.
    if (restartingToRef.current === null) {
      const room = syncStateRef.current;
      const startsAtS = startOffset > 0 ? startOffset
        : !sessionOwner || didAdoptRef.current ? (room && room.ratingKey === item.ratingKey ? roomPositionNow(room) : 0) : 0;
      if (startsAtS > DRIFT_THRESHOLD_S) setRestartingTo(startsAtS);
    }

    // The offset is the single most useful number in a restart: a transcode
    // starting somewhere other than where playback was is the signature of a
    // stale position having reached this client.
    // A new stream's buffer is to be earned again before anything else asks
    // Plex for work: the old one's good shape carried over, and picking a
    // subtitle that rebuilt the stream had Plex reading the film's others
    // beside its first segments (RED and Good Will Hunting, 12 October).
    decentSinceRef.current = 0;
    logEvent("HLS", "starting session", {
      session: sessionId.substring(0, 8),
      owner: sessionOwner,
      adopted: didAdoptRef.current,
      offsetS: startOffset,
      lastGoodPosS: lastGoodPositionRef.current,
      subtitles: subtitlesOnRef.current,
      roomPosS: syncStateRef.current?.position ?? "none",
    });
    // A new stream: the loading screen starts over from "Starting the stream".
    manifestParsedAtRef.current = 0;
    pictureShownRef.current = false;
    downloadSamplesRef.current = [];
    downloadSinceRef.current = Date.now();

    const chosenSubtitle = currentSubtitleStreamRef.current ?? subtitleStreamId ?? 0;
    /**
     * The ceiling this stream is made at: the assigned stream's own when this
     * client drives it, otherwise this viewer's choice — a host starting a
     * title, which has no assignment yet. A follower's URL starts nothing.
     *
     * A choice made on another title only carries to another episode of the
     * same show (carryQualityTo), which takes its metadata to tell — nearly
     * always cached by now.
     */
    async function qualityForStart(): Promise<number> {
      const assigned = variantRef.current;
      if (assigned && assigned.ratingKey === item.ratingKey && assigned.isOwner) return assigned.quality;
      try {
        return carryQualityTo(item.ratingKey, showOf(await fetchMeta(item.ratingKey)));
      } catch {
        return preferredQuality();
      }
    }
    const urlFor = (burned: number, streamQuality: number) => hlsMasterUrl(item.ratingKey, sessionId, {
      quality: streamQuality,
      subtitles: burned !== 0,
      // Not for the stream kept for a new screen: the server serves that one as
      // it is only when asked without one (routes/plex.ts, the master).
      offset: startOffset > 0 && !keptForScreen ? startOffset : undefined,
      // The tracks this transcode is for. The server applies them to the item
      // under a lock immediately before starting, so two streams of the same
      // film can be brought up at once without stealing each other's selection.
      audioStreamId: currentAudioStreamRef.current ?? audioStreamId ?? undefined,
      // Only a subtitle to burn in. One this player draws is no business of the
      // stream's, which is what lets everyone drawing their own share it.
      subtitleStreamId: burned,
      // Only the client that owns the session chose a file; a viewer sending its
      // own idea of one would restart the host's transcode on a different track.
      // An owner that never chose one — a window popped out, a viewer promoted
      // — sends the file it took over, or its next stream (a track change, a
      // restart) started on the default copy: Endgame on 28 October went from
      // the 4K copy to the 1080p one, with the 4K copy's audio id, and lost its
      // subtitle on the way.
      mediaIndex: sessionOwner
        ? mediaIndexRef.current
          ?? (effectiveMediaIndexRef.current.ratingKey === item.ratingKey ? effectiveMediaIndexRef.current.index : undefined)
        : undefined,
    });

    async function start() {
      if (pendingStopRef.current) {
        try { await pendingStopRef.current; } catch {}
        pendingStopRef.current = null;
        // Give Plex time to fully release transcode resources
        await new Promise(r => setTimeout(r, 500));
      }

      const burned = await subtitleToBurn(item.ratingKey, chosenSubtitle);
      const streamQuality = await qualityForStart();
      if (!mounted) return;
      if (sessionOwner) {
        sessionBurnedRef.current = burned;
        setStartedBurnedSubtitle(burned);
        sessionQualityRef.current = streamQuality;
      }
      const url = urlFor(burned, streamQuality);

      const video = videoRef.current;
      if (!mounted || !video) return;

      if (Hls.isSupported()) {
        const token = getSessionToken();

        const hlsConfig: Partial<import("hls.js").HlsConfig> = {
          // Its default; a landing goes past it (lib/roomWait LAND_INTO_SEGMENT_S).
          maxFragLookUpTolerance: HLS_LOOKUP_TOLERANCE_S,
          maxBufferLength: 120,
          maxMaxBufferLength: 120,
          // hls.js also caps the forward buffer by bytes (default 60 MB, which at
          // 12-20 Mbps is only ~25-40s — silently undercutting maxBufferLength).
          // 120s at the 20 Mbps peak is ~300 MB, so this has to clear that or the
          // byte cap binds first and quietly undercuts the time target again.
          maxBufferSize: 320 * 1000 * 1000,
          // Never trimmed by hls.js: it cuts a fixed distance behind the
          // playhead, and on a heavy copied film that reached into the frames
          // being played and froze the picture. trimMediaBuffer and lib/browserBuffer
          // keep the back buffer to this stream's window instead (backS), and
          // only ever cut as far as is safe — see lib/bufferTrim.
          backBufferLength: Infinity,
          // hls.js defaults this to Infinity, meaning the forward buffer is never
          // reclaimed — only *capped* while loading. Seek backwards 30 minutes and
          // the half hour you skipped over stays resident, which is why such a
          // seek was instant and why the tab climbed to ~3GB before dying with
          // "Array buffer allocation failed". Bounding it to the same window we
          // load into makes the buffer a window rather than a recording.
          frontBufferFlushThreshold: FORWARD_BUFFER_FLUSH_S,
          maxBufferHole: 0.5,
          // Recover from stalls faster on cold start — default is 2s, but during
          // initial Plex transcode warm-up segments arrive slowly. A lower nudge
          // threshold helps skip past gaps sooner.
          highBufferWatchdogPeriod: 1,
          nudgeMaxRetry: 10,
          fragLoadingMaxRetry: 8,
          fragLoadingRetryDelay: 1000,
          fragLoadingMaxRetryTimeout: 30000,
          manifestLoadingMaxRetry: 4,
          manifestLoadingRetryDelay: 1000,
          manifestLoadingMaxRetryTimeout: 30000,
          levelLoadingMaxRetry: 6,
          levelLoadingRetryDelay: 1000,
          startFragPrefetch: true,
          xhrSetup: (xhr: XMLHttpRequest, urlStr: string) => {
            // Only send auth header to same-origin requests (manifests, pings):
            // sent to another origin, it would need a CORS preflight.
            const isSameOrigin = urlStr.startsWith("/") || urlStr.startsWith(location.origin);
            // An ffmpeg stream's init segment for this screen: HDR labelled
            // for each screen has one for a screen in SDR and one for HDR
            // (the server's hdr-init.ts); its segments are the same for both.
            // (/hls/seg.mp4 for Discord's cache — the server's EDGE_SEGMENT_ROUTE.)
            if (isSameOrigin && /\/hls\/seg(?:\.mp4)?\?/.test(urlStr) && /init\.mp4/.test(decodeURIComponent(urlStr))) {
              initScreenRef.current = hdrScreen() ? "hdr" : "sdr";
              xhr.open("GET", `${urlStr}&screen=${initScreenRef.current}`, true);
            }
            if (token && isSameOrigin) {
              xhr.setRequestHeader("Authorization", `Bearer ${token}`);
            }
          },
        };

        /**
         * A follower joining a film already playing starts loading where it
         * will land — on the room or a little past it, see the landing below
         * (joinLeadS) — not at the start of the film. Left to the playlist, it fetched the film's
         * first segments before going to the room: jordan, rejoining May at
         * 3:03 on 12 October, took two first, and the test page's late joiner
         * spent eleven seconds on them.
         */
        const joining = syncStateRef.current;
        const joinsRoom = !(sessionOwner && !didAdoptRef.current) && aheadAtRebuildRef.current === null &&
          !!joining && joining.ratingKey === itemRef.current.ratingKey && joining.position > DRIFT_THRESHOLD_S;
        /**
         * Where, by the room as it stands, this follower's stream starts
         * loading (the two cases below); null for neither. Read again as the
         * playlist comes (MANIFEST_PARSED), just before the first segment is
         * asked for: see startByRoom.
         */
        const roomStartFor = (r: SyncState | null | undefined): number | null => {
          if (!r || r.ratingKey !== itemRef.current.ratingKey || r.position <= DRIFT_THRESHOLD_S) return null;
          if (r.playing && !r.hostWaiting && (!isHostRef.current || hostCatchUpRef.current)) return roomPositionNow(r) + joinLeadS();
          if (r.hostWaiting || !r.playing) return r.position;
          return null;
        };
        if (joinsRoom && joining && joining.playing && !joining.hostWaiting && (!isHostRef.current || hostCatchUpRef.current)) {
          hlsConfig.startPosition = roomPositionNow(joining) + joinLeadS();
        } else if (joinsRoom && joining && (joining.hostWaiting || !joining.playing)) {
          /**
           * And one coming onto a room standing still — held for this host
           * while it was away, waiting for somebody, or paused — starts
           * loading where the room stands. casey, back from a pop-out alone
           * on 13 October, fetched the copy's first two segments first, 12 MB
           * from two and a half minutes back, before the one it went on from.
           */
          hlsConfig.startPosition = joining.position;
        }
        /** Whether this stream starts loading where the room stands (roomStartFor), and not anywhere else. */
        let startByRoom = joinsRoom && hlsConfig.startPosition !== undefined;
        /** The segment of picture this stream is fetching before its first is in (followRoomUntilFirstInRef). */
        let firstFetch: { start: number; end: number } | null = null;
        // The stream kept for a new screen begins where its run began, long
        // before the picture: loading starts at the picture instead.
        if (keptForScreen && startOffset > 0) {
          hlsConfig.startPosition = startOffset;
          startByRoom = false;
        }

        let hls: Hls;
        // Downloads from the bot at once — see simultaneousHttpDownloads.
        let inParts = false;
        /** There is picture enough at the playhead to start on. */
        let startCovered = false;
        let httpSlots = 3;
        /** For a film too heavy for the usual number of downloads: how many
         *  at once (lib/heavyStream). Null for any other. Looked at every
         *  half second, as the film goes on. */
        let manyAtOnce: number | null = null;
        heavyFilmRef.current = false;
        const weighStream = () => {
          if ((hlsRef.current as unknown) !== hls || !inParts) return;
          // A gap lists what the stream hasn't got, before where it starts.
          const listed = sizedSegments(levelFragments(hls)?.filter((f) => !f.gap) ?? null);
          if (!listed) return;
          // With no picture yet, from the segment hls.js asked for, or where it
          // is to start: a stream can list the film from its beginning, and on
          // 22 December two skips in Dune went by its opening, half as heavy.
          const mbps = mbpsComing(listed, video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.currentTime
            : segmentLoaderRef.current?.waitedOn()[0]?.startTime ?? (video.currentTime > 0 ? video.currentTime : null));
          // Past what is listed, on the way into a stream of its own: the same film still.
          if (mbps === null) return;
          const many = heavyAtOnce(mbps, manyAtOnce !== null);
          if ((many === null) !== (manyAtOnce === null)) {
            logEvent("Load", many === null ? "no longer too heavy for the usual number of downloads"
              : "a film too heavy for the usual number of downloads: more at once", {
              needsMbps: Number(mbps.toFixed(1)), ...(many === null ? {} : { atOnce: many }),
            });
          }
          manyAtOnce = many;
          heavyFilmRef.current = many !== null;
        };
        const applyHttpSlots = () => {
          weighStream();
          // Easing off the bot for another player short of picture: one.
          // A heavy film's from the first moment, a skip's and a start's too:
          // what it goes on with is eight seconds in hand, five or six pieces,
          // and one after another each came in 32 downloads. On 22 December
          // four skips in Dune in 4K held the room for 17 to 25 s so.
          const slots = easingOffRef.current ? 1 : !inParts ? 3 : manyAtOnce !== null ? HEAVY_SLOTS : !startCovered ? 1 : 2;
          if (!mounted || slots === httpSlots) return;
          httpSlots = slots;
          if (segmentLoaderRef.current) segmentLoaderRef.current.slots = slots;
        };
        applyDownloadsRef.current = applyHttpSlots;
        /** Seconds held from `t` without a gap: the browser's buffer and the engine's memory. */
        const heldFromS = (t: number) => coveredAheadS(t, [...bufferedRanges(video.buffered), ...heldRanges(engineHeldRef.current)]);
        /** The URL of the first segment not held from the playhead, once there is one — see lib/nextNeeded. */
        const nextNeededUrl = (): string | null => {
          if ((hlsRef.current as unknown) !== hls || video.readyState < HTMLMediaElement.HAVE_METADATA) return null;
          const frags = levelFragments(hls) as ListedSegment[] | null;
          if (!frags?.length) return null;
          // A piece of a copy's long segment comes after the ones before it in
          // its group, those not in the browser's buffer (lib/keyframeGroups).
          return nextNeededSegment(frags, video.currentTime + heldFromS(video.currentTime), engineHeldRef.current,
            (s) => coveredAheadS(s.start + 0.05, bufferedRanges(video.buffered)) >= s.duration - 0.1 - NEXT_NEEDED_SLACK_S);
        };
        /**
         * How many of a segment's parts download at once (lib/segmentParts).
         * All of them for the one the picture needs next — the first not held
         * from the playhead — and for one fetched on its own; beside it, four
         * once there is picture enough in hand (TWO_AT_FULL_SPEED_FROM_S), and
         * one until then, so that the one it needs has the connection: on 13
         * October the first start's second segment, beside the three after it,
         * came in after them, and the picture stopped 3.6 s in. And one at a
         * time, whatever it is, while easing off for another player.
         */
        const partsAtOnce = (url: string): number => {
          if (easingOffRef.current) return 1;
          if (httpSlots === 1 || url === nextNeededUrl()) return MAX_PARTS;
          // One segment's parts alone bring in less than it plays at: every
          // place in use, the soonest needed first (lib/heavyStream).
          if (manyAtOnce !== null) {
            return partsShare((segmentLoaderRef.current?.underWay() ?? []).map((s) => ({
              url: s.url, ...(partsUnderWay(s.url) ?? { running: 0, waiting: partsFor(segmentBytesOf(s.url) ?? 0) }),
            })), url, manyAtOnce);
          }
          return video.readyState >= HTMLMediaElement.HAVE_METADATA && heldFromS(video.currentTime) >= TWO_AT_FULL_SPEED_FROM_S
            ? PARTS_AT_ONCE_BESIDE
            : 1;
        };
        const coverStart = () => {
          if (startCovered) return;
          startCovered = true;
          applyHttpSlots();
        };
        /** How many parts each segment was asked for in, for the log. */
        const partsAsked = new Map<string, number>();
        /**
         * Segments that failed to load, and how often: asked for again past
         * every cache, the browser's and Discord's, under an address of their
         * own. On 15 November one segment of Verity failed for twelve minutes,
         * every try the same; a bad answer kept anywhere would have been.
         */
        const failedSegs = new Map<string, number>();
        /**
         * A follower's landing a little past the room, until its playlist
         * says where the segments are — see the landing, and LEVEL_LOADED.
         */
        let landingAhead: { atS: number; roomAtS: number; at: number } | null = null;
        /** Where this player's own stream for a skip, or a title's start,
         *  lands, until its playlist says where the segments are — see
         *  LEVEL_LOADED. */
        let skipLandingAt: number | null = null;

        // Segments come from the bot a few at once, ahead of the picture, and
        // stay in memory until it has passed them (lib/segmentLoader). Copied
        // segments come in parts (lib/segmentParts).
        installSegmentParts();
        /** When each segment was first left for the player ahead to fetch — see TRAIL_WAIT_MS. */
        const trailWaits = new Map<string, number>();
        /** Times the next two segments, as a stream's first are: set below, called on a skip somewhere not held. */
        let timeSegmentsAfterSkip = () => {};
        const loader = new SegmentLoader({
          requestFor: (url, signal) => {
            const headers: Record<string, string> = {};
            if (token) headers["Authorization"] = `Bearer ${token}`;
            // One that failed before, past the caches: see failedSegs.
            const failed = failedSegs.get(url) ?? 0;
            const asked = failed ? freshUrl(url, failed) : url;
            const init: RequestInit = failed ? { headers, signal, cache: "reload" } : { headers, signal };
            // A copied segment, whose size its URL carries, comes in parts —
            // always the same ones, for a page after this one to find in the
            // browser's cache (lib/segmentParts) — as many of them at once as
            // partsAtOnce says. Any whole segment comes from what this page or
            // the one before kept, if it is there, and is kept (lib/segmentKeep).
            const request = keepLater(new Request(asked, init));
            const bytes = segmentBytesOf(url);
            if (!bytes) return request;
            partsAsked.set(url, partsFor(bytes));
            return fetchInPartsLater(request, url, bytes, () => partsAtOnce(url));
          },
          fragments: () => (hls ? levelFragments(hls) as ListedFragment[] | null : null),
          playhead: () => (video.readyState === HTMLMediaElement.HAVE_NOTHING ? null : video.currentTime),
          held: engineHeldRef.current,
          // What it keeps: the window ahead at the 40 Mbps a copied Blu-ray
          // can run to (~750 MB), and the rest what has been watched, for
          // going back to. Discord runs the page in an Electron renderer that
          // dies around 3 GB (ENGINE_MEMORY_MIB).
          memoryLimitBytes: () => engineMemoryMiB() * 1024 * 1024,
          // Sharing the bot's upload: nothing past CAP_WHILE_OTHERS_SHORT_S
          // ahead while somebody else is short, and nothing past what another
          // player sharing Discord's cache with it has whole while there is
          // picture enough in hand to wait for it (trailingRef).
          // A segment in parts: its bytes as its parts have them.
          bytesAt: (url) => partBytesAt(url),
          mayFetch: (segment) => {
            if (video.readyState < HTMLMediaElement.HAVE_METADATA) return true;
            const aheadS = segment.startTime - video.currentTime;
            const cap = fetchCapRef.current;
            if (cap !== null && aheadS >= cap) return false;
            const trail = syncStateRef.current?.trail;
            if (trailingRef.current && trail && trail.session === sessionIdRef.current &&
              typeof segment.externalId === "number" && segment.externalId > trail.upTo &&
              aheadS >= (isHostRef.current ? HOST_TRAIL_WHILE_IN_HAND_S : TRAIL_WHILE_IN_HAND_S)) {
              // Only the next one past the leader's counts its wait: those
              // further on wait their turn. Counted from when each first came
              // into the window, they had waited long enough before they were
              // next, and went side by side with the leader's after all.
              if (segment.externalId !== trail.upTo + 1) return false;
              const since = trailWaits.get(segment.url) ?? Date.now();
              trailWaits.set(segment.url, since);
              if (Date.now() - since < TRAIL_WAIT_MS) return false;
            }
            return true;
          },
          // The window must be STRICTLY GREATER than maxBufferLength (120):
          // hls.js and this loader measure from currentTime a beat apart, and
          // the fragment that tops the buffer off, sitting on the window's
          // edge, would wait on nothing. 150 matches the server's prefetch
          // lead (segment-prefetch LEAD_SEGMENTS × 3 s).
          windowS: 150,
        });
        segmentLoaderRef.current = loader;
        // Three at once. A single download from the bot, through Discord's
        // proxy, runs anywhere from ~7 to ~25 Mbps, and the total grows with
        // how many run together. For a copied stream, whose segments each
        // come in parts, one until there is picture enough to start on, then
        // two (applyHttpSlots): its first segment is a whole keyframe
        // interval, and sharing the connection with the ones after it, it
        // came in last.
        loader.slots = httpSlots;
        hls = new Hls({ ...hlsConfig, fLoader: loader.fragmentLoader() });
        const lookAtQueue = () => loader.schedule();
        video.addEventListener("seeking", lookAtQueue);
        hls.on(Hls.Events.DESTROYING, () => {
          video.removeEventListener("seeking", lookAtQueue);
          loader.destroy();
          if (segmentLoaderRef.current === loader) segmentLoaderRef.current = null;
        });
        {
          // Reset counters for the new stream/session.
          receivedRef.current = 0;
          const eng = engineLoaderRef.current;
          const loadedSns = new Set<number>();
          loadedSnsRef.current = loadedSns;
          loader.addEventListener("onSegmentLoaded", ({ segmentUrl, bytesLength, segment }) => {
            if (typeof segment.externalId === "number") loadedSns.add(segment.externalId);
            trailWaits.delete(segmentUrl);
            failedSegs.delete(segmentUrl);
            receivedRef.current += bytesLength;
            eng.lastLoadedSeg = segIndexFromUrl(segmentUrl);
            eng.lastEventAt = Date.now();
            eng.loaded++;
          });
          // onSegmentStart/Error/Abort are the loader's own account of what
          // it tried, independent of hls.js. If a freeze shows the loader's
          // lastStartSeg stuck at the buffer edge with no matching load, it
          // stopped fetching; if it started and errored, the fetch itself
          // failed; if it loaded past the edge but the media buffer didn't
          // grow, the wedge is in hls.js's appending.
          loader.addEventListener("onSegmentStart", ({ segment }) => {
            eng.lastStartSeg = typeof segment.externalId === "number" ? segment.externalId : segIndexFromUrl(segment.url);
            eng.lastEventAt = Date.now();
            eng.starts++;
          });
          loader.addEventListener("onSegmentError", ({ segment, error }) => {
            // A stream already torn down: nothing to say.
            if ((hlsRef.current as unknown) !== hls) return;
            eng.lastErrorSeg = typeof segment.externalId === "number" ? segment.externalId : segIndexFromUrl(segment.url);
            eng.lastError = error.type;
            eng.lastEventAt = Date.now();
            eng.errors++;
            eng.lastErrorAt = eng.lastEventAt;
            failedSegs.set(segment.url, (failedSegs.get(segment.url) ?? 0) + 1);
            if (failedSegs.size > 200) failedSegs.delete(failedSegs.keys().next().value!);
            // What the answer was — "part 3 of 8: HTTP 410", "… bytes,
            // expected …" — which the type alone never said.
            const status = error.status ?? refusedStatus(segment.url);
            // Answered by the bot itself while the connection to the room is
            // down — not Discord's 502 for a bot that isn't there: it is back,
            // and the room is to be joined now, not at the next try. On 17
            // December Blah's segments said so 1.4 s after the server was up,
            // and its connection came back 11 s later.
            if (!syncStateRef.current?.connected && (status === 403 || status === 404 || status === 410)) {
              syncActionsRef.current?.reconnectNow();
            }
            logWarn("Load", "segment error", {
              seg: eng.lastErrorSeg, error: error.type,
              ...(error.message && error.message !== error.type ? { message: error.message } : {}),
              ...(status !== undefined ? { httpStatus: status } : {}),
              ...(failedSegs.get(segment.url) ? { failures: failedSegs.get(segment.url) } : {}),
            });
          });
          loader.addEventListener("onSegmentAbort", () => {
            eng.aborts++;
            eng.lastEventAt = Date.now();
          });
          // The download meter: bytes, and time with anything in flight.
          const meter = downloadMeterRef.current;
          if (meter.inFlight > 0) meter.activeMs += performance.now() - meter.activeSince;
          meter.inFlight = 0;
          const meterStart = () => {
            if ((hlsRef.current as unknown) !== hls) return;
            if (meter.inFlight === 0) meter.activeSince = performance.now();
            meter.inFlight++;
          };
          const meterEnd = () => {
            if ((hlsRef.current as unknown) !== hls || meter.inFlight === 0) return;
            meter.inFlight--;
            if (meter.inFlight === 0) meter.activeMs += performance.now() - meter.activeSince;
          };
          loader.addEventListener("onSegmentStart", meterStart);
          loader.addEventListener("onSegmentLoaded", meterEnd);
          loader.addEventListener("onSegmentError", meterEnd);
          loader.addEventListener("onSegmentAbort", meterEnd);
          loader.addEventListener("onChunkDownloaded", (bytesLength) => {
            if ((hlsRef.current as unknown) === hls) meter.bytes += bytesLength;
            eng.lastChunkAt = Date.now();
            // What is arriving, for the loading screen and the quality
            // hint — see lib/loadingMessage.
            // By the quarter second, not the chunk (lib/bufferingOffer addSample).
            if ((hlsRef.current as unknown) === hls) addSample(downloadSamplesRef.current, eng.lastChunkAt, bytesLength);
          });
          // Every segment's real download time, from the loader first
          // asking for it to its last byte, for Stats for nerds and the
          // speed a landing goes by.
          const askedAt = new Map<string, number>();
          let segmentKeptAt = 0;
          lastSegmentRef.current = null;
          const snOf = new Map<string, number>();
          loader.addEventListener("onSegmentStart", ({ segment }) => {
            if (!askedAt.has(segment.url)) askedAt.set(segment.url, performance.now());
            if (typeof segment.externalId === "number") snOf.set(segment.url, segment.externalId);
          });
          loader.addEventListener("onSegmentAbort", ({ segment }) => {
            askedAt.delete(segment.url);
          });
          // A download called off for want of bytes, or failed, and asked
          // again: timed from the try that came in. From the first, a segment
          // held 15 s and then sent at once read 0.1 Mbps, and a very slow
          // viewer landed 8 s past the room by it, its next segment in at
          // 114 Mbps 0.02 s later (16 December).
          loader.addEventListener("onSegmentError", ({ segment }) => {
            askedAt.delete(segment.url);
          });
          loader.addEventListener("onSegmentLoaded", ({ segmentUrl, bytesLength }) => {
            const asked = askedAt.get(segmentUrl);
            askedAt.delete(segmentUrl);
            const edge = takeEdgeBytes(segmentUrl);
            const sn = snOf.get(segmentUrl);
            snOf.delete(segmentUrl);
            if (asked === undefined || (hlsRef.current as unknown) !== hls) return;
            const ms = performance.now() - asked;
            // What came over the network, however fast: `edge` has nothing of one out of the browser's own cache.
            const colo = edgeColo();
            if (edge && colo && sn !== undefined && sessionId) {
              gotSegmentsRef.current.push({ session: sessionId, sn, colo, askedAt: asked, inAt: performance.now(), bytes: edge.bytes, hitBytes: edge.hitBytes });
              if (gotSegmentsRef.current.length > 50) gotSegmentsRef.current.shift();
            }
            lastSegmentRef.current = { bytes: bytesLength, ms, fromCache: cameFromCache(bytesLength, ms) };
            // Out of the browser's cache: nothing to go by for the
            // connection, and not for the meter either, which would
            // have it coming in at a few Gbps.
            if (cameFromCache(bytesLength, ms)) {
              downloadMeterRef.current.bytes = Math.max(0, downloadMeterRef.current.bytes - bytesLength);
              return;
            }
            // Nor while easing off for another player: slow on purpose.
            if (easingOffRef.current) return;
            networkSegmentMsRef.current = ms;
            // The fallback when the meter has nothing goes by this try's whole
            // time, its wait for the first byte included: a segment of a third
            // of a megabyte that waited 2.6 s for it and then came in 16 ms
            // read 154 Mbps by its bytes alone, and a viewer back from a 20 s
            // stall landed a second past the room by it, again and again, the
            // room going past each before its segment came (harness "Viewer
            // stalls", 16 December). The fastest big segment (botSegmentsRef)
            // still goes by its bytes' time.
            networkBytesPerSRef.current = comingInBytesPerS(meterReadingsRef.current, Date.now()) ?? (bytesLength * 1000) / Math.max(1, ms);
            const kept = botSegmentsRef.current;
            kept.push({ at: Date.now(), bytes: bytesLength, ms: transferMs(ms, firstByteMs(segmentUrl)) });
            while (kept.length && Date.now() - kept[0].at > LAND_FASTEST_WITHIN_MS) kept.shift();
            // For the page after this one, at most every ten seconds.
            if (Date.now() - segmentKeptAt > 10_000) {
              segmentKeptAt = Date.now();
              rememberSegmentMs(ms, Date.now(), networkBytesPerSRef.current);
            }
          });
          // What the loader holds, by film time — see downloadedAheadS. It
          // keeps the map itself (held, above): everything it fetches stays
          // until the playhead has passed it, whatever the browser's own
          // buffer can take, so this is the buffer a skip forward lands in.
          engineHeldRef.current.clear();
          // What is being fetched, by film time — see SEEK_TARGET_ARRIVING_MAX_MS.
          const inFlight = inFlightRef.current;
          inFlight.clear();
          loader.addEventListener("onSegmentStart", ({ segment }) => {
            if ((hlsRef.current as unknown) === hls) inFlight.set(segment.url, [segment.startTime, segment.endTime]);
          });
          loader.addEventListener("onSegmentAbort", ({ segment }) => {
            if ((hlsRef.current as unknown) === hls) inFlight.delete(segment.url);
          });
          loader.addEventListener("onSegmentError", ({ segment }) => {
            if ((hlsRef.current as unknown) === hls) inFlight.delete(segment.url);
          });
          loader.addEventListener("onSegmentLoaded", ({ segmentUrl }) => {
            if ((hlsRef.current as unknown) === hls) inFlight.delete(segmentUrl);
            // The segment beside it may be the one the picture needs now:
            // the rest of its parts at once (partsAtOnce).
            pumpSegmentParts();
          });
          // The first few segments of a stream, timed: what its start
          // waited on, and how each came. And the first two after a skip
          // somewhere not held: on 16 December a viewer's took 15 s beside
          // the host's 2.5, the same segment behind the same Cloudflare
          // location, and nothing said how it came.
          let streamAskedAt = performance.now();
          let afterSkip = false;
          const firstAsked = new Map<string, number>();
          let timedSegments = 0;
          const speeds = firstSegmentSpeedRef.current;
          speeds.clear();
          timeSegmentsAfterSkip = () => {
            timedSegments = 2;
            firstAsked.clear();
            streamAskedAt = performance.now();
            afterSkip = true;
          };
          loader.addEventListener("onSegmentStart", ({ segment }) => {
            if (timedSegments < 4 && !firstAsked.has(segment.url)) firstAsked.set(segment.url, performance.now());
          });
          loader.addEventListener("onSegmentLoaded", ({ segmentUrl, bytesLength }) => {
            if ((hlsRef.current as unknown) !== hls || timedSegments >= 4) return;
            timedSegments++;
            const now = performance.now();
            const asked = firstAsked.get(segmentUrl);
            const bytes = segmentBytesOf(segmentUrl);
            const parts = partsAsked.get(segmentUrl) ?? (bytes ? partsFor(bytes) : 1);
            // What a copy's start goes by: a stream's first segments only.
            if (!afterSkip && asked !== undefined && now > asked) speeds.set(segmentUrl, (bytesLength * 8 * 1000) / (now - asked));
            const firstByte = firstByteMs(segmentUrl);
            logEvent("Load", "segment in", {
              seg: segIndexFromUrl(segmentUrl),
              MB: (bytesLength / 1e6).toFixed(2),
              from: parts > 1 ? `the bot, in ${parts}` : "the bot",
              ...(parts > 1 ? { partsAtOnce: partsPeak(segmentUrl) ?? "?" } : {}),
              // How long the bot took to answer its first part, of tookS.
              ...(parts > 1 && firstByte !== undefined ? { firstByteS: (firstByte / 1000).toFixed(1) } : {}),
              tookS: asked === undefined ? "?" : ((now - asked) / 1000).toFixed(1),
              Mbps: asked === undefined ? "?" : ((bytesLength * 8) / ((now - asked) * 1000)).toFixed(1),
              ...(afterSkip
                ? { sinceSkipS: ((now - streamAskedAt) / 1000).toFixed(1), slots: loader.slots, easing: easingOffRef.current }
                : { sinceStreamS: ((now - streamAskedAt) / 1000).toFixed(1) }),
              ...(asked !== undefined && cameFromCache(bytesLength, now - asked) && edgeCacheOf(segmentUrl) !== "HIT" ? { cache: "the browser's" } : {}),
              // What Discord's cache said of it (lib/segmentParts edgeCacheOf).
              ...(edgeCacheOf(segmentUrl) ? { edge: edgeCacheOf(segmentUrl) } : {}),
            });
          });
        }

        hlsRef.current = hls;

        // A copy's long segment comes in pieces, and only the first of each
        // opens on a keyframe: hls.js loads a piece that doesn't follow on
        // from the last one from its group's keyframe (lib/keyframeGroups).
        const guarded = guardPieceLoads<import("hls.js").Fragment>(hls, (asked, instead) => {
          if (opensOnKeyframe(instead.url)) {
            logEvent("HLS", "a piece of a long segment asked for on its own: loading its group from the keyframe", {
              askedS: Number(asked.start.toFixed(2)),
              keyframeS: Number(instead.start.toFixed(2)),
              pieces: (asked.sn as number) - (instead.sn as number),
            });
          }
        });
        if (!guarded) logWarn("HLS", "hls.js isn't as expected: a long segment's pieces may not play after a skip");

        // What this stream uses beyond H.264 and AAC — HEVC, AV1, Opus, FLAC
        // — from the codecs hls.js finds in the segments: no manifest of ours
        // or Plex's declares them. An fMP4 stream's sound and picture come as
        // one track ("audiovideo"), its codecs joined.
        let streamCaps: Cap[] = [];
        streamHasAudioRef.current = false;
        silentRebuildsRef.current = 0;
        audioDecodedRef.current = null;
        pictureCapRef.current = null;
        pictureCodecRef.current = null;
        depthWatchRef.current = null;
        tenBitJudgedRef.current = false;
        droppedWindowsRef.current = [];
        // The question was about the stream before.
        setTenBitAsk((was) => (was === "ask" ? null : was));
        hls.on(Hls.Events.BUFFER_CODECS, (_e, data) => {
          const { video, audio } = splitCodecs(data as Parameters<typeof splitCodecs>[0]);
          streamCaps = capsUsed(video, audio);
          streamHasAudioRef.current = !!audio;
          // What the room is told this player can't play smoothly, should it
          // drop frames: AV1 or VP9, which go to HEVC; HEVC Main, which goes
          // to H.264 (sync.ts ownStreamFor). 10 bits of H.264 or HEVC, which
          // go to 8, only if the viewer says so (lib/tenBit).
          pictureCapRef.current = streamCaps.includes("av1") ? "av1"
            : streamCaps.includes("vp9") ? "vp9"
            : streamCaps.includes("hi10") ? "hi10"
            : streamCaps.includes("hevc") ? /^(hvc1|hev1)\.[a-c]?2\./i.test(video ?? "") ? "tenBit" : "hevc"
            : null;
          pictureCodecRef.current = video ?? null;
          // AV1 and VP9 are told apart by codec, not by bits.
          const cap = pictureCapRef.current;
          depthWatchRef.current = cap === "av1" || cap === "vp9" ? null : new DepthWatch(cap === "tenBit" || cap === "hi10" ? 10 : 8);
        });

        // Copied or re-encoded, and how far a copied stream's playlist reaches.
        // LEVEL_LOADED fires on every reload, which is how the edge keeps up.
        copiedStreamRef.current = false;
        playlistEdgeRef.current = null;
        streamShownRef.current = false;
        streamShownAtMsRef.current = 0;
        streamBuiltAtRef.current = Date.now();
        startRef.current = { builtAt: streamBuiltAtRef.current, tookMs: null, playingAt: 0, stops: 0, stoppedMs: 0, stopSince: 0, told: false };
        // What the server says about this stream — copied or re-encoded, and
        // why — for Stats for nerds and the buffering hint. Its first seconds
        // are loading, and don't count. Another title, track or quality also
        // starts the count over; the same one made again, for a skip of the
        // host's, says nothing new about this connection: on 22 December a
        // viewer had five streams in 7.5 minutes, and 34 s forgotten.
        streamNotesRef.current = null;
        setStreamNotes(null);
        if (starvedOnRef.current !== starvedOnNow()) {
          if (offerLowerQualityRef.current !== null) logEvent("Player", "another stream, taking the lower quality offer down");
          setOfferLowerQuality(null);
          starvedSecondsRef.current = [];
        }
        rebufferQuietUntilRef.current = Math.max(rebufferQuietUntilRef.current, Date.now() + REBUFFER_STARTUP_MS);
        hls.on(Hls.Events.MANIFEST_LOADED, (_e, data) => {
          const notes = readStreamNotes(data.sessionData);
          streamNotesRef.current = notes;
          setStreamNotes(notes);
          // What has been watched takes room from what is ahead; a heavy
          // stream keeps less of it.
          backWindowRef.current = backBufferFor(notes?.kbps);
          if (notes?.video === "transcode") {
            logEvent("HLS", "the server re-encoded this stream", {
              session: sessionId?.substring(0, 8),
              why: notes.reason ?? "unknown",
              kbps: notes.kbps ?? "unknown",
            });
          }
        });
        hls.on(Hls.Events.LEVEL_LOADED, (_e, data) => {
          inParts = data.details.fragments.some((f) => segmentBytesOf(f.url) !== null);
          applyHttpSlots();
          const copied = data.details.type === "EVENT";
          if (copied && !copiedStreamRef.current) {
            logEvent("HLS", streamNotesRef.current?.video === "transcode"
              ? "playing a stream the server re-encodes, listed as it is made"
              : "playing the original video (Direct Stream)", {
              session: sessionId?.substring(0, 8),
            });
          }
          copiedStreamRef.current = copied;
          playlistEdgeRef.current = copied && data.details.live ? data.details.edge : null;
          if (copied && !data.details.live && data.details.totalduration > 0) {
            const s = data.details.totalduration;
            const key = itemRef.current.ratingKey;
            setFileLength((was) => (was?.ratingKey === key && Math.abs(was.s - s) < 1 ? was : { ratingKey: key, s }));
          }
          /**
           * This player's own stream for a skip or a title's start, now that
           * its segments are known: on the next keyframe when where it lands
           * leaves a sliver of its segment (skipLanding). The loading begun
           * meanwhile, at the place asked for, goes there too; and the room,
           * waiting for this picture, is told, so that everybody else lands
           * there with it.
           */
          if (skipLandingAt !== null) {
            const atS = skipLandingAt;
            skipLandingAt = null;
            const landS = skipLanding(atS, data.details.fragments);
            if (landS !== atS &&Math.abs(video.currentTime - atS) < 0.01 && video.readyState < HTMLMediaElement.HAVE_METADATA) {
              logEvent("Seek", "landing on the next keyframe, so one segment is enough to start on", {
                fromS: Number(atS.toFixed(2)),
                toS: Number(landS.toFixed(2)),
              });
              hls.stopLoad();
              video.currentTime = landS;
              lastGoodPositionRef.current = landS;
              // After everything else has had this playlist: the segment
              // loader reads its segments from it.
              setTimeout(() => {
                if (mounted && hlsRef.current === hls) hls.startLoad(video.currentTime);
              }, 0);
              const sync = syncStateRef.current;
              if (isHostRef.current && sync?.connected && startingTitle) {
                // A title's start was announced with a "play" a moment ago,
                // whose answer this player may not have yet, and a heartbeat
                // sent before it is turned away as stale (the server's
                // transportRevision). A seek is taken whenever it comes, and
                // moves a viewer already loading where the play said.
                hostToldWaitingRef.current = true;
                syncActionsRef.current?.sendSeek(landS, true, false, true);
              } else if (isHostRef.current && sync?.playing && sync.connected) {
                hostToldWaitingRef.current = true;
                syncActionsRef.current?.sendHeartbeat(landS, true, true);
              }
            }
          }
          /**
           * A follower landing a little past the room, now that its segments
           * are known: at the start of the next one instead, if where it was
           * going leaves only a sliver of its own (lib/roomWait landingFor).
           * The loading begun before they were known, at hlsConfig.startPosition,
           * goes there too — and to the landing itself when that is in
           * another segment than the one being fetched — rather than fetch a
           * segment it will never show.
           */
          if (landingAhead) {
            const { atS, roomAtS, at: landedAt } = landingAhead;
            landingAhead = null;
            const wait = roomWaitRef.current;
            const frags = data.details.fragments;
            if (wait && Math.abs(wait.atS - atS) < 0.01 && video.readyState < HTMLMediaElement.HAVE_METADATA && frags.length > 0) {
              const last = frags[frags.length - 1];
              const segmentAt = (t: number) => frags.findIndex((f) => t >= f.start && t < f.start + f.duration);
              const roomNow = () => roomAtS + (Date.now() - landedAt) / 1000;
              // A page's first landing: a first go (lib/roomWait FIRST_GO_MAX_LEAD_S).
              const limitS = firstGoLimitS(Math.min(last.start + last.duration - 1, roomAtS + MAX_WAIT_FOR_ROOM_S - 5), roomNow());
              /**
               * What of the stretch from the room's place the browser already
               * holds: a page back from a pop-out finds the page before's
               * segments in its cache (lib/segmentParts inBrowserCache), and
               * those come in no time — so it lands a second past the room
               * rather than by the bot's speed, and is playing with it in a
               * moment. Looked at before anything is fetched, with loading
               * stopped meanwhile, or the segment at the landing it leaves would
               * come from the bot for nothing; a moment at most.
               */
              const firstLooked = Math.max(0, segmentAt(roomNow()));
              const looked = frags.slice(firstLooked).filter((f) => f.start < roomNow() + LAND_LOOK_AHEAD_S + 1);
              hls.stopLoad();
              void (async () => {
                const cached = new Set<number>();
                try {
                  const held = await Promise.race([
                    Promise.all(looked.map((f) => inBrowserCache(f.url))),
                    new Promise<null>((r) => setTimeout(() => r(null), CACHE_LOOK_MS)),
                  ]);
                  held?.forEach((inCache, k) => { if (inCache) cached.add(firstLooked + k); });
                } catch {
                  // Nothing is known to be held: it lands as it always did.
                }
                if (!mounted || hlsRef.current !== hls) return;
                // Moved on meanwhile — a seek, the room — whatever moved it
                // decides where it is.
                if (roomWaitRef.current !== wait || Math.abs(wait.atS - atS) > 0.01 || video.readyState >= HTMLMediaElement.HAVE_METADATA) {
                  hls.startLoad(video.currentTime);
                  return;
                }
                // Far enough past the room for what it lands in to come first,
                // by the segments' sizes — lib/roomWait landingBySize — at the
                // speed this player's segments came at, here or on the page
                // before this one; none at all for what is cached.
                const roomNowS = roomNow();
                const speed = networkBytesPerSRef.current ?? recentSegmentBytesPerS();
                const sized = sizedSegments(frags, cached);
                const roomInCache = cached.has(segmentAt(roomNowS));
                const bySizeS = landingBySize(roomInCache ? roomNowS : atS, roomNowS, sized, speed, limitS, true);
                if (roomInCache) {
                  let cachedToS = roomNowS;
                  for (let k = segmentAt(roomNowS); cached.has(k); k++) cachedToS = frags[k].start + frags[k].duration;
                  logEvent("Sync", "landing just past the room: what it plays from there is in the browser's cache", {
                    fromS: Number(atS.toFixed(2)),
                    toS: Number(bySizeS.toFixed(2)),
                    roomPosS: Number(roomNowS.toFixed(2)),
                    cachedAheadS: Number((cachedToS - roomNowS).toFixed(1)),
                  });
                } else if (bySizeS > atS + 0.01) {
                  logEvent("Sync", "landing further past the room, for what it lands in to come first", {
                    fromS: Number(atS.toFixed(2)),
                    toS: Number(bySizeS.toFixed(2)),
                    roomPosS: Number(roomNowS.toFixed(2)),
                    Mbps: speed ? Number(((speed * 8) / 1e6).toFixed(1)) : "?",
                  });
                }
                // A sliver of a segment is only worth getting past when the
                // next has to be fetched: out of the cache it is there at once.
                const at = segmentAt(bySizeS);
                const landS = cached.has(at) && cached.has(at + 1) ? bySizeS : landingFor(bySizeS, keyframeGroups(frags), limitS);
                if (landS !== bySizeS) {
                  const here = frags[at];
                  logEvent("Sync", "landing at the start of the next segment instead", {
                    fromS: Number(bySizeS.toFixed(2)),
                    toS: Number(landS.toFixed(2)),
                    leftS: Number((here.start + here.duration - bySizeS).toFixed(2)),
                    roomPosS: Number(roomAtS.toFixed(2)),
                  });
                }
                wait.atS = landS;
                wait.guess = false;
                if (Math.abs(video.currentTime - landS) > 0.01) video.currentTime = landS;
                lastGoodPositionRef.current = landS;
                // After everything else has had this playlist: the segment
                // loader reads its segments from it.
                hls.startLoad(landS);
              })();
            }
          }
        });

        hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
          if (!mounted) return;
          // The room as it stands at the instant the manifest lands, which is
          // what every decision below is made from — worth recording verbatim,
          // because "did this client land on the clock, and if not why not" is
          // the first question of any sync post-mortem. This used to report a
          // condition the code no longer used, and reading a night of logs on
          // that basis hid a host that never landed at all.
          const atParse = syncStateRef.current;
          manifestParsedAtRef.current = Date.now();
          // Where the room stands now, if it has moved since this stream was
          // made: the first segment is asked for right after this (hls.js
          // reads its startPosition then). On 17 December the host's resume
          // landed on the next keyframe 17 ms before a viewer's playlist came,
          // the viewer loaded from where the room had been — 16 MB the room
          // never played, 4.8 s — and came in 2.1 s behind it.
          if (startByRoom) {
            const nowS = roomStartFor(atParse);
            const wasS = hls.config.startPosition;
            if (nowS !== null && Math.abs(nowS - wasS) > 0.5) {
              hls.config.startPosition = nowS;
              logEvent("HLS", "the room moved before the first segment was asked for: loading from where it is now", {
                fromS: Number(wasS.toFixed(2)), toS: Number(nowS.toFixed(2)),
              });
            }
            // And after, until its first segment is in: a seek that takes the
            // room out of the segment being fetched (firstFetch) has it fetch
            // the one the room went to instead (hls.startLoad cancels the
            // other); one inside it moves only where it lands.
            let loadingFromS = nowS !== null && Math.abs(nowS - wasS) > 0.5 ? nowS : wasS;
            followRoomUntilFirstInRef.current = (r) => {
              if (!mounted) return;
              const toS = roomStartFor(r);
              if (toS === null || Math.abs(toS - loadingFromS) <= 0.5) return;
              const fromS = loadingFromS;
              loadingFromS = toS;
              const fetching = firstFetch;
              const within = fetching !== null && toS >= fetching.start && toS < fetching.end;
              if (!within) hls.startLoad(toS);
              video.currentTime = toS;
              const span = fetching ? `${fetching.start.toFixed(2)}-${fetching.end.toFixed(2)}` : undefined;
              logEvent("HLS", within
                ? "the room moved before the first segment came in, within it: landing where it is now"
                : "the room moved before the first segment came in: loading from where it is now", {
                fromS: Number(fromS.toFixed(2)), toS: Number(toS.toFixed(2)),
                ...(span ? within ? { fetchingS: span } : { lettingGoS: span } : {}),
              });
            };
          }
          logEvent("HLS", "manifest parsed", {
            session: sessionId?.substring(0, 8),
            levels: data?.levels?.length,
            startOffsetS: offset,
            roomPosS: atParse?.position ?? "none",
            roomPlaying: atParse?.playing ?? false,
            roomItemMatches: atParse?.ratingKey === itemRef.current.ratingKey,
            willSeekToRoom:
              !!atParse &&
              atParse.playing &&
              atParse.ratingKey === itemRef.current.ratingKey &&
              atParse.position > DRIFT_THRESHOLD_S,
          });

          // The transcode is real from here on, so seek classification can trust
          // the element again — and only now do we know what offset the running
          // session actually started at. Recording the requested offset earlier
          // meant a seek could be compared against a transcode that had been
          // asked for but never existed.
          setRestartPending(false);
          if (sessionOwner && !didAdoptRef.current) {
            sessionStartOffsetRef.current = startOffset;
          } else {
            // We didn't start this transcode, so `startOffset` describes nothing
            // — the room does. Without this a joiner (and every promoted host,
            // which is worse, because it owns the seeking) assumed the session
            // began at 0:00, took the in-place path for every backward seek, and
            // sat out the full stall timeout before restarting.
            sessionStartOffsetRef.current = syncStateRef.current?.sessionOffset ?? 0;
          }

          /**
           * A stream a newer skip has already replaced: its restart waits only
           * for this manifest (handleSeekRestart's commit), and tears it down
           * within the debounce. Announced, it told the room where it begins
           * after the skip that replaced it, and the room went there: on 16
           * October casey skipped twelve times in sixteen seconds, the room
           * jumped to 46:35 after a skip to 20:02, and ended on 42:40 for a last
           * skip to 31:37, with jordan stuck behind it for half a minute. So
           * it is neither announced nor landed on nor played.
           */
          const newerTarget = seekOffsetRef.current;
          if (sessionOwner && !didAdoptRef.current && restartTimerRef.current !== null &&
              newerTarget !== null && Math.abs(newerTarget - startOffset) > 1) {
            logEvent("Seek", "a newer skip replaces this stream, not announcing it", {
              session: sessionId?.substring(0, 8),
              startS: startOffset,
              newerTargetS: Number(newerTarget.toFixed(2)),
            });
            return;
          }

          // Clear track switching overlay
          setTrackSwitching(null);
          canvasRef.current = null;

          // Clear recovery overlay
          setRecovering(false);
          // A manifest parsed means there is a live stream again, whatever got
          // us here — clear the terminal state too.
          setPlaybackDead(false);

          // Viewer joining mid-playback (or a host adopting a live session):
          // seek to the room's position immediately instead of waiting for the
          // 5s heartbeat drift threshold.
          /**
           * Land on the room's clock, wherever it has got to.
           *
           * This applies to every rebuild into a timeline that is already
           * running — a viewer joining, a fork onto different tracks, a track
           * change, a seek restart — and not just to joiners. The room's clock
           * kept running through the load; the position this client captured
           * before starting it is behind by exactly however long the load took.
           * Resuming there is what made a track change look like the film
           * jumping backwards, and it was wrong for the person who changed the
           * track too: they came back five seconds into their own past.
           *
           * The exception is a genuine start — a different title, or a room that
           * isn't playing — where this client's own offset is the truth and the
           * room has no clock yet.
           */
          const sync = syncStateRef.current;
          const rejoiningLiveRoom =
            !!sync &&
            sync.playing &&
            sync.ratingKey === itemRef.current.ratingKey &&
            sync.position > DRIFT_THRESHOLD_S;
          /**
           * Except for a follower that was ahead of the room when its stream
           * went: the room's clock is behind what it has already shown, so it
           * goes back to where it was and waits there. Following a host whose
           * transcode froze and was restarted is the usual way here — the
           * restart begins where the host froze, which is exactly the part
           * everybody else has already watched.
           */
          const carried = aheadAtRebuildRef.current;
          aheadAtRebuildRef.current = null;
          const roomS = sync ? (sync.playing ? roomPositionNow(sync) : sync.position) : 0;
          const backAheadAt = isHostRef.current || !sync ? null : resumeAheadAt(carried, {
            ratingKey: itemRef.current.ratingKey,
            roomRatingKey: sync.ratingKey,
            roomS,
            streamStartS: sessionStartOffsetRef.current,
            toleranceS: JOIN_SETTLE_TOLERANCE_S,
            seekedBackS: DRIFT_THRESHOLD_S,
          });
          // Played on from there, the nudge closing the lead, unless it is
          // further ahead than that (AHEAD_NUDGE_MAX_S): no freeze.
          const waitHereForRoom = backAheadAt !== null && !!sync?.playing && backAheadAt - roomS > AHEAD_NUDGE_MAX_S;
          keptLeadRef.current = backAheadAt !== null && !waitHereForRoom && sync
            ? { ratingKey: itemRef.current.ratingKey, seekSeq: sync.seekSeq } : null;
          /** Where the room was, for a follower landing a little past it. */
          let joinAheadOf: number | null = null;
          if (backAheadAt !== null) {
            logEvent("Sync", "back where this player was, ahead of the room", {
              fromS: video.currentTime,
              toS: backAheadAt,
              roomPosS: Number(roomS.toFixed(2)),
              roomPlaying: !!sync?.playing,
              playsOnFromHere: keptLeadRef.current !== null,
            });
            video.currentTime = backAheadAt;
          } else if (rejoiningLiveRoom) {
            // A host rebuilding mid-film, where the room waits for it — said
            // when the rebuild began, and maybe not heard back yet.
            let syncPos = rebuildHoldRef.current ?? roomPositionNow(sync);
            // Never before a stream this client started: there is nothing
            // there, and the picture would wait for ever. The room's clock
            // behind it is the room being wrong — see hostPositionForRoom.
            if (sessionOwner && !didAdoptRef.current && syncPos < startOffset - 1) {
              logWarn("Sync", "the room's clock is before this stream begins, starting where it does", {
                roomPosS: Number(syncPos.toFixed(2)),
                startS: startOffset,
              });
              syncPos = startOffset;
            }
            /**
             * A follower lands a little past the room — as far as its last
             * segment took to come in — and waits there for it while that
             * part comes. Landed on it, it played the first half second it
             * had and stopped: jordan rejoining May on 12 October stopped
             * three times in twenty seconds. With nothing known of its
             * connection, on the room, and its first picture decides — see
             * joinLeadS.
             */
            const following = (!isHostRef.current || hostCatchUpRef.current) && !(sessionOwner && !didAdoptRef.current) && !sync.hostWaiting;
            const leadS = following ? joinLeadS() : 0;
            // Never past the title's end, where there is nothing to play and
            // the picture waits for ever. The room's clock runs on while a
            // skip to the end loads: Skip Credits on Dark Matter (run 29, A6,
            // 4 November) went to 46:14.65, a second short of the end, and
            // landed at 46:15.96 of 46:15.65 after 1.31 s of loading.
            const endS = Math.min(runtimeRef.current, contentEndsAtRef.current ?? Infinity);
            syncPos = landingShortOfEnd(syncPos, endS);
            const landS = landingShortOfEnd(syncPos + leadS, endS);
            if (syncPos > DRIFT_THRESHOLD_S) {
              logEvent("Sync", "landing on the room clock after a rebuild", {
                ...(leadS ? {
                  aheadOfRoomS: leadS,
                  // What the lead went by: a segment's time here, or the page before's.
                  leadBy: networkSegmentMsRef.current !== null ? `${Math.round(networkSegmentMsRef.current)} ms here` : recentSegmentMs() !== null ? `${recentSegmentMs()} ms the page before` : "nothing",
                } : following ? { aheadOfRoomS: 0, leadBy: "nothing yet: its first picture decides" } : {}),
                fromS: video.currentTime,
                toS: syncPos,
                // Only whoever asked Plex for this transcode knows what it cost
                // to bring up. A follower joins one already running — and so
                // does a client adopting a stream it has just been handed,
                // even though it drives it from here. Neither set an offset, so
                // `syncPos - 0` reported the whole film as load time: 4393.89s
                // for a reattach that actually took 1.2 seconds.
                ...(sessionOwner && !didAdoptRef.current
                  ? {
                      startedTranscodeAtS: startOffset,
                      loadCostS: Number((syncPos - startOffset).toFixed(2)),
                    }
                  : { joined: didAdoptRef.current ? "adopted" : "following" }),
                role: isHostRef.current ? "host" : "viewer",
              });
              video.currentTime = landS;
              // Where this player is now, though nothing of it is in yet: what
              // the room hears of it meanwhile (positionForRoom). Left at the
              // place before the rebuild, a pause pressed in the second and a
              // half before the host's picture came after a skip put the room
              // back where the skip was from, and everybody with it (harness
              // "Skip then pause", 11 December).
              lastGoodPositionRef.current = landS;
              // Whatever is left is startup between here and the first frame,
              // which nothing can predict. Measured and closed once when frames
              // actually arrive — unless it is waited out ahead of the room.
              if (leadS) {
                joinAheadOf = syncPos;
                landingAhead = { atS: landS, roomAtS: syncPos, at: Date.now() };
              } else joinSettleRef.current = true;
              // This player's own stream for a skip: on the next keyframe, if
              // where it lands leaves a sliver of its segment (skipLanding),
              // once the segments are known.
              if (forSkip && !leadS && sessionOwner && !didAdoptRef.current) skipLandingAt = syncPos;
            }
          } else if (
            // The same, into a room that is paused: on the stream someone else
            // started, the element begins at 0, and the room is sitting
            // somewhere else. A host switching back to Original while paused
            // moved onto the room's stream at 0:00, then dragged everyone back
            // there when it resumed. Not for a stream this client started,
            // which began at its own offset — the room's position, or the seek
            // that rebuilt it.
            !!sync &&
            !sync.playing &&
            sync.ratingKey === itemRef.current.ratingKey &&
            !(sessionOwner && !didAdoptRef.current) &&
            sync.position > 0.5 &&
            Math.abs(video.currentTime - sync.position) > 0.5
          ) {
            logEvent("Sync", "landing on the paused room's position after a rebuild", {
              fromS: video.currentTime,
              toS: sync.position,
              role: isHostRef.current ? "host" : "viewer",
            });
            video.currentTime = sync.position;
            lastGoodPositionRef.current = sync.position;
          } else if (
            // A stream this client started part-way in — resuming, a seek
            // restart, a quality change. hls.js would move the element there
            // itself, but only once the first segment is in, and until then
            // the element says 0:00. The segment loader takes its idea of
            // where playback is from the element: a loader that went by it saw
            // the segments being asked for as fourteen minutes away and
            // fetched everything but them:
            // the host of a resumed Deadpool sat on a black screen for half a
            // minute while the viewer, who lands on the room's clock here
            // already, was playing. Land on it here too.
            sessionOwner &&
            !didAdoptRef.current &&
            startOffset > 1 &&
            Math.abs(video.currentTime - startOffset) > 1
          ) {
            logEvent("HLS", "starting at the point the stream was started from", {
              fromS: video.currentTime,
              toS: startOffset,
            });
            video.currentTime = startOffset;
            lastGoodPositionRef.current = startOffset;
            // A host starting a title part-way in — a resume — lands as a skip
            // does, once the segments are known.
            if (startingTitle && isHostRef.current) skipLandingAt = startOffset;
          }

          // Pre-fetch cache ensures segments arrive instantly — play as soon as
          // the manifest is parsed, unless we're following a room that is
          // *paused*. That case used to autoplay anyway and then never correct
          // itself: the pause had already happened, so no command was coming,
          // and heartbeats deliberately don't drive transport. Joining a paused
          // film meant watching it alone while everyone else sat on a still.
          // Same question as before, asked of whoever is following rather than
          // leading: a host starting a title decides the play state, anyone
          // rebuilding into an existing room inherits it.
          const followingRoom = !isHostRef.current || didAdoptRef.current;
          const roomPaused =
            followingRoom &&
            sync?.playing === false &&
            sync?.ratingKey === itemRef.current.ratingKey;
          /**
           * The host's own paused state, carried across its own rebuild.
           *
           * The room check above cannot cover this. A host is not following the
           * room, it *is* the room — so seeking while paused rebuilt the
           * transcode, played it here, and then announced the new stream, which
           * told everybody else to play as well. A seek nobody asked to resume
           * resumed the film, for the whole room.
           *
           * Captured at teardown rather than inferred, because only the element
           * knows: a seek that stays inside the buffer never rebuilds at all,
           * and the same rebuild happens for a track change, a retry and an
           * adoption. Cleared on read, and again when the item changes, so a
           * pause can never outlive the thing it was about.
           */
          const roomSaysPlaying =
            sync?.playing === true && sync?.ratingKey === itemRef.current.ratingKey;
          // Anything that told the room to run in the meantime outranks what
          // the element was doing when we tore it down — pressing play while a
          // seek restart is still loading is the case, and holding there would
          // ignore the one instruction the person actually gave.
          const rebuildPaused =
            !roomSaysPlaying && pausedBeforeRebuildRef.current === true;
          pausedBeforeRebuildRef.current = null;
          const holding = roomPaused || rebuildPaused;
          // A stream held paused stays where it was put: nobody is waiting
          // for it to start, and the room would not be told of a landing.
          if (holding) skipLandingAt = null;
          // And a room whose host has no picture yet — its stream is starting
          // too, or it has stalled. Everyone starts with the host, never before
          // it: see SyncState.hostWaiting.
          const hostNotReady = !isHostRef.current && roomSaysPlaying && sync?.hostWaiting === true;
          if (holding) {
            logEvent("HLS", "manifest ready but playback is paused — holding", {
              session: sessionId?.substring(0, 8),
              because: roomPaused ? "room" : "rebuild",
              roomPosS: syncStateRef.current?.position ?? "none",
            });
            setBuffering(false);
          } else if (hostNotReady) {
            logEvent("HLS", "manifest ready, waiting for the host's picture before playing", {
              session: sessionId?.substring(0, 8),
              roomPosS: syncStateRef.current?.position ?? "none",
            });
          } else if (waitHereForRoom || joinAheadOf !== null) {
            waitForRoom(video, joinAheadOf ?? roomS, joinAheadOf !== null ? "joining a little ahead of the room" : "rebuild");
            if (joinAheadOf !== null && roomWaitRef.current) roomWaitRef.current.guess = true;
          }

          // Host: broadcast play with sessionId when manifest is ready. Skip it
          // when adopting an already-live session — the room is already on it,
          // and "play" would reset everyone's position to 0.
          //
          // The room is told whether to run it, not just what it is: announcing
          // a rebuild we are deliberately holding must not start everyone else.
          const startsRoom = announceStream(sessionId!, startOffset, sessionOwner, !holding);
          if (!holding && !hostNotReady && !waitHereForRoom && joinAheadOf === null) {
            // A stream this host has just started the room on starts with
            // everybody's picture, its own included: the room says when, as it
            // does for a resume. Playing it here only had the hold pause it
            // again at once.
            if (startsRoom && syncStateRef.current?.connected) hostHeldRef.current = true;
            else video.play().catch((err) => console.warn("Autoplay prevented:", err));
          }
        });

        // Picture enough to start on: what comes after it may download two at
        // a time now — see simultaneousHttpDownloads.
        hls.on(Hls.Events.FRAG_LOADING, (_e, data) => {
          // Picture only: an fMP4 stream's init segment (the ffmpeg engine's) comes first, at 0 and no length.
          if (data.frag.type === "main" && data.frag.sn !== "initSegment" && followRoomUntilFirstInRef.current) {
            firstFetch = { start: data.frag.start, end: data.frag.start + data.frag.duration };
          }
        });
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          // Its first picture is in: where it goes from here is the landing's business.
          followRoomUntilFirstInRef.current = null;
          if (mounted && enoughAhead(video)) coverStart();
        });

        /**
         * Start where the picture starts.
         *
         * A stream copied from part-way into a film can only show from its
         * first keyframe, and in some files that comes several seconds after
         * the point it was started from: Deadpool resumed at 14:26 had nothing
         * to show until 14:33. The element sits in front of that gap,
         * "playing" nothing, until the wedge watchdog jumps it — eight seconds
         * later for one player, thirty for another. Once the first segment is
         * in, the gap is plain to see, so it is jumped then. Once per stream:
         * after that a gap is the watchdog's business.
         */
        let startGapChecked = false;
        hls.on(Hls.Events.FRAG_BUFFERED, (_e, data) => {
          if (!mounted || startGapChecked) return;
          // And a copy the room is starting together starts on its keyframe
          // when the point it was started from is in the last moments of its
          // first segment, so that segment is enough to start on — if the next
          // will be in before it has played (lib/copyStart). The host decides;
          // its report moves the room there, and everybody else goes too (see
          // placeForRoomStart).
          const range = bufferedRangeAt(video, video.currentTime);
          if (range) {
            startGapChecked = true;
            // A moment in front of its first frame — a re-encode's is at
            // 0.02s, and a viewer lands on 0.00 exactly. Near enough to count
            // as in it here, but the element has nothing to show there, and
            // played into a stall that hls.js only stepped over a second
            // later, every time a viewer started a re-encode.
            // Seeking there too: a seek to just before the first frame never
            // ends, and hls.js steps over a start gap only while playing. On
            // 18 October the host started 1408 at 3798.92, the ffmpeg
            // re-encode's first frame was at 3799.00, and its player sat
            // seeking, paused for the room, with 150 s downloaded, until it
            // was closed.
            if (range.start > video.currentTime) video.currentTime = range.start;
            // Nor a host catching up with a room already playing: the room
            // goes on from where it is, never back to this keyframe.
            if (!isHostRef.current || !copiedStreamRef.current || !hostHeldRef.current || !video.paused || hostCatchUpRef.current) return;
            if (pictureStartFor(video.currentTime, range) >= video.currentTime) return;
            // Not mid-film: everybody has seen what is before the place the
            // host's stream was rebuilt from (rebuildHoldRef).
            if (rebuildHoldRef.current !== null) {
              logEvent("HLS", "not starting on the first segment's keyframe: the film goes on from where it was", {
                fromS: Number(video.currentTime.toFixed(2)),
                keyframeS: Number(range.start.toFixed(2)),
              });
              return;
            }
            const stats = data.frag.stats;
            const loadMs = stats.loading.end - stats.loading.start;
            // How fast the engine fetched it, from when it asked for it.
            // hls.js's own timing starts later, by most of the download for
            // a segment fetched in parts: the film resumed at 7:37 on 11
            // October timed its first segment at 94 Mbps from hls.js and 24
            // from the engine, started on it expecting the next in 2.2s, and
            // stopped for 2.7s when that took 7.4.
            const bitsPerS = firstSegmentSpeedRef.current.get(data.frag.url)
              ?? (loadMs > 0 ? (stats.loaded * 8 * 1000) / loadMs : 0);
            const next = hls.levels[data.frag.level]?.details?.fragments
              .find((f) => f.sn === (data.frag.sn as number) + 1);
            const nextBytes = (next && segmentBytesOf(next.url)) ?? stats.loaded;
            const nextInS = nextSegmentInS(nextBytes, bitsPerS);
            const startS = pictureStartFor(video.currentTime, range, nextInS);
            const facts = {
              fromS: Number(video.currentTime.toFixed(2)),
              keyframeS: Number(range.start.toFixed(2)),
              segmentEndS: Number(range.end.toFixed(2)),
              firstMbps: Number((bitsPerS / 1e6).toFixed(1)),
              nextMB: Number((nextBytes / 1e6).toFixed(2)),
              nextInS: Number.isFinite(nextInS) ? Number(nextInS.toFixed(1)) : "unknown",
            };
            if (startS >= video.currentTime) {
              logEvent("HLS", "not starting on the first segment's keyframe: the next segment wouldn't be in before it had played", facts);
              return;
            }
            logEvent("HLS", "starting on the first segment's keyframe, so that segment is enough to start on", facts);
            video.currentTime = startS;
            return;
          }
          const pictureFrom = nextBufferedStart(video, video.currentTime);
          if (pictureFrom === null || pictureFrom - video.currentTime > MAX_HOLE_JUMP_S) return;
          startGapChecked = true;
          logEvent("HLS", "the picture starts a little after the start point, starting there", {
            fromS: Number(video.currentTime.toFixed(2)),
            toS: Number(pictureFrom.toFixed(2)),
          });
          video.currentTime = pictureFrom + 0.05;
        });
        // And a seek landed in front of the picture, as soon as that comes in.
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          if (mounted) stepOntoPicture(video);
        });

        // Clear the error banner once fragments flow again. Only the network
        // budget refills here: a fragment arriving is exactly what a network
        // retry was waiting for, but says nothing about whether it decodes —
        // the media and rebuild budgets refill on time instead (see
        // FATAL_ERROR_RESET_MS), or a fragment that downloads and won't play
        // resets the very counter meant to stop it.
        hls.on(Hls.Events.FRAG_LOADED, (_e, loaded) => {
          if (lastFatalFragRef.current?.hls === hls && lastFatalFragRef.current.sn === loaded.frag.sn) lastFatalFragRef.current = null;
          if (mounted) {
            setError(null);
            // Not the loading screen: a segment arriving isn't the picture
            // moving. Taking it down here left a black screen for as long as
            // playback then took to start — half a minute, once. The `playing`
            // event takes it down when frames really do move.
            networkRetryRef.current = 0;
            hlsDeadRef.current = false;
          }
        });

        /**
         * End the title where its stream breaks, if that is near enough the end.
         *
         * Plex can stop short of the runtime it builds a playlist for. On The
         * Queen's Gambit its transcoder died a minute before the end every
         * time, and Plex answered for each segment after that with "sending
         * back blank segment, we overestimated the number of segments". The
         * blanks don't parse — and the ones that do are buffered as nothing
         * worth watching — so the episode seemed to end with the timeline still
         * running, and recovering from them, which detaches the picture each
         * time, was a stutter.
         *
         * A fragment that breaks past the point the title counts as finished is
         * that tail. Loading stops, the scrub bar ends at the break, and the
         * title ends when the playhead reaches it, the way reaching the end
         * does — not when the buffer runs out, since that holds the blanks too.
         * The earliest such fragment is the break. Returns whether `atS` was
         * taken as one.
         *
         * Plex doesn't always send blanks. Other times the segments past that
         * point parse cleanly and carry sound with no picture, so no error ever
         * says so — see the FRAG_BUFFERED handler and the stall watchdog, which
         * find those.
         */
        let recheckBreak: (() => void) | null = null;
        const endAtBreak = (atS: number): boolean => {
          if (breakAtS !== null && atS >= breakAtS) return true;
          if (!brokenStreamCanEndRef.current(atS)) return false;
          const first = breakAtS === null;
          breakAtS = atS;
          setContentEndsAtS(atS);
          logWarn("HLS", "stream breaks near the end of the title, ending it there", {
            session: sessionId?.substring(0, 8),
            breakAtS: atS,
            ...snapshot(videoRef.current),
          });
          const video = videoRef.current;
          // An earlier break than the one already ending the title: the
          // playhead may be past it already, and stalled, so look now.
          if (!first) { recheckBreak?.(); return true; }
          if (!video) return true;
          hls.stopLoad();
          const stop = () => {
            video.removeEventListener("timeupdate", check);
            video.removeEventListener("waiting", check);
            video.removeEventListener("ended", check);
          };
          function check(event?: Event) {
            // A rebuild since (the host seeking back, say) is a new stream.
            if (!mounted || hlsRef.current !== hls) { stop(); return; }
            const reached = video!.currentTime >= breakAtS! - BREAK_REACHED_SLACK_S
              || event?.type === "ended"
              // Out of buffer short of the break, with nothing more coming. Not
              // on a seek, which stalls for a moment inside the buffer too.
              || (event?.type !== "timeupdate" && !video!.seeking && bufferAheadSeconds(video!) < 1);
            if (!reached) return;
            stop();
            logEvent("HLS", "reached the break, ending the title", { breakAtS, ...snapshot(video) });
            video!.pause();
            setRecovering(false);
            setError(null);
            setNearEnd(true);
            setPlaybackEnded(true);
          }
          video.addEventListener("timeupdate", check);
          video.addEventListener("waiting", check);
          video.addEventListener("ended", check);
          recheckBreak = () => check();
          // Once fragments already loading have landed, in case playback has
          // already stalled and no event is coming.
          setTimeout(() => check(), 1000);
          return true;
        };
        endTitleAtBreak = endAtBreak;

        // A fragment that buffered with sound and no picture: the video has
        // ended, whatever the playlist says. Past the point its transcoder can't
        // get through, Plex sometimes serves segments like this rather than
        // blanks. They parse cleanly, so no error said the title was over —
        // playback ran on past the last frame, stalled, and sat "buffering",
        // with the scrub bar still promising the rest of the runtime. Found
        // here as soon as one loads, typically two minutes ahead.
        //
        // The break is the last frame of picture that did arrive: the end of
        // the latest video hls.js parsed, which can be a couple of seconds short
        // of where the sound-only fragment starts. Browsers can count the
        // sound-only stretch as buffered, so the element can't say where that is.
        let pictureEndS = 0;
        hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
          if (data.frag.type !== "main") return;
          const streams = data.frag.elementaryStreams;
          const picture = streams.video ?? streams.audiovideo;
          if (picture) {
            pictureEndS = Math.max(pictureEndS, picture.endPTS);
            return;
          }
          if (breakAtS !== null || !streams.audio) return;
          const fragStart = data.frag.start;
          const lastFrame = pictureEndS > 0 && pictureEndS <= fragStart + 0.5
            && pictureEndS >= fragStart - PICTURE_END_SLACK_S
            ? pictureEndS
            : pictureEndsAtS(videoRef.current, fragStart);
          endAtBreak(lastFrame ?? fragStart);
        });

        // Non-fatal errors are the early warning: a run of fragment timeouts or
        // gap-jumps usually precedes the fatal one by several seconds, and
        // without them the log shows a stream dying with no run-up.
        /**
         * The browser's own buffer, filled by what fits in it — and what has
         * been watched cut sooner on a film so heavy that it would take the
         * room of what is ahead (lib/browserBuffer).
         *
         * Only what is *fetched into* the browser's buffer is held back. What
         * is already in it stays (frontBufferFlushThreshold is left at the full
         * two minutes, or hls.js would flush past the lowered target), and the
         * segment loader goes on downloading its full window ahead into its
         * own memory regardless — see lib/bufferAhead — so the picture is there
         * for a skip forward either way.
         */
        let bufferFullCount = 0;
        keepWithinBuffer(hls, () => videoRef.current, {
          fragments: () => levelFragments(hls) as Array<{ start: number; duration: number; url: string }> | null,
          bytesOf: segmentBytesOf,
          backS: () => backWindowRef.current,
          mostS: FORWARD_BUFFER_FLUSH_S,
          onRefused: ({ aheadS, nowHoldsS, roomMB }) => {
            const v = videoRef.current;
            logWarn("HLS", "the browser's buffer is full, making room", {
              session: sessionId?.substring(0, 8),
              aheadS: Number(aheadS.toFixed(1)),
              nowHoldsS: Number(nowHoldsS.toFixed(1)),
              roomMB: roomMB ?? "by seconds",
              ...(v ? snapshot(v) : {}),
            });
          },
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) return;
          // A copied stream's playlist marks everything before the session's
          // start as a gap, and hls.js reports each one it passes over. That is
          // the playlist working, not trouble.
          if (data.details === Hls.ErrorDetails.FRAG_GAP) return;
          if (data.details === Hls.ErrorDetails.BUFFER_FULL_ERROR) {
            // Room is made for it, and said, above; hls.js raises it on every retry.
            if (++bufferFullCount > 1) return;
          }
          const fragStart = data.frag?.start;
          // Past a known break is the blank tail; it has been said once.
          if (breakAtS !== null && typeof fragStart === "number" && fragStart >= breakAtS) return;
          logWarn("HLS", "non-fatal error", {
            type: data.type,
            details: data.details,
            session: sessionId?.substring(0, 8),
            frag: data.frag?.sn,
            httpStatus: data.response?.code,
            ...snapshot(videoRef.current),
          });
          // A fragment that won't parse past the finished point is the end of
          // the title, not a glitch: act on it now, before it turns fatal and
          // the recovery attempts start detaching the picture.
          if (data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR && typeof fragStart === "number") {
            endAtBreak(fragStart);
          }
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (breakAtS !== null) return;
          // A restart that dies before parsing a manifest would otherwise leave
          // this latched, and every later seek would skip the cheap in-place
          // path forever.
          setRestartPending(false);
          logError("HLS", "fatal error", {
            type: data.type,
            details: data.details,
            session: sessionId?.substring(0, 8),
            owner: ownsSessionRef.current,
            host: isHostRef.current,
            httpStatus: data.response?.code,
            url: data.frag?.url ?? data.url,
            ...snapshot(videoRef.current),
          });
          // The bot itself said no (not Discord's 502 for a bot that isn't
          // there) while the connection to the room is down: it is back, and
          // the room is to be joined now, which also says what plays. On 17
          // December Blah asked the old stream's master five times over 13 s,
          // refused each time, and was back in the room 17 s after the server.
          const answered = data.response?.code;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !syncStateRef.current?.connected &&
              (answered === 403 || answered === 404 || answered === 410)) {
            syncActionsRef.current?.reconnectNow();
          }

          // A media error on a stream that uses HEVC, AV1, Opus or FLAC is this
          // device failing to decode what it said it could. Those are only
          // ever sent because this player said yes, so withdrawing that is the
          // fix: the room moves this player onto a stream without them. The
          // recovery below still runs in the meantime, and it is remembered so
          // the next room isn't told so on this device's word either.
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && streamCaps.length) {
            const withdrawn = streamCaps;
            streamCaps = [];
            logWarn("HLS", "a codec won't decode on this device — asking the room for a stream without it", {
              details: data.details,
              codecs: withdrawn.join(","),
            });
            markUnplayable(withdrawn, "decode error");
            syncActionsRef.current?.sendCodecsUnsupported(withdrawn);
          }

          // A minute without a fatal error is a fresh episode of trouble, and
          // earns the rebuild budgets back.
          if (Date.now() - lastFatalErrorAtRef.current > FATAL_ERROR_RESET_MS) {
            retryCountRef.current = 0;
            recoveryAttemptRef.current = 0;
          }
          lastFatalErrorAtRef.current = Date.now();

          // A copy's piece after its group's first that won't parse was read
          // without the piece before it: it is never the end. Its group is
          // loaded again from the keyframe piece, as after a skip. On 7
          // December Coyote vs. Acme's frag 1566, the second piece of the group
          // at 5749.37 s, failed on four players at once, and each ended the
          // film there, 7 minutes before its end, as a broken tail.
          if (
            data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR
            && typeof data.frag?.start === "number"
            && !opensOnKeyframe(data.frag.url)
          ) {
            logEvent("HLS", "a piece wouldn't parse on its own: loading its group again from the keyframe", {
              frag: data.frag.sn,
              fragStartS: Number(data.frag.start.toFixed(2)),
            });
            loadNextFromKeyframe(hls);
            return;
          }
          // Past the finished point, a fragment that won't parse is the blank
          // tail of a stream that stopped short — see endAtBreak. No recovery
          // brings it back, and each attempt detaches the picture.
          if (
            data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR
            && typeof data.frag?.start === "number"
            && endAtBreak(data.frag.start)
          ) return;

          // MEDIA_ERROR: hls.js's own recovery, escalating and then giving up.
          //
          // This used to call recoverMediaError() unconditionally and return,
          // with no counter — the only error class here without one. A buffer
          // that stays broken then recovers, fails, recovers, forever, logging
          // each round and never reaching the teardown path below that would
          // restart the transcode and actually fix it. The escalation (swap the
          // audio codec on the second try) is hls.js's own documented sequence.
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            const sinceLast = Date.now() - lastMediaErrorAtRef.current;
            // A fresh episode of trouble rather than the same one repeating —
            // a stream that ran clean for a minute has earned a full budget.
            if (sinceLast > MEDIA_ERROR_RESET_MS) mediaErrorCountRef.current = 0;
            lastMediaErrorAtRef.current = Date.now();
            mediaErrorCountRef.current++;

            if (mediaErrorCountRef.current <= MAX_MEDIA_ERROR_RECOVERIES) {
              logWarn("HLS", "recoverMediaError", {
                details: data.details,
                attempt: mediaErrorCountRef.current,
                max: MAX_MEDIA_ERROR_RECOVERIES,
                swapAudioCodec: mediaErrorCountRef.current > 1,
              });
              if (mediaErrorCountRef.current > 1) hls.swapAudioCodec();
              hls.recoverMediaError();
              return;
            }
            logError("HLS", "media error recovery exhausted, falling through to restart", {
              details: data.details,
              attempts: mediaErrorCountRef.current,
            });
            // Falls through to the viewer-retry / host-recovery paths below,
            // which rebuild the pipeline instead of nudging the same broken one.
          }

          // A manifest that never arrived. startLoad() has nothing to restart —
          // it resumes loading the levels a parsed manifest listed, and there
          // are none — so this spun for good: Project Hail Mary, popped out on
          // 28 October, lost its first request to "Failed to fetch" and nothing
          // ever asked again. Ask again, a little later each time; past the
          // budget, the paths below rebuild the stream.
          const manifestMissing = data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR
            || data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT
            || data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR;
          if (manifestMissing && networkRetryRef.current < MAX_NETWORK_RETRIES) {
            networkRetryRef.current++;
            const inMs = Math.min(4000, 500 * 2 ** (networkRetryRef.current - 1));
            logWarn("HLS", "the stream's manifest didn't load, asking again", {
              attempt: networkRetryRef.current,
              max: MAX_NETWORK_RETRIES,
              details: data.details,
              httpStatus: data.response?.code,
              inMs,
            });
            setTimeout(() => {
              if (mounted && hlsRef.current === hls) hls.loadSource(url);
            }, inMs);
            return;
          }

          // A segment that won't load, failing again after startLoad: asking
          // for it once more gets the same answer. A rebuild makes the
          // stream's segments again — see lib/segmentRetry.
          const sn = typeof data.frag?.sn === "number" ? data.frag.sn : null;
          const { fragLoad, failedAgain } = fragLoadFailure(data.details, sn,
            lastFatalFragRef.current?.hls === hls ? lastFatalFragRef.current.sn : null);
          if (fragLoad && sn !== null) lastFatalFragRef.current = { hls, sn };
          if (failedAgain) {
            logWarn("HLS", "the same segment failed to load again, rebuilding the stream", {
              sn, fragStartS: data.frag?.start, httpStatus: data.response?.code, details: data.details,
              owner: ownsSessionRef.current,
            });
          }

          // The bot out of reach, or this stream being replaced under the
          // picture (ridingOut): a segment failing then is the bot, not the
          // stream. What is held plays on, and loading goes on when the bot
          // is back — the room's stream carried on into, or this one again
          // (rodeOutRef) — rather than a rebuild that throws the picture
          // away. On 17 December Blah, the server restarting, held 45 s.
          if (fragLoad && data.type === Hls.ErrorTypes.NETWORK_ERROR && ridingOut() &&
            bufferAheadSeconds(video) > CARRY_ON_LAST_S) {
            if (!rodeOutRef.current) {
              logWarn("HLS", "the bot can't be reached: playing on from what this player holds", {
                sn, httpStatus: data.response?.code, connected: syncStateRef.current?.connected ?? false,
                serverRestarted: syncStateRef.current?.serverRestartedAt != null,
                ...snapshot(video),
              });
            }
            rodeOutRef.current = { hls, since: Date.now() };
            hls.stopLoad();
            return;
          }

          // NETWORK_ERROR: try hls.startLoad() first (transient failures)
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !failedAgain && networkRetryRef.current < MAX_NETWORK_RETRIES) {
            networkRetryRef.current++;
            logWarn("HLS", "network retry via startLoad", {
              attempt: networkRetryRef.current,
              max: MAX_NETWORK_RETRIES,
              details: data.details,
            });
            hls.startLoad();
            return;
          }

          // Anything else that can't be recovered, with the title as good as
          // over: rebuilding would only replay the same break, so the title
          // ends there instead — at the fragment that failed, which hls.js can
          // have reached two minutes ahead of the playhead, or else the playhead.
          // Everyone on the stream hits the same break, so each client ends on
          // its own, as with `ended`. Not a segment that didn't load: that is
          // the way to the bot failing, not the stream ending, and a rebuild
          // fetches it again — until the rebuilds run out.
          const rebuildsLeft = ownsSessionRef.current ? recoveryAttemptRef.current < MAX_RECOVERY_ATTEMPTS : retryCountRef.current < MAX_VIEWER_RETRIES;
          if (mayEndAtBreak(fragLoad, rebuildsLeft) && endAtBreak(typeof data.frag?.start === "number" ? data.frag.start : positionForRoom())) return;

          // Viewer: retry by bumping retryKey
          if (!ownsSessionRef.current) {
            if (retryCountRef.current < MAX_VIEWER_RETRIES) {
              retryCountRef.current++;
              logWarn("Viewer", "fatal error, scheduling retry", {
                attempt: retryCountRef.current,
                max: MAX_VIEWER_RETRIES,
                inMs: 2000,
                type: data.type,
              });
              setTimeout(() => {
                if (mounted) setRetryKey((k) => k + 1);
              }, 2000);
            } else {
              logError("Viewer", "retries exhausted, marking stream dead", {
                type: data.type,
                details: data.details,
              });
              if (mounted) setError("This stream could not be loaded. Please go back and open the title again.");
              hlsDeadRef.current = true;
            }
            return;
          }

          // Host: auto-recovery
          if (recoveryAttemptRef.current < MAX_RECOVERY_ATTEMPTS) {
            recoveryAttemptRef.current++;
            const video = videoRef.current;
            // A promoted host (one that didn't mount as host) lands here when the
            // departing host's transcode is torn down on transfer — its own
            // playhead may have drifted from the room. Resume at the room's
            // last-synced position (where the old host actually was) rather than
            // this client's drifted currentTime, so the fresh transcode starts at
            // the right place instead of somewhere ahead of or behind the room.
            const roomPos = syncStateRef.current?.position;
            recoveryPositionRef.current =
              !mountedAsHostRef.current && typeof roomPos === "number" && roomPos > 0
                ? roomPos
                : positionForRoom();

            canvasRef.current = captureFrame(video) ?? canvasRef.current;

            if (mounted) {
              setRecovering(true);
              setError(null);
            }

            logWarn("Host", "stream interrupted, auto-recovery scheduled", {
              attempt: recoveryAttemptRef.current,
              max: MAX_RECOVERY_ATTEMPTS,
              // Which of the two sources the resume position came from — a
              // promoted host trusts room state over its own drifted playhead,
              // and that choice decides where the fresh transcode starts.
              resumeFrom: !mountedAsHostRef.current && typeof roomPos === "number" && roomPos > 0
                ? "roomPosition"
                : "currentTime",
              resumeAtS: recoveryPositionRef.current,
              roomPosS: roomPos ?? "none",
              currentTimeS: video?.currentTime ?? "none",
              lastGoodPosS: lastGoodPositionRef.current,
              inMs: 2000,
            });

            // Wait 2s then restart transcode at saved position
            setTimeout(() => {
              if (!mounted) return;
              pausedAtTeardownRef.current = videoRef.current?.paused ?? null;
              destroyLocal();
              if (sessionIdRef.current && sessionRegisteredRef.current) {
                logEvent("Host", "stopping session for recovery restart", {
                  session: sessionIdRef.current.substring(0, 8),
                  restartAtS: recoveryPositionRef.current,
                });
                pendingStopRef.current = stopSession(sessionIdRef.current, "hls-recovery").catch(() => {});
              }
              sessionIdRef.current = null;
              seekOffsetRef.current = recoveryPositionRef.current;
              setRetryKey((k) => k + 1);
            }, 2000);
          } else {
            // Recovery exhausted — show manual retry
            logError("Host", "recovery exhausted, tearing down", {
              attempts: recoveryAttemptRef.current,
              session: sessionIdRef.current?.substring(0, 8) ?? "none",
              ...snapshot(videoRef.current),
            });
            if (mounted) {
              setError(null);
              setRecovering(false);
              // State, not a ref. The "Stream lost" panel used to be gated on
              // recoveryAttemptRef/sessionIdRef read during render, and mutating
              // a ref schedules nothing — whether the retry button ever appeared
              // depended on some unrelated re-render happening to follow.
              setPlaybackDead(true);
            }
            destroyLocal();
            if (sessionIdRef.current && sessionRegisteredRef.current) {
              pendingStopRef.current = stopSession(sessionIdRef.current, "recovery-exhausted").catch(() => {});
            }
            sessionIdRef.current = null;
          }
        });

        /**
         * Going on into a new stream of this title without a rebuild — see
         * spliceRef. `offsetS`, for a stream this player starts, where it
         * starts; without it, a stream somebody else drives. `seq`: where the
         * new stream numbers its segments from, past the old one's, which
         * hls.js would otherwise take its own for, as loaded already.
         */
        const splice: Splice = async (to) => {
          const startedAt = Date.now();
          const from = sessionIdRef.current;
          const alive = () => mounted && hlsRef.current === hls;
          const heldS = () => bufferAheadSeconds(video);
          const fail = (reason: string, extra: Record<string, unknown> = {}): false => {
            logWarn("HLS", "couldn't go on into the new stream here", {
              reason, to: to.sessionId.substring(0, 8), tookMs: Date.now() - startedAt, ...extra, ...snapshot(video),
            });
            return false;
          };
          const level = hls.levels[hls.currentLevel] ?? hls.levels[hls.loadLevel] ?? hls.levels[0];
          const levelIndex = level ? hls.levels.indexOf(level) : -1;
          const oldDetails = level?.details;
          if (!alive() || !level || levelIndex < 0 || !oldDetails) return fail("no stream here to go on from");
          const own = to.offsetS !== undefined;
          const burned = own ? sessionBurnedRef.current
            : await subtitleToBurn(item.ratingKey, currentSubtitleStreamRef.current ?? subtitleStreamId ?? 0);
          const streamQuality = own ? sessionQualityRef.current : await qualityForStart();
          if (!alive()) return false;
          const masterUrl = new URL(hlsMasterUrl(item.ratingKey, to.sessionId, {
            quality: streamQuality,
            subtitles: burned !== 0,
            offset: to.offsetS,
            audioStreamId: currentAudioStreamRef.current ?? audioStreamId ?? undefined,
            subtitleStreamId: burned,
            mediaIndex: own
              ? mediaIndexRef.current
                ?? (effectiveMediaIndexRef.current.ratingKey === item.ratingKey ? effectiveMediaIndexRef.current.index : undefined)
              : undefined,
            seq: to.seq,
          }), location.href).href;
          const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
          const getText = async (u: string): Promise<{ status: number; text: string }> => {
            try {
              const r = await fetch(u, { headers, cache: "no-store" });
              return { status: r.status, text: r.ok ? await r.text() : "" };
            } catch {
              return { status: 0, text: "" };
            }
          };
          // Its master. Refused while this player's connection to the room is
          // made again: the bot gives a stream only to somebody in a room.
          let master = await getText(masterUrl);
          for (let tries = 1; master.status !== 200; tries++) {
            if (!alive()) return false;
            if (tries >= 7 || heldS() < CARRY_ON_LAST_S) return fail("its master didn't come", { status: master.status, tries });
            await waitMs(Math.min(2000, 300 * 2 ** (tries - 1)));
            master = await getText(masterUrl);
          }
          const variant = firstVariantOf(master.text, masterUrl);
          if (!variant) return fail("its master lists no stream");
          const codecsNow = (level.attrs as { CODECS?: string } | undefined)?.CODECS ?? null;
          const same = (c: string | null) => c?.replace(/\s+/g, "").toLowerCase() ?? null;
          if (variant.codecs && codecsNow && same(variant.codecs) !== same(codecsNow)) {
            return fail("a stream of another kind", { was: codecsNow, now: variant.codecs });
          }
          // Its playlist, once it lists the segment the picture held runs out in.
          let details: LevelDetails | null = null;
          let atS = 0;
          for (;;) {
            const got = await getText(variant.url);
            if (!alive()) return false;
            atS = video.currentTime + heldS();
            if (got.status === 200 && got.text.includes("#EXTINF")) {
              const parsed = M3U8Parser.parseLevelPlaylist(got.text, variant.url, levelIndex,
                "main" as Parameters<typeof M3U8Parser.parseLevelPlaylist>[3], 0, null);
              if (parsed.fragments.some((f) => !f.gap && f.start <= atS + 0.01 && atS < f.start + f.duration)) {
                details = parsed;
                break;
              }
              if (!parsed.live) return fail("its playlist doesn't reach the end of the picture held", { atS: Number(atS.toFixed(2)) });
            } else if (got.status !== 0 && got.status !== 404 && got.status !== 503) {
              return fail("its playlist didn't come", { status: got.status });
            }
            if (heldS() < CARRY_ON_LAST_S) return fail("the picture held ran short while it was made", { atS: Number(atS.toFixed(2)) });
            if (Date.now() - startedAt > CARRY_ON_MAX_MS) return fail("it took too long", { atS: Number(atS.toFixed(2)) });
            await waitMs(1000);
          }
          // The same kind of segment, MPEG-TS or fragmented MP4, and laid out
          // in film time like the old: where it says its first picture is,
          // near where it was asked to start.
          const firstOld = oldDetails.fragments.find((f) => !f.gap);
          const firstNew = details.fragments.find((f) => !f.gap);
          if (!firstNew || !!firstOld?.initSegment !== !!firstNew.initSegment) {
            return fail("a stream of another kind", { container: firstNew?.initSegment ? "fmp4" : "ts" });
          }
          if (own && Math.abs(firstNew.start - (to.offsetS ?? 0)) > 30) {
            return fail("its playlist isn't laid out in the film's time", { firstS: firstNew.start, askedS: to.offsetS });
          }
          if (details.startSN <= oldDetails.endSN) {
            return fail("its segments are numbered as the old one's", { firstSn: details.startSN, oldEndSn: oldDetails.endSN });
          }
          // Into it. hls.js asks for the new playlist as this level's and goes
          // on from the end of what the browser holds; the picture plays on.
          hls.stopLoad();
          segmentLoaderRef.current?.forgetFrom(atS);
          (level.url as string[])[0] = variant.url;
          level.details = undefined;
          const loaded = new Promise<boolean>((resolve) => {
            const onLoaded = (_e: unknown, data: { level: number }) => {
              if (data.level !== levelIndex) return;
              clearTimeout(timer);
              hls.off(Hls.Events.LEVEL_LOADED, onLoaded);
              resolve(true);
            };
            const timer = setTimeout(() => {
              hls.off(Hls.Events.LEVEL_LOADED, onLoaded);
              resolve(false);
            }, 10_000);
            hls.on(Hls.Events.LEVEL_LOADED, onLoaded);
          });
          rodeOutRef.current = null;
          hls.startLoad(video.currentTime, true);
          if (!(await loaded)) return fail("its playlist didn't load in the player");
          if (!alive()) return false;
          sessionIdRef.current = to.sessionId;
          setActiveSessionId(to.sessionId);
          sessionRegisteredRef.current = true;
          sessionStartOffsetRef.current = firstNew.start;
          forgottenSessionRef.current = null;
          logEvent("HLS", "went on into the new stream, without a rebuild", {
            from: from?.substring(0, 8) ?? "none",
            to: to.sessionId.substring(0, 8),
            fromS: Number(atS.toFixed(2)),
            tookMs: Date.now() - startedAt,
            ...snapshot(video),
          });
          return true;
        };
        ownSplice = splice;
        spliceRef.current = splice;

        // This is the moment the server first hears about the session. Before
        // it, the id exists only in this tab — DELETEing it just makes the
        // server look up something it has never seen.
        sessionRegisteredRef.current = true;
        hls.loadSource(url);
        /**
         * A place given to the element before the last stream had shown
         * anything is still its place: with nothing loaded, setting it says
         * where whatever loads next is to begin. Next pressed while a skip was
         * loading left 4112 s on it for an episode starting at 0, past the end
         * of what its playlist listed yet, which hls.js takes for a live
         * stream fallen behind and jumps to near the end of: four episodes
         * running began 31 s in, 11 to 31 s after they were asked for (live,
         * 22 December). Where this one begins is decided as its manifest comes.
         */
        if (video.readyState === HTMLMediaElement.HAVE_NOTHING && video.currentTime > 0) {
          logEvent("HLS", "letting go of the last stream's place, which nothing was shown of", {
            session: sessionId?.substring(0, 8),
            wasS: Number(video.currentTime.toFixed(2)),
            startOffsetS: startOffset,
          });
          video.currentTime = 0;
        }
        hls.attachMedia(video);

        // Buffering indicator events
        const onWaiting = () => {
          // With the video in hand and all in one piece it isn't waiting for
          // data: this device stopped giving it time — Discord in the
          // background, or the computer busy. On 21 December a viewer away
          // from Discord, its page drawing 17 times a second and standing
          // still for up to a second, stopped so for 408 ms with 98 s loaded,
          // and had the loading screen put up and buffering counted for it.
          // Its last frame stays up instead, unless it goes on (the poll's
          // starved check), and it is said as what it is.
          if (!video.paused && !video.seeking && streamShownRef.current && video.buffered.length === 1 &&
              bufferAheadSeconds(video) >= HELD_UP_WITH_S) {
            logWarn("Video", "held up by this device, with the video loaded", {
              ...snapshot(video), hidden: document.hidden, focused: document.hasFocus(),
            });
            return;
          }
          logWarn("Video", "waiting (buffer starved)", snapshot(video));
          // Now, not at the next quarter second: the next piece may be in by then.
          if (isHostRef.current && !video.paused && ranOutOfHeavy(video)) steerHostRef.current(true, 0);
          // A stop while playing, for Stats for nerds — not a seek's wait.
          const stalls = stallStatsRef.current;
          if (stalls.key !== itemRef.current.ratingKey) Object.assign(stalls, { key: itemRef.current.ratingKey, count: 0, totalMs: 0, since: 0 });
          if (!video.paused && !video.seeking && !stalls.since) {
            stalls.count++;
            stalls.since = performance.now();
          }
          // And one in this stream's first seconds, its start's (startRef).
          const start = startRef.current;
          if (start?.playingAt && !start.stopSince && !video.paused && !video.seeking &&
              Date.now() - start.playingAt < START_WATCH_S * 1000) {
            start.stops++;
            start.stopSince = Date.now();
          }
          // Not for a seek inside the buffer, which is over in a moment: its
          // `waiting` flashed the loading screen over every such skip. One
          // that doesn't get going is caught by the poll's starved check.
          if (!video.paused && !(video.seeking && pictureHeldAt(video, video.currentTime))) setBuffering(true);
        };
        const onPlaying = () => {
          logEvent("Video", "playing", snapshot(video));
          const stalled = stallStatsRef.current;
          if (stalled.since) {
            stalled.totalMs += performance.now() - stalled.since;
            stalled.since = 0;
          }
          const start = startRef.current;
          if (start?.stopSince) {
            start.stoppedMs += Date.now() - start.stopSince;
            start.stopSince = 0;
          }
          if (isHostRef.current && hostSeekBeatRef.current && Date.now() - hostSeekBeatRef.current < 20_000) {
            hostSeekBeatRef.current = 0;
            sendHostHeartbeatRef.current();
          }
          const firstPicture = !streamShownRef.current;
          // Somewhere nobody here has seen, and the room gone on without it — see newPlaceRef.
          const unseen = firstPicture || newPlaceRef.current;
          const late = wentOnWithoutRef.current;
          newPlaceRef.current = false;
          wentOnWithoutRef.current = false;
          if (firstPicture) {
            setStreamShownAt(streamBuiltAtRef.current);
            streamShownAtMsRef.current = Date.now();
          }
          streamShownRef.current = true;
          coverStart();
          noteGoodPosition(video);
          pictureShownRef.current = true;
          /**
           * Whether this picture is being moved on to the room before it is
           * watched (below). The loading screen stays up over it until the
           * picture where the room is plays, or the wait past it takes over:
           * dropped here, the old place played a moment and then jumped — on
           * 21 October a viewer's film started 6 s behind the room, played
           * two seconds of it, stopped, and jumped twelve.
           */
          let movedOn = false;
          /** Held on its frame till it can step to the room (holdForStep): the loading screen stays up. */
          let heldForStep = false;
          // First frames after joining a stream in progress. Everything between
          // the seek above and this moment — manifest, segments, decode — the
          // room spent playing, and this client spent buffering. One correction,
          // then the ordinary drift handling takes over.
          if (joinSettleRef.current) {
            joinSettleRef.current = false;
            const sync = syncStateRef.current;
            // Anyone who just rebuilt into a running timeline, host included —
            // the seek above aimed at the clock, this closes whatever the
            // startup cost on top of it.
            const behindS = sync?.playing ? roomPositionNow(sync) - video.currentTime : 0;
            // Further behind than the room's tolerance: to the room before
            // anything of it is seen — where it will be once the seek there
            // is done, if it is held here, else a little past it to wait
            // (catchUpWithRoom). Settled onto the room's own place instead,
            // as it was within 0.75 s, it landed as far behind as its seek
            // took: on 11 December a viewer joined 3.26 s behind, settled
            // forward, and played on 0.51 s behind — the seek alone took 0.8
            // s — for the next 40 s and more.
            const catchesUp = !!sync?.playing && !isHostRef.current && behindS > SYNC_TOLERANCE_S;
            if (sync?.playing && !isHostRef.current) {
              // In step or catching up, and what said so: how long its picture
              // took, how far the room had gone on meanwhile, how much of where
              // it is had come in, and how fast (joinLeadS).
              const roomS = roomPositionNow(sync);
              const speed = networkBytesPerSRef.current;
              logEvent("Sync", catchesUp
                ? "joined behind the room: catching up with it"
                : "joined in step with the room", {
                pictureAfterS: Number(((Date.now() - streamBuiltAtRef.current) / 1000).toFixed(1)),
                behindS: Number(behindS.toFixed(2)),
                heldAtRoomS: Number(coveredAheadS(roomS, [...bufferedRanges(video.buffered), ...heldRanges(engineHeldRef.current)]).toFixed(1)),
                lastSegmentMs: networkSegmentMsRef.current !== null ? Math.round(networkSegmentMsRef.current) : "none from the bot",
                ...(speed ? { Mbps: Number(((speed * 8) / 1e6).toFixed(1)) } : {}),
              });
            }
            if (catchesUp) {
              // Past the room to wait for it when it isn't held here, as any
              // catch-up does: stepped to the edge of what it held instead, it
              // played the half second left there, stopped for the rest, and
              // was jumped again.
              // A moment behind, inside what it holds or not at all: the
              // settling below closes the rest within what it has.
              movedOn = catchUpWithRoom("its first picture came in after the room had gone on from it", false, true, behindS < LATE_START_S);
            }
            if (movedOn) {
              // Gone to the room.
            } else if (sync && sync.playing && !(isHostRef.current && rebuildHoldRef.current !== null)) {
              // Not a host the room has waited for, where its picture was
              // (rebuildHoldRef): there is no startup to close.
              const target = roomPositionNow(sync);
              // No further than this player has buffered. Jumping past it — on
              // the very first frames, with one segment in — sent the player
              // "seeking" into a segment it didn't have, and one viewer sat
              // there for twenty-five seconds. Whatever is left over the
              // ordinary drift handling closes.
              //
              // And only ever forward. A room behind this player is waited
              // for, by the drift handling, rather than gone back to: going
              // back replays what was just shown — and once undid a jump over
              // a hole, putting the player in front of it again.
              const reachable = target > DRIFT_THRESHOLD_S
                ? settleForward(video.currentTime, bufferAheadSeconds(video), target, JOIN_SETTLE_TOLERANCE_S)
                : null;
              if (reachable !== null) {
                logEvent("Sync", "settling onto the room after joining", {
                  fromS: video.currentTime,
                  toS: reachable,
                  behindS: reachable - video.currentTime,
                  ...(reachable < target ? { roomS: target } : {}),
                });
                resetPlaybackRate(video);
                video.currentTime = reachable;
                movedOn = true;
              }
            }
          } else if (!isHostRef.current) {
            // A stream whose first picture came in after the room had started
            // without it — the room waits for the host's picture alone — and
            // behind it by more than its tolerance: to where the room is, once,
            // before anything else of it has been seen (limitS, below).
            //
            // And a picture that came in after a skip, once the room had run on
            // from it further than the soft sync closes: the heartbeat jumped it
            // a few seconds later anyway, after it had played some of where it
            // was (21 October, a viewer's picture 5.7 s behind the room after a
            // skip to 1:00:00 in 1917). Now, before any of it is seen.
            const sync = syncStateRef.current;
            // Before a start dated for the host's picture, ahead by the time
            // still to go (roomPositionNow, roomStartsInS).
            const startsInS = sync?.ratingKey === itemRef.current.ratingKey ? roomStartsInS(sync) : 0;
            const behindS = sync?.playing && !sync.hostWaiting && sync.ratingKey === itemRef.current.ratingKey
              ? roomPositionNow(sync) - video.currentTime
              : 0;
            // How far behind it may play on, the soft sync closing the rest
            // (which plays only while the film is quiet, and took three
            // minutes to close 2.3 s on 11 December):
            // - the room's tolerance for a picture nobody here has seen — its
            //   first, or where it was sent (newPlaceRef). A joiner whose wait
            //   ahead of the room ended a moment before its picture came played
            //   on 0.18 s behind, the nudge never closing it (harness "Late
            //   joiner"); a picture where a skip sent it, 0.8 s late, played on
            //   0.79 s behind ("Viewer's picture a little late after a skip");
            // - a second for one that was showing and stopped, the room going
            //   on — past that, one move forward to it, as a viewer whose
            //   picture stops catches up;
            // - and as before for one that came in with the room.
            // A moment behind (under LATE_START_S) it steps there inside what
            // it holds, or plays on: never seconds past the room to wait, for
            // a gap that small (catchUpWithRoom's heldOnly).
            const limitS = unseen ? SYNC_TOLERANCE_S : late ? LATE_START_S : HARD_SYNC_DRIFT_S;
            const why = firstPicture
              ? "its first picture came in after the room had started"
              : "its picture came in after the room had gone on from it";
            // A skip the room went straight on from, the host's word on where
            // its own picture is still to come: the clock is ahead of the room
            // by as long as the host's seek takes, so where the room is isn't
            // known yet — held on this frame till the word comes
            // (judgeOnHostWord). Seconds behind the clock, though, it is
            // behind the room whatever the word.
            const beforeHostWord = !!sync?.playing && !sync.hostWaiting && !firstPicture && unseen && sync.seekReady &&
              !sync.hostMovedSinceSkip && behindS < LATE_START_S && !roomWaitRef.current &&
              hostWordHeldSeqRef.current !== sync.seekSeq;
            if (sync?.playing) {
              logEvent("Sync", beforeHostWord ? "its picture came in before the host's word on where the room is"
                : behindS > limitS ? "its picture came in behind the room" : "its picture came in with the room", {
                behindS: Number(behindS.toFixed(2)),
                limitS,
                ...(unseen ? { unseen } : {}),
                ...(late ? { late } : {}),
                ...(sync.hostWaiting ? { hostWaiting: true } : {}),
              });
            }
            if (beforeHostWord && sync) {
              hostWordHeldSeqRef.current = sync.seekSeq;
              resetPlaybackRate(video);
              video.pause();
              if (hostWordWaitRef.current) clearTimeout(hostWordWaitRef.current.timer);
              hostWordWaitRef.current = {
                at: Date.now(),
                seekSeq: sync.seekSeq,
                why,
                timer: setTimeout(() => judgeOnHostWordRef.current("no word from the host"), HOST_WORD_WAIT_MS),
              };
            } else if (behindS > limitS) {
              // Moved once for this skip, and in behind again by a moment: on
              // from here, the heartbeats closing the rest in a while, rather
              // than a second move straight after the first — one clean move.
              // On 16 December in Discord a viewer moved two and three times in
              // a row after a skip, each landing behind for the decode the move
              // itself took, its picture stood still for 1 s and more.
              const moved = landingMovedRef.current;
              const movedFor = !!moved && !!sync && moved.seq === sync.seekSeq && Date.now() - moved.at < LANDING_MOVED_ONCE_MS;
              if (movedFor && behindS < LATE_START_S) {
                logEvent("Sync", "its picture came in behind the room again after moving for it: on from here, not moving again", {
                  behindS: Number(behindS.toFixed(2)),
                });
              } else {
                // A landing that came in late again goes by the care of a second
                // go (lib/roomWait secondGoLanding), as catchUpAfterStop's does.
                movedOn = catchUpWithRoom(why, !!caughtUpAtRef.current, true, behindS < LATE_START_S);
                if (movedOn) {
                  if (sync) landingMovedRef.current = { seq: sync.seekSeq, at: Date.now() };
                  // A picture that stopped, and came back after the room had gone
                  // on: the wait past the room is still its stall's (forData).
                  if (late && !unseen && roomWaitRef.current) roomWaitRef.current.forData = true;
                } else if (unseen && sync && behindS < LATE_START_S) {
                  // Too little held where the room is to step there yet: held
                  // on this frame, unseen, till it is (holdForStep).
                  resetPlaybackRate(video);
                  video.pause();
                  heldForStep = true;
                  holdForStep(video, why, sync.seekSeq);
                }
              }
            } else if (sync?.playing && !sync.hostWaiting && startsInS > START_STILL_AHEAD_S && -behindS > START_STILL_AHEAD_S &&
              !roomWaitRef.current && lateStartRef.current === null) {
              // In before the room's start, dated for the host's picture: on
              // its first frame till then, rather than that far ahead of it.
              resetPlaybackRate(video);
              video.pause();
              startWithRoom(video, keepsLeadOverRoom(sync) ? startsInS : -behindS, HARD_SYNC_DRIFT_S, "its picture in before the room starts");
            }
          }
          if (movedOn) caughtUpAtRef.current = Date.now();
          else if (!heldForStep) setBuffering(false);
          // Frames are moving again, so the element's own clock is the truth
          // once more and the bar can stop holding the seek target — unless
          // they are the old stream's, a skip's rebuild still to come: the
          // bar held at 0:00 through it on 28 October (see steerHost).
          if (restartTimerRef.current === null && !isRestartPending() && atHeldTarget(video)) setRestartingTo(null);
          setHoldingFrame(false);
        };
        /**
         * A skip to somewhere this player holds nothing of is a start over,
         * as far as downloads go: the segment the picture waits on comes
         * alone, in as many parts as it will go, until there is picture enough
         * to go on with — then those after it two at a time again
         * (coverStart, on FRAG_BUFFERED). Left at two, it shared the
         * connection with the one after it: a minute's skip inside The Bourne
         * Identity sat six seconds on nothing on 11 October, and the player
         * gave up and rebuilt the stream; the test page's took nine.
         */
        /**
         * A skip somewhere the browser's buffer doesn't hold needs room in it
         * for the segment it goes to. Full — 150 MB or so, forty seconds of a
         * heavy copy — the buffer refuses the segment, and hls.js empties it
         * all and loads again: casey's rewind of twenty seconds on 13
         * October took 2.7 s that way, with the room waiting, for picture the
         * segment loader had in memory all along. So what it holds ahead of
         * the place the skip goes to, and well behind it, goes first. The
         * loader keeps all of it (ENGINE_MEMORY_MIB), and hands it back in a
         * moment when the picture gets there.
         */
        const freeRoomFor = (t: number) => {
          if (isPositionBuffered(video, t)) return;
          const ranges = bufferedRanges(video.buffered);
          // A skip, not hls.js stepping over a gap a moment wide.
          if (ranges.length === 0 || ranges.some(([start, end]) => t >= start - 0.5 && t <= end + 0.5)) return;
          // Nor a step into the segment that runs on from what is held, which
          // hls.js may be putting in that moment: cut from its start, it was
          // taken out half put in, and hls.js sat on it. On 16 December a
          // viewer whose picture had stopped caught up a second, into the
          // segment that had just come; the cut took the buffer back from
          // 196.23 s to 195.94, nothing came for 4.5 s, and its next go went
          // 10.8 s past the room (harness "Landing after a slow skip").
          const into = levelFragments(hls)?.find((f) => t >= f.start && t < f.start + f.duration);
          if (into && ranges.some(([start, end]) => into.start <= end + 0.5 && into.start + into.duration >= start)) return;
          // Everything ahead of where it goes: kept, the twenty seconds after it
          // met what was fetched again with a hole (lib/bufferTrim).
          const from = skipCutS(keyframeGroups(levelFragments(hls)), t);
          // Not when what it holds runs to the end of the film: the browser
          // has been told the stream is complete then, and with all of it
          // gone and nothing yet where the skip went, it took the playhead to
          // be at the end — it went there and the title finished, for the
          // room. A rewind of fifty seconds in the last two minutes of the
          // test film did that (harness "Rewind", 11 December). Kept, the
          // place it goes is fetched in front of it, and at most where the
          // two meet the picture waits a moment.
          const frags = levelFragments(hls);
          const lastFrag = frags?.[frags.length - 1];
          const complete = !!lastFrag && hls.levels[hls.currentLevel]?.details?.live === false;
          const toTheEnd = complete && ranges[ranges.length - 1][1] >= lastFrag.start + lastFrag.duration - 0.5;
          if (!toTheEnd && ranges[ranges.length - 1][1] > from) {
            hls.trigger(Hls.Events.BUFFER_FLUSHING, { startOffset: from, endOffset: Number.POSITIVE_INFINITY, type: null });
          }
          const behind = backCutS(hls, t, t - backWindowRef.current);
          if (behind !== null && ranges[0][0] < behind - BUFFER_TRIM_SLACK_S) {
            hls.trigger(Hls.Events.BUFFER_FLUSHING, { startOffset: 0, endOffset: behind, type: null });
          }
        };
        // A seek to picture held here, timed — see seekLeadS and seeksSlow.
        // One given up for another after a second or more counts as that
        // long: on a slow decoder the catch-up after it gave them all up.
        heldSeekRef.current = null;
        /** Where the picture was, as last seen out of a seek: a skip's from — see onSeeking. */
        let playheadBeforeSeekS = video.currentTime;
        const onSeeking = () => {
          newPlaceRef.current = true;
          seeksSeenRef.current++;
          const before = heldSeekRef.current;
          const beforeMs = before && !before.untimed ? performance.now() - before.at : 0;
          if (beforeMs >= SLOW_SEEK_MS) {
            seeksMsRef.current = rememberSeekMs(seeksMs(), beforeMs);
            seekCostsRef.current = rememberSeekCost(seekCosts(), beforeMs, before!.fromKeyS);
          }
          const t = video.currentTime;
          const heldHere = pictureHeldAt(video, t);
          const frag = heldHere ? keyframeGroups(levelFragments(hls))?.find((f) => t >= f.start && t < f.start + f.duration) : undefined;
          // Timed only into the browser's own buffer, whatever the room is
          // doing: one into what the loader holds waits on its hand-over too,
          // and was taken for the decoder (lib/roomWait TimedSeek).
          heldSeekRef.current = heldHere
            ? { t, at: performance.now(), fromKeyS: frag ? t - frag.start : null, untimed: !isPositionBuffered(video, t) }
            : null;
          if (mounted) freeRoomFor(video.currentTime);
          if (!mounted || !inParts || !startCovered) return;
          if (pictureHeldAt(video, video.currentTime)) return;
          logEvent("Load", manyAtOnce !== null ? "a skip to somewhere not held here: its segments first" : "a skip to somewhere not held here: its segment downloads alone", {
            atS: Number(video.currentTime.toFixed(2)),
          });
          timeSegmentsAfterSkip();
          // hls.js gives up the segment it is loading when the picture skips
          // past it, not when it skips back before it (hls.js 1.6,
          // onMediaSeeking's pastFragment): it went on loading the old place,
          // and asked for the skip's own segment only once that was in. On 16
          // December in Discord a viewer's skip back waited 15 s on one coming
          // from Discord's cache at 0.3 MB/s, and the host's 2.1 to 2.8 s on
          // 10 to 14 MB of the old place, the room waiting. Its loading starts
          // again here, the old segment let go: nothing waits on it, and the
          // loader calls it off (lib/segmentLoader).
          // Back, and hls.js waiting on a segment past the new place, under way
          // or not yet (a viewer trailing another player at its Cloudflare
          // location holds one back for it: the viewer's skip back at 19:20
          // on 16 December started its old 10.9 MB segment 0.1 s after the
          // skip). A skip forward hls.js handles itself, and one past the new
          // place is then only the next to come.
          const skippedBack = video.currentTime < playheadBeforeSeekS - HLS_LOOKUP_TOLERANCE_S &&
            loader.waitedOn().some((seg) => seg.startTime - HLS_LOOKUP_TOLERANCE_S > video.currentTime);
          if (skippedBack) {
            logEvent("Load", "a skip back before the segment loading: its loading starts again here", {
              atS: Number(video.currentTime.toFixed(2)),
              fromS: Number(playheadBeforeSeekS.toFixed(2)),
            });
            hls.stopLoad();
            hls.startLoad(video.currentTime);
          }
          startCovered = false;
          applyHttpSlots();
        };
        const onSeeked = () => {
          const held = heldSeekRef.current;
          heldSeekRef.current = null;
          const heldSeekMs = held && Math.abs(video.currentTime - held.t) < 0.5 ? Math.round(performance.now() - held.at) : null;
          if (heldSeekMs !== null && held && !held.untimed && seekTimed(held.fromKeyS)) {
            seeksMsRef.current = rememberSeekMs(seeksMs(), heldSeekMs);
            seekCostsRef.current = rememberSeekCost(seekCosts(), heldSeekMs, held.fromKeyS);
          }
          logEvent("Video", "seeked", { ...snapshot(video), ...(heldSeekMs !== null ? { heldSeekMs } : {}) });
          noteGoodPosition(video);
          if (!video.paused) setBuffering(false);
          // Landed, with a picture: the bar can go by the element again, as
          // it does on `playing` — which a skip inside the buffer that never
          // stopped playing doesn't send.
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && isPositionBuffered(video, video.currentTime) &&
              restartTimerRef.current === null && !isRestartPending() && atHeldTarget(video)) {
            setRestartingTo(null);
          }
          tellRoomAtOnce();
        };
        /**
         * A host the room waits for, its picture in where it went: said to the
         * room now, not on the next tick of the quarter-second poll (steerHost).
         * On 16 December the host's picture was in 0.48 s after a rewind into
         * what its loader held, and the room ran 0.25 s after that, on the
         * tick (harness "Rewind").
         */
        const tellRoomAtOnce = () => {
          if (isHostRef.current && syncStateRef.current?.hostWaiting) steerHostRef.current(false, 0);
        };
        const onCanPlay = () => tellRoomAtOnce();
        // Cheap and frequent — this is what keeps the resume fallback current
        // between the coarser events above.
        const onTimeUpdate = () => {
          noteGoodPosition(video);
          if (!video.seeking) playheadBeforeSeekS = video.currentTime;
        };
        // The element's own failure and end-of-stream events. hls.js doesn't
        // surface all of these, and a `stalled` or `emptied` with no
        // corresponding HLS error is exactly the case the log couldn't explain
        // before: something detached the media without going through the error
        // handler above.
        const onStalled = () => logWarn("Video", "stalled (no data from network)", snapshot(video));
        const onSuspend = () => logEvent("Video", "suspend", snapshot(video));
        const onEmptied = () => logWarn("Video", "emptied (media detached)", snapshot(video));
        const onAbort = () => logWarn("Video", "abort", snapshot(video));
        const onEnded = () => logEvent("Video", "ended", snapshot(video));
        const onError = () => logError("Video", "element error", snapshot(video));
        const onPause = () => logEvent("Video", "pause", snapshot(video));

        video.addEventListener("waiting", onWaiting);
        video.addEventListener("playing", onPlaying);
        video.addEventListener("seeking", onSeeking);
        video.addEventListener("seeked", onSeeked);
        video.addEventListener("canplay", onCanPlay);
        video.addEventListener("timeupdate", onTimeUpdate);
        video.addEventListener("stalled", onStalled);
        video.addEventListener("suspend", onSuspend);
        video.addEventListener("emptied", onEmptied);
        video.addEventListener("abort", onAbort);
        video.addEventListener("ended", onEnded);
        video.addEventListener("error", onError);
        video.addEventListener("pause", onPause);
        bufferCleanupRef.current = () => {
          video.removeEventListener("waiting", onWaiting);
          video.removeEventListener("playing", onPlaying);
          video.removeEventListener("seeking", onSeeking);
          video.removeEventListener("seeked", onSeeked);
        video.removeEventListener("canplay", onCanPlay);
          video.removeEventListener("timeupdate", onTimeUpdate);
          video.removeEventListener("stalled", onStalled);
          video.removeEventListener("suspend", onSuspend);
          video.removeEventListener("emptied", onEmptied);
          video.removeEventListener("abort", onAbort);
          video.removeEventListener("ended", onEnded);
          video.removeEventListener("error", onError);
          video.removeEventListener("pause", onPause);
        };
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        const token = getSessionToken();
        const sep = url.includes("?") ? "&" : "?";
        const nativeUrl = token ? `${url}${sep}token=${encodeURIComponent(token)}` : url;
        sessionRegisteredRef.current = true; // same registration point as loadSource above
        video.src = nativeUrl;
        const onLoaded = () => {
          if (!mounted) return;
          video.play().catch((err) => console.warn("Autoplay prevented:", err));
          announceStream(sessionId!, startOffset, sessionOwner);
        };
        video.addEventListener("loadedmetadata", onLoaded, { once: true });
      } else {
        setError("HLS playback is not supported in this browser");
        return;
      }

      // Only the session owner pings to keep the transcode alive.
      // Fire immediately to send the first timeline update ASAP — Plex
      // throttles HTTP segment delivery until it knows our playback position.
      if (sessionOwner) {
        // This assignment is unguarded, so if the promotion effect started an
        // interval while start() was still awaiting above, that one is orphaned
        // here and keeps pinging forever. Symptom in the server log: two ping
        // cadences for one session. Flagged rather than silently overwritten so
        // it's attributable if it shows up.
        if (pingIntervalRef.current !== null) {
          logWarn("Ping", "overwriting an existing ping interval (previous one is orphaned)", {
            session: sessionIdRef.current?.substring(0, 8) ?? "none",
          });
        }
        if (sessionIdRef.current) {
          // Immediately, to get Plex's keep-alive clock running — but with no
          // position. Nothing is attached yet, and the 0 this used to send
          // became the anchor every later ping was compared against, so the
          // first real one read as a jump of the whole film.
          pingSession(sessionIdRef.current).catch(console.error);
        }
        pingIntervalRef.current = setInterval(() => {
          if (!sessionIdRef.current) return;
          const v = videoRef.current;
          /**
           * Report a playhead only when there is one.
           *
           * Plex throttles how far ahead it transcodes to what the client says
           * it has reached, so this is not a diagnostic — it steers the
           * encoder. A client between rebuilds has an element with no media and
           * a currentTime of 0, and sending that told Plex the viewer had gone
           * back to the start of the film. Seen twice in one three-minute
           * session, as `position jumped without restart … toS=0`.
           *
           * The keep-alive still goes out: that is what stops Plex reaping the
           * transcode while somebody is walking back into the player. Omitting
           * the time leaves the server's timeline update alone rather than
           * writing a wrong one.
           */
          const playhead =
            v && v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? v : null;
          const pinged = sessionIdRef.current;
          pingSession(
            pinged,
            playhead ? playhead.currentTime * 1000 : undefined,
            playhead ? !playhead.paused : undefined,
            playhead ? bufferAheadSeconds(playhead) : undefined,
          ).then((answer) => onPingAnswer(pinged, answer.known)).catch(console.error);
        }, PING_INTERVAL_MS);
      }

      // Host: heartbeat every 5s (guard against double-start if promotion effect already set one)
      if (isHostRef.current && heartbeatIntervalRef.current === null) {
        heartbeatIntervalRef.current = setInterval(() => sendHostHeartbeatRef.current(), HEARTBEAT_INTERVAL_MS);
      }

      // Periodic health sample. Everything else here is edge-triggered, so
      // without this a stream that degrades slowly (buffer draining over a
      // minute, playback rate drifting) leaves no trace until it finally breaks
      // — and the log jumps from "started" straight to "stopped".
      healthIntervalRef.current = setInterval(() => {
        const v = videoRef.current;
        if (!v) return;

        // Reclaim media outside the window before sampling, so the numbers
        // logged below describe the buffer we intend to hold rather than
        // whatever accumulated. Belt and braces alongside hls.js's own
        // eviction — the cost of that not firing is the tab dying.
        const activeHls = hlsRef.current;
        if (activeHls && !v.seeking) {
          try {
            const trimmed = trimMediaBuffer(activeHls, v, backWindowRef.current);
            if (trimmed) logEvent("Buffer", "trimmed", trimmed);
          } catch (err) {
            logWarn("Buffer", "trim failed", {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        const amHost = isHostRef.current;
        // Where the room is *now*. `position` alone is the last heartbeat, up to
        // five seconds old, so measuring against it made a client in perfect
        // sync read as anything from 0 to 5s adrift — in the one field you go to
        // when you want to know whether sync is working.
        const sync = syncStateRef.current;
        const roomPos = sync ? roomPositionNow(sync) : null;
        /**
         * Frames put on screen and dropped since the last sample, against how
         * far the clock moved. A picture stuck on one frame while the time
         * runs on — "not buffering, just stuck" — never raises an event of its
         * own, so it is told here: seconds played with next to no frames shown.
         */
        const quality = v.getVideoPlaybackQuality?.();
        const frames = quality ? { shown: quality.totalVideoFrames - quality.droppedVideoFrames, dropped: quality.droppedVideoFrames, at: v.currentTime } : null;
        const lastFrames = frameCountRef.current;
        frameCountRef.current = frames;
        const frameDeltas = frames && lastFrames && frames.shown >= lastFrames.shown
          ? { framesShown: frames.shown - lastFrames.shown, framesDropped: frames.dropped - lastFrames.dropped, playedS: Number((frames.at - lastFrames.at).toFixed(1)) }
          : {};
        // Not across a rebuilt stream, whose count starts again from nothing:
        // both players reported a frozen picture eight seconds after Good Will
        // Hunting's was rebuilt on 12 October, playing fine.
        if (frames && lastFrames && !v.paused && !document.hidden && frames.shown >= lastFrames.shown &&
            frames.at - lastFrames.at >= 3 && frames.at - lastFrames.at <= 12 &&
            frames.shown - lastFrames.shown < 2 * (frames.at - lastFrames.at)) {
          logWarn("Video", "the picture hardly moved while the time ran on", { ...frameDeltas, ...snapshot(v) });
        }
        // The page's own frame rate since the last sample, whether it has
        // focus, its size and where the player is: what held a laptop's page
        // to 15 frames a second on 29 October, the log couldn't say.
        const paintsNow = { paints: paintsRef.current, at: performance.now() / 1000 };
        const lastPaints = healthPaintsRef.current;
        healthPaintsRef.current = paintsNow;
        const partsAverage = takePartsInFlight();
        const pageFps = lastPaints && !v.paused ? paintRate(paintsNow.paints - lastPaints.paints, paintsNow.at - lastPaints.at) : null;
        /**
         * Sound decoded since the last sample, against how far the clock moved.
         *
         * Parasite on 28 October played its picture with no sound after a
         * skip, and nothing in the log could say so: the clock ran, frames
         * came, and the browser raised nothing. Chrome counts the sound it
         * decodes; a stream with sound that decodes none while seconds play is
         * silent for whoever is watching. A boost whose context has stopped is
         * started again — silence too, whether or not sound is still decoded
         * underneath it; otherwise the stream is rebuilt where it is, twice at
         * most, which costs a second and brings the sound back.
         */
        const decoded = (v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount;
        const lastDecoded = audioDecodedRef.current;
        audioDecodedRef.current = typeof decoded === "number" ? { bytes: decoded, at: v.currentTime } : null;
        const audioDelta = typeof decoded === "number" && lastDecoded && decoded >= lastDecoded.bytes
          ? { audioKB: Math.round((decoded - lastDecoded.bytes) / 1024), audioPlayedS: Number((v.currentTime - lastDecoded.at).toFixed(1)) }
          : null;
        const meantToBeHeard = !v.paused && !v.muted && getLevel(v) > 0 && streamHasAudioRef.current;
        if (meantToBeHeard && keepBoostRunning(v)) {
          // Said by keepBoostRunning.
        } else if (meantToBeHeard && audioDelta && audioDelta.audioKB === 0 &&
            audioDelta.audioPlayedS >= 5 && audioDelta.audioPlayedS <= 12) {
          const route = routeOf(v);
          if (activeHls && silentRebuildsRef.current < 2) {
            silentRebuildsRef.current++;
            logWarn("Audio", "no sound decoded while the picture played, rebuilding where it is", {
              ...audioDelta, ...route, attempt: silentRebuildsRef.current, ...snapshot(v),
            });
            activeHls.recoverMediaError();
          } else {
            logWarn("Audio", "no sound decoded while the picture played", { ...audioDelta, ...route, ...snapshot(v) });
          }
        }
        const kept = segmentLoaderRef.current?.storage();
        const edge = edgeTotals();
        logEvent("Health", "sample", {
          session: sessionIdRef.current?.substring(0, 8) ?? "none",
          role: amHost ? "host" : "viewer",
          owner: ownsSessionRef.current,
          roomPosS: roomPos ?? "none",
          // Drift is only meaningful for a viewer. The server excludes the
          // sender from its own broadcast, so the host's copy of the room
          // position is whatever it last *received* — it sits at the session
          // start offset all session and produced readings like driftS=466 on a
          // perfectly healthy stream, which is noise in exactly the log you go
          // to when something is wrong.
          driftS: !amHost && roomPos != null ? v.currentTime - roomPos : "n/a(host)",
          // The browser's buffer and the engine's memory together — the
          // buffer a skip forward lands in. bufAheadS below is the browser's
          // alone, which a heavy stream fills long before this.
          downloadedAheadS: Number(downloadedAheadS().toFixed(1)),
          // Its share of the bot's upload (lib/evenShare): the least of the
          // others' in hand, how far it fetches, and whether it eases off.
          ...(syncStateRef.current?.othersLeastS != null ? { othersLeastS: syncStateRef.current.othersLeastS } : {}),
          ...(fetchCapRef.current !== null ? { capS: fetchCapRef.current } : {}),
          ...(easingOffRef.current ? { easing: true } : {}),
          ...(sync?.hostWaiting ? { roomWaiting: true } : {}),
          ...(amHost && hostHeldRef.current ? { heldForRoom: true } : {}),
          ...frameDeltas,
          ...(pageFps != null ? { pageFps } : {}),
          ...(takePageStalls() ?? {}),
          focused: document.hasFocus(),
          ...(unfocusedRef.current ? { tabbedOut: true } : {}),
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          // Which player is on the screen: the one to touch, or the one to point at.
          layout: window.matchMedia(PHONE_QUERY).matches ? "phone" : HANDHELD ? "tablet" : "desktop",
          ...(isPipRef.current ? { minimized: true } : {}),
          ...(audioDelta ?? {}),
          ...routeOf(v),
          // Received on this stream: the dashboard's data received.
          httpMB: receivedRef.current / 1e6,
          // Downloads coming in at once, on average since the last of these:
          // each runs at about 1 Mbps through Discord's proxy, however many.
          ...(partsAverage >= 0.5 ? { inFlight: Math.round(partsAverage) } : {}),
          // What Discord's cache has handed this page, of all it answered
          // (lib/segmentParts edgeTotals): the rest came from the bot.
          ...(edge.of ? {
            edge: `${edge.hit}/${edge.of} HIT`,
            edgeHitMB: (edge.hitBytes / 1e6).toFixed(1),
            edgeMB: (edge.bytes / 1e6).toFixed(1),
          } : {}),
          ...heapSample(),
          // Where the memory is: what the segment loader keeps, and what is
          // being kept for the page after this one.
          ...(kept ? { engineMB: Math.round(kept.bytes / 1e6), engineSegments: kept.segments } : {}),
          ...keepStats(),
          ...snapshot(v),
        });
        const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
        if (mem && engineMemoryCutMiB === null && mem.usedJSHeapSize > memoryShortAtBytes(mem.jsHeapSizeLimit, MEMORY_SHORT_SHARE)) {
          engineMemoryCutMiB = Math.round(engineMemoryMiB() / 2);
          stopKeepingSegments();
          logWarn("Health", "memory running short: keeping nothing more for the page after this one, and half as much in the segment loader", {
            ...heapSample(),
            engineMiB: engineMemoryCutMiB,
            ...(kept ? { engineMB: Math.round(kept.bytes / 1e6) } : {}),
            ...keepStats(),
          });
        }

        // Stall watchdog. A stall that throws an error is handled by the
        // hls.js ERROR path; this catches the silent one — playback wedged
        // with the buffer parked and nothing logged. When the playhead has
        // not advanced between ticks while the element still believes it is
        // playing and the forward buffer is spent, dump the two states that
        // pin the cause: what the engine last fetched, and what hls.js's
        // stream controller is doing. Logged once per episode.
        const prevTime = lastTickTimeRef.current;
        const advanced = prevTime < 0 || v.currentTime - prevTime > 0.1;
        lastTickTimeRef.current = v.currentTime;
        // currentTime > 1 excludes cold-start pre-roll, where sitting at 0
        // while the first segments arrive is buffering, not a wedge.
        const wedged = v.currentTime > 1 && waitsToPlay(v.paused, amHost && hostHeldRef.current) && !v.seeking
          && !advanced && bufferAheadSeconds(v) < 1;
        if (wedged && !stallLoggedRef.current) {
          stallLoggedRef.current = true;
          const eng = engineLoaderRef.current;
          logWarn("Stall", "playhead wedged with buffer spent", {
            session: sessionIdRef.current?.substring(0, 8) ?? "none",
            role: amHost ? "host" : "viewer",
            // Loader side: has it fetched anything past the buffer edge?
            engStartSeg: eng.lastStartSeg,
            engLoadedSeg: eng.lastLoadedSeg,
            engErrorSeg: eng.lastErrorSeg,
            engLastError: eng.lastError,
            engIdleMs: eng.lastEventAt ? Date.now() - eng.lastEventAt : "n/a",
            engCounts: `start=${eng.starts} loaded=${eng.loaded} err=${eng.errors} abort=${eng.aborts}`,
            // hls.js side: is the stream controller still trying to load?
            ...hlsLoadingState(hlsRef.current),
            ...snapshot(v),
          });
        } else if (advanced) {
          stallLoggedRef.current = false;
        }
      }, HEALTH_SAMPLE_MS);

      /**
       * Get a wedged playhead moving again.
       *
       * The case this exists for: hls.js sitting in FRAG_LOADING on a fragment
       * its loader never delivers. Seen once in a night of logs, at a host
       * handover — stream ownership moves between two clients, the incoming
       * one's source flipped mid-flight, and the fragment under the playhead
       * fell into the gap. The loader had already loaded three segments past
       * it and was idle; hls.js was still waiting for the
       * one it asked for. Twenty-five seconds, ended by nothing in particular.
       *
       * In order, cheapest first, because there is no buffer left to protect at
       * this point:
       *
       *   A hole just ahead — the data after it already buffered — is jumped.
       *   Waiting for the loader to fill it is what never happened.
       *
       *   Otherwise startLoad(playhead) re-points the loader at where we
       *   actually are, which is the documented way out of a stuck fragment
       *   request.
       *
       *   Past MAX_WEDGE_RECOVERIES the stream is rebuilt where it is, the way
       *   the error paths rebuild it. This used to stop there and leave it to
       *   them — but a wedge throws no error, so nothing ever came, and the
       *   picture stayed frozen until somebody closed the player.
       *
       * Not while bytes are still arriving: a big Direct Stream segment on a
       * slow connection takes a while, and restarting the loader under it only
       * starts the wait over. A seek that never completes counts, though —
       * that was the frozen Deadpool: "seeking" for six minutes.
       */
      let stepsOverStall = 0;
      wedgeIntervalRef.current = setInterval(() => {
        const v = videoRef.current;
        const hls = hlsRef.current;
        if (!v || !hls) return;

        const moved = v.currentTime !== wedgeLastPosRef.current;
        wedgeLastPosRef.current = v.currentTime;
        if (moved) stepsOverStall = 0;

        // A seek in front of picture that was there before it landed: no
        // segment arrives to set it off (see stepOntoPicture).
        if (stepOntoPicture(v)) {
          wedgeLastPosRef.current = v.currentTime;
          return;
        }

        // Stopped with the picture buffered in front of it — see
        // STUCK_WITH_BUFFER_NUDGE_S. Acted on at the first look: not having
        // moved since the last one is already two seconds, and with a second
        // or more of picture in hand there is no innocent reason for it. A
        // step a little longer each time it doesn't take, as hls.js does at a
        // hole.
        const stuckWithBuffer = !v.paused && !v.seeking && !moved && v.currentTime > 0 &&
          v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && bufferAheadSeconds(v) >= 1;
        if (stuckWithBuffer) {
          wedgeStuckSinceRef.current = 0;
          wedgeTicksRef.current = 0;
          const step = Math.min(1, STUCK_WITH_BUFFER_NUDGE_S * ++stepsOverStall);
          logWarn("Stall", "stopped with the picture buffered ahead, stepping it on", {
            stepS: Number(step.toFixed(2)),
            attempt: stepsOverStall,
            ...snapshot(v),
          });
          try {
            v.currentTime += step;
            wedgeLastPosRef.current = v.currentTime;
          } catch (err) {
            logWarn("Stall", "stepping on threw", { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // currentTime > 1 excludes cold start, where sitting at zero while the
        // first segments arrive is buffering rather than a wedge. A host held
        // for the room counts as playing: it is paused only until its own
        // picture comes, and the room waits on it. On Verity (18 November) the
        // segment after 7002.5 s never came, the host sat held, and nothing
        // looked, since it was paused: buffering until somebody closed it.
        const stuck = v.currentTime > 1 && waitsToPlay(v.paused, isHostRef.current && hostHeldRef.current)
          && !moved && bufferAheadSeconds(v) < 1;
        if (!stuck) {
          wedgeStuckSinceRef.current = 0;
          wedgeTicksRef.current = 0;
          return;
        }
        if (!wedgeStuckSinceRef.current) wedgeStuckSinceRef.current = Date.now();
        const stuckMs = Date.now() - wedgeStuckSinceRef.current;
        // And a stream resumed part-way in, which starts with the playhead
        // already there: nothing has arrived to be wedged on yet. See
        // WEDGE_COLD_START_GRACE_MS.
        if (v.buffered.length === 0 && stuckMs < WEDGE_COLD_START_GRACE_MS) {
          wedgeTicksRef.current = 0;
          return;
        }
        // A hole with the rest already buffered behind it waits for nothing —
        // see HOLE_JUMP_AFTER_MS — so neither the download grace nor the
        // second look applies to it.
        const holeAhead = nextBufferedStart(v, v.currentTime);
        const jumpNow = holeAhead !== null && holeAhead - v.currentTime <= MAX_HOLE_JUMP_S &&
          stuckMs >= HOLE_JUMP_AFTER_MS;
        const downloading = msSinceBytes(engineLoaderRef.current.lastChunkAt) < WEDGE_CHECK_MS * 2;
        if (!jumpNow && downloading && stuckMs < WEDGE_DOWNLOAD_GRACE_MS) {
          wedgeTicksRef.current = 0;
          return;
        }
        if (!jumpNow && ++wedgeTicksRef.current < WEDGE_CHECKS_BEFORE_ACTING) return;
        wedgeTicksRef.current = 0;

        // Stuck where the picture ran out, with the title as good as over:
        // that is the end of the stream, not a wedge, and no amount of
        // restarting the loader produces frames that don't exist. The last
        // net for a stream that stops short with no sign of it until now.
        // Not while a segment is still being waited for and the stream hasn't
        // been rebuilt here yet: that is the way to the bot failing, which a
        // rebuild gets past (see mayEndAtBreak). On Verity a new stream from
        // just past the stall played on to the end.
        const pictureEnd = pictureEndsAtS(v, v.currentTime);
        const loaderWaiting = hlsLoadingState(hls).hlsState === "FRAG_LOADING"
          || Date.now() - engineLoaderRef.current.lastErrorAt < WEDGE_CHECK_MS * 5;
        const rebuiltHere = wedgeRebuiltAtRef.current !== null && Math.abs(v.currentTime - wedgeRebuiltAtRef.current) < 10;
        const rebuildsLeft = !rebuiltHere && (ownsSessionRef.current
          ? recoveryAttemptRef.current < MAX_RECOVERY_ATTEMPTS : retryCountRef.current < MAX_VIEWER_RETRIES);
        if (pictureEnd !== null && mayEndAtBreak(loaderWaiting, rebuildsLeft) && endTitleAtBreak?.(pictureEnd)) return;

        if (Date.now() - wedgeLastAtRef.current > WEDGE_RESET_MS) {
          wedgeRecoveriesRef.current = 0;
        }
        wedgeLastAtRef.current = Date.now();
        wedgeRecoveriesRef.current++;

        if (wedgeRecoveriesRef.current > MAX_WEDGE_RECOVERIES) {
          wedgeRecoveriesRef.current = 0;
          const at = v.currentTime;
          wedgeRebuiltAtRef.current = at;
          if (ownsSessionRef.current) {
            // Same as the host's recovery restart: a fresh transcode from here.
            logError("Stall", "wedge recovery exhausted, restarting the stream here", {
              session: sessionIdRef.current?.substring(0, 8) ?? "none",
              ...snapshot(v),
            });
            pausedAtTeardownRef.current = v.paused;
            destroyLocal();
            if (sessionIdRef.current && sessionRegisteredRef.current) {
              pendingStopRef.current = stopSession(sessionIdRef.current, "wedge-recovery").catch(() => {});
            }
            sessionIdRef.current = null;
            seekOffsetRef.current = at;
            setRetryKey((k) => k + 1);
          } else if (retryCountRef.current < MAX_VIEWER_RETRIES) {
            retryCountRef.current++;
            logError("Stall", "wedge recovery exhausted, rebuilding the player", {
              attempt: retryCountRef.current,
              max: MAX_VIEWER_RETRIES,
              ...snapshot(v),
            });
            setRetryKey((k) => k + 1);
          } else {
            logError("Stall", "wedge recovery exhausted, and so are the retries", { ...snapshot(v) });
          }
          return;
        }

        const holeEnd = nextBufferedStart(v, v.currentTime);
        const jump = holeEnd !== null && holeEnd - v.currentTime <= MAX_HOLE_JUMP_S;
        logWarn("Stall", jump ? "wedged at a hole in the buffer, jumping it" : "wedged, restarting the loader", {
          attempt: wedgeRecoveriesRef.current,
          max: MAX_WEDGE_RECOVERIES,
          ...(jump ? { toS: Math.round(holeEnd * 100) / 100 } : {}),
          ...hlsLoadingState(hls),
          ...snapshot(v),
        });
        try {
          if (jump) v.currentTime = holeEnd + 0.05;
          else hls.startLoad(v.currentTime);
        } catch (err) {
          logWarn("Stall", "wedge recovery threw", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, WEDGE_CHECK_MS);
    }

    start();

    return () => {
      mounted = false;
      followRoomUntilFirstInRef.current = null;
      // Grab the frame before the pipeline goes, so whatever comes next has
      // something to show instead of black. This runs for every rebuild: the
      // host's own seek restart, a subtitle change, and — the case that matters
      // most — a viewer being pulled onto the host's new session, which they
      // did not ask for and cannot anticipate.
      const held = captureFrame(videoRef.current);
      if (held) {
        canvasRef.current = held;
        setHoldingFrame(true);
      }
      // And the play state with it, for the same reason: whatever comes next is
      // a rebuild of what was already here, so it should come back the way it
      // went away. Read at manifest-ready above.
      pausedBeforeRebuildRef.current = pausedAtTeardownRef.current ?? videoRef.current?.paused ?? null;
      pausedAtTeardownRef.current = null;
      // And where this player had got to, if that was ahead of the room — so
      // the rebuild doesn't put it back on the room's clock and show it the
      // same seconds again. Not across a seek: then going back was the point.
      {
        const sync = syncStateRef.current;
        const at = positionForRoom();
        const room = sync ? (sync.playing ? roomPositionNow(sync) : sync.position) : 0;
        aheadAtRebuildRef.current =
          !isHostRef.current &&
          // A rebuild of this title, not the move to another one.
          item.ratingKey === itemRef.current.ratingKey &&
          sync?.ratingKey === item.ratingKey &&
          Date.now() - lastSeekAtRef.current > SEEK_REBUILD_WINDOW_MS &&
          room > 0 &&
          at > room
            ? { ratingKey: itemRef.current.ratingKey, atS: at, roomAtS: room }
            : null;
      }
      stopWaitingForRoom("the stream is being rebuilt");
      // Its way into a new stream goes with it, and anything it was carrying on into.
      if (ownSplice && spliceRef.current === ownSplice) spliceRef.current = null;
      carryingOnSinceRef.current = null;
      carryingOntoRef.current = null;
      rodeOutRef.current = null;
      destroyLocal();
      if (restartTimerRef.current !== null) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      // Deliberately does NOT clear restartPendingRef.
      //
      // It used to, on the reasoning that whatever came next would re-establish
      // it. What comes next is *this effect re-running* — the cleanup fires
      // first, so the flag was cleared by the very commit that set it, and
      // "restart already pending" was true for about a millisecond in its
      // entire life. Every seek arriving during a rebuild therefore classified
      // itself against a detached element reporting position 0, no buffer and a
      // session offset from a transcode that had never existed, concluded it
      // needed a restart, and killed the one that was still starting up. That is
      // the storm: thirteen transcodes in one minute, eleven of them destroyed
      // before Plex answered. It is cleared where it actually stops being true —
      // MANIFEST_PARSED, a fatal error, or the age bound in isRestartPending.
      // Only the session owner stops the Plex transcode, and only if the server
      // was ever told the session exists. Without the second condition a seek
      // landing inside start()'s wait sends a DELETE for an id that only ever
      // lived in this tab — 25 of 30 teardowns in one stress-test run.
      // Walking out of the player keeps the stream. Only a rebuild replaces it.
      const leavingPlayer = unmountingRef.current && !isHostRef.current;
      if (leavingPlayer && sessionIdRef.current) {
        logEvent("HLS", "effect cleanup, leaving stream running for the walk back", {
          session: sessionIdRef.current.substring(0, 8),
          owner: ownsSessionRef.current,
        });
      }
      // Owned when it was started as well as now. A viewer moving onto a
      // stream of its own becomes an owner a moment before the host's stream
      // it was following is torn down here, and tried to stop it.
      const ownedThisSession = sessionOwner && ownsSessionRef.current;
      if (sessionIdRef.current && keepSessionForScreenRef.current === sessionIdRef.current) {
        logEvent("HLS", "effect cleanup keeping the session: the same stream, its init asked for again for this screen", {
          session: sessionIdRef.current.substring(0, 8),
        });
        sessionIdRef.current = null;
      } else if (!leavingPlayer && ownedThisSession && sessionIdRef.current && sessionRegisteredRef.current) {
        logEvent("HLS", "effect cleanup stopping session", {
          session: sessionIdRef.current.substring(0, 8),
          ...snapshot(videoRef.current),
        });
        pendingStopRef.current = stopSession(sessionIdRef.current, "effect-cleanup").catch(() => {});
        sessionIdRef.current = null;
      } else if (ownsSessionRef.current && sessionIdRef.current) {
        logEvent("HLS", "effect cleanup discarding unregistered session", {
          session: sessionIdRef.current.substring(0, 8),
        });
        sessionIdRef.current = null;
      } else {
        logEvent("HLS", "effect cleanup (not session owner, transcode left running)", {
          session: sessionIdRef.current?.substring(0, 8) ?? "none",
          ownsSession: ownsSessionRef.current,
        });
      }
    };
    // setRestartPending is a stable useCallback with no deps; listing it keeps
    // the lint rule honest without changing when this effect runs.
  }, [item.ratingKey, subtitles, destroyLocal, followSessionId, retryKey, setRestartPending]);

  // Viewer: respond to explicit host commands (play/pause/resume/seek)
  // Does NOT fire on heartbeats — both clients share the same HLS stream
  // so they naturally stay in sync without constant seeking.
  // The host runs this too, because a co-host's transport commands arrive the
  // same way. The server excludes the sender from its broadcast, so anything the
  // host receives here necessarily originated elsewhere and is safe to apply.
  useEffect(() => {
    if (!syncState || syncState.commandSeq === 0) return;
    const amHost = isHostRef.current;

    // Viewer recovery: if HLS died after exhausting retries, a new host command
    // means the stream may be alive again — reset and retry
    if (!amHost && hlsDeadRef.current) {
      hlsDeadRef.current = false;
      retryCountRef.current = 0;
      setRetryKey((k) => k + 1);
      return;
    }

    const video = videoRef.current;
    if (!video) return;
    // A new word from the room replaces whatever start was waiting on the last.
    cancelLateStart();

    // Was this a full room snapshot (a join / reconnect) rather than someone's
    // command? Consumed here so it's answered exactly once.
    const isSnapshot = syncState.stateSeq !== appliedStateSeqRef.current;
    appliedStateSeqRef.current = syncState.stateSeq;

    // A host does not take playback instructions from a snapshot of its own
    // last report. After a socket blip that report is stale by up to a
    // heartbeat, and if the host paused while the socket was down the room
    // never heard about it at all — so applying the snapshot un-paused the
    // host, or dragged its playhead back to wherever it had last checked in,
    // and then broadcast that as the room's truth. The re-assert effect below
    // pushes the correction the other way, which is the right direction.
    if (amHost && isSnapshot && sessionIdRef.current) {
      logEvent("Sync", "host ignoring room snapshot (we are the authority)", {
        stateSeq: syncState.stateSeq,
        roomPosS: syncState.position,
        roomPlaying: syncState.playing,
        ownPosS: video.currentTime,
        ownPaused: video.paused,
      });
      appliedSeekSeqRef.current = syncState.seekSeq;
      return;
    }

    // Did this command carry a seek we haven't acted on, or is it a play/pause/
    // resume that merely came with a position attached? Consumed here so the
    // same seek can't be re-applied by the next unrelated command.
    const isNewSeek = syncState.seekSeq !== appliedSeekSeqRef.current;
    appliedSeekSeqRef.current = syncState.seekSeq;
    // A stream still waiting for its first segment loads from where the room went.
    if (isNewSeek && (!amHost || hostCatchUpRef.current)) followRoomUntilFirstInRef.current?.(syncState);
    if (isNewSeek) {
      lastSeekAtRef.current = Date.now();
      skipWaitRef.current = true;
      cushionWaitRef.current.wentOn = null;
    }

    // Correction against where the room is *now*. `position` is the last
    // report, up to a heartbeat old; correcting to it is how a client ends up
    // permanently a couple of seconds behind.
    const roomNow = roomPositionNow(syncState);
    /**
     * A follower ahead of the room stays ahead: it waits there, rather than
     * going back over what it has already shown. Only a seek sends anybody
     * back — that is somebody choosing to rewatch — and a pause or resume
     * carries the room's position without meaning "go there". See
     * lib/roomWait.
     */
    // A player waiting ahead counts with no picture there yet: it landed on a
    // segment still coming in, and the pause that found it so pulled it back
    // to the room — the very thing the backfill is there to avoid (18 Oct).
    const aheadS = roomNow > 0 &&
      (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA || !!roomWaitRef.current) &&
      syncState.ratingKey === itemRef.current.ratingKey
      ? video.currentTime - roomNow
      : 0;
    const staysAhead = !amHost && !isNewSeek && waitsForRoom(aheadS);
    // A pause doesn't end a wait: this player stays where it is and fetches
    // what it jumped over meanwhile — see the backfill below.
    if (isNewSeek) stopWaitingForRoom("the room was sent somewhere");
    // The room is the host: while its picture isn't moving, nobody else's is.
    const holdForHost = !amHost && syncState.playing && syncState.hostWaiting;

    // Sync play/pause state
    if (holdForHost) {
      if (!video.paused) video.pause();
    } else if (syncState.playing && staysAhead && aheadS > AHEAD_NUDGE_MAX_S) {
      waitForRoom(video, roomNow, "command");
    } else if (syncState.playing && video.paused && !roomWaitRef.current) {
      // A follower stopped a little ahead of the room — the pause reached it a
      // moment after the host's picture stopped — starts as the room gets here.
      if (!amHost && !isNewSeek) startWithRoom(video, aheadS, DRIFT_THRESHOLD_S, "the room started again");
      else video.play().catch(() => {});
    } else if (!syncState.playing && !video.paused) {
      // On to the room's frame, if this player is coming to it, and stopped
      // on it; else here (stopOnRoomFrame). The host too, for a co-host's.
      const runsOn = !isNewSeek && !roomWaitRef.current && syncState.ratingKey === itemRef.current.ratingKey &&
        stopOnRoomFrame(video, syncState.position, amHost ? "somebody else's pause" : "the room's pause");
      if (!runsOn) video.pause();
    }

    // Every command this client acts on, with both positions. This is where the
    // stale-position bug lived, so the decision is recorded whether or not it
    // ends up moving anything.
    logEvent("Sync", "command applied", {
      commandSeq: syncState.commandSeq,
      seekSeq: syncState.seekSeq,
      isNewSeek,
      roomPlaying: syncState.playing,
      roomPosS: syncState.position,
      driftS: syncState.position > 0 ? video.currentTime - syncState.position : "n/a",
      role: amHost ? "host" : "viewer",
      ...snapshot(video),
    });

    /**
     * Paused behind where the room paused: there, while nothing moves —
     * forward only. Left where the pause found it, a viewer whose skip had
     * come in 1.4 s late stayed that far behind through the pause and after it
     * (harness "Viewers far away", 11 December). One ahead keeps its place
     * and starts late by its lead (startWithRoom); further than
     * DRIFT_THRESHOLD_S, the correction below.
     */
    const pausedBehindS = roomNow - video.currentTime;
    if (!amHost && !syncState.playing && !isNewSeek && !plannedStopRef.current && roomNow > 0 && pausedBehindS > SYNC_TOLERANCE_S &&
        pausedBehindS <= DRIFT_THRESHOLD_S && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        syncState.ratingKey === itemRef.current.ratingKey && !roomWaitRef.current) {
      logEvent("Sync", "paused behind where the room paused, going there", {
        fromS: Number(video.currentTime.toFixed(2)),
        toS: Number(roomNow.toFixed(2)),
        behindS: Number(pausedBehindS.toFixed(2)),
      });
      resetPlaybackRate(video);
      if (ownsSessionRef.current) handleHostSeekRef.current(roomNow, false);
      else video.currentTime = roomNow;
    }

    if (roomNow > 0) {
      const drift = Math.abs(video.currentTime - roomNow);
      if (drift > DRIFT_THRESHOLD_S && staysAhead) {
        logEvent("Sync", "ahead of the room, not going back to it", {
          aheadS: Number(aheadS.toFixed(2)),
          roomPlaying: syncState.playing,
        });
      } else if (drift > DRIFT_THRESHOLD_S) {
        if (amHost) {
          // The host is the authority on position rather than a follower of it,
          // so it acts only on a real seek. pause/resume are rebroadcast with the
          // room's cached position, which can lag its own playhead badly — acting
          // on those let a co-host's pause drag the running transcode backwards
          // and restart it mid-episode.
          if (isNewSeek) {
            handleHostSeekRef.current(roomNow, false);
          } else {
            logWarn("Sync", "host ignoring drifting position on non-seek command", {
              commandSeq: syncState.commandSeq,
              roomPosS: roomNow,
              ownPosS: video.currentTime,
              driftS: drift,
            });
          }
        } else if (video.readyState === HTMLMediaElement.HAVE_NOTHING) {
          // No media attached yet — this fires on the first command after a
          // viewer joins, before the HLS effect has even run. Writing
          // currentTime here does nothing except leave a bogus playhead for the
          // manifest handler to trip over; MANIFEST_PARSED positions us instead.
          logEvent("Sync", "viewer skipping correction (no media yet)", {
            toS: roomNow,
            driftS: drift,
          });
        } else if (ownsSessionRef.current) {
          // Follows the room like any other viewer, but owns its transcode — so
          // a correction has to go through the smart path, which restarts that
          // transcode when the target isn't reachable inside it. A bare
          // currentTime write would seek into nothing and stall.
          //
          // This used to be lumped in with the host above, on the reasoning that
          // both "own a session". They do, but only one of them *defines* the
          // room's position — so a viewer who forked onto their own tracks
          // stopped correcting entirely and stayed out of sync until somebody
          // paused, which re-anchors everyone by another route.
          logEvent("Sync", "driver correcting its own stream to the room", {
            fromS: video.currentTime,
            toS: roomNow,
            driftS: drift,
          });
          lastDriftCorrectionRef.current = Date.now();
          handleHostSeekRef.current(roomNow, false);
        } else if (isNewSeek && syncState.seekReady && roomNow > video.currentTime && syncState.playing &&
            !syncState.hostWaiting && catchUpWithRoom("following the room's skip forward", false, true)) {
          // A skip forward the room plays on from, its host having the new
          // place in hand (seekReady): where the room will be once this
          // player's picture there is in, in one go — at once if it is held
          // here, else a little past it to wait (catchUpWithRoom). Sent to
          // where the host skipped to, a viewer on a slower connection fetched
          // that, came in 2.2 s behind, and fetched again 5.6 s past the room:
          // in step 8.4 s after the skip (harness "Viewers far away", 11
          // December). Not for a skip the host has still to fetch: the room
          // waits for it there, and a viewer gone 4 s past waited 6.5 s
          // ("Skip ahead inside a copy").
          lastDriftCorrectionRef.current = Date.now();
        } else {
          // A skip the host has still to fetch (not seekReady), or somebody
          // else's the room holds for the host's word: the room waits at the
          // very place it went to and goes on from there, so that is where this
          // player goes — not where the room's clock would have run on to by
          // the time the word came. On 12 December, in Discord, a viewer of
          // Endgame in 4K went 0.13 s past the host's skip that way, and played
          // that far ahead of it once the room ran.
          // The host's skip into what it holds, dated (SyncState.seekDated):
          // to the place, held there till the start — as the host is.
          const dated = isNewSeek && syncState.seekDated && syncState.playing && roomStartsInS(syncState) > START_STILL_AHEAD_S;
          const toS = isNewSeek && (!syncState.seekReady || dated) && syncState.playing ? syncState.position : roomNow;
          logEvent("Sync", "viewer correcting to room position", {
            fromS: video.currentTime,
            toS,
            driftS: drift,
            ...(toS !== roomNow ? { roomWaitsThere: true } : {}),
            ...(dated ? { startsInS: Number(roomStartsInS(syncState).toFixed(2)) } : {}),
          });
          lastDriftCorrectionRef.current = Date.now();
          resetPlaybackRate(video);
          video.currentTime = toS;
          if (dated) {
            video.pause();
            startWithRoom(video, roomStartsInS(syncState), DRIFT_THRESHOLD_S, "the room starts from the host's skip in a moment");
          }
        }
      }
    }
    // Somebody else's skip, with the room running: it waits for this host's
    // word on the new place — see answerSkipFromElsewhere. After the seek
    // above, so the word is about where it went.
    if (amHost && isNewSeek && syncState.playing) answerSkipFromElsewhere();
  }, [syncState?.commandSeq]);

  /**
   * Host: re-assert the room's playback state after a (re)join.
   *
   * The room's copy of "what's playing, where, and whether" comes entirely from
   * this client, so anything the server holds while our socket is down is
   * whatever we last managed to send. On reconnect the snapshot is therefore
   * stale by construction — the command effect above refuses to act on it, and
   * this pushes the truth back out instead. Without both halves the room and
   * the host disagreed until the next heartbeat, and viewers spent that window
   * being corrected towards a position the host had already left.
   */
  useEffect(() => {
    const s = syncStateRef.current;
    if (!s || s.stateSeq === 0 || !isHostRef.current) return;
    // The room a restart emptied (SyncState.serverRestartedAt) is told what
    // plays by the host's carrying on (continueAfterRestart), or the rebuild
    // after it. Its resume here, into the empty room, held the room for the
    // host's picture and paused it, and the carrying on then told the room
    // it was paused: on 17 December both pictures stood at 5844.06.
    if (s.serverRestartedAt !== null) return;
    const video = videoRef.current;
    const sid = sessionIdRef.current;
    const currentItem = itemRef.current;
    if (!video || !sid || !sessionRegisteredRef.current) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    // The room lost track of what we're playing (a stray stop, or it never heard
    // the restart) — re-announce it before correcting the position, or viewers
    // have nothing to attach to.
    if (s.hlsSessionId !== sid || s.ratingKey !== currentItem.ratingKey) {
      logEvent("Sync", "host re-announcing session after reconnect", {
        roomSession: s.hlsSessionId?.substring(0, 8) ?? "none",
        ownSession: sid.substring(0, 8),
        roomRatingKey: s.ratingKey ?? "none",
      });
      const subtitle = currentSubtitleStreamRef.current ?? 0;
      syncActionsRef.current?.sendPlay(
        currentItem.ratingKey, displayTitleRef.current, subtitlesOnRef.current, sid,
        video.currentTime > 0 ? video.currentTime : undefined,
        // The transcode's own start, not the playhead — a viewer told the wrong
        // floor treats every reachable backward seek as needing a restart.
        sessionStartOffsetRef.current,
        // The tracks too, or the room files this stream under none at all and
        // everyone on it loses their subtitle.
        currentAudioStreamRef.current ?? 0,
        subtitle,
        true,
        subtitle !== 0 && sessionBurnedRef.current !== subtitle,
        sessionQualityRef.current,
      );
    }
    // Then the position and play state. A pause goes out as a real pause rather
    // than a heartbeat, because "play" above optimistically marks us playing and
    // because it is the pause the room most likely missed — it is the one that
    // happened while the socket was down. Not a picture held for the room,
    // which is playing as far as the room is concerned: a host whose join was
    // answered only once its picture was in and holding for the room to start
    // paused the room, and the film never started.
    // Playing on to the room's frame is paused, there.
    if (plannedStopRef.current) syncActionsRef.current?.sendPause(plannedStopRef.current.atS);
    else if (video.paused && !hostHeldRef.current) syncActionsRef.current?.sendPause(video.currentTime);
    else sendRoomResume(video.currentTime);
  }, [syncState?.stateSeq]);

  /**
   * Everyone but the host: keep the element's play state matching the room's.
   *
   * The command effect only fires on explicit commands, and heartbeats
   * deliberately don't bump `commandSeq` — so any path that changes the room's
   * play state without a command reaching this client left it playing on its
   * own. Joining a paused room did exactly that: the manifest handler pressed
   * play, no command was coming (the pause had already happened), and the
   * heartbeats that said "paused" were ignored by design. One person watched
   * ahead while the room sat still, and only a later pause or seek pulled them
   * back.
   *
   * The host is excluded because it *is* the play state; a co-host is not, so it
   * follows the room like anyone else — its own presses are already reflected
   * optimistically, which makes this a no-op for them rather than a fight.
   */
  useEffect(() => {
    if (isHostRef.current || !syncState) return;
    // A pause doesn't end a wait ahead of the room: the backfill fetches what
    // was jumped over meanwhile. Ending it here, first, left the backfill with
    // no wait to work from (18 Oct, The 'Burbs).
    const video = videoRef.current;
    if (!video) return;
    /**
     * Holding with the host: its picture has stopped, or hasn't started. The
     * room's clock stands still with it, so going on here would only put this
     * player ahead of the host — see SyncState.hostWaiting. Before there is
     * any picture here too: an element told to play starts the moment its
     * first segment lands, which is how viewers used to start films first.
     */
    if (syncState.playing && syncState.hostWaiting) {
      if (!video.paused) {
        logEvent("Sync", "holding for the room", snapshot(video));
        resetPlaybackRate(video);
        video.pause();
      }
      return;
    }
    // A stream nothing has been shown of here starts where the room does,
    // even a little behind where this player was put: the host may have
    // started a copy on its keyframe (see the start-gap check) after this
    // player had said it was ready, and it played three seconds ahead. With
    // its picture in or not.
    if (syncState.playing && video.paused && !roomWaitRef.current && !streamShownRef.current &&
        syncState.ratingKey === itemRef.current.ratingKey && !keepsLeadOverRoom(syncState)) {
      const room = roomPositionNow(syncState);
      const ahead = video.currentTime - room;
      if (room > 0 && ahead > 0.3 && ahead <= MAX_START_BACK_S + 0.5) {
        logEvent("Sync", "starting where the room does, a little before where this player was", {
          fromS: Number(video.currentTime.toFixed(2)),
          toS: Number(room.toFixed(2)),
        });
        resetPlaybackRate(video);
        video.currentTime = room;
      }
    }
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      // Nothing to show yet; play as soon as there is, if the room is. Not
      // a start set for later (startWithRoom): the host's dated skip has this
      // player held at the place till then, and played here it went 0.25 s
      // ahead of the host (harness "Host's rewind slow to show", 17 December).
      if (syncState.playing && video.paused && !roomWaitRef.current && lateStartRef.current === null) video.play().catch(() => {});
      return;
    }
    // Stopped on purpose, for the room to catch up — see waitForRoom — or
    // about to start as the room gets here (startWithRoom).
    // Or held on its first frame after a skip till the host's word on where the room is (judgeOnHostWord).
    // Or held on its frame till it can step to the room (holdForStep).
    if (syncState.playing && video.paused && (roomWaitRef.current || lateStartRef.current !== null ||
        hostWordWaitRef.current?.seekSeq === syncState.seekSeq || stepHoldRef.current?.seq === syncState.seekSeq)) return;
    if (syncState.playing && video.paused) {
      // The host has started again from behind where this player stopped:
      // wait for it there, rather than run on ahead of it. And for the start
      // itself, dated for when the host's picture goes (roomPositionNow).
      const room = roomPositionNow(syncState);
      const ahead = syncState.ratingKey === itemRef.current.ratingKey ? video.currentTime - room : 0;
      if (ahead > AHEAD_NUDGE_MAX_S && waitsForRoom(ahead)) {
        waitForRoom(video, room, "the host started again behind this player");
        return;
      }
      // The word that the room runs came seconds late — held up behind this
      // player's own downloads, as a heartbeat was on 11 December: to where
      // the room is, once, rather than playing on that far behind it.
      if (streamShownRef.current && -ahead > LATE_START_S &&
          catchUpWithRoom("the word that the room runs came late", false, true)) {
        if (!roomWaitRef.current && video.paused) video.play().catch(() => {});
        return;
      }
      logEvent("Sync", "following room into play", snapshot(video));
      // Only once something has been shown here: a joining player's start is
      // placed by its own landing.
      if (streamShownRef.current) startWithRoom(video, ahead, DRIFT_THRESHOLD_S, "the room started again");
      // A picture where a skip sent it, not shown yet, with the room's start
      // dated for the host's picture still to come (roomStartsInS): then.
      // Put back ahead of the room where it was (keptLeadRef): starts with the
      // room, the lead kept for the nudge, not held while the room gets there.
      else if (roomStartsInS(syncState) > START_STILL_AHEAD_S && ahead > 0) {
        startWithRoom(video, keepsLeadOverRoom(syncState) ? roomStartsInS(syncState) : ahead, DRIFT_THRESHOLD_S, "the room starts in a moment");
      }
      else video.play().catch(() => {});
    } else if (!syncState.playing && !video.paused) {
      // On to the room's frame, as in the command effect.
      if (syncState.ratingKey === itemRef.current.ratingKey && !roomWaitRef.current &&
          stopOnRoomFrame(video, syncState.position, "the room's pause")) return;
      logEvent("Sync", "following room into pause", snapshot(video));
      resetPlaybackRate(video);
      video.pause();
    }
  }, [syncState?.playing, syncState?.commandSeq, syncState?.hostWaiting, isHost]);

  /**
   * Playing on to the room's frame ends with the pause it was for: the room
   * running again carries on from here, and a skip goes where it went,
   * stopped. And with the title.
   */
  useEffect(() => {
    const stop = plannedStopRef.current;
    if (!stop) return;
    if (syncState?.playing) cancelPlannedStop("the room started again", false);
    else if (syncState?.seekSeq !== stop.seekSeq) cancelPlannedStop("the room went somewhere else", true);
  }, [syncState?.playing, syncState?.seekSeq, cancelPlannedStop]);
  useEffect(() => () => cancelPlannedStop("a new title", false), [item.ratingKey, cancelPlannedStop]);

  /**
   * Paused with the room, everybody shows the room's frame.
   *
   * The room's place while paused is the frame it stopped on: set a trip
   * ahead of the host's picture, or of the room's clock for a co-host's
   * pause, and played on to by everybody who hears of it before they get
   * there (stopOnRoomFrame, lib/roomFrame). This is for the rest: a player
   * whose word came past the frame, further away than the lead allows for,
   * or one that stopped behind it — a host pauses to show something in the
   * frame (the user, 17 December). Back or on to it, only within what its
   * browser holds, so that it is there at once, nothing loaded, and within
   * PAUSE_FRAME_MAX_S. Gone back, it plays again what it had shown past the
   * frame. Not faded into it: the fade showed both frames at once, and went
   * on for a quarter of a second (the user, 17 December: "really bad").
   */
  useEffect(() => {
    if (isHostRef.current || !syncState || syncState.playing) return;
    const video = videoRef.current;
    if (!video) return;
    const align = () => {
      const sync = syncStateRef.current;
      if (!sync || sync.playing || isHostRef.current || sync.ratingKey !== itemRef.current.ratingKey) return;
      if (!video.paused || video.seeking || roomWaitRef.current || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      const target = sync.position;
      const offS = video.currentTime - target;
      if (!(target > 0) || Math.abs(offS) <= ON_FRAME_S || Math.abs(offS) > PAUSE_FRAME_MAX_S) return;
      if (!heldInBrowserAt(video, target)) return;
      logEvent("Sync", offS > 0 ? "paused past the room's frame, back to it" : "paused short of the room's frame, on to it", {
        fromS: Number(video.currentTime.toFixed(3)),
        toS: Number(target.toFixed(3)),
        offS: Number(offS.toFixed(3)),
      });
      resetPlaybackRate(video);
      video.currentTime = target;
    };
    // Still on its way to where the pause or a skip sent it: once there.
    if (video.seeking) {
      video.addEventListener("seeked", align, { once: true });
      return () => video.removeEventListener("seeked", align);
    }
    align();
  }, [syncState?.playing, syncState?.position, syncState?.commandSeq, syncState?.seekSeq, isHost]);

  /**
   * Nobody else's picture starts while the host's hasn't, whatever starts it.
   *
   * The effects above decide play and pause from the room, but other things
   * start the element too: a co-host's own play button, the space bar, the
   * stream coming up. Caught here, at the element, so that none of them can
   * put a follower ahead of the host — see SyncState.hostWaiting — or start
   * one that is stopped for the room to catch up with it.
   */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onPlay = () => {
      const sync = syncStateRef.current;
      const forRoom = !!sync?.playing && sync.hostWaiting;
      if (isHostRef.current) {
        if (!forRoom) return;
        hostHeldRef.current = true;
        logEvent("Sync", "holding for the room", { why: "something started this player", ...snapshot(video) });
        video.pause();
        return;
      }
      if (!forRoom && !roomWaitRef.current) return;
      logEvent("Sync", forRoom ? "holding for the room" : "still waiting for the room", {
        why: "something started this player",
        ...snapshot(video),
      });
      video.pause();
    };
    video.addEventListener("play", onPlay);
    return () => video.removeEventListener("play", onPlay);
  }, []);

  // "Host is seeking…" after each seek, on the loading screen for as long as
  // the new place takes to load — everybody waits for everybody's picture
  // after a skip, so a viewer otherwise just saw "Buffering…" and took it for
  // their own connection. A skip that needs no loading flashes it in the
  // status pill instead. seekSeq bumps for every seek this player is told of,
  // which is every seek but its own, so a co-host hears of the host's too.
  //
  // Only a seek heard while this player is up. The count runs on across
  // titles, and acting on it as it stood when the player mounted put "Host is
  // seeking…" over the start of every film after a seek.
  useEffect(() => {
    const seq = syncState?.seekSeq ?? 0;
    const seen = seenSeekSeqRef.current;
    seenSeekSeqRef.current = seq;
    if (!syncState || seq <= seen) return;
    // The host's start landing on the next keyframe (SyncState.seekStart) is
    // the start, not a skip: a resume read "Host is seeking…" through its
    // loading on 17 December. What a start says is said.
    if (syncState.seekStart) {
      setRestartingTo(syncState.position);
      const heldStart = setTimeout(() => setRestartingTo(null), SEEK_TARGET_HOLD_MS);
      return () => clearTimeout(heldStart);
    }
    // Overtaken by this player's own skip (ownSkipRef): still gathering, or
    // sent before the server took this one (half the shortest round trip
    // to get there).
    const own = ownSkipRef.current;
    const gathering = own.gatheringSince !== null && Date.now() - own.gatheringSince < OWN_SKIP_GATHER_MAX_MS;
    const overtaken = own.sentAt > 0 && syncState.seekPlacedAt < own.sentAt + (shortestRoundTripMs() ?? 0) / 2;
    if (gathering || overtaken) {
      logEvent("Sync", "a seek overtaken by this player's own, not said", {
        toS: syncState.position, byHost: syncState.seekByHost, gathering,
        placedAfterOwnMs: own.sentAt > 0 ? Math.round(syncState.seekPlacedAt - own.sentAt) : null,
      });
      return;
    }
    setHostSeeking(true);
    setSeekFlash(true);
    seekLoadingSeenRef.current = false;
    hostSeekingAtRef.current = Date.now();
    // Hold the bar at where the host is heading. A host seek that restarts the
    // transcode mints a new session id, which tears down and rebuilds every
    // viewer's HLS too — so viewers watched their own scrub bar drop to 0:00
    // and crawl back exactly like the host did.
    setRestartingTo(syncState.position);
    // Two different lifetimes. The "seeking" badge is a deliberate flash. The
    // held position has to survive as long as the reload does — clearing it on
    // the same 1.4s timer put the bar back to 0:00 partway through, which is
    // the very thing it exists to prevent. `playing` clears it; this is only a
    // backstop for a reload that never completes.
    // A seek with no loading is over in a moment; one with loading ends when
    // the loading screen does (below), or at the backstop.
    const badge = setTimeout(() => {
      setSeekFlash(false);
      if (!seekLoadingSeenRef.current) setHostSeeking(false);
    }, HOST_SEEKING_FLASH_MS);
    const backstop = setTimeout(() => setHostSeeking(false), SEEK_TARGET_HOLD_MS);
    const held = setTimeout(() => setRestartingTo(null), SEEK_TARGET_HOLD_MS);
    return () => { clearTimeout(badge); clearTimeout(backstop); clearTimeout(held); };
  }, [syncState?.seekSeq]);

  // A received revision is acknowledged only after the element agrees. This
  // runs after command application, preventing a queued host heartbeat from
  // undoing a cohost pause before React has applied it to the video.
  useEffect(() => {
    const video = videoRef.current;
    const revision = syncState?.transportRevision;
    if (!video || revision === undefined) return;
    const acknowledge = () => {
      // Held for the room is playing, as far as the room is concerned.
      const paused = video.paused && !(isHostRef.current && hostHeldRef.current);
      if (paused === !syncState?.playing) {
        syncActionsRef.current?.acknowledgeTransport(revision);
        // The host stopped: where its picture stopped is where the room
        // stands, said now rather than at its next heartbeat. A pause of
        // somebody else's reaches the host its way from the server after the
        // room stopped, and it plays on till then: on 12 December, the host
        // 0.15 s away, it stopped that far past the room's place, resumed
        // from its own place a moment later, and a viewer started from the
        // room's was 0.16 s behind it till a heartbeat moved it on.
        if (paused && isHostRef.current && pausedBeatRevisionRef.current !== revision) {
          pausedBeatRevisionRef.current = revision;
          sendHostHeartbeatRef.current();
        }
      }
    };
    acknowledge();
    video.addEventListener("playing", acknowledge);
    video.addEventListener("pause", acknowledge);
    return () => {
      video.removeEventListener("playing", acknowledge);
      video.removeEventListener("pause", acknowledge);
    };
  }, [syncState?.transportRevision, syncState?.playing, syncState?.commandSeq]);

  // Viewer: periodic drift correction on heartbeats (larger threshold than explicit commands).
  // Also fires on explicit command position updates, but the command-based effect above
  // already corrects at a tighter 2s threshold, making this a no-op in that case.
  //
  // Heavily guarded, because an unguarded version of this is a trap: heartbeats
  // arrive every 5s, and writing currentTime makes hls.js drop whatever fragment
  // it had in flight and restart loading at the new position. If the seek takes
  // longer than the heartbeat interval to satisfy — which it does on a cold
  // join — the next heartbeat cancels it again and the viewer never appends a
  // single byte. Observed in the wild as a permanently black screen: tens of MB
  // downloaded, buffer frozen at the transcode's first half-second, `seeking`
  // stuck true, and drift pinned at exactly one heartbeat because the playhead
  // never advanced between corrections. Rejoining didn't help, since the new
  // mount fell straight back into the same loop.
  useEffect(() => {
    const video = videoRef.current;
    if (isHostRef.current || !syncState) {
      resetPlaybackRate(video);
      return;
    }
    if (!video) return;
    // Holding with the host — see the play-state effect above.
    if (!syncState.playing || syncState.hostWaiting || video.paused || syncState.position <= 0) {
      resetPlaybackRate(video);
      apartBeatsRef.current = 0;
      return;
    }

    // Signed, because the direction decides whether we speed up or slow down.
    // Positive means this client is ahead of the room: where the room is now,
    // its heartbeat's way here counted (roomPositionNow), not where it was
    // when the heartbeat left, which read a viewer in step 0.3 to 0.45 s ahead.
    const signedDrift = video.currentTime - roomPositionNow(syncState);
    const drift = Math.abs(signedDrift);

    /**
     * Behind the room or ahead of it, within the band: the nudge below closes
     * it, nothing stepped over and nothing stood still for. A step forward
     * skipped what it stepped over, and a hold ahead froze the picture while
     * everybody else's played: on 17 December, after the bot's container was
     * reloaded, a viewer 4 s ahead of the host stood 4 s ("ahead of the room
     * on two heartbeats, holding till it gets here"). The user would rather a
     * larger offset, closed by the nudge, than a freeze or a skip. Ahead of
     * it, as far as AHEAD_NUDGE_MAX_S.
     */
    if (drift <= HARD_SYNC_DRIFT_S || (signedDrift > 0 && signedDrift <= AHEAD_NUDGE_MAX_S && syncState.ratingKey === itemRef.current.ratingKey)) {
      // Close enough to close the gap by playing at a slightly different speed,
      // which nobody can see, instead of seeking, which everybody can. A seek
      // discards the fragment hls.js has in flight and reloads from the target,
      // so the "correction" is itself a stutter — and at a fixed threshold the
      // room settles just under it and stays permanently out of step.
      stalledSeekSinceRef.current = null;
      // One steady speed until the gap has closed, since every change of speed
      // is heard — see nudgedRate. Speeding up spends forward buffer; without
      // it, staying behind is better than starving.
      apartBeatsRef.current = apartBeats(signedDrift, apartBeatsRef.current);
      const rate = nudgedRate(signedDrift, wantedRate(video), bufferAheadSeconds(video), apartBeatsRef.current);
      if (rate === 1) resetPlaybackRate(video);
      else {
        // The same reading as here, as it plays: it ends itself at the room.
        nudgePlaybackRate(video, rate, () => {
          const s = syncStateRef.current;
          return s?.playing && !s.hostWaiting && !video.paused && !video.seeking && s.ratingKey === itemRef.current.ratingKey
            ? video.currentTime - roomPositionNow(s) : null;
        });
      }
      return;
    }

    // Where the room is now, not where it was last reported.
    const target = roomPositionNow(syncState);

    // Past the soft band: a real correction is coming, so stop nudging first —
    // otherwise the rate survives the seek and keeps pulling afterwards.
    resetPlaybackRate(video);
    apartBeatsRef.current = 0;

    // A seek already in flight is heading to the right place. Re-issuing it only
    // throws away the fragment that would have satisfied it.
    if (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      const since = stalledSeekSinceRef.current ?? Date.now();
      stalledSeekSinceRef.current = since;
      const stalledMs = Date.now() - since;

      // Long enough that the target clearly isn't reachable in this session —
      // the segments aren't coming, so re-seeking forever won't help. Rebuild
      // the HLS pipeline instead. This is the escape hatch that makes the frozen
      // case recoverable without the user leaving and rejoining (which didn't
      // work anyway).
      if (stalledMs > SEEK_STALL_REBUILD_MS) {
        logError("Viewer", "seek stalled with no progress, rebuilding HLS", {
          stalledMs,
          driftS: drift,
          targetS: syncState.position,
          ...snapshot(video),
        });
        stalledSeekSinceRef.current = null;
        setRetryKey((k) => k + 1);
        return;
      }

      logWarn("Viewer", "drift correction suppressed (seek in flight)", {
        driftS: drift,
        stalledMs,
        targetS: syncState.position,
        seeking: video.seeking,
        readyState: video.readyState,
      });
      return;
    }

    // Ahead of the room — nearly always because the host's picture froze and
    // this one didn't. Going back to it replays what was just shown; waiting
    // here doesn't. See lib/roomWait.
    const aheadS = video.currentTime - target;
    if (waitsForRoom(aheadS) && syncState.ratingKey === itemRef.current.ratingKey) {
      waitForRoom(video, target, "heartbeat");
      return;
    }

    // Don't re-issue the same correction faster than the media can service it.
    const sinceLast = Date.now() - lastDriftCorrectionRef.current;
    if (sinceLast < DRIFT_CORRECTION_COOLDOWN_MS) {
      logWarn("Viewer", "drift correction suppressed (cooldown)", {
        driftS: drift,
        sinceLastMs: sinceLast,
      });
      return;
    }

    /**
     * A stream that cannot keep up cannot be corrected by asking it for
     * something further ahead.
     *
     * Seeking forward into territory the transcode hasn't produced yet throws
     * away the buffer that was painfully accumulated behind the playhead and
     * lands on an immediate stall — which widens the drift, which triggers a
     * bigger correction, which discards more buffer. Caught in a real session
     * as a seek forward of nine seconds issued with 0.08s of buffer ahead,
     * repeating until the picture went black.
     *
     * Starvation is a capacity problem, not a sync problem. The soft rate
     * correction above still applies, and the transcode is given the chance to
     * get ahead rather than being asked to jump again.
     */
    const ahead = bufferAheadSeconds(video);
    if (ahead < STARVED_BUFFER_S && !isPositionBuffered(video, target)) {
      const since = starvedSinceRef.current ?? Date.now();
      starvedSinceRef.current = since;
      logWarn("Viewer", "correction skipped — stream is starving, not drifting", {
        driftS: drift,
        targetS: target,
        bufAheadS: ahead,
        starvedForMs: Date.now() - since,
      });
      // Long enough that it plainly isn't recovering. Say so, rather than
      // leaving someone watching a black rectangle wondering what they broke.
      return;
    }
    starvedSinceRef.current = null;

    /**
     * Where the room is isn't here yet. Jumped to, it stops there until it
     * comes, and stopped, falls behind again: a viewer that joined May at
     * 3:03 on 12 October was jumped nine seconds into a segment it hadn't
     * got, stopped for six, and was jumped again — three stops in twenty
     * seconds. Gone a little past it instead — as far as its last segment
     * took to come in — it waits there while that part comes, and the room
     * arrives to it playing.
     */
    const landS = video.currentTime < target && !pictureHeldAt(video, target) &&
      syncState.ratingKey === itemRef.current.ratingKey ? landPastRoom(video, target) : null;
    if (landS !== null) {
      lastDriftCorrectionRef.current = Date.now();
      stalledSeekSinceRef.current = null;
      logWarn("Viewer", "behind the room, going past it to wait there", {
        driftS: drift,
        fromS: video.currentTime,
        roomS: target,
        toS: landS,
        ...snapshot(video),
      });
      video.currentTime = landS;
      waitForRoom(video, target, "gone past the room to wait for it");
      return;
    }

    lastDriftCorrectionRef.current = Date.now();
    stalledSeekSinceRef.current = null;
    logWarn("Viewer", "heartbeat drift correction", {
      driftS: drift,
      fromS: video.currentTime,
      toS: target,
      ...snapshot(video),
    });
    video.currentTime = target;
  }, [syncState?.position]);

  /**
   * Play again once the room reaches where this follower stopped for it.
   *
   * Polled, because between heartbeats the room's position is worked out from
   * the clock rather than reported, so nothing arrives at the moment it passes.
   * And looked at once as the wait begins: a wait shorter than a poll was
   * otherwise first looked at after the room had gone by. On 11 December a
   * joiner put 0.19 s past the room, where the room would be once its seek
   * was done, was first looked at 0.25 s later, started 0.07 s behind the
   * room, and played on 0.15 s behind it (harness "New joiner, fast").
   */
  useEffect(() => {
    if (!waitingForRoom) return;
    const look = () => {
      const wait = roomWaitRef.current;
      const video = videoRef.current;
      const sync = syncStateRef.current;
      if (!wait) {
        setWaitingForRoom(false);
        return;
      }
      if (!video || !sync?.ratingKey) {
        stopWaitingForRoom("playback ended");
        return;
      }
      if (isHostRef.current && !hostCatchUpRef.current) {
        // The room's clock is this player's now; there is nobody to wait for.
        stopWaitingForRoom("this player is the host now");
        if (sync.playing) video.play().catch(() => {});
        return;
      }
      // Paused, the room isn't coming any closer; the backfill below uses the
      // time, and the wait goes on when it plays again.
      if (!sync.playing) return;
      const room = roomPositionNow(sync, isHostRef.current && hostCatchUpRef.current ? Infinity : undefined);
      const here = video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.currentTime : wait.atS;
      // The picture in, the rest of the wait is the room's to come: how much
      // of it is left says whether landing this far past the room was needed.
      if (!wait.pictureAt && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking) {
        wait.pictureAt = Date.now();
        logEvent("Sync", "picture in while waiting ahead of the room", {
          leftS: Number((here - room).toFixed(2)),
          waitedMs: wait.pictureAt - wait.since,
        });
      }
      const outcome = roomWaitOutcome(here, room, SYNC_TOLERANCE_S);
      // The room arriving before the next look: started on its beat rather
      // than up to a poll late, past the room, or a poll early, ahead of it.
      const gapS = here - room;
      if (outcome === "play" || (outcome === "wait" && gapS <= WAIT_FOR_ROOM_POLL_MS / 1000 + SYNC_TOLERANCE_S)) {
        stopWaitingForRoom("the room caught up");
        // Unless the host's picture has stopped meanwhile: then this holds
        // with it instead — the play-state effect resumes it with the host.
        if (!sync.hostWaiting) startWithRoom(video, gapS, Infinity, "the room arrives in a moment");
      } else if (outcome === "follow") {
        // Not a freeze any more: the room is somewhere else. Followed, the
        // way any other correction this large is.
        stopWaitingForRoom("the room is too far behind to wait for");
        lastDriftCorrectionRef.current = Date.now();
        if (ownsSessionRef.current) handleHostSeekRef.current(room, false);
        else video.currentTime = room;
        video.play().catch(() => {});
      }
    };
    look();
    const timer = setInterval(look, WAIT_FOR_ROOM_POLL_MS);
    return () => clearInterval(timer);
  }, [waitingForRoom]);

  /**
   * The room paused while this player waits ahead of it: the wait holds — the
   * room may be back in two seconds, and pulling this player back then would
   * starve it again — but the downloading turns round. Loading ahead stops,
   * and the stretch it jumped over, up to its own place, is fetched backwards
   * — the segment just behind it first, then the one behind that — and kept
   * (lib/segmentKeep), so every one that comes in is time won back. The
   * loading screen says how much of it is in. With all of it in, it goes back
   * to the room's place, which plays from what was kept, and starts with
   * everyone. A resume before then calls it off, and it waits from where what
   * came in begins rather than where it was: three quarters in, the room is a
   * quarter of the way from it, not all of it (18 Oct). (17 Oct: a viewer sat
   * ahead through the host's whole pause; the first answer, going straight
   * back on a pause, starved it the moment the host played again.)
   *
   * Only what it jumped over: seconds it has shown itself, waiting ahead
   * after the host's picture froze, aren't fetched or gone back to — nobody is
   * shown the same seconds twice. And only a stretch the playlist has: a
   * stream of this player's own that began where it landed (its own quality,
   * a twin) lists nothing behind there, and waits as before.
   *
   * The room held for the host's picture is the room standing still too, and
   * the same is done. On 12 December, in Discord, a viewer of Endgame in 4K
   * waiting ahead after a stop went 20 s past the room just as the host's
   * picture stopped; the room stood 30 s for the host and started from where
   * it had stopped, and the viewer waited those 20 s out ahead of it: it never
   * saw 34 s of the film, and its picture stood 53 s.
   */
  useEffect(() => {
    const standing = !!syncState && (!syncState.playing || syncState.hostWaiting);
    if (!waitingForRoom || !syncState || !standing || !syncState.ratingKey || isHostRef.current) return;
    const forHost = syncState.playing;
    const hls = hlsRef.current;
    const video = videoRef.current;
    const wait = roomWaitRef.current;
    const level = hls ? hls.levels[hls.currentLevel >= 0 ? hls.currentLevel : 0] : undefined;
    const frags = level?.details?.fragments;
    if (!hls || !video || !wait || !frags?.length) return;
    const roomS = roomPositionNow(syncState);
    let fromS = roomS;
    for (let i = 0; i < video.played.length; i++) {
      if (video.played.start(i) < wait.atS) fromS = Math.max(fromS, Math.min(video.played.end(i), wait.atS));
    }
    const stretch = frags.filter((f) => f.start + f.duration > fromS && f.start < wait.atS);
    const listed = wait.atS - fromS > 0.5 && stretch.length > 0 && stretch[0].start <= fromS + 0.5 &&
      stretch.every((f) => !f.gap);
    if (!listed) {
      logEvent("Sync", "room paused while waiting ahead: nothing jumped over to fetch, waiting on", {
        roomPosS: Number(roomS.toFixed(2)), fromS: Number(fromS.toFixed(2)), atS: Number(wait.atS.toFixed(2)),
      });
      return;
    }
    const held = (t: number) => {
      for (let i = 0; i < video.buffered.length; i++) {
        if (t >= video.buffered.start(i) && t < video.buffered.end(i)) return true;
      }
      return false;
    };
    const stop = new AbortController();
    const seekSeq = syncState.seekSeq;
    let loadingAgain = false;
    const loadAgain = (atS: number) => {
      if (loadingAgain || hlsRef.current !== hls) return;
      loadingAgain = true;
      hls.startLoad(atS);
    };
    const order = stretch.slice().reverse();
    logEvent("Sync", "room paused while waiting ahead: fetching what was jumped over, backwards", {
      ...(forHost ? { why: "the room waits for the host's picture" } : {}),
      roomPosS: Number(roomS.toFixed(2)), fromS: Number(fromS.toFixed(2)), atS: Number(wait.atS.toFixed(2)),
      segments: order.filter((f) => !held(f.start + Math.min(0.1, f.duration / 2))).length,
    });
    const fill = { fromS, toS: wait.atS, reachedS: wait.atS, partS: 0, shown: 0 };
    backfillRef.current = fill;
    setBackfilling(true);
    const endFill = () => {
      if (backfillRef.current !== fill) return;
      backfillRef.current = null;
      setBackfilling(false);
    };
    hls.stopLoad();
    void (async () => {
      const token = getSessionToken();
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const startedAt = Date.now();
      for (const f of order) {
        if (!held(f.start + Math.min(0.1, f.duration / 2))) {
          try {
            const request = keepLater(new Request(f.url, { headers, signal: stop.signal }));
            const bytes = segmentBytesOf(f.url);
            const response = await fetch(bytes ? fetchInPartsLater(request, f.url, bytes) : request);
            if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
            // Read as it comes, for the loading screen's share.
            // Only its share of the stretch counts: the segment it waits in
            // is mostly ahead of it, and counting all of it put the share up
            // to a few per cent, then back to nothing once it was in (18 Oct).
            const size = bytes ?? (Number(response.headers.get("Content-Length")) || 0);
            const inStretchS = Math.max(0, Math.min(f.start + f.duration, fill.toS) - Math.max(f.start, fromS));
            const reader = response.body.getReader();
            let got = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              got += value.byteLength;
              if (size > 0) fill.partS = inStretchS * Math.min(1, got / size);
            }
          } catch (err) {
            if (stop.signal.aborted) return;
            logWarn("Sync", "backfill stopped: a segment behind didn't come", {
              atS: Number(f.start.toFixed(2)), error: err instanceof Error ? err.message : String(err),
            });
            endFill();
            loadAgain(video.currentTime);
            return;
          }
          if (stop.signal.aborted) return;
        }
        fill.reachedS = Math.max(fromS, f.start);
        fill.partS = 0;
      }
      endFill();
      if (stop.signal.aborted || roomWaitRef.current !== wait) return;
      const sync = syncStateRef.current;
      if (!sync || (sync.playing && !sync.hostWaiting)) return;
      const backS = roomPositionNow(sync);
      if (fromS > backS + SYNC_TOLERANCE_S) {
        // Back to where what it jumped over begins, short of the room: what
        // comes before that it has shown already. It waits for the room there.
        logEvent("Sync", "room paused while waiting ahead: what was jumped over is in, back to where it begins", {
          roomPosS: Number(backS.toFixed(2)), toS: Number(fromS.toFixed(2)), fromS: Number(video.currentTime.toFixed(2)),
          ms: Date.now() - startedAt,
        });
        wait.atS = fromS;
        video.currentTime = fromS;
        loadAgain(fromS);
        return;
      }
      logEvent("Sync", "room paused while waiting ahead: what was jumped over is in, back to the room", {
        roomPosS: Number(backS.toFixed(2)), fromS: Number(video.currentTime.toFixed(2)), ms: Date.now() - startedAt,
      });
      stopWaitingForRoom("the room paused, and what was jumped over came in");
      video.currentTime = backS;
      loadAgain(backS);
    })();
    return () => {
      stop.abort();
      endFill();
      // Called off by the room playing again, part of the way in: wait from
      // where what came in begins, so the room is that much less far off. Not
      // for a seek, which sends everybody somewhere else anyway.
      const sync = syncStateRef.current;
      const toS = fill.reachedS + LAND_INTO_SEGMENT_S;
      if (sync?.playing && !sync.hostWaiting && sync.seekSeq === seekSeq && roomWaitRef.current === wait && toS < wait.atS - 1) {
        logEvent("Sync", "room playing again before what was jumped over was all in: waiting from where it begins", {
          fromS: Number(wait.atS.toFixed(2)), toS: Number(toS.toFixed(2)),
          roomPosS: Number(roomPositionNow(sync).toFixed(2)),
          shareIn: Number(backfillShare(fill).toFixed(2)),
        });
        wait.atS = toS;
        video.currentTime = toS;
      }
      loadAgain(video.currentTime);
    };
  }, [waitingForRoom, syncState?.playing, syncState?.hostWaiting]);

  // Full seek recovery: restart the Plex transcode with an offset so segments
  // exist at the target position. Used when the target can't be reached in-place.
  // `broadcast` is false when we're applying a seek that came *from* someone else
  // (a co-host) — re-sending it would echo the command back around the room.
  /**
   * Report a transcode that has just been brought up.
   *
   * Two different announcements, because they mean different things to the room:
   * the host opening a title is telling everyone *what is playing*, and anybody
   * else — a viewer who forked onto their own tracks, or the host restarting
   * after a seek — is only repointing one stream at a new transcode. Sending
   * "play" for the latter would reset the room's position and drag every other
   * stream along with it.
   *
   * Only a driver announces. A follower's job is to play what it is given.
   */
  const announceStream = useCallback((
    sessionId: string,
    startOffset: number,
    startedAsOwner = ownsSessionRef.current,
    /** False when this stream was rebuilt without being started — see the
     *  manifest-ready branch that holds a paused rebuild. */
    playing = true,
  ): boolean => {
    // `startedAsOwner` is captured by the HLS start. It stays authoritative if
    // a late assignment for the preceding title lands while the new manifest
    // is loading and briefly writes the old `isOwner=false` back into the ref.
    if (!ownsSessionRef.current && !startedAsOwner) return false;
    const offset = startOffset > 0 ? startOffset : undefined;
    /**
     * Adopting means the room is already on this stream and knows what it is,
     * so re-announcing it would only reset everyone's position.
     *
     * That holds while the room really is on it — and stops holding the moment
     * anything hands this client a session id the room has finished with. A
     * host who ended one title and opened another adopted the dead id off a
     * stale variant, said nothing to the room, and watched the new title alone
     * while everybody else sat on the stopped one. Nothing was broadcast at
     * all: no play, no rating key, no stream.
     *
     * So the suppression is conditional on the room agreeing, rather than on
     * this client having adopted something.
     */
    const sync = syncStateRef.current;
    const roomIsAlreadyOnThis =
      didAdoptRef.current &&
      sync?.playing === true &&
      sync?.ratingKey === item.ratingKey;
    // Nor while catching up with the room on a stream of its own: the room
    // plays on by its clock and isn't to wait for this picture, and "play"
    // put it where this stream began and had it wait (hostCatchUpRef).
    if (isHostRef.current && !roomIsAlreadyOnThis && !hostCatchUpRef.current) {
      // Send the formatted title, not the bare episode name — viewers
      // reconstruct their item from sync state alone (no show/season fields),
      // so this string is all they have to display.
      //
      // The offset goes with it so the room's position starts where this
      // transcode does — a resume from history, or a seek that needed a
      // restart. Without it "play" resets everyone to 0:00 until the next
      // heartbeat drags them back.
      const subtitle = currentSubtitleStreamRef.current ?? subtitleStreamId ?? 0;
      // Announced as soon as the playlist is in, so the picture is nearly
      // always still to come: the room waits for it — see
      // SyncState.hostWaiting — and this player's first frames say when.
      const waiting = playing && !pictureMoving(videoRef.current);
      hostToldWaitingRef.current = waiting;
      syncActionsRef.current?.sendPlay(
        item.ratingKey, displayTitleRef.current, subtitlesOnRef.current, sessionId,
        offset, undefined,
        currentAudioStreamRef.current ?? audioStreamId ?? 0,
        subtitle,
        playing,
        // Drawn by this player unless the stream just started burns it in.
        subtitle !== 0 && sessionBurnedRef.current !== subtitle,
        sessionQualityRef.current,
        waiting,
        // What this host restarted it for, for whoever waits for it.
        switchingForRef.current && !switchingForRef.current.byHost ? switchingForRef.current.kind
          : rebuildHoldRef.current !== null ? "reload" : null,
      );
      return playing;
    }
    syncActionsRef.current?.sendVariantSession(sessionId, startOffset);
    return false;
  }, [item, audioStreamId, subtitleStreamId]);

  /**
   * The subtitle a stream this client starts has to burn in, 0 for none — only
   * one this player can't draw.
   *
   * The room's assignment says which. A host starting a title has none for it
   * yet, and looks its subtitle up instead, waiting for the metadata (cached
   * from the detail page, nearly always) rather than guessing: a picture
   * subtitle taken for text would start a stream nobody sees it on.
   */
  async function subtitleToBurn(ratingKey: string, chosen: number): Promise<number> {
    const v = variantRef.current;
    if (v && v.ratingKey === ratingKey) return v.burnedSubtitleId ?? 0;
    if (chosen === 0) return 0;
    if (failedSubtitlesRef.current.has(chosen)) return chosen;
    try {
      const track = versionOf(await fetchMeta(ratingKey), mediaIndexRef.current)
        .subtitleTracks.find((t) => t.id === chosen);
      return track?.external ? 0 : chosen;
    } catch {
      // Can't tell. Burned in, it is at least on screen.
      return chosen;
    }
  }

  const handleSeekRestart = useCallback((positionSeconds: number, broadcast = true) => {
    if (seekStallTimerRef.current !== null) {
      clearTimeout(seekStallTimerRef.current);
      seekStallTimerRef.current = null;
    }

    // Tell the room straight away — viewers should follow the scrub without
    // waiting out the debounce below. Only the local teardown is delayed.
    seekOffsetRef.current = positionSeconds;
    setBuffering(true);
    setRestartingTo(positionSeconds);
    if (broadcast) {
      forgetHeardSeek();
      syncActionsRef.current?.sendSeek(positionSeconds, holdsForSeek());
    }

    // Coalesce. Each restart kills a Plex transcode and waits out a new one, so
    // a burst of scrub clicks used to cost one transcode per click — and since
    // the next click landed before the previous transcode produced a segment,
    // almost none of them ever played. A stress test managed seven restarts in
    // 2.3 seconds and 25 sessions that never rendered a frame. Only the last
    // target in a burst is worth acting on.
    if (restartTimerRef.current !== null) {
      clearTimeout(restartTimerRef.current);
      logEvent("Seek", "restart coalesced into pending one", {
        targetS: positionSeconds,
        debounceMs: SEEK_RESTART_DEBOUNCE_MS,
      });
    } else {
      restartDeferredSinceRef.current = 0;
    }

    const commit = () => {
      restartTimerRef.current = null;

      // Never tear down a transcode that hasn't produced its manifest yet.
      //
      // The debounce alone doesn't cover this: seeks arriving 400ms apart each
      // clear it and start their own, so a scrubbing pair produced a transcode
      // per seek, each destroyed before Plex had answered. Waiting for the
      // in-flight one to land means the burst costs two transcodes — the one
      // already running and the one at the final target — instead of a dozen.
      if (isRestartPending()) {
        const since = restartDeferredSinceRef.current || Date.now();
        restartDeferredSinceRef.current = since;
        if (Date.now() - since < RESTART_INFLIGHT_MAX_WAIT_MS) {
          logEvent("Seek", "holding restart while one is still starting up", {
            targetS: seekOffsetRef.current,
            waitedMs: Date.now() - since,
            maxWaitMs: RESTART_INFLIGHT_MAX_WAIT_MS,
          });
          restartTimerRef.current = setTimeout(commit, SEEK_RESTART_DEBOUNCE_MS);
          return;
        }
        logWarn("Seek", "in-flight restart never produced a manifest, replacing it", {
          targetS: seekOffsetRef.current,
          waitedMs: Date.now() - since,
        });
      }
      restartDeferredSinceRef.current = 0;

      setRestartPending(true);
      // The expensive path: this tears down a working transcode and waits out a
      // fresh one. Logged with where playback actually was, so a restart to a
      // position nowhere near the playhead is obvious at a glance.
      logWarn("Seek", "restarting transcode", {
        targetS: seekOffsetRef.current,
        broadcast,
        sessionStartOffsetS: sessionStartOffsetRef.current,
        ...snapshot(videoRef.current),
      });
      restartForSkipRef.current = true;
      setRetryKey((k) => k + 1);
    };

    restartTimerRef.current = setTimeout(commit, SEEK_RESTART_DEBOUNCE_MS);
  }, [isRestartPending, setRestartPending, forgetHeardSeek]);

  // Host seek entry point. Prefers a cheap in-place seek — the restart path
  // tears down the HLS session and waits for a fresh Plex transcode (5-15s of
  // buffering), which is only necessary when the target segments don't exist.
  //  - Target buffered: instant in-place seek.
  //  - Target unbuffered but at/after the session's start offset: in-place seek
  //    (Plex has usually already transcoded well past what hls.js buffers, and
  //    back-seeks hit segments already on disk). If segments don't arrive
  //    within SEEK_STALL_TIMEOUT_MS, fall back to a transcode restart.
  //  - Target before the session's start offset: segments can't exist — restart.
  const handleHostSeek = useCallback((positionSeconds: number, broadcast = true) => {
    // Somewhere new on purpose: any wait for the room was about where we were.
    lastSeekAtRef.current = Date.now();
    hostSeekBeatRef.current = Date.now();
    cancelDatedSkip();
    skipWaitRef.current = true;
    cushionWaitRef.current.wentOn = null;
    stopWaitingForRoom("seeking");
    const video = videoRef.current;
    if (!video) {
      logWarn("Seek", "no video element, going straight to restart", { targetS: positionSeconds });
      handleSeekRestart(positionSeconds, broadcast);
      return;
    }
    if (seekStallTimerRef.current !== null) {
      clearTimeout(seekStallTimerRef.current);
      seekStallTimerRef.current = null;
    }

    const bufEnd = bufferedEnd(video);

    // Which of the branches below was taken, and the numbers that decided it. A
    // seek turning into a restart is the difference between a half-second jump
    // and ten seconds of rebuffering, so the reason needs to be on record.
    logEvent("Seek", "host seek", {
      targetS: positionSeconds,
      broadcast,
      buffered: isPositionBuffered(video, positionSeconds),
      sessionStartOffsetS: sessionStartOffsetRef.current,
      bufferedEndS: bufEnd ?? "none",
      restartPending: isRestartPending(),
      ...snapshot(video),
    });

    // A restart is already in flight, so the element in front of us belongs to
    // a transcode that no longer exists — its empty buffer and zeroed playhead
    // describe nothing. Classifying against it is what made a second click on
    // the *same* position restart all over again. Hand straight to the restart
    // path, which coalesces.
    if (isRestartPending() || restartTimerRef.current !== null) {
      logEvent("Seek", "restart already pending → retarget", { targetS: positionSeconds });
      handleSeekRestart(positionSeconds, broadcast);
      return;
    }

    if (positionSeconds < sessionStartOffsetRef.current) {
      logEvent("Seek", "target precedes session start offset → restart", {
        targetS: positionSeconds,
        sessionStartOffsetS: sessionStartOffsetRef.current,
      });
      handleSeekRestart(positionSeconds, broadcast);
      return;
    }

    // A copied stream lists only what the server has measured so far, and lets
    // go of what is well behind the playhead. Past the end of that list there
    // is nothing to seek to in place — the element would clamp to the end and
    // play on from there — and far behind it the segments may be gone. Either
    // way the stream restarts at the target, which for a copy is quick.
    if (copiedStreamRef.current && !isPositionBuffered(video, positionSeconds)) {
      const edge = playlistEdgeRef.current;
      const pastEnd = edge !== null && positionSeconds > edge - 1;
      const farBack = positionSeconds < video.currentTime - COPY_BACK_WINDOW_S && !pictureHeldAt(video, positionSeconds);
      if (pastEnd || farBack) {
        logEvent("Seek", `${streamName(streamNotesRef.current)} can't serve this in place → restart`, {
          targetS: positionSeconds,
          playlistEdgeS: edge ?? "complete",
          currentS: video.currentTime,
          why: pastEnd ? "past the measured end" : "too far back",
        });
        handleSeekRestart(positionSeconds, broadcast);
        return;
      }
    }

    const wasBuffered = isPositionBuffered(video, positionSeconds);
    // Large forward jump past the transcode head — segments can't exist yet, so
    // an in-place seek would only stall for SEEK_STALL_TIMEOUT_MS before falling
    // back to a restart anyway. Restart at the target directly and skip the stall.
    //
    // With an empty buffer, fall back to the session's start offset as the head.
    // Nothing has been transcoded past what has been buffered, so when nothing
    // is buffered the head is still where the session began — an estimate, but a
    // sound one, and far better than declining to classify.
    //
    // Declining is what made rapid seeking feel broken. A seek landing while the
    // previous restart was still spinning up saw no buffer, skipped this check,
    // set currentTime on media that wasn't there yet, and then sat out the full
    // six-second stall before restarting. Every seek in a burst paid it, so the
    // bar stopped tracking and the room watched a position that never loaded.
    //
    // Not for a stream listed as it is made (EVENT) — a copy, or the ffmpeg
    // engine's runs: its list is what exists, and a place past its end went
    // to the restart above. On 21 October a skip to 1:44:59 in 1917, whose
    // copy had been made to the end two seconds before, was restarted here
    // from scratch, as 27 skips that day were.
    const head = bufEnd ?? sessionStartOffsetRef.current;
    if (!wasBuffered && !copiedStreamRef.current && positionSeconds - head > FAR_SEEK_THRESHOLD_S) {
      logEvent("Seek", "far forward jump past transcode head → restart", {
        targetS: positionSeconds,
        headS: head,
        headFrom: bufEnd !== null ? "buffer" : "session-start",
        thresholdS: FAR_SEEK_THRESHOLD_S,
      });
      handleSeekRestart(positionSeconds, broadcast);
      return;
    }

    // Held nowhere, here or in the engine's memory: on the next keyframe if
    // the place leaves a sliver of its segment (skipLanding), and the room
    // goes there with it. Only a skip of this player's own, which tells the
    // room where it landed: somebody else's has the room and everybody in it
    // on the way to the place they asked for already. On 11 December a
    // co-host's skip back to 943.00 had the host land on 945.25 and run the
    // room from there, with the co-host starting 2.24 s behind it.
    if (broadcast && !wasBuffered && !pictureHeldAt(video, positionSeconds) && hlsRef.current) {
      const landS = skipLanding(positionSeconds, levelFragments(hlsRef.current));
      if (landS !== positionSeconds) {
        logEvent("Seek", "landing on the next keyframe, so one segment is enough to start on", {
          fromS: Number(positionSeconds.toFixed(2)),
          toS: Number(landS.toFixed(2)),
        });
        positionSeconds = landS;
      }
    }
    video.currentTime = positionSeconds;
    if (broadcast) {
      // Everybody starts from the new place together: held here until the
      // room, which answers every seek, says it runs — the room waiting for
      // this picture (services/sync.ts, the seek), which says so once it is
      // in (steerHost), and runs then for everybody at once (hostStartsAt).
      // A skip to somewhere held here, too (`ready`, said so that nobody
      // shows a loading screen for it — SyncState.heldSkipWait): the room
      // went straight on from those, its clock running from the skip, and
      // the picture came as much as 1.8 s later — a rewind into what the
      // loader held, in Discord on 16 December; the viewer took the clock's
      // word, went 2.5 s past where this picture was and stood 4.2 s. Told
      // with the seek, the room waits from it: what this player has told it
      // (hostToldWaitingRef), so the word that the picture is ready goes.
      const ready = pictureHeldAt(video, positionSeconds) && enoughHeldAt(video, positionSeconds);
      const allowanceMs = skipStartAllowanceMs();
      if (ready && allowanceMs !== null && holdsForHeldSkip()) {
        // Into what it holds, with others watching: once this picture is
        // there, the room is told with the start dated in the skip — far
        // enough on for everybody to hear of it and find their picture (the
        // server's allowance) — and this picture starts then (steerHost, as
        // for any start dated ahead). No wait for the room's word, which came
        // 3 s late on 17 December, queued behind the segments being fetched,
        // and 4.6 s late to the viewer, which stood on its picture 8 s.
        // Told before this picture was there, the room ran from the date and
        // the picture came after it: the viewer 0.3 s ahead (harness "Host's
        // rewind slow to show"). Not there within DATED_SKIP_FIND_MAX_MS, the
        // room waits for it as before.
        if (!video.paused) video.pause();
        hostHeldRef.current = true;
        hostToldWaitingRef.current = false;
        const target = positionSeconds;
        const askedAt = Date.now();
        const tell = (dated: boolean) => {
          cancelDatedSkip();
          forgetHeardSeek();
          if (dated) {
            // And as long as this picture took to find there: the others'
            // pictures, of the same place in the same stream, take about as
            // long. Dated for the server's word alone, a viewer far away
            // heard of it as the host started, took 0.34 s to find its
            // picture, and played 0.2 s behind (harness "Host's rewind slow
            // to show", 17 December; the host's had taken 0.74 s).
            const foundMs = Date.now() - askedAt;
            const startsInMs = Math.min(START_AHEAD_MAX_MS, Math.max(allowanceMs, DATED_SKIP_MIN_MS, foundMs));
            syncActionsRef.current?.sendSeek(target, false, true, false, startsInMs);
            // Started at the date, not on the next look at the room: on its
            // next tick (steerHost, every half second) this picture started
            // 0.2 s after the room's clock (harness "Rewind", 17 December).
            if (hostStartTimerRef.current !== null) clearTimeout(hostStartTimerRef.current);
            hostStartTimerRef.current = setTimeout(() => {
              hostStartTimerRef.current = null;
              if (isHostRef.current) steerHostRef.current(false, 0);
            }, startsInMs);
            logEvent("Seek", "into what it holds: the room's start dated with the skip", {
              toS: Number(target.toFixed(2)), startsInMs, foundMs, allowanceMs,
            });
          } else {
            hostToldWaitingRef.current = true;
            syncActionsRef.current?.sendSeek(target, true, true);
            logEvent("Seek", "into what it holds, its picture slow there: the room waits for it", {
              toS: Number(target.toFixed(2)), waitedMs: Date.now() - askedAt,
            });
          }
        };
        const onSeeked = () => {
          if (!video.seeking && Math.abs(video.currentTime - target) < 0.5) tell(true);
        };
        video.addEventListener("seeked", onSeeked);
        const timer = setTimeout(() => tell(false), DATED_SKIP_FIND_MAX_MS);
        datedSkipRef.current = {
          cancel: () => {
            video.removeEventListener("seeked", onSeeked);
            clearTimeout(timer);
          },
        };
      } else {
        const hold = ready ? holdsForHeldSkip() : holdsForSeek();
        if (hold && !video.paused) {
          hostHeldRef.current = true;
          video.pause();
        }
        if (hold) hostToldWaitingRef.current = true;
        forgetHeardSeek();
        syncActionsRef.current?.sendSeek(positionSeconds, hold, ready);
      }
    }
    if (wasBuffered) return;
    // In the engine's memory: the picture is a moment away, and the loading
    // screen goes up only if it isn't (the starved check in the loading poll).
    if (!pictureHeldAt(video, positionSeconds)) setBuffering(true);
    const waitingSince = Date.now();
    /** The skip's own segment's bytes at the last look, and when they last grew. */
    let targetGot = 0;
    let targetGrewAt = waitingSince;
    const check = () => {
      seekStallTimerRef.current = null;
      const v = videoRef.current;
      if (!v) return;
      if (isPositionBuffered(v, v.currentTime)) {
        logEvent("Seek", "in-place seek satisfied", { waitedMs: Date.now() - waitingSince, ...snapshot(v) });
        return;
      }
      // A copy's segment still coming in is slow, not missing. Rebuilding the
      // stream only starts the same download over: The Bourne Identity's skip
      // gave up on its segment after six seconds on 11 October, and the
      // rebuilt stream took four more to fetch it again.
      const arriving = copiedStreamRef.current && msSinceBytes(engineLoaderRef.current.lastChunkAt) < SEEK_STILL_ARRIVING_MS;
      // The skip's own segment — the one it landed in, or the next when it
      // landed near that one's end — coming in, given longer still.
      const itsOwn = [...inFlightRef.current.entries()].filter(([, [start, end]]) =>
        end > v.currentTime && start < v.currentTime + READY_AHEAD_S + 1);
      const forIt = itsOwn.length > 0;
      // How much of it is in, its parts' bytes with the rest.
      const got = itsOwn.reduce((sum, [url]) =>
        sum + Math.max(segmentProgress(url)?.received ?? 0, segmentLoaderRef.current?.receivedOf(url) ?? 0), 0);
      if (got > targetGot) {
        targetGot = got;
        targetGrewAt = Date.now();
      }
      const itsOwnComing = copiedStreamRef.current && got > 0 && Date.now() - targetGrewAt < SEEK_TARGET_QUIET_MS;
      if ((arriving || itsOwnComing) && Date.now() - waitingSince < (forIt ? SEEK_TARGET_ARRIVING_MAX_MS : SEEK_ARRIVING_MAX_MS)) {
        seekStallTimerRef.current = setTimeout(check, SEEK_RECHECK_MS);
        return;
      }
      logWarn("Seek", "in-place seek starved, falling back to restart", {
        waitedMs: Date.now() - waitingSince,
        itsOwnBytes: got,
        itsOwnQuietMs: got > 0 ? Date.now() - targetGrewAt : null,
        ...snapshot(v),
      });
      handleSeekRestart(v.currentTime);
    };
    seekStallTimerRef.current = setTimeout(check, SEEK_STALL_TIMEOUT_MS);
  }, [handleSeekRestart, stopWaitingForRoom, pictureHeldAt, enoughHeldAt, forgetHeardSeek]);

  // Live ref so the command-handling effect (declared above) can reach the
  // current handleHostSeek without listing it as a dep — naming it directly in a
  // dep array would evaluate it during render, before this const is initialised.
  const handleHostSeekRef = useRef(handleHostSeek);
  handleHostSeekRef.current = handleHostSeek;
  const handleSeekRestartRef = useRef(handleSeekRestart);
  handleSeekRestartRef.current = handleSeekRestart;
  /** The stream the server last said it had no record of: rebuilt once. */
  const forgottenSessionRef = useRef<string | null>(null);
  /**
   * The keep-alive ping's answer, for the stream this player drives. One the
   * server has no record of is from before it last started, and nothing of it
   * is left there: on 4 November (E7) the bot restarted under Snowden, which
   * played out its 40 s of buffer and then waited for good on segments that
   * answer 404. Rebuilt where it is, the room with it when this is the host.
   * Only once this player has its picture, which is after the server was asked
   * for the stream: the first ping can come before that.
   */
  function onPingAnswer(sessionId: string, known: boolean) {
    if (known || sessionId !== sessionIdRef.current || forgottenSessionRef.current === sessionId) return;
    const v = videoRef.current;
    if (!v || v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !ownsSessionRef.current) return;
    forgottenSessionRef.current = sessionId;
    logWarn("Host", "the server has no record of this stream (it restarted)", {
      session: sessionId.substring(0, 8),
      ...snapshot(v),
    });
    // It answers again: into the room now, for the stream to carry on into.
    syncActionsRef.current?.reconnectNow();
    carryOnAfterRestart(v, "the stream's keep-alive");
  }

  /**
   * The server restarted under the stream this host drives: play on from what
   * is held, and go on into a new stream behind the picture — see spliceRef.
   * Rebuilt at once, as it was, when there is too little held to, or this
   * player drives a stream of its own rather than the room's (the room has
   * to make it a place for that again first).
   */
  function carryOnAfterRestart(v: HTMLVideoElement, heardFrom: string) {
    if (carryingOnSinceRef.current !== null) return;
    const hls = hlsRef.current;
    const heldS = bufferAheadSeconds(v);
    if (!hls || !spliceRef.current || !isHostRef.current || heldS < CARRY_ON_MIN_HELD_S) {
      logWarn("Host", "rebuilding the stream here after the server restarted", {
        why: !isHostRef.current ? "not the host" : heldS < CARRY_ON_MIN_HELD_S ? "too little held to carry on" : "no stream to carry on from",
        heldAheadS: Number(heldS.toFixed(2)),
        heardFrom,
      });
      handleSeekRestartRef.current(v.currentTime, isHostRef.current);
      return;
    }
    carryingOnSinceRef.current = Date.now();
    // Nothing of it is left on the bot: what it asks for would only fail.
    hls.stopLoad();
    logEvent("Host", "the server restarted: playing on from what this player holds, and going on into a new stream behind it", {
      heldAheadS: Number(heldS.toFixed(2)),
      posS: Number(v.currentTime.toFixed(2)),
      heardFrom,
    });
    void continueAfterRestart(hls);
  }

  // The room came back empty from a server restart (SyncState.serverRestartedAt),
  // which can be heard before the stream's keep-alive says so.
  useEffect(() => {
    if (syncState?.serverRestartedAt == null) return;
    const v = videoRef.current;
    const sid = sessionIdRef.current;
    if (!v || !sid || !ownsSessionRef.current || forgottenSessionRef.current === sid ||
      v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    forgottenSessionRef.current = sid;
    logWarn("Host", "the server restarted: the room came back empty", { session: sid.substring(0, 8), ...snapshot(v) });
    carryOnAfterRestart(v, "the room");
  }, [syncState?.serverRestartedAt]);

  // Loading stopped while the bot was out of reach (rodeOutRef), taken up
  // again once it is back and nothing else has: the room's stream carried on
  // into does that itself.
  useEffect(() => {
    const id = window.setInterval(() => {
      const rode = rodeOutRef.current;
      if (!rode) return;
      if (hlsRef.current !== rode.hls) {
        rodeOutRef.current = null;
        return;
      }
      if (ridingOut()) return;
      rodeOutRef.current = null;
      const v = videoRef.current;
      logEvent("HLS", "the bot is back: loading again", {
        outS: Number(((Date.now() - rode.since) / 1000).toFixed(1)),
        ...snapshot(v),
      });
      rode.hls.startLoad(v?.currentTime ?? -1, true);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  async function continueAfterRestart(hls: Hls) {
    const since = carryingOnSinceRef.current;
    const still = () => hlsRef.current === hls && carryingOnSinceRef.current === since && !!videoRef.current;
    const giveUp = (reason: string) => {
      if (!still()) return;
      carryingOnSinceRef.current = null;
      const v = videoRef.current!;
      logWarn("Host", "couldn't carry on through the server restart: rebuilding the stream here", { reason, ...snapshot(v) });
      handleSeekRestartRef.current(v.currentTime, isHostRef.current);
    };
    // Back in the room first: the bot gives a stream only to somebody playing in one.
    for (;;) {
      if (!still()) return;
      const v = videoRef.current!;
      const sync = syncStateRef.current;
      if (sync?.connected && sync.isHost !== false) break;
      if (!v.paused && bufferAheadSeconds(v) < CARRY_ON_LAST_S) return giveUp("the picture held ran short, waiting for the room");
      if (Date.now() - (since ?? 0) > CARRY_ON_MAX_MS) return giveUp("the room didn't come back");
      await waitMs(250);
    }
    const v = videoRef.current!;
    const level = hls.levels[hls.currentLevel] ?? hls.levels[hls.loadLevel] ?? hls.levels[0];
    const endSN = level?.details?.endSN;
    // From a little before the end of what is held, so that its segment
    // there is in its first, whichever way it is cut.
    const heldTo = v.currentTime + bufferAheadSeconds(v);
    const offsetS = Math.max(0, Math.floor(heldTo - CARRY_ON_BACK_S));
    const sessionId = crypto.randomUUID();
    // Numbered from the next hundred thousand past the old stream's last:
    // a viewer's copy of its playlist, reloaded since this one's, can list a
    // few more.
    const seq = typeof endSN === "number" ? (Math.floor(endSN / 100_000) + 1) * 100_000 : undefined;
    const ok = await spliceRef.current?.({ sessionId, offsetS, seq });
    if (!ok) return giveUp("the new stream couldn't be gone on into");
    if (!still()) return;
    carryingOnSinceRef.current = null;
    // The room, which the restart emptied, told what plays: this stream,
    // from where this picture is, at once — and everybody still on the old
    // one goes on into it as this player did (carryOntoRoomStream).
    const now = videoRef.current!;
    const item = itemRef.current;
    const subtitle = currentSubtitleStreamRef.current ?? 0;
    hostToldWaitingRef.current = false;
    syncActionsRef.current?.sendPlay(
      item.ratingKey, displayTitleRef.current, subtitlesOnRef.current, sessionId,
      now.currentTime, offsetS,
      currentAudioStreamRef.current ?? 0,
      subtitle,
      // Playing unless paused on purpose: a picture held for the room is
      // playing as far as the room is concerned (as the re-assert says).
      !now.paused || hostHeldRef.current,
      subtitle !== 0 && sessionBurnedRef.current !== subtitle,
      sessionQualityRef.current,
      false,
      null,
      true,
    );
    logEvent("Host", "carried on through the server restart: the room is told what plays", {
      session: sessionId.substring(0, 8),
      posS: Number(now.currentTime.toFixed(2)),
      tookMs: Date.now() - (since ?? Date.now()),
    });
  }

  /**
   * Seek entry point for whoever is driving. The host owns the Plex transcode so
   * it takes the smart path (in-place vs restart-at-offset). A co-host doesn't
   * own the session — it just moves its own playhead and sends the command; the
   * host receives it and does any transcode work, then re-announces the new
   * session id via sendPlay on MANIFEST_PARSED.
   */
  const handleSeekCommand = useCallback((askedS: number) => {
    // Never onto the last frame, where a player held for the room waits forever.
    const positionSeconds = landingShortOfEnd(askedS, Math.min(runtimeRef.current, contentEndsAtRef.current ?? Infinity));
    // Anyone driving a stream takes the smart path for it — not just the host.
    // A co-host who forked onto their own tracks owns that transcode, and the
    // server excludes a sender from its own broadcast, so nothing would come
    // back to restart it: they would ask the room to jump an hour and sit on a
    // stream that had never been told.
    if (ownsSessionRef.current) {
      handleHostSeek(positionSeconds);
      return;
    }
    const video = videoRef.current;
    /**
     * The host, on a stream somebody else drives — back from a pop-out, the
     * stream went on with whoever stood in: a skip to somewhere it already
     * has the picture for goes straight on, as the driver's own does
     * (handleHostSeek), rather than holding the room while it loads. On 13
     * October casey's two rewinds after a pop-out held everybody 2.7 and
     * 0.8 seconds. A co-host's skip the room waits for, as ever.
     */
    const ready = !!video && isHostRef.current && pictureHeldAt(video, positionSeconds) && enoughHeldAt(video, positionSeconds);
    // The room waits for the host's picture after its skip, wherever it
    // went (handleHostSeek); a co-host's waits for the host's word anyway.
    const hold = ready ? holdsForHeldSkip() : holdsForSeek();
    if (hold && isHostRef.current) hostToldWaitingRef.current = true;
    lastSeekAtRef.current = Date.now();
    // The host's word, the moment its picture moves there, as for a skip on
    // its own stream (hostSeekBeatRef): without it a viewer held its first
    // frame for it the full HOST_WORD_WAIT_MS (harness "Host pops out").
    if (isHostRef.current) hostSeekBeatRef.current = Date.now();
    skipWaitRef.current = true;
    cushionWaitRef.current.wentOn = null;
    if (video) {
      resetPlaybackRate(video);
      video.currentTime = positionSeconds;
      // A co-host's seek usually makes the host restart the transcode, which
      // tears this client's stream down and rebuilds it — and until it does,
      // the element reports 0. The host holds its scrub bar at the target
      // through that; the co-host who *asked* for the seek was the one person
      // watching their own bar drop to 0:00 and crawl back.
      if (!isPositionBuffered(video, positionSeconds)) {
        // Held in the engine's memory, it is a moment away: no loading screen.
        if (!pictureHeldAt(video, positionSeconds)) setBuffering(true);
        setRestartingTo(positionSeconds);
        // Frames resuming clears this (see the `playing` handler); the timer is
        // only a backstop for a rebuild that never completes, so the bar can't
        // be left pinned to a target nothing is heading for.
        if (coHostSeekHoldRef.current !== null) clearTimeout(coHostSeekHoldRef.current);
        coHostSeekHoldRef.current = setTimeout(() => {
          coHostSeekHoldRef.current = null;
          setRestartingTo(null);
        }, SEEK_TARGET_HOLD_MS);
      }
    }
    forgetHeardSeek();
    syncActionsRef.current?.sendSeek(positionSeconds, hold, ready);
  }, [handleHostSeek, pictureHeldAt, enoughHeldAt, forgetHeardSeek]);

  /**
   * Pause pressed by somebody who runs the room, or a request for one taken.
   * The host's picture plays on to the room's frame (pauseHostForRoom) and a
   * player on its own stops here; a co-host's stops with the room's answer,
   * where the room does (lib/pressIntent pausesAtOnce). Pressed again while
   * the host's plays on to the frame, it is the same pause.
   */
  const pressPause = useCallback((video: HTMLVideoElement) => {
    if (plannedStopRef.current) return;
    noteHostRanDry(false);
    hostHeldRef.current = false;
    const sync = syncActionsRef.current;
    const here = hostPositionForRoom();
    if (!pausesAtOnce(isHostRef.current, !!sync)) {
      logEvent("Sync", "pause pressed, stopping where the room does", { hereS: Number(here.toFixed(3)), ...snapshot(video) });
      sync?.sendPause(here, false);
      return;
    }
    let at = here;
    if (sync && isHostRef.current) at = pauseHostForRoom(video, here);
    else video.pause();
    logEvent("Sync", "pause pressed", { hereS: Number(here.toFixed(3)), atS: Number(at.toFixed(3)), leadMs: hostPauseLeadMs() });
    sync?.sendPause(at, true);
  }, [hostPositionForRoom, pauseHostForRoom, noteHostRanDry]);

  // The control bar's play/pause. It reports the element's own currentTime,
  // which reads 0 while the element has no media, and the place being left
  // while a skip rebuilds the stream — see hostPositionForRoom.
  const sendPauseForControls = useCallback(() => {
    const video = videoRef.current;
    if (video) pressPause(video);
  }, [pressPause]);
  const sendResumeForControls = useCallback(() => {
    sendRoomResume(hostPositionForRoom());
  }, [hostPositionForRoom, sendRoomResume]);

  /**
   * Toggle playback and announce it to the room. Shared by the spacebar shortcut
   * and by clicking the video itself, so both stay in step.
   *
   * Refs rather than state throughout: this is called from a window key listener
   * that is attached once, and re-binding it on every play/pause flip would drop
   * keystrokes during the swap.
   */
  const togglePlayPause = useCallback(() => {
    const video = videoRef.current;
    if (!video || !canControlRef.current) return;
    // On touch, the tap that brings the controls back shouldn't also pause. The
    // pointerdown that revealed them fires before this click, so Controls
    // records it and we ask rather than trying to observe it here.
    if (controlsRef.current?.consumeRevealTap()) return;
    // Held for the room is playing, as far as anybody pressing pause is
    // concerned — see SyncState.hostWaiting.
    const sync = syncStateRef.current;
    const resuming = video.paused && !(sync?.playing && (sync.hostWaiting || roomWaitRef.current || (isHostRef.current && hostRanDryRef.current)));
    // The button shows the press until the player has done it (lib/pressIntent).
    controlsRef.current?.noteIntent(resuming);
    if (resuming) {
      // Started when the room is — see sendRoomResume.
      sendRoomResume(hostPositionForRoom());
    } else {
      pressPause(video);
    }
    // Acknowledge the input. Clicking the picture otherwise gives no feedback
    // until the frame moves, which on a paused-to-playing transition can be
    // long enough to leave you wondering whether the click registered.
    setTapAck({ kind: resuming ? "play" : "pause", at: Date.now() });
  }, []);

  /**
   * The click a browser asked for before it would start this window
   * (playRefused), with the sound on: as play pressed, for one who runs the
   * room — from where the room is now (hostPositionForRoom), as casey's
   * press did on 4 November at 09:58:56 — and for anybody else, their start.
   */
  const startAfterRefusal = useCallback(() => {
    const video = videoRef.current;
    askedForClickRef.current = false;
    setPlayRefused(false);
    setSoundHeldBack(false);
    if (!video) return;
    video.muted = false;
    logEvent("Video", "started with the click the browser asked for", { paused: video.paused });
    if (!video.paused) return;
    const sync = syncStateRef.current;
    const held = sync?.playing && (sync.hostWaiting || roomWaitRef.current || (isHostRef.current && hostRanDryRef.current));
    if (canControlRef.current && !held) sendRoomResume(hostPositionForRoom());
    else video.play().catch(() => {});
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const video = videoRef.current;
      if (!video) return;
      if (e.target instanceof HTMLInputElement && e.target.type !== "range") return;
      if (e.target instanceof HTMLTextAreaElement) return;
      // Chords with Ctrl/Cmd/Alt belong to the browser or OS (Ctrl+Shift+I =
      // DevTools, Ctrl+Shift+M = device toolbar) — never treat them as ours
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Held down. Swallowed rather than ignored, so holding space still does
      // not scroll the page behind the player — only the toggle is skipped.
      if (e.repeat && NO_REPEAT_KEYS.has(e.key)) {
        e.preventDefault();
        return;
      }

      switch (e.key) {
        case "i":
        case "I":
          // Stats-for-nerds panel — available to every viewer (each has their
          // own HLS stream and buffer to inspect), not just the host.
          e.preventDefault();
          setShowStats((s) => !s);
          break;
        case " ":
          e.preventDefault();
          togglePlayPause();
          break;
        // Routed through the controls' skip accumulator rather than seeking
        // here, so holding or spamming an arrow key stacks into one seek and
        // shows the same running total as the on-screen ±10s buttons. Clamping
        // and the canControl check live in there too.
        case "ArrowLeft":
          e.preventDefault();
          e.stopPropagation();
          dropFocus();
          controlsRef.current?.queueSkip(-10);
          break;
        case "ArrowRight":
          e.preventDefault();
          e.stopPropagation();
          dropFocus();
          controlsRef.current?.queueSkip(10);
          break;
        case "m":
        case "M": {
          e.preventDefault();
          const level = getLevel(video);
          if (level > 0) {
            (video as any).__prevVolume = level;
            setLevel(video, 0);
          } else {
            // Fall back to the remembered level rather than full volume — this
            // path is hit when something else (the slider) did the muting.
            setLevel(video, (video as any).__prevVolume ?? loadVolume());
          }
          break;
        }
        case "ArrowUp":
          e.preventDefault();
          // Past 1 as well: the arrows reach everything the slider does, so a
          // quiet film can be turned up from the keyboard without hunting for
          // the bar.
          setLevel(video, Math.min(MAX_LEVEL, getLevel(video) + 0.1));
          break;
        case "ArrowDown":
          e.preventDefault();
          setLevel(video, Math.max(0, getLevel(video) - 0.1));
          break;
      }
    };
    // A control clicked kept focus, and in Discord the arrow keys then walked
    // the highlight from button to button instead of seeking. No control keeps
    // focus after a click — a slider neither, so the arrows seek rather than
    // move it — and the player's keys are taken before anything else sees them.
    const dropFocus = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLButtonElement || (focused instanceof HTMLInputElement && focused.type === "range")) focused.blur();
    };
    const afterClick = () => setTimeout(dropFocus, 0);
    window.addEventListener("pointerup", afterClick, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerup", afterClick, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
    // Everything the handler touches is a ref or a stable setter now that the
    // arrows go through controlsRef — the old handleHostSeek dep only existed to
    // keep the seek closure fresh, and rebinding the listener on every change of
    // it was never doing anything else.
  }, []);

  /** Tear the stream down without deciding where to go afterwards. */
  const teardownPlayback = useCallback((reason: string) => {
    logEvent("Player", "tearing down playback", {
      reason,
      isHost: isHostRef.current,
      ownsSession: ownsSessionRef.current,
      session: sessionIdRef.current?.substring(0, 8) ?? "none",
      ...snapshot(videoRef.current),
    });
    destroyLocal();
    if (restartTimerRef.current !== null) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    // Leaving the player is not leaving the room, and the stream is kept for
    // the walk back: coming out to browse and going straight back in used to
    // cost a whole fresh transcode, which is ten to fifteen seconds of loading
    // for something that was running a moment ago. The server keeps it alive
    // while this client is still connected and tears it down on disconnect, or
    // when nobody has been watching it for a while.
    //
    // The host still ends the room's playback, which stops every stream — that
    // is a decision about the room rather than about this client's tab.
    if (isHostRef.current) {
      syncActionsRef.current?.sendStop(reason === "item finished" ? "finished" : "closed");
    } else {
      logEvent("Player", "leaving the player, stream left running", {
        session: sessionIdRef.current?.substring(0, 8) ?? "none",
        owner: ownsSessionRef.current,
      });
    }
  }, [destroyLocal]);

  const endPlayback = useCallback(() => {
    teardownPlayback("user left the player");
    onBack();
  }, [teardownPlayback, onBack]);

  /**
   * Leave a finished episode for the show it belongs to, rather than for the
   * episode's own page.
   *
   * Backing out of an episode normally returns to where you came from, which is
   * right when you chose to leave. Reaching the end of one is different: the
   * episode you just watched is the least useful thing to be looking at, and
   * the show is where the rest of it is. Falls back to a plain back when there
   * is no show to go to — a film, or an episode whose parent we never learned.
   */
  const exitToShow = useCallback(() => {
    teardownPlayback("item finished");
    if (item.type === "episode" && item.grandparentRatingKey && onFinished) {
      onFinished(item);
      return;
    }
    onBack();
  }, [teardownPlayback, onBack, onFinished, item]);

  /** Whether this client has watched the title through — see isWatchedThrough. */
  const hasFinishedItem = useCallback((): boolean => {
    if (playbackEnded) return true;
    const meta = itemMeta?.ratingKey === item.ratingKey ? itemMeta : null;
    return isWatchedThrough(positionReached(), itemDurationS(), meta?.markers ?? [], playedThresholdRef.current);
  }, [playbackEnded, itemMeta, item.ratingKey, item.duration, fileLength]);

  /** Where playback has got to. Mid-restart the element sits at 0 with nothing
   *  loaded, and the last position playback really reached is the truth. */
  function positionReached(): number {
    const video = videoRef.current;
    return video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime > 0
      ? video.currentTime
      : lastGoodPositionRef.current;
  }

  /**
   * The title's runtime in seconds, or 0 when nothing knows it yet: Plex's,
   * unless a stream listed to its end (a copy made to the end of the file)
   * says the file is far shorter. Plex had Grimm S3E7, a 43-minute file, at
   * 97 hours, and JoJo S4E29 at an hour for 24 minutes: the bar ran on past
   * the film, with its last preview frame all the way (21 October).
   */
  function itemDurationS(): number {
    const meta = itemMeta?.ratingKey === item.ratingKey ? itemMeta : null;
    const durationMs = meta?.duration ?? item.duration ?? 0;
    const fileS = fileLength?.ratingKey === item.ratingKey ? fileLength.s : 0;
    if (durationMs > 0) return fileS > 0 && plexLengthWrong(durationMs / 1000, fileS) ? fileS : durationMs / 1000;
    const video = videoRef.current;
    return video && Number.isFinite(video.duration) ? video.duration : 0;
  }
  // For listeners attached once — see the near-end effect.
  runtimeRef.current = itemDurationS();

  /**
   * Whether a stream that can't be played past `breakAtS` may simply end there.
   *
   * When the title counts as watched by then, yes — and also when the break is
   * past the share of the runtime Plex counts as watched, even if a later
   * credits marker means the title doesn't count yet: there is a minute or two
   * left at most, and restarting a transcode for it only replays the same
   * break. That is the case this exists for. On The Queen's Gambit, Plex's
   * transcoder stopped 65s short of the runtime the file reports, and the
   * segments it then served for the rest would not decode, at the same place
   * every time.
   *
   * Anywhere earlier, a broken stream is still worth rebuilding.
   */
  const brokenStreamCanEnd = (breakAtS: number): boolean => {
    if (playbackEnded) return true;
    const at = Math.max(positionReached(), breakAtS);
    const duration = itemDurationS();
    // Only in the last few minutes: a break with more left than that is
    // rebuilt, never taken for the end. Coyote vs. Acme was ended 7 minutes
    // early on 7 December, past 90% of it but with its credits still to come.
    if (duration > 0 && duration - at > BREAK_TAIL_S) return false;
    const meta = itemMeta?.ratingKey === item.ratingKey ? itemMeta : null;
    return isWatchedThrough(at, duration, meta?.markers ?? [], playedThresholdRef.current)
      || (duration > 0 && at >= duration * playedThresholdRef.current);
  };
  brokenStreamCanEndRef.current = brokenStreamCanEnd;

  const handleBack = useCallback(() => {
    // A host who has finished the title has no use for PiP or a warning, and
    // nor does anyone still in the room — there is nothing left to watch.
    if (isHostRef.current && hasFinishedItem()) {
      logEvent("Player", "host left a finished title, ending stream", {
        ratingKey: item.ratingKey,
        ...snapshot(videoRef.current),
      });
      endPlayback();
      return;
    }
    // Ending the stream for other people needs their host's say-so. That is the
    // only case that asks; otherwise Back is the entry to PiP, and closing an
    // existing PiP leaves.
    const hasOtherViewers = (syncStateRef.current?.participants ?? []).some(
      (p) => p.userId !== selfUserId,
    );
    if (isHostRef.current && hasOtherViewers) {
      setConfirmingEnd(true);
      return;
    }
    if (!isPip && onMinimize) {
      // A host on their own who has watched less than a quarter of the title
      // ends the stream instead.
      const neededS = itemDurationS() * PIP_MIN_WATCHED_SHARE;
      if (isHostRef.current && watchedSRef.current < neededS) {
        logEvent("Player", "host left before watching enough for PiP, ending stream", {
          ratingKey: item.ratingKey,
          watchedS: Math.round(watchedSRef.current),
          neededS: Math.round(neededS),
        });
        endPlayback();
        return;
      }
      onMinimize();
      return;
    }
    endPlayback();
  }, [endPlayback, hasFinishedItem, item.ratingKey, item.duration, fileLength, selfUserId, isPip, onMinimize]);

  /**
   * Choose tracks.
   *
   * This no longer restarts anything by itself. It asks the room, and the server
   * decides what that means: it puts this client on the stream serving those
   * tracks — joining one that already exists, or creating one and making this
   * client its driver — and the assignment comes back as a `variant`, which the
   * effect above acts on. The rebuild, if there is one, happens there.
   *
   * The scope is the server's call too, and it depends on who is asking. A host
   * takes everyone watching the host's stream with them; anybody else moves
   * alone. That is the whole feature: the host still sets what the room hears by
   * default, and nobody is stuck with it.
   */
  const handleTrackChange = useCallback((
    partId: number,
    audioStreamID?: number,
    subtitleStreamID?: number,
  ) => {
    const audio = audioStreamID ?? currentAudioStreamRef.current ?? 0;
    const subtitle = subtitleStreamID ?? currentSubtitleStreamRef.current ?? 0;

    // Selecting what is already playing would cost this client — and, for a
    // host, everyone on their stream — a rebuild that changes nothing. Easy to
    // hit: reopening the switcher and tapping the ticked row.
    if (audio === (currentAudioStreamRef.current ?? 0) &&
        subtitle === (currentSubtitleStreamRef.current ?? 0)) {
      logEvent("Player", "track change skipped (already selected)", {
        partId, audioStreamID: audioStreamID ?? "unchanged",
        subtitleStreamID: subtitleStreamID ?? "unchanged",
      });
      setShowTrackSwitcher(false);
      return;
    }

    // A subtitle this player draws keeps it on the stream it is on; anything
    // else (other audio, a subtitle that has to be burned in) moves it to
    // another one.
    const drawn = subtitle !== 0 &&
      subtitleTracksRef.current?.find((t) => t.id === subtitle)?.external === true &&
      !failedSubtitlesRef.current.has(subtitle);
    const streamChanges = audio !== (currentAudioStreamRef.current ?? 0) ||
      (drawn ? 0 : subtitle) !== burnedSubtitleRef.current;

    // Hold the last frame over the swap, as before — a fork tears this client's
    // transcode down and waits out a new one. Nothing to hold when only the
    // subtitle drawn over the picture changes.
    if (streamChanges) beginSwitch(audioStreamID !== undefined ? "audio" : "subtitle", false);
    setShowTrackSwitcher(false);

    // The cached track list carries `selected` flags, which describe whichever
    // stream last started rather than this client's choice. Drop it so the
    // switcher re-reads instead of ticking a stale row.
    invalidateMeta(item.ratingKey);

    askedForTracksRef.current = true;
    logEvent("Player", "asking for tracks", {
      partId, audio, subtitle, drawn,
      from: variantRef.current?.variantKey ?? "none",
      sameStream: !streamChanges,
      role: isHostRef.current ? "host" : canControlRef.current ? "cohost" : "viewer",
    });
    const v = variantRef.current;
    syncActionsRef.current?.sendSetTracks(audio, subtitle, drawn,
      v && v.ratingKey === itemRef.current.ratingKey
        ? qualityForTracks(streamNotesRef.current, v.quality, preferredQuality())
        : preferredQuality());
  }, [item.ratingKey]);



  /**
   * Track selection from the switcher. The host applies it directly — it owns
   * the transcode, and burned-in subtitles only change by restarting it. A
   * co-host can't do that, so it sends the request and the host performs it.
   */
  /**
   * Everyone changes their own tracks now, so there is nothing to relay.
   *
   * A co-host used to be unable to apply one — subtitles are burned into the
   * transcode, so their request had to be performed by the host, which changed
   * it for the entire room. Forking made that unnecessary: the request goes to
   * the server, which moves the sender onto a stream that has those tracks.
   */
  const handleTrackSelect = handleTrackChange;

  // Skip to the end of the active marker. Uses handleHostSeek (not
  // handleSeekRestart) so a typical 60-100s intro takes the cheap in-place path —
  // it's under FAR_SEEK_THRESHOLD_S, and the 6s stall timeout still covers the
  // case where those segments turn out not to be buffered. handleHostSeek also
  // calls sendSeek, so viewers follow with no sync-layer changes.
  const handleSkipMarker = useCallback(() => {
    if (!activeMarker) return;
    setActiveMarker(null); // instant feedback; the timeupdate tick would clear it ~250ms later
    noteSeekCause(activeMarker.type === "credits" ? "skip credits" : "skip intro");
    handleSeekCommand(activeMarker.end);
  }, [activeMarker, handleSeekCommand]);

  /**
   * Advance to the next item: the queued one if there is one, else the
   * auto-resolved next episode. Nothing calls this automatically — playback
   * running to the end no longer advances on its own.
   */
  /** Switch the room to a specific item. Co-hosts relay; the host performs it. */
  const playItem = useCallback((target: QueueItem | null, fromQueue = false, cause?: PlayCause) => {
    if (!target) return;
    // Starting a title is host-only server-side, so a co-host asks the host to
    // do it rather than changing its own view to no room-wide effect.
    if (!isHostRef.current) {
      syncActionsRef.current?.sendPlayItem(target.ratingKey);
      return;
    }
    // handlePlayNext resolves the new file from saved portable preferences.
    // Refresh those from what the host is demonstrably playing now, rather
    // than trusting the last picker interaction from this or another show.
    // A language chosen in Settings isn't overwritten by that, so what is
    // being watched is also carried to the next title directly.
    const observed = watchedTrackPrefsRef.current;
    if (observed?.ratingKey === itemRef.current.ratingKey) {
      saveTrackPrefs(observed.prefs);
      carryTrackPrefs(observed.prefs);
    }
    if (fromQueue) syncActionsRef.current?.sendQueueRemove(target.ratingKey);
    if (cause) notePlayCause(fromQueue ? "queue" : cause, target.ratingKey);
    onPlayNext?.(target);
  }, [onPlayNext]);

  /**
   * The card's action: a queued item wins over the resolved sibling, since it's
   * a deliberate choice rather than a guess.
   */
  const playNextItem = useCallback((cause: PlayCause = "up next") => {
    const queue = syncStateRef.current?.queue;
    const queued = queue && queue.length > 0 ? queue[0] : null;
    if (queued) playItem(queued, true, cause);
    else playItem(toQueueItem(nextEpisodeRef.current, subtitlesOnRef.current), false, cause);
  }, [playItem, subtitles]);
  const playNextFromEndScreen = useCallback(() => playNextItem("end screen"), [playNextItem]);
  const playNextFromCard = useCallback(() => playNextItem("up next"), [playNextItem]);

  // Control-bar episode navigation. Deliberately ignores the queue: these mean
  // "move through the series", not "play whatever is queued next".
  const playPrevEpisode = useCallback(() => {
    playItem(toQueueItem(prevEpisodeRef.current, subtitlesOnRef.current), false, "previous episode");
  }, [playItem, subtitles]);

  const playNextEpisode = useCallback(() => {
    playItem(toQueueItem(nextEpisodeRef.current, subtitlesOnRef.current), false, "next episode");
  }, [playItem, subtitles]);

  const playItemRef = useRef(playItem);
  playItemRef.current = playItem;

  // Host: perform a switch a co-host asked for. The ratingKey has to match one of
  // the candidates we already hold (queued item, next or previous episode) —
  // that doubles as a staleness guard, so a laggy press can't jump the room
  // somewhere unexpected after we've already moved on.
  useEffect(() => {
    const req = syncState?.playItemRequest;
    if (!req || !isHostRef.current) return;
    const queued = syncStateRef.current?.queue?.[0] ?? null;
    if (queued?.ratingKey === req.ratingKey) {
      playItemRef.current(queued, true);
      return;
    }
    for (const candidate of [nextEpisodeRef.current, prevEpisodeRef.current]) {
      if (candidate?.ratingKey === req.ratingKey) {
        playItemRef.current(toQueueItem(candidate, subtitlesOnRef.current));
        return;
      }
    }
  }, [syncState?.playItemRequest?.seq]);

  // Track whether we're near the end of the item. Replaces a version that
  // latched true and never cleared, so the card stayed up after rewinding —
  // this recomputes each tick like the marker effect and only sets on a flip.
  useEffect(() => {
    // Deliberately not gated on canControl. It used to be, which meant a viewer
    // never learned the item had finished — the end-of-playback screen is for
    // everyone, and a viewer sitting on black is exactly the case it exists for.
    // The corner "up next" card stays host-only; that gate lives on `showNextUp`,
    // not here.
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => {
      // Against where the content really ends, when the stream stops short —
      // and against the title's runtime for a copied stream, whose element only
      // knows as much of the film as has been measured.
      const runtime = copiedStreamRef.current ? runtimeRef.current : video.duration;
      const d = Math.min(runtime, contentEndsAtRef.current ?? Infinity);
      const remaining = d - video.currentTime;
      // No `remaining > 0` guard: once the episode finishes there is nothing on
      // screen but black, which is precisely when the card matters most. Nothing
      // auto-advances any more, so hiding it here would strand the room.
      const near = Number.isFinite(d) && d > 60 && remaining <= 30;
      setNearEnd((prev) => (prev === near ? prev : near));
    };
    // timeupdate stops firing at the end, so latch explicitly on `ended` too —
    // covers the video finishing without a final tick close enough to the end.
    // Confirmed against the server logs: `ended` does fire here, on viewers'
    // elements as well as the host's, so this is the trigger rather than a
    // guess at one.
    const onEnded = () => {
      logEvent("Video", "reached end of item", {
        ratingKey: item.ratingKey,
        canControl,
        ...snapshot(video),
      });
      setNearEnd(true);
      setPlaybackEnded(true);
    };
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("ended", onEnded);
    return () => {
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("ended", onEnded);
    };
  }, [canControl, item.ratingKey]);

  /**
   * How long this title has actually played here, in seconds: time spent
   * watching, not where the playhead is. Paused and stalled time add nothing,
   * and nor does a seek's jump. Back reads it — see PIP_MIN_WATCHED_SHARE.
   */
  const watchedSRef = useRef(0);
  useEffect(() => {
    watchedSRef.current = 0;
    const video = videoRef.current;
    if (!video) return;
    let last: number | null = null;
    const onTime = () => {
      const at = video.currentTime;
      // Playing moves the time a fraction of a second between updates.
      if (last !== null && !video.paused && at > last && at - last < 10) watchedSRef.current += at - last;
      last = at;
    };
    // Count again from wherever a seek lands.
    const onSeeking = () => { last = null; };
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("seeking", onSeeking);
    return () => {
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("seeking", onSeeking);
    };
  }, [item.ratingKey]);

  // Track whether the playhead is inside an intro/credits window. Shown to
  // anyone with transport rights, since skipping is a transport action.
  // Recomputed from scratch each tick rather than latched, so the button clears
  // within ~250ms when playback leaves the window in either direction, and
  // reappears on a rewind back into it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !canControl || markers.length === 0) return;
    const onTime = () => {
      const t = video.currentTime;
      const found = markers.find((m) => t >= m.start && t < m.end) ?? null;
      // Marker objects are stable for the item's lifetime, so identity comparison
      // is sound and keeps this to two re-renders per marker, not four per second.
      setActiveMarker((prev) => (prev === found ? prev : found));
    };
    video.addEventListener("timeupdate", onTime);
    return () => video.removeEventListener("timeupdate", onTime);
  }, [canControl, markers]);

  // Build rich display title for Controls top bar. The host's item comes from a
  // library listing, which can't know its file plays more than one episode
  // (S02E18-E19); the metadata can, so a multi-episode file names them all.
  const displayTitle = formatMediaTitle(
    item.fileEpisodes ? item : { ...item, fileEpisodes: zoomMeta?.fileEpisodes },
  );
  // For the room's copy of the title, which is sent from callbacks.
  displayTitleRef.current = displayTitle;

  // What to offer next, and whether to offer it. A queued item wins over the
  // auto-resolved sibling — it's a deliberate choice rather than a guess.
  const queuedNext = syncState?.queue?.[0] ?? null;
  const upNextItem = queuedNext ?? nextEpisode;
  // Who is on screen, worked out by the server as it plays (lib/castInScene).
  const castWanted = useCastShown();
  const { status: castStatus, statusRef: castStatusRef, left: castLeftOut } = useCastInScene({
    ratingKey: item.ratingKey, partId: filePartId, enabled: castWanted && filePartId !== null, videoRef,
    headingToS: restartingTo, away: isPip, nextKey: upNextItem?.ratingKey ?? null,
  });
  const castList = useCastList();
  // Turned off with the list open: enabled again, it doesn't open by itself.
  const { close: closeCastList } = castList;
  useEffect(() => { if (!castWanted) closeCastList(); }, [castWanted, closeCastList]);
  const openCastPerson = (person: CastPerson) => {
    // Clicked open it is there again when the player is; pointed at, no longer.
    castList.leave();
    onOpenPerson?.(person);
  };
  // Trigger on the credits marker OR near the end: credits markers aren't
  // guaranteed (libraries without Plex credit detection return none), so a
  // credits-only trigger would silently never fire for many users.
  const showNextUp =
    canControl &&
    !!upNextItem &&
    dismissedFor !== item.ratingKey &&
    (nearEnd || activeMarker?.type === "credits");
  const showSkip = !!activeMarker && canControl;

  // Finished, with nothing to follow it — a film, or the last episode of a run.
  // Leaving the player puts everyone back on the title's page, which is where
  // you'd go anyway; sitting on black was never a state anyone wanted to be in.
  //
  // Waits for the sibling lookup so a series never exits on a stale "nothing
  // next", and runs once — endPlayback tears down the session, and a second
  // call would try to stop a session that no longer exists.
  const exitedOnEndRef = useRef(false);
  useEffect(() => {
    if (!playbackEnded || !siblingsResolved || upNextItem) return;
    if (exitedOnEndRef.current) return;
    exitedOnEndRef.current = true;
    logEvent("Player", "playback finished with nothing next, leaving player", {
      ratingKey: item.ratingKey,
      type: item.type,
      isHost: isHostRef.current,
    });
    exitToShow();
  }, [playbackEnded, siblingsResolved, upNextItem, exitToShow, item.ratingKey, item.type]);
  useEffect(() => {
    exitedOnEndRef.current = false;
    setPlaybackDead(false);
  }, [item.ratingKey]);

  // Whether the socket has been down long enough to be worth saying so. The
  // delay is what keeps an ordinary reconnect — which takes well under a
  // second — from flashing a banner across the picture.
  const [showReconnecting, setShowReconnecting] = useState(false);
  const socketDown = syncState ? !syncState.connected : false;
  useEffect(() => {
    if (!socketDown) {
      setShowReconnecting(false);
      return;
    }
    const timer = setTimeout(() => setShowReconnecting(true), 2500);
    return () => clearTimeout(timer);
  }, [socketDown]);

  // Viewer status pill: what the host is doing to shared playback. Seeking is a
  // brief flash (takes precedence), for anybody who didn't make the seek;
  // paused persists while the stream sits paused, for pure viewers. Never over
  // an error/disconnect/recovery banner.
  const streamActive = !!syncState?.ratingKey && !error && !recovering;
  const hostPaused = !canControl && streamActive && syncState?.playing === false;
  // Holding for the room — anybody's picture not ready, or this one ahead of
  // the room — is the loading screen, like any other wait for a picture.
  // So is a backfill, with its countdown: a still of where it waits, or black,
  // said nothing about what it was doing (18 Oct).
  const backfillShown = backfilling && !isHost && syncState?.playing === false;
  // Up, it stays up while this player waits for the room, until it plays: a
  // backfill called off by the room playing again went to its new place at
  // full brightness for most of a second, and read as about to play (18 Oct).
  const keptUp = waitingForRoom && loadingUpRef.current && (syncState?.playing || backfilling);
  const loadingShown = !isPip && (buffering || roomHolding || backfillShown || keptUp || (noPicture && !!syncState?.ratingKey)) && !error;
  loadingUpRef.current = loadingShown;
  /**
   * What holds the loading screen up, said as it goes up, as what holds it
   * changes, and as it comes down: on 11 December a viewer's picture played
   * in step with the room for two seconds under it after a title change, and
   * nothing said why.
   */
  const loadingWhy = loadingShown
    ? [buffering && "buffering", roomHolding && "the room holding", backfillShown && "a backfill",
      keptUp && "a wait for the room", noPicture && !!syncState?.ratingKey && "no picture"].filter(Boolean).join(", ")
    : "";
  useEffect(() => {
    logEvent("Player", loadingWhy ? "the loading screen up" : "the loading screen down", loadingWhy ? { for: loadingWhy } : {});
  }, [loadingWhy]);
  // Held for the host's stream, which is coming back for a switch of the
  // host's own — see SyncState.hostSwitching. Said until the loading screen
  // is down: the room runs again a moment before this player's picture
  // moves, and that moment read "Buffering…".
  const [heldForHostSwitch, setHeldForHostSwitch] = useState<Switching | null>(null);
  const hostSwitching = !isHost && roomHolding ? syncState?.hostSwitching ?? null : null;
  useEffect(() => {
    if (hostSwitching) setHeldForHostSwitch(hostSwitching);
    else if (!loadingShown) setHeldForHostSwitch(null);
  }, [hostSwitching, loadingShown]);
  // And a new title loads as a new title.
  useEffect(() => setHeldForHostSwitch(null), [item.ratingKey]);
  // Whoever seeked — this player never hears of its own.
  const seekingText = syncState?.seekByHost === false ? "Co-host is seeking…" : "Host is seeking…";
  // And for as long as the room waits for the host's picture after its skip
  // to somewhere it had it, without the loading screen (HELD_SKIP_QUIET_MS):
  // a still picture with nothing said read as stuck.
  const heldSkipShown = !isHost && !!syncState?.heldSkipWait && !!syncState.hostWaiting;
  // The skip itself, for its first moments (seekFlash) and while it is this
  // player's own picture that loads; after them, this player's picture in
  // and the room still waiting, the wait is the host's: "Waiting for host…"
  // (waitingOnHost) — "Host is seeking…" all through it read as wrong on 17
  // December, the host long since skipped.
  const seekingStatus = !streamActive || (!hostSeeking && !heldSkipShown) ? null
    : !seekFlash && waitingOnHost ? waitingForHostTitle()
    : seekingText;
  const viewerStatus = seekingStatus ?? (hostPaused ? "Host paused the video" : null);
  // The loading screen says why while the skip loads, and the skip is over
  // when it goes — not a moment earlier, which put "Buffering…" back.
  const seekLoading = hostSeeking && loadingShown && (seekFlash || !waitingOnHost);
  if (seekLoading) seekLoadingSeenRef.current = true;
  useEffect(() => {
    if (!hostSeeking || loadingShown || !seekLoadingSeenRef.current) return;
    const left = Math.max(0, HOST_SEEKING_FLASH_MS - (Date.now() - hostSeekingAtRef.current));
    const done = setTimeout(() => setHostSeeking(false), left);
    return () => clearTimeout(done);
  }, [hostSeeking, loadingShown]);
  // The switch is said until the picture is back — see switchingFor: until a
  // stream built since it began has shown a frame and the loading screen is
  // down, not merely until the loading screen is. Between the freeze-frame
  // lifting and the loading screen coming up there is a moment with neither.
  useEffect(() => {
    if (switchingFor && streamShownAt >= switchingFor.since && !loadingShown) sayingSwitch(null);
  }, [switchingFor, streamShownAt, loadingShown]);
  // A switch whose stream never comes says so for a minute, no longer — and
  // its frame is not held over the picture for ever.
  useEffect(() => {
    if (!switchingFor) return;
    const done = setTimeout(() => {
      sayingSwitch(null);
      setTrackSwitching(null);
    }, Math.max(0, SWITCH_SAID_MAX_MS - (Date.now() - switchingFor.since)));
    return () => clearTimeout(done);
  }, [switchingFor]);
  // Paused only to wait for the room, which is still playing.
  const heldForRoom = !!syncState?.playing && (syncState.hostWaiting || waitingForRoom || (isHost && hostRanDry));

  const playerContainerStyle: CSSProperties = isPip
    ? {
        ...styles.container,
        ...styles.pipContainer,
        left: pipRect.left,
        top: pipRect.top,
        width: pipRect.width,
        height: pipRect.height,
        overflow: "hidden",
        transition: pipInteracting
          ? "none"
          : "left 320ms cubic-bezier(.2,.8,.2,1), top 320ms cubic-bezier(.2,.8,.2,1), width 320ms cubic-bezier(.2,.8,.2,1), height 320ms cubic-bezier(.2,.8,.2,1)",
      }
    : { ...styles.container, ...styles.fullContainer };

  const pipDockAtStart = pipDock.offset <= 0.01;
  const pipDockAtEnd = pipDock.offset >= 0.99;
  const pipTouchesTop = pipDock.edge === "top"
    || ((pipDock.edge === "left" || pipDock.edge === "right") && pipDockAtStart);
  const pipTouchesBottom = pipDock.edge === "bottom"
    || ((pipDock.edge === "left" || pipDock.edge === "right") && pipDockAtEnd);
  const pipTouchesLeft = pipDock.edge === "left"
    || ((pipDock.edge === "top" || pipDock.edge === "bottom") && pipDockAtStart);
  const pipTouchesRight = pipDock.edge === "right"
    || ((pipDock.edge === "top" || pipDock.edge === "bottom") && pipDockAtEnd);
  const pipResizeHandles = (["top-left", "top-right", "bottom-left", "bottom-right"] as const).filter((handle) => {
    if (handle.startsWith("top") && pipTouchesTop) return false;
    if (handle.startsWith("bottom") && pipTouchesBottom) return false;
    if (handle.endsWith("left") && pipTouchesLeft) return false;
    if (handle.endsWith("right") && pipTouchesRight) return false;
    return true;
  });

  return (
    <div
      ref={zoomRootRef}
      style={{ ...playerContainerStyle, touchAction: "none" }}
      data-presentation={presentation}
      onMouseEnter={isPip && !pipPhone ? () => setPipControlsVisible(true) : undefined}
      onMouseLeave={isPip && !pipPhone ? () => setPipControlsVisible(false) : undefined}
      onPointerDown={isPip ? startPipDrag : undefined}
      onPointerMove={isPip ? movePip : undefined}
      onPointerUp={isPip ? endPipDrag : undefined}
      onPointerCancel={isPip ? endPipDrag : undefined}
      onLostPointerCapture={isPip ? endPipDrag : undefined}
      onDoubleClick={isPip && !pipPhone ? restoreFromPip : undefined}
      onDragStart={isPip ? (event) => event.preventDefault() : undefined}
      // A click on the picture while the controls are hidden: the press lands
      // on the video, brings the controls back, and the release lands on them,
      // so the browser gives the click to what the two share — this — and
      // neither the video's click-to-pause nor the controls' saw it. Only
      // every other click on the picture paused (17 Oct).
      //
      // Pressed on the picture, then: a press on a control let go of over the
      // picture, as the controls faded under it, is the same click the other
      // way round, and it paused the room (21 Oct).
      onPointerDownCapture={(event) => { pressedOnRef.current = event.target; }}
      onClick={isPip ? undefined : (event) => {
        const pressedOn = pressedOnRef.current;
        pressedOnRef.current = null;
        if (event.target === event.currentTarget && (pressedOn === videoRef.current || pressedOn === event.currentTarget)) togglePlayPause();
      }}
    >
      {!isPip && (syncState?.authFailed ? (
        <div style={styles.error}>Session expired — please close and restart the activity</div>
      ) : syncState?.reconnectFailed ? (
        // A retry, rather than only telling someone to leave the call and come
        // back. Twenty automatic attempts can all fail to a thirty-second
        // network blip, and the connection is usually fine by the time anyone
        // reads this.
        <div style={styles.error}>
          Connection lost
          <button className="btn" style={styles.inlineRetryBtn} onClick={() => syncActions?.retryConnection()}>
            Reconnect
          </button>
        </div>
      ) : error ? (
        <div style={styles.error}>{error}</div>
      ) : showReconnecting ? (
        // A dropped socket used to be completely silent here until all twenty
        // automatic attempts had failed — over a minute of pressing pause and
        // watching nothing happen to anyone else, with no way to tell that from
        // the room simply ignoring you. Held back a couple of seconds so an
        // ordinary blip doesn't flash a banner over the film.
        <div style={styles.reconnecting}>
          Reconnecting to the watch party… (playback continues locally)
        </div>
      ) : null)}

      {!isPip && zoomNotice && (
        <div style={{ ...styles.viewerStatus, top: `calc(var(--sait, 0px) + ${(zoomPhone ? 76 : 18) + (viewerStatus ? 46 : 0)}px)` }} role="status" aria-live="polite">
          {zoomNotice}
        </div>
      )}
      {/* Viewer status — what the host is doing to shared playback. Not while
          the loading screen already says the same thing in the middle. */}
      {!isPip && viewerStatus && !loadingShown && (
        <div style={styles.viewerStatus} role="status" aria-live="polite">
          {seekingStatus ? (
            <span style={styles.viewerStatusSpinner} />
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style={{ flexShrink: 0 }}>
              <rect x="4" y="3" width="3" height="10" rx="1" />
              <rect x="9" y="3" width="3" height="10" rx="1" />
            </svg>
          )}
          {viewerStatus}
        </div>
      )}

      {/* Loading screen — whenever the picture should be moving and isn't, or
          there is no picture yet. "Loading…" or "Buffering…", nothing more —
          or, waiting ahead of the room, how long until it gets here. */}
      {playRefused && (
        <button type="button" style={styles.clickToStart} onClick={startAfterRefusal}>
          <span style={styles.clickToStartIcon} aria-hidden="true">{"\u25B6"}</span>
          <span>Click to start</span>
          <span style={styles.clickToStartNote}>The browser needs a click in this window before it can play.</span>
        </button>
      )}
      {loadingShown && !playRefused && (
        <div style={styles.bufferingOverlay} role="status" aria-live="polite" data-loading-screen="">
          <div style={styles.bufferingSpinner} />
          <span style={styles.bufferingText}>
            {loadingScreenSays({
              stuck: decoderStuck ? STUCK_PICTURE_TEXT : null,
              seeking: seekLoading ? seekingText : null,
              forRoom: loadingForRoom ? loadingText : null,
              switching: switchingFor ? switchingText(switchingFor.kind, switchingFor.byHost)
                : heldForHostSwitch ? switchingText(heldForHostSwitch, true) : null,
              otherwise: loadingText,
            })}
          </span>
        </div>
      )}

      {/* Click the picture to play/pause, as every other video player does.
          togglePlayPause no-ops for a plain viewer. Overlays (controls,
          dialogs, skip buttons) sit above this and handle their own clicks, so
          they never fall through to here.

          Deliberately no pointer cursor: the picture is a picture, and every
          player leaves the ordinary arrow over it. A hand belongs to the
          controls, which have their own.

          In a PiP, this player's or Discord's, the picture is copied onto a
          canvas over the video, a frame at a time, and that is what shows. In
          Vesktop (Discord's web client in Electron 44.9.3, Chrome 152, on
          Windows) both PiPs went black on 6 November, the subtitles still
          drawn over them and a corner of the picture showing; in Discord's
          own client they played. Where it can, Chrome hands a playing video to
          the GPU to show on its own, and where something rounds its corners,
          as both PiPs do, shows it under the page through a hole cut for it.
          Most likely the hole came out where it should and the picture didn't.
          A filter that changes nothing, which should have kept Chrome from
          doing that, left both PiPs black there all the same. A canvas is
          drawn with the page, whatever Chrome does with the video it covers.
          The full player shows the video itself: it played there, and that
          costs least. */}
      <video
        ref={videoRef}
        style={{
          ...styles.video,
          ...zoomPictureStyle,
          ...(isPip ? { objectFit: "cover" as const } : {}),
        }}
        playsInline
        onClick={isPip ? undefined : togglePlayPause}
      />
      {copyPicture && (
        <canvas
          ref={pictureCopyRef}
          aria-hidden="true"
          data-picture-copy=""
          style={{ ...styles.pictureCopy, ...zoomPictureStyle, ...(isPip ? { objectFit: "cover" as const } : {}) }}
        />
      )}
      {soundHeldBack && !playRefused && (
        <div style={styles.soundHeldBack} role="status">
          Sound is off: the browser didn't let this window start with it. Click anywhere to turn it on.
        </div>
      )}
      {decoderStuck && !loadingShown && (
        <div style={{ ...styles.soundHeldBack, ...(soundHeldBack && !playRefused ? { top: 64 } : {}) }} role="alert">
          {STUCK_PICTURE_TEXT}
        </div>
      )}

      {isPip && !playbackEnded && (pipPhone || pipControlsVisible) && (
        <div style={styles.pipControls}>
          {canControl && <button
            type="button"
            data-pip-control
            aria-label={pipPlaying ? "Pause" : "Play"}
            style={{
              ...styles.pipControlBtn,
              ...(pipPhone ? styles.pipTopLeftBtn : styles.pipBottomCenterBtn),
            }}
            onClick={(event) => {
              event.stopPropagation();
              togglePlayPause();
            }}
          >
            {pipPlaying ? (
              <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <rect x="4" y="3" width="4" height="14" rx="1" />
                <rect x="12" y="3" width="4" height="14" rx="1" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M5 3.5 16 10 5 16.5Z" />
              </svg>
            )}
          </button>}
          {!pipPhone && (
            <button
              type="button"
              data-pip-control
              aria-label="Return to full player"
              style={{ ...styles.pipControlBtn, ...styles.pipTopLeftBtn }}
              onClick={(event) => {
                event.stopPropagation();
                onRestore?.();
              }}
            >
              <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M7 4H4v3M13 4h3v3M7 16H4v-3M13 16h3v-3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          <button
            type="button"
            data-pip-control
            aria-label="Close picture in picture"
            style={{ ...styles.pipControlBtn, ...styles.pipTopRightBtn }}
            onClick={(event) => {
              event.stopPropagation();
              handleBack();
            }}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}

      {isPip && !pipPhone && pipResizeHandles.map((handle) => (
        <div
          key={handle}
          aria-label={`Resize picture in picture from ${handle}`}
          role="separator"
          style={{
            ...styles.pipResizeHandle,
            ...(handle.includes("left") ? { left: 0 } : { right: 0 }),
            ...(handle.includes("top") ? { top: 0 } : { bottom: 0 }),
            cursor: handle === "top-left" || handle === "bottom-right" ? "nwse-resize" : "nesw-resize",
          }}
          onPointerDown={(event) => startPipResize(event, handle)}
          onPointerMove={movePipResize}
          onPointerUp={endPipResize}
          onPointerCancel={endPipResize}
          onLostPointerCapture={endPipResize}
        />
      ))}

      {/* The last frame, standing in while the pipeline is rebuilt. Sits above
          the (currently blank) video and below every real overlay, so the
          buffering spinner and the seeking badge still read on top of it.
          Decorative only — clicks pass through to the video for play/pause. */}
      {holdingFrame && canvasRef.current && (
        <canvas
          aria-hidden="true"
          style={{ ...styles.heldFrame, ...zoomPictureStyle, ...(isPip ? { objectFit: "cover" as const } : {}) }}
          ref={(el) => {
            const src = canvasRef.current;
            if (!el || !src) return;
            el.width = src.width;
            el.height = src.height;
            el.getContext("2d")?.drawImage(src, 0, 0);
          }}
        />
      )}

      {/* Play/pause acknowledgement — purely decorative, so it never takes
          pointer events away from the picture underneath. */}
      {!isPip && tapAck && (
        <div key={tapAck.at} style={styles.tapAck} aria-hidden="true"
             onAnimationEnd={() => setTapAck(null)}>
          {tapAck.kind === "play" ? (
            <svg width="34" height="34" viewBox="0 0 22 22" fill="none">
              <path d="M5 3.5L18 11L5 18.5V3.5Z" fill="currentColor" />
            </svg>
          ) : (
            <svg width="34" height="34" viewBox="0 0 22 22" fill="none">
              <rect x="5" y="3.5" width="4.5" height="15" rx="1.2" fill="currentColor" />
              <rect x="12.5" y="3.5" width="4.5" height="15" rx="1.2" fill="currentColor" />
            </svg>
          )}
        </div>
      )}

      {/* Finished, with something to follow it. Full-screen rather than the
          corner card, because at this point there is nothing else on screen —
          and unlike that card, viewers see it too. Nothing auto-advances. */}
      {playbackEnded && upNextItem && (
        <EndCard
          item={upNextItem}
          source={queuedNext ? "queue" : "series"}
          onPlay={canControl ? playNextFromEndScreen : undefined}
          onExit={exitToShow}
          onClose={isPip ? handleBack : undefined}
          compact={isPip}
        />
      )}

      {/* Track switching freeze-frame overlay */}
      {!isPip && trackSwitching && (
        <div style={styles.trackSwitchOverlay}>
          {canvasRef.current && (
            <canvas
              ref={(el) => {
                if (el && canvasRef.current) {
                  el.width = canvasRef.current.width;
                  el.height = canvasRef.current.height;
                  el.getContext("2d")!.drawImage(canvasRef.current, 0, 0);
                }
              }}
              style={{ ...styles.trackSwitchCanvas, ...zoomPictureStyle }}
            />
          )}
          <div style={styles.coverTop}>
            <PlayerTopBar title={displayTitle} onBack={handleBack} />
          </div>
          <div style={styles.trackSwitchMessage}>
            <div style={styles.bufferingSpinner} />
            <span style={styles.bufferingText}>{switchingText(trackSwitching, trackSwitchByHost)}</span>
          </div>
        </div>
      )}

      {/* Recovery overlay (stream interrupted) */}
      {!isPip && recovering && (
        <div style={styles.trackSwitchOverlay}>
          {canvasRef.current && (
            <canvas
              ref={(el) => {
                if (el && canvasRef.current) {
                  el.width = canvasRef.current.width;
                  el.height = canvasRef.current.height;
                  el.getContext("2d")!.drawImage(canvasRef.current, 0, 0);
                }
              }}
              style={{ ...styles.trackSwitchCanvas, ...zoomPictureStyle }}
            />
          )}
          <div style={styles.coverTop}>
            <PlayerTopBar title={displayTitle} onBack={handleBack} />
          </div>
          <div style={styles.trackSwitchMessage}>
            <div style={styles.bufferingSpinner} />
            <span style={styles.bufferingText}>Stream interrupted — Reconnecting...</span>
          </div>
        </div>
      )}

      {/* Recovery exhausted — manual retry */}
      {!isPip && playbackDead && !recovering && !error && (
        <div style={styles.trackSwitchOverlay}>
          <div style={styles.trackSwitchMessage}>
            <span style={{ color: "#e74c3c", fontSize: "16px", fontWeight: 600 }}>Stream lost</span>
            <button className="btn"
              onClick={() => {
                recoveryAttemptRef.current = 0;
                mediaErrorCountRef.current = 0;
                recoveryPositionRef.current = recoveryPositionRef.current || 0;
                seekOffsetRef.current = recoveryPositionRef.current;
                setPlaybackDead(false);
                setRetryKey((k) => k + 1);
                setRecovering(true);
              }}
              style={{
                padding: "10px 24px", borderRadius: "8px", border: "none",
                background: "#e5a00d", color: "#000", fontSize: "14px",
                fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
              }}
            >
              Retry
            </button>
            <button className="btn"
              onClick={handleBack}
              style={{
                padding: "8px 20px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.2)",
                background: "transparent", color: "#888", fontSize: "13px",
                cursor: "pointer", fontFamily: "inherit",
              }}
            >
              Go Back
            </button>
          </div>
        </div>
      )}

      <StatsOverlay
          visible={!isPip && showStats}
          videoRef={videoRef}
          hlsRef={hlsRef}
          sessionId={sessionIdRef.current}
          notes={streamNotes}
          quality={quality}
          downloadedAheadS={downloadedAheadS}
          subtitle={{ track: activeSubtitleTrack, shown: subtitleShown, failed: sidecarFailed }}
          subtitleStatusRef={subtitleStatusRef}
          previewPartId={previewPartId}
          previewStatusRef={previewStatusRef}
          castStatusRef={castStatusRef}
          lastSegmentRef={lastSegmentRef}
          downloadMeter={downloadMeter}
          runtimeS={itemDurationS() || null}
          syncInfo={statsSync}
          onClose={() => setShowStats(false)}
        />

      {!isPip && <Controls
        videoRef={videoRef}
        cast={castFound(castStatus) ? { status: castStatus, list: castList, language: audioLanguage(zoomMeta, variant?.audioStreamId ?? currentAudioStreamRef.current), onOpenPerson: openCastPerson } : null}
        downloadedAheadS={downloadedAheadS}
        othersShort={othersShort}
        handleRef={controlsRef}
        isHost={isHost}
        title={displayTitle}
        onBack={handleBack}
        onToggleStats={() => setShowStats((s) => !s)}
        statsActive={showStats}
        canControl={canControl}
        onSkipStarted={ownSkipStarted}
        // Only for someone who cannot press pause themselves — the control
        // hides itself on the strength of this being absent.
        onRequestTransport={
          !canControl && syncActions ? syncActions.sendTransportRequest : undefined
        }
        endsAtS={contentEndsAtS}
        // The title's runtime, always. A stream only knows as much of it as it
        // has loaded — a copy started mid-film reaches a few segments past
        // where it began — and while a seek restart loads, the bar measured
        // against that ran off its end.
        runtimeS={itemDurationS() || null}
        held={heldForRoom}
        onSyncPause={canControl && syncActions ? sendPauseForControls : undefined}
        onSyncResume={canControl && syncActions ? sendResumeForControls : undefined}
        onSyncSeek={canControl ? syncActions?.sendSeek : undefined}
        onSeekRestart={canControl ? handleSeekCommand : undefined}
        // Everyone, not just whoever can drive the room. Choosing tracks puts
        // you on a stream that has them; it is a preference, not a control.
        onOpenTrackSwitcher={() => setShowTrackSwitcher(true)}
        onSurfaceClick={canControl ? togglePlayPause : undefined}
        restartingTo={restartingTo}
        peopleCount={syncState?.participants?.length}
        // Everyone, not just the host: seeing who else is in the room is
        // read-only information, and gating it meant a viewer had to leave the
        // video to find out. PeoplePanel already hides every role action behind
        // its own isHost prop, so a viewer opening this gets the roster and the
        // HOST/CO-HOST badges and no buttons.
        onOpenPeople={() => setShowPeoplePanel(true)}
        // Undefined at the series edges (and for movies), so Controls renders
        // no button rather than a dead one.
        episodeNav={inSeries}
        onPrevEpisode={canControl && prevEpisode ? playPrevEpisode : undefined}
        onNextEpisode={canControl && nextEpisode ? playNextEpisode : undefined}
        // Undefined when the library has no generated preview thumbnails, so
        // Controls shows a plain timestamp instead of chasing missing images.
        previewPartId={previewPartId ?? undefined}
        previewStatusRef={previewStatusRef}
        // Only offered when there is a subtitle this client is drawing, which
        // is the only kind with any timing to change.
        onOpenSubtitleTiming={
          drawnSubtitleId !== null && !sidecarFailed
            ? () => setShowSubtitleOffset((open) => !open)
            : undefined
        }
        subtitleTimingOpen={showSubtitleOffset}
        onOpenZoom={zoomMode === "manual" ? () => setShowZoomPanel((open) => !open) : undefined}
        zoomOpen={showZoomPanel}
      />}
      {/* Subtitles this client draws, because Plex was told not to burn them
          in — the only kind there is anything to adjust about. */}
      <SubtitleLayer
        streamId={drawnPicture || !plainLinesDraw({ styled: drawnStyled, styledUp, inPip: copyPicture }) ? null : drawnSubtitleId}
        ratingKey={item.ratingKey}
        mediaIndex={effectiveMediaIndex}
        videoRef={videoRef}
        offsetMs={subtitleOffsetMs}
        onUnavailable={() => setSidecarFailed(true)}
        hidden={loadingShown || assLookHere === "pending"}
        statusRef={subtitleStatusRef}
        headingToS={restartingTo}
      />
      {/* An ASS subtitle, drawn as its script has it, with the film's fonts,
          rather than as plain lines — as Plex draws them. Not in a PiP, this
          player's or Discord's: there the plain lines are drawn instead (just
          above). On 6 November, in both of Discord's clients, Steins;Gate's
          PiP was black under the lines this drew, with the picture under it
          copied fine, and showed with the subtitles off. Out of the PiP it
          draws again, its fonts kept. */}
      <StyledSubtitleLayer
        streamId={drawnAss && !copyPicture ? drawnSubtitleId : null}
        ratingKey={item.ratingKey}
        mediaIndex={effectiveMediaIndex}
        videoRef={videoRef}
        offsetMs={subtitleOffsetMs}
        hidden={loadingShown}
        onLook={handleAssLook}
        onDrawing={setStyledUp}
        statusRef={subtitleStatusRef}
        pictureAheadS={downloadedAheadS}
      />
      {/* A PGS subtitle, drawn from the pictures the server cuts out of the
          film rather than burned in. */}
      <PictureSubtitleLayer
        streamId={drawnPicture ? drawnSubtitleId : null}
        ratingKey={item.ratingKey}
        mediaIndex={effectiveMediaIndex}
        videoRef={videoRef}
        offsetMs={subtitleOffsetMs}
        onUnavailable={() => setSidecarFailed(true)}
        hidden={loadingShown}
        statusRef={subtitleStatusRef}
      />
      {!isPip && showTrackSwitcher && (
        <TrackSwitcher
          ratingKey={item.ratingKey}
          // So the switcher lists — and sets — streams belonging to the file
          // actually playing, rather than the title's default copy. A co-host
          // has no choice of its own; effectiveMediaIndex is the session's.
          mediaIndex={effectiveMediaIndex}
          onClose={() => setShowTrackSwitcher(false)}
          onTrackChange={handleTrackSelect}
          // Audio is everyone's now: a viewer choosing a different track moves
          // onto a stream that has it rather than changing what the room hears.
          scope={isHost ? "room" : "self"}
          // This client's own tracks, so the tick marks what *it* is watching
          // rather than whatever the item was last pointed at.
          // 0 is "nothing chosen" for audio — there is no such thing as no
          // audio track — so it reads as absent and the switcher falls back to
          // whichever track Plex reports as selected. For subtitles 0 is a real
          // answer ("None"), so it is passed through as one.
          currentAudioId={(variant?.audioStreamId ?? currentAudioStreamRef.current) || null}
          currentSubtitleId={variant?.subtitleStreamId ?? currentSubtitleStreamRef.current}
          zoomMode={zoomMode}
          onZoomModeChange={(mode) => {
            setZoomMode(mode);
            setShowZoomPanel(mode === "manual" && !zoomPhone);
            if (mode === "manual" && zoomPhone) showZoomNotice("Custom Zoom: Pinch To Adjust");
          }}
          quality={quality}
          onQualityChange={handleQualityChange}
          streamNow={streamNotes?.video
            ? `${streamNotes.video === "copy" ? "the original video" : "re-encoded"}${streamNotes.kbps ? `, ${(streamNotes.kbps / 1000).toFixed(streamNotes.kbps % 1000 ? 1 : 0)} Mbps` : ""}`
            : null}
          castNow={castNow(castStatus, castLeftOut)}
        />
      )}
      {!isPip && showQueuePanel && syncState && (
        <QueuePanel
          queue={syncState.queue}
          onRemove={(rk) => syncActions?.sendQueueRemove(rk)}
          onClear={() => syncActions?.sendQueueClear()}
          onReorder={(q) => syncActions?.sendQueueReorder(q)}
          onClose={() => setShowQueuePanel(false)}
        />
      )}
      {!isPip && showPeoplePanel && syncState && (
        <PeoplePanel
          participants={syncState.participants}
          selfUserId={selfUserId}
          isHost={isHost}
          sharePresenceDetails={sharePresenceDetails}
          onSharePresenceDetails={onSharePresenceDetails}
          onPromoteHost={(uid) => {
            // Ownership of a *stream* is no longer tied to the host role, so a
            // handover doesn't release one — the outgoing host may well be the
            // only person on their tracks and go on driving it. The race this
            // used to guard against (hand over, close the tab, kill the stream
            // the new host had just adopted) is settled on the server now, which
            // refuses to stop a stream anyone else is still watching.
            syncActions?.sendPromoteHost(uid);
            setShowPeoplePanel(false);
          }}
          onSetCoHost={(uid, value) => syncActions?.sendSetCoHost(uid, value)}
          hostRequest={syncState.hostRequest}
          onRequestHost={syncActions ? () => syncActions.sendHostRequest() : undefined}
          onAnswerHostRequest={syncActions ? (accept) => syncActions.answerHostRequest(accept) : undefined}
          onReclaimHost={() => syncActions?.reclaimHost()}
          onInvite={onInvite}
          onClose={() => setShowPeoplePanel(false)}
        />
      )}
      {/* Buffering that keeps coming back: offer a quality this connection can
          carry. Not a dialog — it waits at the bottom until answered. */}
      {!isPip && offerLowerQuality !== null && (
        <div style={styles.qualityHint} role="status">
          <span>Buffering a lot?</span>
          <button className="btn"
            style={styles.qualityHintBtn}
            onClick={() => {
              logEvent("Player", "took the lower quality offered", { kbps: offerLowerQuality });
              handleQualityChange(offerLowerQuality);
            }}
          >
            Try {qualityLabel(offerLowerQuality)}
          </button>
          <button className="btn"
            style={styles.qualityHintClose}
            aria-label="Not now"
            onClick={() => {
              logEvent("Player", "turned down the lower quality offered", { kbps: offerLowerQuality });
              setOfferLowerQuality(null);
              starvedSecondsRef.current = [];
              rebufferQuietUntilRef.current = Date.now() + REBUFFER_SNOOZE_MS;
            }}
          >
            {"\u2715"}
          </button>
        </div>
      )}

      {/* 10-bit video this device can't keep up with: asked, never decided for them (lib/tenBit). */}
      {!isPip && offerLowerQuality === null && tenBitAsk !== null && (
        <div style={{ ...styles.qualityHint, ...(tenBitAsk === "ask" ? styles.hintAsk : styles.hintNote) }} role="status">
          {tenBitAsk === "ask" ? (
            <>
              <span style={styles.hintText}>10-bit video is not playing smoothly on this device. Switch to a transcoded stream?</span>
              <span style={styles.hintButtons}>
                <button className="btn" style={styles.qualityHintBtn}
                  onClick={() => {
                    logEvent("Player", "took the transcode offered for 10-bit video");
                    setTenBitTranscoded(true);
                    setTenBitAsk("done");
                  }}
                >
                  Switch
                </button>
                <button className="btn" style={styles.qualityHintQuiet}
                  onClick={() => {
                    logEvent("Player", "declined the transcode offered for 10-bit video: not asked again for a week");
                    declineTenBit();
                    setTenBitAsk(null);
                  }}
                >
                  Not now
                </button>
              </span>
            </>
          ) : (
            <>
              <span style={styles.hintText}>10-bit video is now transcoded. You can turn this off in Settings on the home page.</span>
              <button className="btn" style={styles.qualityHintClose} aria-label="Close" title="Close" onClick={() => setTenBitAsk(null)}>
                {"\u2715"}
              </button>
            </>
          )}
        </div>
      )}

      {confirmingEnd && createPortal((() => {
        const otherCount = (syncState?.participants ?? []).filter(
          (p) => p.userId !== selfUserId,
        ).length;
        return (
          <div style={styles.confirmBackdrop} onClick={() => setConfirmingEnd(false)}>
            <div style={styles.confirmDialog} onClick={(e) => e.stopPropagation()}>
              <div style={styles.confirmTitle}>End stream?</div>
              <p style={styles.confirmText}>
                {otherCount === 0
                  ? (isPip ? "End this stream and return to browsing?" : "Keep watching in picture in picture, or end the stream.")
                  : `${otherCount === 1 ? "1 other person is watching" : `${otherCount} other people are watching`} — ending the stream stops playback for everyone.`}
              </p>
              <div style={styles.confirmActions}>
                <button className="btn"
                  style={styles.confirmCancelBtn}
                  onClick={() => setConfirmingEnd(false)}
                >
                  Cancel
                </button>
                {!isPip && onMinimize && (
                  <button className="btn"
                    style={styles.confirmPipBtn}
                    onClick={() => {
                      setConfirmingEnd(false);
                      onMinimize();
                    }}
                  >
                    Use picture in picture
                  </button>
                )}
                <button className="btn"
                  style={styles.confirmEndBtn}
                  onClick={() => {
                    setConfirmingEnd(false);
                    endPlayback();
                  }}
                >
                  End stream
                </button>
              </div>
            </div>
          </div>
        );
      })(), document.body)}
      {/* Bottom-right stack: owns placement so neither child positions itself and
          a third affordance costs one line. Bottom-anchored, so it grows upward
          and the skip button naturally sits above the card. */}
      {!isPip && (showSkip || showNextUp || transportRequest || showSubtitleOffset || (showZoomPanel && !zoomPhone && zoomMode === "manual")) && (
        <div style={styles.bottomRightStack}>
          {transportRequest && (
            <TransportRequestCard
              action={transportRequest.action}
              fromUsername={transportRequest.fromUsername}
              onAccept={() => {
                const video = videoRef.current;
                const wantPause = transportRequest.action === "pause";
                // Only if it is not already how they asked for it: the card can
                // outlive the state it was about by a frame or two, and pausing
                // an already-paused video would broadcast a spurious command.
                // Held for the room is playing, as for the button.
                if (video && wantPause && (!video.paused || heldForRoom)) {
                  pressPause(video);
                } else if (video && !wantPause && video.paused) {
                  void video.play();
                  sendRoomResume(hostPositionForRoom());
                }
                syncActions?.clearTransportRequest();
              }}
              onDismiss={() => syncActions?.clearTransportRequest()}
            />
          )}
          {showSkip && (
            <SkipMarkerButton type={activeMarker!.type} onSkip={handleSkipMarker} />
          )}
          {showNextUp && upNextItem && (
            <NextUpButton
              item={upNextItem}
              source={queuedNext ? "queue" : "series"}
              onPlay={playNextFromCard}
              onDismiss={() => {
                // Dismissing a queued item drops it from the queue (the old
                // Cancel behaviour), which correctly falls through to the
                // auto-resolved episode. Dismissing that just hides it for
                // this item.
                if (queuedNext) syncActions?.sendQueueRemove(queuedNext.ratingKey);
                else setDismissedFor(item.ratingKey);
              }}
            />
          )}
      {showSubtitleOffset && drawnSubtitleId !== null && !sidecarFailed && (
        <SubtitleSettings
          offsetMs={subtitleOffsetMs}
          onChange={setSubtitleOffsetMs}
          onClose={() => setShowSubtitleOffset(false)}
          timingOnly={drawnPicture ? "picture" : drawnStyled ? "styled" : null}
        />
      )}
      {showZoomPanel && !zoomPhone && zoomMode === "manual" && (
        <ZoomPanel
          zoom={zoom}
          onChangeZoom={setZoom}
          onClose={() => setShowZoomPanel(false)}
        />
      )}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  confirmBackdrop: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 110, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px", boxSizing: "border-box" },
  confirmDialog: { width: "440px", maxWidth: "100%", boxSizing: "border-box", background: "#1a1a1a", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "12px", padding: "20px" },
  confirmTitle: { color: "#f0f0f0", fontSize: "16px", fontWeight: 600, marginBottom: "8px" },
  confirmText: { color: "#aaa", fontSize: "13px", lineHeight: 1.5, margin: "0 0 16px" },
  confirmActions: { display: "flex", justifyContent: "stretch", flexWrap: "wrap", gap: "8px", width: "100%" },
  confirmCancelBtn: { flex: "1 1 100px", minWidth: 0, padding: "8px 12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.15)", background: "transparent", color: "#ccc", fontSize: "13px", fontWeight: 600, cursor: "pointer", fontFamily: "inherit" },
  confirmPipBtn: { flex: "1.45 1 150px", minWidth: 0, padding: "8px 12px", borderRadius: "8px", border: "1px solid rgba(229,160,13,0.5)", background: "transparent", color: "#e5a00d", fontSize: "13px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit" },
  confirmEndBtn: { flex: "1 1 100px", minWidth: 0, padding: "8px 12px", borderRadius: "8px", border: "none", background: "#e5a00d", color: "#000", fontSize: "13px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit" },
  bottomRightStack: {
    position: "absolute",
    right: "calc(20px + var(--sair, 0px))",
    bottom: "calc(94px + var(--saib, 0px))",
    zIndex: 30,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: "12px",
    maxHeight: "calc(100% - 120px - var(--sait, 0px) - var(--saib, 0px))",
    overflowY: "auto",
  },
  container: {
    position: "fixed",
    background: "#000",
    overflow: "hidden",
    zIndex: 50,
  },
  fullContainer: {
    left: 0,
    top: 0,
    width: "100vw",
    height: "100vh",
  },
  pipContainer: {
    boxSizing: "border-box",
    userSelect: "none",
    zIndex: 70,
    borderRadius: "12px",
    border: "1px solid rgba(255,255,255,0.16)",
    boxShadow: "0 18px 52px rgba(0,0,0,0.6)",
    background: "#000",
  },
  pipResizeHandle: {
    position: "absolute",
    zIndex: 70,
    width: "28px",
    height: "28px",
    touchAction: "none",
    // Invisible hit target: resizing remains available without painting the
    // diagonal grip over the video.
    background: "transparent",
  },
  clickToStart: {
    position: "absolute",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    maxWidth: "calc(100% - 32px)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 8,
    padding: "20px 28px",
    border: "none",
    borderRadius: 12,
    background: "rgba(0, 0, 0, 0.75)",
    color: "#fff",
    fontSize: 18,
    fontWeight: 600,
    textAlign: "center",
    cursor: "pointer",
    zIndex: 40,
  },
  clickToStartIcon: {
    fontSize: 44,
    lineHeight: 1,
  },
  clickToStartNote: {
    fontSize: 13,
    fontWeight: 400,
    opacity: 0.8,
  },
  soundHeldBack: {
    position: "absolute",
    top: 16,
    left: "50%",
    transform: "translateX(-50%)",
    maxWidth: "calc(100% - 32px)",
    padding: "8px 14px",
    borderRadius: 8,
    background: "rgba(0, 0, 0, 0.75)",
    color: "#fff",
    fontSize: 14,
    textAlign: "center",
    pointerEvents: "none",
    zIndex: 30,
  },
  pipControls: {
    position: "absolute",
    inset: 0,
    zIndex: 80,
    pointerEvents: "none",
    // Revealing PiP controls must not tint or blur the video itself. Each
    // button supplies its own small translucent surface instead.
    background: "transparent",
  },
  pipControlBtn: {
    position: "absolute",
    width: "38px",
    height: "38px",
    padding: 0,
    borderRadius: "50%",
    border: "1px solid rgba(255,255,255,0.22)",
    // A plain translucent black plate: no backdrop blur, and no delayed hover
    // treatment after the control appears beneath an already-hovering pointer.
    background: "rgba(0,0,0,0.38)",
    color: "#fff",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    pointerEvents: "auto",
    transition: "none",
    filter: "none",
  },
  pipTopLeftBtn: { top: "10px", left: "10px" },
  pipTopRightBtn: { top: "10px", right: "10px" },
  pipBottomCenterBtn: { bottom: "10px", left: "50%", transform: "translateX(-50%)" },
  video: {
    width: "100%",
    height: "100%",
    objectFit: "contain",
  },
  pictureCopy: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    // Black where the picture isn't, as the player is, so that nothing of a
    // video shown wrongly under it comes through.
    background: "#000",
    // Clicks go to the video under it.
    pointerEvents: "none",
    // Over the video, under everything else.
    zIndex: 0,
  },
  heldFrame: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    // `contain`, matching the video, so the standin sits exactly where the
    // picture was rather than stretching to the letterbox.
    objectFit: "contain",
    pointerEvents: "none",
    zIndex: 1,
  },
  tapAck: {
    position: "absolute",
    top: "50%",
    left: "50%",
    // The translate lives in the keyframes, which also drive the scale — setting
    // transform here as well would be overwritten the moment it starts.
    width: "82px",
    height: "82px",
    borderRadius: "50%",
    background: "rgba(0,0,0,0.38)",
    color: "#fff",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
    zIndex: 9,
    opacity: 0,
    animation: "tap-ack 0.5s ease-out forwards",
  },
  error: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    background: "#c0392b",
    color: "#fff",
    padding: "8px 16px",
    textAlign: "center",
    fontSize: "14px",
    zIndex: 20,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
  },
  inlineRetryBtn: {
    padding: "3px 12px",
    borderRadius: "999px",
    border: "1px solid rgba(255,255,255,0.55)",
    background: "rgba(255,255,255,0.12)",
    color: "#fff",
    fontSize: "12px",
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  reconnecting: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    background: "#e67e22",
    color: "#fff",
    padding: "8px 16px",
    textAlign: "center",
    fontSize: "14px",
    zIndex: 20,
  },
  bufferingOverlay: {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    background: "rgba(0,0,0,0.4)",
    zIndex: 5,
    pointerEvents: "none",
  },
  qualityHint: {
    position: "absolute",
    left: "50%",
    bottom: "calc(110px + var(--saib, 0px))",
    transform: "translateX(-50%)",
    width: "max-content",
    maxWidth: "calc(100% - 32px)",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "8px 8px 8px 16px",
    borderRadius: "999px",
    background: "rgba(0,0,0,0.78)",
    color: "rgba(255,255,255,0.92)",
    fontSize: "13px",
    fontWeight: 600,
    zIndex: 30,
    border: "1px solid rgba(255,255,255,0.12)",
    boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
  },
  qualityHintBtn: {
    padding: "6px 12px", borderRadius: "999px", border: "none",
    background: "#e5a00d", color: "#000", fontSize: "12px", fontWeight: 700,
    cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
  },
  // A question longer than "Buffering a lot?": on one line where that fits; where
  // it doesn't, the words have the whole width and the buttons a row of their own.
  hintAsk: { flexWrap: "wrap", justifyContent: "center", gap: "8px 12px", padding: "8px 8px 8px 16px", borderRadius: "22px" },
  hintNote: { borderRadius: "22px" },
  hintText: { flex: "0 1 auto", textAlign: "center", textWrap: "balance", lineHeight: 1.4 },
  hintButtons: { display: "inline-flex", gap: "8px", flexShrink: 0 },
  qualityHintQuiet: {
    padding: "6px 12px", borderRadius: "999px", border: "none",
    background: "rgba(255,255,255,0.08)", color: "#ddd", fontSize: "12px", fontWeight: 600,
    cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0,
  },
  qualityHintClose: {
    width: 26, height: 26, borderRadius: "50%", border: "none",
    background: "rgba(255,255,255,0.08)", color: "#aaa", fontSize: "12px",
    cursor: "pointer", fontFamily: "inherit", flexShrink: 0,
  },
  viewerStatus: {
    position: "absolute",
    top: "18px",
    left: "50%",
    transform: "translateX(-50%)",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "8px 16px",
    borderRadius: "999px",
    background: "rgba(0,0,0,0.72)",
    color: "rgba(255,255,255,0.92)",
    fontSize: "13px",
    fontWeight: 600,
    letterSpacing: "0.2px",
    whiteSpace: "nowrap",
    zIndex: 16,
    pointerEvents: "none",
    border: "1px solid rgba(255,255,255,0.1)",
    boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
  },
  viewerStatusSpinner: {
    width: "13px",
    height: "13px",
    flexShrink: 0,
    border: "2px solid rgba(229,160,13,0.35)",
    borderTopColor: "#e5a00d",
    borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
  },
  bufferingSpinner: {
    width: "48px",
    height: "48px",
    border: "3px solid rgba(229,160,13,0.3)",
    borderTopColor: "#e5a00d",
    borderRadius: "50%",
    animation: "spin 1s linear infinite",
  },
  bufferingText: {
    color: "rgba(255,255,255,0.7)",
    fontSize: "13px",
    fontWeight: 500,
    marginTop: "14px",
  },
  trackSwitchOverlay: {
    position: "absolute",
    inset: 0,
    background: "#000",
    zIndex: 15,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  trackSwitchCanvas: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
    filter: "brightness(0.5)",
  },
  /** Back, over a cover that hides the controls — see PlayerTopBar. */
  coverTop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
  },
  trackSwitchMessage: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    gap: "14px",
  },
};
