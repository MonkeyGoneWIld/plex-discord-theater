/**
 * Which devices get the phone's layout: those held and touched, and not a
 * small window on a computer. On 28 December somebody on a laptop, their
 * Activity 952 by 488 under a call, had the player made for a phone.
 */
import { COMPACT_CONTROLS_QUERY, HANDHELD, isHandheld, MOBILE_LANDSCAPE_QUERY, PHONE_QUERY, type DeviceSigns } from "../src/lib/useMediaQuery";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const DISCORD_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9260 Chrome/138.0.0.0 Electron/37.6.0 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const on = (d: Partial<DeviceSigns>) => isHandheld({ discord: "desktop", userAgent: DISCORD_WINDOWS, touchPoints: 0, coarse: false, fine: true, ...d });

console.log("— a computer, whatever the size of its window —");
check("Discord on a laptop with a touchpad", on({}), false);
check("Discord on a laptop whose screen is touched as well", on({ touchPoints: 10, coarse: true }), false);
check("the same, folded over with nothing to point with: still Discord for a computer", on({ touchPoints: 10, coarse: true, fine: false }), false);
check("Discord in a browser on a Mac", on({ userAgent: MAC }), false);
check("a browser that says nothing of what it is touched with", on({ discord: null, coarse: null, fine: null }), false);
check("Discord for a phone, run where nothing is touched", on({ discord: "mobile", userAgent: PIXEL }), false);

console.log("— a phone or a tablet —");
const touched = { touchPoints: 5, coarse: true, fine: false };
check("Discord on an Android phone and on an iPhone", [on({ ...touched, discord: "mobile", userAgent: PIXEL }), on({ ...touched, discord: "mobile", userAgent: IPHONE })], [true, true]);
check("  with a pen, which is something to point with", on({ ...touched, discord: "mobile", userAgent: PIXEL, fine: true }), true);
check("Discord on an iPad, which calls itself a Mac", on({ ...touched, discord: "mobile", userAgent: MAC }), true);
check("a page opened in a phone's browser", on({ ...touched, discord: null, userAgent: PIXEL }), true);
check("Discord in an iPad's browser", on({ ...touched, userAgent: MAC }), true);

console.log("— what the layouts ask, on a computer —");
check("never a phone, and the small bar only where the width is short", [HANDHELD, PHONE_QUERY, MOBILE_LANDSCAPE_QUERY, COMPACT_CONTROLS_QUERY], [false, "not all", "not all", "(max-width: 820px)"]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
