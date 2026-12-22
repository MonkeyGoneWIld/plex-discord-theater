/**
 * Brings a selected link into sight in a row of them that scrolls sideways,
 * as the pages and the setting groups do on a phone. For a ref: it runs as
 * the link becomes the selected one. The page itself doesn't move.
 */
export function intoStrip(link: HTMLElement | null): void {
  let strip = link?.parentElement ?? null;
  while (strip && strip.scrollWidth <= strip.clientWidth) strip = strip.parentElement;
  if (!link || !strip || strip === document.documentElement || strip === document.body) return;
  const [at, within] = [link.getBoundingClientRect(), strip.getBoundingClientRect()];
  strip.scrollLeft += at.left - within.left - (within.width - at.width) / 2;
}
