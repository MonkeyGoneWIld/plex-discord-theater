import { useEffect, useRef, useState } from "react";
import { fetchSubtitleCues, type SubtitleCue } from "../lib/api";
import { logEvent, logWarn } from "../lib/log";
import {
  activeCues, coveredAhead, keepLines, keptLines, longestCue, placeToAsk, sameCues, withStretch, type CoveredSpan,
} from "../lib/subtitleCues";
import { SUBTITLE_COLORS, SUBTITLE_FONTS, useSubtitleStyle, type SubtitleStyle } from "../lib/subtitleStyle";
import type { SubtitleLoadStatus } from "../lib/subtitleStatus";

/**
 * Subtitles this client draws itself, from a sidecar file.
 *
 * Everything else in this player is burned into the picture by Plex on the way
 * out. That is fine until somebody needs to re-time it: burned subtitles are
 * pixels in the video frames by the time they arrive, and no adjustment reaches
 * them. A sidecar is still text, so the server hands over the cues and they are
 * drawn here — where an offset is a number added to two other numbers.
 *
 * These have to be indistinguishable from the burned ones. Nobody picks a
 * subtitle track by how it is delivered, so switching between an embedded track
 * and a sidecar should show the same thing, the same size, in the same place —
 * which is why everything below is measured against the picture rather than
 * against the window.
 *
 * The offset itself is per viewer and lives only as long as the player does. It
 * is a property of one badly-timed release rather than of the person watching,
 * and a remembered offset silently applying to a different show later is
 * exactly the kind of stale global setting worth not building. How the text
 * looks — size, colour, a box behind it, how high it sits — is the opposite, a
 * property of the person, and is saved: see lib/subtitleStyle.ts.
 *
 * Several cues can be up at once (see lib/subtitleCues.ts): overlapping
 * dialogue at the bottom, and the signs a typeset release places at the top.
 */

/**
 * Cue text as a share of the picture's height: letters the size of a text
 * subtitle the server burns in, so every subtitle reads the same. That one is
 * FFmpeg's default style, size 16 on a 288-line canvas (5.6%) in DejaVu Sans,
 * and libass counts a font's size as its whole line height, 1.164 em for
 * DejaVu, so its capitals stand 3.5% of the picture tall. DM Sans' capitals
 * are 0.70 em, hence 5%. This was 6.2%, Plex's own player at its default size.
 */
const FONT_SCALE = 0.05;
/** And how far it sits above the bottom of the picture, in the same units. */
const BOTTOM_SCALE = 0.055;

/** The text size, as a share of the picture's height — for Settings' preview,
 *  a picture in miniature. */
export const SUBTITLE_FONT_SCALE = FONT_SCALE;

/** How far up the picture a bottom line sits, in percent of its height, with
 *  the viewer's raise. */
export function subtitleBottomPercent(raise: number): number {
  return BOTTOM_SCALE * 100 + raise;
}
/**
 * How soon to ask again for a subtitle Plex is still reading out of the file,
 * by how far ahead of the picture every line is known to have come: not at
 * all — the server holds that ask until there are lines, so this is only the
 * gap between asks — less than AHEAD_ENOUGH_S, or more.
 */
const ASK_NOW_MS = 300;
const ASK_SOON_MS = 2_000;
const ASK_LATER_MS = 5_000;
const AHEAD_ENOUGH_S = 120;
/** How often the picture's place is looked at while that goes on, for a skip
 *  somewhere nothing is known about, and for saying so on screen. */
const WATCH_PLACE_MS = 400;
/** Bounds for absurd geometry — a sliver of a window, or a wall-sized display. */
const MIN_FONT_PX = 13;
const MAX_FONT_PX = 80;
/** More than this many lines at one end of the picture is a typesetting effect
 *  this renderer can't draw, not something to read; the earliest are kept. */
const MAX_CUES_PER_EDGE = 4;

/**
 * Where the picture actually is inside the video element.
 *
 * The element fills the player, but `object-fit: contain` letterboxes the image
 * inside it, so the element's own box says nothing about where the picture
 * ends. Burned-in subtitles are part of the picture; sitting where they sit
 * means working out the same rectangle.
 */
