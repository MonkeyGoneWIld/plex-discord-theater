/**
 * The page's own timers, timed: a callback that holds the page long enough to
 * be seen is said in the log, with where it was set and words from it.
 *
 * On 12 December, in Discord, a viewer's page of Endgame in 4K stood still
 * for 2 to 3 s at a time, back to back, after the host skipped. Chrome's long
 * animation frames (lib/pageStalls) said each was a single setInterval
 * callback, but named Discord's shim as its source: the shim wraps every
 * timer a page sets, so whichever callback of ours ran long, the frame named
 * the wrapper. Each of ours is wrapped again here, inside the shim's, and
 * timed.
 */
import { logWarn } from "./log";

/** A callback this long is said. */
const SAY_FROM_MS = 400;
/** At most this many said a minute, so a callback slow every tick can't fill the log. */
const MOST_A_MINUTE = 30;

let watching = false;
let saidThisMinute = 0;
let minuteFrom = 0;

/** Where a timer was set: the first frame of the stack past this file's own. */
export function setAt(stack: string): string {
  const frames = stack.split("\n").slice(1).map((l) => l.trim()).filter((l) => l.startsWith("at "));
  const frame = frames[1] ?? frames[0] ?? "";
  const m = /([^/\s(]+\.js)(?:\?[^:]*)?:(\d+):(\d+)\)?$/.exec(frame);
  return m ? `${m[1]}:${m[2]}:${m[3]}` : frame.slice(3, 80);
}

/** The words in a callback's code — its log messages — for knowing it by. */
export function wordsIn(code: string, most = 3): string {
  const out: string[] = [];
  for (const m of code.matchAll(/"([^"\\]{8,90})"|`([^`\\$]{8,90})`/g)) {
    const s = (m[1] ?? m[2] ?? "").trim();
    if (!/[a-z] [a-z]/i.test(s) || out.includes(s)) continue;
    out.push(s);
    if (out.length >= most) break;
  }
  return out.join(" | ");
}

type TimerFn = (handler: TimerHandler, timeout?: number, ...args: unknown[]) => number;

function timed(kind: "interval" | "timeout", native: TimerFn): TimerFn {
  return function (this: unknown, handler: TimerHandler, timeout?: number, ...args: unknown[]) {
    if (typeof handler !== "function") return native.call(this, handler, timeout, ...args);
    const fn = handler as (...a: unknown[]) => unknown;
    const at = setAt(new Error().stack ?? "");
    const wrapped = function (this: unknown, ...a: unknown[]) {
      const from = performance.now();
      try {
        return fn.apply(this, a);
      } finally {
        const ms = performance.now() - from;
        if (ms >= SAY_FROM_MS) {
          const now = Date.now();
          if (now - minuteFrom > 60_000) { minuteFrom = now; saidThisMinute = 0; }
          if (++saidThisMinute <= MOST_A_MINUTE) {
            logWarn("Page", `${kind === "interval" ? "an interval" : "a timeout"} of the page's own ran long`, {
              ms: Math.round(ms),
              everyMs: timeout ?? 0,
              setAt: at,
              words: wordsIn(String(fn)) || String(fn).slice(0, 80),
            });
          }
        }
      }
    };
    return native.call(this, wrapped, timeout, ...args);
  };
}

/** Wrap the page's timers, once, before anything sets one. */
export function watchTimers(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.setInterval = timed("interval", window.setInterval as unknown as TimerFn) as unknown as typeof window.setInterval;
  window.setTimeout = timed("timeout", window.setTimeout as unknown as TimerFn) as unknown as typeof window.setTimeout;
}
