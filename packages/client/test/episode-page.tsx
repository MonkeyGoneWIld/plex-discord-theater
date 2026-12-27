// Manual/DOM fixture: npm run dev -w packages/client, then open
// /test/episode-page.html, in windows of different widths. An episode's page
// is centred by what can be seen of it: with little in it (one line of
// synopsis, a short title, one picker) it sat left of the middle, in a block
// 860px wide that it didn't fill (27 December). ?show=short, long, pickers or
// title stays on that one. Not part of the production entry.
import { createRoot } from "react-dom/client";
import type { PlexItem } from "../src/lib/api";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const LONG = "Ed and Danielle take stock of the base after the accident, while on Earth the workers' complaints reach the board and Aleida has to choose between the programme and the person who brought her into it. In Moscow, an old promise is called in, and nobody at the table is quite what they said they were.";
const sub = (id: number, title: string) => ({ id, title, language: "English", selected: id === 21, external: true });
const audio = (id: number, title: string) => ({ id, title, language: "English", selected: id === 11 });
const base = { type: "episode", showTitle: "For All Mankind", parentTitle: "Season 4", parentIndex: 4, index: 6, originallyAvailableAt: "2023-12-14", duration: 3_360_000, thumb: "/still", art: null,
  partId: 5, genres: [], directors: [], cast: [], versions: [], ratings: [] };
const EPISODES: Record<string, Record<string, unknown>> = {
  short: { title: "Leningrad", summary: "Unlikely partnerships are formed at a high-stakes international conference.", audioTracks: [audio(11, "English (EAC3 5.1)")], subtitleTracks: [sub(21, "English [Forced] (ASS)"), sub(22, "English, for the hard of hearing, with songs and signs, from the disc's second edition (SRT External)")] },
  long: { title: "Leningrad", summary: LONG, audioTracks: [audio(11, "English (EAC3 5.1)")], subtitleTracks: [sub(21, "English (SRT)")] },
  pickers: { title: "Leningrad", summary: "Short.", audioTracks: [audio(11, "English (EAC3 5.1)"), audio(12, "Japanese (AAC)")], subtitleTracks: [sub(21, "English (SRT)")],
    versions: [{ mediaIndex: 0, label: "1080p HEVC" }, { mediaIndex: 1, label: "4K HEVC HDR" }].map((v) => ({ ...v, partId: 5 + v.mediaIndex, audioTracks: [audio(11, "English (EAC3 5.1)"), audio(12, "Japanese (AAC)")], subtitleTracks: [sub(21, "English (SRT)")] })) },
  title: { title: "The Bloody School Sports Festival at the End of a Very Long Autumn", summary: "Short.", audioTracks: [audio(11, "English")], subtitleTracks: [] },
};
window.fetch = (async (input: RequestInfo | URL) => {
  const p = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
  const key = /\/api\/plex\/meta\/(\w+)/.exec(p)?.[1];
  if (key) return json({ ...base, ratingKey: key, ...EPISODES[key] });
  if (p === "/api/plex-account/status") return json({ linked: false });
  return json({ progress: null, items: [], hubs: [] });
}) as typeof fetch;
// Every picture is this still: the page asks the server for its size of them.
const still = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#574a3c"/><circle cx="80" cy="42" r="18" fill="#c9a07a"/></svg>')}`;
const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
Object.defineProperty(HTMLImageElement.prototype, "src", { ...src, set(this: HTMLImageElement) { src.set!.call(this, still); } });
const set = Element.prototype.setAttribute;
HTMLImageElement.prototype.setAttribute = function (name: string, value: string) { set.call(this, name, name === "src" ? still : value); };

const { MovieDetail } = await import("../src/components/MovieDetail");
const at = document.getElementById("root")!;
const verdict = document.getElementById("verdict")!;
let root = createRoot(at);
const show = async (key: string) => {
  root.unmount();
  root = createRoot(at);
  root.render(<MovieDetail item={{ ratingKey: key, ...base, title: EPISODES[key]!.title } as unknown as PlexItem} isHost onPlay={() => {}} onBack={() => {}} onShowClick={() => {}} onSeasonClick={() => {}} />);
  await wait(900);
};
/** What can be seen of the block: its still, words and buttons, not the boxes around them. */
function seen() {
  const block = at.querySelector("h1")!.closest<HTMLElement>("div[style*='grid-template-areas'], div[style*='flex-direction: column']")!;
  const rects: DOMRect[] = [...block.querySelectorAll("img, button")].map((e) => e.getBoundingClientRect());
  const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) { const r = document.createRange(); r.selectNodeContents(walk.currentNode); rects.push(...r.getClientRects()); }
  const box = block.getBoundingClientRect();
  const on = rects.filter((r) => r.width > 0 && r.right <= box.right + 1);
  const [left, right] = [Math.min(...on.map((r) => r.left)), Math.max(...on.map((r) => r.right))];
  return { left, right, off: Math.round((left + right) / 2 - at.getBoundingClientRect().width / 2), block: Math.round(box.width), still: Math.round(block.querySelector("img")!.getBoundingClientRect().width), overflows: document.documentElement.scrollWidth > innerWidth };
}
const said: string[] = [];
const check = (name: string, ok: boolean, more: unknown) => { said.push(`${ok ? "PASS" : "FAIL"} ${name} (${JSON.stringify(more)})`); verdict.textContent = said.join("\n"); };

async function run() {
  const only = new URLSearchParams(location.search).get("show");
  if (only) { await show(only); verdict.textContent = ""; return; }
  const room = at.getBoundingClientRect().width - 48;
  const wide = innerWidth > 700;
  for (const key of ["short", "long", "pickers", "title"]) {
    await show(key);
    const s = seen();
    if (wide) {
      // As wide as it may be, it is in the middle by itself: its lines just don't all end at the edge.
      const full = s.block >= Math.floor(Math.min(860, room));
      check(`${key}: in the middle of the page`, Math.abs(s.off) <= (full ? 30 : 2) && !s.overflows, s);
      check(`${key}: the still as large as ever`, Math.abs(s.still - Math.min(440, room * 0.52)) <= 6, s.still);
      if (key === "long") check("long: as wide as it was", s.block === Math.round(Math.min(860, room)), s.block);
      if (key === "short") {
        const was = seen();
        [...at.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent!.trim() === "None")?.click(); await wait(100);
        const option = [...document.querySelectorAll<HTMLElement>("*")].find((b) => !b.children.length && b.textContent!.startsWith("English, for the hard"));
        for (const kind of ["mousedown", "mouseup", "click"]) option?.dispatchEvent(new MouseEvent(kind, { bubbles: true }));
        await wait(200);
        const picked = [...at.querySelectorAll("button")].some((b) => b.textContent!.startsWith("English, for the hard"));
        check("short: a track with a longer name doesn't move it", picked && seen().block === was.block && seen().left === was.left, [picked, was.block, seen().block]);
      }
    } else check(`${key}: across a phone`, !s.overflows && s.off === 0 && s.still === Math.round(room + 16), s);
  }
  said.push("done"); verdict.textContent = said.join("\n");
}
void run();