function usePictureBox(videoRef: React.RefObject<HTMLVideoElement | null>) {
  // Letterboxing is symmetrical, so the inset at the bottom is the inset at the
  // top as well.
  const [box, setBox] = useState<{ bottomInset: number; height: number } | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const measure = () => {
      const v = videoRef.current;
      if (!v || !v.videoWidth || !v.videoHeight || !v.clientHeight) return;
      const scale = Math.min(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight);
      const height = v.videoHeight * scale;
      // Contain centres what it letterboxes, so the bar below the picture is
      // half of what was left over. It changes on its own where the width is
      // what limits the picture: a wide film in a window made taller.
      const bottomInset = (v.clientHeight - height) / 2;
      setBox((prev) =>
        prev && Math.abs(prev.height - height) < 0.5 && Math.abs(prev.bottomInset - bottomInset) < 0.5 ? prev : { bottomInset, height });
    };

    measure();
    // The three things that change the answer: the window resizing, and the two
    // moments the intrinsic size becomes known or changes — a stream starting,
    // and the next episode replacing it.
    const observer = new ResizeObserver(measure);
    observer.observe(video);
    video.addEventListener("loadedmetadata", measure);
    video.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      video.removeEventListener("loadedmetadata", measure);
      video.removeEventListener("resize", measure);
    };
  }, [videoRef]);

  return box;
}

/**
 * Which cues belong on screen.
 *
 * `timeupdate` fires about four times a second, which is enough to be a quarter
 * of a second late putting a line up — visible, and the wrong thing to be
 * imprecise about in a component whose entire job is timing. An animation frame
 * is nearly free when nothing changes, because the work is a binary search and
 * a comparison, and React is only touched when the answer differs.
 */
const NONE: SubtitleCue[] = [];

