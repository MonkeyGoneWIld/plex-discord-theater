/**
 * When each pass of the seek bar's thumbnails is asked for.
 *
 * They wait for the film's buffer, and for no other player to be short of
 * picture, since every player's downloads come out of the bot's one upload:
 * on 17 October a 7.5 MB pass at full speed had a viewer jump 18.6 s past the
 * room. But nothing ended that wait. On 22 December, on Dune in 4K, two
 * players on a line that barely carried it were each short of picture 99% of
 * the time, held each other's thumbnails back, and six of 13 never had them
 * all; what they waited for was the size of 3 s of the film.
 *
 * So each pass has a time by which it is asked for whatever the buffer holds,
 * and then spread out by the bot (PREVIEW_PASS_OVER_S) rather than sent at
 * full speed, at 2 Mbps at the most (server preview-stream.ts). All of them
 * are in by 105 s after the picture, or 120 s for a player whose picture is
 * stopped as one is due; a three hour film's 40 MB take about three minutes.
 */

/**
 * Seconds of video downloaded past the playhead at which each pass goes at
 * full speed: 5% of the frames at once, 15% at 10 s, 40% at 25 s, the rest at
 * 45 s. Later than they were (7, 15, 30), so a stream's early segments have
 * the connection to themselves for longer.
 *
 * One client stalled at start-up once (its buffer ran from 5.97s down to 0.11s
 * while a 28.8MB index downloaded), which is why the passes wait on the video.
 * The first is a few hundred kilobytes and goes regardless: seeking mostly
 * happens right after starting, and a transcode can take a while to build
 * much headroom.
 */
export const PREVIEW_PASS_BUFFER_S = [0, 10, 25, 45];
/** Seconds after the picture came in by which each is asked for anyway: when the one before it is in, spread out. */
export const PREVIEW_PASS_BY_S = [0, 20, 30, 55];
/** Seconds the bot spreads such a pass over. */
export const PREVIEW_PASS_OVER_S = [0, 10, 25, 50];
/** Under this much video in hand the picture is about to stop, or has: a pass due then waits this much longer. */
export const PREVIEW_STOPPED_S = 3;
export const PREVIEW_STOPPED_WAIT_S = 15;

export interface PreviewNow {
  pass: number;
  /** Seconds of video downloaded past the playhead. */
  inHandS: number;
  /** Whether another player is short of picture. */
  othersShort: boolean;
  /** Seconds since this film's picture first came in; null before it has. */
  sincePictureS: number | null;
}

/** By when a pass is asked for, seconds after the picture. */
export function previewDueS(pass: number, inHandS: number): number {
  return (PREVIEW_PASS_BY_S[pass] ?? 0) + (inHandS < PREVIEW_STOPPED_S ? PREVIEW_STOPPED_WAIT_S : 0);
}

/** Whether a pass is asked for now, at full speed or spread out, or waits. */
export function previewTurn(p: PreviewNow): "full" | "paced" | "wait" {
  if (p.pass === 0) return "full";
  if (p.inHandS >= (PREVIEW_PASS_BUFFER_S[p.pass] ?? 0) && !p.othersShort) return "full";
  if (p.sincePictureS === null) return "wait";
  return p.sincePictureS >= previewDueS(p.pass, p.inHandS) ? "paced" : "wait";
}
