/**
 * lib/transportFence: a reply from the room that left before this player's
 * own pause, resume or play is not taken for the answer to it.
 */
import { answersSent, transportReply, type SentTransport } from "../src/lib/transportFence";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const GRACE = 3000;
// 11 December: paused at revision 6 (the room's answer to the pause was 6),
// then resume pressed. The heartbeat reply in flight says paused at 6; the
// answer to the resume says playing at 7.
const resumed: SentTransport = { playing: true, revision: 6, at: 1_000 };

console.log("A reply from before the press");
check("the heartbeat reply saying paused, 80 ms after the resume, is left alone",
  transportReply(resumed, 6, false, 1_080, GRACE), "stale");
check("nor does it end the wait for the answer", answersSent(resumed, 6), false);
check("one from further back still", transportReply(resumed, 5, false, 1_200, GRACE), "stale");

console.log("The room's answer");
check("the answer to the resume, playing at 7, is taken", transportReply(resumed, 7, true, 1_150, GRACE), "answer");
check("and ends the wait", answersSent(resumed, 7), true);
check("a later revision saying paused is somebody else's pause, and is taken",
  transportReply(resumed, 8, false, 1_400, GRACE), "answer");

console.log("Agreeing with the press");
check("a reply from before that says the same is harmless, and taken",
  transportReply(resumed, 6, true, 1_050, GRACE), "answer");
const paused: SentTransport = { playing: false, revision: 7, at: 5_000 };
check("a pause: a reply from before saying playing is left alone",
  transportReply(paused, 7, true, 5_100, GRACE), "stale");
check("a pause: its answer, paused at 8, is taken", transportReply(paused, 8, false, 5_120, GRACE), "answer");

console.log("Bounds");
check("nothing sent: every reply is taken", transportReply(null, 6, false, 1_000, GRACE), "answer");
check("no revision on the reply: taken", transportReply(resumed, undefined, false, 1_050, GRACE), "answer");
check("no revision known when sent: any revisioned reply is the answer",
  transportReply({ playing: true, revision: undefined, at: 0 }, 3, false, 10, GRACE), "answer");
check("a press the room never answered stops counting after the grace",
  transportReply(resumed, 6, false, 1_000 + GRACE, GRACE), "answer");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
