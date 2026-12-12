/**
 * Where the page gives memory back (see Player MEMORY_SHORT_SHARE).
 *
 * A Discord activity dies past about 3 GB. The page used to give memory back
 * only at three quarters of what Chrome says it may use, and Chrome says 4.4
 * GB in Discord's window: 3.3 GB, already past where the window dies. It goes
 * by the smaller of that and MEMORY_CEILING_MIB, which leaves room under 3 GB
 * for what the page holds outside it: the browser's own video buffer (about
 * 150 MB) and the rest of the window, about 250 MB together in Discord on 12
 * December, when two 4K pages held 2.0 to 2.2 GB with the segment loader
 * full.
 */
export const MEMORY_CEILING_MIB = 2400;

/** The page's memory, bytes, past which it gives some back. */
export function memoryShortAtBytes(heapLimitBytes: number, share: number): number {
  return Math.min(heapLimitBytes * share, MEMORY_CEILING_MIB * 1024 * 1024);
}
