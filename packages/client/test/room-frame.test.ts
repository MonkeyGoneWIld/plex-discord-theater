/**
 * A pause everybody stops on together, on one frame (lib/roomFrame.ts).
 *
 * 17 December, 23:23:51 UTC, the test bot: the host's pause reached the
 * viewer 257 ms after the host's picture stopped, 0.25 s past the host's
 * frame, and the viewer's picture went back to it with a fade the user found
 * "really bad". Set a trip ahead, the pause is heard before the frame comes,
 * and every player stops on it.
 */
import { DEFAULT_FRAME_S, ON_FRAME_S, RUN_ON_MAX_S, frameLength, hostPauseAtS, runOnToS, stopsOnThisFrame } from "../src/lib/roomFrame";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { pass++; return; }
  fail++;
  console.log(`FAIL ${name}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
}
const round = (n: number | null) => (n === null ? null : Number(n.toFixed(3)));

// Where the host's pause is set: its lead on from its picture.
check("the rig's lead, 100 + 127 + 80 ms, from 2141.52", round(hostPauseAtS(2141.52, 307)), 2141.827);
check("nobody else watching: right there", hostPauseAtS(2141.52, 0), 2141.52);
check("a server that doesn't say: right there", hostPauseAtS(2141.52, null), 2141.52);
check("a nudged host's picture covers more of the film meanwhile", round(hostPauseAtS(100, 500, 1.04)), 100.52);

// Whether a player plays on to it.
check("the rig's viewer, 0.05 s short of it, plays on", round(runOnToS(2141.777, 2141.827)), 0.05);
check("a viewer heard late, past it: stops now", runOnToS(2141.9, 2141.827), null);
check("on it already: stops now", runOnToS(2141.82, 2141.827), null);
check("within half a frame short: on it", runOnToS(2141.827 - ON_FRAME_S, 2141.827), null);
check("a viewer behind by its lag and the lead plays on", round(runOnToS(2140.5, 2141.827)), 1.327);
check("further behind than that: stops where it is", runOnToS(2141.827 - RUN_ON_MAX_S - 0.01, 2141.827), null);
check("no place for the room: stops now", runOnToS(10, 0), null);

// The frame it stops on, at 23.976 fps: the one showing the room's place.
const f = 1 / 23.976;
const at = 2141.827;
const frames = Array.from({ length: 12 }, (_, i) => 2141.5 + i * f);
const stopFrame = frames.find((t) => stopsOnThisFrame(t, f, at));
check("it stops on the frame whose time takes in the room's place", stopFrame !== undefined && stopFrame <= at && stopFrame + f > at, true);
check("…and on no frame before it", frames.filter((t) => t < stopFrame! && stopsOnThisFrame(t, f, at)).length, 0);
// The frame for it dropped: the next one stops it, a frame past, put back to the place.
check("a dropped frame stops it on the next", stopsOnThisFrame(stopFrame! + f, f, at), true);
// A place right on a frame's start is that frame's, not the one before.
check("a place on a frame's start: the one before goes on", stopsOnThisFrame(2141.5, 0.04, 2141.54), false);
check("…and that frame stops", stopsOnThisFrame(2141.54, 0.04, 2141.54), true);

// One frame's length, from frames as they are shown.
check("the first frame: 24 fps till another", frameLength(null, 10, DEFAULT_FRAME_S), DEFAULT_FRAME_S);
check("two frames one apart at 23.976", round(frameLength(10, 10 + f, DEFAULT_FRAME_S)), round(f));
check("two apart, one dropped: the length it was", frameLength(10, 10 + 2 * f, 0.04), 0.04);
check("at 60 fps", round(frameLength(10, 10 + 1 / 60, DEFAULT_FRAME_S)), round(1 / 60));
check("the same frame again: the length it was", frameLength(10, 10, 0.04), 0.04);

console.log(`room-frame: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
