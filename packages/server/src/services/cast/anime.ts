/**
 * Anime: a drawn face is nobody's, but a character is known by their drawing.
 * Who they are comes from AniList: every character of the series with a picture,
 * and who gives them their voice in Japanese and in English. What they look
 * like from other sides comes from DeepGHS's character_index (MIT), which has
 * some fifty looks each, as numbers, of the seven thousand best known ones.
 * Which AniList entry a title is, Fribb's anime-lists says (ODbL), by the
 * numbers Plex has of it.
 *
 * Asked only for titles somebody opens, a page at a time and well within what
 * AniList allows; all of it is kept.
 */
import { logEvent } from "../logger.js";
import type { CastStore } from "./store.js";
import { whoIs, wordsOf } from "./subs.js";

const ANILIST = "https://graphql.anilist.co";
const LINKS = "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-mini.json";
const INDEX_AT = "5ee6075ff09f82c27e23f33044b9f9cabaf1e8c3";
const INDEX = `https://huggingface.co/datasets/deepghs/character_index/resolve/${INDEX_AT}`;
const DAY = 24 * 60 * 60_000;
/** A new series is in it within days; the voices of one that is running come in by and by. */
const LINKS_GOOD_MS = 7 * DAY;
const LINKS_MISSED_MS = DAY;
const PEOPLE_GOOD_MS = 21 * DAY;
/** AniList answers thirty questions a minute: one in so long. */
const ASK_EVERY_MS = 2_100;
/** Characters come 25 at a time, the leads first; of a series of a thousand episodes there are hundreds. */
const MOST_PAGES = 14;
/** Other seasons of it, for who isn't credited in this one. */
const MOST_SEASONS = 3;
const MOST_PAGES_OTHER = 2;

export interface Character {
  id: number;
  name: string;
  /** What else they are called. */
  also: string[];
  picture: string | null;
  main: boolean;
  /** Their voices, the first credited of each language. */
  ja: string | null;
  en: string | null;
}
/** One of AniList's entries for a title: this season first. */
export type AnimeIds = readonly number[];

interface Link { anilist_id?: number; type?: string; tvdb_id?: number; season?: { tvdb?: number; tmdb?: number }; themoviedb_id?: { tv?: number; movie?: number[] | number }; imdb_id?: string[] }
/** As little of it as is asked for: AniList's number, what it is, and TheTVDB's, TMDB's and IMDb's. */
type Short = [anilist: number, type: string, tvdb: number | null, season: number | null, tv: number | null, films: number[], imdb: string[]];
interface Kept { at: number; links: Short[] }
let links: Promise<Kept | null> | null = null;

async function linkList(store: CastStore, again = false): Promise<Kept | null> {
  const kept = store.source<Kept>("anime-links", again ? LINKS_MISSED_MS : LINKS_GOOD_MS);
  if (kept) return kept;
  links ??= (async () => {
    const from = Date.now();
    const res = await fetch(LINKS, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`${res.status}`);
    const list = (await res.json()) as Link[];
    const short = list.filter((l) => l.anilist_id).map((l): Short => {
      const films = l.themoviedb_id?.movie;
      return [l.anilist_id!, l.type ?? "", l.tvdb_id ?? null, l.season?.tvdb ?? null, l.themoviedb_id?.tv ?? null, films === undefined ? [] : Array.isArray(films) ? films : [films], l.imdb_id ?? []];
    });
    const now = { at: Date.now(), links: short };
    store.keepSource("anime-links", now);
    logEvent("Cast", "anime list fetched", { titles: short.length, ms: Date.now() - from });
    return now;
  })().catch((err: unknown) => {
    logEvent("Cast", "anime list not fetched", { why: err instanceof Error ? err.message : String(err) });
    return store.source<Kept>("anime-links", 365 * DAY);
  }).finally(() => { links = null; });
  return links;
}

