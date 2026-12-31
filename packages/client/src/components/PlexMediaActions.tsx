import { useEffect, useRef, useState } from "react";
import {
  fetchPlexAccountStatus,
  fetchPlexItemWatchedState,
  fetchPlexWatchlistState,
  setPlexItemWatched,
  setPlexWatchlistState,
  type HistoryEntry,
  type PlexItem,
} from "../lib/api";
import { GHOST_SURFACE } from "../lib/surface";

interface PlexMediaActionsProps {
  item: PlexItem;
  progress?: HistoryEntry | null;
  onProgressChange?: (progress: HistoryEntry | null) => void;
  watched?: boolean;
  onWatchedChange?: (watched: boolean) => void;
  /** Watched, removed or resumed in Plex since: what the page shows of it is out of date. */
  onChangedInPlex?: () => void;
  /** Sit alongside the page's primary Play/Resume/Request action. */
  inline?: boolean;
  /**
   * Show these controls as named buttons rather than bare glyphs.
   *
   * Every detail page passes this. A bookmark outline and a circle-check say
   * nothing on their own — the circle-check in particular is read as a status
   * ("watched") about as often as an action ("mark watched"), and neither
   * glyph tells you which of the two it is until you hover for the tooltip.
   *
   * Both controls take the label together, or neither does: one named button
   * beside one bare glyph reads as a button and a loose mark rather than as a
   * pair.
   *
   * Left off only where the glyph is lining up with something rather than
   * standing on its own — the season page, where it sits at the same right
   * edge as the watched tick on every episode row beneath it.
   */
  labelled?: boolean;
}

