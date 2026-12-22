/**
 * When each pass of the seek bar's thumbnails is asked for (lib/previewTurn):
 * with the film's buffer, and by a set time whatever the buffer holds.
 */
import { PREVIEW_PASS_BUFFER_S, PREVIEW_PASS_BY_S, PREVIEW_PASS_OVER_S, previewTurn } from "../src/lib/previewTurn";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const turn = (p: number, inHandS: number, sincePictureS: number | null, othersShort = false) =>
  previewTurn({ pass: p, inHandS, othersShort, sincePictureS });

console.log("— with the buffer —");
check("the first goes at once, before the picture and whoever is short", [turn(0, 0, null), turn(0, 0, 5, true)], ["full", "full"]);
check("each of the others at its mark, at full speed", [turn(1, 10, 2), turn(2, 25, 6), turn(3, 45, 12), turn(3, Infinity, 12)], ["full", "full", "full", "full"]);
check("  not under it", [turn(1, 9.9, 2), turn(2, 24, 6), turn(3, 44, 12)], ["wait", "wait", "wait"]);
check("  nor while another player is short of picture", turn(1, 30, 5, true), "wait");
check("before the picture is in there is no time to go by", turn(1, 0, null), "wait");

console.log("— and by its time —");
check("spread out, at 20, 30 and 55 s after the picture", [turn(1, 6, 20), turn(2, 6, 30), turn(3, 6, 55)], ["paced", "paced", "paced"]);
check("  not a moment before", [turn(1, 6, 19.9), turn(2, 6, 29.9), turn(3, 6, 54.9)], ["wait", "wait", "wait"]);
check("  another player short of picture or not", turn(1, 40, 20, true), "paced");
check("a picture about to stop has 15 s more", [turn(1, 2, 20), turn(1, 2, 34.9), turn(1, 2, 35)], ["wait", "wait", "paced"]);
// 22 December, Dune: six of 11 second passes went out at full speed with
// nothing in hand, the wait for the others having ended after the buffer went.
check("never at full speed under its mark", [1, 2, 3].flatMap((p) => [0, 5].map((s) => turn(p, s, 500))).includes("full"), false);

console.log("— two players on a line that barely carries the film (Dune, 22 December) —");
{
  // Each short of picture all along, 0 to 15 s in hand, for the whole film.
  const watch = (inHandAt: (t: number) => number) => {
    let t = 0;
    let picture = 0;
    for (let p = 1; p < PREVIEW_PASS_BUFFER_S.length; p++) {
      for (;; t += 0.5) {
        if (t > 3_600) return null;
        const how = previewTurn({ pass: p, inHandS: inHandAt(t), othersShort: true, sincePictureS: t - picture });
        if (how === "wait") continue;
        t += how === "paced" ? PREVIEW_PASS_OVER_S[p] : 1;
        break;
      }
    }
    return t;
  };
  check("all of them in, 105 s after the picture", watch(() => 12), 105);
  check("  and by 120 s with its picture stopped as each comes due", watch(() => 1), 120);
  check("  or in and out of it", (watch((t) => (t % 20 < 8 ? 0 : 9)) ?? Infinity) <= 120, true);
  check("each comes due as the one before it is in", [1, 2].map((p) => PREVIEW_PASS_BY_S[p] + PREVIEW_PASS_OVER_S[p]), PREVIEW_PASS_BY_S.slice(2));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
