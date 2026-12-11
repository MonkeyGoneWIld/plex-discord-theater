/**
 * Uint8Array.toHex/fromHex for WebViews that lack them. An AYN Thor's Android
 * WebView has neither (6–7 December), and the P2P libraries call both.
 */
import { bytesToHex, hexToBytes, installHexPolyfill } from "../src/lib/hexPolyfill";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}
function throws(fn: () => unknown): boolean {
  try { fn(); return false; } catch { return true; }
}

check("bytes to hex", bytesToHex(new Uint8Array([0, 1, 15, 16, 171, 255])), "00010f10abff");
check("hex to bytes", [...hexToBytes("00010F10abff")], [0, 1, 15, 16, 171, 255]);
check("odd length refused", throws(() => hexToBytes("abc")), true);
check("non-hex refused", throws(() => hexToBytes("zz")), true);

delete (Uint8Array.prototype as { toHex?: unknown }).toHex;
delete (Uint8Array as { fromHex?: unknown }).fromHex;
check("missing before", typeof (Uint8Array.prototype as { toHex?: unknown }).toHex, "undefined");
installHexPolyfill();
check("toHex filled in", (new Uint8Array([222, 173, 190, 239]) as Uint8Array & { toHex(): string }).toHex(), "deadbeef");
check("fromHex filled in", [...(Uint8Array as unknown as { fromHex(h: string): Uint8Array }).fromHex("deadbeef")], [222, 173, 190, 239]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