export interface TitleNumbers { kind: "movie" | "episode"; tvdb: number | null; tmdb: number | null; imdb: string | null; season?: number }

/** Which entries of AniList a title is, this season's first; none for one that isn't anime. */
export async function animeOf(store: CastStore, title: TitleNumbers): Promise<AnimeIds> {
  const find = (list: Kept | null) => (list ? matching(list.links, title) : []);
  const found = find(await linkList(store));
  // A title newer than the list, perhaps.
  return found.length ? found : find(await linkList(store, true));
}

export function matching(list: readonly Short[], { kind, tvdb, tmdb, imdb, season }: TitleNumbers): number[] {
  if (kind === "movie") {
    const films = list.filter(([, , , , , movies, ids]) => (tmdb !== null && movies.includes(tmdb)) || (imdb !== null && ids.includes(imdb)));
    const own = films.filter(([, type]) => type === "MOVIE");
    return [...new Set((own.length ? own : films).map(([id]) => id))].slice(0, MOST_SEASONS);
  }
  const all = list.filter(([, , show, , tv]) => (tvdb !== null && show === tvdb) || (tmdb !== null && tv === tmdb));
  // Its specials and films come last, and only where the season itself isn't told.
  const order = ([, type, , s]: Short) => (s === season ? 0 : s === null ? 2 : 3 + Math.abs(s - (season ?? 1))) + (/^(TV|ONA)$/.test(type) ? 0 : 20);
  return [...new Set(all.sort((a, b) => order(a) - order(b)).filter((l, i) => i === 0 || order(l) < 20).map(([id]) => id))].slice(0, MOST_SEASONS);
}

const QUESTION = `query($id:Int,$page:Int){Media(id:$id,type:ANIME){title{romaji english} characters(sort:[ROLE,RELEVANCE,ID],page:$page,perPage:25){pageInfo{hasNextPage} edges{role node{id name{full alternative alternativeSpoiler} image{large}} ja:voiceActors(language:JAPANESE){name{full}} en:voiceActors(language:ENGLISH){name{full}}}}}}`;
interface Named { name?: { full?: string | null } | null }
interface Edge { role?: string; node?: { id?: number; name?: { full?: string | null; alternative?: Array<string | null>; alternativeSpoiler?: Array<string | null> }; image?: { large?: string | null } }; ja?: Named[]; en?: Named[] }
interface Page { titles: string[]; more: boolean; people: Character[] }

let turn: Promise<void> = Promise.resolve();
/** One question after another, never more in a minute than are allowed. */
async function ask(id: number, page: number): Promise<Page> {
  for (let tries = 0; ; tries += 1) {
    const mine = turn;
    let over!: () => void;
    turn = new Promise((r) => { over = r; });
    await mine;
    setTimeout(over, ASK_EVERY_MS).unref();
    const res = await fetch(ANILIST, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ query: QUESTION, variables: { id, page } }), signal: AbortSignal.timeout(15_000) });
    if (res.status === 429 && tries < 3) {
      res.body?.cancel().catch(() => {});
      await new Promise((r) => { setTimeout(r, Math.min(65, Number(res.headers.get("retry-after")) || 30) * 1000).unref(); });
      continue;
    }
    if (!res.ok) throw new Error(`AniList answered ${res.status}`);
    const media = ((await res.json()) as { data?: { Media?: { title?: { romaji?: string; english?: string }; characters?: { pageInfo?: { hasNextPage?: boolean }; edges?: Edge[] } } } }).data?.Media;
    return { titles: [media?.title?.romaji, media?.title?.english].filter((t): t is string => !!t), more: !!media?.characters?.pageInfo?.hasNextPage, people: (media?.characters?.edges ?? []).flatMap(characterOf) };
  }
}

