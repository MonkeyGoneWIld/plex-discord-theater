/**
 * Sharing the bot's upload so that everybody ends up with about as much in
 * hand, wherever they are (lib/evenShare). On 17 December, Pirates of the
 * Caribbean, a far host held 2 to 11 s while a viewer beside it had 16 to 20
 * and fetched on: the room stopped twice for the host.
 */
import { EVEN_UNTIL_S, HOST_LEAD_S, VIEWER_LEAD_S, evenShare } from "../src/lib/evenShare";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
const VIEWER_FLOOR = 15;
const HOST_FLOOR = 20;

console.log("— the case of 17 December —");
check("the viewer with 17 s beside a host with 5: no further than 15 s, easing off",
  evenShare(17, 5, false, VIEWER_FLOOR, false), { capS: 15, ease: true });
check("  under its floor it fetches at full speed: its own picture comes first",
  evenShare(12, 5, false, VIEWER_FLOOR, false), { capS: 15, ease: false });
check("  the host, with less, isn't held back below its own floor",
  evenShare(5, 17, true, HOST_FLOOR, false), { capS: 27, ease: false });

console.log("\n— climbing level —");
check("the host 30 s in hand, the viewer 26: the viewer may go to 34", evenShare(26, 30, false, VIEWER_FLOOR, false).capS, 30 + VIEWER_LEAD_S);
check("  and the host to 36, a little ahead", evenShare(30, 26, true, HOST_FLOOR, false).capS, 26 + HOST_LEAD_S);
check("a viewer two seconds past the others' least plus half its lead eases off", evenShare(28, 24, false, VIEWER_FLOOR, false).ease, true);
check("  easing, it keeps on till two under where it began", evenShare(25, 24, false, VIEWER_FLOOR, true).ease, true);
check("  and goes back to full speed under that", evenShare(23.5, 24, false, VIEWER_FLOOR, true).ease, false);

console.log("\n— when nobody is held back —");
check("alone: as far as ever", evenShare(10, null, false, VIEWER_FLOOR, false), { capS: null, ease: false });
check(`everybody else with ${EVEN_UNTIL_S} s or more: as far as ever`, evenShare(150, EVEN_UNTIL_S, false, VIEWER_FLOOR, true), { capS: null, ease: false });
check("  just under: held to the least plus its lead", evenShare(100, EVEN_UNTIL_S - 1, false, VIEWER_FLOOR, false), { capS: EVEN_UNTIL_S - 1 + VIEWER_LEAD_S, ease: true });
check("a skip, everybody at nothing: each to its floor", [evenShare(0, 0, false, VIEWER_FLOOR, false).capS, evenShare(0, 0, true, HOST_FLOOR, false).capS], [VIEWER_FLOOR, HOST_FLOOR]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
