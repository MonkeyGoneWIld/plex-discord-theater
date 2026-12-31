let sessionToken: string | null = null;

export function setSessionToken(token: string): void {
  sessionToken = token;
}

export function getSessionToken(): string | null {
  return sessionToken;
}

/**
 * Append the session token as a query param.
 *
 * For contexts that cannot send an Authorization header — `<img src>`,
 * `<video src>`, direct navigation. `requireAuth` accepts `?token=` as a
 * fallback for exactly this reason.
 *
 * Several components predate this and carry their own local copy with slightly
 * different signatures; they're deliberately left alone. New callers use this.
 */
export function authUrl(url: string): string {
  const token = getSessionToken();
  if (!token || !url) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

/**
 * Poster URL at the one size the whole app requests.
 *
 * The size has to be shared, because the browser caches by exact URL: a card
 * asking for w=320&h=480 and a detail page asking for the unsized original are
 * two different images, so opening a title re-downloaded a poster that was
 * already on screen a moment earlier — which is why detail posters didn't
 * appear instantly. Everything that renders poster art goes through here.
 */
export function posterThumbUrl(thumb: string): string {
  // Separator has to be worked out rather than assumed: authUrl returns the URL
  // untouched when there's no session token yet, so a hardcoded "&" would append
  // the size to the path instead of the query and the request would 400.
  const withToken = authUrl(thumb);
  const sep = withToken.includes("?") ? "&" : "?";
  return `${withToken}${sep}w=${POSTER_THUMB_W}&h=${POSTER_THUMB_H}`;
}

// The server's cache warmer requests these same sizes ahead of time, so they
// are mirrored in packages/server/src/services/artwork-sizes.ts. Its test fails
// if the two disagree.
export const POSTER_THUMB_W = 400;
export const POSTER_THUMB_H = 600;

/**
 * Cast portraits at the one square size used by both speculative prefetch and
 * the rendered row. Plex otherwise serves the original portrait, which can be
 * several times larger than the circle on screen and cannot share a cache entry
 * with a later sized request.
 */
export function personThumbUrl(thumb: string): string {
  const withToken = authUrl(thumb);
  const sep = withToken.includes("?") ? "&" : "?";
  return `${withToken}${sep}w=${PERSON_THUMB_SIZE}&h=${PERSON_THUMB_SIZE}`;
}

export const PERSON_THUMB_SIZE = 320;

/**
 * Episode-still URL, at 16:9 rather than the poster's 2:3.
 *
 * Asking for the poster size here hands Plex's photo transcoder a portrait box
 * for a landscape frame, so it comes back letterboxed or cropped and is then
 * cropped again by the element. Sized generously enough to stay sharp on a
 * high-DPI display at the largest the end card ever draws it.
 */
export function stillThumbUrl(thumb: string): string {
  const withToken = authUrl(thumb);
  const sep = withToken.includes("?") ? "&" : "?";
  return `${withToken}${sep}w=${STILL_THUMB_W}&h=${STILL_THUMB_H}`;
}

export const STILL_THUMB_W = 880;
export const STILL_THUMB_H = 495;

/**
 * Episode-still URL for a season's episode list, which draws them at card
 * size. The end card's larger one is stillThumbUrl.
 */
export function episodeThumbUrl(thumb: string): string {
  const withToken = authUrl(thumb);
  const sep = withToken.includes("?") ? "&" : "?";
  return `${withToken}${sep}w=${EPISODE_THUMB_W}&h=${EPISODE_THUMB_H}`;
}

export const EPISODE_THUMB_W = 400;
export const EPISODE_THUMB_H = 225;

/**
 * Title-page backdrop URL, at one fixed size shared by the page and the hover
 * prefetch so the two hit the same browser-cache entry.
 *
 * It was the unsized original — often megabytes, sometimes 4K — for an image
 * the page blurs by 20px and darkens to 30%, so none of that detail reached
 * the screen. It was also the last thing a title page finished loading.
 *
 * Stretched across the page, even a very small source is blurred over many of
 * its own pixels, so the size can go almost all the way down. Put through the
 * page's own blur, darkening and fade at 1280 and 1920 wide, 240×135 came
 * within 1/255 of the full-size original on 99% of pixels, for a dark film
 * still and for a bright grid of posters alike. It is a few kilobytes, where
 * 960×540 was 50-80 KB.
 */
export function backdropThumbUrl(art: string): string {
  const withToken = authUrl(art);
  const sep = withToken.includes("?") ? "&" : "?";
  return `${withToken}${sep}w=${BACKDROP_THUMB_W}&h=${BACKDROP_THUMB_H}`;
}

export const BACKDROP_THUMB_W = 240;
export const BACKDROP_THUMB_H = 135;

const BASE = "";

/** An API refusal, with the server's `code` when it gave one ("guild-not-permitted"). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message);
    this.name = "ApiError";
  }
}

async function throwApiError(res: Response, path: string): Promise<never> {
  let message: string | null = null;
  let code: string | null = null;
  try {
    const body = await res.json();
    if (body?.error && typeof body.error === "string") message = body.error;
    if (body?.code && typeof body.code === "string") code = body.code;
  } catch {
    // non-JSON body — use generic message
  }
  throw new ApiError(message ?? `API error ${res.status}: ${path}`, res.status, code);
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;
  return headers;
}

export async function apiGet<T = unknown>(
  path: string,
  options?: { signal?: AbortSignal; /** Told the answer's size, for Stats for nerds. */ onBytes?: (bytes: number) => void },
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: authHeaders(),
    signal: options?.signal,
  });
  if (!res.ok) await throwApiError(res, path);
  if (!options?.onBytes) return res.json();
  const text = await res.text();
  options.onBytes(new TextEncoder().encode(text).length);
  return JSON.parse(text) as T;
}

// Short-lived cache for stable Plex metadata (fetchMeta, fetchChildren, …), so
// navigating back through detail views doesn't refetch what was just shown.
// Not used for anything whose answer changes with user actions (Seerr statuses,
// section listings, search).
const apiCache = new Map<string, { at: number; promise: Promise<unknown> }>();
const API_CACHE_TTL_MS = 5 * 60 * 1000;
const API_CACHE_MAX = 200;

function cachedGet<T = unknown>(path: string): Promise<T> {
  const hit = apiCache.get(path);
  if (hit && Date.now() - hit.at < API_CACHE_TTL_MS) return hit.promise as Promise<T>;
  const promise = apiGet<T>(path);
  // Failures shouldn't stick — drop the entry so the next call retries. Its
  // own entry only: one that failed after it was replaced isn't the one kept.
  promise.catch(() => {
    if (apiCache.get(path)?.promise === promise) apiCache.delete(path);
  });
  apiCache.delete(path); // re-insert at the end so eviction is oldest-first
  apiCache.set(path, { at: Date.now(), promise });
  if (apiCache.size > API_CACHE_MAX) {
    const oldest = apiCache.keys().next().value;
    if (oldest !== undefined) apiCache.delete(oldest);
  }
  return promise;
}

