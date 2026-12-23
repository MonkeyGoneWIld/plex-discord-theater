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
import { getProgress, getProgressMany, getShowNextUp, isResumable } from "./watch-history.js";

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
const stillThere = <T extends LuckyItem>(path: string) => read<T>(path).catch((err: unknown) => {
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

/** One title of those it plays from, every one as likely as the next. Null when there is none. */
async function draw(from: Exclude<LuckySource, "titles">, keys: string[], not: string | undefined, random: Random): Promise<LuckyItem | null> {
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
  let place = Math.min(total - 1, Math.floor(random() * total));
  const library = of.find((l) => {
    if (place < l.count) return true;
    place -= l.count;
    return false;
  })!;
  // With its neighbour, which it is when the one there is the one they just had.
  const start = Math.max(0, Math.min(place, library.count - 2));
  const { items } = await read(`/library/sections/${library.id}/all`, window_(start, 2));
  const there = items[place - start] ?? items[0];
  return (there?.ratingKey === not ? items.find((i) => i.ratingKey !== not) : there) ?? there ?? null;
}

const children = async (ratingKey: string): Promise<LuckyItem[]> =>
  (await read(`/library/metadata/${ratingKey}/children`)).items.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

/** The episode of a season to start: the one they are in, or the first they haven't watched; the first when they have watched them all. */
async function inSeason(userId: string, season: string): Promise<{ ratingKey: string; positionMs: number } | null> {
  const episodes = (await children(season)).filter((e) => e.type === "episode");
  if (!episodes.length) return null;
  const seen = getProgressMany(userId, episodes.slice(0, 500).map((e) => e.ratingKey));
  const next = episodes.find((e) => !seen[e.ratingKey]?.watched) ?? episodes[0]!;
  return { ratingKey: next.ratingKey, positionMs: positionIn(userId, next.ratingKey) };
}

function positionIn(userId: string, ratingKey: string): number {
  const entry = getProgress(userId, ratingKey);
  return entry && isResumable(entry) ? entry.positionMs : 0;
}

/** What to play of it, and from where, for this person. Null when there is nothing of it to play. */
async function startOf(userId: string, item: LuckyItem): Promise<{ ratingKey: string; positionMs: number } | null> {
  if (item.type === "movie" || item.type === "episode") return { ratingKey: item.ratingKey, positionMs: positionIn(userId, item.ratingKey) };
  if (item.type === "season") return inSeason(userId, item.ratingKey);
  if (item.type !== "show") return null;
  const nextUp = await getShowNextUp(userId, item.ratingKey);
  // Gone from Plex since they watched it: from the start.
  if (nextUp && (await stillThere(`/library/metadata/${nextUp.ratingKey}`))?.items.length) {
    return { ratingKey: nextUp.ratingKey, positionMs: isResumable(nextUp) ? nextUp.positionMs : 0 };
  }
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
    let drawn: LuckyItem | null;
    if (now.from === "titles") {
      const others = left.filter((k) => k !== not);
      const key = oneOf(others.length ? others : left, random);
      if (!key) return null;
      left = left.filter((k) => k !== key);
      drawn = (await stillThere(`/library/metadata/${key}`))?.items[0] ?? null;
      if (!drawn) continue;
    } else {
      drawn = await draw(now.from, now.keys, not, random);
      if (!drawn) return null;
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
