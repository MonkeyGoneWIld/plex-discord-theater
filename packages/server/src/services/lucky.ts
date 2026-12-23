/**
 * "I'm Feeling Lucky", beside the search: a title of the owner's choosing,
 * started without its page. Off until the owner turns it on, and what it plays
 * from is theirs too (Settings, Features): the whole library, its movies or
 * shows, some of its libraries or collections, or titles picked one by one.
 *
 * Which title it is, is up to chance; where it starts is not. A show carries on
 * from where whoever pressed it is in it, or starts at its first episode, as
 * the play button on its page would (ShowDetail), and a movie left part way
 * goes on from there.
 */
import { idList } from "./settings-schema.js";
import { onSettings } from "./live-settings.js";
import { LruMap } from "./lru.js";
import { plexJSON } from "./plex.js";
import { sameFileRun } from "./episode-files.js";
import { getProgress, getProgressMany, getShowNextUp, getShowNextUpWithout, isResumable } from "./watch-history.js";

export type LuckySource = "all" | "movies" | "shows" | "libraries" | "collections" | "titles";
/** The ones that play from a list, and the setting it is in. */
const LISTS: Partial<Record<LuckySource, string>> = { libraries: "LUCKY_LIBRARIES", collections: "LUCKY_COLLECTIONS", titles: "LUCKY_TITLES" };

/** What it plays from now; null where there is no button: turned off, or a list with nothing on it. */
export function luckyNow(env: NodeJS.ProcessEnv = process.env): { from: LuckySource; keys: string[] } | null {
  if (!["1", "on", "true", "yes"].includes((env.LUCKY_BUTTON ?? "").trim().toLowerCase())) return null;
  const given = (env.LUCKY_PLAYS ?? "").trim().toLowerCase();
  const from: LuckySource = given === "movies" || given === "shows" || Object.hasOwn(LISTS, given) ? (given as LuckySource) : "all";
  const list = LISTS[from];
  const keys = list ? idList(env[list] ?? "").filter((k) => /^\d{1,12}$/.test(k)) : [];
  return list && !keys.length ? null : { from, keys };
}

/** As Plex lists a title: what is needed of it here. */
export interface LuckyItem {
  ratingKey: string;
  type: string;
  title: string;
  index?: number;
}
type Listing<T> = { MediaContainer?: { Metadata?: T[]; Directory?: T[]; totalSize?: number; size?: number } };

const read = async <T extends LuckyItem>(path: string, params?: Record<string, string>): Promise<{ items: T[]; total: number }> => {
  const { MediaContainer: c } = await plexJSON<Listing<T>>(path, params);
  const items = c?.Metadata ?? [];
  return { items, total: c?.totalSize ?? c?.size ?? items.length };
};
/** The same of something that may have been taken out of Plex since: null then. Plex not answering is another matter. */
const stillThere = <T extends LuckyItem>(path: string, params?: Record<string, string>) => read<T>(path, params).catch((err: unknown) => {
  if (/Plex API error: 404/.test(String(err))) return null;
  throw err;
});
const window_ = (start: number, size: number) => ({ "X-Plex-Container-Start": String(start), "X-Plex-Container-Size": String(size) });

/** How many titles each library has. A few minutes old is no matter: a title is asked for by its place, and asked for again when there is none. */
let sizes: { at: number; of: Promise<Array<{ id: string; type: string; count: number }>> } | null = null;
const SIZES_MS = 5 * 60_000;
onSettings(["PLEX_URL", "PLEX_TOKEN"], () => { sizes = null; });
function libraries(now = Date.now()) {
  if (sizes && now - sizes.at < SIZES_MS) return sizes.of;
  const of = (async () => {
    const { MediaContainer: c } = await plexJSON<Listing<{ key: string; type: string }>>("/library/sections");
    const found = (c?.Directory ?? []).filter((d) => d.type === "movie" || d.type === "show");
    return Promise.all(found.map(async (d) => ({ id: d.key, type: d.type, count: (await read(`/library/sections/${d.key}/all`, window_(0, 0))).total })));
  })();
  const mine = { at: now, of };
  sizes = mine;
  of.catch(() => { if (sizes === mine) sizes = null; });
  return of;
}

type Random = () => number;
const oneOf = <T>(list: readonly T[], random: Random): T | undefined => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

/** The title each person was given last: not the same one twice in a row, where there is another. */
const last = new LruMap<string, string>(500);

/** One title of those it plays from, every one as likely as the next. Null when there is none; undefined when the libraries have changed since they were counted. */
async function draw(from: Exclude<LuckySource, "titles">, keys: string[], not: string | undefined, random: Random): Promise<LuckyItem | null | undefined> {
  if (from === "collections") {
    // One of them gone from Plex leaves the others.
    const lists = await Promise.all(keys.map((k) => stillThere(`/library/collections/${k}/children`)));
    const all = [...new Map(lists.flatMap((l) => l?.items ?? []).map((i) => [i.ratingKey, i])).values()];
    const others = all.filter((i) => i.ratingKey !== not);
    return oneOf(others.length ? others : all, random) ?? null;
  }
  const of = (await libraries()).filter((l) => (from === "libraries" ? keys.includes(l.id) : from === "movies" ? l.type === "movie" : from === "shows" ? l.type === "show" : true));
  const total = of.reduce((n, l) => n + l.count, 0);
  if (!total) return null;
  let had: LuckyItem | undefined;
  // Another draw when it is the one they just had: taking its neighbour gave that one twice its share.
  for (let i = 0; i < 6; i++) {
    let place = Math.min(total - 1, Math.floor(random() * total));
    const library = of.find((l) => {
      if (place < l.count) return true;
      place -= l.count;
      return false;
    })!;
    const item = (await stillThere(`/library/sections/${library.id}/all`, window_(place, 1)))?.items[0];
    if (!item) {
      sizes = null;
      return undefined;
    }
    if (item.ratingKey !== not) return item;
    had = item;
    if (total === 1) break;
  }
  return had;
}

