import { useState, useEffect, useCallback, useRef } from "react";
import { fetchMeta, fetchProgress, invalidateMeta, posterThumbUrl, backdropThumbUrl, versionOf, type Credit, type HistoryEntry, type PlexItem, type PlexMeta } from "../lib/api";
import { selectStreams } from "../lib/selectStreams";
import { formatAirDate, formatTimecode } from "../lib/format";
import { useMediaQuery, NARROW_QUERY } from "../lib/useMediaQuery";
import { useRevealTimeout } from "../lib/useRevealTimeout";
import { loadAudioPref, loadSubtitlePref, saveAudioPref, saveSubtitlePref, matchAudioTrack, matchVersion, plexAudioChoice, rememberTitleTracks, rememberTitleVersion, startingSubtitle, subtitlesOnlyForForeignAudio, titleTrackPrefs, titleVersionPref } from "../lib/trackPrefs";
import { readSubtitleAhead } from "../lib/subtitleReadAhead";
import { prepareCast } from "../lib/castInScene";
import { prefetchPreviewStart } from "../lib/previewPrefetch";
import { RatingsRow } from "./RatingsRow";
import { RelatedRows } from "./RelatedRows";
import { CastRow } from "./CastRow";
import { shelfStyles } from "./PosterShelf";
import { DetailLoading } from "./DetailLoading";
import { PlexMediaActions } from "./PlexMediaActions";
import type { SuggestionItem } from "../hooks/useSync";
import { GHOST_SURFACE, QUIET_SURFACE } from "../lib/surface";

interface MovieDetailProps {
  item: PlexItem;
  isHost: boolean;
  /** `resumePosition` (seconds) is set only when the host picked Resume.
   *  `mediaIndex` names the chosen file for a title Plex holds more than one of;
   *  omitted when there is only one, which lets the server pick. */
  onPlay: (
    item: PlexItem,
    subtitles: boolean,
    resumePosition?: number,
    mediaIndex?: number,
    /** The tracks chosen here. They name the room's opening stream, so a viewer
     *  who later picks the same ones joins it instead of starting a duplicate. */
    audioStreamId?: number,
    subtitleStreamId?: number,
  ) => void;
  onBack: () => void;
  /** Viewer-only: suggest this title to the host. Omit/undefined for the host. */
  onSuggest?: (item: SuggestionItem) => void;
  /** Episodes only: jump to the show landing page / the season's episode list.
   *  Omitted for movies (and when there's nothing to navigate to). */
  onShowClick?: () => void;
  onSeasonClick?: () => void;
  /** Open another title's detail page — used by the "also in this collection"
   *  rows. Omit to hide those rows. */
  onSelect?: (item: PlexItem) => void;
  /** Open a cast/crew member's page. Omit to render the row unclickable. */
  onSelectPerson?: (person: Credit) => void;
}

/**
 * Hard cap on the wait.
 *
 * The gate below reveals as soon as the page's header is in — poster, metadata
 * and ratings — and gives up waiting after a second regardless. A cached page
 * satisfies it within a frame or two and never shows the spinner at all.
 */
const REVEAL_TIMEOUT_MS = 1000;