function characterOf({ role, node, ja, en }: Edge): Character[] {
  const name = node?.name?.full?.trim();
  // A narrator has a picture there now and then, and is never to be seen.
  if (!node?.id || !name || /^narrat(or|ion)$/i.test(name)) return [];
  const picture = node.image?.large;
  const voice = (of?: Named[]) => of?.find((v) => v.name?.full)?.name?.full?.trim() ?? null;
  return [{
    id: node.id, name, also: [...(node.name?.alternative ?? []), ...(node.name?.alternativeSpoiler ?? [])].filter((n): n is string => !!n?.trim()),
    picture: picture && !/\/default\./.test(picture) ? picture : null, main: role === "MAIN", ja: voice(ja), en: voice(en),
  }];
}

export interface AnimePeople { titles: string[]; people: Character[] }

/**
 * Everyone in it, the leads of this season first; handed over as they come in
 * (`sofar`), since a long series has a dozen pages of them.
 */
export async function peopleOf(store: CastStore, ids: AnimeIds, sofar: (now: AnimePeople) => void | Promise<void> = () => {}, stopped: () => boolean = () => false): Promise<AnimePeople> {
  const all: AnimePeople = { titles: [], people: [] };
  const had = new Set<number>();
  for (const [turn, id] of ids.entries()) {
    for (let page = 1; page <= (turn ? MOST_PAGES_OTHER : MOST_PAGES) && !stopped(); page += 1) {
      const key = `anilist:${id}:${page}`;
      let got = store.source<Page>(key, PEOPLE_GOOD_MS);
      if (!got) {
        try {
          got = await ask(id, page);
          store.keepSource(key, got);
        } catch (err) {
          // What was kept of it is better than nothing, however old.
          got = store.source<Page>(key, 3650 * DAY);
          if (!got) {
            if (!all.people.length) throw err;
            logEvent("Cast", "AniList did not answer", { id, page, why: err instanceof Error ? err.message : String(err) });
            break;
          }
        }
      }
      if (page === 1) all.titles.push(...got.titles);
      for (const c of got.people) {
        if (had.has(c.id)) continue;
        had.add(c.id);
        // Only a lead of this season is one.
        all.people.push(turn ? { ...c, main: false } : c);
      }
      await sofar(all);
      if (!got.more) break;
    }
  }
  return all;
}

// ─── Other looks of them ──────────────────────────────────────────

/** One character of the collection: its folder, their name there without what it is from, and what it is from. */
type Indexed = [folder: string, name: string, from: string];

async function indexList(store: CastStore): Promise<Indexed[]> {
  const key = `character-index:${INDEX_AT}:all`;
  const kept = store.source<Indexed[]>(key, 3650 * DAY);
  if (kept) return kept;
  const res = await fetch(`${INDEX}/characters.json`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`character_index answered ${res.status}`);
  const list = readIndex((await res.json()) as Parameters<typeof readIndex>[0]);
  store.keepSource(key, list);
  return list;
}
/** Of each only the names: what the collection's pictures of them show is nobody's business here. */
export function readIndex(all: ReadonlyArray<{ hprefix?: string; short_tag?: string; tag?: string; copyright?: string | null }>): Indexed[] {
  return all.flatMap(({ hprefix, short_tag: short, tag, copyright }): Indexed[] => (hprefix && short && tag ? [[`${hprefix}/${short}`, tag, copyright ?? ""]] : []));
}

