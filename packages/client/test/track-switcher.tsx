// Manual/DOM fixture: npm run dev -w packages/client, then open
// /test/track-switcher.html. The audio and subtitle panel left open while the
// next episode starts: it lists the next episode's tracks, even when the
// first episode's details arrive after them. They used to land last and stay,
// and a track picked from them belonged to the episode before. The verdict is
// written above the panel. Then "Cast in this scene" is enabled and turned off
// on its tab. ?tab=Cast stops there, to look at (?now= is what it says of the
// title, ?w= the player's width). Not part of the production entry.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

const json = (body: unknown, ms = 0) => new Promise<Response>((resolve) => setTimeout(() =>
  resolve(new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })), ms));
const episode = (n: number) => ({
  ratingKey: String(n), type: "episode", title: `Episode ${n}`, partId: 100 + n,
  audioTracks: [{ id: 10 * n, title: `Episode ${n}'s audio`, selected: true }], subtitleTracks: [],
});
window.fetch = ((input: RequestInfo | URL) => {
  const p = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
  // The first episode's details are slow; the second's quick.
  if (p === "/api/plex/meta/1") return json(episode(1), 600);
  if (p === "/api/plex/meta/2") return json(episode(2), 50);
  // ?off: the server has the feature turned off.
  if (p === "/api/cast") return json({ on: !new URLSearchParams(location.search).has("off") });
  return json({});
}) as typeof fetch;

const { TrackSwitcher } = await import("../src/components/TrackSwitcher");
const { CAST_KEY, castFromRoom, castHost, castSession, castShown } = await import("../src/lib/castInScene");
const q = new URLSearchParams(location.search);
localStorage.removeItem(CAST_KEY);
castSession("this-one");
// ?host=1: as the host has it; ?room=1: as everybody else does once the host has enabled it.
const toRoom: boolean[] = [];
if (q.has("host")) { castFromRoom(null, true); castHost((on) => { toRoom.push(on); }); }
if (q.has("room")) castFromRoom({ on: true, at: 1 }, true);
if (q.has("w")) document.getElementById("root")!.style.width = `${q.get("w")}px`;
const verdict = document.getElementById("verdict")!;

function Harness() {
  const [ratingKey, setRatingKey] = useState("1");
  // The next episode starts while the first's details are on their way.
  useEffect(() => {
    const t = setTimeout(() => setRatingKey("2"), 100);
    return () => clearTimeout(t);
  }, []);
  return (
    <TrackSwitcher
      ratingKey={ratingKey}
      scope="room"
      castNow={q.get("now") ?? "Icon in the top right corner"}
      onClose={() => {}}
      onTrackChange={() => {}}
      zoomMode="normal"
      onZoomModeChange={() => {}}
      quality={20000}
      onQualityChange={() => {}}
    />
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("#root button")].find((b) => b.textContent!.startsWith(text))!;
const help = () => document.querySelector<HTMLButtonElement>("#root .help-btn")!;
const shown = () => document.getElementById("root")!.textContent ?? "";
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
async function cast() {
  const checks: Array<[string, boolean]> = [];
  const tabs = [...button("Audio").parentElement!.children].map((b) => b.getBoundingClientRect());
  checks.push(["five tabs in one row, none cut off", tabs.length === 5 && new Set(tabs.map((b) => b.top)).size === 1 && [...button("Audio").parentElement!.children].every((b) => b.scrollWidth <= b.clientWidth) && tabs.at(-1)!.right <= button("Audio").parentElement!.getBoundingClientRect().right]);
  button("Cast").click(); await wait(50);
  if (q.has("room")) {
    checks.push(["on, because the host enabled it", castShown() && button("Enable").getAttribute("aria-checked") === "true" && shown().includes("Enabled by the host")]);
    button("Off").click(); await wait(50);
    checks.push(["and off for this viewer alone", !castShown() && !shown().includes("Enabled by the host") && toRoom.length === 0]);
    if (q.get("tab") === "Cast") { castFromRoom({ on: true, at: 2 }, false); await wait(50); }
    verdict.textContent += checks.map(([what, ok]) => `\n${ok ? "PASS" : "FAIL"}: ${what}`).join("");
    return;
  }
  if (q.has("host")) {
    help().click(); await wait(50);
    checks.push(["the host's is for everybody, and says so once asked", shown().includes("Applies to everyone in the activity.")]);
    help().click(); await wait(50);
    checks.push(["  and no longer", !shown().includes("Applies to everyone")]);
    button("Enable for this session").click(); await wait(50);
    checks.push(["enabled for everybody: the room is told", castShown() && toRoom.join() === "true"]);
    if (q.get("tab") !== "Cast") { button("Off").click(); await wait(50); checks.push(["and off again for everybody", !castShown() && toRoom.join() === "true,false"]); }
    verdict.textContent += checks.map(([what, ok]) => `\n${ok ? "PASS" : "FAIL"}: ${what}`).join("");
    return;
  }
  checks.push(["off to begin with, for this viewer only", button("Off").getAttribute("aria-checked") === "true" && !shown().includes("everyone") && !shown().includes("Icon in the top right corner")]);
  button("Enable for this session").click(); await wait(50);
  checks.push(["enabled for this session, and says how it stands", castShown() && JSON.parse(localStorage.getItem(CAST_KEY) ?? "{}").s === "this-one" && button("Enable").getAttribute("aria-checked") === "true" && shown().includes(q.get("now") ?? "Icon in the top right corner")]);
  if (q.get("tab") !== "Cast") {
    button("Off").click(); await wait(50);
    checks.push(["and off again", !castShown() && localStorage.getItem(CAST_KEY) === null]);
  }
  verdict.textContent += checks.map(([what, ok]) => `\n${ok ? "PASS" : "FAIL"}: ${what}`).join("");
}
setTimeout(() => {
  const text = document.getElementById("root")!.textContent ?? "";
  verdict.textContent = text.includes("Episode 2's audio") && !text.includes("Episode 1's audio")
    ? "PASS: the second episode's tracks, after both answers came"
    : `FAIL: ${text.includes("Episode 1's audio") ? "the first episode's tracks" : "no tracks"} after both answers came`;
  void cast();
}, 1200);
