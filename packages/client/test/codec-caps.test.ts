/**
 * What of a player's decoding a stream leans on (lib/codecs.ts capsUsed), from
 * the codec strings hls.js reads out of its segments: what the player gives up
 * when it drops frames on it, or its picture sticks (Player.tsx).
 */
import { capsUsed, surroundAacDoubtful } from "../src/lib/codecs";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

check("8-bit H.264 with AAC leans on nothing", capsUsed("avc1.640028", "mp4a.40.2"), []);
check("10-bit H.264 (High 10) on hi10", [capsUsed("avc1.6e0028", null), capsUsed("avc3.6E001F", null)], [["hi10"], ["hi10"]]);
check("VP9, in either spelling, on vp9", [capsUsed("vp09.00.40.08", "opus"), capsUsed("vp9", null)], [["vp9", "opus"], ["vp9"]]);
check("AV1 and HEVC as before", [capsUsed("av01.0.08M.10", null), capsUsed("hvc1.2.4.L120.90", "ec-3")], [["av1"], ["hevc", "eac3"]]);

// AAC above stereo: the AYN Thor's WebView decoded none of it (14 December).
check("Android players say no to 5.1 AAC, the Discord app's WebView and Chrome alike",
  [surroundAacDoubtful("Mozilla/5.0 (Linux; Android 13; AYN Thor Build/TKQ1.231222.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.123 Mobile Safari/537.36"),
    surroundAacDoubtful("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")],
  [true, true]);
check("Windows, macOS and iPhone say yes",
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"].map(surroundAacDoubtful),
  [false, false, false]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
