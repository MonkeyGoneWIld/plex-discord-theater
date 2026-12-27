// Manual/DOM fixture: npm run dev -w packages/client, then open
// /test/cast-in-scene.html. The player's own controls with "Cast in this
// scene" on them, on a made-up title: no Plex, no Discord. ?w= and ?h= set the
// player's size (a phone's: 844 by 390, in a window as narrow), ?at= the
// moment, ?state=scanning|unavailable|cartoon. The checks at the bottom press
// what a viewer would. Not part of the production entry.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Controls } from "../src/components/Controls";
import { useCastList } from "../src/components/CastInScene";
import { StatsOverlay } from "../src/components/StatsOverlay";
import { castFound, type CastStatus } from "../src/lib/castInScene";

const q = new URLSearchParams(location.search);
const W = Number(q.get("w") ?? 1180);
const H = Number(q.get("h") ?? 664);
const kind = q.get("state") ?? "ready";
let at = Number(q.get("at") ?? 100);

const face = (hue: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="hsl(${hue} 30% 32%)"/><circle cx="40" cy="32" r="15" fill="hsl(${hue} 40% 72%)"/><path d="M12 80c3-22 14-30 28-30s25 8 28 30z" fill="hsl(${hue} 35% 48%)"/></svg>`)}#photo`;
const people = [
  ["Marlow Finch", "Captain Teodor Vance"], ["Ines Arbogast", "Dr. Lena Whitlock"], ["Cato Reyes-Lindqvist", "The Harbourmaster's younger brother, later the Mayor"],
  ["Priya Vandermeer", "Wren"], ["Oskar Bell", null], ["Tamsin Oyelaran", "Commander Halloway"], ["Jules Hartnell", "Pilot"], ["Beatrix Nakagawa", "Sister Agnes"],
].map(([name, role], i) => ({ name: name!, role: role ?? null, thumb: i === 4 ? null : face(i * 47) }));
const progress = { pictures: 720, share: 0.09, ms: 9_400, firstMs: 3_800, completeMs: null, kept: false, source: "film" as const };
const covered: Array<[number, number]> = kind === "scanning" ? [[80, 600], [1200, 1500]] : [[0, 7200]];
const status: CastStatus = kind === "unavailable"
  ? { ratingKey: "1", state: "unavailable", why: "no-pictures", progress: { ...progress, pictures: 0, share: 0, firstMs: null }, data: { people: [], credited: 0, cast: [], covered: [], film: [] }, at: Date.now() }
  : {
    ratingKey: "1", state: kind === "scanning" ? "scanning" : "ready", why: null, at: Date.now(),
    progress: kind === "scanning" ? progress : { ...progress, pictures: 1800, completeMs: 28_100 },
    data: kind === "cartoon" ? { people: [], credited: 8, cast: [], covered, film: covered }
      : { people, credited: 41, cast: [[0, [[90, 400]]], [1, [[90, 160]]], [2, [[95, 300]]], [4, [[100, 220]]], [5, [[150, 300]]], [6, [[150, 300]]], [7, [[150, 300]]]], covered, film: kind === "scanning" ? [[80, 420]] : covered },
  };

const opened: string[] = [];
function Fixture() {
  const stage = useRef<HTMLDivElement>(null);
  const [video] = useState(() => {
    const v = document.createElement("video");
    Object.defineProperty(v, "currentTime", { get: () => at, set: (t: number) => { at = t; } });
    Object.defineProperty(v, "duration", { get: () => 7200 });
    Object.defineProperty(v, "paused", { get: () => false });
    return v;
  });
  const videoRef = useRef<HTMLVideoElement | null>(video);
  const list = useCastList();
  const castStatusRef = useRef<CastStatus | null>(status);
  const [stats, setStats] = useState(q.has("stats"));
  return (
    <div ref={stage} className="stage" style={{ width: W, height: H }} data-stage="">
      <img src={q.get("picture") ?? face(200)} alt="" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      <div ref={(el) => { if (el && !el.contains(video)) el.appendChild(video); }} style={{ position: "absolute", inset: 0, opacity: 0 }} />
      <StatsOverlay videoRef={videoRef} hlsRef={{ current: null }} sessionId="x" notes={null} quality={0} visible={stats} onClose={() => setStats(false)} castStatusRef={castStatusRef} runtimeS={7200} />
      <Controls videoRef={videoRef} isHost canControl title="The Lantern Keepers of Hollow Bay" onBack={() => {}} runtimeS={7200} onSyncPause={() => {}} onSyncResume={() => {}} onSyncSeek={() => {}}
        onToggleStats={() => setStats((s) => !s)} statsActive={stats} onOpenTrackSwitcher={() => {}} onOpenPeople={() => {}} peopleCount={3}
        cast={castFound(status) ? { status, list, onOpenPerson: (p) => { opened.push(p.name); list.leave(); } } : null} />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);

// ── What a viewer does ──
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const button = () => document.querySelector<HTMLButtonElement>("[data-cast-button]")!;
const panel = () => document.querySelector<HTMLElement>("[data-cast-panel]");
const names = () => [...(panel()?.querySelectorAll("li button") ?? [])].map((b) => b.getAttribute("title")!.replace(/^Open (.*)'s page$/, "$1"));
// React takes enter and leave from over and out.
const point = (el: Element, on: boolean) => el.dispatchEvent(new PointerEvent(on ? "pointerover" : "pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
const lines: string[] = [];
const check = (what: string, ok: boolean, more = "") => { lines.push(`${ok ? "PASS" : "FAIL"} ${what}${more ? ` (${more})` : ""}`); };

async function run() {
  await pause(400);
  if (q.has("look")) { document.getElementById("results")!.textContent = ""; if (q.get("look") === "pin") button().click(); return; }
  if (kind === "cartoon" || kind === "unavailable") {
    check("nobody to show: no icon", !button() && !panel());
    document.getElementById("results")!.textContent = lines.join("\n");
    (window as unknown as { results: string[] }).results = lines;
    return;
  }
  check("closed to begin with", !panel());
  point(button(), true); await pause(250);
  check("pointed at: open", !!panel());
  if (kind === "ready") check("who is there, in the order of the credits", names().join() === "Marlow Finch,Ines Arbogast,Cato Reyes-Lindqvist,Oskar Bell", names().join());
  point(button(), false); await pause(60); point(panel()!, true); await pause(400);
  check("on to the list: still open", !!panel());
  const size = () => { const b = panel()!.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map((x) => Math.round(x * 10) / 10).join(); };
  const row = () => { const b = panel()!.querySelector("li")?.getBoundingClientRect(); return b ? `${b.top},${b.height}` : ""; };
  const pointed = [size(), row()];
  point(panel()!, false); await pause(500);
  check("off it: closed", !panel());
  if (kind === "ready") {
    at = 155; point(button(), true); await pause(700);
    const tall = size();
    at = 100; await pause(700);
    check("somebody leaves the list under the pointer: it doesn't shrink", names().length === 4 && size() === tall, `${tall} then ${size()}`);
    point(button(), false); await pause(500);
    point(button(), true); await pause(400);
    check("pointed at again: its own size", String([size(), row()]) === String(pointed), size());
    point(button(), false); await pause(500);
  }
  button().click(); await pause(100);
  check("clicked: open", !!panel() && button().getAttribute("aria-pressed") === "true");
  await pause(300);
  const clicked = [size(), row()];
  document.querySelector("[data-stage]")!.dispatchEvent(new MouseEvent("mouseleave")); await pause(500);
  const alone = panel() ? [size(), row()] : [];
  document.querySelector("[data-stage]")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); await pause(500);
  const back = [size(), row()];
  check("the same size and place, pointed at, clicked, with the controls gone and back", new Set([pointed, clicked, alone, back].map(String)).size === 1, [pointed, clicked, alone, back].join(" | "));
  point(button(), true); point(button(), false); await pause(500);
  check("and it stays with the pointer gone", !!panel());
  if (kind === "ready") {
    at = 155; await pause(700);
    check("the scene changes with the film", names().join() === "Marlow Finch,Ines Arbogast,Cato Reyes-Lindqvist,Oskar Bell,Tamsin Oyelaran,Jules Hartnell,Beatrix Nakagawa", names().join());
    at = 5000; await pause(700);
    check("nobody there: said so", /No actors recognized in this scene/.test(panel()!.textContent ?? ""));
    const player = document.querySelector("[data-stage]")!;
    player.dispatchEvent(new MouseEvent("mouseleave")); await pause(100);
    check("nobody there and the controls gone: nothing over the picture", !panel());
    at = 100; await pause(700);
    check("back with the first name, still clicked open", names().length === 4);
    player.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); await pause(100);
    at = 100; await pause(700);
  }
  if (kind === "scanning") {
    at = 900; await pause(700);
    check("not looked at yet: said so", /Identifying the actors/.test(panel()!.textContent ?? ""));
    at = 100; await pause(700);
  }
  const stage = document.querySelector("[data-stage]")!.getBoundingClientRect();
  const box = panel()!.getBoundingClientRect();
  check("inside the player", box.right <= stage.right && box.bottom <= stage.bottom - 60 && box.left >= stage.left, `${Math.round(box.left - stage.left)}..${Math.round(box.right - stage.left)}, to ${Math.round(box.bottom - stage.top)} of ${Math.round(stage.height)}`);
  panel()!.querySelector<HTMLButtonElement>("li button")?.click(); await pause(50);
  check("a person opens their page", opened.length === 1, opened.join());
  button().click(); await pause(100);
  check("clicked again: closed", !panel());
  document.getElementById("results")!.textContent = lines.join("\n");
  (window as unknown as { results: string[] }).results = lines;
}
void run();