function formatDuration(ms: number | undefined): string {
  if (!ms) return "";
  const totalMin = Math.round(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

interface DropdownOption {
  value: string;
  label: string;
}

/**
 * Custom dropdown replacing native <select>. Native selects hand their
 * options popup off to the OS/browser, which renders it in a light theme
 * on many platforms regardless of CSS (`color-scheme` is not reliably
 * respected). Building it ourselves guarantees it always matches the UI.
 */
function TrackDropdown({
  value,
  options,
  onChange,
}: {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, []);

  const selected = options.find((o) => o.value === value);

  return (
    <div ref={ref} style={dropdownStyles.wrap}>
      <button className="btn" type="button" onClick={() => setOpen((o) => !o)} style={dropdownStyles.trigger}>
        <span style={dropdownStyles.triggerLabel}>{selected?.label ?? ""}</span>
        <svg width="10" height="6" viewBox="0 0 10 6" fill="none" style={{ flexShrink: 0, marginLeft: 8 }}>
          <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div style={dropdownStyles.menu}>
          {options.map((o) => (
            <button className="btn"
              key={o.value}
              type="button"
              onClick={() => { onChange(o.value); setOpen(false); }}
              style={{
                ...dropdownStyles.option,
                ...(o.value === value ? dropdownStyles.optionActive : {}),
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const dropdownStyles: Record<string, React.CSSProperties> = {
  wrap: { position: "relative", width: "100%" },
  trigger: {
    ...QUIET_SURFACE,
    width: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "9px 12px",
    borderRadius: "8px",
    color: "#ddd",
    fontSize: "14px",
    fontFamily: "inherit",
    cursor: "pointer",
  },
  triggerLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  menu: {
    position: "absolute",
    top: "calc(100% + 6px)",
    left: 0,
    right: 0,
    maxHeight: "260px",
    overflowY: "auto" as const,
    borderRadius: "10px",
    border: "1px solid rgba(255,255,255,0.1)",
    background: "rgba(20,20,20,0.98)",
    backdropFilter: "blur(20px)",
    boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
    zIndex: 50,
    padding: "4px 0",
  },
  option: {
    display: "block",
    width: "100%",
    padding: "9px 14px",
    border: "none",
    background: "transparent",
    color: "#ccc",
    fontSize: "13px",
    fontFamily: "inherit",
    textAlign: "left" as const,
    cursor: "pointer",
  },
  optionActive: {
    color: "#e5a00d",
    background: "rgba(229,160,13,0.08)",
  },
};

export function MovieDetail({ item, isHost, onPlay, onBack, onSuggest, onShowClick, onSeasonClick, onSelect, onSelectPerson }: MovieDetailProps) {
  const [meta, setMeta] = useState<PlexMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedAudio, setSelectedAudio] = useState<number | null>(null);
  const [selectedSubtitle, setSelectedSubtitle] = useState<number | null>(null);
  // Which file to play, for the handful of titles Plex holds more than one of.
  // Null until the metadata arrives, and for everything with a single file.
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [suggested, setSuggested] = useState(false);
  // Distinguishes "metadata hasn't arrived yet" from "metadata failed". The page
  // renders either way now, so a failure is a note beside real content rather
  // than a blank screen.
  const [metaFailed, setMetaFailed] = useState(false);
  // The backdrop is the one thing that can't be drawn from the clicked card, so
  // it fades in on load instead of appearing hard.
  const [backdropLoaded, setBackdropLoaded] = useState(false);
  // Reveal gate — see `pageReady`.
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [ratingsReady, setRatingsReady] = useState(false);
  // This viewer's saved position for the item, or null if they've never played
  // it. Playback controls remain host-only; linked-account actions do not.
  const [progress, setProgress] = useState<HistoryEntry | null>(null);
  // Whether the resume point has been looked up. Part of the reveal gate: it
  // decides whether Play reads "Play" or "Resume from 1:01:55" with a Start
  // Over beside it and a progress bar above, so a page revealed before it
  // answered rearranged itself a moment later.
  const [progressLoaded, setProgressLoaded] = useState(false);
  // Phone portrait: the poster and the detail column can't sit side by side.
  // At 390px the fixed 240px poster leaves the text roughly 66px, which wraps
  // the title one word per line and pushes the buttons off the screen edge.
  const narrow = useMediaQuery(NARROW_QUERY);

  useEffect(() => {
    let cancelled = false;
    setMetaFailed(false);
    setBackdropLoaded(false);
    setSelectedVersion(null);
    fetchMeta(item.ratingKey)
      .then((m) => {
        if (cancelled) return;
        setMeta(m);
        // The file picked for this film or show before, 4K included; else
        // versions[0], the server's pick — the best copy below 4K. The track
        // defaults follow from it in the effect below rather than here, because
        // they have to be redone whenever the choice changes and there is no
        // reason to write that twice.
        const picked = matchVersion(m.versions, titleVersionPref(m));
        setSelectedVersion(picked?.mediaIndex ?? m.versions?.[0]?.mediaIndex ?? null);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setMetaFailed(true);
      })
;
    return () => { cancelled = true; };
  }, [item.ratingKey]);

  // Tracks and part id follow the chosen file — see versionOf.
  const resolved = meta ? versionOf(meta, selectedVersion ?? undefined) : null;
  const audioTracks = resolved?.audioTracks ?? [];
  const subtitleTracks = resolved?.subtitleTracks ?? [];
  // How many track pickers the row shows — see styles.trackRow.
  const trackPickers = meta
    ? [(meta.versions?.length ?? 0) > 1, audioTracks.length > 1, subtitleTracks.length > 0].filter(Boolean).length
    : 0;
  const partId = resolved?.partId ?? null;

  /**
   * Default the audio and subtitle pickers to this version's own streams.
   *
   * Re-run on a version change and not only on arrival, because stream ids
   * belong to a file rather than to a title: keeping the previous selection
   * across a switch would send Plex an id from the file we are no longer
   * playing, which it accepts and silently ignores.
   */
  useEffect(() => {
    if (!meta) return;
    // The remembered language wins over the file's own default, matched the
    // same way subtitles are — a viewer who watches everything in Japanese
    // should not have to say so on every episode. Falls back to the file's
    // choice when it doesn't carry that language at all.
    // What was picked for this film or show comes first, whatever Settings say.
    const own = titleTrackPrefs(meta ?? item);
    const defaultAudio =
      matchAudioTrack(audioTracks, own.audio ?? loadAudioPref())
      ?? plexAudioChoice(audioTracks);
    setSelectedAudio(defaultAudio ? defaultAudio.id : null);
    // Re-apply the viewer's remembered subtitle choice — matched by language
    // and flavour, since stream ids differ from episode to episode. With no
    // stored preference this resolves to null, the previous "off" default; so
    // does subtitles being only for foreign audio, with audio in their language.
    const match = startingSubtitle(subtitleTracks, own.subtitle ?? loadSubtitlePref(), defaultAudio);
    setSelectedSubtitle(match ? match.id : null);
    // audioTracks/subtitleTracks are derived from exactly these two.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta, selectedVersion]);

  /**
   * Start reading the subtitle this page would play with, while the host
   * decides — a subtitle inside the file takes Plex a while to read out, and
   * this way the stream doesn't start without it. After a moment on the page,
   * so browsing past titles doesn't ask for each; and the server drops this
   * ask if the host moves on to another title before it is reached. The host
   * only: they are the one who can press Play.
   */
  useEffect(() => {
    if (!isHost || selectedSubtitle == null) return;
    if (!subtitleTracks.find((t) => t.id === selectedSubtitle)?.external) return;
    const timer = setTimeout(
      () => readSubtitleAhead(item.ratingKey, selectedSubtitle, selectedVersion ?? undefined),
      1500,
    );
    return () => clearTimeout(timer);
    // subtitleTracks follows meta and selectedVersion, both here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost, item.ratingKey, meta, selectedVersion, selectedSubtitle]);

  /**
   * Fetch the first of this file's preview frames while somebody is here, so
   * the seek bar has them as the film starts instead of fetching them beside
   * its first segments — see lib/previewPrefetch. Everyone, not only the
   * host: anyone in the room can look along the seek bar. After the same
   * moment on the page as the subtitle above.
   */
  const previewPart = resolved?.previewThumbs ? resolved.partId : null;
  useEffect(() => {
    if (previewPart == null) return;
    const timer = setTimeout(() => prefetchPreviewStart(previewPart), 1500);
    return () => clearTimeout(timer);
  }, [previewPart]);

  // What its cast look like, read by the server for "Cast in this scene", so
  // that they are known from its first minute. Whoever is here may press Play.
  useEffect(() => {
    const timer = setTimeout(() => prepareCast(item.ratingKey), 1200);
    return () => clearTimeout(timer);
  }, [item.ratingKey]);

  // Deliberately not cached (unlike fetchMeta): this changes every time the item
  // is watched, and a stale resume point is worse than an extra request.
  useEffect(() => {
    setProgress(null);
    setProgressLoaded(false);
    let cancelled = false;
    fetchProgress(item.ratingKey)
      .then((r) => { if (!cancelled) setProgress(r.progress); })
      .catch(() => { /* resume is a convenience — never block playback on it */ })
      .finally(() => { if (!cancelled) setProgressLoaded(true); });
    return () => { cancelled = true; };
  }, [item.ratingKey]);

  // Pressed once: the tracks are set in Plex first, and nothing changed on the
  // button meanwhile. A second press opened a second player over the first; and
  // one still on its way as they went back started the film without them.
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const onPageRef = useRef(true);
  useEffect(() => {
    onPageRef.current = true;
    return () => { onPageRef.current = false; };
  }, []);

  const handlePlay = useCallback(async (resumeFromMs?: number) => {
    if (!partId || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      setError(null);
      /**
       * What you pressed play on is what you want to keep watching.
       *
       * The pickers already saved on *change*, which quietly missed the most
       * ordinary case of all: accepting what was preselected. Somebody who
       * started a season on its default Japanese audio had no stored preference
       * at all, so when they handed the host role over and the new host moved to
       * the next episode, there was nothing to carry and they were pulled onto
       * the new host's tracks. Changing a picker — to anything, even back again
       * — fixed it, which is how it was found.
       *
       * Recording the choice here covers both, and reads the same either way:
       * this is the pair the viewer chose to watch, whether they went looking
       * for it or simply left it alone.
       */
      const audio = audioTracks.find((t) => t.id === selectedAudio) ?? null;
      saveAudioPref(audio);
      saveSubtitlePref(subtitleTracks.find((t) => t.id === selectedSubtitle) ?? null, audio);
      let audioId = selectedAudio ?? 0;
      let subtitleId = selectedSubtitle ?? 0;
      if (selectedAudio != null && resolved) {
        // The same tracks in the file as it is now, if it was replaced since
        // this page's details were fetched.
        const set = await selectStreams(item.ratingKey, resolved, {
          audioStreamID: selectedAudio,
          subtitleStreamID: subtitleId,
        }, selectedVersion ?? undefined);
        audioId = set.audio(selectedAudio) ?? 0;
        subtitleId = set.subtitle(subtitleId);
        if (set.meta) setMeta(set.meta);
        // The cached meta now reports stale selected-track flags — drop it.
        invalidateMeta(item.ratingKey);
      }
      if (!onPageRef.current) return;
      // The player works in seconds; history stores milliseconds.
      onPlay(
        item,
        subtitleId !== 0,
        resumeFromMs != null ? resumeFromMs / 1000 : undefined,
        selectedVersion ?? undefined,
        audioId,
        subtitleId,
      );
    } catch (err) {
      console.error("Failed to set streams:", err);
      setError("Failed to configure playback. Please try again.");
    } finally {
      startingRef.current = false;
      if (onPageRef.current) setStarting(false);
    }
  }, [partId, resolved, selectedAudio, selectedSubtitle, audioTracks, subtitleTracks, item, onPlay, selectedVersion]);

  // Offer a resume only for a genuine part-watch: far enough in to matter, and
  // not already finished (the server flags that, so a rewatch starts clean).
  const resumeMs =
    progress && !progress.watched && progress.positionMs >= 60_000 ? progress.positionMs : null;
  const progressRatio =
    progress && progress.durationMs > 0
      ? Math.min(1, progress.positionMs / progress.durationMs)
      : null;

  const backdropUrl = meta?.art ? backdropThumbUrl(meta.art) : null;
  // Same sized URL the card used, so the poster is already in the browser
  // cache and paints on the first frame (see posterThumbUrl).
  const posterSrc = meta?.thumb ?? item.thumb;
  const posterUrl = posterSrc ? posterThumbUrl(posterSrc) : null;

  // ── Optimistic render ────────────────────────────────────────
  //
  // There is no loading screen. The card that was clicked already carries the
  // title, year, runtime, synopsis and poster — and that poster is decoded in
  // the browser cache, because the card was displaying it a moment ago — so the
  // page can be drawn in full on the first frame and simply thicken as the
  // metadata lands.
  //
  // Only what genuinely isn't known yet waits: genres, ratings, the track
  // pickers, the cast. Each of those reserves its space (see `ratingsSlot` and
  // `trackSlot`) so filling in never moves the text above it.
  const dTitle = meta?.title ?? item.title;
  const dYear = meta?.year ?? item.year;
  // An episode shows the day it aired in place of the year.
  const airDate = item.type === "episode"
    ? formatAirDate(meta?.originallyAvailableAt ?? item.originallyAvailableAt)
    : null;
  // An episode on a wide screen: its still beside the heading, and everything
  // from the synopsis down beneath both — see styles.layoutEpisode. Without a
  // still there is nothing to sit beside, so it lays out as a film does.
  const split = item.type === "episode" && !narrow && !!posterUrl;
  const dDuration = meta?.duration ?? item.duration;
  const dSummary = meta?.summary ?? item.summary ?? null;

  // Waits on the header only: the poster, the metadata behind the title block,
  // the ratings, and the resume point. The cast row and the collection rows are
  // deliberately not part of this — they sit below the fold and fill in on
  // their own, and making the whole page wait on the slowest headshot or on
  // /collections is what made every open feel long.
  //
  // The resume point earns its place because of what it changes rather than
  // what it costs: it is a local read, and without it a part-watched title
  // revealed as "Play" and then turned into "Resume from 1:01:55" with a Start
  // Over button beside it and a progress bar above.
  //
  // A metadata failure renders no ratings row.
  const wantsRatings = (item.type === "movie" || item.type === "episode") && meta != null;
  const revealTimedOut = useRevealTimeout(item.ratingKey, REVEAL_TIMEOUT_MS);
  const pageReady =
    ((meta != null || metaFailed) &&
      (posterLoaded || !posterUrl) &&
      progressLoaded &&
      (!wantsRatings || ratingsReady)) ||
    revealTimedOut;

  return (
    <div style={styles.page}>
      {!pageReady && <DetailLoading />}
      {/* Kept mounted behind the placeholder: the images and row requests the
          gate is waiting on only make progress once they're in the tree. */}
      <div style={pageReady ? styles.revealed : styles.prerender} aria-hidden={!pageReady}>
      {/* Backdrop — the one part that can't come from the clicked card, so it
          fades in on load rather than snapping into place. */}
      {backdropUrl && (
        <div style={styles.backdropWrap}>
          <img
            src={backdropUrl}
            alt=""
            style={{ ...styles.backdropImg, opacity: backdropLoaded ? 1 : 0 }}
            // High, like the cast portraits requested in the same render.
            // At the default it waited behind them and arrived last.
            fetchPriority="high"
            decoding="async"
            onLoad={() => setBackdropLoaded(true)}
          />
          <div style={styles.backdropOverlay} />
        </div>
      )}

      {/* Back button */}
      <button className="btn" onClick={onBack} style={styles.backBtn}>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
        Back
      </button>

      <>
        <div style={{ ...styles.content, ...(narrow ? styles.contentNarrow : {}) }}>
          {/* Poster + Info layout — stacks on phone portrait */}
          <div style={{ ...styles.layout, ...(narrow ? styles.layoutNarrow : {}), ...(split ? { ...styles.layoutEpisode, minWidth: `min(100%, ${trackPickers * PICKER_LEAST_W}px)` } : {}) }}>
            {/* Poster */}
            {posterUrl && (
              <div
                style={{
                  ...styles.posterWrap,
                  ...(item.type === "episode" ? styles.posterWrapEpisode : {}),
                  ...(narrow
                    ? (item.type === "episode" ? styles.posterWrapNarrowEpisode : styles.posterWrapNarrow)
                    : {}),
                  ...(split ? styles.posterWrapSplit : {}),
                }}
              >
                <img
                  src={posterUrl}
                  alt={dTitle}
                  style={{ ...styles.poster, ...(item.type === "episode" ? styles.posterEpisode : {}) }}
                  onLoad={() => setPosterLoaded(true)}
                  onError={() => setPosterLoaded(true)}
                  // A poster served from the browser cache can finish decoding
                  // before onLoad is attached, in which case the event never
                  // arrives and the gate would wait for nothing.
                  ref={(el) => { if (el?.complete) setPosterLoaded(true); }}
                />
              </div>
            )}

            {/* Info. Split, its two halves become cells of the grid above: the
                heading beside the still, and the rest across beneath them. */}
            <div style={split ? styles.infoSplit : styles.info}>
              <div style={split ? styles.headSplit : undefined}>
              {/* Episode label */}
              {item.type === "episode" && item.parentIndex != null && item.index != null && (
                <>
                  {item.showTitle &&
                    (onShowClick ? (
                      <button
                        type="button"
                        onClick={onShowClick}
                        style={{ ...styles.buttonReset, ...styles.episodeShowTitle }}
                        onMouseEnter={(e) => (e.currentTarget.style.textDecoration = "underline")}
                        onMouseLeave={(e) => (e.currentTarget.style.textDecoration = "none")}
                      >
                        {item.showTitle}
                      </button>
                    ) : (
                      <div style={styles.episodeShowTitle}>{item.showTitle}</div>
                    ))}
                  <div style={styles.episodeLabel}>
                    {onSeasonClick ? (
                      <button
                        type="button"
                        onClick={onSeasonClick}
                        style={{ ...styles.buttonReset, ...styles.episodeLabelLink }}
                        onMouseEnter={(e) => (e.currentTarget.style.textDecoration = "underline")}
                        onMouseLeave={(e) => (e.currentTarget.style.textDecoration = "none")}
                      >
                        Season {item.parentIndex}
                      </button>
                    ) : (
                      <>Season {item.parentIndex}</>
                    )}
                    , Episode {item.index}
                  </div>
                </>
              )}

              <h1 style={{ ...styles.title, ...(narrow ? styles.titleNarrow : {}) }}>{dTitle}</h1>

              {/* Meta row */}
              <div style={styles.metaRow}>
                {airDate ? (
                  <span style={styles.metaItem}>{airDate}</span>
                ) : (
                  dYear && <span style={styles.metaItem}>{dYear}</span>
                )}
                {dDuration && (
                  <>
                    <span style={styles.metaDot}>&middot;</span>
                    <span style={styles.metaItem}>{formatDuration(dDuration)}</span>
                  </>
                )}
                {/* Special-edition label ("Director's Cut", "Extended Edition",
                    "IMAX Edition", …) — only present when this file is a special
                    cut, so a plain theatrical release shows nothing. */}
                {meta?.editionTitle && (
                  <span style={styles.editionBadge}>{meta.editionTitle}</span>
                )}
              </div>

              {/* Genres — not on the card, so this appears with the metadata.
                  The row reserves its height so the synopsis doesn't jump when
                  they arrive; an episode has none to arrive, so it reserves
                  nothing. Held open regardless, it was 34px of blank between an
                  episode's runtime and its synopsis, sitting exactly where a
                  film shows its genres and ratings — which is why it read as
                  space left for something missing. */}
              <div style={item.type === "episode" ? undefined : styles.genresSlot}>
                {meta && meta.genres.length > 0 && (
                  <div style={styles.genres}>
                    {meta.genres.map((g) => (
                      <span key={g} style={styles.genrePill}>{g}</span>
                    ))}
                  </div>
                )}
              </div>

              {/* External ratings. Height reserved for the same reason as the
                  genres above. */}
              {item.type === "movie" && (
                <div style={styles.ratingsSlot}>
                  {meta && (
                    <RatingsRow
                      ratings={meta.ratings}
                      style={styles.ratings}
                      onReady={() => setRatingsReady(true)}
                    />
                  )}
                </div>
              )}
              {/* An episode's own scores, which Plex keeps per episode (IMDb and
                  TMDB). No reserved height, as with the genres: plenty of
                  episodes have none, and a held gap above the synopsis read
                  as something missing. The page waits for the metadata before
                  it reveals, so the row is in place by then. */}
              {item.type === "episode" && meta && (
                <RatingsRow
                  ratings={meta.ratings}
                  style={styles.ratings}
                  onReady={() => setRatingsReady(true)}
                />
              )}
              </div>

              <div style={split ? styles.bodySplit : undefined}>
              {/* Summary — from the clicked card until the fuller one arrives. */}
              {dSummary && (
                <p style={styles.summary}>{dSummary}</p>
              )}

              {/* Audio & Subtitle selectors — these need the stream list, so they
                  can't be drawn from the card. The row holds its height while
                  the metadata is in flight so the Play button doesn't move, and
                  isn't there at all once it is known to have nothing to offer:
                  one file, one audio track and no subtitles left a blank band
                  the height of a picker between the synopsis and Play. */}
              {(trackPickers > 0 || (!meta && !metaFailed)) && (
              <div
                style={{
                  ...styles.trackRow,
                  gridTemplateColumns: narrow
                    ? "minmax(0, 1fr)"
                    : `repeat(${Math.max(2, trackPickers)}, minmax(0, 1fr))`,
                  ...(narrow ? styles.trackRowNarrow : {}),
                  ...styles.trackSlot,
                  ...(split ? styles.trackRowSplit : {}),
                }}
              >
                {/* Which file, for the few titles Plex holds more than one of.
                    First, because it decides what the other two can offer. A 4K
                    copy comes after the lower ones — see the note on
                    PlexVersion. The pick is kept for this film, or for every
                    episode of this show. */}
                {meta && (meta.versions?.length ?? 0) > 1 && (
                  <div style={styles.trackField}>
                    <label style={styles.trackLabel}>Version</label>
                    <TrackDropdown
                      value={selectedVersion != null ? String(selectedVersion) : ""}
                      options={meta.versions!.map((v) => ({
                        value: String(v.mediaIndex),
                        label: v.label,
                      }))}
                      onChange={(v) => {
                        const version = meta.versions!.find((x) => x.mediaIndex === Number(v));
                        setSelectedVersion(Number(v));
                        if (version) rememberTitleVersion(meta, version);
                      }}
                    />
                  </div>
                )}

                {meta && audioTracks.length > 1 && (
                  <div style={styles.trackField}>
                    <label style={styles.trackLabel}>Audio</label>
                    <TrackDropdown
                      value={selectedAudio != null ? String(selectedAudio) : ""}
                      options={audioTracks.map((t) => ({ value: String(t.id), label: t.title }))}
                      onChange={(v) => {
                        const id = Number(v);
                        const audio = audioTracks.find((t) => t.id === id) ?? null;
                        setSelectedAudio(id);
                        // Remembered by language, so the next episode comes up
                        // on the same one — and for this title, over Settings.
                        saveAudioPref(audio);
                        rememberTitleTracks(meta ?? item, { audio });
                        // Subtitles only for foreign audio follow the audio:
                        // on for the Japanese track, off for the English one.
                        // Not once subtitles have been picked for this title.
                        if (subtitlesOnlyForForeignAudio() && !titleTrackPrefs(meta ?? item).subtitle) {
                          setSelectedSubtitle(startingSubtitle(subtitleTracks, loadSubtitlePref(), audio)?.id ?? null);
                        }
                      }}
                    />
                  </div>
                )}

                {meta && subtitleTracks.length > 0 && (
                  <div style={styles.trackField}>
                    <label style={styles.trackLabel}>Subtitles</label>
                    <TrackDropdown
                      value={selectedSubtitle != null ? String(selectedSubtitle) : ""}
                      options={[
                        { value: "", label: "None" },
                        ...subtitleTracks.map((t) => ({ value: String(t.id), label: t.title })),
                      ]}
                      onChange={(v) => {
                        const id = v === "" ? null : Number(v);
                        setSelectedSubtitle(id);
                        // Remember it so the next episode starts with the same
                        // kind of track already selected — and this title
                        // starts on it next time, whatever Settings say.
                        const subtitle = subtitleTracks.find((t) => t.id === id) ?? null;
                        saveSubtitlePref(subtitle, audioTracks.find((t) => t.id === selectedAudio));
                        rememberTitleTracks(meta ?? item, { subtitle });
                      }}
                    />
                  </div>
                )}
              </div>
              )}

              {error && <p style={styles.errorText}>{error}</p>}
              {/* The page still shows everything the card knew, so this is a
                  note about what's missing rather than a dead end. */}
              {metaFailed && (
                <p style={styles.errorText}>
                  Couldn't load the full details for this title, so playback isn't available.
                </p>
              )}

              {/* Progress belongs to the current user. Only the host can turn
                  their resume choice into the room's shared playback. */}
              {isHost && progressRatio != null && resumeMs != null && (
                <div style={styles.progressWrap}>
                  <div style={styles.progressTrack}>
                    <div style={{ ...styles.progressFill, width: `${progressRatio * 100}%` }} />
                  </div>
                  <span style={styles.progressLabel}>
                    {formatTimecode(progress!.durationMs - progress!.positionMs)} left
                  </span>
                </div>
              )}
              {/* Above the row rather than inside it. The row is what you can
                  press, and it lines its children up in one horizontal band —
                  so a paragraph in there is a very wide sibling, and everything
                  after it starts where the *text* ends. That is what pushed a
                  viewer's watched tick out past the end of a sentence while the
                  host's sat neatly beside Play. */}
              {!isHost && (
                <p style={styles.waitingText}>Waiting for the host to start playback...</p>
              )}
              {/* Play / Waiting */}
              <div style={{ ...styles.actions, ...(narrow ? styles.actionsNarrow : {}) }}>
                {isHost ? (
                  <>
                    {resumeMs != null ? (
                      <>
                        <button className="btn"
                          onClick={() => handlePlay(resumeMs)}
                          disabled={!meta || starting}
                          style={{ ...styles.playBtn, ...(narrow ? styles.playBtnNarrow : {}), ...(meta ? {} : styles.btnPending) }}
                        >
                          <svg width="22" height="22" viewBox="0 0 22 22" fill="none" style={{ marginRight: 8 }}>
                            <path d="M5 3.5L18 11L5 18.5V3.5Z" fill="currentColor"/>
                          </svg>
                          Resume from {formatTimecode(resumeMs)}
                        </button>
                        <button className="btn"
                          onClick={() => handlePlay()}
                          disabled={!meta || starting}
                          style={{ ...styles.startOverBtn, ...(narrow ? styles.startOverBtnNarrow : {}), ...(meta ? {} : styles.btnPending) }}
                        >
                          Start Over
                        </button>
                      </>
                    ) : (
                      <button className="btn"
                        onClick={() => handlePlay()}
                        disabled={!meta || starting}
                        style={{ ...styles.playBtn, ...(narrow ? styles.playBtnNarrow : {}), ...(meta ? {} : styles.btnPending) }}
                      >
                        <svg width="22" height="22" viewBox="0 0 22 22" fill="none" style={{ marginRight: 8 }}>
                          <path d="M5 3.5L18 11L5 18.5V3.5Z" fill="currentColor"/>
                        </svg>
                        {progress?.watched ? "Watch Again" : "Play"}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {onSuggest && (
                      <button className="btn"
                        onClick={() => {
                          onSuggest({
                            ratingKey: item.ratingKey,
                            title: item.title,
                            type: item.type,
                            thumb: item.thumb,
                            year: item.year,
                            showTitle: item.showTitle,
                            parentTitle: item.parentTitle,
                            parentIndex: item.parentIndex,
                            index: item.index,
                          });
                          setSuggested(true);
                          setTimeout(() => setSuggested(false), 2500);
                        }}
                        disabled={suggested}
                        style={suggested ? styles.suggestBtnSent : styles.suggestBtn}
                      >
                        {suggested ? "Suggested to host \u2713" : "Suggest to Host"}
                      </button>
                    )}
                  </>
                )}
                <PlexMediaActions
                  item={item}
                  progress={progress}
                  onProgressChange={setProgress}
                  inline
                  labelled
                />
              </div>
              </div>
            </div>
          </div>
        </div>

        {/* Cast & Crew sits ahead of the collection rows — it's about this title,
            where those are about what to watch next. Shares the shelves' wrapper
            so every row on the page lines up on the same left edge. */}
        <div style={shelfStyles.wrap}>
          <CastRow
            cast={meta?.cast}
            directors={meta?.directors}
            onSelectPerson={onSelectPerson}
            loading={!meta && !metaFailed}
          />
        </div>

        {/* Collections then "More Like This" — same rows as the Home tab,
            rendered outside the narrow detail column so they span the page.
            Movies only: episodes belong to a show, not a collection, and TMDB
            has no per-episode recommendations. */}
        {item.type === "movie" && onSelect && (
          <RelatedRows
            ratingKey={item.ratingKey}
            recommendationsTitle="More Like This"
            onSelect={onSelect}
          />
        )}
        </>
      </div>
    </div>
  );
}

/** An episode's block has room for this much of each picker, however little else is in it. */
const PICKER_LEAST_W = 270;

const styles: Record<string, React.CSSProperties> = {
  page: {
    position: "relative",
    minHeight: "100vh",
    background: "#0d0d0d",
    overflow: "hidden",
    // Up under the banners above the page and back down by the same amount
    // (App's observeTopBanners), so the backdrop runs behind a suggestion
    // rather than starting below it, and nothing else on the page moves.
    marginTop: "calc(-1 * var(--top-banners-h, 0px))",
    paddingTop: "var(--top-banners-h, 0px)",
  },
  // The two halves of the reveal. `prerender` keeps the real page mounted and
  // laid out at full width — so its images load and the shelves measure — while
  // painting nothing. Width is explicit because an absolutely-positioned box
  // would otherwise shrink-wrap.
  prerender: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    opacity: 0,
    pointerEvents: "none" as const,
  },
  revealed: {
    opacity: 1,
    transition: "opacity 0.28s ease",
  },
  // Height reservations for the parts that can't be drawn from the clicked card
  // (see the optimistic-render note). Each holds exactly the space its content
  // will take, so filling in never nudges what sits below it.
  /**
   * Reserved height for the genres, the 20px that follows them included.
   *
   * It used to reserve the pills alone, and the difference was not neutral. A
   * row of pills is 27px inside a 34px reservation, and those 7px of slack
   * swallowed the row's own 20px bottom margin whole — so the genres sat 7px
   * off the ratings while every other gap in the column was 20px or more.
   * flow-root holds the margin inside the reservation, where no amount of
   * slack can eat it, and 47px is what the block occupies once it lands, so
   * nothing moves when it does.
   *
   * The cost is that a title with no genres holds the gap open as well as the
   * pills. That is the space the page takes when they exist, which is the
   * point of reserving it.
   */
  genresSlot: {
    minHeight: "47px",
    display: "flow-root",
  },
  /**
   * No such treatment needed: RatingsRow pins its own row to 26px, so the
   * reservation and the content are the same height and there is no slack for
   * the margin to disappear into. Left alone rather than made to match — a
   * title with no scores would otherwise hold 46px of nothing.
   */
  ratingsSlot: {
    minHeight: "26px",
  },
  trackSlot: {
    minHeight: "62px",
  },
  // A control that exists but can't act yet, because it needs the stream list.
  // Dimmed rather than hidden so the button doesn't pop into the layout.
  btnPending: {
    opacity: 0.55,
    cursor: "default",
  },
  backdropWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    // Plus the banners it reaches up behind, so its faded bottom edge stays
    // where it was.
    height: "calc(60vh + var(--top-banners-h, 0px))",
    overflow: "hidden",
  },
  backdropImg: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    filter: "blur(20px) brightness(0.3)",
    transform: "scale(1.1)",
    transition: "opacity 0.4s ease",
  },
  backdropOverlay: {
    position: "absolute",
    inset: 0,
    background: "linear-gradient(to bottom, rgba(13,13,13,0.3) 0%, #0d0d0d 100%)",
  },
  backBtn: {
    ...QUIET_SURFACE,
    position: "relative",
    zIndex: 10,
    display: "flex",
    alignItems: "center",
    gap: "6px",
    margin: "16px 24px",
    padding: "8px 16px",
    borderRadius: "8px",
    color: "#f0f0f0",
    cursor: "pointer",
    fontSize: "14px",
    fontWeight: 500,
    fontFamily: "inherit",
    backdropFilter: "blur(12px)",
  },
  content: {
    position: "relative",
    // Above the shelves below it (shelfStyles.wrap is z-index 10). At equal
    // z-index the later element wins, so the Cast & Crew row painted over the
    // open audio/subtitle dropdown and clipped the list.
    zIndex: 20,
    maxWidth: "1100px",
    margin: "0 auto",
    padding: "0 24px 48px",
  },
  layout: {
    display: "flex",
    gap: "36px",
    alignItems: "flex-start",
  },
  // ─── Phone portrait overrides ──────────────────────────────────
  // Everything below is the same panel with the poster stacked above the text
  // instead of beside it, so the detail column gets the full screen width.
  contentNarrow: {
    padding: "0 16px 40px",
  },
  layoutNarrow: {
    flexDirection: "column",
    gap: "20px",
    alignItems: "stretch",
  },
  posterWrapNarrow: {
    // Centred and capped rather than full-bleed: a 2:3 poster at full phone
    // width is taller than the screen and buries everything below it.
    width: "min(180px, 45%)",
    alignSelf: "center",
  },
  posterWrapNarrowEpisode: {
    // Stills are 16:9, so full width costs little vertical space.
    width: "100%",
  },
  titleNarrow: {
    fontSize: "24px",
  },
  trackRowNarrow: {
    gap: "12px",
  },
  actionsNarrow: {
    flexDirection: "column",
    alignItems: "stretch",
    /**
     * The gap above the Play button, repeated below it.
     *
     * Side by side, 12px separates two things standing next to each other. In a
     * column it is the distance between the bottom edge of a full-width primary
     * and the top of whatever follows, and at that width anything under the
     * gap above reads as the two being one block — the watched control looked
     * stuck to the underside of Play rather than sitting below it.
     */
    gap: "28px",
  },
  playBtnNarrow: {
    // Stretched to the column, so a long label like "Resume from 1:01:55"
    // wraps inside the button instead of running off the screen edge. The
    // minHeight above is what lets it: a fixed one would clip the second line.
    padding: "10px 20px",
    textAlign: "center",
  },
  startOverBtnNarrow: {
    textAlign: "center",
  },
  posterWrap: {
    flexShrink: 0,
    width: "240px",
    borderRadius: "12px",
    overflow: "hidden",
    boxShadow: "0 8px 32px rgba(0,0,0,0.6)",
  },
  posterWrapEpisode: {
    // Episode stills are landscape (16:9) — a wider box than the movie/show
    // portrait poster avoids stretching or awkward cropping.
    width: "360px",
  },
  poster: {
    width: "100%",
    display: "block",
    aspectRatio: "2/3",
    objectFit: "cover",
  },
  posterEpisode: {
    aspectRatio: "16/9",
  },
  /**
   * An episode on a wide screen.
   *
   * The film layout puts everything beside the poster, and a poster is tall
   * enough to match it. An episode's still is 16:9: at 360px wide it was 200px
   * tall beside a column twice that, leaving the rest of the left side empty.
   * Here the still sits beside only the heading, which is about its height,
   * and the synopsis, tracks and buttons run beneath both. They are the film
   * page's own controls in the same order, just moved below.
   *
   * Narrower than the film layout and centred. A film's column runs the full
   * width beside its poster; an episode's heading is short and stops well
   * short of the right edge, so at full width with the controls under it at
   * the film column's 776px, everything sat left of centre with the right
   * third of the page empty. At 860px centred, the controls under the still
   * span the same width as the row above them and the page balances around
   * its middle, as a film page does.
   *
   * 860px at most, and no wider than what is in it: with a synopsis of one
   * line, a short title and a single picker, a block of 860px was centred with
   * its right third empty, and what could be seen of it sat left again (27
   * December). The pickers fill that width rather than decide it, so that a
   * track with a longer name doesn't move the page (trackRowSplit).
   *
   * A grid rather than moving markup: the info column turns `display:
   * contents`, so its two halves (headSplit and bodySplit) become cells here.
   */
  layoutEpisode: {
    display: "grid",
    width: "fit-content",
    maxWidth: "min(860px, 100%)",
    margin: "0 auto",
    // The still's share is of the page: one of a width that follows its content can't be told.
    gridTemplateColumns: "min(440px, calc(52vw - 30px)) minmax(0, auto)",
    gridTemplateAreas: '"still head" "body body"',
    // Rows then columns. One shorthand, as the flex layout it replaces uses:
    // mixing gap with rowGap/columnGap across a re-render makes React warn.
    gap: "28px 36px",
    alignItems: "center",
  },
  posterWrapSplit: {
    gridArea: "still",
    width: "100%",
  },
  infoSplit: {
    display: "contents",
  },
  headSplit: {
    gridArea: "head",
    minWidth: 0,
    // The heading's last row (the date, or the ratings under it) carries a
    // 20px bottom margin for whatever follows it in a single column. Here
    // nothing follows, so that space would sit inside the cell and centre the
    // heading 10px high against the still.
    marginBottom: "-20px",
  },
  bodySplit: {
    gridArea: "body",
    alignSelf: "start",
    minWidth: 0,
  },
  info: {
    flex: 1,
    minWidth: 0,
    paddingTop: "8px",
  },
  // Strips the native button chrome so an inline text button inherits the
  // surrounding typography. Spread it BEFORE the text style so font/color win.
  buttonReset: {
    background: "transparent",
    border: "none",
    padding: 0,
    margin: 0,
    fontFamily: "inherit",
    cursor: "pointer",
    display: "inline",
  },
  episodeShowTitle: {
    fontSize: "15px",
    fontWeight: 600,
    color: "#ccc",
    marginBottom: "4px",
    // Block so it sits on its own line like the original <div>.
    display: "block",
    textAlign: "left",
  },
  episodeLabel: {
    fontSize: "13px",
    fontWeight: 600,
    color: "#e5a00d",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    marginBottom: "6px",
  },
  // The clickable "Season N" inside episodeLabel — inherits the gold uppercase
  // run so only the interactivity (cursor/underline) sets it apart.
  episodeLabelLink: {
    fontSize: "inherit",
    fontWeight: "inherit",
    color: "inherit",
    textTransform: "inherit",
    letterSpacing: "inherit",
  },
  title: {
    fontSize: "32px",
    fontWeight: 700,
    lineHeight: 1.15,
    letterSpacing: "-0.02em",
    color: "#f0f0f0",
    marginBottom: "12px",
  },
  metaRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    // Matches the 20px between the genres, the ratings and the synopsis below.
    marginBottom: "20px",
  },
  metaItem: {
    fontSize: "15px",
    color: "#888",
    fontWeight: 500,
  },
  metaDot: {
    color: "#555",
    fontSize: "15px",
  },
  // Gold pill that sets a special edition apart from the plain year/runtime text
  // beside it, so an Extended/Director's/IMAX cut is obvious at a glance.
  editionBadge: {
    padding: "2px 10px",
    borderRadius: "6px",
    background: "rgba(229,160,13,0.15)",
    border: "1px solid rgba(229,160,13,0.3)",
    color: "#e5a00d",
    fontSize: "12px",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.03em",
  },
  ratings: {
    marginBottom: "20px",
  },
  genres: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    marginBottom: "20px",
  },
  genrePill: {
    padding: "4px 12px",
    borderRadius: "20px",
    background: "rgba(255,255,255,0.07)",
    border: "1px solid rgba(255,255,255,0.08)",
    color: "#aaa",
    fontSize: "13px",
    fontWeight: 500,
  },
  summary: {
    fontSize: "15px",
    lineHeight: 1.6,
    color: "#999",
    marginBottom: "28px",
    display: "-webkit-box",
    WebkitLineClamp: 4,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  /**
   * The Version, Audio and Subtitles pickers, side by side.
   *
   * Never fewer than two columns. Only the pickers with a choice to make are
   * shown, and as flex items sharing the row a lone Subtitles stretched across
   * the whole column, a bar far wider than anything it could hold. A lone one
   * now takes half the row, the width it has beside a second. A phone in
   * portrait stacks them in one column instead (see trackRowNarrow), and the
   * column count is set where the row is drawn, from trackPickers.
   */
  trackRow: {
    display: "grid",
    gap: "16px",
    marginBottom: "20px",
  },
  trackRowSplit: {
    width: 0,
    minWidth: "100%",
  },
  trackField: {
    minWidth: 0,
  },
  trackLabel: {
    display: "block",
    fontSize: "13px",
    fontWeight: 600,
    color: "#888",
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    marginBottom: "6px",
  },
  actions: {
    marginTop: "28px",
    display: "flex",
    // Row gap matched to the marginTop above, so wrapping to a second line
    // leaves the same air under the primary button as there is over it. The
    // column gap is what separates buttons standing side by side.
    gap: "28px 12px",
    alignItems: "center",
    flexWrap: "wrap",
  },
  /**
   * Everything that stands in a detail page's action row is a pill, and every
   * pill in that row is the same height.
   *
   * The second half is not decoration. A 999px radius resolves to half the
   * button's height, so where a 12px corner looked identical on a 44px control
   * and a 50px one, a pill does not: three heights side by side become three
   * different silhouettes. The watchlist and watched controls were already
   * 44px, so that is the height the rest come to.
   *
   * minHeight rather than height, because a long label — "Resume from 1:01:55"
   * on a phone, where the row becomes a full-width column — wraps inside the
   * button, and a fixed height would cut it off.
   */
  playBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "44px",
    padding: "10px 32px",
    borderRadius: "999px",
    border: "none",
    background: "#e5a00d",
    color: "#000",
    fontSize: "16px",
    fontWeight: 700,
    fontFamily: "inherit",
    cursor: "pointer",
    transition: "transform 0.15s ease, box-shadow 0.15s ease",
    boxShadow: "0 4px 20px rgba(229,160,13,0.3)",
  },
  waitingText: {
    color: "#888",
    fontSize: "15px",
    fontStyle: "italic",
    // Its own line above the actions row, with the same gap the row's own
    // margin gives — see the note where it is rendered.
    marginTop: "28px",
    marginBottom: "-16px",
  },
  suggestBtn: {
    display: "inline-flex",
    alignItems: "center",
    minHeight: "44px",
    padding: "10px 22px",
    borderRadius: "999px",
    border: "1px solid rgba(229,160,13,0.4)",
    background: "rgba(229,160,13,0.1)",
    color: "#e5a00d",
    fontSize: "14px",
    fontWeight: 600,
    fontFamily: "inherit",
    cursor: "pointer",
    transition: "background 0.15s ease",
  },
  suggestBtnSent: {
    display: "inline-flex",
    alignItems: "center",
    minHeight: "44px",
    padding: "10px 22px",
    borderRadius: "999px",
    border: "1px solid rgba(46,160,67,0.4)",
    background: "rgba(46,160,67,0.12)",
    color: "#4caf50",
    fontSize: "14px",
    fontWeight: 600,
    fontFamily: "inherit",
    cursor: "default",
  },
  startOverBtn: {
    // Beside Play — see GHOST_SURFACE.
    ...GHOST_SURFACE,
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    minHeight: "44px", padding: "10px 24px", borderRadius: "999px",
    color: "#ccc", fontSize: "15px", fontWeight: 600,
    cursor: "pointer", fontFamily: "inherit",
  },
  progressWrap: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    marginTop: "24px",
    maxWidth: "420px",
  },
  progressTrack: {
    flex: 1,
    height: "5px",
    borderRadius: "3px",
    background: "rgba(255,255,255,0.12)",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    background: "#e5a00d",
    borderRadius: "3px",
  },
  progressLabel: {
    color: "#888",
    fontSize: "13px",
    fontWeight: 500,
    whiteSpace: "nowrap" as const,
  },
  errorText: {
    color: "#e74c3c",
    fontSize: "14px",
    marginBottom: "8px",
  },
};
