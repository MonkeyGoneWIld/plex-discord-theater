/**
 * WebRTC for peer-to-peer sharing where Discord has taken it away.
 *
 * Discord's desktop app sets window.RTCPeerConnection to null inside
 * activities since 1.0.9272 (9 and 10 December: 1.0.9271 still shared, and
 * nothing of ours had changed). The tracker client decides once, as its module
 * loads, whether WebRTC exists, so every viewer has fetched every segment from
 * the bot since.
 *
 * A blank frame this page makes for itself is a window of its own, with
 * WebRTC of its own. When the page's is missing, this takes the frame's
 * classes and puts them where the libraries look, before they load: it must be
 * the first module the entry imports. The frame stays in the page, hidden,
 * for as long as the page lives, since its classes stop working without it.
 *
 * Objects made by the frame's classes come from its realm: the ArrayBuffer a
 * data channel hands over fails `instanceof ArrayBuffer` here, which the peer
 * libraries test before reading what a peer sent. So ArrayBuffer is taught to
 * know a buffer from either realm, by its brand, which is what the test means.
 */

type Source = "page" | "frame" | "none";

export interface RtcRestore {
  /** Where RTCPeerConnection came from: the page's own, a frame's, or nowhere. */
  source: Source;
  /** What the page had before: "function", "null", "undefined", … */
  pageHad: string;
  /** Why the frame couldn't help, when it couldn't. */
  problem?: string;
}

const NAMES = [
  "RTCPeerConnection", "RTCSessionDescription", "RTCIceCandidate", "RTCDataChannel", "RTCDataChannelEvent",
  "RTCPeerConnectionIceEvent", "RTCError", "RTCErrorEvent", "RTCCertificate", "RTCIceTransport",
  "RTCDtlsTransport", "RTCSctpTransport",
] as const;

const describe = (v: unknown) => (v === null ? "null" : typeof v);

function put(target: Window, name: string, value: unknown): boolean {
  try {
    Object.defineProperty(target, name, { value, writable: true, configurable: true });
  } catch {
    try {
      (target as unknown as Record<string, unknown>)[name] = value;
    } catch {
      return false;
    }
  }
  return (target as unknown as Record<string, unknown>)[name] === value;
}

/** `x instanceof ArrayBuffer` true for an ArrayBuffer from any realm, as it is by brand. */
function crossRealmArrayBuffers(): void {
  const brand = Object.prototype.toString;
  try {
    Object.defineProperty(ArrayBuffer, Symbol.hasInstance, {
      value: (v: unknown) => typeof v === "object" && v !== null && brand.call(v) === "[object ArrayBuffer]",
      configurable: true,
    });
  } catch {
    // Left as it was: data from a peer is then not read, as before.
  }
}

function restore(): RtcRestore {
  if (typeof window === "undefined" || typeof document === "undefined") return { source: "none", pageHad: "no window" };
  const page = window as unknown as Record<string, unknown>;
  const pageHad = describe(page.RTCPeerConnection);
  if (typeof page.RTCPeerConnection === "function") return { source: "page", pageHad };
  try {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden;pointer-events:none";
    (document.body ?? document.documentElement).appendChild(frame);
    const own = frame.contentWindow as unknown as Record<string, unknown> | null;
    const Pc = own?.RTCPeerConnection ?? own?.webkitRTCPeerConnection;
    if (typeof Pc !== "function") {
      frame.remove();
      return { source: "none", pageHad, problem: `the frame has ${describe(Pc)} too` };
    }
    if (!put(window, "RTCPeerConnection", Pc)) {
      frame.remove();
      return { source: "none", pageHad, problem: "the page's RTCPeerConnection can't be replaced" };
    }
    for (const name of NAMES) {
      if (name === "RTCPeerConnection") continue;
      if (typeof page[name] !== "function" && typeof own?.[name] === "function") put(window, name, own[name]);
    }
    crossRealmArrayBuffers();
    return { source: "frame", pageHad };
  } catch (err) {
    return { source: "none", pageHad, problem: err instanceof Error ? err.message : String(err) };
  }
}

export const rtcRestore: RtcRestore = restore();
