/**
 * How a title's subtitles are made and drawn, by the settings of the ffmpeg
 * engine; held as they were for a title somebody is watching when those are
 * changed.
 *
 * A stream keeps the plan it started with, so changing the engine leaves it
 * be. Its subtitles weren't in it: a PGS track drawn by the player is fetched
 * in pieces the whole film through, and closed captions are read out as the
 * film goes. Turned off, both would have gone from the screen mid film. So a
 * title being played goes by the settings it was started with until its room
 * moves on to something else.
 */
import { ffmpegEngineOn, ffmpegPgsOn, ffmpegSubtitlesOn } from "./ffmpeg/config.js";
import { onSettings } from "./live-settings.js";

export interface TitleRules {
  /** The ffmpeg engine makes the streams. */
  engine: boolean;
  /** Subtitles are read out of the file here (FFMPEG_SUBTITLES), closed captions with them. */
  fromFile: boolean;
  /** Picture subtitles are drawn by the player (FFMPEG_PGS). */
  pictures: boolean;
}
const rulesNow = (): TitleRules => ({ engine: ffmpegEngineOn(), fromFile: ffmpegSubtitlesOn(), pictures: ffmpegPgsOn() });

let last = rulesNow();
const held = new Map<string, TitleRules>();
let playing: () => Iterable<string> = () => [];

/** Which titles are being watched, for them to be held: sync.ts's rooms. */
export function titlesPlayingFrom(read: () => Iterable<string>): void {
  playing = read;
}

onSettings(["PLAYBACK_ENGINE", "FFMPEG_SUBTITLES", "FFMPEG_PGS"], () => {
  for (const key of new Set(playing())) if (!held.has(key)) held.set(key, last);
  last = rulesNow();
});

export function titleRules(ratingKey?: string | null): TitleRules {
  // As they stand once ffmpeg has been looked for: a start can come before that.
  const now = rulesNow();
  if (!held.size) return (last = now);
  const kept = ratingKey ? held.get(ratingKey) : undefined;
  if (!kept) return now;
  if ([...playing()].includes(ratingKey!)) return kept;
  held.delete(ratingKey!);
  return now;
}