/** Which folder of the collection is whose, by their names and those of the series. */
export function inIndex(list: readonly Indexed[], { titles, people }: AnimePeople): Map<number, string> {
  const flat = (s: string) => wordsOf(s).join("");
  const names = people.map((c) => [c.name, ...c.also].map(wordsOf).filter((w) => w.length));
  const wanted = titles.map(flat).filter((t) => t.length > 2);
  // A series goes by its own name there, or is the one most of the characters are found in.
  const whole = new Set(names.flatMap((n) => n.filter((w) => w.length > 1).map((w) => [...w].sort().join(" "))));
  const votes = new Map<string, number>();
  for (const [, name, from] of list) if (whole.has([...wordsOf(name.replace(/\(.*$/, ""))].sort().join(" "))) votes.set(from, (votes.get(from) ?? 0) + 1);
  const series = new Set([...votes].filter(([, n]) => n >= 2).map(([from]) => from));
  for (const [, , from] of list) if (from && wanted.some((t) => t === flat(from) || (flat(from).length > 6 && t.startsWith(flat(from))))) series.add(from);
  const out = new Map<number, string>();
  const taken = new Set<string>();
  const own = list.filter(([, , from]) => series.has(from));
  // Their usual selves before any other form of them ("(child)", "(armor)").
  const other = ([, name, from]: Indexed) => [...name.matchAll(/\(([^)]*)\)/g)].some(([, about]) => !flat(from).startsWith(flat(about!)));
  const mains = people.flatMap((c, i) => (c.main ? [i] : []));
  for (const entry of [...own.filter((e) => !other(e)), ...own.filter(other)]) {
    const name = entry[1].replace(/\(.*$/, "").replaceAll("_", " ");
    let who = whoIs(name, names);
    if (who === null) { const w = whoIs(name, mains.map((i) => names[i]!)); if (w !== null) who = mains[w]!; }
    // "Monkey D. Luffy" is their "Luffy Monkey": one has all the words of the other.
    if (who === null) { const w = wordsOf(name); const found = names.flatMap((n, i) => (n.some((x) => x.length > 1 && x.every((y) => w.includes(y))) ? [i] : [])); if (found.length === 1) who = found[0]!; }
    if (who === null || out.has(people[who]!.id) || taken.has(entry[0])) continue;
    out.set(people[who]!.id, entry[0]);
    taken.add(entry[0]);
  }
  return out;
}

/** The numbers in a NumPy file of 32 bit ones, row by row; nothing for any other. */
export function readNpy(bytes: Uint8Array): Float32Array[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 12 || b.toString("latin1", 1, 6) !== "NUMPY") return [];
  const long = b[6]! >= 2;
  const size = long ? b.readUInt32LE(8) : b.readUInt16LE(8);
  const start = (long ? 12 : 10) + size;
  const head = b.toString("latin1", long ? 12 : 10, start);
  const shape = /'shape':\s*\((\d+),\s*(\d+)\)/.exec(head);
  if (!/'descr':\s*'<f4'/.test(head) || !/'fortran_order':\s*False/.test(head) || !shape) return [];
  const [rows, width] = [Number(shape[1]), Number(shape[2])];
  if (b.length < start + rows * width * 4 || width > 4096 || rows > 1000) return [];
  const data = new Float32Array(b.buffer.slice(b.byteOffset + start, b.byteOffset + start + rows * width * 4));
  return Array.from({ length: rows }, (_, r) => data.slice(r * width, (r + 1) * width));
}

/** Looks of those the collection has, as numbers of the same model as anime-faces.ts; asked for once each. */
export async function collectionOf(store: CastStore, found: AnimePeople, each: (person: number, looks: Float32Array[]) => void, stopped: () => boolean = () => false): Promise<number> {
  const folders = [...inIndex(await indexList(store), found)];
  let n = 0;
  const left = [...folders];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (left.length && !stopped()) {
      const [id, folder] = left.shift()!;
      const key = `index:${INDEX_AT}:${folder}`;
      let looks = store.drawn(key);
      if (looks === undefined) {
        try {
          const res = await fetch(`${INDEX}/${folder.split("/").map(encodeURIComponent).join("/")}/feat.npy`, { signal: AbortSignal.timeout(20_000) });
          if (!res.ok) continue;
          store.keepDrawn(key, readNpy(new Uint8Array(await res.arrayBuffer())));
        } catch { continue; }
        // As they are kept: of unit length, which those in the file are not.
        looks = store.drawn(key);
      }
      if (looks?.length) { each(id, looks); n += 1; }
    }
  }));
  return n;
}
