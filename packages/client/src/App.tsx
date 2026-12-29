import { useState, useCallback, useEffect, useLayoutEffect, useRef, lazy, Suspense } from "react";
import { useDiscord } from "./hooks/useDiscord";
import { useFittedTrail } from "./lib/useFittedTrail";
import { usePromotedToast } from "./lib/usePromotedToast";
import { ServerNotice } from "./components/ServerNotice";
import { useSync, roomPositionNow } from "./hooks/useSync";
import { Library } from "./components/Library";
import { MovieDetail } from "./components/MovieDetail";
import { ShowDetail } from "./components/ShowDetail";
import { SeasonDetail } from "./components/SeasonDetail";
import { ExternalDetail } from "./components/ExternalDetail";
import { PersonDetail } from "./components/PersonDetail";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PeoplePanel } from "./components/PeoplePanel";
import { HostRequestOverlay } from "./components/HostRequestOverlay";
import { useActivityAway } from "./lib/away";
import { castHost, castSession } from "./lib/castInScene";
import { InviteButton } from "./components/InviteButton";
import { PlexAccountButton } from "./components/PlexAccountButton";
import { SettingsPanel } from "./components/SettingsPanel";
import { formatMediaTitle } from "./lib/format";
import { apiPost, authUrl, fetchMeta, invalidateMeta, versionOf } from "./lib/api";
import { selectStreams } from "./lib/selectStreams";
import { matchAudioTrack, matchVersion, plexAudioChoice, plexSubtitleChoice, startingAudioPref, startingSubtitle, startingSubtitlePref, titleTrackPrefs, titleVersionPref } from "./lib/trackPrefs";
import { askCastOffered } from "./lib/castInScene";
import { useMediaQuery, MOBILE_LANDSCAPE_QUERY, NARROW_QUERY, PHONE_QUERY } from "./lib/useMediaQuery";
import type { PlexItem } from "./lib/api";
import type { QueueItem, SuggestionItem } from "./hooks/useSync";
import { HEADER_PILL, QUIET_SURFACE } from "./lib/surface";
import { canTryAgain, endedHeading, refusalHeading } from "./lib/refusals";
import { notePlayCause } from "./lib/commandCause";

/**
 * The player, and everything only it needs, in a separate chunk.
 *
 * hls.js and the code around it are the bulk of this app's JavaScript, and none of it is used
 * until someone actually starts watching. Bundled together, the activity had to
 * download and parse the whole video stack before it could paint a library —
 * which is the first thing anyone sees and the moment their impression is
 * formed. Split out, the library ships on its own and the player chunk is
 * fetched in the background straight afterwards (see the preload below), so by
 * the time anything is played it is already there.
 */
const Player = lazy(() =>
  import("./components/Player").then((m) => ({ default: m.Player })),
);

type View =
  // `flat` marks a title opened from a collection / "More Like This" row. Such a
  // title is a sibling, not a child, of the page it was opened from, so its
  // breadcrumb collapses to just Home › <title> instead of nesting under an
  // unrelated ancestor. Back still walks the stack normally.
  | { kind: "library" }
  | { kind: "show"; item: PlexItem; flat?: boolean }
  | { kind: "season"; item: PlexItem; show: PlexItem }
  | { kind: "detail"; item: PlexItem; flat?: boolean }
  | { kind: "external-detail"; item: PlexItem; flat?: boolean }
  // A cast/crew member's page, keyed by name — which is what the person endpoint
  // looks up. The photo comes from the credit clicked, so the page has a subject
  // immediately.
  | { kind: "person"; name: string; thumb?: string | null }
  // resumePosition (seconds) is set only when the host chose "Resume" on the
  // detail view; every other route into the player starts from the beginning.
  //
  // mediaIndex names the file to play for a title Plex holds more than one of.
  // Only the detail view ever sets it — every other route in (a viewer following
  // the room, a rejoin, the queue) leaves it undefined and takes the server's
  // default, which is the same file the detail view would have started on.
  //
  // `synthesized` marks an item built from sync state alone — a ratingKey and a
  // title, which is everything a client following the room has to go on. Real
  // metadata replaces it as soon as the lookup lands (see the upgrade effect).
  | {
      kind: "player";
      item: PlexItem;
      subtitles: boolean;
      resumePosition?: number;
      mediaIndex?: number;
      /** Tracks chosen on the detail page. Only the client that starts the room
       *  has them; everyone else is told which stream to play by the server. */
      audioStreamId?: number;
      subtitleStreamId?: number;
      synthesized?: boolean;
    };

type PlayerView = Extract<View, { kind: "player" }>;

// Breadcrumb label for a stack entry.
function crumbLabel(v: View): string {
  switch (v.kind) {
    case "library": return "Home";
    case "season": return v.item.index != null ? `Season ${v.item.index}` : v.item.title;
    case "person": return v.name;
    default: return v.item.title;
  }
}

// A title opened from a related row — its breadcrumb collapses to Home › title.
function isFlatView(v: View): boolean {
  // A person page always collapses to Home › <name>. They're reached from a
  // title, but they aren't part of one — drawing the film as a parent would
  // misdescribe the trail. Back still pops the real stack, so the title that
  // led here is one press away.
  if (v.kind === "person") return true;
  return (v.kind === "show" || v.kind === "detail" || v.kind === "external-detail") && v.flat === true;
}

