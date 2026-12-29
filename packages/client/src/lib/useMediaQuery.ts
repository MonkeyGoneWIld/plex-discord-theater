import { useEffect, useState } from "react";

/**
 * Subscribe to a CSS media query.
 *
 * Everything in this app is styled inline, which has no way to express a
 * breakpoint, so responsive decisions get made in JS instead. Reads
 * synchronously on first render rather than in an effect, so a layout never
 * paints at the wrong size and then jumps.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    // Re-read on subscribe: the query may have changed, or the viewport may have
    // moved between the first render and this effect.
    setMatches(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/** Phone-width portrait, where a side-by-side poster and detail column can't both fit. */
export const NARROW_QUERY = "(max-width: 720px)";

/**
 * Wide enough for the search view's Back button to sit beside the box.
 *
 * Back is pinned to the top-left of the view, the same place it sits on every
 * other page — that consistency is the point of it, so it does not move to make
 * room. The room comes from the margin either side of the centred 1200px
 * column, and below a certain width there isn't any: the column reaches the
 * edges, the box's left edge arrives at 24px, and the button is on top of it.
 *
 * The arithmetic, so it can be re-derived if either number changes: the button
 * is ~90px wide at a 24px gutter, so it ends at 114px. The box's left edge is
 * at (viewport - 1200) / 2 + 24. They touch at 1380px. 1440 is the next round
 * number up and leaves a 30px gap at the boundary.
 *
 * Under it the button is not shown at all. The box's own X clears the query,
 * which is what actually ends a search — the button was never the only way out,
 * and half a button under the text is worse than none.
 */
export const ROOM_BESIDE_SEARCH_QUERY = "(min-width: 1440px)";

/** What says which kind of device this is. */
export interface DeviceSigns {
  /** Discord's own word for its app, in the Activity's address: "mobile" or "desktop". */
  discord: string | null;
  userAgent: string;
  touchPoints: number;
  /** A screen that is touched; a mouse or a touchpad. Null where the browser doesn't say. */
  coarse: boolean | null;
  fine: boolean | null;
}

/**
 * A phone or a tablet, held and touched: what the phone's layout is made for,
 * where a tap shows the bar, a double tap skips and there is no volume or zoom
 * to point at. The size of the window says nothing of it: Discord on a laptop
 * with a video call over the Activity is 488 pixels high, a phone held
 * sideways, and somebody with a touchpad had a player they couldn't use.
 */
export function isHandheld(d: DeviceSigns): boolean {
  if (d.touchPoints === 0 && d.coarse !== true) return false;
  if (d.discord === "mobile" || /Android|iPhone|iPad|iPod|Mobile/i.test(d.userAgent)) return true;
  // Discord's app for a computer, on one with a screen that is touched as well.
  if (/Electron/i.test(d.userAgent)) return false;
  // Discord in a tablet's browser can't be told by name: an iPad says it is a Mac. It has nothing to point with.
  return d.fine === false;
}

function deviceSigns(): DeviceSigns {
  const says = (query: string) => (typeof window.matchMedia === "function" ? window.matchMedia(query).matches : null);
  return {
    discord: new URLSearchParams(window.location.search).get("platform"), userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints ?? 0,
    coarse: says("(any-pointer: coarse)"), fine: says("(any-pointer: fine)"),
  };
}
/** Read once: the device doesn't change under the page. */
export const HANDHELD = typeof window !== "undefined" && typeof navigator !== "undefined" && isHandheld(deviceSigns());
/** A query nothing matches. */
const NEVER = "not all";

/**
 * Phone held sideways. Landscape alone would also match every desktop window,
 * so the height cap is what keeps this to devices that are actually short.
 */
export const MOBILE_LANDSCAPE_QUERY = HANDHELD ? "(orientation: landscape) and (max-height: 600px)" : NEVER;

/**
 * Screens with no room for a full-size player control bar: a phone in portrait
 * runs out of width, a phone in landscape runs out of height. Comma is OR. A
 * short window on a computer has the width for it.
 */
export const COMPACT_CONTROLS_QUERY = HANDHELD ? "(max-width: 820px), (max-height: 600px)" : "(max-width: 820px)";

/** A window on a computer without the width for every button: Discord's small one, or beside a chat. */
export const TINY_WINDOW_QUERY = "(max-width: 500px)";

/**
 * A phone, held either way: never a computer, however small its window.
 *
 * The union of the two above, for the decisions that don't care about
 * orientation — chiefly whether Discord's own mobile chrome is already offering
 * something, in which case this app shouldn't offer it a second time. Comma is OR.
 */
export const PHONE_QUERY = HANDHELD ? `${NARROW_QUERY}, ${MOBILE_LANDSCAPE_QUERY}` : NEVER;

// Note: keeping clear of Discord's own chrome is NOT done with a media query.
// Discord publishes the space it occupies as --discord-safe-area-inset-*, which
// index.html folds into --sait/--saib/--sail/--sair; the bars add those to their
// padding. Real numbers, both orientations, no breakpoint to maintain.