function useActiveCues(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  cues: SubtitleCue[],
  offsetMs: number,
): SubtitleCue[] {
  const [active, setActive] = useState<SubtitleCue[]>(NONE);
  // Read inside the frame loop, which is started once and would otherwise close
  // over the first value of each forever.
  const cuesRef = useRef(cues);
  cuesRef.current = cues;
  const offsetRef = useRef(offsetMs);
  offsetRef.current = offsetMs;
  // How far back a cue still showing can have started — per list, not per frame.
  const longest = useRef({ list: cues, s: longestCue(cues) });
  if (longest.current.list !== cues) longest.current = { list: cues, s: longestCue(cues) };
  // What is on screen, so the common case — the same cues still showing — costs
  // a comparison and no React work at all.
  const shownRef = useRef<SubtitleCue[]>(NONE);
  // Nothing loaded means nothing to time, and a frame loop that wakes up sixty
  // times a second to decide it has no work is worth not starting.
  const hasCues = cues.length > 0;

  useEffect(() => {
    if (!hasCues) {
      // Switching a sidecar track to None empties the cue list. Clear what was
      // showing as part of that transition; otherwise the old React state
      // remains rendered for the rest of playback because there is no
      // animation frame left to discover that the list is empty.
      shownRef.current = NONE;
      setActive(NONE);
      return;
    }
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const video = videoRef.current;
      const list = cuesRef.current;
      // A positive offset means "show the text later", which is the direction
      // Plex's own control moves in: +100ms delays the subtitle.
      const now = video && list.length > 0
        ? activeCues(list, video.currentTime - offsetRef.current / 1000, longest.current.s) as SubtitleCue[]
        : NONE;
      if (!sameCues(now, shownRef.current)) {
        shownRef.current = now.length ? now : NONE;
        setActive(shownRef.current);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [videoRef, hasCues]);

  return active;
}

/**
 * A solid black outline, the way Plex's player draws one: a ring of shadows
 * all the way round each letter, about a sixteenth of the letter's size, with
 * a soft edge outside it. In em, so it grows with the text.
 *
 * A ring of shadows rather than -webkit-text-stroke: a stroke is drawn over the
 * letter's own edge and eats into it unless paint-order puts it behind, which
 * not every webview Discord runs in honours for HTML text. Shadows are drawn
 * behind the text everywhere.
 */
const OUTLINE_SHADOW = (() => {
  const ring = (radius: number, steps: number) => Array.from({ length: steps }, (_, i) => {
    const a = (i / steps) * Math.PI * 2;
    return `${(Math.cos(a) * radius).toFixed(3)}em ${(Math.sin(a) * radius).toFixed(3)}em 0 #000`;
  });
  return [...ring(0.06, 16), ...ring(0.03, 8), "0 0 0.14em rgba(0,0,0,0.55)"].join(", ");
})();

/** The text's own look, from the viewer's style — also what Settings shows as
 *  its sample line. */
export function subtitleTextStyle(style: SubtitleStyle, fontSize: number | string): React.CSSProperties {
  const color = SUBTITLE_COLORS[style.color].css;
  const scaled = typeof fontSize === "number"
    ? fontSize * style.size / 100
    : `calc(${fontSize} * ${style.size / 100})`;
  return {
    fontSize: scaled,
    color,
    fontWeight: style.bold ? 700 : 500,
    fontStyle: style.italic ? "italic" : undefined,
    fontFamily: SUBTITLE_FONTS[style.font].css,
    textShadow: style.background === "outline"
      ? OUTLINE_SHADOW
      : style.background === "shadow"
        ? "0.06em 0.08em 0.12em rgba(0,0,0,0.95), 0 0 0.3em rgba(0,0,0,0.45)"
        : "none",
  };
}

interface SubtitleLayerProps {
  /** The sidecar to draw, or null when subtitles are off or Plex is burning
   *  them in. Changing it loads the new one and clears what was on screen. */
  streamId: number | null;
  /** The title and version it belongs to, so a subtitle stored inside the
   *  media file can be read out of it rather than burned in. */
  ratingKey?: string;
  mediaIndex?: number;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Milliseconds. Positive shows the text later than the file says. */
  offsetMs: number;
  /** Told when a sidecar can't be read, so the player can say so rather than
   *  leaving somebody staring at a film with no subtitles and no explanation. */
  onUnavailable?: () => void;
  /** Draw nothing for now — over the loading screen, a line belongs to a
   *  picture nobody can see. The cues stay loaded. */
  hidden?: boolean;
  /** Kept up to date with how far this one has loaded, for Stats for nerds. */
  statusRef?: React.MutableRefObject<SubtitleLoadStatus | null>;
  /** Where the picture is heading after a skip, the film's own time, while it
   *  loads there: its lines are asked for then (lib/subtitleCues placeToAsk). */
  headingToS?: number | null;
}

export function SubtitleLayer({ streamId, ratingKey, mediaIndex, videoRef, offsetMs, onUnavailable, hidden = false, statusRef, headingToS = null }: SubtitleLayerProps) {
  const headingRef = useRef(headingToS);
  headingRef.current = headingToS;
  const style = useSubtitleStyle();
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  // Plex is still reading this one out of the media file: where every line is
  // known to have come, so that nothing on screen there can be told apart from
  // a line on its way. Null once all of it has, and for a sidecar.
  const [covered, setCovered] = useState<CoveredSpan[] | null>(null);
  // Where the picture is, looked at every WATCH_PLACE_MS while that lasts.
  const [place, setPlace] = useState(0);
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const offsetRef = useRef(offsetMs);
  offsetRef.current = offsetMs;

  useEffect(() => {
    setCues([]);
    setCovered(null);
    if (streamId == null) return;
    let cancelled = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;
    const startedAt = Date.now();
    const status: SubtitleLoadStatus = {
      streamId, state: "loading", lines: 0, covered: null, startedAt, firstLinesMs: null, completeMs: null,
    };
    if (statusRef) statusRef.current = status;
    // All of it came before, for this layer or one before it: drawn at once.
    const key = `${streamId}:${ratingKey ?? ""}:${mediaIndex ?? ""}`;
    const had = keptLines<SubtitleCue>(key);
    if (had) {
      setCues([...had]);
      Object.assign(status, { state: "complete", lines: had.length, firstLinesMs: 0, completeMs: 0 });
      logEvent("Subtitles", "drawing a sidecar here, its lines kept from before", { streamId, cues: had.length });
      return () => {
        if (statusRef && statusRef.current === status) statusRef.current = null;
      };
    }
    // What has come so far, where it is all there, and the last answer's name.
    let known: SubtitleCue[] = [];
    let spans: CoveredSpan[] | null = null;
    let sig: string | undefined;
    let asking = false;
    let linesHere = false;
    // The film's own time for what is on screen: a line shown later by the
    // viewer's offset is one the file has earlier.
    const where = () => Math.max(0, (videoRef.current?.currentTime ?? 0) - offsetRef.current / 1000);
    // A place no lines were known for, asked about: since when, for the log.
    let gap: { at: number; since: number } | null = null;
    const sayIfIn = (complete: boolean) => {
      if (!gap || (!complete && (!spans || coveredAhead(spans, gap.at) === null))) return;
      logEvent("Subtitles", "lines in hand where none were known", {
        streamId, at: Math.round(gap.at), waitedMs: Date.now() - gap.since,
        // Whether the picture had got there first, its lines missing meanwhile.
        pictureThere: Math.abs(where() - gap.at) < 2,
      });
      gap = null;
    };

    const ask = (place?: number) => {
      clearTimeout(next);
      if (asking) return;
      asking = true;
      const at = place ?? where();
      fetchSubtitleCues(streamId, ratingKey, mediaIndex, true, { at, since: sig })
        .then((r) => {
          asking = false;
          if (cancelled) return;
          if (r.complete !== false) {
            clearInterval(watch);
            keepLines(key, r.cues);
            sayIfIn(true);
            setCues(r.cues);
            setCovered(null);
            Object.assign(status, {
              state: "complete", lines: r.cues.length, covered: null, completeMs: Date.now() - startedAt,
            });
            logEvent("Subtitles", "drawing a sidecar here rather than burning it in", {
              streamId, cues: r.cues.length,
              ...(spans ? { waitedMs: Date.now() - startedAt } : {}),
            });
            return;
          }
          if (!r.unchanged) {
            known = r.from !== undefined && r.to !== undefined
              ? withStretch(known, r.from, r.to, r.cues)
              // A server from before: everything so far.
              : r.cues;
            setCues(known);
          }
          sig = r.sig;
          spans = r.covered ?? [];
          setCovered(spans);
          sayIfIn(false);
          const ahead = coveredAhead(spans, where());
          Object.assign(status, { state: "reading", lines: known.length, covered: spans });
          if (ahead !== null && status.firstLinesMs === null) status.firstLinesMs = Date.now() - startedAt;
          if (ahead !== null && !linesHere) {
            linesHere = true;
            logEvent("Subtitles", "lines for here while Plex is still reading the rest", {
              streamId, at: Math.round(at), waitedMs: Date.now() - startedAt, cues: known.length,
            });
          }
          next = setTimeout(ask, ahead === null ? ASK_NOW_MS : ahead < AHEAD_ENOUGH_S ? ASK_SOON_MS : ASK_LATER_MS);
        })
        .catch((err) => {
          asking = false;
          if (cancelled) return;
          clearInterval(watch);
          setCovered(null);
          status.state = "failed";
          // The stream is already running without burned-in subtitles, so there
          // is nothing to fall back to in place — say so instead of showing a
          // film that silently has no subtitles. (A subtitle inside the file
          // that Plex fails to read out has the server restart the stream with
          // it burned in.)
          logWarn("Subtitles", "sidecar could not be loaded", {
            streamId, error: String(err),
          });
          onUnavailableRef.current?.();
        });
    };
    ask();
    // A skip to somewhere nothing is known about is asked about at once, not
    // at the next turn, and where it is heading as soon as that is known,
    // not once the picture gets there — and "Loading subtitles…" is shown or
    // not by where the picture is now.
    watch = setInterval(() => {
      const at = where();
      setPlace(at);
      const heading = headingRef.current === null ? null : Math.max(0, headingRef.current - offsetRef.current / 1000);
      const askAt = placeToAsk(spans, at, heading);
      if (askAt === null) return;
      if (!gap || Math.abs(gap.at - askAt) > 1) gap = { at: askAt, since: Date.now() };
      ask(askAt);
    }, WATCH_PLACE_MS);
    return () => {
      cancelled = true;
      clearTimeout(next);
      clearInterval(watch);
      // Only its own: an ASS subtitle drawn as its script has it takes over
      // from these lines with a status of its own (StyledSubtitleLayer), and
      // that one stays. Clearing whatever was there left Stats for nerds saying
      // "Loading" for good on Your Lie in April, drawn and all.
      if (statusRef && statusRef.current === status) statusRef.current = null;
    };
  }, [streamId]);

  const shown = useActiveCues(videoRef, cues, offsetMs);
  const box = usePictureBox(videoRef);
  // While Plex is still reading it out, say so wherever its lines haven't all
  // come yet — a film that starts with no subtitles otherwise looks like a
  // broken track. A quiet stretch whose lines are all there says nothing.
  const now = videoRef.current ? Math.max(0, videoRef.current.currentTime - offsetMs / 1000) : place;
  const waiting = covered !== null && shown.length === 0 && coveredAhead(covered, now) === null;
  if (hidden) return null;
  if (shown.length === 0 && !waiting) return null;
  // Nothing until there is a picture to size and place it against. Lines used
  // to go up over the black loading screen sized from the window instead, at
  // up to twice the size they then shrank to when the picture arrived — and a
  // subtitle over nothing isn't something anyone was waiting to read.
  if (!box) return null;

  const fontSize = Math.min(MAX_FONT_PX, Math.max(MIN_FONT_PX, box.height * FONT_SCALE));
  const edge = (raise: number) => box.bottomInset + box.height * subtitleBottomPercent(raise) / 100;
  const bottom = edge(style.raise);

  if (shown.length === 0) {
    return (
      <div style={{ ...styles.layer, bottom }} aria-live="polite">
        <div style={{ ...styles.cue, ...styles.waiting }}>Loading subtitles…</div>
      </div>
    );
  }

  const text = subtitleTextStyle(style, fontSize);
  const boxed = style.background === "box";
  const draw = (list: SubtitleCue[]) => (
    <div style={{ ...styles.cue, ...text }}>
      {list.slice(0, MAX_CUES_PER_EDGE).map((cue, n) => (
        <div key={n} style={cue.italic ? styles.italic : undefined}>
          {cue.text.split("\n").map((line, i) => (
            <div key={i}>
              {boxed ? <span style={styles.box}>{line}</span> : line}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
  const low = shown.filter((c) => !c.top);
  const high = shown.filter((c) => c.top);

  return (
    <>
      {low.length > 0 && (
        <div style={{ ...styles.layer, bottom }} aria-live="off">{draw(low)}</div>
      )}
      {/* Signs and notes the subtitle places up top. The viewer's raise is for
          the dialogue; these keep to the edge they were put at. */}
      {high.length > 0 && (
        <div style={{ ...styles.layer, top: edge(0) }} aria-live="off">{draw(high)}</div>
      )}
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  /**
   * Sits above the picture and below the controls.
   *
   * Deliberately does NOT move when the control bar appears. It used to, on the
   * reasoning that text behind the bar is unreadable — but a burned-in subtitle
   * does not move either, and the difference was the whole complaint: subtitles
   * that shift every time the window takes focus read as broken in a way that
   * three seconds of overlap does not.
   */
  layer: {
    position: "absolute",
    left: 0,
    right: 0,
    display: "flex",
    justifyContent: "center",
    padding: "0 8%",
    pointerEvents: "none",
    zIndex: 9,
  },
  cue: {
    textAlign: "center",
    lineHeight: 1.22,
    color: "#fff",
    whiteSpace: "pre-wrap",
    textWrap: "balance",
  },
  /** Small and faint: a note about the track, not a line of it. */
  waiting: {
    fontSize: 13,
    opacity: 0.7,
  },
  italic: { fontStyle: "italic" },
  /** A plate behind each line, for a viewer who finds an outline hard to read. */
  box: {
    background: "rgba(0,0,0,0.72)",
    padding: "0.05em 0.35em",
    borderRadius: "0.15em",
    boxDecorationBreak: "clone",
    WebkitBoxDecorationBreak: "clone",
  },
};
