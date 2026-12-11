import { useState, useEffect, useCallback } from "react";
import { useMediaQuery, NARROW_QUERY } from "../lib/useMediaQuery";
import {
  fetchMeta, fetchChildren, fetchSeerrTv, fetchShowNextUp, historyEntryToItem, posterThumbUrl,
  backdropThumbUrl, invalidateMeta, versionOf,
  type Credit, type HistoryEntry, type PlexItem, type PlexMeta, type SeerrSeason,
} from "../lib/api";
import { selectStreams } from "../lib/selectStreams";
import {
  loadAudioPref, loadSubtitlePref, matchAudioTrack, matchVersion, plexAudioChoice, startingSubtitle, titleTrackPrefs,
  titleVersionPref, saveAudioPref, saveSubtitlePref,
} from "../lib/trackPrefs";
import { formatTimecode } from "../lib/format";
import { useRevealTimeout } from "../lib/useRevealTimeout";
import { MovieCard } from "./MovieCard";
import { RatingsRow } from "./RatingsRow";
import { RelatedRows } from "./RelatedRows";
import { CastRow } from "./CastRow";
import { shelfStyles } from "./PosterShelf";
import { SeasonRequestGrid } from "./SeasonRequestGrid";
import { DetailLoading } from "./DetailLoading";
import { PlexMediaActions } from "./PlexMediaActions";
import { QUIET_SURFACE } from "../lib/surface";
import { readSubtitlesAhead } from "../lib/subtitleReadAhead";
import { prefetchPreviewStart } from "../lib/previewPrefetch";

interface ShowDetailProps {
  item: PlexItem;
  onSelectSeason: (season: PlexItem, show: PlexItem) => void;
  /**
   * Start the episode the play button points at.
   *
   * Same shape as the movie page's, because it is the same act: this is the
   * room's opening stream, and the tracks named here are what a viewer has to
   * match to join it rather than start a second one.
   */
  onPlay?: (
    item: PlexItem,
    subtitles: boolean,
    resumePosition?: number,
    mediaIndex?: number,
    audioStreamId?: number,
    subtitleStreamId?: number,
  ) => void;
  /**
   * Open an episode's detail view.
   *
   * Where the play button goes for anyone who cannot start playback — there is
   * nothing for them to press here, but the episode's own page has the suggest
   * control and the rest of its detail.
   */
  onSelectEpisode?: (episode: PlexItem) => void;
  /** Whether this client can start playback. Viewers get onSelectEpisode. */
  canPlay?: boolean;
  /** Open another show's detail page — used by the "also in this collection"
   *  rows. Omit to hide those rows. */
  onSelect?: (item: PlexItem) => void;
  /** Open a cast/crew member's page. Omit to render the row unclickable. */
  onSelectPerson?: (person: Credit) => void;
  onBack: () => void;
}

/**
 * Hard cap on the wait.
 *
 * The gate below reveals as soon as the page's header is in — poster, metadata
 * and ratings — and gives up waiting after a second regardless. A cached page
 * satisfies it within a frame or two and never shows the spinner at all.
 */
const REVEAL_TIMEOUT_MS = 1000;

/**
 * The episode the play button starts, on the button: "S1 · E3", short enough
 * to sit on the one line of a pill the size of the buttons beside it. Its
 * title and the time left were a second line that made the button twice the
 * height of its row (Dorohedoro, December); they are in its tooltip instead.
 * Episodes Plex hasn't numbered (extras, some specials) show nothing here.
 */
function episodeCode(parentIndex: number | null | undefined, index: number | null | undefined): string | null {
  return parentIndex != null && index != null ? `S${parentIndex} · E${index}` : null;
}

/** All of it, for the button's tooltip and screen readers: "Season 1, Episode 3 — Title · 12:04 left". */
function episodeTip(
  parentIndex: number | null | undefined,
  index: number | null | undefined,
  title: string,
  remainingMs?: number,
): string {
  const head = parentIndex != null && index != null
    ? `Season ${parentIndex}, Episode ${index} — ${title}`
    : title;
  return remainingMs != null && remainingMs > 0
    ? `${head} · ${formatTimecode(remainingMs)} left`
    : head;
}

