/**
 * Uint8Array.prototype.toHex and Uint8Array.fromHex where the browser lacks them.
 *
 * The peer-to-peer libraries (uint8-util 2.3, under bittorrent-tracker and
 * simple-peer) call both without checking for them. An AYN Thor's Android
 * WebView doesn't have them (6–7 December): "n.toHex is not a function" was
 * thrown while the segment loader was being made, no segment was ever asked
 * for, and the player sat wedged at FRAG_LOADING, restarting the stream every
 * 17 seconds until the viewer gave up. Imported first in main.tsx, so it is in
 * place before any of them runs.
 */

const HEX = "0123456789abcdef";

type HexArrayConstructor = Uint8ArrayConstructor & { fromHex?: (hex: string) => Uint8Array };
type HexArray = Uint8Array & { toHex?: () => string };

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i]!;
    out += HEX[byte >> 4]! + HEX[byte & 15]!;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== "string") throw new TypeError("fromHex expects a string");
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new SyntaxError("fromHex expects an even number of hex digits");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function installHexPolyfill(): void {
  const proto = Uint8Array.prototype as HexArray;
  if (typeof proto.toHex !== "function") {
    Object.defineProperty(Uint8Array.prototype, "toHex", {
      value: function toHex(this: Uint8Array) { return bytesToHex(this); },
      writable: true,
      configurable: true,
    });
  }
  const ctor = Uint8Array as HexArrayConstructor;
  if (typeof ctor.fromHex !== "function") {
    Object.defineProperty(Uint8Array, "fromHex", {
      value: hexToBytes,
      writable: true,
      configurable: true,
    });
  }
}

installHexPolyfill();
