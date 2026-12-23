import { plexJSON } from "../services/plex.js";

/**
 * What a setting can be set to that only Plex can say: its libraries, its
 * collections, its titles. Searched by name for the settings page, and looked
 * up by key for the names of the ones already chosen.
 */
export type ChoiceOf = "library" | "collection" | "title";
export interface PlexChoice {
  key: string;
  name: string;
  /** What tells it from another of the same name: "1984 · Movie". */
  detail: string;
}
export interface ChoiceSource {
  search(of: ChoiceOf, q: string): Promise<PlexChoice[]>;
  named(of: ChoiceOf, keys: string[]): Promise<PlexChoice[]>;
}

const MOST = 20;
const LISTED_MS = 60_000;

interface Entry { ratingKey?: string; key?: string; title?: string; type?: string; year?: number; childCount?: number | string }
type Listing = { MediaContainer?: { Metadata?: Entry[]; Directory?: Entry[]; Hub?: Array<{ type?: string; Metadata?: Entry[] }> } };

const titleChoice = (m: Entry): PlexChoice => ({ key: String(m.ratingKey), name: m.title ?? "Untitled", detail: [m.year, m.type === "show" ? "TV show" : "Movie"].filter(Boolean).join(" · ") });

export function plexChoices(): ChoiceSource {
  /** All the libraries, or all the collections: few enough to list whole, and kept while someone types. */
  const listed = new Map<ChoiceOf, { at: number; list: Promise<PlexChoice[]> }>();
  const list = (of: "library" | "collection"): Promise<PlexChoice[]> => {
    const had = listed.get(of);
    if (had && Date.now() - had.at < LISTED_MS) return had.list;
    const asked = (async () => {
      const sections = ((await plexJSON<Listing>("/library/sections")).MediaContainer?.Directory ?? []).filter((d) => d.type === "movie" || d.type === "show");
      if (of === "library") return sections.map((d) => ({ key: String(d.key), name: d.title ?? "Untitled", detail: d.type === "show" ? "TV shows" : "Movies" }));
      const found = await Promise.all(sections.map(async (d) => {
        const c = (await plexJSON<Listing>(`/library/sections/${d.key}/collections`)).MediaContainer;
        return (c?.Metadata ?? c?.Directory ?? []).filter((m) => m.ratingKey).map((m) => {
          const n = Number(m.childCount);
          return { key: String(m.ratingKey), name: m.title ?? "Untitled", detail: [d.title, n > 0 ? `${n} ${n === 1 ? "title" : "titles"}` : ""].filter(Boolean).join(" · ") };
        });
      }));
      return found.flat().sort((a, b) => a.name.localeCompare(b.name));
    })();
    const mine = { at: Date.now(), list: asked };
    listed.set(of, mine);
    asked.catch(() => { if (listed.get(of) === mine) listed.delete(of); });
    return asked;
  };
  return {
    async search(of, q) {
      const words = q.trim().toLowerCase();
      if (of !== "title") return (await list(of)).filter((c) => c.name.toLowerCase().includes(words));
      if (words.length < 2) return [];
      const hubs = (await plexJSON<Listing>("/hubs/search", { query: q.trim(), limit: String(MOST) })).MediaContainer?.Hub ?? [];
      const found = hubs.filter((h) => h.type === "movie" || h.type === "show").flatMap((h) => h.Metadata ?? []).filter((m) => m.ratingKey && (m.type === "movie" || m.type === "show"));
      // Named as it was typed first, then as Plex has them.
      const near = (m: Entry) => { const t = (m.title ?? "").toLowerCase(); return t === words ? 0 : t.startsWith(words) ? 1 : 2; };
      return [...new Map(found.map((m) => [m.ratingKey, m])).values()].sort((a, b) => near(a) - near(b)).slice(0, MOST).map(titleChoice);
    },
    async named(of, keys) {
      if (of !== "title") return (await list(of)).filter((c) => keys.includes(c.key));
      const out: PlexChoice[] = [];
      // Several are asked for at once, by their keys one after another.
      for (let i = 0; i < keys.length; i += 50) {
        const some = keys.slice(i, i + 50);
        const at = (path: string) => plexJSON<Listing>(path).then((d) => (d.MediaContainer?.Metadata ?? []).map(titleChoice));
        // Not one of them left is an error of Plex's own.
        out.push(...await at(`/library/metadata/${some.join(",")}`).catch((e) => { if (/error: 404/.test(String(e))) return []; throw e; }));
      }
      return out;
    },
  };
}
