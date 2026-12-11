/**
 * Which ways of reaching a working RTCPeerConnection survive in this page.
 *
 * Discord's activity shim deletes window.RTCPeerConnection (and the webkit
 * one) before our code runs, and re-deletes it on child frames whenever their
 * contentWindow getter is read. A reference captured in a context before the
 * deletion still works, though, and not every path to a child window's globals
 * goes through the patched getter. This tries several and reports, for each,
 * whether a peer connection can actually be constructed — so the real fix can
 * be built on whatever path works here, rather than guessed.
 *
 * It only probes: every connection it opens is closed at once, and every frame
 * it adds is removed. Nothing here changes how the app runs.
 */

import { logEvent } from "./log";

type Probe = { name: string; rtc: string; made: boolean; note?: string };

/** Try to build and immediately close a peer connection with `Ctor`. */
function canConstruct(Ctor: unknown): { made: boolean; note?: string } {
  if (typeof Ctor !== "function") return { made: false };
  try {
    const pc = new (Ctor as new () => { close(): void })();
    pc.close();
    return { made: true };
  } catch (err) {
    return { made: false, note: err instanceof Error ? err.message : String(err) };
  }
}

const kind = (v: unknown) => (v === null ? "null" : typeof v);

/** A hidden iframe, appended so it has a browsing context; caller removes it. */
function addFrame(src?: string, srcdoc?: string): HTMLIFrameElement {
  const f = document.createElement("iframe");
  f.setAttribute("aria-hidden", "true");
  f.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";
  if (src) f.src = src;
  if (srcdoc) f.srcdoc = srcdoc;
  (document.body ?? document.documentElement).appendChild(f);
  return f;
}

/** The child window reached by index on the parent (window.frames[i]), not by iframe.contentWindow. */
function framesProbe(): Probe {
  const before = window.length;
  const f = addFrame();
  try {
    // The new context is the last one now; reach it without touching contentWindow.
    const w = (window as unknown as Record<number, Window | undefined>)[before] as unknown as Record<string, unknown> | undefined;
    if (!w) return { name: "frames-index", rtc: "no window", made: false };
    const r = canConstruct(w.RTCPeerConnection ?? w.webkitRTCPeerConnection);
    return { name: "frames-index", rtc: kind(w.RTCPeerConnection), ...r };
  } finally {
    f.remove();
  }
}

/** The child window reached the ordinary way, through the (patched) contentWindow getter. */
function contentWindowProbe(): Probe {
  const f = addFrame();
  try {
    const w = f.contentWindow as unknown as Record<string, unknown> | null;
    if (!w) return { name: "contentWindow", rtc: "no window", made: false };
    const r = canConstruct(w.RTCPeerConnection ?? w.webkitRTCPeerConnection);
    return { name: "contentWindow", rtc: kind(w.RTCPeerConnection), ...r };
  } finally {
    f.remove();
  }
}

/** A child page runs its own script and reports whether it could build a peer connection there. */
function childPageProbe(name: string, make: (reply: string) => HTMLIFrameElement, ms = 4000): Promise<Probe> {
  return new Promise((resolve) => {
    const token = `rtcprobe-${name}-${Math.random().toString(36).slice(2)}`;
    let frame: HTMLIFrameElement | null = null;
    const done = (p: Probe) => {
      window.removeEventListener("message", onMsg);
      frame?.remove();
      resolve(p);
    };
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { token?: string; rtc?: string; made?: boolean; note?: string } | null;
      if (!d || d.token !== token) return;
      done({ name, rtc: d.rtc ?? "?", made: Boolean(d.made), note: d.note });
    };
    window.addEventListener("message", onMsg);
    try {
      frame = make(token);
    } catch (err) {
      done({ name, rtc: "threw", made: false, note: err instanceof Error ? err.message : String(err) });
      return;
    }
    setTimeout(() => done({ name, rtc: "no reply", made: false }), ms);
  });
}

/** The script a child page runs to report its own RTCPeerConnection, by postMessage. */
function childScript(token: string): string {
  return `<!doctype html><meta charset="utf-8"><script>(function(){
    var rtc = (typeof RTCPeerConnection !== "undefined" && RTCPeerConnection) ? "function"
      : (RTCPeerConnection === null ? "null" : typeof RTCPeerConnection);
    var made = false, note = "";
    try { var C = window.RTCPeerConnection || window.webkitRTCPeerConnection;
      if (typeof C === "function") { var p = new C(); p.close(); made = true; } else { note = "no constructor"; }
    } catch (e) { note = String(e && e.message || e); }
    parent.postMessage({ token: ${JSON.stringify(token)}, rtc: rtc, made: made, note: note }, "*");
  })();<\/script>`;
}

/** A frame parsed into an already-connected host via innerHTML, read at once — an insertion path the DOM-method hooks may miss. */
function innerHtmlProbe(): Probe {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  (document.body ?? document.documentElement).appendChild(host);
  const before = window.length;
  try {
    host.innerHTML = '<iframe style="width:0;height:0;border:0"></iframe>';
    const w = (window as unknown as Record<number, Window | undefined>)[before] as unknown as Record<string, unknown> | undefined;
    if (!w) return { name: "innerHTML", rtc: "no window", made: false };
    const r = canConstruct(w.RTCPeerConnection ?? w.webkitRTCPeerConnection);
    return { name: "innerHTML", rtc: kind(w.RTCPeerConnection), ...r };
  } finally {
    host.remove();
  }
}

/** A popup window: a separate top-level browsing context, if the activity allows one to open. */
function openProbe(): Probe {
  let w: Window | null = null;
  try {
    w = window.open("about:blank", "_blank", "width=1,height=1,left=-9999,top=-9999");
    if (!w) return { name: "popup", rtc: "blocked", made: false };
    const ww = w as unknown as Record<string, unknown>;
    const r = canConstruct(ww.RTCPeerConnection ?? ww.webkitRTCPeerConnection);
    return { name: "popup", rtc: kind(ww.RTCPeerConnection), ...r };
  } catch (err) {
    return { name: "popup", rtc: "threw", made: false, note: err instanceof Error ? err.message : String(err) };
  } finally {
    try { w?.close(); } catch { /* ignore */ }
  }
}

export async function probeRtc(): Promise<void> {
  const results: Probe[] = [];
  results.push({ name: "global", rtc: kind((window as unknown as Record<string, unknown>).RTCPeerConnection),
    ...canConstruct((window as unknown as Record<string, unknown>).RTCPeerConnection) });
  try { results.push(framesProbe()); } catch (e) { results.push({ name: "frames-index", rtc: "threw", made: false, note: String(e) }); }
  try { results.push(innerHtmlProbe()); } catch (e) { results.push({ name: "innerHTML", rtc: "threw", made: false, note: String(e) }); }
  try { results.push(openProbe()); } catch (e) { results.push({ name: "popup", rtc: "threw", made: false, note: String(e) }); }
  results.push(await childPageProbe("srcdoc", (t) => addFrame(undefined, childScript(t))));
  // A data: document: its HTML is inline, so Discord's proxy never serves it — only the parent-side hardening can reach it.
  results.push(await childPageProbe("data", (t) => addFrame(`data:text/html,${encodeURIComponent(childScript(t))}`)));

  const line = results.map((r) => `${r.name}:${r.made ? "MADE" : r.rtc}${r.note ? `(${r.note.slice(0, 40)})` : ""}`).join(" ");
  const win = results.find((r) => r.made);
  logEvent("P2P", win ? `a working WebRTC path is available: ${win.name}` : "no working WebRTC path found", { tried: line });
}