export function ShowDetail({
  item, onSelectSeason, onPlay, onSelectEpisode, canPlay = false,
  onSelect, onSelectPerson, onBack,
}: ShowDetailProps) {
  const [meta, setMeta] = useState<PlexMeta | null>(null);
  const [seasons, setSeasons] = useState<PlexItem[]>([]);
  const [loading, setLoading] = useState(true);
  // Seasons the library is missing, per Seerr (posters from TMDB).
  const [missingSeasons, setMissingSeasons] = useState<SeerrSeason[]>([]);
  const [missingLoading, setMissingLoading] = useState(false);
  const [missingError, setMissingError] = useState<string | null>(null);
  const [metaRetry, setMetaRetry] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);
  // The backdrop is the one part that can't come from the clicked card, so it
  // fades in on load rather than appearing hard.
  const [backdropLoaded, setBackdropLoaded] = useState(false);
  // Reveal gate — see `pageReady`.
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [ratingsReady, setRatingsReady] = useState(false);
  // Where this viewer left the show: the episode in progress, or the one after
  // the last they finished. Null when never started or watched to the end.
  const [nextUp, setNextUp] = useState<HistoryEntry | null>(null);
  // Null means both "still asking" and "nothing to resume", so the first
  // episode is only looked up once the lookup has actually answered.
  const [nextUpLoaded, setNextUpLoaded] = useState(false);
  // The show's opening episode, for when there's nothing to resume.
  const [firstEpisode, setFirstEpisode] = useState<PlexItem | null>(null);
  // Whether that lookup has been attempted. Separate from its result for the
  // same reason as nextUpLoaded: an empty answer and an unasked question look
  // identical from here, and the button below has to tell them apart.
  const [firstEpisodeTried, setFirstEpisodeTried] = useState(false);
  // A press that is resolving the episode's own metadata before it can start.
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // Phone portrait: the poster and the detail column can't sit side by side.
  // The poster is a fixed 240px, so on a 390px screen the text beside it got
  // roughly 90px — the title broke a word per line, the genre pills stacked one
  // to a row, and "3 Seasons" wrapped. Same treatment as MovieDetail: the
  // poster goes above the text and the text gets the whole width.
  const narrow = useMediaQuery(NARROW_QUERY);

  useEffect(() => {
    setNextUp(null);
    setNextUpLoaded(false);
    setFirstEpisode(null);
    setFirstEpisodeTried(false);
    let cancelled = false;
    fetchShowNextUp(item.ratingKey)
      .then((res) => { if (!cancelled) setNextUp(res.nextUp); })
      // A failed lookup falls through to the same place a never-started show
      // does — offering episode one beats offering nothing.
      .catch(() => { /* the seasons grid is the real content — never block on this */ })
      .finally(() => { if (!cancelled) setNextUpLoaded(true); });
    return () => { cancelled = true; };
  }, [item.ratingKey]);

  /**
   * Nothing to resume, so start at the beginning.
   *
   * A show nobody here has played has no next-up episode, which left the page
   * with no play control at all — the only way in was to pick a season, then an
   * episode. Same for a show watched through to the end. Both get the show's
   * opening episode instead.
   *
   * Specials are skipped where there's a numbered season to prefer: Plex files
   * them as season 0 and returns them first, so "the first season" taken
   * literally would start a lot of shows on a recap or an OVA.
   */
  useEffect(() => {
    if (!nextUpLoaded || nextUp || seasons.length === 0) return;
    const byIndex = [...seasons].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const opening = byIndex.find((season) => (season.index ?? 0) >= 1) ?? byIndex[0];
    if (!opening) return;
    let cancelled = false;
    fetchChildren(opening.ratingKey)
      .then((res) => {
        if (cancelled) return;
        const episodes = [...res.items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        setFirstEpisode(episodes[0] ?? null);
      })
      .catch(() => { /* the seasons grid is still a way in */ })
      .finally(() => { if (!cancelled) setFirstEpisodeTried(true); });
    return () => { cancelled = true; };
  }, [nextUp, nextUpLoaded, seasons]);

  // Metadata and seasons are fetched independently rather than through a single
  // Promise.all. They're separate requests to Plex and the header only needs the
  // first, so waiting for both meant the title, artwork and synopsis were held
  // back by the season list — the slower of the two on a long-running show.
  useEffect(() => {
    let cancelled = false;
    setMeta(null);
    setMissingSeasons([]);
    setMissingError(null);
    fetchMeta(item.ratingKey)
      .then((m) => { if (!cancelled) setMeta(m); })
      .catch(() => {
        if (!cancelled) setMissingError("Could not load show details to check missing seasons.");
      });
    return () => { cancelled = true; };
  }, [item.ratingKey, metaRetry]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSeasons([]);
    fetchChildren(item.ratingKey)
      .then((c) => { if (!cancelled) setSeasons(c.items); })
      .catch(console.error)
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [item.ratingKey]);

  // Once meta is in, ask Seerr which seasons exist that we don't have.
  useEffect(() => {
    if (loading || !meta || meta.ratingKey !== item.ratingKey) return;
    if (meta.tmdbId == null) {
      setMissingError("Could not identify this show to check missing seasons.");
      return;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setMissingLoading(true);
    setMissingError(null);
    const owned = new Set(seasons.map((s) => s.index).filter((n) => n != null));
    const load = (retry: boolean) => fetchSeerrTv(meta.tmdbId!)
      .then((tv) => {
        if (cancelled) return;
        setMissingSeasons(tv.configured
          ? tv.seasons.filter((s) => !owned.has(s.seasonNumber) && s.status !== 5)
          : []);
        setMissingLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        if (retry) {
          retryTimer = setTimeout(() => { void load(false); }, 1000);
        } else {
          setMissingLoading(false);
          setMissingError("Could not load missing seasons. Please try again.");
        }
      });
    void load(true);
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      setMissingLoading(false);
    };
  }, [item.ratingKey, loading, meta, seasons, reloadNonce]);

  const retryMissingSeasons = () => {
    if (meta?.tmdbId == null) {
      invalidateMeta(item.ratingKey);
      setMetaRetry((n) => n + 1);
    } else {
      setReloadNonce((n) => n + 1);
    }
  };

  const backdropUrl = meta?.art ? backdropThumbUrl(meta.art) : null;
  // Same sized URL the card used — see posterThumbUrl.
  const posterSrc = meta?.thumb ?? item.thumb;
  const posterUrl = posterSrc ? posterThumbUrl(posterSrc) : null;

  // Every show lands here, single-season included — a one-season show used to
  // auto-navigate straight to its episode list, which skipped the synopsis,
  // ratings, cast and related rows this page carries.
  //
  // Optimistic render, as in MovieDetail: the card that was clicked already has
  // the title, year, poster and synopsis, so the page is drawn immediately and
  // the metadata fills in the parts it alone knows.
  const dTitle = meta?.title ?? item.title;
  const dYear = meta?.year ?? item.year;
  const dSummary = meta?.summary ?? item.summary ?? null;

  // The play button, wherever it starts from. Resuming and starting fresh are
  // the same button with a different word on it, so they're built as one.
  const startFrom: PlexItem | null = nextUp ? historyEntryToItem(nextUp) : firstEpisode;
  const startLabel = !nextUp ? "Play"
    // Mid-episode reads as resuming; a fresh episode as continuing the show.
    : nextUp.positionMs > 0 ? "Resume" : "Continue";
  const startCode = nextUp
    ? episodeCode(nextUp.parentIndex, nextUp.index)
    : firstEpisode ? episodeCode(firstEpisode.parentIndex, firstEpisode.index) : null;
  const startTip = nextUp
    ? episodeTip(nextUp.parentIndex, nextUp.index, nextUp.title,
        nextUp.positionMs > 0 && nextUp.durationMs > 0
          ? nextUp.durationMs - nextUp.positionMs
          : undefined)
    : firstEpisode
      ? episodeTip(firstEpisode.parentIndex, firstEpisode.index, firstEpisode.title)
      : null;
  /**
   * Still working out where the button starts from.
   *
   * Two requests can stand between opening the page and knowing: the next-up
   * lookup, and then — for a show nobody has started — the first season's
   * episode list. That reliably outlasts the reveal below, which waits on the
   * metadata and the season list only, so the button used to appear a moment
   * after the page did and shove the seasons grid down as it arrived.
   *
   * The reveal below waits on this, so normally the button is complete before
   * the page is on screen. When the wait times out instead, the button is
   * drawn at its full size and dimmed, and the text fills in underneath it
   * without moving the seasons grid. It goes false either when there is
   * something to play or when we know there is nothing.
   */
  // The episode the play button would start: read its subtitle ahead while the
  // host is here, as the episode page does — see MovieDetail.
  useEffect(() => {
    if (!canPlay || !startFrom) return;
    const timer = setTimeout(() => void readSubtitlesAhead(startFrom.ratingKey, "first"), 1500);
    return () => clearTimeout(timer);
  }, [canPlay, startFrom?.ratingKey]);

  // And the first of its preview frames, for everyone here — see MovieDetail.
  useEffect(() => {
    if (!startFrom) return;
    const ratingKey = startFrom.ratingKey;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchMeta(ratingKey)
        .then((episodeMeta) => {
          if (cancelled) return;
          const version = versionOf(episodeMeta);
          if (version.previewThumbs && version.partId != null) prefetchPreviewStart(version.partId);
        })
        .catch(() => {});
    }, 1500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [startFrom?.ratingKey]);

  const startPending = !startFrom
    && (!nextUpLoaded || loading || (seasons.length > 0 && !firstEpisodeTried));

  /**
   * Start the episode, on the tracks this viewer already watches on.
   *
   * The button used to open the episode's page and leave the actual play to a
   * second press there. That page exists to let you choose — audio, subtitles,
   * resume or start over — and none of those are open questions here: the
   * button already says which episode and whether it is resuming, and the
   * tracks are the ones carried forward from the last episode watched.
   *
   * The episode's own metadata still has to be fetched, because track ids are
   * per file and the saved preference is a description rather than a number —
   * matchAudioTrack is what turns "Japanese 5.1" into an id in this file. That
   * is one request, and the button says it is working while it runs.
   */
  const startPlaying = useCallback(async () => {
    if (!startFrom || !onPlay || starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const episodeMeta = await fetchMeta(startFrom.ratingKey);
      // The file picked for this show on an episode's page, 4K included.
      const mediaIndex = matchVersion(episodeMeta.versions, titleVersionPref(episodeMeta))?.mediaIndex;
      const version = versionOf(episodeMeta, mediaIndex);
      // The same two rules the movie page's pickers open on, so pressing Play
      // here and pressing it there land on the same tracks. Audio always
      // resolves to something; subtitles resolve to nothing when the remembered
      // kind is absent, which is the "off" this app defaults to.
      const audioTracks = version.audioTracks ?? [];
      // What was picked for this show comes first, whatever Settings say.
      const own = titleTrackPrefs(episodeMeta);
      const audio =
        matchAudioTrack(audioTracks, own.audio ?? loadAudioPref())
        ?? plexAudioChoice(audioTracks);
      const subtitle = startingSubtitle(version.subtitleTracks ?? [], own.subtitle ?? loadSubtitlePref(), audio);

      // What you pressed play on is what you want to keep watching — the same
      // reasoning as the movie page, which records the pair on play rather than
      // only on a change to a picker.
      saveAudioPref(audio);
      // Only a match is worth writing down. There is no subtitle picker on this
      // page, so someone who pressed Play never said "off" — recording it
      // because this one episode lacks their language would throw the
      // preference away for every episode after it. The movie page can write
      // the null safely; it had a picker showing None when they pressed it.
      if (subtitle) saveSubtitlePref(subtitle);

      let audioId = audio?.id ?? 0;
      let subtitleId = subtitle?.id ?? 0;
      if (version.partId != null && audio) {
        // The same tracks in the file as it is now, if it was replaced since
        // the episode's details were cached.
        const set = await selectStreams(startFrom.ratingKey, version, {
          audioStreamID: audio.id,
          subtitleStreamID: subtitleId,
        });
        audioId = set.audio(audio.id) ?? 0;
        subtitleId = set.subtitle(subtitleId);
        // The cached meta now reports stale selected-track flags — drop it.
        invalidateMeta(startFrom.ratingKey);
      }

      onPlay(
        startFrom,
        subtitleId !== 0,
        // The player works in seconds; history stores milliseconds. Only a
        // genuine part-watch resumes — the button says "Play" otherwise.
        nextUp && nextUp.positionMs > 0 ? nextUp.positionMs / 1000 : undefined,
        mediaIndex,
        audioId,
        subtitleId,
      );
    } catch (err) {
      console.error("Failed to start episode:", err);
      setStartError("Couldn't start this episode. Open it from the season instead.");
      setStarting(false);
    }
  }, [startFrom, onPlay, starting, nextUp]);

  // Header, season list and the play button — see MovieDetail for why the cast
  // and the collection rows are left to fill in on their own.
  //
  // The button is in here because it changes width as well as height when it
  // lands: on a wide screen the watchlist and watched controls sit to its
  // right, and "Play" grew into "Play / Season 1 · Episode 1 — The Seinfeld
  // Chronicles" and pushed them a couple of hundred pixels across.
  const revealTimedOut = useRevealTimeout(item.ratingKey, REVEAL_TIMEOUT_MS);
  const pageReady =
    (meta != null && !loading && (posterLoaded || !posterUrl) && ratingsReady && !startPending) ||
    revealTimedOut;

  return (
    <div style={styles.page}>
      {!pageReady && <DetailLoading />}
      {/* Kept mounted behind the placeholder — see MovieDetail. */}
      <div style={pageReady ? styles.revealed : styles.prerender} aria-hidden={!pageReady}>
      {/* Backdrop — the one part not available from the clicked card. */}
      {backdropUrl && (
        <div style={styles.backdropWrap}>
          <img
            src={backdropUrl}
            alt=""
            style={{ ...styles.backdropImg, opacity: backdropLoaded ? 1 : 0 }}
            // See MovieDetail.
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
          <div style={{ ...styles.layout, ...(narrow ? styles.layoutNarrow : {}) }}>
            {posterUrl && (
              <div style={{ ...styles.posterWrap, ...(narrow ? styles.posterWrapNarrow : {}) }}>
                <img
                  src={posterUrl}
                  alt={dTitle}
                  style={styles.poster}
                  onLoad={() => setPosterLoaded(true)}
                  onError={() => setPosterLoaded(true)}
                  // A poster served from the browser cache can finish decoding
                  // before onLoad is attached, in which case the event never
                  // arrives and the gate would wait for nothing.
                  ref={(el) => { if (el?.complete) setPosterLoaded(true); }}
                />
              </div>
            )}

            <div style={styles.info}>
              <h1 style={{ ...styles.title, ...(narrow ? styles.titleNarrow : {}) }}>{dTitle}</h1>

              <div style={styles.metaRow}>
                {dYear && <span style={styles.metaItem}>{dYear}</span>}
                {item.childCount != null && (
                  <>
                    {dYear && <span style={styles.metaDot}>&middot;</span>}
                    <span style={styles.metaItem}>
                      {item.childCount} {item.childCount === 1 ? "Season" : "Seasons"}
                    </span>
                  </>
                )}
              </div>

              {/* Genres and ratings need the metadata, so both reserve their
                  height to keep the synopsis from jumping when they land. */}
              <div style={styles.genresSlot}>
                {meta && meta.genres.length > 0 && (
                  <div style={styles.genres}>
                    {meta.genres.map((g) => (
                      <span key={g} style={styles.genrePill}>{g}</span>
                    ))}
                  </div>
                )}
              </div>

              {/* External ratings for the show as a whole (not per-season). */}
              <div style={styles.ratingsSlot}>
                {meta && (
                  <RatingsRow
                    ratings={meta.ratings}
                    style={styles.ratings}
                    onReady={() => setRatingsReady(true)}
                  />
                )}
              </div>

              {dSummary && (
                <p style={styles.summary}>{dSummary}</p>
              )}

              {/* Pick up where this viewer left off, or start the show from
                  episode one. Opens the episode's detail view rather than
                  playing outright, so the audio/subtitle choice and the
                  Resume/Start Over decision still happen there — the same route
                  every other play in the app takes. */}
              <div style={styles.titleActions}>
                {(startFrom || startPending) && (canPlay ? onPlay : onSelectEpisode) && (
                  <button className="btn"
                    onClick={
                      !startFrom ? undefined
                        : canPlay && onPlay ? () => void startPlaying()
                          : onSelectEpisode ? () => onSelectEpisode(startFrom)
                            : undefined
                    }
                    disabled={!startFrom || starting}
                    title={startTip ?? undefined}
                    aria-label={startTip ? `${startLabel}: ${startTip}` : startLabel}
                    style={{
                      ...styles.resumeBtn,
                      ...(startFrom && !starting ? {} : styles.resumeBtnPending),
                    }}
                  >
                    <svg width="16" height="16" viewBox="0 0 22 22" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
                      <path d="M5 3.5L18 11L5 18.5V3.5Z" fill="currentColor"/>
                    </svg>
                    <span style={styles.resumeText}>
                      {startLabel}
                      {startCode && <span style={styles.resumeCode}>{startCode}</span>}
                    </span>
                  </button>
                )}
                <PlexMediaActions item={item} inline labelled />
              </div>
              {startError && <p style={styles.startError}>{startError}</p>}
            </div>
          </div>

          {/* Seasons grid — owned (playable) cards plus the seasons we don't
              have yet, rendered as selectable request cards with TMDB posters.
              The missing ones simply join the grid when Seerr answers: the
              lookup starts only once the page is up, and now that a cached page
              is up at once, a "loading" line sat under every show for as long
              as Seerr took. */}
          {missingError && (
            <p role="alert">
              {missingError}{" "}
              <button className="btn" onClick={retryMissingSeasons}>Retry</button>
            </p>
          )}
          {seasons.length === 0 && missingSeasons.length === 0 && !loading && !missingLoading && !missingError ? (
            <div style={{
              display: "flex", flexDirection: "column" as const, alignItems: "center",
              padding: "48px 24px", gap: "12px",
            }}>
              <p style={{ color: "#666", fontSize: "14px" }}>No seasons available</p>
            </div>
          ) : (
            <div style={styles.seasonsSection}>
              <SeasonRequestGrid
                tmdbId={meta?.tmdbId ?? null}
                seasons={missingSeasons}
                onRequested={() => setReloadNonce((n) => n + 1)}
              >
                {seasons.map((season) => (
                  <MovieCard
                    key={season.ratingKey}
                    item={season}
                    onClick={(s) => onSelectSeason(s, item)}
                  />
                ))}
              </SeasonRequestGrid>
            </div>
          )}
        </div>

        {/* Cast & Crew before the collection rows — see MovieDetail. */}
        <div style={shelfStyles.wrap}>
          <CastRow
            cast={meta?.cast}
            directors={meta?.directors}
            onSelectPerson={onSelectPerson}
            loading={!meta}
          />
        </div>

        {/* Collections then "More Like This" — same rows as the Home tab,
            rendered outside the narrow detail column so they span the page. */}
        {onSelect && (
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

const styles: Record<string, React.CSSProperties> = {
  page: {
    position: "relative",
    minHeight: "100vh",
    background: "#0d0d0d",
    overflow: "hidden",
    // Tucks under the banners above it — see MovieDetail.
    marginTop: "calc(-1 * var(--top-banners-h, 0px))",
    paddingTop: "var(--top-banners-h, 0px)",
  },
  // Reveal gate — see MovieDetail for both halves.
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
  // Height reservations for the parts that need the metadata — see MovieDetail
  // for why the genres reserve their trailing gap and the ratings don't.
  genresSlot: {
    minHeight: "47px",
    display: "flow-root",
  },
  ratingsSlot: {
    minHeight: "26px",
  },
  backdropWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    // See MovieDetail.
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
  // The same panel with the poster stacked above the text instead of beside it,
  // matching MovieDetail so a show and a film read identically on a phone.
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
    // width is taller than the screen and buries the seasons below it.
    width: "min(180px, 45%)",
    alignSelf: "center",
  },
  titleNarrow: {
    fontSize: "24px",
  },
  posterWrap: {
    flexShrink: 0,
    width: "240px",
    borderRadius: "12px",
    overflow: "hidden",
    boxShadow: "0 8px 32px rgba(0,0,0,0.6)",
  },
  poster: {
    width: "100%",
    display: "block",
    aspectRatio: "2/3",
    objectFit: "cover",
  },
  info: {
    flex: 1,
    minWidth: 0,
    paddingTop: "8px",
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
    // The same 20px that separates the genres, the ratings and the synopsis
    // below it. At 16px this one line sat measurably tighter than every other
    // gap in the column.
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
  resumeBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "9px",
    // One line, the height of the pills beside it (PlexMediaActions'
    // labelledButton), and no wider than a short label needs: it used to be
    // two lines with the episode's title and time left, twice their height
    // and as wide as the column on a phone.
    height: "44px",
    padding: "0 22px 0 18px",
    maxWidth: "min(100%, 240px)",
    minWidth: 0,
    flex: "0 1 auto",
    borderRadius: "999px",
    border: "none",
    background: "#e5a00d",
    color: "#000",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "15px",
    fontWeight: 700,
    whiteSpace: "nowrap" as const,
    transition: "background 0.15s ease",
    boxShadow: "0 2px 10px rgba(229,160,13,0.22)",
  },
  /**
   * The action block's own spacing, matched to the gap above it.
   *
   * The play button and the watchlist and watched pills are one height now,
   * so on a narrow screen, where they wrap, the rows are one group of buttons
   * 10px apart every way. (The 28px row gap was for the old two-line button,
   * which took the whole width with the pills wrapped under it.)
   */
  startError: {
    color: "#d47777",
    fontSize: "13px",
    lineHeight: 1.4,
    marginTop: "12px",
  },
  /** The button at its final size, before it knows what it plays — and while a
   *  press is fetching the episode's tracks. Dimmed the same way MovieDetail
   *  dims Play while it waits on the stream list. */
  resumeBtnPending: {
    opacity: 0.55,
    cursor: "default",
    boxShadow: "none",
  },
  titleActions: {
    display: "flex", alignItems: "center", flexWrap: "wrap", gap: "10px",
  },
  resumeText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap" as const,
    lineHeight: 1.2,
  },
  /** The episode, after the word: lighter, so the word leads. */
  resumeCode: { marginLeft: "8px", fontWeight: 600, opacity: 0.7, fontVariantNumeric: "tabular-nums" },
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
  seasonsSection: {
    marginTop: "40px",
  },
};
