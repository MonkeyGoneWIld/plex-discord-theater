// Manual/DOM fixture: npm run dev -w packages/client, then open
// /test/failed-pages.html. What a page says when Plex or Seerr doesn't answer
// (with Retry, rather than "nothing here"), a History search past the titles
// loaded, and Play pressed twice or left with Back (the audit of 23
// December). Verdicts are written above. With ?show=season, show, film,
// series, search or history it stays on that page, to be looked at.
// Not part of the production entry.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { PlexItem } from "../src/lib/api";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = async (body: unknown, ms = 0, status = 200) => {
  await wait(ms);
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
};
/** Paths that fail for now. */
const down = new Set<string>();
const asked: string[] = [];
const entry = (i: number, title = `Film ${i}`) => ({ ratingKey: String(i), title, type: "movie", thumb: null, showThumb: null, showTitle: null, parentTitle: null,
  parentIndex: null, index: null, year: 2000, positionMs: 1, durationMs: 2, watched: true, updatedAt: 1_700_000_000_000 - i * 1000 });
let history = [...Array.from({ length: 250 }, (_, i) => entry(i + 1)), entry(900, "Amélie"), entry(901, "Amélie, the making of")];
const seasons = [{ ratingKey: "s1", title: "Season 1", type: "season", index: 1, thumb: null, leafCount: 2 }, { ratingKey: "s2", title: "Season 2", type: "season", index: 2, thumb: null, leafCount: 2 }];
const meta = { ratingKey: "7", title: "Heat", type: "movie", partId: 5, audioTracks: [{ id: 11, language: "English", selected: true }], subtitleTracks: [], versions: [], genres: [], directors: [], cast: [], thumb: null };
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  const p = url.pathname;
  const method = init?.method ?? "GET";
  asked.push(`${method} ${p}${url.search}`);
  if ([...down].some((d) => p.startsWith(d))) return json({ error: "Plex API error: 500" }, 60, 500);
  if (p === "/api/plex/sections") return json({ sections: [{ id: "1", title: "Movies", type: "movie" }] });
  if (p === "/api/plex/search") return json({ items: [{ ratingKey: "7", title: "Heat", type: "movie", thumb: null }], people: [] }, 60);
  if (p.startsWith("/api/plex/children/")) return json({ items: p.endsWith("/9") ? seasons : [{ ratingKey: "e1", title: "Pilot", type: "episode", index: 1, parentIndex: 1, thumb: null }] }, 60);
  if (p.startsWith("/api/plex/meta/")) return json({ ...meta, ...(p.endsWith("/9") ? { ratingKey: "9", title: "Dark", type: "show" } : {}) }, 60);
  if (/\/streams$|\/api\/plex\/streams/.test(p)) return json({ ok: true }, 400);
  if (p.startsWith("/api/seerr/status")) return json({ configured: true, status: null }, 60);
  if (p.startsWith("/api/seerr/tv")) return json({ configured: true, seasons: [{ seasonNumber: 1, name: "Season 1", episodeCount: 8, status: null }] }, 60);
  if (p === "/api/history/settings") return json({ saveMode: "all" });
  if (p === "/api/history") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const has = (e: { title: string }) => e.title.toLowerCase().includes(q);
    if (method === "DELETE") { history = q ? history.filter((e) => !has(e)) : []; return json({ ok: true }); }
    const found = history.filter(has);
    const from = Number(url.searchParams.get("offset") ?? 0);
    return json({ items: found.slice(from, from + Number(url.searchParams.get("limit") ?? 100)), total: found.length }, 60);
  }
  if (p.startsWith("/api/history")) return json({ items: [], total: 0, entries: {}, progress: null });
  if (p === "/api/plex-account/status") return json({ linked: false });
  return json({ hubs: [], items: [], episodes: [], seasons: [] });
}) as typeof fetch;

const [{ Library }, { SeasonDetail }, { ShowDetail }, { ExternalDetail }, { MovieDetail }] = await Promise.all([import("../src/components/Library"),
  import("../src/components/SeasonDetail"), import("../src/components/ShowDetail"), import("../src/components/ExternalDetail"), import("../src/components/MovieDetail")]);
