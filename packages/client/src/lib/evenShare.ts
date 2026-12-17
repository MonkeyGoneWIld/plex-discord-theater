/**
 * Sharing the bot's one upload so that every player ends up with about as
 * much picture in hand as the others, wherever in the world it is.
 *
 * Each fetching as fast as it could, the nearest filled and the furthest
 * didn't: on 17 December, Pirates of the Caribbean, a far host held 2 to 11 s
 * in hand through two stops of the room while a viewer beside it had 16 to
 * 20 and fetched on — the old rule (a fixed 30 s cap while the host said it
 * was short, easing off only from 20 s) never held it back. Now each player
 * fetches only so far past the least any other player has (the server's
 * leastInHandBesides): the one ahead stops there, its picture drains a
 * second a second, and the upload goes to the one behind, until they are
 * level. The host may be a little further ahead (its stops are everybody's).
 * Nothing is held back below a floor that keeps each player's own picture
 * safe, nor once everybody has EVEN_UNTIL_S in hand: the bot sends as fast as
 * ever, only to whoever needs it first.
 */

/** Everybody this far ahead or more, nobody is held back: as much as each can fetch. */
export const EVEN_UNTIL_S = 60;
/** How far past the least of the others a viewer fetches. */
export const VIEWER_LEAD_S = 4;
/** And the host: its stops hold everybody. */
export const HOST_LEAD_S = 10;
/** Easing off, back to full speed this far under where it began: no flapping at the edge. */
export const EASE_SLACK_S = 2;

export interface EvenShare {
  /** The furthest ahead of its picture this player fetches; null for as far as ever. */
  capS: number | null;
  /** One download at a time, one part at a time: nearly at the cap, the upload left for the one behind. */
  ease: boolean;
}

/**
 * How far this player fetches, given what it has in hand (`inHandS`), the
 * least of the others' (`leastS`, null with nobody else), whether it is the
 * host, its floor (the in hand it is short under: never held below it), and
 * whether it is easing off already.
 */
export function evenShare(inHandS: number, leastS: number | null, host: boolean, floorS: number, easing: boolean): EvenShare {
  if (leastS === null || leastS >= EVEN_UNTIL_S) return { capS: null, ease: false };
  const lead = host ? HOST_LEAD_S : VIEWER_LEAD_S;
  const capS = Math.max(floorS, leastS + lead);
  const easeFrom = Math.max(floorS, leastS + lead / 2);
  return { capS, ease: inHandS >= (easing ? easeFrom - EASE_SLACK_S : easeFrom) };
}
