/**
 * The page standing still: a stretch in which it drew nothing and ran nothing
 * else, said in the log with what ran through it.
 *
 * On 12 December, in Discord, a viewer of Endgame in 4K ran out of picture
 * after a skip, and its page drew nothing for 5.5 s, then 5.2 s, then shorter
 * stretches for half a minute: the loading screen it put up didn't show, and
 * everything it did for the room came seconds late. The log could only say
 * that its timers had fired late, not what held it. Chrome's long animation
 * frames say what ran: what started it (a timer, a fetch's answer, a video
 * event), where in the code, and how much of the stretch was no script at all.
 */
import { logWarn } from "./log";

/** A stretch this long is said on its own; shorter ones only count. */
const SAY_FROM_MS = 700;

interface LoafScript {
  duration: number;
  invoker: string;
  invokerType: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
  forcedStyleAndLayoutDuration: number;
}
interface LoafEntry extends PerformanceEntry {
  blockingDuration?: number;
  renderStart?: number;
  styleAndLayoutStart?: number;
  scripts?: LoafScript[];
}

export interface PageStalls {
  /** Frames longer than Chrome's 50 ms, since the last count was taken. */
  longFrames: number;
  longFramesMs: number;
  longestFrameMs: number;
}

let counted: PageStalls = { longFrames: 0, longFramesMs: 0, longestFrameMs: 0 };
let watching = false;

/** What stood still since the last call — for the health sample. Null for nothing. */
export function takePageStalls(): PageStalls | null {
  const out = counted;
  counted = { longFrames: 0, longFramesMs: 0, longestFrameMs: 0 };
  return out.longFrames ? out : null;
}

const fileOf = (url: string) => (url ? url.slice(url.lastIndexOf("/") + 1).split("?")[0] : "");

/** A long frame, as the log says it. */
export function describeLongFrame(entry: LoafEntry): Record<string, unknown> {
  const scripts = entry.scripts ?? [];
  const scriptMs = scripts.reduce((sum, s) => sum + s.duration, 0);
  const end = entry.startTime + entry.duration;
  return {
    ms: Math.round(entry.duration),
    ...(entry.blockingDuration !== undefined ? { blockingMs: Math.round(entry.blockingDuration) } : {}),
    // The rest of the stretch is no script: collecting memory, the browser's
    // own work, or waiting on another of its processes.
    scriptMs: Math.round(scriptMs),
    ...(entry.renderStart ? { drawMs: Math.round(end - entry.renderStart) } : {}),
    ...(entry.styleAndLayoutStart ? { layoutMs: Math.round(end - entry.styleAndLayoutStart) } : {}),
    scripts: [...scripts]
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 4)
      .map((s) => `${Math.round(s.duration)}ms ${s.invokerType}:${s.invoker} ${s.sourceFunctionName || "?"}@${fileOf(s.sourceURL)}:${s.sourceCharPosition}` +
        (s.forcedStyleAndLayoutDuration >= 20 ? ` layout ${Math.round(s.forcedStyleAndLayoutDuration)}ms` : ""))
      .join(" | ") || "none",
    endedMsAgo: Math.round(performance.now() - end),
  };
}

/** Start watching, once per page. Nothing where the browser can't say. */
export function watchPageStalls(): void {
  if (watching || typeof PerformanceObserver === "undefined") return;
  const types = PerformanceObserver.supportedEntryTypes ?? [];
  const loaf = types.includes("long-animation-frame");
  if (!loaf && !types.includes("longtask")) return;
  watching = true;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const ms = Math.round(entry.duration);
        counted.longFrames++;
        counted.longFramesMs += ms;
        counted.longestFrameMs = Math.max(counted.longestFrameMs, ms);
        if (ms >= SAY_FROM_MS) logWarn("Page", "the page stood still", describeLongFrame(entry as LoafEntry));
      }
    }).observe({ type: loaf ? "long-animation-frame" : "longtask", buffered: false });
  } catch {
    watching = false;
  }
}