/** Personal media actions. These never participate in room playback. */
export function PlexMediaActions({
  item, progress, onProgressChange, watched, onWatchedChange, onChangedInPlex, inline = false,
  labelled = false,
}: PlexMediaActionsProps) {
  const [linked, setLinked] = useState<boolean | null>(null);
  const [watchlisted, setWatchlisted] = useState(false);
  const [watchlistBusy, setWatchlistBusy] = useState(false);
  const [watchedBusy, setWatchedBusy] = useState(false);
  const [watchedState, setWatchedState] = useState(watched ?? progress?.watched ?? false);
  const [error, setError] = useState<string | null>(null);
  // Plex keeps the list by its own id for a title: one known only from TMDB
  // ("More Like This", a person's films) has none to add it under.
  const supportsWatchlist = (item.type === "movie" || item.type === "show")
    && (item.inLibrary !== false || !!item.guid?.startsWith("plex://"));
  const supportsWatched = item.inLibrary !== false
    && (item.type === "movie" || item.type === "episode" || item.type === "season" || item.type === "show");
  /**
   * What the control does, named by what it applies to.
   *
   * One pattern across all three scopes rather than three phrasings: the older
   * strings spelled out "all episodes in this show", which repeats the page you
   * are already on, and dropped the "as" from the unwatched half so the two
   * directions did not read as a pair. This is the tooltip and the accessible
   * name; see watchedLabel for the shorter text the button itself carries.
   */
  const watchedScope = item.type === "season" ? "season "
    : item.type === "show" ? "show " : "";
  const watchedAction = watchedState
    ? `Mark ${watchedScope}as unwatched`
    : `Mark ${watchedScope}as watched`;
  const watchlistAction = watchlisted ? "Remove from Watchlist" : "Add to Watchlist";
  /**
   * Shorter text for the buttons themselves — the tooltip and the accessible
   * name above keep the full phrasing.
   *
   * The two have to share one line. Spelled out, "Add to Watchlist" beside
   * "Mark show as watched" measures 469px against the 358px a 390px phone
   * gives them, so they wrapped onto separate rows. These fit on one down to
   * a 360px screen in every state (322px of 328px), at the same pill size.
   *
   * The watchlist button drops its verb rather than its noun: it is the one
   * whose glyph already carries the state, filling in and turning amber once
   * the title is on the list.
   *
   * The same words at every width, rather than the long form where there is
   * room for it. A desktop row would otherwise resize as you pressed it —
   * "Add to Watchlist" is 42px narrower than "Remove from Watchlist", enough
   * to shift whatever sits to the right of it on every toggle.
   */
  const watchlistLabel = "Watchlist";
  const watchedLabel = watchedState ? "Mark unwatched" : "Mark watched";

  useEffect(() => {
    if (watched != null) setWatchedState(watched);
    else if (progress?.watched != null) setWatchedState(progress.watched);
  }, [progress?.watched, watched]);

  const changedInPlexRef = useRef<(progress: HistoryEntry | null) => void>(() => {});
  changedInPlexRef.current = (now) => { onProgressChange?.(now); onChangedInPlex?.(); };
  useEffect(() => {
    let cancelled = false;
    if (!supportsWatched) return;
    fetchPlexItemWatchedState(item.ratingKey)
      .then((state) => {
        if (cancelled) return;
        setWatchedState(state.watched);
        if (state.changed) changedInPlexRef.current(state.progress ?? null);
      })
      .catch(() => {
        // Keep the local state already supplied by the page.
      });
    return () => { cancelled = true; };
  }, [item.ratingKey, supportsWatched]);

  useEffect(() => {
    let cancelled = false;
    fetchPlexAccountStatus()
      .then(async (status) => {
        if (cancelled) return;
        setLinked(status.linked);
        if (!status.linked || !supportsWatchlist) return;
        try {
          const state = await fetchPlexWatchlistState(item);
          if (!cancelled) setWatchlisted(state.watchlisted);
        } catch {
          // The action can still be attempted; don't hide every other control
          // because Plex couldn't answer the initial watchlist lookup.
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [item.guid, item.inLibrary, item.ratingKey, supportsWatchlist]);

  if (!supportsWatched && !(linked && supportsWatchlist)) return null;

  const toggleWatchlist = async () => {
    if (watchlistBusy) return;
    const next = !watchlisted;
    setWatchlistBusy(true);
    setError(null);
    try {
      await setPlexWatchlistState(item, next);
      setWatchlisted(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update Plex Watchlist");
    } finally {
      setWatchlistBusy(false);
    }
  };

  const toggleWatched = async () => {
    if (watchedBusy) return;
    const next = !watchedState;
    setWatchedBusy(true);
    setError(null);
    try {
      const result = await setPlexItemWatched(item.ratingKey, next);
      setWatchedState(next);
      onProgressChange?.(result.progress);
      onWatchedChange?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update watched state");
    } finally {
      setWatchedBusy(false);
    }
  };

  return (
    <div style={{ ...styles.wrap, ...(inline ? styles.wrapInline : {}) }}>
      <div style={{ ...styles.buttons, ...(labelled ? styles.buttonsLabelled : {}) }}>
        {linked && supportsWatchlist && (
          <button className="btn"
            type="button"
            onClick={() => void toggleWatchlist()}
            disabled={watchlistBusy}
            aria-label={watchlistAction}
            aria-pressed={watchlisted}
            title={watchlistBusy ? "Updating Watchlist..." : watchlisted ? "In Watchlist" : "Add to Watchlist"}
            style={{
              ...(labelled ? styles.labelledButton : styles.iconButton),
              ...(watchlisted ? styles.watchlistActive : {}),
              ...(watchlistBusy ? styles.busy : {}),
            }}
          >
            <Bookmark filled={watchlisted} />
            {labelled && <span>{watchlistLabel}</span>}
          </button>
        )}
        {supportsWatched && (
          <button className="btn"
            type="button"
            onClick={() => void toggleWatched()}
            disabled={watchedBusy}
            aria-label={watchedAction}
            aria-pressed={watchedState}
            title={watchedBusy ? "Updating watched state..." : watchedAction}
            style={{
              ...(labelled ? styles.labelledButton : styles.iconButton),
              ...(watchedState ? styles.watchedActive : {}),
              ...(watchedBusy ? styles.busy : {}),
            }}
          >
            <WatchedCheckIcon />
            {labelled && <span>{watchedLabel}</span>}
          </button>
        )}
      </div>
      {error && <div style={styles.error}>{error}</div>}
    </div>
  );
}

function Bookmark({ filled }: { filled: boolean }) {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} aria-hidden="true">
      <path d="M6.5 3.5h11v17l-5.5-3.3-5.5 3.3v-17Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  );
}

/** The watched-state glyph shared by media actions and episode rows. */
export function WatchedCheckIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="m8.1 12.1 2.5 2.5 5.3-5.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "8px", marginTop: "14px" },
  wrapInline: { marginTop: 0 },
  buttons: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" },
  /** 6px is the spacing between two touching circles; between two bordered
   *  pills sharing a row it reads as a seam. */
  buttonsLabelled: { gap: "10px" },
  iconButton: {
    width: "46px", height: "46px", display: "inline-flex", alignItems: "center",
    justifyContent: "center", padding: 0, borderRadius: "50%", border: "none",
    background: "transparent", color: "#d6d6d6", cursor: "pointer",
    fontFamily: "inherit", transition: "background 0.15s ease, color 0.15s ease, opacity 0.15s ease",
  },
  /** The same control, named. A secondary pill: it sits beside the page's Play
   *  button on a wide screen and wraps under it on a narrow one, and reads as
   *  the quieter of the two either way. */
  labelledButton: {
    // Beside Play — see GHOST_SURFACE.
    ...GHOST_SURFACE,
    display: "inline-flex", alignItems: "center", gap: "9px",
    // 44px, the same floor the episode list's control is held to. It is a
    // primary way to change state on a phone, and it was 4px short of it.
    // The rest matches Start Over (MovieDetail's startOverBtn), the pill it
    // stands beside: the same text size, weight and colour. At 14px and 500
    // they read as a lighter kind of button than the one next to them. The
    // padding is narrower on the left, where the icon brings its own space.
    height: "44px", padding: "0 22px 0 16px", borderRadius: "999px",
    color: "#ccc", cursor: "pointer", fontFamily: "inherit",
    fontSize: "15px", fontWeight: 600, whiteSpace: "nowrap",
    transition: "background 0.15s ease, color 0.15s ease, opacity 0.15s ease",
  },
  watchlistActive: { color: "#e5a00d" },
  watchedActive: { color: "#6a9955" },
  busy: { opacity: 0.5, cursor: "wait" },
  error: { color: "#d47777", fontSize: "12px", lineHeight: 1.4 },
};