export async function apiPost<T = unknown>(
  path: string,
  body: Record<string, unknown>,
  /** Added to the address and never said in an error: a ticket of Discord's (useDiscord). */
  query?: Record<string, string>,
): Promise<T> {
  const search = query && Object.keys(query).length ? `?${new URLSearchParams(query).toString()}` : "";
  const res = await fetch(`${BASE}${path}${search}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) await throwApiError(res, path);
  return res.json();
}

export async function apiPut<T = unknown>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) await throwApiError(res, path);
  return res.json();
}

export async function apiDelete(path: string): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) await throwApiError(res, path);
}

export interface PlexItem {
  ratingKey: string;
  title: string;
  year?: number;
  /** Release or air date, "YYYY-MM-DD". */
  originallyAvailableAt?: string;
  type: string;
  thumb: string | null;
  index?: number;
  parentIndex?: number;
  parentTitle?: string;
  /** Season rating key for episodes; show rating key for seasons. */
  parentRatingKey?: string;
  /** Show rating key for episodes. */
  grandparentRatingKey?: string;
  showTitle?: string;
  showThumb?: string | null;
  leafCount?: number;
  childCount?: number;
  summary?: string;
  duration?: number;
  /** False for online (Discover) search results that aren't in the library and
   *  can't be played here. Absent/true on everything else. */
  inLibrary?: boolean;
  /** plex:// guid — present on online (Discover) results, used to fetch their
   *  detail metadata. Absent on local library items. */
  guid?: string;
  /** TMDB id — carried on out-of-library collection members (which have no
   *  plex:// guid) so their detail page can drive ratings and the request flow
   *  directly. Absent on library items and Discover search results. */
  tmdbId?: number;
  /** Every episode a multi-episode file plays — see FileEpisode. Carried by a
   *  player item built from metadata; absent everywhere else. */
  fileEpisodes?: FileEpisode[];
}

/**
 * One of the episodes a multi-episode file (S02E18-E19) plays. Plex files each
 * as its own episode pointing at the same file; playing either plays both.
 */
export interface FileEpisode {
  ratingKey: string;
  index: number | null;
  title: string;
}

export interface PlexSection {
  id: string;
  title: string;
  type: string;
}

export interface Genre {
  id: string;
  title: string;
}

export interface StreamTrack {
  id: number;
  title: string;
  codec?: string | null;
  channels?: number | null;
  language?: string | null;
  languageCode?: string | null;
  selected: boolean;
  /**
   * Audio only: the track the file itself marks as its default — what it plays
   * when nobody has chosen, and so the original language for most releases.
   * Unlike `selected`, which a choice made through Plex changes, this is part
   * of the file.
   */
  default?: boolean;
  /**
   * Audio only: in the language the title was made in, as TMDB has it — what
   * "Original language" picks. Absent when that isn't known.
   */
  original?: boolean;
  /**
   * Audio only: for a track tagged with no language, the one the title was made
   * in, when no track is tagged with it — so subtitles shown only over another
   * language don't come up over it.
   */
  assumedLanguageCode?: string;
  /**
   * Subtitles only: this one is text — a sidecar file, or text inside the media
   * file that Plex reads out — so the player draws it itself instead of Plex
   * burning it into the picture. Everyone drawing their own shares one stream.
   *
   * Which is the same thing as saying it can be re-timed. Burned subtitles are
   * pixels in the video frames by the time they arrive; a drawn one is a list
   * of cues with numbers on them, and numbers can have an offset added.
   */
  external?: boolean;
  /**
   * Subtitles only: a file beside the media file rather than a track inside
   * it — downloaded, usually, and not always timed to this cut of the film.
   */
  sidecar?: boolean;
  /**
   * Subtitles only: a PGS subtitle (a Blu-ray's) the player draws itself, from
   * the pictures the server cuts out of the film (PictureSubtitleLayer), rather
   * than one burned in. `external` too.
   */
  picture?: boolean;
}

/**
 * One of the files Plex holds for a title.
 *
 * Best first, so versions[0] is the default — except that a 4K file comes
 * after every lower-resolution copy of the same title, for what it costs to
 * carry (the server's playableVersionOrder). Picked, it plays at 4K.
 *
 * Tracks and part id are per-version: a second file is a different set of audio
 * and subtitle streams with different ids, not the same ones again.
 */
export interface PlexVersion {
  /** Index into Plex's own Media array — what the transcode decision takes. */
  mediaIndex: number;
  partId: number | null;
  /** "4K \u00b7 HEVC \u00b7 5.1", or the name set in Plex if the file has one. */
  label: string;
  resolution: string;
  /** A 4K file. Absent from an older server, which never offered one beside a lower copy. */
  uhd?: boolean;
  previewThumbs: boolean;
  audioTracks: StreamTrack[];
  subtitleTracks: StreamTrack[];
}

/**
 * What playing one particular file of a title actually involves.
 *
 * Part id and stream ids belong to a *file*, not to a title: a second copy of
 * the same film has its own audio and subtitle streams with their own ids.
 * Anything that sets a track, or asks for preview frames, has to go through
 * here rather than through the top-level fields, or it addresses whichever file
 * happens to be first.
 */
export interface ResolvedVersion {
  partId: number | null;
  previewThumbs: boolean;
  audioTracks: StreamTrack[];
  subtitleTracks: StreamTrack[];
}

/**
 * The chosen file's view of a title, or the default when nothing was chosen.
 *
 * Falls back to the top-level fields, which is what an older server sends and
 * what the server itself derives from versions[0] — so an unspecified
 * mediaIndex resolves to exactly the file the server will play.
 */
export function isUhdVersion(v: Pick<PlexVersion, "uhd" | "resolution">): boolean {
  return v.uhd ?? v.resolution === "4K";
}

export function versionOf(meta: PlexMeta, mediaIndex?: number): ResolvedVersion {
  const chosen =
    (mediaIndex != null ? meta.versions?.find((v) => v.mediaIndex === mediaIndex) : null) ??
    meta.versions?.[0] ??
    null;
  return {
    partId: chosen?.partId ?? meta.partId,
    previewThumbs: chosen?.previewThumbs ?? meta.previewThumbs ?? false,
    audioTracks: chosen?.audioTracks ?? meta.audioTracks,
    subtitleTracks: chosen?.subtitleTracks ?? meta.subtitleTracks,
  };
}

/**
 * The file a track belongs to, by its stream id — stream ids belong to one
 * file, so a track names its file. Undefined when no file of the title has any
 * of them; 0 names nothing (the default audio, or no subtitle).
 */
export function mediaIndexHolding(meta: PlexMeta, ...streamIds: Array<number | null | undefined>): number | undefined {
  const ids = streamIds.filter((id): id is number => id != null && id > 0);
  if (!ids.length) return undefined;
  return meta.versions?.find((v) =>
    v.audioTracks.some((t) => ids.includes(t.id)) || v.subtitleTracks.some((t) => ids.includes(t.id)),
  )?.mediaIndex;
}

/** The language of an audio track, as Plex has it ("jpn"); with none chosen, of the one that plays then. Null while it isn't known. */
export function audioLanguage(meta: PlexMeta | null, streamId: number | null | undefined): string | null {
  const tracks = meta ? [...meta.audioTracks, ...(meta.versions ?? []).flatMap((v) => v.audioTracks)] : [];
  const track = tracks.find((t) => !!streamId && t.id === streamId) ?? tracks.find((t) => t.selected) ?? tracks[0];
  return track?.languageCode ?? track?.language ?? null;
}

/** A skippable intro/credits range detected by Plex. */
export interface SkipMarker {
  type: "intro" | "credits";
  /** Seconds — directly comparable to video.currentTime. */
  start: number;
  /** Seconds — the position to seek to when skipping. */
  end: number;
}

export interface PlexMeta {
  ratingKey: string;
  title: string;
  year?: number;
  /** Release or air date, "YYYY-MM-DD". */
  originallyAvailableAt?: string | null;
  /** Milliseconds (raw Plex value) — note markers below are in SECONDS. */
  duration?: number;
  summary?: string;
  /** Cut/edition label ("Director's Cut", "Extended Edition", "IMAX Edition", …)
   *  for a special edition; null/absent for a plain theatrical release. */
  editionTitle?: string | null;
  thumb: string | null;
  /** Show (grandparent) poster for episodes; null/absent for movies. Optional so
   *  a newer client served by an older server degrades to the episode thumb. */
  showThumb?: string | null;
  art: string | null;
  genres: string[];
  type: string;
  /** Episode ancestry, present only for episodes. Lets a client that only has a
   *  ratingKey (a viewer following the room) build a complete PlexItem. */
  index?: number;
  parentIndex?: number;
  parentTitle?: string;
  parentRatingKey?: string;
  grandparentRatingKey?: string;
  showTitle?: string;
  /** Every episode this item's file plays, in order, when that is more than
   *  one (a multi-episode file); absent for everything else. */
  fileEpisodes?: FileEpisode[];
  partId: number | null;
  /** Whether BIF hover-preview frames exist for this item. Optional so a newer
   *  client served by an older server degrades to "no previews". */
  previewThumbs?: boolean;
  audioTracks: StreamTrack[];
  subtitleTracks: StreamTrack[];
  /** The files to choose between, best first. Empty (or absent, from an older
   *  server) when there is only one, which is when no picker is drawn. */
  versions?: PlexVersion[];
  /** Optional so a newer client served by an older server degrades to "no button". */
  markers?: SkipMarker[];
  /** TMDB id — for Seerr season requests on library shows. Optional/nullable. */
  tmdbId?: number | null;
  /** IMDb id (e.g. "tt0111161") — for external ratings. Optional/nullable. */
  imdbId?: string | null;
  /** Ratings reported directly by Plex metadata. */
  ratings?: Ratings | null;
  /** Credits for the Cast & Crew row. Optional so a newer client served by an
   *  older server simply renders no row. */
  cast?: Credit[];
  directors?: Credit[];
  writers?: Credit[];
}

export interface PlexHub {
  hubIdentifier: string;
  title: string;
  type: string;
  items: PlexItem[];
}

export function fetchHome(): Promise<{ hubs: PlexHub[] }> {
  return apiGet("/api/plex/home");
}

export function fetchSections(): Promise<{ sections: PlexSection[] }> {
  return apiGet("/api/plex/sections");
}

export function fetchGenres(sectionId: string): Promise<{ genres: Genre[] }> {
  return apiGet(`/api/plex/sections/${encodeURIComponent(sectionId)}/genres`);
}

export function fetchSectionItems(
  sectionId: string,
  options?: { signal?: AbortSignal; start?: number; size?: number; genre?: string[]; sort?: string },
): Promise<{ items: PlexItem[]; totalSize: number; start: number; size: number }> {
  const params = new URLSearchParams();
  if (options?.start != null) params.set("start", String(options.start));
  if (options?.size != null) params.set("size", String(options.size));
  if (options?.genre && options.genre.length > 0) params.set("genre", options.genre.join(","));
  if (options?.sort) params.set("sort", options.sort);
  const qs = params.toString();
  return apiGet(`/api/plex/sections/${encodeURIComponent(sectionId)}/all${qs ? `?${qs}` : ""}`, options);
}

/**
 * Warm the caches for a title the user looks like they're about to open.
 *
 * Called on card hover (see MovieCard), so by the time the click lands the
 * detail page usually has its data already. Safe to call repeatedly: cachedGet
 * stores the in-flight promise, so a second call during the first request joins
 * it rather than starting another.
 *
 * Errors are swallowed on purpose — this is speculative work for a page the user
 * may never open, and the real fetch will surface any problem properly.
 */
export function prefetchDetail(item: Pick<PlexItem, "ratingKey" | "type" | "inLibrary">): void {
  // Not-in-library results resolve through a different endpoint keyed on guid or
  // tmdbId, and episodes have no related rows — neither is worth speculating on.
  if (item.inLibrary === false) return;
  void fetchMeta(item.ratingKey)
    .then((meta) => {
      // The backdrop goes first: it is the largest image on the page and the
      // only one that needs this metadata before it can even be requested.
      if (meta.art) queueDetailArtwork(backdropThumbUrl(meta.art), true);
      // Director is drawn first, followed by cast. Prime only the first screen
      // or so rather than turning a hover into thirty image requests.
      const seen = new Set<string>();
      for (const person of [...(meta.directors ?? []), ...(meta.cast ?? [])]) {
        if (!person.thumb || seen.has(person.thumb)) continue;
        seen.add(person.thumb);
        queueDetailArtwork(personThumbUrl(person.thumb), true);
        if (seen.size >= DETAIL_CAST_PREFETCH_LIMIT) break;
      }
    })
    .catch(() => {});
  if (item.type === "movie" || item.type === "show") {
    void fetchRelated(item.ratingKey)
      .then((related) => {
        // Collections are above recommendations on the page. Warm their first
        // visible posters specifically; More Like This already benefits from
        // the persistent related-data cache and can load normally below it.
        let queued = 0;
        const seen = new Set<string>();
        for (const collection of related.collections) {
          for (const relatedItem of collection.items) {
            if (!relatedItem.thumb || seen.has(relatedItem.thumb)) continue;
            seen.add(relatedItem.thumb);
            queueDetailArtwork(posterThumbUrl(relatedItem.thumb));
            queued++;
            if (queued >= DETAIL_COLLECTION_PREFETCH_LIMIT) return;
          }
        }
      })
      .catch(() => {});
  }
}

/**
 * Artwork prefetch is intentionally demand-driven rather than part of the
 * server's startup warmer. A deployment therefore does not ask Plex for every
 * portrait and poster in the library; only a title the user rests on is primed.
 * Four concurrent images are enough to fill the visible rows quickly without
 * competing aggressively with navigation or playback.
 */
const DETAIL_CAST_PREFETCH_LIMIT = 12;
const DETAIL_COLLECTION_PREFETCH_LIMIT = 12;
const DETAIL_ARTWORK_CONCURRENCY = 6;
const DETAIL_ARTWORK_QUEUE_LIMIT = 32;
const DETAIL_ARTWORK_MEMORY_LIMIT = 300;
const detailArtworkPriorityQueue: string[] = [];
const detailArtworkQueue: string[] = [];
const detailArtworkSeen = new Set<string>();
let detailArtworkActive = 0;

function trimDetailArtworkMemory(): void {
  while (detailArtworkSeen.size > DETAIL_ARTWORK_MEMORY_LIMIT) {
    const oldest = detailArtworkSeen.values().next().value;
    if (oldest === undefined) break;
    detailArtworkSeen.delete(oldest);
  }
}

function pumpDetailArtwork(): void {
  if (typeof Image === "undefined") return;
  while (
    detailArtworkActive < DETAIL_ARTWORK_CONCURRENCY &&
    (detailArtworkPriorityQueue.length > 0 || detailArtworkQueue.length > 0)
  ) {
    // Portraits are visible above collection shelves and were consistently the
    // last detail-page content to settle, so they may pass queued poster work.
    const url = detailArtworkPriorityQueue.shift() ?? detailArtworkQueue.shift()!;
    const image = new Image();
    detailArtworkActive++;
    const finished = () => {
      image.onload = null;
      image.onerror = null;
      detailArtworkActive--;
      pumpDetailArtwork();
    };
    image.onload = finished;
    image.onerror = () => {
      // A transient failure should be allowed to retry on a future hover.
      detailArtworkSeen.delete(url);
      finished();
    };
    image.decoding = "async";
    image.src = url;
  }
}

function queueDetailArtwork(url: string, priority = false): void {
  if (!url || typeof Image === "undefined" || detailArtworkSeen.has(url)) return;
  // Do not let somebody sweeping across a shelf create an unbounded backlog.
  if (detailArtworkPriorityQueue.length + detailArtworkQueue.length >= DETAIL_ARTWORK_QUEUE_LIMIT) return;
  detailArtworkSeen.add(url);
  trimDetailArtworkMemory();
  (priority ? detailArtworkPriorityQueue : detailArtworkQueue).push(url);
  pumpDetailArtwork();
}

export function searchPlex(
  query: string,
  options?: { signal?: AbortSignal },
): Promise<{ items: PlexItem[]; people?: PersonResult[] }> {
  return apiGet(`/api/plex/search?q=${encodeURIComponent(query)}`, options);
}

export function fetchChildren(ratingKey: string): Promise<{ items: PlexItem[] }> {
  return cachedGet(`/api/plex/children/${encodeURIComponent(ratingKey)}`);
}

/** A collection an item belongs to, with the other members to show alongside it
 *  on a detail page. Server-filtered to small collections only (see
 *  fetchRelated). */
export interface PlexCollection {
  ratingKey: string;
  title: string;
  items: PlexItem[];
}

/** Related rows for a movie/show detail page:
 *  - `collections`: the small collections it belongs to (large ones like
 *    Trending filtered out server-side; the item itself is kept in each row).
 *  - `recommendations`: TMDB's "you might also like" list (the "More Like This"
 *    row), library titles first then out-of-library ones (inLibrary=false, with
 *    a tmdbId for the request flow), excluding anything already in a collection.
 *  Both empty without a server TMDB key where they depend on it. Cached — the
 *  membership and suggestions are stable. */
export function fetchRelated(
  ratingKey: string,
): Promise<{ collections: PlexCollection[]; recommendations: PlexItem[] }> {
  return cachedGet(`/api/plex/collections/${encodeURIComponent(ratingKey)}`);
}

export function fetchMeta(ratingKey: string): Promise<PlexMeta> {
  return cachedGet(`/api/plex/meta/${encodeURIComponent(ratingKey)}`);
}

/** Drop a cached fetchMeta entry — call after mutating what it reports
 *  (e.g. setStreams changes the selected audio/subtitle tracks). */
export function invalidateMeta(ratingKey: string): void {
  apiCache.delete(`/api/plex/meta/${encodeURIComponent(ratingKey)}`);
}

/** fetchMeta past both caches, the bot's as well as this one: for a title
 *  whose file may have been replaced since (selectStreams). The bot keeps
 *  what it fetched, so a fetchMeta after has it too. */
export function fetchFreshMeta(ratingKey: string): Promise<PlexMeta> {
  invalidateMeta(ratingKey);
  return apiGet<PlexMeta>(`/api/plex/meta/${encodeURIComponent(ratingKey)}?fresh=1`);
}

/** Detail metadata for an online (Discover) title, fetched by its plex:// guid. */
export interface DiscoverMeta {
  title: string;
  year: number | null;
  summary: string | null;
  genres: string[];
  /** Runtime in milliseconds, or null. */
  duration: number | null;
  contentRating: string | null;
  type: string;
  /** Proxied poster URL, or null. */
  thumb: string | null;
  /** TMDB id for requesting via Seerr; null if unknown. */
  tmdbId: number | null;
  /** Ratings reported directly by Plex's online metadata provider. */
  ratings?: Ratings | null;
  /** Optional so a newer client served by an older server degrades to no row. */
  cast?: Credit[];
  directors?: Credit[];
  writers?: Credit[];
}

/** One credited person on a title — an actor with their character, or a
 *  director/writer with their job. */
export interface Credit {
  name: string;
  /** Character name for cast; job title for crew. Null when unknown. */
  role: string | null;
  /** Proxied headshot URL, or null when the provider has no photo. */
  thumb: string | null;
}

/** A person as returned by search — enough to render a row and open their page. */
export interface PersonResult {
  name: string;
  thumb: string | null;
}

/** A cast/crew member's page: their details, and what the library has of theirs. */
export interface PersonDetail {
  name: string;
  thumb: string | null;
  biography: string | null;
  /** ISO date, e.g. "1996-02-22". Null when unknown. */
  birthday: string | null;
  deathday: string | null;
  placeOfBirth: string | null;
  /** TMDB's department, e.g. "Acting" or "Directing". */
  knownFor: string | null;
  movies: PlexItem[];
  shows: PlexItem[];
}

/** Keyed by name, which every credit carries — Plex doesn't reliably expose a
 *  tag id on cast entries, and TMDB credits have none at all. */
export function fetchPerson(name: string): Promise<PersonDetail> {
  return cachedGet(`/api/plex/person?name=${encodeURIComponent(name)}`);
}

export function fetchDiscoverMeta(guid: string): Promise<DiscoverMeta> {
  return cachedGet(`/api/plex/discover/meta?guid=${encodeURIComponent(guid)}`);
}

/** Detail metadata for an out-of-library collection/recommendation member, which
 *  carries a TMDB id but no plex:// guid. Same shape as fetchDiscoverMeta so the
 *  external detail page renders it the same way. */
export function fetchTmdbMeta(tmdbId: number, type: "movie" | "show"): Promise<DiscoverMeta> {
  return cachedGet(`/api/plex/tmdb/meta?tmdbId=${tmdbId}&type=${type}`);
}

/** Seerr (Overseerr/Jellyseerr) request integration. `status` is Seerr's
 *  MediaStatus: 2=pending, 3=processing, 4=partially available, 5=available;
 *  null = not requested. `configured` is false when Seerr isn't set up. */
export interface SeerrStatus {
  configured: boolean;
  status: number | null;
}

export type SeerrMediaType = "movie" | "tv";

export function fetchSeerrStatus(tmdbId: number, mediaType: SeerrMediaType): Promise<SeerrStatus> {
  return apiGet(`/api/seerr/status?tmdbId=${tmdbId}&mediaType=${mediaType}`);
}

/** Scores reported by Plex; IMDb is 0–10 and the other sources are percentages. */
export interface Ratings {
  imdb: number | null;
  tmdb: number | null;
  rtCritic: number | null;
  rtAudience: number | null;
}

/** A show's season with its Seerr status (2=pending, 3=processing, 4=partial,
 *  5=available, null=not requested/owned). */
export interface SeerrSeason {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  status: number | null;
  /** TMDB poster file path (e.g. "/abc.jpg"), served via seerrPosterUrl. */
  posterPath?: string | null;
  /** ISO date the season started, or null when TMDB has it listed but
   *  unscheduled — which is the thing `requestable` exists to catch. */
  airDate?: string | null;
  /**
   * Whether requesting this season would actually reach Sonarr.
   *
   * Optional so a newer client served by an older server degrades to the old
   * behaviour (offer anything without a status) rather than offering nothing.
   */
  requestable?: boolean;
}

/** Same-origin proxied URL for a TMDB season poster, or null. */
export function seerrPosterUrl(posterPath: string | null | undefined): string | null {
  return posterPath ? `/api/seerr/poster?path=${encodeURIComponent(posterPath)}` : null;
}

/** One episode of a season as the metadata source lists it, aired or not. */
export interface SeasonEpisode {
  episodeNumber: number;
  name: string;
  overview: string | null;
  /** ISO date, or null when the source lists the episode but hasn't dated it. */
  airDate: string | null;
  /** A URL this server serves — already proxied, whichever source it came from. */
  still: string | null;
  /** Minutes, when the source has it. */
  runtime: number | null;
}

/**
 * Every episode a season is supposed to contain, for working out what's missing.
 *
 * `source` names where the list came from: "tvdb" is preferred because it is
 * what Sonarr monitors, "tmdb" is the fallback, and null means no source could
 * be trusted for this season — in which case `episodes` is empty and the caller
 * shows nothing, which is the right answer rather than a guessed one.
 *
 * Cached: the answer is stable metadata and season pages get revisited.
 */
export function fetchSeasonEpisodes(
  seasonRatingKey: string,
): Promise<{ source: "tvdb" | "tmdb" | null; episodes: SeasonEpisode[] }> {
  return cachedGet(`/api/plex/season-episodes/${seasonRatingKey}`);
}

export interface SeerrTv {
  configured: boolean;
  status: number | null;
  seasons: SeerrSeason[];
}

export function fetchSeerrTv(tmdbId: number): Promise<SeerrTv> {
  return apiGet(`/api/seerr/tv/${tmdbId}`);
}

export function seerrRequest(
  tmdbId: number,
  mediaType: SeerrMediaType,
  seasons?: number[],
): Promise<{ ok: boolean; status: number | null }> {
  return apiPost("/api/seerr/request", { tmdbId, mediaType, ...(seasons ? { seasons } : {}) });
}

/**
 * Resolve the episodes either side of this one. Either may be null — for movies,
 * the first/last episode, and anything unresolvable. All normal answers, not
 * errors. Season rollover is handled server-side (last of a season ↔ first of
 * the next), and both directions come from a single request.
 */
export function fetchSiblingEpisodes(
  ratingKey: string,
): Promise<{
  /** Whether this item sits in a series at all — false for a film. A null
   *  `next` only says there is nothing after it, which is also true of the
   *  last episode of a show. */
  episode: boolean;
  prev: PlexItem | null;
  next: PlexItem | null;
}> {
  return cachedGet(`/api/plex/siblings/${encodeURIComponent(ratingKey)}`);
}

/** A subtitle cue, in seconds — the units video.currentTime is in. */
export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
  /** Drawn at the top of the picture: a sign, mostly. */
  top?: boolean;
  /** The whole line is in italics. */
  italic?: boolean;
}

/** Seconds where every line of a subtitle has come: from, and to — null for
 *  the end of the film. */
export type SubtitleSpan = [number, number | null];

export interface SubtitleAnswer {
  cues: SubtitleCue[];
  complete?: boolean;
  /** While a subtitle inside the file is still being read, for a player that
   *  said where it is: the stretch `cues` is all of, and where every line is
   *  known to be in. */
  from?: number;
  to?: number;
  covered?: SubtitleSpan[];
  /** Names this answer, so the next ask can be told nothing has changed. */
  sig?: string;
  /** Nothing has changed since the answer named `since`: `cues` is empty. */
  unchanged?: boolean;
}

/**
 * Every cue of one sidecar subtitle.
 *
 * Cached, because a roomful of people opening the same episode would otherwise
 * each pull the same file. Stream ids belong to a media part, so the key is
 * already unique across titles.
 *
 * A subtitle inside the media file is read out by Plex, which takes a while
 * the first time: until then the answer says `complete: false`. With `where`
 * — where the player is, and the `sig` of its last answer — it is answered as
 * soon as there are lines for there, with those around it (see SubtitleAnswer);
 * those asks are never cached.
 */
export function fetchSubtitleCues(
  streamId: number,
  /** The title, so a subtitle inside the media file can be read out of it. */
  ratingKey?: string,
  mediaIndex?: number,
  fresh = false,
  where?: { at: number; since?: string },
  /** Told each answer's size as it comes. */
  onBytes?: (bytes: number) => void,
): Promise<SubtitleAnswer> {
  const params = new URLSearchParams();
  if (ratingKey) params.set("ratingKey", ratingKey);
  if (mediaIndex != null && mediaIndex >= 0) params.set("mediaIndex", String(mediaIndex));
  if (where) {
    params.set("at", where.at.toFixed(1));
    if (where.since) params.set("since", where.since);
  }
  const qs = params.toString();
  const path = `/api/plex/subtitles/${encodeURIComponent(String(streamId))}${qs ? `?${qs}` : ""}`;
  return fresh || where ? apiGet(path, { onBytes }) : cachedGet(path);
}

/**
 * How an ASS subtitle is drawn — see the /ass route: as plain lines in the
 * viewer's look, or as its script has it, with the film's fonts.
 */
export type AssStatus =
  | { state: "reading" }
  | { state: "plain" }
  | {
    state: "styled"; v: string; bytes: number;
    /** Each with the stretches of film it is drawn with (lib/subtitleFonts). */
    fonts: Array<{ id: string; name: string; bytes: number; uses?: Array<[number, number]> }>;
  };

export function fetchAssStatus(streamId: number, ratingKey: string, mediaIndex: number | undefined): Promise<AssStatus> {
  return apiGet(`/api/plex/ass/${streamId}?${pgsQuery(ratingKey, mediaIndex, {})}`);
}

/** A typeset ASS subtitle's script, kept by the browser by its `v`. */
export async function fetchAssScript(
  streamId: number, ratingKey: string, mediaIndex: number | undefined, v: string, signal?: AbortSignal,
): Promise<string> {
  const path = assScriptPath(streamId, ratingKey, mediaIndex, v);
  const res = await fetch(`${BASE}${path}`, { headers: authHeaders(), signal });
  if (!res.ok) await throwApiError(res, path);
  return res.text();
}

function assScriptPath(streamId: number, ratingKey: string, mediaIndex: number | undefined, v: string): string {
  return `/api/plex/ass/${streamId}/script?${pgsQuery(ratingKey, mediaIndex, { v })}`;
}

/** The script, if the browser kept it from before — read without going out for it. Null when it didn't. */
export async function cachedAssScript(
  streamId: number, ratingKey: string, mediaIndex: number | undefined, v: string,
): Promise<string | null> {
  try {
    const res = await fetch(`${BASE}${assScriptPath(streamId, ratingKey, mediaIndex, v)}`, {
      headers: authHeaders(), cache: "only-if-cached", mode: "same-origin",
    });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/** A font a film carries, by the hash of its bytes: kept by the browser for good. */
export async function fetchSubtitleFont(id: string, signal?: AbortSignal): Promise<Uint8Array> {
  const path = `/api/plex/subtitle-fonts/${encodeURIComponent(id)}`;
  const res = await fetch(`${BASE}${path}`, { headers: authHeaders(), signal });
  if (!res.ok) await throwApiError(res, path);
  return new Uint8Array(await res.arrayBuffer());
}

/** A font, if the browser kept it from before. Null when it didn't. */
export async function cachedSubtitleFont(id: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(`${BASE}/api/plex/subtitle-fonts/${encodeURIComponent(id)}`, {
      headers: authHeaders(), cache: "only-if-cached", mode: "same-origin",
    });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Where a PGS subtitle's cut out of the film has got to: see the /pgs route. */
export interface PgsStatus {
  pieces: Array<{
    id: number; fromS: number; toS: number | null; bytes: number; done: boolean;
    /** A piece being cut: how far into the film it has read — every line
     *  before it is in its first `bytes`. */
    reachedS?: number | null;
  }>;
  done: boolean;
  failed: string | null;
  /** Names a made subtitle's bytes: its pieces asked for by it are kept by the browser. */
  v?: string | null;
}

function pgsQuery(ratingKey: string, mediaIndex: number | undefined, more: Record<string, string>): string {
  const params = new URLSearchParams({ ratingKey, ...more });
  if (mediaIndex != null && mediaIndex >= 0) params.set("mediaIndex", String(mediaIndex));
  return params.toString();
}

/** A PGS subtitle's pieces; the first ask starts its cut from `at`. */
export function fetchPgsStatus(
  streamId: number, ratingKey: string, mediaIndex: number | undefined, at: number,
): Promise<PgsStatus> {
  return apiGet(`/api/plex/pgs/${streamId}?${pgsQuery(ratingKey, mediaIndex, { at: at.toFixed(1) })}`);
}

/**
 * A piece's bytes from `from` to what has been cut so far. With `v`, all of a
 * made subtitle's piece, which the browser keeps; anything else it doesn't.
 */
export async function fetchPgsBytes(
  streamId: number, ratingKey: string, mediaIndex: number | undefined, piece: number, from: number,
  v: string | null = null, signal?: AbortSignal, onBytes?: (bytes: number) => void,
): Promise<Uint8Array> {
  const path = pgsPiecePath(streamId, ratingKey, mediaIndex, piece, from, v);
  const res = await fetch(`${BASE}${path}`, { headers: authHeaders(), cache: v ? "default" : "no-store", signal });
  if (!res.ok) await throwApiError(res, path);
  if (!onBytes || !res.body) return new Uint8Array(await res.arrayBuffer());
  // Told as they come, for the log.
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    length += value.length;
    onBytes(value.length);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function pgsPiecePath(
  streamId: number, ratingKey: string, mediaIndex: number | undefined, piece: number, from: number, v: string | null,
): string {
  return `/api/plex/pgs/${streamId}/${piece}?${pgsQuery(ratingKey, mediaIndex, { from: String(from), ...(v && { v }) })}`;
}

/**
 * All of a made subtitle's piece, if the browser kept it from before
 * (fetchPgsBytes with `v`) — read without going out for it. Null when it
 * didn't, or can't say.
 */
export async function cachedPgsBytes(
  streamId: number, ratingKey: string, mediaIndex: number | undefined, piece: number, v: string,
): Promise<Uint8Array | null> {
  try {
    const res = await fetch(`${BASE}${pgsPiecePath(streamId, ratingKey, mediaIndex, piece, 0, v)}`, {
      headers: authHeaders(), cache: "only-if-cached", mode: "same-origin",
    });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export function hlsMasterUrl(
  ratingKey: string,
  sessionId: string,
  options?: {
    offset?: number;
    subtitles?: boolean;
    mediaIndex?: number;
    /** The tracks this stream is for. The server applies them to the item under
     *  a lock immediately before starting the transcode, which is what lets
     *  several sets of tracks play at once — see selectTracksForStart. */
    audioStreamId?: number;
    subtitleStreamId?: number;
    /** A viewer's quality ceiling, kbps — see lib/quality.ts. */
    quality?: number;
    /** Where the stream numbers its segments from: one carrying on from another
     *  numbers on past its segments (the server's send-playlist withSequence). */
    seq?: number;
  },
): string {
  const params = new URLSearchParams();
  if (options?.quality) params.set("quality", String(options.quality));
  if (options?.seq && options.seq > 0) params.set("seq", String(Math.floor(options.seq)));
  if (options?.offset != null && options.offset > 0) params.set("offset", String(options.offset));
  // Which file to play, for a title that has more than one. Sent only by the
  // client that chose it — the server remembers it against the session, so a
  // viewer following the room and a later seek both land on the same file
  // without needing to know which one it is. 0 too: it is Plex's first file,
  // often the 4K one, not the server's default, which is the best below 4K.
  if (options?.mediaIndex != null && options.mediaIndex >= 0) {
    params.set("mediaIndex", String(options.mediaIndex));
  }
  if (options?.audioStreamId != null) params.set("audioStreamID", String(options.audioStreamId));
  if (options?.subtitleStreamId != null) {
    params.set("subtitleStreamID", String(options.subtitleStreamId));
  }
  params.set("subtitles", options?.subtitles ? "burn" : "none");
  const qs = params.toString();
  return `/api/plex/hls/${encodeURIComponent(ratingKey)}/${encodeURIComponent(sessionId)}/master.m3u8${qs ? `?${qs}` : ""}`;
}

/**
 * Which file a running session is playing — see the route for why this exists.
 *
 * Deliberately not cached: it is per-session rather than per-title, and it is
 * asked once per session.
 */
export function fetchSessionVersion(
  sessionId: string,
): Promise<{ mediaIndex: number | null }> {
  return apiGet(`/api/plex/hls/session/${encodeURIComponent(sessionId)}/version`);
}

export function setStreams(
  partId: number,
  options: { audioStreamID?: number; subtitleStreamID?: number },
): Promise<{ ok: boolean }> {
  return apiPut(`/api/plex/streams/${partId}`, options);
}

export async function pingSession(
  sessionId: string,
  timeMs?: number,
  playing?: boolean,
  bufferAheadS?: number,
): Promise<{ known: boolean }> {
  const params = new URLSearchParams();
  if (timeMs != null && Number.isFinite(timeMs)) params.set("time", String(Math.round(timeMs)));
  // The server uses this to tell an intentional pause (frozen position, expected)
  // from a stall (frozen position, not expected) so it can nudge Plex's timeline
  // to keep the transcode advancing only in the latter case.
  if (playing != null) params.set("playing", playing ? "1" : "0");
  // Forward buffer in seconds — DIAGNOSTIC only, logged server-side alongside the
  // position so a drain-to-zero is visible in the same place as the transcode head.
  if (bufferAheadS != null && Number.isFinite(bufferAheadS)) {
    params.set("buffer", bufferAheadS.toFixed(1));
  }
  const qs = params.toString();
  const answer = await apiGet<{ known?: boolean } | null>(`/api/plex/hls/ping/${encodeURIComponent(sessionId)}${qs ? `?${qs}` : ""}`);
  // False only for a stream from before the server last started — see the ping
  // in routes/plex.ts.
  return { known: answer?.known !== false };
}

/**
 * `reason` is diagnostic only — the server logs it so a teardown in the log can
 * be traced back to the branch of Player.tsx that asked for it, instead of just
 * showing that a DELETE arrived.
 */
/** The same account's other page has the streams now (useSync, "opened-elsewhere"): this one's closing ends none of them. */
let streamsAreAnothers = false;
export function leaveStreamsRunning(): void {
  streamsAreAnothers = true;
}

export function stopSession(sessionId: string, reason?: string): Promise<void> {
  if (streamsAreAnothers) return Promise.resolve();
  const qs = reason ? `?reason=${encodeURIComponent(reason)}` : "";
  return apiDelete(`/api/plex/hls/session/${encodeURIComponent(sessionId)}${qs}`);
}

/** Fraction of runtime (0-1) at which the Plex server counts a video as watched. */
export async function fetchPlayedThreshold(): Promise<number> {
  const { threshold } = await apiGet<{ threshold: number }>("/api/plex/played-threshold");
  return threshold;
}

/**
 * A watched (or part-watched) item from the current Discord user's history. Shares its item
 * fields with PlexItem so history entries render through MovieCard unchanged;
 * the progress fields are the addition.
 */
export interface HistoryEntry {
  ratingKey: string;
  title: string;
  type: string;
  thumb: string | null;
  showThumb: string | null;
  showTitle: string | null;
  parentTitle: string | null;
  parentIndex: number | null;
  index: number | null;
  year: number | null;
  parentRatingKey: string | null;
  grandparentRatingKey: string | null;
  /** Resume position in milliseconds. */
  positionMs: number;
  /** Total runtime in milliseconds; 0 when Plex reported none. */
  durationMs: number;
  watched: boolean;
  updatedAt: number;
}

export type HistorySaveMode = "all" | "host_only";

export interface HistorySettings {
  saveMode: HistorySaveMode;
}

/** History entries carry nulls where PlexItem wants undefined — bridge the two. */
export function historyEntryToItem(entry: HistoryEntry): PlexItem {
  return {
    ratingKey: entry.ratingKey,
    title: entry.title,
    type: entry.type,
    thumb: entry.thumb,
    ...(entry.showThumb != null && { showThumb: entry.showThumb }),
    ...(entry.showTitle != null && { showTitle: entry.showTitle }),
    ...(entry.parentTitle != null && { parentTitle: entry.parentTitle }),
    ...(entry.parentIndex != null && { parentIndex: entry.parentIndex }),
    ...(entry.index != null && { index: entry.index }),
    ...(entry.year != null && { year: entry.year }),
    ...(entry.parentRatingKey != null && { parentRatingKey: entry.parentRatingKey }),
    ...(entry.grandparentRatingKey != null && { grandparentRatingKey: entry.grandparentRatingKey }),
  };
}

export function fetchContinueWatching(limit?: number): Promise<{ items: HistoryEntry[] }> {
  return apiGet(`/api/history/continue${limit != null ? `?limit=${limit}` : ""}`);
}

export function fetchHistory(
  options?: { limit?: number; offset?: number; q?: string },
): Promise<{ items: HistoryEntry[]; total: number }> {
  const params = new URLSearchParams();
  if (options?.q) params.set("q", options.q);
  if (options?.limit != null) params.set("limit", String(options.limit));
  if (options?.offset != null) params.set("offset", String(options.offset));
  const qs = params.toString();
  return apiGet(`/api/history${qs ? `?${qs}` : ""}`);
}

export function fetchHistorySettings(): Promise<HistorySettings> {
  return apiGet("/api/history/settings");
}

export function updateHistorySettings(saveMode: HistorySaveMode): Promise<HistorySettings> {
  return apiPut("/api/history/settings", { saveMode });
}

/** Saved progress for one item, or null if it's never been played. */
export function fetchProgress(ratingKey: string): Promise<{ progress: HistoryEntry | null }> {
  return apiGet(`/api/history/progress/${encodeURIComponent(ratingKey)}`);
}

/** Where to pick a show back up, or null if it's never been started or is
 *  finished. Ignores Continue Watching dismissals — see the server for why. */
export function fetchShowNextUp(showRatingKey: string): Promise<{ nextUp: HistoryEntry | null }> {
  return apiGet(`/api/history/show/${encodeURIComponent(showRatingKey)}/next-up`);
}

/** Whether the search has an "I'm Feeling Lucky" button: the owner's to turn on. */
export function fetchLucky(): Promise<{ on: boolean }> {
  return apiGet("/api/lucky");
}

/** A title for it to play, and where to start: where this viewer is in it. */
export function pickLucky(): Promise<{ item: PlexItem; positionMs: number }> {
  return apiPost("/api/lucky", {});
}

/** Progress for several items in one request, keyed by rating key. Items never
 *  played are absent from the map rather than null. */
export async function fetchProgressMany(
  ratingKeys: string[],
): Promise<{ entries: Record<string, HistoryEntry> }> {
  // The server takes this many at a time (routes/history.ts): a daily show, or
  // an anime in one long season, has more.
  const AT_A_TIME = 200;
  const groups: string[][] = [];
  for (let i = 0; i < ratingKeys.length; i += AT_A_TIME) groups.push(ratingKeys.slice(i, i + AT_A_TIME));
  const answers = await Promise.all(groups.map((keys) =>
    apiGet<{ entries: Record<string, HistoryEntry> }>(`/api/history/progress?keys=${encodeURIComponent(keys.join(","))}`)));
  return { entries: Object.assign({}, ...answers.map((a) => a.entries)) };
}

/** Forget an item outright — it leaves both History and Continue Watching. */
export function deleteHistoryEntry(ratingKey: string): Promise<void> {
  return apiDelete(`/api/history/entry/${encodeURIComponent(ratingKey)}`);
}

/** Drop an item from Continue Watching only; it stays in History, still
 *  resumable from its detail view. Watching more of it brings the row back. */
export function dismissFromContinueWatching(ratingKey: string): Promise<void> {
  return apiDelete(`/api/history/continue/${encodeURIComponent(ratingKey)}`);
}

/** All of it, or with `q` only what a search of it finds (fetchHistory). */
export function clearHistory(q?: string): Promise<void> {
  return apiDelete(`/api/history${q ? `?q=${encodeURIComponent(q)}` : ""}`);
}

export interface PlexAccountStatus {
  linked: boolean;
  account?: {
    id: string;
    username: string;
    email: string | null;
    thumb: string | null;
    linkedAt: number;
  };
  lastSyncAt: number | null;
  lastSyncError: string | null;
  pending?: { authUrl: string; expiresAt: number };
}

export function fetchPlexAccountStatus(): Promise<PlexAccountStatus> {
  return apiGet("/api/plex-account/status");
}

export function startPlexAccountLink(): Promise<PlexAccountStatus> {
  return apiPost("/api/plex-account/link", {});
}

export function pollPlexAccountLink(): Promise<PlexAccountStatus> {
  return apiGet("/api/plex-account/link");
}

export function syncPlexAccount(): Promise<{
  imported: number;
  removed: number;
  exported: number;
  status: PlexAccountStatus;
}> {
  return apiPost("/api/plex-account/sync", {});
}

export function unlinkPlexAccount(): Promise<void> {
  return apiDelete("/api/plex-account/link");
}

export function fetchPlexWatchlist(): Promise<{ items: PlexItem[] }> {
  return apiGet("/api/plex-account/watchlist");
}

/** Whether a title is on it: by its plex:// id when it isn't in the library. */
export function fetchPlexWatchlistState(
  item: Pick<PlexItem, "ratingKey" | "guid" | "inLibrary">,
): Promise<{ watchlisted: boolean }> {
  if (item.inLibrary === false && item.guid) return apiGet(`/api/plex-account/watchlist/state?guid=${encodeURIComponent(item.guid)}`);
  return apiGet(`/api/plex-account/watchlist/${encodeURIComponent(item.ratingKey)}`);
}

export function setPlexWatchlistState(
  item: Pick<PlexItem, "ratingKey" | "guid">,
  watchlisted: boolean,
): Promise<{ watchlisted: boolean }> {
  return apiPut("/api/plex-account/watchlist", {
    ratingKey: item.ratingKey,
    ...(item.guid ? { guid: item.guid } : {}),
    watchlisted,
  });
}

export function setPlexItemWatched(
  ratingKey: string,
  watched: boolean,
): Promise<{ watched: boolean; progress: HistoryEntry | null; affected: number }> {
  return apiPut(`/api/plex-account/watched/${encodeURIComponent(ratingKey)}`, { watched });
}

export function fetchPlexItemWatchedState(ratingKey: string): Promise<{
  watched: boolean;
  watchedCount: number;
  total: number;
  /** It was different here from what the linked Plex account has, and is now the same. */
  changed?: boolean;
  /** A film's or an episode's saved progress. */
  progress?: HistoryEntry | null;
}> {
  return apiGet(`/api/plex-account/watched/${encodeURIComponent(ratingKey)}`);
}
