/**
 * The room's snapshot against a player's own word on what plays
 * (lib/snapshotFence): a host whose "play" went out before the answer to its
 * join came back kept what it had said, rather than taking the empty room
 * the snapshot was of and leaving the room waiting for it for good.
 */
import { SnapshotFence, keepOwnWord } from "../src/lib/snapshotFence";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

console.log("\n— when the snapshot is older than the player's own word —");
{
  const f = new SnapshotFence();
  f.opened();
  f.sent("join");
  check("nothing said before it: the snapshot is the room", f.arrived(), false);
}
{
  const f = new SnapshotFence();
  f.opened();
  f.sent("join");
  f.sent("play");
  check("a play sent before it came: kept as said (11 December)", f.arrived(), true);
}
for (const type of ["pause", "resume", "seek", "stop"]) {
  const f = new SnapshotFence();
  f.opened();
  f.sent(type);
  check(`a ${type} too`, f.arrived(), true);
}
for (const type of ["heartbeat", "loading", "clock", "browse", "queue-add"]) {
  const f = new SnapshotFence();
  f.opened();
  f.sent(type);
  check(`a ${type} is not a word on what plays`, f.arrived(), false);
}
{
  const f = new SnapshotFence();
  f.opened();
  f.arrived();
  f.sent("play");
  check("said after the snapshot came: nothing to keep from it", f.arrived(), false);
}
{
  const f = new SnapshotFence();
  f.sent("play");
  check("said before any connection: no snapshot due", f.arrived(), false);
}
{
  const f = new SnapshotFence();
  f.opened();
  f.sent("play");
  f.opened();
  check("a new connection starts afresh", f.arrived(), false);
}

console.log("\n— what is kept —");
const room = {
  ratingKey: null, title: null, subtitles: false, playing: false, position: 0, positionAt: 5,
  hostWaiting: false, hostSwitching: null, hlsSessionId: null, sessionOffset: 0, variant: null,
  participants: ["host", "viewer"], queue: [1], stateSeq: 2,
};
const own = {
  ratingKey: "4242", title: "Sync Test", subtitles: false, playing: true, position: 0, positionAt: 0,
  hostWaiting: true, hostSwitching: null, hlsSessionId: "34e88aa0", sessionOffset: 0, variant: null,
  participants: ["host"], queue: [], stateSeq: 1,
};
const kept = keepOwnWord(room, own, true);
check("what plays, as the player said", [kept.ratingKey, kept.playing, kept.hostWaiting, kept.hlsSessionId], ["4242", true, true, "34e88aa0"]);
check("the roster, queue and count from the snapshot", [kept.participants, kept.queue, kept.stateSeq], [["host", "viewer"], [1], 2]);
check("nothing said first: the snapshot as it is", keepOwnWord(room, own, false), room);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