const nothing = () => {};
const at = document.getElementById("root")!;
let root = createRoot(at);
const show = async (what: ReactNode, ms = 1300) => { root.unmount(); root = createRoot(at); root.render(what); await wait(ms); };
const text = () => at.textContent ?? "";
const button = (name: string) => [...at.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name && !b.disabled);
const press = async (name: string, ms = 1000) => { button(name)?.click(); await wait(ms); };
const type = async (words: string) => {
  const input = at.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, words);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(1200);
};
const said: string[] = [];
const verdict = document.getElementById("verdict")!;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  said.push(ok ? `PASS ${name}` : `FAIL ${name}: got ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  verdict.innerText = said.join("\n");
};
const show9 = { ratingKey: "9", title: "Dark", type: "show", thumb: null } as PlexItem;
const outside = (type: string) => ({ ratingKey: "tmdb:949", title: "Heat", type, thumb: null, tmdbId: 949, inLibrary: false }) as PlexItem;
const library = (section: string) => <Library isHost onSelect={nothing} activeSection={section} onActiveSectionChange={nothing} />;
const PAGES: Record<string, () => Promise<void>> = {
  season: () => { down.add("/api/plex/children/"); return show(<SeasonDetail season={seasons[0] as PlexItem} show={show9} onSelectEpisode={nothing} onBack={nothing} />); },
  show: () => { down.add("/api/plex/children/"); return show(<ShowDetail item={show9} onSelectSeason={nothing} onBack={nothing} />); },
  film: () => { down.add("/api/seerr/"); return show(<ExternalDetail item={outside("movie")} onBack={nothing} />); },
  series: () => { down.add("/api/seerr/"); return show(<ExternalDetail item={outside("show")} onBack={nothing} />); },
  search: async () => { await show(library("home")); down.add("/api/plex/search"); await type("heat"); },
  history: async () => { await show(library("history")); await type("amélie"); },
};
async function run() {
  await PAGES.season();
  check("a season Plex didn't answer for says so", [/Couldn't load the episodes/.test(text()), /No episodes available/.test(text())], [true, false]);
  down.clear();
  await press("Retry");
  check("  and is there after Retry", /Pilot/.test(text()), true);
  await PAGES.show();
  check("a show's seasons too, none of them offered as missing", [/Couldn't load the seasons/.test(text()), /No seasons available|Request seasons/.test(text())], [true, false]);
  down.clear();
  await press("Retry");
  check("  and are there after Retry", [/Season 1/.test(text()), /Couldn't load/.test(text())], [true, false]);
  await PAGES.film();
  check("a film's request status", [/Couldn't check requests/.test(text()), !!button("Request")], [true, false]);
  down.clear();
  await press("Retry");
  check("  and the Request button is back after Retry", !!button("Request"), true);
  check("  no Watchlist button for a title Plex has no id for", /Watchlist/.test(text()), false);
  await PAGES.series();
  check("the seasons to request", /Couldn't load the seasons/.test(text()), true);
  down.clear();
  await press("Retry");
  check("  and they are there after Retry", /Season 1/.test(text()), true);
  await PAGES.search();
  check("a search that failed says so, and claims nothing", [/Couldn't complete the search/.test(text()), /Nothing matches|Searched your full library/.test(text())], [true, false]);
  down.clear();
  await press("Retry");
  check("  and finds it after Retry", /Heat/.test(text()), true);
  await PAGES.history();
  check("a History search finds what isn't loaded, and says how many", [/Amélie, the making of/.test(text()), /2 titles/.test(text()), /Load More/.test(text())], [true, true, false]);
  await press("Forget Filtered History");
  check("  forgetting it asks for all it finds, at once", asked.filter((a) => a.startsWith("DELETE")).map(decodeURIComponent), ["DELETE /api/history?q=amélie"]);
  check("  and shows the rest again", [/250 titles/.test(text()), /Load More \(100 of 250\)/.test(text())], [true, true]);
  await type("film 24");
  check("  a search counts what the whole history has of it", /11 titles/.test(text()), true);
  const played: string[] = [];
  const film = { ratingKey: "7", title: "Heat", type: "movie", thumb: null } as PlexItem;
  await show(<MovieDetail item={film} isHost onPlay={(i) => played.push(i.ratingKey)} onBack={nothing} />, 1500);
  const play = () => [...at.querySelectorAll<HTMLButtonElement>("button")].find((b) => /^Play/.test(b.textContent?.trim() ?? ""));
  play()?.click();
  play()?.click();
  await wait(50);
  check("Play is off while it is starting", play()?.disabled, true);
  await wait(900);
  check("  and pressed twice plays once", played, ["7"]);
  play()?.click();
  await wait(100);
  root.unmount();
  await wait(900);
  check("  left before it started, it doesn't play", played, ["7"]);
  said.unshift(`${said.filter((s) => s.startsWith("PASS")).length} passed, ${said.filter((s) => s.startsWith("FAIL")).length} failed`);
  verdict.innerText = said.join("\n");
}
const only = new URLSearchParams(location.search).get("show");
if (only && PAGES[only]) { verdict.remove(); void PAGES[only](); } else void run();