export function App() {
  const { isReady, isHost, userId, username, instanceId, error, errorCode, canInvite, smallInDiscord, openInvite, openExternalLink, setPresence, retry, retrying } =
    useDiscord();
  // What is on for this session only is known by its id (lib/castInScene).
  useEffect(() => { if (instanceId) castSession(instanceId); }, [instanceId]);
  const [viewStack, setViewStack] = useState<View[]>([{ kind: "library" }]);
  const view = viewStack[viewStack.length - 1];
  const [minimizedPlayer, setMinimizedPlayer] = useState<PlayerView | null>(null);
  const minimizedPlayerRef = useRef<PlayerView | null>(null);
  minimizedPlayerRef.current = minimizedPlayer;
  // Closing PiP clears its local view before the stop command has completed a
  // socket round trip. Keep the host auto-rejoin effect from reopening the old
  // stream during that short gap.
  const hostPlayerClosingRef = useRef(false);
  /** SyncState.titleEndedSeq as last seen with a change of title. */
  const titleEndedRef = useRef(0);
  const [sharePresenceDetails, setSharePresenceDetails] = useState(() => {
    try { return localStorage.getItem("plex-presence-details") !== "false"; }
    catch { return true; }
  });
  const handleSharePresenceDetails = useCallback((share: boolean) => {
    setSharePresenceDetails(share);
    try { localStorage.setItem("plex-presence-details", String(share)); }
    catch { /* The preference still applies for this session. */ }
  }, []);

  const { state: syncState, actions: syncActions } = useSync({
    instanceId,
    userId,
    username,
    enabled: isReady,
  });

  const effectiveIsHost = syncState.isHost ?? isHost;
  // Away from the activity: a request for a host's role counts down from 1 minute (lib/away).
  useActivityAway((away) => syncActions.sendActivityAway(away));
  // What the host sets of "Cast in this scene" is for everybody in the room.
  const { sendCast } = syncActions;
  useEffect(() => { castHost(syncState.isHost ? sendCast : null); }, [syncState.isHost, sendCast]);

  // Toast when promoted to host: on a genuine handover only, and only while
  // it is so (lib/usePromotedToast).
  const promotedToast = usePromotedToast(syncState.isHost);


  // Warm the player chunk in the background as soon as the app is idle. Nobody
  // opens this activity without eventually playing something, so the only
  // question is whether the download happens now, off the critical path, or at
  // the moment they press play.
  useEffect(() => {
    if (!isReady) return;
    const preload = () => void import("./components/Player");
    // requestIdleCallback isn't in older Safari, which Discord's mobile webview
    // has shipped; a short timer is close enough and always available.
    const canIdle = typeof window.requestIdleCallback === "function";
    const handle = canIdle
      ? window.requestIdleCallback(preload, { timeout: 4000 })
      : window.setTimeout(preload, 1500);
    return () => {
      if (canIdle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [isReady]);

  // Whether the socket has been down long enough to say so. Delayed, so an
  // ordinary reconnect (well under a second) never shows a banner at all.
  const [showReconnecting, setShowReconnecting] = useState(false);
  useEffect(() => {
    // Not let in yet, there is nothing to have been cut off from.
    if (!isReady || syncState.connected || syncState.authFailed || syncState.reconnectFailed) {
      setShowReconnecting(false);
      return;
    }
    const timer = setTimeout(() => setShowReconnecting(true), 2500);
    return () => clearTimeout(timer);
  }, [isReady, syncState.connected, syncState.authFailed, syncState.reconnectFailed]);

  // Persist active library section across navigation
  const [librarySection, setLibrarySection] = useState<string | null>(null);

  // Remounts Library from scratch (cleared search/filters/scroll). Bumped only by
  // goHome — Back keeps the always-mounted Library exactly as it was left, which
  // is what distinguishes the two.
  const [libraryEpoch, setLibraryEpoch] = useState(0);

  // Roster/roles panel, reachable from the header while browsing. The player has
  // its own copy for use during playback (the header is hidden there).
  const [showPeoplePanel, setShowPeoplePanel] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // Phone held sideways, where Discord overlays its own controls on the corners
  // of the Activity. See the header below.
  const mobileLandscape = useMediaQuery(MOBILE_LANDSCAPE_QUERY);
  // A phone either way up. Discord's mobile client draws its own bar across the
  // top of the Activity with "Invite To Activity" already in it, so anything
  // this header offers on that subject is the second copy on the screen.
  const phone = useMediaQuery(PHONE_QUERY);
  // Upright, where the header has one screen-width of room to fit a trail that
  // can run Home > Show > Season > Episode. Sideways there is width to spare.
  const phonePortrait = useMediaQuery(NARROW_QUERY) && !mobileLandscape;

  // Saved window scroll per stack depth: slot i holds where view i was when
  // something was pushed on top of it. Restored when the stack shrinks back.
  const scrollPosRef = useRef<number[]>([0]);

  const pushView = useCallback((v: View) => {
    setViewStack((s) => {
      scrollPosRef.current[s.length - 1] = window.scrollY;
      return [...s, v];
    });
  }, []);

  const popView = useCallback(() => {
    setViewStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }, []);

  // Breadcrumb jump: keep the stack up to (and including) index i.
  const truncateToView = useCallback((i: number) => {
    setViewStack((s) => (i >= 0 && i < s.length - 1 ? s.slice(0, i + 1) : s));
  }, []);

  // Breadcrumb jump to a synthesized ancestor (a show/season view that was never
  // on the stack — e.g. an episode opened straight from search): replace
  // everything from stackIndex onward with the given view.
  const jumpToView = useCallback((stackIndex: number, v: View) => {
    setViewStack((s) => [...s.slice(0, stackIndex), v]);
  }, []);

  // In-content breadcrumb navigation (the clickable show/season titles on the
  // detail pages). Both rebuild the view stack exactly the way the header
  // breadcrumb does, so the trail stays a clean Home › Show › Season › Episode
  // chain regardless of how the current view was reached. If a real ancestor
  // view is already on the stack we truncate back to it (restoring its scroll);
  // otherwise we synthesize it at its proper position. The stack root (index 0)
  // is always the library, so the show sits right above it. For a single-season
  // show there is no show view (it was replaced by the season) — synthesizing
  // one and landing on it just lets ShowDetail auto-navigate back to the season,
  // which is the same place the header's show crumb leads.
  const goToShow = useCallback((show: PlexItem) => {
    setViewStack((s) => {
      const si = s.findIndex((v) => v.kind === "show" && v.item.ratingKey === show.ratingKey);
      if (si >= 0) return s.slice(0, si + 1);
      return [s[0], { kind: "show", item: show }];
    });
  }, []);

  const goToSeason = useCallback((season: PlexItem, show: PlexItem) => {
    setViewStack((s) => {
      const sj = s.findIndex((v) => v.kind === "season" && v.item.ratingKey === season.ratingKey);
      if (sj >= 0) return s.slice(0, sj + 1);
      // No season view on the stack (e.g. an episode opened from search): place
      // the synthesized season after the show if it's present, else above the
      // library root. Never leaves a standalone show view behind a season for a
      // single-season show, which would re-trigger the auto-nav loop.
      const si = s.findIndex((v) => v.kind === "show" && v.item.ratingKey === show.ratingKey);
      const base = si >= 0 ? s.slice(0, si + 1) : [s[0]];
      return [...base, { kind: "season", item: season, show }];
    });
  }, []);

  // Scroll handling on navigation: new views start at the top; going back to a
  // view that's still on the stack restores its saved position. "Going back" is
  // detected by object identity (same View at the new top), so breadcrumb jumps
  // to synthesized views correctly land at the top instead. The restore retries
  // across a few frames because detail views may still be rendering their
  // (cached) data when the effect first fires.
  const prevStackRef = useRef<View[]>(viewStack);
  useLayoutEffect(() => {
    const prev = prevStackRef.current;
    if (viewStack === prev) return;
    prevStackRef.current = viewStack;
    const top = viewStack[viewStack.length - 1];
    const returning = viewStack.length < prev.length && prev[viewStack.length - 1] === top;
    if (returning) {
      const target = scrollPosRef.current[viewStack.length - 1] ?? 0;
      let tries = 0;
      const attempt = () => {
        window.scrollTo(0, target);
        if (window.scrollY < target - 2 && tries++ < 30) requestAnimationFrame(attempt);
      };
      attempt();
    } else if (top !== prev[prev.length - 1]) {
      window.scrollTo(0, 0);
    }
  }, [viewStack]);

  const emitBrowse = useCallback((context: string) => {
    if (effectiveIsHost && syncActions) {
      syncActions.sendBrowse(context);
    }
  }, [effectiveIsHost, syncActions]);

  const goHome = useCallback(() => {
    setViewStack([{ kind: "library" }]);
    // Fresh library — unlike Back, Home resets search, filters, and scroll.
    setLibraryEpoch((n) => n + 1);
    scrollPosRef.current = [0];
    emitBrowse("Browsing the library");
  }, [emitBrowse]);

  // Bumped whenever a watch ends, so the Library reloads Continue Watching and
  // History. The Library stays mounted behind detail views, so without a nudge
  // it would still show the progress from before the film was played.
  const [historyNonce, setHistoryNonce] = useState(0);
  const handlePlexHistoryChanged = useCallback(() => {
    setHistoryNonce((n) => n + 1);
  }, []);
  const prevPlayingKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevPlayingKeyRef.current;
    prevPlayingKeyRef.current = syncState.ratingKey;
    // Fires both on stop (key → null) and on switching titles mid-session,
    // which is exactly when the previous item's saved position changed.
    if (prev && prev !== syncState.ratingKey) setHistoryNonce((n) => n + 1);
  }, [syncState.ratingKey]);

  // Track previous ratingKey to detect changes
  const prevRatingKeyRef = useRef<string | null>(null);
  // Read inside callbacks that must not be rebuilt when the role changes.
  const effectiveIsHostRef = useRef(effectiveIsHost);
  effectiveIsHostRef.current = effectiveIsHost;

  /**
   * Put a player on top of the stack, replacing one already there.
   *
   * Also drops the page underneath when it is the episode being left behind.
   * Back means "where I came from", and where you came from was that episode's
   * page — but three episodes later it is a page about something nobody is
   * watching, and Back from the middle of a season landed on episode 1. The
   * entry goes only when it names the outgoing episode, so a season list, a
   * show or the home screen underneath is left exactly where it was and Back
   * still goes there.
   */
  const showPlayer = useCallback((playerView: View) => {
    setViewStack((s) => {
      const top = s[s.length - 1];
      const covering = top?.kind !== "player";
      if (covering) scrollPosRef.current[s.length - 1] = window.scrollY;
      let base = covering ? s : s.slice(0, -1);
      const leaving = top?.kind === "player" ? top.item.ratingKey : null;
      const under = base[base.length - 1];
      if (
        leaving &&
        under?.kind === "detail" &&
        under.item.type === "episode" &&
        under.item.ratingKey === leaving
      ) {
        base = base.slice(0, -1);
      }
      return [...base, playerView];
    });
  }, []);

  // Viewer: auto-navigate when host starts or stops playback
  useEffect(() => {
    const prevKey = prevRatingKeyRef.current;
    const newKey = syncState.ratingKey;
    prevRatingKeyRef.current = newKey; // always update, even for host

    // The host is in the player it opened, and leaves it by itself — except
    // when the room's title was ended for it: another Plex server set in the
    // dashboard, or a restart of the server nothing carried on from. Left in
    // it, Play did nothing, over the last picture. A room made again while it
    // was away has no title either: its player plays on and says it again.
    const ended = syncState.titleEndedSeq !== titleEndedRef.current;
    titleEndedRef.current = syncState.titleEndedSeq;
    if (effectiveIsHost && (newKey || !prevKey || !ended || hostPlayerClosingRef.current)) return;

    // Host started playing — push player onto stack
    if (newKey && newKey !== prevKey) {
      const playerView: View = {
        kind: "player",
        item: {
          ratingKey: newKey,
          title: syncState.title || "Untitled",
          type: "movie",
          thumb: null,
        },
        subtitles: syncState.subtitles,
        synthesized: true,
      };
      if (minimizedPlayerRef.current) setMinimizedPlayer(playerView);
      else showPlayer(playerView);
    }

    // Host stopped — pop back from player if we're on one
    if (!newKey && prevKey) {
      setMinimizedPlayer(null);
      setViewStack((s) => {
        const top = s[s.length - 1];
        if (top?.kind === "player") return s.slice(0, -1);
        return s;
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveIsHost, syncState.ratingKey]);

  // A host with a live stream but no player open (e.g. promoted while on the
  // library) gets pulled into it, the way viewers are — otherwise they're stuck
  // as host of a stream they can't see. The viewer auto-navigate effect above
  // bails for hosts, so this handles the host case. Fires only in that state:
  // a host starting playback is already on the player, and a host who stops has
  // a null ratingKey (sendStop clears it), so neither triggers a spurious push.
  useEffect(() => {
    if (!effectiveIsHost || !syncState.ratingKey || view.kind === "player" || minimizedPlayer || hostPlayerClosingRef.current) return;
    const playerView: View = {
      kind: "player",
      item: {
        ratingKey: syncState.ratingKey,
        title: syncState.title || "Untitled",
        type: "movie",
        thumb: null,
      },
      subtitles: syncState.subtitles,
      synthesized: true,
    };
    setViewStack((s) => {
      const covering = s[s.length - 1]?.kind !== "player";
      if (covering) scrollPosRef.current[s.length - 1] = window.scrollY;
      const base = covering ? s : s.slice(0, -1);
      return [...base, playerView];
    });
  }, [effectiveIsHost, syncState.ratingKey, syncState.title, syncState.subtitles, view.kind, minimizedPlayer]);

  useEffect(() => {
    if (!syncState.ratingKey) hostPlayerClosingRef.current = false;
  }, [syncState.ratingKey]);

  const handleRejoin = useCallback(() => {
    if (!syncState.ratingKey) return;
    const playerView: View = {
      kind: "player",
      item: {
        ratingKey: syncState.ratingKey,
        title: syncState.title || "Untitled",
        type: "movie",
        thumb: null,
      },
      subtitles: syncState.subtitles,
      synthesized: true,
    };
    // Replace a top player rather than appending: the rejoin banner has onClick
    // on both the wrapper and its inner button, so a button click fires this
    // twice (bubbling). Appending twice would stack two player views and force
    // a double back-press. Matches handlePlayNext / the auto-navigate effect.
    setViewStack((s) => {
      const covering = s[s.length - 1]?.kind !== "player";
      if (covering) scrollPosRef.current[s.length - 1] = window.scrollY;
      const base = covering ? s : s.slice(0, -1);
      return [...base, playerView];
    });
  }, [syncState.ratingKey, syncState.title, syncState.subtitles]);

  const handleMinimizePlayer = useCallback(() => {
    if (view.kind !== "player") return;
    // Developer note: minimizing is navigation only. Do not call Player.onBack
    // here—the back path tears down local playback and may stop the room.
    setMinimizedPlayer(view);
    setViewStack((stack) => stack[stack.length - 1]?.kind === "player" ? stack.slice(0, -1) : stack);
  }, [view]);

  const handleRestorePlayer = useCallback(() => {
    const player = minimizedPlayerRef.current;
    if (!player) return;
    setViewStack((stack) => [...stack, player]);
    setMinimizedPlayer(null);
  }, []);

  // Show "Now Playing" banner when viewer is not on the player but host is playing
  // Also shown to a host who is out of the player while a stream is live — e.g.
  // promoted back to host after leaving — so they aren't stranded with no way in.
  const showNowPlaying = !!syncState.ratingKey && view.kind !== "player" && !minimizedPlayer;

  /**
   * Real metadata for whatever the room is playing.
   *
   * Sync state carries a ratingKey and a display title and nothing else, which
   * is all a viewer's player used to get: a stub typed "movie" with no artwork
   * and no ancestry. That stub is what the player then reasons from, so for
   * every viewer an episode wasn't an episode — reaching the end left them on
   * the episode instead of the show, and the poster on the rejoin banner was
   * the only thing anyone had bothered to look up separately.
   *
   * One fetch answers both. It is already cached client-side and served from the
   * server's metadata cache, so this costs nothing beyond the request the banner
   * was making anyway.
   */
  const [nowPlayingMeta, setNowPlayingMeta] = useState<PlexItem | null>(null);
  const nowPlayingThumb = nowPlayingMeta
    ? (nowPlayingMeta.type === "episode"
        ? (nowPlayingMeta.showThumb ?? nowPlayingMeta.thumb)
        : nowPlayingMeta.thumb)
    : null;
  useEffect(() => {
    const rk = syncState.ratingKey;
    if (!rk) {
      setNowPlayingMeta(null);
      return;
    }
    let cancelled = false;
    fetchMeta(rk)
      .then((meta) => {
        if (cancelled) return;
        setNowPlayingMeta({
          ratingKey: rk,
          title: meta.title,
          type: meta.type,
          thumb: meta.thumb,
          showThumb: meta.showThumb,
          showTitle: meta.showTitle,
          parentTitle: meta.parentTitle,
          parentIndex: meta.parentIndex,
          index: meta.index,
          year: meta.year,
          duration: meta.duration,
          parentRatingKey: meta.parentRatingKey,
          grandparentRatingKey: meta.grandparentRatingKey,
          fileEpisodes: meta.fileEpisodes,
        });
      })
      .catch(() => { if (!cancelled) setNowPlayingMeta(null); });
    return () => { cancelled = true; };
  }, [syncState.ratingKey]);

  // Whether the settings offer "Cast in this scene" is known before they are opened.
  useEffect(() => { if (isReady) askCastOffered(); }, [isReady]);

  // Artwork publication is authenticated; the returned image URL is deliberately
  // public so Discord can fetch it without receiving a user's session token.
  const [presenceArtwork, setPresenceArtwork] = useState<{ ratingKey: string; url: string | null } | null>(null);
  useEffect(() => {
    const ratingKey = syncState.ratingKey;
    setPresenceArtwork(null);
    if (!isReady || !sharePresenceDetails || !ratingKey) return;
    let cancelled = false;
    apiPost<{ url: string | null }>("/api/presence/artwork", { ratingKey })
      .then(({ url }) => {
        if (!cancelled) setPresenceArtwork({ ratingKey, url });
      })
      .catch(() => { /* Artwork is optional; playback and text presence continue. */ });
    return () => { cancelled = true; };
  }, [isReady, sharePresenceDetails, syncState.ratingKey]);

  // Presence describes the shared room, even while this user browses locally.
  // A new rating key must never inherit the preceding title's artwork/duration.
  useEffect(() => {
    const meta = nowPlayingMeta?.ratingKey === syncState.ratingKey ? nowPlayingMeta : null;
    setPresence({
      ratingKey: syncState.ratingKey,
      title: meta ? formatMediaTitle(meta) : syncState.title,
      playing: syncState.playing,
      position: roomPositionNow(syncState),
      durationMs: meta?.duration ?? null,
      timelineVersion: syncState.commandSeq,
      participantCount: syncState.participants.length,
      connected: syncState.connected && !syncState.hostDisconnected,
      shareDetails: sharePresenceDetails,
      artworkUrl: sharePresenceDetails && presenceArtwork?.ratingKey === syncState.ratingKey
        ? presenceArtwork.url : null,
    });
  }, [
    isReady, syncState.ratingKey, syncState.title, syncState.playing,
    syncState.position, syncState.positionAt, syncState.commandSeq,
    syncState.participants.length, syncState.connected, syncState.hostDisconnected,
    nowPlayingMeta, presenceArtwork, sharePresenceDetails, setPresence,
  ]);

  /**
   * Swap the synthesized item for the real one once metadata arrives.
   *
   * Nothing waits on this: the player needs only a ratingKey to start, and the
   * upgrade lands a beat later without disturbing playback — `item.ratingKey` is
   * unchanged, so no effect keyed on it re-runs and the transcode is untouched.
   */
  useEffect(() => {
    if (!nowPlayingMeta) return;
    setViewStack((s) => {
      const top = s[s.length - 1];
      if (top?.kind !== "player" || !top.synthesized) return s;
      if (top.item.ratingKey !== nowPlayingMeta.ratingKey) return s;
      return [...s.slice(0, -1), { ...top, item: nowPlayingMeta, synthesized: false }];
    });
    setMinimizedPlayer((player) => {
      if (!player?.synthesized || player.item.ratingKey !== nowPlayingMeta.ratingKey) return player;
      return { ...player, item: nowPlayingMeta, synthesized: false };
    });
  }, [nowPlayingMeta]);

  const handleSelect = useCallback((item: PlexItem, flat = false) => {
    // Online (Discover) results aren't in the library — open a detail view with
    // metadata and a request button instead of the playable detail/player path.
    if (item.inLibrary === false) {
      pushView({ kind: "external-detail", item, flat });
      emitBrowse(`Looking at ${item.title}`);
      return;
    }
    if (item.type === "show") {
      pushView({ kind: "show", item, flat });
      emitBrowse(`Looking at ${item.title}`);
    } else {
      pushView({ kind: "detail", item, flat });
      emitBrowse(`Looking at ${formatMediaTitle(item)}`);
    }
  }, [pushView, emitBrowse]);

  // A viewer's suggestion, opened from the host's banner. Opening it is the
  // answer, so it is dismissed at the same time.
  const openSuggestion = (s: SuggestionItem) => {
    // Carry the episode fields through, or the detail view and the browse
    // label lose the show name all over again.
    handleSelect({
      ratingKey: s.ratingKey,
      title: s.title,
      type: s.type,
      thumb: s.thumb,
      year: s.year,
      showTitle: s.showTitle,
      parentTitle: s.parentTitle,
      parentIndex: s.parentIndex,
      index: s.index,
    });
    syncActions.sendDismissSuggestion(s.ratingKey);
  };

  /**
   * Publishes the height of the banners above the page as --top-banners-h.
   *
   * Title and show pages slide up by that much and pad their content back
   * down by the same amount, so their backdrop starts under the header and
   * runs behind a suggestion instead of being pushed below it, while
   * everything else on the page stays where it was. Set on the app root,
   * which is the banners' parent and an ancestor of every page. Written
   * straight to the style from the observer rather than through state:
   * ResizeObserver reports before paint, so the page moves in the same frame
   * as a banner appearing, with no frame of the old layout.
   */
  const observeTopBanners = useCallback((el: HTMLDivElement | null) => {
    const app = el?.parentElement;
    if (!el || !app) return;
    const apply = () => app.style.setProperty("--top-banners-h", `${el.getBoundingClientRect().height}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => {
      observer.disconnect();
      app.style.removeProperty("--top-banners-h");
    };
  }, []);

  // Navigation from a collection / "More Like This" row — flags the opened title
  // as `flat` so its breadcrumb collapses to Home › <title> (see isFlatView).
  const handleSelectRelated = useCallback(
    (item: PlexItem) => handleSelect(item, true),
    [handleSelect],
  );

  // Keyed by name, which is what the person endpoint looks up and all Plex
  // gives us on a credit. An earlier version gated this on a tag id that no
  // credit ever carried, so every cast member was silently unclickable.
  const handleSelectPerson = useCallback(
    (person: { name: string; thumb?: string | null }) => {
      pushView({ kind: "person", name: person.name, thumb: person.thumb });
      emitBrowse(`Looking at ${person.name}`);
    },
    [pushView, emitBrowse],
  );

  // From the player's list of who is on screen: the film goes on small, over
  // the page. Where the player was opened from their page, that is it already.
  const handleOpenCastPerson = useCallback(
    (person: { name: string; thumb?: string | null }) => {
      const under = viewStack[viewStack.length - 2];
      handleMinimizePlayer();
      if (under?.kind !== "person" || under.name !== person.name) handleSelectPerson(person);
    },
    [viewStack, handleMinimizePlayer, handleSelectPerson],
  );

  const handlePlay = useCallback((
    item: PlexItem,
    subtitles: boolean,
    resumePosition?: number,
    mediaIndex?: number,
    audioStreamId?: number,
    subtitleStreamId?: number,
  ) => {
    hostPlayerClosingRef.current = false;
    setMinimizedPlayer(null);
    notePlayCause("picked", item.ratingKey);
    const playerView: View = {
      kind: "player", item, subtitles, resumePosition, mediaIndex,
      audioStreamId, subtitleStreamId,
    };
    // Never two of them, one over the other: Back left a dead one behind.
    showPlayer(playerView);
  }, [showPlayer]);

  const handleShowSeason = useCallback((season: PlexItem, show: PlexItem) => {
    pushView({ kind: "season", item: season, show });
    emitBrowse(`Looking at ${show.title} \u2014 Season ${season.index ?? "?"}`);
  }, [pushView, emitBrowse]);

  // For single-season shows: replace the show view with the season view
  // so back goes straight to library instead of looping
  const handleSeasonEpisode = useCallback((episode: PlexItem) => {
    pushView({ kind: "detail", item: episode });
    emitBrowse(`Looking at ${formatMediaTitle(episode)}`);
  }, [pushView, emitBrowse]);

  // Show/season stubs are built from the episode's grandparent/parent fields so
  // the detail views can fetch the rest by ratingKey. `?? "Show"`/"Season" are
  // just placeholder labels for the rare item missing those strings.
  const handleEpisodeShowClick = useCallback((ep: PlexItem) => {
    const showKey = ep.grandparentRatingKey;
    if (!showKey) return;
    goToShow({
      ratingKey: showKey,
      title: ep.showTitle ?? "Show",
      type: "show",
      thumb: ep.showThumb ?? null,
    });
  }, [goToShow]);

  const handleEpisodeSeasonClick = useCallback((ep: PlexItem) => {
    const seasonKey = ep.parentRatingKey;
    const showKey = ep.grandparentRatingKey;
    if (!seasonKey || !showKey) return;
    const show: PlexItem = {
      ratingKey: showKey,
      title: ep.showTitle ?? "Show",
      type: "show",
      thumb: ep.showThumb ?? null,
    };
    const season: PlexItem = {
      ratingKey: seasonKey,
      title: ep.parentTitle ?? (ep.parentIndex != null ? `Season ${ep.parentIndex}` : "Season"),
      type: "season",
      thumb: null,
      ...(ep.parentIndex != null ? { index: ep.parentIndex } : {}),
    };
    goToSeason(season, show);
  }, [goToSeason]);

  const handleSeasonShowClick = useCallback((show: PlexItem) => {
    goToShow(show);
  }, [goToShow]);

  const handlePlayNext = useCallback(async (queueItem: QueueItem) => {
    hostPlayerClosingRef.current = false;
    /**
     * Re-apply the remembered subtitle choice, and find out which streams the
     * incoming episode is actually going to play.
     *
     * Both halves matter, for the same underlying reason: **Plex stream ids
     * belong to a media part, not to a title.** The id of "Japanese (AAC)" on
     * S1E4 names some unrelated stream on S1E5, or nothing at all. So the
     * subtitle preference is re-matched by language rather than carried by id,
     * and the ids handed to the player are read from the new episode's own
     * track list.
     *
     * Without the second half the player kept the previous episode's ids, sent
     * them to Plex with the manifest request, and Plex — asked for streams that
     * are not part of this file — fell back to the defaults. The switcher went
     * on displaying the ids it had asked for, so it showed Japanese while
     * English played, and the ticked row belonged to another episode entirely.
     *
     * A failure here is non-fatal: the episode still plays, on whatever Plex
     * defaults to, and the player falls back to reading the selection from the
     * track list.
     */
    let subtitles = queueItem.subtitles;
    let audioStreamId: number | undefined;
    let subtitleStreamId: number | undefined;
    // Selecting streams on the part is a change to the *item*, not to this
    // client — Plex applies it server-wide — so it belongs to whoever is about
    // to start the room's transcode. A co-host pressing Next runs this too, and
    // two clients writing their own preference to the same part moments apart
    // is a coin toss over which one the transcode ends up starting with.
    // Everyone else still reads the selection below and gets their own tracks
    // from the per-viewer restore instead.
    const maySelect = effectiveIsHostRef.current;
    // The file picked for this show on an episode's page, 4K included; else
    // the default.
    let mediaIndex: number | undefined;
    try {
      const meta = await fetchMeta(queueItem.ratingKey);
      mediaIndex = matchVersion(meta.versions, titleVersionPref(meta))?.mediaIndex;
      // The version, not the title: a second file has its own part and its own
      // stream ids, and `meta`'s top-level fields describe only the first.
      const version = versionOf(meta, mediaIndex);
      // What was picked for this show or film comes first, whatever Settings say.
      const own = titleTrackPrefs(meta);
      const subtitlePref = own.subtitle ?? startingSubtitlePref();
      const audioMatch = matchAudioTrack(version.audioTracks, own.audio ?? startingAudioPref());
      // Null means this episode doesn't carry the language they were listening
      // to, and there is no sensible substitute — leave Plex's own choice,
      // as long as that isn't a commentary (plexAudioChoice).
      const fallbackAudio = audioMatch ? null : plexAudioChoice(version.audioTracks);
      const audio = audioMatch ?? fallbackAudio ?? undefined;
      audioStreamId = audio?.id;
      // Plex's own selection, put right where it was a commentary.
      const plexAudio = version.audioTracks.find((t) => t.selected);
      const audioToSet = audioMatch ?? (fallbackAudio && plexAudio && fallbackAudio !== plexAudio ? fallbackAudio : null);
      const plexSubtitle = plexSubtitleChoice(version.subtitleTracks);
      const subtitleOffCommentary = !subtitlePref && !plexSubtitle && version.subtitleTracks.some((t) => t.selected);

      if (maySelect && version.partId != null && (subtitlePref || audioToSet || subtitleOffCommentary)) {
        const subtitleMatch = subtitlePref
          ? startingSubtitle(version.subtitleTracks, subtitlePref, audio)
          : null;
        if (subtitlePref) {
          subtitles = subtitleMatch != null;
          subtitleStreamId = subtitleMatch?.id ?? 0;
        } else {
          subtitleStreamId = plexSubtitle?.id ?? 0;
          subtitles = subtitleStreamId !== 0;
        }
        // Selected before the player mounts: once the transcode has started,
        // changing it costs a restart. One call, so an episode that needs both
        // doesn't pay for two round trips before it can start.
        const set = await selectStreams(queueItem.ratingKey, version, {
          ...(subtitlePref ? { subtitleStreamID: subtitleMatch?.id ?? 0 } : subtitleOffCommentary ? { subtitleStreamID: 0 } : {}),
          ...(audioToSet ? { audioStreamID: audioToSet.id } : {}),
        });
        // As they are in the file now, if it was replaced since its details
        // were cached.
        audioStreamId = set.audio(audioStreamId);
        subtitleStreamId = set.subtitle(subtitleStreamId);
        subtitles = subtitleStreamId !== 0;
        invalidateMeta(queueItem.ratingKey);
      } else {
        subtitleStreamId = plexSubtitle?.id ?? 0;
        subtitles = subtitleStreamId !== 0;
      }
    } catch (err) {
      console.error("Failed to carry subtitle preference to next item:", err);
    }

    const playerView: View = {
      kind: "player",
      item: {
        ratingKey: queueItem.ratingKey,
        title: queueItem.title,
        type: queueItem.type,
        thumb: queueItem.thumb,
        parentTitle: queueItem.parentTitle,
        showTitle: queueItem.showTitle,
        parentIndex: queueItem.parentIndex,
        index: queueItem.index,
      },
      subtitles,
      mediaIndex,
      audioStreamId,
      subtitleStreamId,
    };
    if (minimizedPlayerRef.current) setMinimizedPlayer(playerView);
    else showPlayer(playerView);
  }, [showPlayer]);

  // Breadcrumb trail. Mostly mirrors the view stack, but synthesizes missing
  // ancestors so an episode always shows the full Home › Show › Season › Episode
  // path — even when reached without walking through those views (an episode
  // straight from search, or a single-season show whose show view was replaced
  // by auto-navigation). Synthetic crumbs navigate via jumpToView with a stub
  // item; the detail views fetch everything else by ratingKey.
  const crumbs: Array<{ label: string; home?: boolean; onClick?: () => void }> = [];
  // A title opened from a related row shows a flat Home › <title> trail rather
  // than nesting under whatever page it was reached from (which is a sibling,
  // not an ancestor). Back still pops the real stack, so the previous page is a
  // click away — it just isn't drawn as a parent here.
  //
  // So does everything opened under it: the trail starts at the last such page
  // on the stack, and a season of a show opened from a person reads Home › Show
  // › Season, not every page walked through to get there (18 Oct: Home › Hell's
  // Kitchen › Season 1 › Day 05 › Gordon Ramsay › Ramsay's Kitchen Nightmares
  // USA › Season 1).
  let trailRoot = 0;
  viewStack.forEach((v, i) => {
    if (isFlatView(v)) trailRoot = i;
  });
  if (trailRoot > 0) crumbs.push({ label: "Home", home: true, onClick: goHome });
  viewStack.forEach((v, i) => {
    if (i < trailRoot) return;
    const isLast = i === viewStack.length - 1;
    // The page the trail starts from is drawn alone, never under ancestors
    // made up for it.
    if (i > 0 && i === trailRoot) {
      crumbs.push({ label: crumbLabel(v), onClick: isLast ? undefined : () => truncateToView(i) });
      return;
    }
    const prevKind = viewStack[i - 1]?.kind;

    if (v.kind === "season" && prevKind !== "show" && v.show.ratingKey) {
      const show = v.show;
      crumbs.push({
        label: show.title,
        onClick: () => jumpToView(i, { kind: "show", item: show }),
      });
    }
    if (v.kind === "detail" && v.item.type === "episode" && prevKind !== "season") {
      const ep = v.item;
      const showStub: PlexItem | null = ep.grandparentRatingKey
        ? {
            ratingKey: ep.grandparentRatingKey,
            title: ep.showTitle ?? "Show",
            type: "show",
            thumb: ep.showThumb ?? null,
          }
        : null;
      if (showStub) {
        crumbs.push({
          label: showStub.title,
          onClick: () => jumpToView(i, { kind: "show", item: showStub }),
        });
        if (ep.parentRatingKey) {
          const seasonStub: PlexItem = {
            ratingKey: ep.parentRatingKey,
            title: ep.parentTitle ?? (ep.parentIndex != null ? `Season ${ep.parentIndex}` : "Season"),
            type: "season",
            thumb: null,
            ...(ep.parentIndex != null ? { index: ep.parentIndex } : {}),
          };
          crumbs.push({
            label: crumbLabel({ kind: "season", item: seasonStub, show: showStub }),
            onClick: () => jumpToView(i, { kind: "season", item: seasonStub, show: showStub }),
          });
        }
      }
    }

    crumbs.push({
      label: crumbLabel(v),
      home: v.kind === "library",
      onClick: isLast ? undefined : i === 0 ? goHome : () => truncateToView(i),
    });
  });

  /**
   * The trail as drawn.
   *
   * On an upright phone that is the Home crumb and nothing else. A full trail
   * needs room the header doesn't have there: Home > Silo > Season 3 > Episode 7
   * against roughly 200px, with the username and roster count taking the rest of
   * the row, ellipsised every crumb down to two or three characters — so it read
   * as a row of stubs and none of them told you where you were. Home is the one
   * that still does a job at that width. Turned sideways the width is back and
   * so is the trail.
   *
   * crumbs[0] is always the library, and always clickable here: the header shows
   * the logo instead of any trail when the library is the view on screen.
   *
   * Anywhere else the trail is as much of itself as fits, and never a label cut
   * short: "Ho… › The Apothecary Diarie… › Seaso…" was all three crumbs and
   * none of them readable. Each step leaves one out — the page's own crumb
   * first, since its title is the page's heading anyway, then the ancestors
   * furthest from it — down to Home alone, as on an upright phone.
   */
  const fittedCrumbs = useFittedTrail(crumbs, crumbs.map((c) => c.label).join("\u203a"));
  const shownCrumbs = phonePortrait ? crumbs.slice(0, 1) : fittedCrumbs.shown;

  const activePlayerView: PlayerView | null = view.kind === "player" ? view : minimizedPlayer;
  const handleActivePlayerBack = useCallback(() => {
    if (effectiveIsHost) hostPlayerClosingRef.current = true;
    if (minimizedPlayerRef.current) {
      setMinimizedPlayer(null);
      return;
    }
    popView();
  }, [effectiveIsHost, popView]);
  const handleActivePlayerFinished = useCallback((item: PlexItem) => {
    if (effectiveIsHost) hostPlayerClosingRef.current = true;
    setMinimizedPlayer(null);
    handleEpisodeShowClick(item);
  }, [effectiveIsHost, handleEpisodeShowClick]);

  // Refused on purpose, or ended while watching (lib/refusals): said plainly,
  // not as a connection that failed. The player goes with the page it was on.
  const refused = syncState.accessEnded ?? (error && errorCode ? { code: errorCode, message: error } : null);
  const refusal = syncState.accessEnded ? endedHeading(syncState.accessEnded.code) : refusalHeading(errorCode);
  if (refused && refusal) {
    return (
      <div style={styles.center} role="alert">
        <p style={styles.refusalTitle}>{refusal}</p>
        <p style={styles.refusalText}>{refused.message}</p>
        {canTryAgain(refused.code) && (
          <button type="button" className="btn" style={{ ...styles.refusalAgain, ...(retrying ? { opacity: 0.6, cursor: "default" } : {}) }} disabled={retrying}
            // Ended while they were in it, the page starts over; kept out of it, it only asks again.
            onClick={() => (syncState.accessEnded ? window.location.reload() : retry())}>
            {retrying ? "Checking…" : "Try again"}
          </button>
        )}
      </div>
    );
  }
  if (error) {
    return (
      <div style={styles.center}>
        <p style={styles.error}>Unable to connect: {error}</p>
        <p style={styles.hint}>Please make sure the activity was started from Discord.</p>
      </div>
    );
  }

  if (!isReady) {
    return (
      <div style={styles.center}>
        <div style={styles.spinner} />
        <p style={styles.loading}>Connecting to Discord...</p>
      </div>
    );
  }

  return (
    <div style={{ ...styles.app, ...(phonePortrait ? styles.appPortrait : {}) }}>
      {/* Header — visible on all non-player views */}
      {view.kind !== "player" && (
        <header style={{ ...styles.header, ...(phonePortrait ? styles.headerPortrait : {}) }}>
          {view.kind !== "library" ? (
            /* Breadcrumb trail — every ancestor is clickable. Home is a full
               reset (goHome); other crumbs jump back within the stack, keeping
               the library and any saved scroll positions intact. */
            <nav ref={fittedCrumbs.ref} style={styles.breadcrumbs}>
              {shownCrumbs.map((c, i) => (
                <span key={i} style={styles.crumbWrap}>
                  {i > 0 && <span style={styles.crumbSep}>&rsaquo;</span>}
                  {c.onClick ? (
                    <button
                      onClick={c.onClick}
                      style={{ ...styles.crumb, ...styles.crumbLink }}
                      title={c.label}
                    >
                      {c.home && (
                        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
                          <path d="M3 10L10 3L17 10M5 8.5V16A1 1 0 006 17H9V12H11V17H14A1 1 0 0015 16V8.5"
                            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                      )}
                      <span style={styles.crumbText}>{c.label}</span>
                    </button>
                  ) : (
                    <span style={{ ...styles.crumb, ...styles.crumbCurrent }} title={c.label}>
                      <span style={styles.crumbText}>{c.label}</span>
                    </span>
                  )}
                </span>
              ))}
            </nav>
          ) : (
            <h1 style={styles.logo}>Watch Together</h1>
          )}
          {/* On a phone in landscape Discord's own Leave pill overlaps the top
              right of the Activity, sitting right on top of this button. Moving
              it to the left of the name puts it back in reach \u2014 the label is
              what gets clipped there instead, which costs nothing. */}
          <span style={styles.user}>
            <PlexAccountButton
              compact={phone}
              onHistoryChanged={handlePlexHistoryChanged}
              onOpenExternalLink={openExternalLink}
            />
            {/* Sits with the roster rather than inside it: inviting is about
                who isn't here yet, which is the same question the people
                button answers from the other side. Not on a phone, where
                Discord's own bar is already showing an invite button a
                centimetre above this one. */}
            {canInvite && !phone && <InviteButton onInvite={openInvite} />}
            <span style={styles.userName}>
              {username} {effectiveIsHost ? "(Host)" : "(Viewer)"}
              {!effectiveIsHost && syncState.connected && " • Synced"}
            </span>
            {syncState.connected && (
              <button className="btn"
                onClick={() => setShowPeoplePanel(true)}
                // Visual order only — the DOM order stays name-then-button, so
                // reading order and focus order are unchanged either way.
                style={{ ...styles.peopleBtn, ...(mobileLandscape ? styles.peopleBtnLandscape : {}) }}
                title={effectiveIsHost ? "People & roles" : "Who's here"}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <circle cx="6" cy="5" r="2.4" stroke="currentColor" strokeWidth="1.5"/>
                  <path d="M1.5 13.5c0-2.2 2-3.6 4.5-3.6s4.5 1.4 4.5 3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                  <path d="M11 4.2a2.2 2.2 0 0 1 0 4.2M12.5 13.5c0-1.7-.7-2.9-2-3.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                </svg>
                {effectiveIsHost
                  ? syncState.participants.length || ""
                  : `Host: ${syncState.hostUsername ?? "\u2014"}`}
              </button>
            )}
            {/* This viewer's own settings — what every stream starts with.
                Wherever the header is; a stream full-screen has none, and the
                player's own settings are the ones that apply there. */}
            <button className="btn"
              type="button"
              onClick={() => setShowSettings(true)}
              style={{ ...styles.settingsBtn, ...(mobileLandscape ? styles.peopleBtnLandscape : {}) }}
              title="Settings"
              aria-label="Settings"
            >
              <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M3 5h8M15 5h2M3 10h2M9 10h8M3 15h6M13 15h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                <circle cx="13" cy="5" r="2" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="7" cy="10" r="2" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="11" cy="15" r="2" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </button>
          </span>
        </header>
      )}

      {/* Host promotion toast */}
      {promotedToast && (
        <div style={styles.promotedToast}>You are now the host</div>
      )}
      <ServerNotice notice={syncState.notice} />

      {/* Sync is down while browsing.
          The player has always said so; out here there was nothing at all, so a
          dropped socket looked exactly like a quiet room — you could browse,
          pick something, and only then discover nobody had seen any of it. */}
      {view.kind !== "player" &&
        (syncState.authFailed || syncState.reconnectFailed || showReconnecting) && (
        <div style={styles.connectionBanner} role="status">
          <span>
            {syncState.authFailed
              ? "Session expired — close and reopen the activity to continue"
              : syncState.reconnectFailed
                ? "Disconnected from the watch party"
                // Between the drop and the twentieth failed retry there was
                // nothing at all, which is over a minute of browsing, queueing
                // and suggesting into a void that looked exactly like a quiet
                // room.
                : "Reconnecting to the watch party…"}
          </span>
          {syncState.reconnectFailed && (
            <button className="btn" style={styles.connectionRetryBtn} onClick={() => syncActions.retryConnection()}>
              Reconnect
            </button>
          )}
        </div>
      )}

      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} />}

      {/* People & roles — role controls inside are host-gated */}
      {showPeoplePanel && (
        <PeoplePanel
          participants={syncState.participants}
          selfUserId={userId}
          isHost={effectiveIsHost}
          sharePresenceDetails={sharePresenceDetails}
          onSharePresenceDetails={handleSharePresenceDetails}
          onPromoteHost={(uid) => {
            syncActions.sendPromoteHost(uid);
            setShowPeoplePanel(false);
          }}
          onSetCoHost={(uid, value) => syncActions.sendSetCoHost(uid, value)}
          hostRequest={syncState.hostRequest}
          onRequestHost={() => syncActions.sendHostRequest()}
          onAnswerHostRequest={(accept) => syncActions.answerHostRequest(accept)}
          onReclaimHost={() => syncActions.reclaimHost()}
          onClose={() => setShowPeoplePanel(false)}
        />
      )}

      {/* Asking an away host for the role: the host's prompt, the asker's countdown. */}
      <HostRequestOverlay
        view={syncState.hostRequest}
        selfUserId={userId}
        isHost={effectiveIsHost}
        hostName={syncState.hostUsername}
        onAnswer={(accept) => syncActions.answerHostRequest(accept)}
        onReclaim={() => syncActions.reclaimHost()}
      />

      {/* The banners a page sits under. One layer, measured as a whole (see
          observeTopBanners), so a page tucks under both when both show. */}
      <div ref={observeTopBanners} style={styles.topBanners}>
      {/* Viewer suggestions — host only */}
      {effectiveIsHost && syncState.suggestions.length > 0 && (
        <div style={styles.suggestionsPanel}>
          {syncState.suggestions.map((s) => (
            // The whole row opens the title. Only Dismiss, inside it, does
            // anything else, and it stops its click from reaching the row.
            <div
              key={s.ratingKey}
              className="btn"
              role="button"
              tabIndex={0}
              style={styles.suggestionRow}
              onClick={() => openSuggestion(s)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openSuggestion(s);
                }
              }}
            >
              <span style={styles.suggestionText}>
                {s.fromUsername ? <strong>{s.fromUsername}</strong> : "Someone"} suggested{" "}
                {/* formatMediaTitle already appends the year for films, so no
                    separate year suffix here. */}
                <strong>{formatMediaTitle(s)}</strong>
              </span>
              <button className="btn"
                onClick={(e) => {
                  e.stopPropagation();
                  syncActions.sendDismissSuggestion(s.ratingKey);
                }}
                style={styles.suggestionDismissBtn}
              >
                Dismiss
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Now Playing rejoin banner for viewers */}
      {showNowPlaying && (
        <div style={styles.nowPlayingBanner} onClick={handleRejoin}>
          {nowPlayingThumb ? (
            <img
              src={authUrl(nowPlayingThumb)}
              alt=""
              style={{ ...styles.nowPlayingPoster, objectFit: "cover" }}
            />
          ) : (
            <div style={styles.nowPlayingPoster} />
          )}
          <div style={styles.nowPlayingInfo}>
            <div style={styles.nowPlayingLabel}>NOW PLAYING</div>
            <div style={styles.nowPlayingTitle}>{syncState.title || "Untitled"}</div>
          </div>
          <button className="btn" onClick={handleRejoin} style={styles.nowPlayingBtn}>
            Watch
          </button>
        </div>
      )}
      </div>

      {/* Library stays mounted (hidden) while browsing details, so Back returns
          to the exact search results, filters, loaded pages, and scroll. Home
          bumps libraryEpoch to remount it fresh instead. */}
      <div style={{ display: view.kind === "library" ? undefined : "none" }}>
        {view.kind === "library" && !effectiveIsHost && !syncState.ratingKey && (
          <div style={styles.waitingBanner}>
            <div style={styles.waitingDot} />
            <div>
              <div style={styles.waitingPrimary}>
                {syncState.browseContext
                  ? `Host is ${syncState.browseContext.charAt(0).toLowerCase()}${syncState.browseContext.slice(1)}`
                  : "Host is browsing the library..."}
              </div>
              <div style={styles.waitingSecondary}>You can browse too — playback starts when the host picks something</div>
            </div>
          </div>
        )}
        <Library
          key={libraryEpoch}
          isHost={effectiveIsHost}
          onSelect={handleSelect}
          onPlay={handlePlay}
          activeSection={librarySection}
          onSelectPerson={handleSelectPerson}
          onActiveSectionChange={setLibrarySection}
          onBrowseContext={effectiveIsHost ? (ctx) => syncActions.sendBrowse(ctx) : undefined}
          historyNonce={historyNonce}
          visible={view.kind === "library"}
        />
      </div>

      {view.kind === "show" && (
        <ShowDetail
          // Remount per title: the reveal gate's state has to start clean, and
          // clearing it in an effect raced the image refs (which fire during
          // commit) — the effect wiped a poster that had already reported in.
          key={view.item.ratingKey}
          item={view.item}
          onSelectSeason={handleShowSeason}
          // The play button starts the episode outright for whoever can start
          // one. Everybody else lands on the episode's page, where the breadcrumb
          // synthesizes the show and season it skipped past so Back still walks
          // up properly — and where a viewer can suggest it instead.
          canPlay={effectiveIsHost}
          onPlay={handlePlay}
          onSelectEpisode={handleSeasonEpisode}
          onSelect={handleSelectRelated}
          onSelectPerson={handleSelectPerson}
          onBack={popView}
        />
      )}

      {view.kind === "season" && (
        <SeasonDetail
          season={view.item}
          show={view.show}
          onSelectEpisode={handleSeasonEpisode}
          onShowClick={() => handleSeasonShowClick(view.show)}
          onBack={popView}
        />
      )}

      {view.kind === "detail" && (
        <MovieDetail
          key={view.item.ratingKey}
          item={view.item}
          isHost={effectiveIsHost}
          onPlay={handlePlay}
          onBack={popView}
          onShowClick={() => handleEpisodeShowClick(view.item)}
          onSeasonClick={() => handleEpisodeSeasonClick(view.item)}
          onSuggest={!effectiveIsHost ? (item) => syncActions.sendSuggest(item) : undefined}
          onSelect={handleSelectRelated}
          onSelectPerson={handleSelectPerson}
        />
      )}

      {view.kind === "external-detail" && (
        <ExternalDetail
          key={view.item.ratingKey}
          item={view.item}
          onBack={popView}
          onSelectPerson={handleSelectPerson}
        />
      )}

      {view.kind === "person" && (
        <PersonDetail
          name={view.name}
          thumb={view.thumb}
          onSelect={handleSelectRelated}
          onBack={popView}
        />
      )}

      {activePlayerView && (
        <ErrorBoundary
          key="active-player"
          fallback={
            <div style={{
              display: "flex", flexDirection: "column", alignItems: "center",
              justifyContent: "center", minHeight: "100vh", gap: "16px",
              background: "#000", color: "#f0f0f0", fontFamily: "DM Sans, sans-serif",
            }}>
              <p style={{ fontSize: "16px", color: "#e74c3c" }}>Playback error</p>
              <button className="btn"
                onClick={handleActivePlayerBack}
                style={{
                  padding: "10px 24px", borderRadius: "8px", border: "none",
                  background: "#e5a00d", color: "#000", fontSize: "14px",
                  fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
                }}
              >
                Go Back
              </button>
            </div>
          }
          onReset={handleActivePlayerBack}
        >
          {/* Black with the same spinner playback itself uses, so a cold chunk
              load is indistinguishable from the buffering that follows it —
              and after the idle preload above, it is almost never seen. */}
          <Suspense fallback={<div style={styles.playerLoading}><div style={styles.playerSpinner} /></div>}>
          <Player
            item={activePlayerView.item}
            isHost={effectiveIsHost}
            selfUserId={userId}
            sharePresenceDetails={sharePresenceDetails}
            onSharePresenceDetails={handleSharePresenceDetails}
            subtitles={activePlayerView.subtitles}
            resumePosition={activePlayerView.resumePosition}
            mediaIndex={activePlayerView.mediaIndex}
            audioStreamId={activePlayerView.audioStreamId}
            subtitleStreamId={activePlayerView.subtitleStreamId}
            onBack={handleActivePlayerBack}
            presentation={view.kind === "player" ? "full" : "pip"}
            smallInDiscord={smallInDiscord}
            onMinimize={handleMinimizePlayer}
            onRestore={handleRestorePlayer}
            onOpenPerson={handleOpenCastPerson}
            // Finishing an episode lands on the show, not on the episode that
            // just ended. Same rebuild the in-page show breadcrumb uses, so the
            // trail reads Home › Show rather than keeping the player's ancestry.
            onFinished={handleActivePlayerFinished}
            onInvite={canInvite ? openInvite : undefined}
            syncState={syncState}
            syncActions={syncActions}
            onPlayNext={handlePlayNext}
          />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  app: {
    minHeight: "100vh",
    background: "radial-gradient(ellipse at 50% 0%, #1a1a1a 0%, #0d0d0d 70%)",
  },
  /**
   * Flat on an upright phone.
   *
   * The gradient is painted on this wrapper, which is the parent of both the
   * header and the page under it — so the lift at the top of it does not stop
   * where the header stops. It reaches 70% of the way down before it is fully
   * dark, which on a phone is most of the screen, and it read as the top bar
   * continuing past its own rule and out around the Back button.
   *
   * On a wider window the same wash spreads over enough width to read as depth
   * behind the whole page, which is what it is for, so it stays there.
   */
  appPortrait: {
    background: "#0d0d0d",
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    // Base spacing plus whatever Discord reports it is covering, so the header
    // clears its overlaid chrome in either orientation with no breakpoint of our
    // own. The safe-area variables are defined in index.html.
    paddingTop: "calc(16px + var(--sait, 0px))",
    paddingRight: "calc(24px + var(--sair, 0px))",
    paddingBottom: "16px",
    paddingLeft: "calc(24px + var(--sail, 0px))",
    borderBottom: "1px solid rgba(255,255,255,0.06)",
  },
  /**
   * Tighter on an upright phone, where the rule sat a clear gap below the row
   * it belongs to and read as a line floating under the bar rather than closing
   * it. Both paddings come down together — halving only the lower one would
   * leave the row sitting high in its own bar, which is the same fault the
   * other way up.
   *
   * The safe-area inset is untouched: that is Discord's chrome, not spacing.
   */
  headerPortrait: {
    paddingTop: "calc(9px + var(--sait, 0px))",
    paddingBottom: "9px",
    /** Its own tone now that the wrapper behind it is flat, so the bar is a bar
     *  and ends where its rule does. */
    background: "#151517",
  },
  logo: {
    // Match the breadcrumb row's height (its crumb buttons carry 6px vertical
    // padding) so the header is the same height on the library and detail views
    // and their Back buttons line up.
    display: "flex",
    alignItems: "center",
    minHeight: "32px",
    fontSize: "20px",
    fontWeight: 700,
    color: "#e5a00d",
    letterSpacing: "-0.02em",
  },
  breadcrumbs: {
    display: "flex",
    alignItems: "center",
    // Same fixed row height as the library logo so both headers match — see the
    // note on `logo`.
    minHeight: "32px",
    gap: "2px",
    minWidth: 0,
    flex: 1,
    marginRight: "16px",
    overflow: "hidden",
  },
  crumbWrap: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    // Whole or not at all: a crumb that doesn't fit is left out (see
    // crumbSteps), never squeezed down to a stub.
    flexShrink: 0,
  },
  crumbSep: {
    color: "#555",
    fontSize: "16px",
    padding: "0 4px",
    flexShrink: 0,
  },
  crumb: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    fontSize: "14px",
    fontWeight: 600,
    fontFamily: "inherit",
  },
  crumbText: {
    whiteSpace: "nowrap",
  },
  crumbLink: {
    padding: "6px 10px",
    borderRadius: "8px",
    border: "none",
    background: "none",
    color: "#e5a00d",
    cursor: "pointer",
  },
  crumbCurrent: {
    padding: "6px 4px",
    color: "#e0e0e0",
    cursor: "default",
  },
  user: {
    fontSize: "13px",
    color: "#888",
    fontWeight: 500,
    // Flex so the people button can be reordered in landscape without moving it
    // in the DOM. `gap` replaces the margin the button used to carry.
    display: "inline-flex",
    alignItems: "center",
    gap: "10px",
    minWidth: 0,
  },
  userName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  peopleBtn: {
    ...HEADER_PILL,
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    borderRadius: "999px",
    border: "1px solid rgba(229,160,13,0.35)",
    background: "rgba(229,160,13,0.08)",
    color: "#e5a00d",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
    verticalAlign: "middle",
    flexShrink: 0,
  },
  /** The same pill as its neighbours, holding only an icon. */
  settingsBtn: {
    ...HEADER_PILL,
    ...QUIET_SURFACE,
    width: "26px",
    padding: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "999px",
    color: "#9a9a9a",
    cursor: "pointer",
    flexShrink: 0,
  },
  peopleBtnLandscape: {
    // Ahead of the name, putting it clear of Discord's Leave pill in the corner.
    order: -1,
  },
  center: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "100vh",
    padding: "24px",
    textAlign: "center",
    gap: "16px",
  },
  loading: {
    fontSize: "16px",
    color: "#888",
    fontWeight: 500,
  },
  refusalTitle: {
    fontSize: "20px",
    fontWeight: 700,
    color: "#fff",
    margin: 0,
  },
  refusalText: {
    fontSize: "15px",
    lineHeight: 1.5,
    color: "#b5b5b5",
    maxWidth: "440px",
    margin: 0,
    // Lines of about one length: no single word left over on the last.
    textWrap: "balance",
  },
  refusalAgain: {
    marginTop: "8px",
    padding: "9px 20px",
    border: "1px solid rgba(255,255,255,0.16)",
    borderRadius: "8px",
    background: "rgba(255,255,255,0.08)",
    color: "#fff",
    fontSize: "14px",
    fontWeight: 600,
    fontFamily: "inherit",
    cursor: "pointer",
  },
  spinner: {
    width: "32px",
    height: "32px",
    border: "3px solid rgba(255,255,255,0.1)",
    borderTopColor: "#e5a00d",
    borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
  },
  error: {
    fontSize: "16px",
    color: "#e74c3c",
  },
  hint: {
    fontSize: "14px",
    color: "#888",
  },
  suggestionsPanel: {
    display: "flex",
    flexDirection: "column" as const,
    gap: "8px",
    margin: "16px 24px 0",
    // The same 16px below as above, before the Back button. Taken here, above
    // every page, rather than inside one, so every page moves down by the
    // same amount and the Back buttons still line up.
    //
    // Padding, not margin: the season, person and external pages let their
    // Back button's 16px top margin collapse out through the page, and a
    // bottom margin here would merge with it. Those pages would not move at
    // all while the title and show pages, which contain their margins, moved
    // 16px, and the Back buttons would no longer line up.
    paddingBottom: "16px",
  },
  /**
   * The layer holding the banners above the page.
   *
   * flow-root keeps the banners' own margins inside it, so its measured
   * height is all the room they take. Positioned and above the page, because
   * a title page now reaches up underneath it and would otherwise paint its
   * backdrop over them. 1 is enough to clear the page; the header's menus sit
   * far higher.
   */
  topBanners: {
    display: "flow-root",
    position: "relative",
    zIndex: 1,
  },
  suggestionRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    padding: "12px 16px",
    background: "linear-gradient(135deg, rgba(229,160,13,0.08), rgba(229,160,13,0.15))",
    border: "1px solid rgba(229,160,13,0.25)",
    borderRadius: "10px",
    cursor: "pointer",
  },
  suggestionText: {
    color: "#e0e0e0",
    fontSize: "13px",
  },
  suggestionDismissBtn: {
    ...QUIET_SURFACE,
    flexShrink: 0,
    padding: "6px 14px",
    borderRadius: "8px",
    color: "#888",
    fontSize: "12px",
    fontFamily: "inherit",
    cursor: "pointer",
  },
  waitingBanner: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    margin: "0 24px 16px",
    padding: "14px 18px",
    background: "linear-gradient(135deg, rgba(229,160,13,0.06), rgba(229,160,13,0.12))",
    border: "1px solid rgba(229,160,13,0.2)",
    borderRadius: "10px",
  },
  waitingDot: {
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    background: "#e5a00d",
    animation: "pulse 2s ease-in-out infinite",
    flexShrink: 0,
  },
  waitingPrimary: {
    color: "#e5a00d",
    fontSize: "13px",
    fontWeight: 500,
  },
  waitingSecondary: {
    color: "rgba(229,160,13,0.6)",
    fontSize: "11px",
    marginTop: "2px",
  },
  promotedToast: {
    position: "fixed",
    top: "16px",
    left: "50%",
    transform: "translateX(-50%)",
    padding: "10px 24px",
    borderRadius: "8px",
    background: "rgba(46, 160, 67, 0.9)",
    color: "#fff",
    fontSize: "14px",
    fontWeight: 600,
    zIndex: 1000,
    pointerEvents: "none",
  },
  playerLoading: {
    position: "fixed",
    inset: 0,
    background: "#000",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 50,
  },
  playerSpinner: {
    width: "48px",
    height: "48px",
    border: "3px solid rgba(229,160,13,0.3)",
    borderTopColor: "#e5a00d",
    borderRadius: "50%",
    animation: "spin 1s linear infinite",
  },
  connectionBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    // Amber rather than red: nothing is broken, and browsing still works — the
    // room just can't see you yet.
    background: "rgba(230, 126, 34, 0.16)",
    borderBottom: "1px solid rgba(230,126,34,0.35)",
    color: "#e8a765",
    padding: "9px 16px",
    fontSize: "13px",
    fontWeight: 600,
  },
  connectionRetryBtn: {
    padding: "3px 12px",
    borderRadius: "999px",
    border: "1px solid rgba(230,126,34,0.55)",
    background: "transparent",
    color: "#e8a765",
    fontSize: "12px",
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  nowPlayingBanner: {
    display: "flex",
    alignItems: "center",
    gap: "16px",
    margin: "0 24px 16px",
    padding: "16px",
    background: "linear-gradient(135deg, rgba(229,160,13,0.08), rgba(229,160,13,0.15))",
    border: "1px solid rgba(229,160,13,0.25)",
    borderRadius: "12px",
    cursor: "pointer",
  },
  nowPlayingPoster: {
    width: "48px",
    height: "72px",
    borderRadius: "6px",
    background: "linear-gradient(135deg, rgba(255,255,255,0.08), rgba(255,255,255,0.04))",
    flexShrink: 0,
  },
  nowPlayingInfo: {
    flex: 1,
    minWidth: 0,
  },
  nowPlayingLabel: {
    color: "rgba(229,160,13,0.7)",
    fontSize: "10px",
    textTransform: "uppercase",
    letterSpacing: "1px",
    fontWeight: 600,
    marginBottom: "3px",
  },
  nowPlayingTitle: {
    color: "#f0f0f0",
    fontSize: "15px",
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  nowPlayingBtn: {
    padding: "8px 20px",
    borderRadius: "8px",
    border: "none",
    background: "#e5a00d",
    color: "#000",
    fontSize: "13px",
    fontWeight: 700,
    fontFamily: "inherit",
    cursor: "pointer",
    flexShrink: 0,
  },
};
