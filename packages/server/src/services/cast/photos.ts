/**
 * What each of a title's cast looks like: Plex's own photo of them first, and
 * then every other there is. TMDB has several of most actors, over the years;
 * TheTVDB has the character as well, in their costume and make-up. Over 17
 * films, one photo each named the hardest (Guardians of the Galaxy) for a
 * quarter of its faces, and all of them for nearly half.
 */
import { tvdbGet } from "../tvdb.js";
import { dot } from "./grouping.js";
import { nameKey, type CastStore, type Member } from "./store.js";

const TMDB = process.env.TMDB_API_BASE?.replace(/\/$/, "") || "https://api.themoviedb.org/3";
const TMDB_IMAGES = "https://image.tmdb.org/t/p/w342";
const TVDB_IMAGES = "https://artworks.thetvdb.com";
const GOOD_FOR_MS = 60 * 24 * 60 * 60_000;
/** Of one person. */
const MOST_PHOTOS = 14;
/** People asked after, by billing. */
const MOST_PEOPLE = 60;
/** Two photos filed under one name this unlike each other are of two people. */
const SAME_PERSON = 0.25;
/** A picture of a character more like another actor of the title than like their own is filed under the wrong one. */
const SOMEBODY_ELSE = 0.45;

/** Whether there is anywhere but Plex to have photos from. */
export const morePhotosOn = () => !!(process.env.TMDB_API_KEY?.trim() || process.env.TVDB_API_KEY?.trim());

export interface TitleIds { kind: "movie" | "episode"; tmdb: number | null; tvdb: number | null; season?: number; episode?: number }
/** Where to look, by how it can be trusted. */
export interface PhotoUrls { photos: string[]; costume: string[] }

async function tmdb<T>(store: CastStore, path: string): Promise<T | null> {
  const key = process.env.TMDB_API_KEY?.trim();
  const kept = store.source<T>(`tmdb:${path}`, GOOD_FOR_MS);
  if (kept || !key) return kept;
  const url = new URL(TMDB + path);
  url.searchParams.set("api_key", key);
  for (let turn = 0; turn < 3; turn += 1) {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
      if (res.status === 429) {
        await new Promise((r) => { setTimeout(r, Math.min(10, Number(res.headers.get("retry-after")) || 1 + turn) * 1000).unref(); });
        continue;
      }
      if (!res.ok) return null;
      const value = (await res.json()) as T;
      store.keepSource(`tmdb:${path}`, value);
      return value;
    } catch {
      return null;
    }
  }
  return null;
}

interface TmdbCredit { id?: number; name?: string; character?: string; order?: number; profile_path?: string | null }

