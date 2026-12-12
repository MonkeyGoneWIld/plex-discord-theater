/**
 * The page standing still, as the log says it (lib/pageStalls): how long, how
 * much of it was script, and the scripts that ran longest, by what started
 * them and where. A stretch with little script in it is the browser's own
 * work or a wait on another of its processes, not this page's code.
 */
import { describeLongFrame, takePageStalls } from "../src/lib/pageStalls";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

const script = (duration: number, invoker: string, fn: string, at: number, layout = 0) => ({
  duration,
  invoker,
  invokerType: invoker.startsWith("TimerHandler") ? "user-callback" : "event-listener",
  sourceURL: "https://1531473386566451414.discordsays.com/assets/index-CyF3-w4j.js?v=1",
  sourceFunctionName: fn,
  sourceCharPosition: at,
  forcedStyleAndLayoutDuration: layout,
});
const frame = (start: number, duration: number, scripts: ReturnType<typeof script>[], extra: Record<string, number> = {}) =>
  ({ name: "long-animation-frame", entryType: "long-animation-frame", startTime: start, duration, scripts, ...extra, toJSON: () => ({}) }) as unknown as PerformanceEntry;

console.log("\n— a stretch held by script —");
{
  const d = describeLongFrame(frame(0, 5512.4, [
    script(40, "HTMLVideoElement.onwaiting", "an", 191_000),
    script(5300.6, "TimerHandler:setInterval", "jl", 204_118, 31),
    script(120, "Response.arrayBuffer.then", "", 88_000),
  ], { blockingDuration: 5462, renderStart: 5480, styleAndLayoutStart: 5500 }) as never);
  check("how long, and how much of it blocked", [d.ms, d.blockingMs], [5512, 5462]);
  check("how much was script", d.scriptMs, 5461);
  check("drawing and layout at its end", [d.drawMs, d.layoutMs], [32, 12]);
  check("the longest script first, by what started it and where, the file without its query",
    String(d.scripts).split(" | ")[0], "5301ms user-callback:TimerHandler:setInterval jl@index-CyF3-w4j.js:204118 layout 31ms");
  check("a script with no name said as ?", String(d.scripts).split(" | ")[1], "120ms event-listener:Response.arrayBuffer.then ?@index-CyF3-w4j.js:88000");
  check("all three, longest first", String(d.scripts).split(" | ").length, 3);
}

console.log("\n— a stretch with no script in it —");
{
  const d = describeLongFrame(frame(100, 4800, []) as never);
  check("no script: said as none, the rest of the stretch is the browser's", [d.scriptMs, d.scripts], [0, "none"]);
  check("no drawing or layout fields when the browser gives none", ["drawMs" in d, "layoutMs" in d, "blockingMs" in d], [false, false, false]);
}

console.log("\n— at most four scripts —");
{
  const many = Array.from({ length: 7 }, (_, i) => script(100 + i, `Event${i}`, `f${i}`, i));
  const d = describeLongFrame(frame(0, 900, many) as never);
  check("the four longest", String(d.scripts).split(" | ").map((s) => s.split("ms")[0]), ["106", "105", "104", "103"]);
}

console.log("\n— counted for the health sample —");
check("nothing counted yet: nothing said", takePageStalls(), null);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
