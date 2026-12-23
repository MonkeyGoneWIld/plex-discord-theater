import { fetchMeta, invalidateMeta, versionOf } from "./api";
import { selectStreams } from "./selectStreams";
import {
  loadAudioPref, loadSubtitlePref, matchAudioTrack, matchVersion, plexAudioChoice, startingSubtitle, titleTrackPrefs,
  titleVersionPref, saveAudioPref, saveSubtitlePref,
} from "./trackPrefs";

/**
 * The file and tracks to start a title on when nobody is asked: from the play
 * button on a show's page, and from "I'm Feeling Lucky". The ones its own page
 * would open its pickers on, so pressing Play there and here is the same.
 */
export async function tracksToStart(ratingKey: string): Promise<{ mediaIndex: number | undefined; audioId: number; subtitleId: number }> {
  const meta = await fetchMeta(ratingKey);
  // The file picked for this title before, 4K included.
  const mediaIndex = matchVersion(meta.versions, titleVersionPref(meta))?.mediaIndex;
  const version = versionOf(meta, mediaIndex);
  // The same two rules the movie page's pickers open on. Audio always
  // resolves to something; subtitles resolve to nothing when the remembered
  // kind is absent, which is the "off" this app defaults to.
  const audioTracks = version.audioTracks ?? [];
  // What was picked for this show comes first, whatever Settings say.
  const own = titleTrackPrefs(meta);
  const audio =
    matchAudioTrack(audioTracks, own.audio ?? loadAudioPref())
    ?? plexAudioChoice(audioTracks);
  const subtitle = startingSubtitle(version.subtitleTracks ?? [], own.subtitle ?? loadSubtitlePref(), audio);

  // What you pressed play on is what you want to keep watching — the same
  // reasoning as the movie page, which records the pair on play rather than
  // only on a change to a picker.
  saveAudioPref(audio);
  // Only a match is worth writing down. There is no subtitle picker here, so
  // someone who pressed Play never said "off" — recording it because this one
  // episode lacks their language would throw the preference away for every
  // episode after it. The movie page can write the null safely; it had a
  // picker showing None when they pressed it.
  if (subtitle) saveSubtitlePref(subtitle);

  let audioId = audio?.id ?? 0;
  let subtitleId = subtitle?.id ?? 0;
  if (version.partId != null && audio) {
    // The same tracks in the file as it is now, if it was replaced since the
    // title's details were cached.
    const set = await selectStreams(ratingKey, version, {
      audioStreamID: audio.id,
      subtitleStreamID: subtitleId,
    }, mediaIndex);
    audioId = set.audio(audio.id) ?? 0;
    subtitleId = set.subtitle(subtitleId);
    // The cached meta now reports stale selected-track flags — drop it.
    invalidateMeta(ratingKey);
  }
  return { mediaIndex, audioId, subtitleId };
}
