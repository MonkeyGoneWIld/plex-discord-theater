import { dropOlderThan } from "./bufferingOffer";
/**
 * What the loading screen says: "Loading…" until this stream's picture has
 * moved, "Buffering…" once it has and has stopped. Nothing more — download
 * speeds and who is being waited for were noise to somebody who only wants to
 * know the film is on its way.
 */
export function loadingTitle(pictureShown: boolean): string {
  return pictureShown ? "Buffering…" : "Loading…";
}

/**
 * What it says to everybody else while the room waits for the host's picture
 * — after the host's skip, a stop of the host's, a rebuild of its stream.
 * "Buffering…" there read as this player's own trouble: on 11 December a
 * viewer sat on it through a 23 s wait for the host, with nothing to say
 * whose picture the room was waiting for.
 */
export function waitingForHostTitle(): string {
  return "Waiting for host…";
}

/**
 * What it says instead while this player waits ahead of the room for it to
 * get there (lib/roomWait), with the seconds left — which the room's clock
 * says exactly. "Buffering…" for that wait read as the player's own trouble,
 * with no end: on 17 October a viewer sat twenty seconds on it, not knowing
 * what was happening.
 */
export function catchingUpTitle(leftS: number, host = false): string {
  const s = Math.max(1, Math.ceil(leftS));
  // The host waiting for the others to get to it — back from a pop-out,
  // rejoined a little ahead of them: there is no host for it to catch up to
  // (17 December, "Catching up to host" on the host's own screen).
  return host ? `Catching up with everyone · ${s} s` : `Catching up to host · ${s} s`;
}

/**
 * What the loading screen says, the first there is: a picture stuck, a seek,
 * a wait for the room (catchingUpTitle, backfillTitle), a switch of tracks
 * or quality, else `otherwise` (loadingTitle). The room's wait comes before
 * the switch: on 6 November a viewer that had taken a lower quality sat 22 s
 * ahead of the room reading "Switching quality…", with nothing to say it was
 * waiting for the host to get there.
 */
export function loadingScreenSays(o: {
  stuck: string | null;
  seeking: string | null;
  forRoom: string | null;
  switching: string | null;
  otherwise: string;
}): string {
  return o.stuck ?? o.seeking ?? o.forRoom ?? o.switching ?? o.otherwise;
}

/**
 * How much of a backfill is in, 0 to 1 — the room paused while this player
 * waited ahead of it, and it is fetching what it jumped over, `fromS` to
 * `toS`, backwards (Player's backfill): `reachedS` is how far back what is in
 * goes, and `partS` the film in hand of the segment coming.
 */
export function backfillShare(fill: { fromS: number; toS: number; reachedS: number; partS: number }): number {
  const span = fill.toS - fill.fromS;
  if (!(span > 0)) return 1;
  return Math.min(1, Math.max(0, (fill.toS - fill.reachedS + fill.partS) / span));
}

/**
 * What the loading screen says meanwhile. A share, not seconds: when it is
 * done depends on the download, which no clock says — a countdown of it ran
 * out and started again (18 October). Never 100% while it is still there.
 */
export function backfillTitle(share: number): string {
  return `Host paused · Catching up to host · ${Math.min(99, Math.floor(share * 100))}%`;
}

/**
 * What has been arriving, kbps, from the downloads recorded as [when (ms),
 * bytes] — over the last `windowMs`, or null with nothing in it. Old entries
 * are dropped from `samples` as it goes.
 */
export function arrivingKbps(samples: Array<[number, number]>, nowMs: number, windowMs = 8_000): number | null {
  dropOlderThan(samples, nowMs, windowMs);
  if (samples.length === 0) return null;
  const bytes = samples.reduce((n, [, b]) => n + b, 0);
  return Math.round((bytes * 8) / windowMs);
}
