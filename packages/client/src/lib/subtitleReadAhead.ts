import { apiPost, fetchMeta, versionOf } from "./api";
import {
  matchAudioTrack,
  plexAudioChoice,
  startingAudioPref,
  startingSubtitle,
  startingSubtitlePref,
  titleTrackPrefs,
  type AudioPref,
  type SubtitlePref,
} from "./trackPrefs";

/**
 * Have the server read a title's subtitle out of the file before anyone plays
 * it, so the stream doesn't start with "Loading subtitles…" for the minute
 * Plex takes to go through a film.
 *
 *   "first" — a title someone is looking at: only the subtitle they would start
 *             on, read when nothing more pressing is, and dropped if they move
 *             on to another title first.
 *   "all"   — the episode coming up next: that subtitle and the others in its
 *             language, up to three, soon.
 *
 * The subtitle is the one this viewer would get — their saved choice, matched
 * against the title's own tracks, with the audio they would get. Nothing is
 * asked for when that is none, or a picture subtitle (which is burned in, not
 * read out). Never throws: this is a
 * head start, and failing to get one changes nothing else.
 */
export async function readSubtitlesAhead(
  ratingKey: string,
  scope: "first" | "all",
  opts: { mediaIndex?: number; pref?: SubtitlePref | null; audio?: AudioPref | null } = {},
): Promise<void> {
  try {
    const meta = await fetchMeta(ratingKey);
    const version = versionOf(meta, opts.mediaIndex);
    const own = titleTrackPrefs(meta);
    const audioTracks = version.audioTracks ?? [];
    // A track picked for this show first, as the player starts its next
    // episode on it (Player's restore of a viewer's own tracks).
    const audio = matchAudioTrack(audioTracks, own.audio ?? opts.audio ?? startingAudioPref())
      ?? plexAudioChoice(audioTracks);
    const track = startingSubtitle(
      version.subtitleTracks ?? [],
      own.subtitle ?? opts.pref ?? startingSubtitlePref(),
      audio,
    );
    // Nothing to read ahead for a viewer who'd start with subtitles off, or on
    // a picture subtitle (burned in, not read out).
    if (!track?.external) return;
    await apiPost("/api/plex/subtitles/prefetch", {
      ratingKey,
      ...(opts.mediaIndex != null && { mediaIndex: opts.mediaIndex }),
      ...(track?.external && { first: track.id }),
      scope,
    });
  } catch {
    // A head start, nothing more.
  }
}

/** Ask for the subtitle with this id specifically — a page that already knows
 *  which one it is showing. */
export function readSubtitleAhead(ratingKey: string, streamId: number, mediaIndex?: number): void {
  apiPost("/api/plex/subtitles/prefetch", {
    ratingKey,
    ...(mediaIndex != null && { mediaIndex }),
    first: streamId,
    scope: "first",
  }).catch(() => { /* A head start, nothing more. */ });
}

/**
 * The title being watched: the other subtitles in the same language as the
 * one this player draws, up to three in all — so switching between them finds
 * them ready. Asked once this player's buffer is in good shape: each is Plex
 * going through the whole film, which is no time to be doing it while the
 * stream is struggling. Dropped by the server if the title stops first.
 */
export function readSameLanguageAhead(ratingKey: string, streamId: number, mediaIndex?: number): void {
  apiPost("/api/plex/subtitles/prefetch", {
    ratingKey,
    ...(mediaIndex != null && { mediaIndex }),
    first: streamId,
    scope: "all",
    watching: true,
  }).catch(() => { /* A head start, nothing more. */ });
}