/** The rest of the cast, whom Plex doesn't list, and where there are photos of everyone. `members` grows. */
export async function morePhotos(store: CastStore, ids: TitleIds, members: Member[]): Promise<Map<number, PhotoUrls>> {
  const urls = new Map<number, PhotoUrls>();
  const of = (i: number) => { const u = urls.get(i) ?? { photos: [], costume: [] }; urls.set(i, u); return u; };
  const at = new Map(members.map((m, i) => [nameKey(m.name), i]));

  const credits = await creditsOf(store, ids);
  const people: Array<{ person: number; id: number }> = [];
  for (const c of credits) {
    if (!c.name || c.id === undefined) continue;
    let i = at.get(nameKey(c.name));
    if (i === undefined) {
      i = members.length;
      members.push({ name: c.name, role: c.character || null, thumb: c.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : null });
      at.set(nameKey(c.name), i);
    } else if (!members[i]!.role && c.character) members[i] = { ...members[i]!, role: c.character };
    people.push({ person: i, id: c.id });
  }
  await eachOf(people.slice(0, MOST_PEOPLE), 6, async ({ person, id }) => {
    const images = await tmdb<{ profiles?: Array<{ file_path?: string; vote_count?: number; vote_average?: number }> }>(store, `/person/${id}/images`);
    for (const p of [...(images?.profiles ?? [])].sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0) || (b.vote_average ?? 0) - (a.vote_average ?? 0)).slice(0, MOST_PHOTOS)) {
      if (p.file_path) of(person).photos.push(TMDB_IMAGES + p.file_path);
    }
  });

  if (ids.tvdb) {
    const path = `/${ids.kind === "movie" ? "movies" : "series"}/${ids.tvdb}/extended`;
    type Character = { name?: string | null; personName?: string | null; peopleType?: string | null; image?: string | null; personImgURL?: string | null };
    type Extended = { data?: { characters?: Character[] } };
    let got = store.source<Extended>(`tvdb:${path}`, GOOD_FOR_MS);
    if (!got) {
      got = (await tvdbGet(path)) as Extended | null;
      // Only what is used of it: a long series' whole record is megabytes.
      if (got?.data) store.keepSource(`tvdb:${path}`, { data: { characters: (got.data.characters ?? []).map(({ name, personName, peopleType, image, personImgURL }) => ({ name, personName, peopleType, image, personImgURL })) } });
    }
    const whole = (u: string) => (/^https?:/.test(u) ? u : TVDB_IMAGES + (u.startsWith("/") ? u : `/${u}`));
    for (const c of got?.data?.characters ?? []) {
      if (!c.personName) continue;
      let i = at.get(nameKey(c.personName));
      if (i === undefined) {
        // In the film and credited nowhere else. Not for a show: its list is of everyone who was ever in it.
        if (ids.kind !== "movie" || !/^(actor|guest star)$/i.test(c.peopleType ?? "") || !(c.image || c.personImgURL)) continue;
        i = members.length;
        members.push({ name: c.personName, role: c.name || null, thumb: whole((c.personImgURL || c.image)!) });
        at.set(nameKey(c.personName), i);
      }
      if (c.image) of(i).costume.push(whole(c.image));
      if (c.personImgURL) of(i).photos.push(whole(c.personImgURL));
    }
  }
  return urls;
}

async function creditsOf(store: CastStore, ids: TitleIds): Promise<TmdbCredit[]> {
  if (!ids.tmdb) return [];
  if (ids.kind === "movie") return (await tmdb<{ cast?: TmdbCredit[] }>(store, `/movie/${ids.tmdb}/credits`))?.cast?.slice(0, MOST_PEOPLE) ?? [];
  if (ids.season === undefined || ids.episode === undefined) return [];
  const c = await tmdb<{ cast?: TmdbCredit[]; guest_stars?: TmdbCredit[] }>(store, `/tv/${ids.tmdb}/season/${ids.season}/episode/${ids.episode}/credits`);
  return [...(c?.cast ?? []), ...(c?.guest_stars ?? [])];
}

/** The photos of one person that are of one person: `own` is Plex's, and the rest are held against it and each other. */
export function trusted(own: readonly Float32Array[], photos: readonly Float32Array[]): Float32Array[] {
  if (own.length + photos.length < 3) return own.length ? [...own, ...photos.filter((p) => own.some((o) => dot(o, p) >= SAME_PERSON))] : [...photos];
  const all = [...own, ...photos];
  return all.filter((v, i) => i < own.length || all.filter((o, j) => j !== i && dot(o, v) >= SAME_PERSON).length >= Math.min(2, all.length - 1));
}

/** A picture of the character, unless it is plainly somebody else of the cast. */
export function inCostume(picture: Float32Array, own: readonly Float32Array[], others: readonly (readonly Float32Array[])[]): boolean {
  const mine = Math.max(-1, ...own.map((o) => dot(o, picture)));
  return !others.some((o) => o.some((v) => { const l = dot(v, picture); return l >= SOMEBODY_ELSE && l > mine; }));
}

export async function eachOf<T>(items: readonly T[], atOnce: number, fn: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: Math.min(atOnce, left.length) }, async () => { while (left.length) await fn(left.shift()!); }));
}