/** With its files, which say when one holds several episodes. */
type Child = LuckyItem & Parameters<typeof sameFileRun>[0][number];
const children = async (ratingKey: string): Promise<Child[]> =>
  (await read<Child>(`/library/metadata/${ratingKey}/children`)).items.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

/** The episode of a season to start: the one they were in last, or the next they haven't watched after it; otherwise the first. */
async function inSeason(userId: string, season: string): Promise<{ ratingKey: string; positionMs: number } | null> {
  const episodes = (await children(season)).filter((e) => e.type === "episode");
  if (!episodes.length) return null;
  const seen = getProgressMany(userId, episodes.slice(0, 500).map((e) => e.ratingKey));
  const latest = Object.values(seen).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (latest && !latest.watched) return { ratingKey: latest.ratingKey, positionMs: latest.positionMs };
  const after = latest ? sameFileRun(episodes, episodes.findIndex((e) => e.ratingKey === latest.ratingKey)).end + 1 : 0;
  const next = episodes.slice(after).find((e) => !seen[e.ratingKey]?.watched) ?? episodes[0]!;
  return { ratingKey: next.ratingKey, positionMs: seen[next.ratingKey]?.watched ? 0 : seen[next.ratingKey]?.positionMs ?? 0 };
}

/** As a movie's own page offers to resume it: far enough in, and not to its end. */
function positionIn(userId: string, ratingKey: string): number {
  const entry = getProgress(userId, ratingKey);
  return entry && isResumable(entry) ? entry.positionMs : 0;
}

/** What to play of it, and from where, for this person. Null when there is nothing of it to play. */
async function startOf(userId: string, item: LuckyItem): Promise<{ ratingKey: string; positionMs: number } | null> {
  if (item.type === "movie" || item.type === "episode") return { ratingKey: item.ratingKey, positionMs: positionIn(userId, item.ratingKey) };
  if (item.type === "season") return inSeason(userId, item.ratingKey);
  if (item.type !== "show") return null;
  let nextUp = await getShowNextUp(userId, item.ratingKey);
  const there = async () => !!nextUp && !!(await stillThere(`/library/metadata/${nextUp.ratingKey}`))?.items.length;
  // The one they were in is gone from Plex, or has another key there now.
  if (nextUp && !(await there())) nextUp = await getShowNextUpWithout(userId, nextUp);
  if (nextUp && (await there())) return { ratingKey: nextUp.ratingKey, positionMs: nextUp.positionMs };
  // Specials are season 0, and no way to begin a show that has any other.
  const seasons = (await children(item.ratingKey)).filter((s) => s.type === "season");
  for (const season of [...seasons.filter((s) => (s.index ?? 0) >= 1), ...seasons.filter((s) => (s.index ?? 0) < 1)]) {
    const first = (await children(season.ratingKey)).find((e) => e.type === "episode");
    if (first) return { ratingKey: first.ratingKey, positionMs: 0 };
  }
  return null;
}

export interface LuckyPick<T extends LuckyItem> {
  /** The movie or episode to play, as Plex has it. */
  item: T;
  /** Where to start in it. */
  positionMs: number;
}

/** How many are tried before giving up: a show with no episodes, or a title gone from Plex, is passed over for another. */
const TRIES = 8;

export async function pickLucky<T extends LuckyItem>(userId: string, now: { from: LuckySource; keys: string[] }, random: Random = Math.random): Promise<LuckyPick<T> | null> {
  let not = last.get(userId);
  // Of the titles picked one by one, those not tried yet, the one they just had after all the others.
  let left = now.keys;
  for (let i = 0; i < TRIES; i++) {
    let drawn: LuckyItem | null | undefined;
    if (now.from === "titles") {
      const others = left.filter((k) => k !== not);
      const key = oneOf(others.length ? others : left, random);
      if (!key) return null;
      left = left.filter((k) => k !== key);
      drawn = (await stillThere(`/library/metadata/${key}`))?.items[0] ?? null;
      if (!drawn) continue;
    } else {
      drawn = await draw(now.from, now.keys, not, random);
      if (drawn === null) return null;
      if (!drawn) continue;
    }
    const start = await startOf(userId, drawn);
    const item = start && (await stillThere<T>(`/library/metadata/${start.ratingKey}`))?.items[0];
    if (start && item) {
      last.set(userId, drawn.ratingKey);
      return { item, positionMs: start.positionMs };
    }
    not = drawn.ratingKey;
  }
  return null;
}

export function forgetLuckyForTests(): void {
  sizes = null;
  last.clear();
}
