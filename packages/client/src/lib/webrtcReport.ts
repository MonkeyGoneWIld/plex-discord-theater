/**
 * What this page has of WebRTC as its first script runs, for the logs: whether
 * RTCPeerConnection is there, and if not, how it was taken away (a plain null
 * value, or a getter put in its place), what else of WebRTC remains, and
 * whether any script ran in the page before ours. Only looks; changes nothing.
 */
export interface WebrtcReport {
  rtcPeerConnection: string;
  how: string;
  others: string;
  scriptsBeforeOurs: number;
  otherScriptHosts: string;
  /** The start of each script that ran before ours, inline or by address. */
  before: string;
}

const kind = (v: unknown) => (v === null ? "null" : typeof v);

export function webrtcReport(): WebrtcReport {
  const w = window as unknown as Record<string, unknown>;
  const d = Object.getOwnPropertyDescriptor(window, "RTCPeerConnection");
  const how = !d ? "no property"
    : "get" in d || "set" in d ? `accessor${d.get ? " with a getter" : ""}`
      : `value ${kind(d.value)}, writable=${d.writable}, configurable=${d.configurable}`;
  const others = ["webkitRTCPeerConnection", "RTCSessionDescription", "RTCIceCandidate", "RTCDataChannel", "MediaStream"]
    .map((n) => `${n}=${kind(w[n])}`).join(" ");
  const ours = (src: string) => src === "" || new URL(src, location.href).origin === location.origin;
  const scripts = [...document.scripts];
  const firstOurs = scripts.findIndex((s) => s.type === "module" && ours(s.src));
  const before = firstOurs < 0 ? scripts : scripts.slice(0, firstOurs);
  const hosts = [...new Set(scripts.filter((s) => s.src && !ours(s.src)).map((s) => new URL(s.src).host))];
  return {
    rtcPeerConnection: kind(w.RTCPeerConnection),
    how,
    others,
    scriptsBeforeOurs: before.length,
    otherScriptHosts: hosts.join(",") || "none",
    before: before.map((s, i) => `#${i + 1} ${s.src ? `src=${s.src}` : `inline: ${(s.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 600)}`}`).join(" | ") || "none",
  };
}
