/**
 * "Cast in this scene": which of a title's actors are on screen, worked out
 * the first time it is played. Nothing is scanned that nobody watches.
 *
 * Two passes, as far as each can be had. The preview pictures Plex already has
 * of a title say within a second or two, and roughly, who is where in it. The
 * film itself, read by ffmpeg a little ahead of the viewers, then says it for
 * good: two pictures of every second, large enough for a face across a room.
 *
 * It goes as the subtitles do (embedded-subtitles.ts): where the viewers are
 * comes first, what is ready is handed out as it comes, and every answer says
 * which stretches of the film it is good for. A skip somewhere that hasn't
 * been looked at moves the scan there. Two rooms watching two titles take
 * turns. When everybody has left, what there is is kept, and gone on from the
 * next time.
 *
 * Anime goes the same way, with the series' characters in place of actors
 * (anime.ts, drawn.ts). What else is drawn has nobody in it to be told apart.
 */
import { onSettings } from "../live-settings.js";
import { adminHooks, type CastInfo } from "../admin-hooks.js";
import { logEvent } from "../logger.js";
import os from "node:os";
import { checkFfmpeg, ffmpegPath, ffmpegPreviewsOn, localPath, readable } from "../ffmpeg/config.js";
import { hdrClass, hdrPicture, inputArgs, type SourceStream } from "../ffmpeg/plan.js";
import { madePreview } from "../ffmpeg/previews.js";
import { plexFetch, plexJSON } from "../plex.js";
import { idList } from "../settings-schema.js";
import { animeOf, collectionOf, peopleOf, type AnimeIds, type AnimePeople, type Character } from "./anime.js";
import { FaceProcess } from "./face-process.js";
import type { Film } from "./film.js";
import type { Drawn } from "./drawn.js";
import type { Portrait } from "./grouping.js";
import { eachOf, inCostume, morePhotos, morePhotosOn, trusted, type PhotoUrls, type TitleIds } from "./photos.js";
import { MAX_PICTURES_BYTES, Pictures } from "./pictures.js";
import { castFileThere, CastStore, nameKey, toText, toVector, type KeptPerson, type KeptScan, type Member } from "./store.js";
import { joined, type Span } from "./timeline.js";
import type { Fix, ScanResult, Who } from "./title-scan.js";

/** Of the previews, one is looked at every so many seconds of film, or as often as there is one. */
const STEP_S = 4;
/** Handed over together, seconds of film: of its previews, and of the film itself. */
const STRETCH_S = 60;
const FILM_STRETCH_S = 10;
/** So many of those at once where nobody is waiting for them: opening the film takes a moment each time. */
const FAR_STRETCHES = 6;
/** Where a viewer said they are is good for this long. */
const HERE_MS = 20_000;
/** This close to a viewer, seconds, comes first, and has its names at once. */
const NEAR_S = 180;
/** Near a viewer the film waits for that much of the previews. */
const PREVIEWS_FIRST_S = 40;
/** Titles whose pictures are in memory at once. */
const MOST_AT_ONCE = 3;
/** Behind a viewer matters less than ahead of them. */
const BEHIND = 4;
/** What isn't near anybody: the previews, then the film, which takes longer and rests in between, so much of the time it worked. */
const FAR_PREVIEWS = 1e4;
const FAR_FILM = 1e5;
const RESTS = 1;
/** What nobody is watching (left, or the episode after this one) waits for what somebody is. */
const UNWATCHED = 1e6;
/** Everybody gone for this long: what there is is kept, and the title let go. Kept now and then before that, too. */
const LEFT_MS = 60_000;
const SAVE_EVERY_MS = 5 * 60_000;
/** The film can't be read this often: it is left at the previews. */
const FILM_FAILS = 3;
/** The other photos wait for so many pictures of the title, or this long. */
const PHOTOS_AFTER = 100;
const PHOTOS_AFTER_MS = 6_000;
const PHOTOS_MOST_MS = 90_000;
/** ffmpeg's own previews are being made for the seek bar: looked for again. */
const MADE_AGAIN_MS = 4_000;
const MADE_MOST_MS = 15 * 60_000;
/** One that failed isn't tried again for this long. */
const FAILED_FOR_MS = 10 * 60_000;
/** Finished titles kept at hand; the rest are in the store. */
const DONE_KEPT = 30;
/** Cast of a show who may turn up in an episode that doesn't credit them. */
const REGULARS = 40;
/** How sure and how often seen somebody has to be for how they looked to be kept for other titles. */
const LEARN_SURE = 0.85;
const LEARN_WEIGHT = 3;
/** A photo's face turned further than this (0 straight at the camera, 1 from the side). */
const TURNED = 0.5;
/** Stretches of one person this close together are one, once put right by hand. */
const BRIDGE_S = 12;

export type CastState = "starting" | "scanning" | "ready" | "unavailable";
/** Why there is nothing to show: drawn and no anime, no previews in Plex, nobody credited with a photo or none of them recognized, or it went wrong. */
export type CastWhy = "animated" | "no-pictures" | "no-cast" | "failed";

export interface CastProgress {
  /** Pictures looked at, and how much of the title the scan has been through, 0 to 1. */
  pictures: number;
  share: number;
  /** Since it was first asked for. */
  ms: number;
  /** Until the first name was known, and until all of it was in; null until then, and for one kept from before. */
  firstMs: number | null;
  completeMs: number | null;
  /** Kept from an earlier time it was played. */
  kept: boolean;
  source: CastSource | null;
}
/** What it is read from: the film itself, or previews, Plex's or ffmpeg's. */
export type CastSource = "film" | "plex" | "ffmpeg";
export interface CastAnswer {
  on: true;
  state: CastState;
  why?: CastWhy;
  sig: string;
  /** Its characters are what is recognized, each with their voices, and not actors. */
  anime?: true;
  progress: CastProgress;
  /** Left out when nothing changed since `sig`. `people` are the ones recognized, of so many credited. */
  data?: { people: Member[]; credited: number; cast: Array<[person: number, spans: Span[]]>; covered: Span[]; film: Span[] };
}

interface PlexPart { id?: number; key?: string; file?: string; indexes?: string; size?: number; duration?: number; Stream?: SourceStream[] }
interface PlexTitle {
  ratingKey?: string; type?: string; title?: string; duration?: number; index?: number; parentIndex?: number;
  grandparentRatingKey?: string; grandparentTitle?: string; librarySectionID?: number | string;
  Genre?: Array<{ tag?: string }>; Guid?: Array<{ id?: string }>; Role?: Array<{ tag?: string; role?: string; thumb?: string }>;
  Media?: PlexMedia[];
}
interface PlexMedia { width?: number; duration?: number; Part?: PlexPart[] }

interface Job {
  key: string;
  ratingKey: string;
  partId: number;
  state: CastState;
  why?: CastWhy;
  members: Member[];
  /** Anime: which it is for AniList. */
  anime: AnimeIds | null;
  result: ScanResult | null;
  version: number;
  startedAt: number;
  firstMs: number | null;
  completeMs: number | null;
  pictures: number;
  kept: boolean;
  /** For the dashboard: when it was scanned, where that was another time, and what it took then; how much there was to go on from, and how long it was worked at. */
  keptAt: number | null;
  keptMs: number | null;
  from: number;
  workMs: number | null;
  source: CastSource | null;
  viewers: Map<string, { at: number; seen: number }>;
  /** Everything known of it once it is being looked at. */
  work: Work | null;
  failedAt: number;
  /** How often something of it went wrong. */
  wrong: number;
  /** Turned off, or the settings it was started with have changed: what is still on its way is let go. */
  gone: boolean;
}
interface Work {
  /** Null where there are none: then there is only the film. */
  previews: { pictures: Pictures; every: number; samples: number; stretch: number; done: boolean[] } | null;
  film: { from: Film; done: boolean[]; failed: number } | null;
  size: number;
  title: string;
  showKey: string | null;
  stepS: number;
  endS: number;
  looked: number;
  resort: boolean;
  urls: Map<number, PhotoUrls>;
  /** Of anime: its characters, and what the collection has of them, by AniList's number. */
  characters: Character[];
  looks: Map<number, Float32Array[]>;
  photos: Promise<void>;
  photosIn: boolean;
  /** Plex's own photo of each is read: before that, nobody could be named from the film. */
  ownIn: boolean;
  handed: boolean;
  /** What was kept of it before, until it is handed over. */
  had: Uint8Array | null;
  finishing: boolean;
  servedAt: number;
  savedAt: number;
  workMs: number;
}

export interface CastFor { ratingKey: string; partId: number | null; viewer: string; at?: number; since?: string }

/** Off until an administrator turns it on: it takes a lot of the processor. Then in the libraries chosen, or in all of them. */
export function castOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "on", "true", "yes"].includes((env.CAST_IN_SCENE ?? "").trim().toLowerCase());
}
function libraryIn(section: number | string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const chosen = idList(env.CAST_LIBRARIES ?? "");
  return !chosen.length || (section !== undefined && chosen.includes(String(section)));
}

const idOf = (guids: PlexTitle["Guid"], of: string) => {
  const n = Number.parseInt(guids?.find((g) => g.id?.startsWith(`${of}://`))?.id?.slice(of.length + 3) ?? "", 10);
  return Number.isFinite(n) ? n : null;
};

/** Drawn faces are nobody's. */
const animated = (title: PlexTitle | null) => !!title?.Genre?.some((g) => /^(animation|anime)$/i.test(g.tag ?? ""));

/** From the film itself, unless the owner would rather spare the server; then from Plex's previews alone. */
const fromFilm = (env: NodeJS.ProcessEnv = process.env) => (env.CAST_SCAN ?? "").trim().toLowerCase() !== "previews";
let ffmpegThere: Promise<boolean> | null = null;

/** Another version of a title is the same film when it is this close in length, seconds; this wide shows a face as well as any. */
const SAME_LENGTH_S = 1;
const WIDE_ENOUGH = 1200;

/**
 * The subtitles that may say who is speaking (subs.ts): of anime the styled
 * ones, which have it beside every line, and of anything else those for the
 * hard of hearing. Pictures of text say nothing.
 */
export function namedSubtitles(streams: readonly SourceStream[] | undefined, drawn: boolean): number | undefined {
  const text = (streams ?? []).filter((s) => s.streamType === 3 && s.index !== undefined && !s.key && /^(ass|ssa|srt|subrip|mov_text|webvtt|text)$/i.test(s.codec ?? "") && !/sign|song|forced/i.test(`${s.title ?? ""} ${s.displayTitle ?? ""}`) && !s.forced);
  const styled = (s: SourceStream) => /^(ass|ssa)$/i.test(s.codec ?? "");
  const deaf = (s: SourceStream) => !!s.hearingImpaired || /\bsdh\b|\bcc\b/i.test(`${s.title ?? ""} ${s.displayTitle ?? ""}`);
  const english = (s: SourceStream) => s.languageCode === "eng";
  const worth = (s: SourceStream) => (drawn && styled(s) ? 4 : 0) + (english(s) ? 2 : 0) + (deaf(s) ? 1 : 0);
  // In another language the characters' names are written otherwise.
  return text.filter((s) => (drawn && styled(s)) || english(s)).sort((a, b) => worth(b) - worth(a))[0]?.index;
}

/** How ffmpeg gets at the film: on the mount, or else from Plex. Null where it can't be read, or its colours can't be shown. */
async function filmOf(meta: PlexTitle, played: PlexPart, drawn: boolean): Promise<Film | null> {
  if (!fromFilm() || !(await (ffmpegThere ??= checkFfmpeg().then((f) => f.ok)))) return null;
  const lengthOf = (m: PlexMedia, p: PlexPart | undefined) => (p?.duration ?? m.duration ?? 0) / 1000;
  const media = meta.Media ?? [];
  const own = media.find((m) => m.Part?.[0]?.id === played.id);
  // Of a title there in 4K and in 1080p, the smaller one is read in a quarter of the time.
  const same = media.filter((m) => m !== own && m.Part?.length === 1 && own?.Part?.length === 1 && (m.width ?? 0) >= WIDE_ENOUGH && (m.width ?? 0) < (own.width ?? 0)
    && lengthOf(own, played) > 0 && Math.abs(lengthOf(m, m.Part[0]) - lengthOf(own, played)) <= SAME_LENGTH_S);
  const inOrder = [...same.sort((a, b) => a.width! - b.width!).map((m) => m.Part![0]!), played];
  return inOrder.map((p) => readFrom(p, drawn)).find((f) => f !== null) ?? null;
}

function readFrom(part: PlexPart, drawn: boolean): Film | null {
  const hdr = hdrClass(part.Stream?.find((x) => x.streamType === 1));
  // Dolby Vision with nothing underneath: its colours take a GPU to make sense of.
  if (hdr === "DV P5" || hdr === "DV P10.0") return null;
  const local = part.file ? localPath(part.file) : null;
  const base = (process.env.PLEX_URL ?? "").replace(/\/$/, "");
  const from = local && readable(local) ? { local } : part.key && base ? { url: `${base}${part.key}`, token: process.env.PLEX_TOKEN ?? "" } : null;
  const subtitles = namedSubtitles(part.Stream, drawn);
  return from && { ffmpeg: ffmpegPath(), input: inputArgs(from), hdr: hdrPicture(hdr), ...(subtitles === undefined ? {} : { subtitles }), threads: Math.max(2, Math.min(4, Math.floor(os.availableParallelism() / 4))) };
}

const numbersOf = (meta: PlexTitle, show: PlexTitle | null) => {
  const of = show ?? meta;
  return {
    kind: meta.type === "movie" ? "movie" as const : "episode" as const, tmdb: idOf(of.Guid, "tmdb"), tvdb: idOf(of.Guid, "tvdb"),
    imdb: of.Guid?.find((g) => g.id?.startsWith("imdb://"))?.id?.slice(7) ?? null, ...(meta.parentIndex !== undefined ? { season: meta.parentIndex } : {}),
  };
};
const idsOf = (meta: PlexTitle, show: PlexTitle | null): TitleIds => ({
  kind: meta.type === "movie" ? "movie" : "episode", tmdb: idOf((show ?? meta).Guid, "tmdb"), tvdb: idOf((show ?? meta).Guid, "tvdb"),
  ...(meta.parentIndex !== undefined && meta.index !== undefined ? { season: meta.parentIndex, episode: meta.index } : {}),
});

/** What looks at the pictures: a process of its own (face-process.ts), or a test's. */
export type Faces = Pick<FaceProcess, "photos" | "drawings" | "title" | "cast" | "forget" | "previews" | "film" | "save" | "stop">;

/** For the dashboard: how far it is, and what it took. */
function infoOf(job: Job): CastInfo {
  return {
    partId: job.partId, state: job.state, ...(job.why ? { why: job.why } : {}), anime: !!job.anime, source: job.source,
    share: job.work ? shareOf(job.work) : job.state === "ready" ? 1 : 0, from: job.from,
    named: job.result?.cast.length ?? 0, credited: job.members.length, pictures: job.pictures,
    firstMs: job.firstMs, ms: job.keptMs ?? job.completeMs ?? Date.now() - job.startedAt, workMs: job.work?.workMs ?? job.workMs, keptAt: job.keptAt,
  };
}
const detailOf = (job: Job) => ({
  ...(job.anime ? { anime: true } : {}), ...(job.source ? { source: job.source } : {}), ...(job.from > 0 ? { from: Math.round(job.from * 100) } : {}),
});

export class CastScanner {
  readonly store: CastStore;
  readonly #faces: Faces;
  readonly #jobs = new Map<string, Job>();
  /** Which part each title was last asked about with, so that a player needn't ask Plex which it is. */
  readonly #parts = new Map<string, { at: number; meta: Promise<PlexTitle | null> }>();
  #loaded = 0;
  readonly #queue: Array<{ job: Job; go: () => void }> = [];
  #running = false;

  readonly #film: (meta: PlexTitle, part: PlexPart, drawn: boolean) => Promise<Film | null>;
  readonly #tidying: NodeJS.Timeout;

  constructor(store = new CastStore(), faces: (onGone: () => void) => Faces = (onGone) => new FaceProcess(onGone), film = filmOf) {
    this.store = store;
    this.#film = film;
    this.#faces = faces(() => {
      // Whatever it had is gone with it: the titles under way are handed over again, from where they were last kept.
      for (const job of this.#jobs.values()) if (job.work) { job.work.handed = false; this.#goOnFrom(job, job.work); }
    });
    this.#tidying = setInterval(() => { void this.tidy(); }, 15_000);
    this.#tidying.unref();
  }

  /** Who is in the scene, as far as it is known; asked again and again while it is being worked out. Null: not for this title. */
  async answer(ask: CastFor): Promise<CastAnswer | null> {
    if (!castOn()) return null;
    const meta = await this.#meta(ask.ratingKey);
    if (!meta || !libraryIn(meta.librarySectionID)) return null;
    const part = this.#partOf(meta, ask.partId);
    if (!part?.id) return null;
    const key = `${part.id}:${part.size ?? 0}`;
    let job = this.#jobs.get(key);
    if (job && job.why === "failed" && Date.now() - job.failedAt > FAILED_FOR_MS) { this.#jobs.delete(key); job = undefined; }
    if (!job) {
      job = {
        key, ratingKey: ask.ratingKey, partId: part.id, state: "starting", members: [], anime: null, result: null, version: 0, startedAt: Date.now(),
        firstMs: null, completeMs: null, pictures: 0, kept: false, keptAt: null, keptMs: null, from: 0, workMs: null, source: null, viewers: new Map(), work: null, failedAt: 0, wrong: 0, gone: false,
      };
      this.#jobs.set(key, job);
      this.#letGo();
      void this.#start(job, meta, part);
    }
    if (ask.at !== undefined) {
      job.viewers.set(ask.viewer, { at: ask.at, seen: Date.now() });
      // Back again, or somewhere else in it: what waited for somebody to watch goes on.
      if (job.work) void this.#run();
      if (adminHooks.on) adminHooks.castUse({ at: Date.now(), userId: ask.viewer, ratingKey: ask.ratingKey, ...infoOf(job) });
    }
    return this.#answerOf(job, ask.since);
  }

  #answerOf(job: Job, since?: string): CastAnswer {
    const sig = `${job.partId}.${job.startedAt.toString(36)}.${job.version}`;
    return {
      on: true, state: job.state, ...(job.why ? { why: job.why } : {}), sig, ...(job.anime ? { anime: true as const } : {}),
      progress: {
        pictures: job.pictures, share: job.work ? shareOf(job.work) : job.state === "ready" ? 1 : 0,
        ms: Date.now() - job.startedAt, firstMs: job.firstMs, completeMs: job.completeMs, kept: job.kept, source: job.source,
      },
      ...(since === sig ? {} : {
        data: {
          people: (job.result?.cast ?? []).map((c) => job.members[c.person]!),
          credited: job.members.length,
          cast: (job.result?.cast ?? []).map((c, i): [number, Span[]] => [i, c.spans]),
          covered: job.result?.covered ?? [],
          film: job.result?.film ?? [],
        },
      }),
    };
  }

  /** The title as Plex has it, for a few minutes. */
  #meta(ratingKey: string): Promise<PlexTitle | null> {
    const had = this.#parts.get(ratingKey);
    if (had && Date.now() - had.at < 5 * 60_000) return had.meta;
    const meta = plexJSON<{ MediaContainer?: { Metadata?: PlexTitle[] } }>(`/library/metadata/${ratingKey}`, { includeGuids: "1" })
      .then((r) => r.MediaContainer?.Metadata?.[0] ?? null)
      .catch(() => { this.#parts.delete(ratingKey); return null; });
    this.#parts.set(ratingKey, { at: Date.now(), meta });
    if (this.#parts.size > 200) this.#parts.delete(this.#parts.keys().next().value!);
    return meta;
  }

  /** The file being played; where none is named, the first Plex has previews of. */
  #partOf(meta: PlexTitle, partId: number | null): PlexPart | null {
    const parts = (meta.Media ?? []).flatMap((m) => m.Part?.slice(0, 1) ?? []);
    return (partId !== null ? parts.find((p) => p.id === partId) : null) ?? parts.find((p) => p.indexes === "sd") ?? parts[0] ?? null;
  }

  /**
   * Somebody is on a title's page: what its cast look like is read now, so
   * that they are known from the first minute if it is played. Dropped when
   * they move on to another title; the film itself isn't touched.
   */
  async prepare(ratingKey: string, viewer: string): Promise<void> {
    if (!castOn()) return;
    const mine = { ratingKey };
    this.#preparing.set(viewer, mine);
    const stopped = () => this.#preparing.get(viewer) !== mine;
    try {
      const meta = await this.#meta(ratingKey);
      if (stopped() || !meta || !libraryIn(meta.librarySectionID) || (meta.type !== "movie" && meta.type !== "episode")) return;
      const part = this.#partOf(meta, null);
      if (!part?.id || this.store.title(part.id, part.size ?? 0) || this.#jobs.has(`${part.id}:${part.size ?? 0}`)) return;
      const show = meta.type === "episode" && meta.grandparentRatingKey ? await this.#meta(meta.grandparentRatingKey) : null;
      const from = Date.now();
      if (animated(meta) || animated(show)) {
        const anime = await animeOf(this.store, numbersOf(meta, show));
        if (stopped() || !anime.length) return;
        // The leads are what is asked for first when it is played; the rest come in then.
        let had = 0;
        await peopleOf(this.store, anime, async ({ people }) => { had += await this.#readDrawings(people.flatMap((c) => c.picture ?? []), stopped); }, stopped);
        if (had) logEvent("Cast", stopped() ? "characters read ahead, until they moved on" : "characters read ahead", { ratingKey, pictures: had, ms: Date.now() - from });
        return;
      }
      const members = membersOf(meta, show);
      let read = await this.#read(members.flatMap((m) => (m.thumb ? [m.thumb] : [])), stopped);
      if (stopped()) return;
      const urls = await morePhotos(this.store, idsOf(meta, show), members);
      if (stopped()) return;
      read += await this.#read([...urls.values()].flatMap((u) => [...u.costume, ...u.photos]), stopped);
      if (read) logEvent("Cast", stopped() ? "photos read ahead, until they moved on" : "photos read ahead", { ratingKey, photos: read, ms: Date.now() - from });
    } catch (err) {
      logEvent("Cast", "photos not read ahead", { ratingKey, why: err instanceof Error ? err.message : String(err) });
    } finally {
      if (this.#preparing.get(viewer) === mine) this.#preparing.delete(viewer);
    }
  }
  readonly #preparing = new Map<string, { ratingKey: string }>();

  async #start(job: Job, meta: PlexTitle, part: PlexPart): Promise<void> {
    const size = part.size ?? 0;
    try {
      const kept = this.store.title(job.partId, size);
      const show = meta.type === "episode" && meta.grandparentRatingKey ? await this.#meta(meta.grandparentRatingKey) : null;
      const drawn = animated(meta) || animated(show);
      const film = await this.#film(meta, part, drawn);
      // Looked at before there was a key to TMDB or TheTVDB, or a film to read: more of them can be named now.
      if (kept && (kept.drawn || kept.morePhotos || !morePhotosOn()) && (kept.source === "film" || !film)) {
        this.#fromStore(job, kept);
        return;
      }
      if (meta.type !== "movie" && meta.type !== "episode") { this.#stop(job, "no-cast"); return; }
      if (drawn) {
        job.anime = await animeOf(this.store, numbersOf(meta, show));
        if (!job.anime.length) { this.#stop(job, "animated"); return; }
      }
      job.members = drawn ? [] : membersOf(meta, show);
      job.version += 1;
      const turn = this.#turn(job);
      await turn.come;
      try {
        if (job.gone) return;
        // Drawn heads take longer to look at than the film to read: previews would only keep it waiting.
        const got = drawn && film ? null : await this.#pictures(job, part, size, !film);
        if (job.gone) return;
        if (!got && !film) { this.#stop(job, "no-pictures"); return; }
        if (film) job.source = "film";
        await this.#scan(job, meta, show, got, film, size);
      } finally {
        turn.over();
      }
    } catch (err) {
      if (job.gone) return;
      logEvent("Cast", "scan failed", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err) });
      this.#stop(job, "failed");
    }
  }

  /** Only so many titles have their pictures in memory; the one somebody is at first. */
  #turn(job: Job): { come: Promise<void>; over: () => void } {
    const come = new Promise<void>((resolve) => { this.#queue.push({ job, go: resolve }); });
    const next = () => {
      while (this.#loaded < MOST_AT_ONCE && this.#queue.length) {
        this.#queue.sort((a, b) => Number(watched(b.job)) - Number(watched(a.job)) || a.job.startedAt - b.job.startedAt);
        this.#loaded += 1;
        this.#queue.shift()!.go();
      }
    };
    next();
    return { come, over: () => { this.#loaded -= 1; next(); } };
  }

  #stop(job: Job, why: CastWhy): void {
    if (job.work) this.#faces.forget(job.key);
    job.work = null;
    job.state = "unavailable";
    job.why = why;
    job.failedAt = Date.now();
    job.version += 1;
    if (why === "failed") adminHooks.processing({ at: Date.now(), kind: "cast scan", ratingKey: job.ratingKey, ms: Date.now() - job.startedAt, ok: false, detail: detailOf(job) });
  }

  /** The preview file, from Plex; or the one ffmpeg makes for the seek bar where Plex has none. */
  async #pictures(job: Job, part: PlexPart, size: number, wait: boolean): Promise<Pictures | null> {
    const res = await plexFetch(`/library/parts/${job.partId}/indexes/sd`);
    if (res.ok) {
      if (Number(res.headers.get("content-length") ?? 0) > MAX_PICTURES_BYTES) { res.body?.cancel().catch(() => {}); return null; }
      job.source = "plex";
      return Pictures.read(Buffer.from(await res.arrayBuffer()));
    }
    res.body?.cancel().catch(() => {});
    if (res.status !== 404) throw new Error(`Plex answered ${res.status} for the previews`);
    if (!ffmpegPreviewsOn()) return null;
    const { promises: fs } = await import("node:fs");
    for (const from = Date.now(); Date.now() - from < MADE_MOST_MS && !job.gone;) {
      const made = madePreview(job.partId, part.size ?? null) ?? (size ? null : madePreview(job.partId, null));
      if (made) {
        job.source = "ffmpeg";
        return Pictures.read(await fs.readFile(made.file));
      }
      if (!wait) return null;
      await new Promise((r) => { setTimeout(r, MADE_AGAIN_MS).unref(); });
    }
    return null;
  }

  async #scan(job: Job, meta: PlexTitle, show: PlexTitle | null, pictures: Pictures | null, film: Film | null, size: number): Promise<void> {
    const every = pictures ? Math.max(1, Math.round(STEP_S / pictures.interval)) : 1;
    const stepS = pictures ? pictures.interval * every : STEP_S;
    const samples = pictures ? Math.ceil(pictures.count / every) : 0;
    const stretch = Math.max(1, Math.round(STRETCH_S / stepS));
    const endS = Math.max(pictures ? pictures.count * pictures.interval : 0, (meta.duration ?? 0) / 1000);
    const work: Work = {
      previews: pictures && { pictures, every, samples, stretch, done: new Array<boolean>(Math.ceil(samples / stretch)).fill(false) },
      film: film && { from: film, done: new Array<boolean>(Math.max(1, Math.ceil(endS / FILM_STRETCH_S))).fill(false), failed: 0 },
      size, stepS, endS,
      title: show ? `${show.title ?? meta.grandparentTitle ?? ""} · S${meta.parentIndex ?? "?"}E${meta.index ?? "?"} · ${meta.title ?? ""}` : meta.title ?? "",
      showKey: meta.grandparentRatingKey ?? null, looked: 0, resort: false, urls: new Map(), photos: Promise.resolve(), photosIn: false, ownIn: false,
      characters: [], looks: new Map(), handed: false, had: null, finishing: false, servedAt: 0, savedAt: Date.now(), workMs: 0,
    };
    this.#goOnFrom(job, work);
    // Plex's own photo of each is enough to start with, and the faces of the film can be looked for before they are in.
    const start = () => { this.#again(job, work); work.ownIn = true; void this.#run(); };
    const own = job.anime ? null : this.#read(job.members.flatMap((m) => (m.thumb ? [m.thumb] : []))).catch(() => 0).then(start);
    job.work = work;
    job.state = "scanning";
    job.version += 1;
    logEvent("Cast", "scan started", {
      ratingKey: job.ratingKey, partId: job.partId, ...(job.anime ? { anilist: job.anime.join(" ") } : { cast: job.members.length }), from: job.source ?? "", previews: samples, minutes: Math.round(endS / 60),
      ...(work.had ? { goneOnFrom: `${Math.round(shareOf(work) * 100)}%` } : {}), afterMs: Date.now() - job.startedAt,
    });
    work.photos = (own ? own.then(() => this.#otherPhotos(job, work, idsOf(meta, show))) : this.#characters(job, work, start)).catch((err: unknown) => {
      logEvent("Cast", own ? "other photos not read" : "characters not read", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err) });
      // Without a single character there is nobody to look for.
      if (!own && !work.characters.length && !job.gone) this.#end(job, "failed");
    }).finally(() => { work.photosIn = true; });
    await new Promise<void>((done) => { this.#finished.set(job.key, done); void this.#run(); });
  }

  /** What was kept of a title the last time, or nothing. */
  #goOnFrom(job: Job, work: Work): void {
    const had = this.store.unfinished(job.partId, work.size);
    const fits = !!had && had.film.length === (work.film?.done.length ?? 0) && had.previews.length === (work.previews?.done.length ?? 0);
    work.had = fits ? had.scan : null;
    if (work.previews) work.previews.done = fits ? had.previews : work.previews.done.map(() => false);
    if (work.film) work.film.done = fits ? had.film : work.film.done.map(() => false);
    work.looked = fits ? had.pictures : 0;
    job.pictures = work.looked;
    if (!job.result) job.from = fits ? shareOf(work) : 0;
    work.resort = true;
  }
  /** Told when a title is done with, one way or the other. */
  readonly #finished = new Map<string, () => void>();

  async #otherPhotos(job: Job, work: Work, ids: TitleIds): Promise<void> {
    const from = Date.now();
    const had = job.members.length;
    const urls = await morePhotos(this.store, ids, job.members);
    if (job.gone) return;
    if (job.members.length !== had) job.version += 1;
    // Those read before (on its page, in another title) count from the start.
    work.urls = urls;
    this.#again(job, work);
    while (work.looked < PHOTOS_AFTER && Date.now() - from < PHOTOS_AFTER_MS && !job.gone) await new Promise((r) => { setTimeout(r, 150).unref(); });
    if (job.gone) return;
    const read = await this.#read([...job.members.slice(had).flatMap((m) => (m.thumb ? [m.thumb] : [])), ...[...urls.values()].flatMap((u) => [...u.costume, ...u.photos])], () => job.gone);
    this.#again(job, work);
    logEvent("Cast", "other photos read", { ratingKey: job.ratingKey, cast: job.members.length, photos: [...urls.values()].reduce((n, u) => n + u.photos.length, 0), costume: [...urls.values()].reduce((n, u) => n + u.costume.length, 0), new: read, ms: Date.now() - from });
  }

  /**
   * Who is in it, of anime: a page of characters at a time, the leads first,
   * with whom the scan can start; and then what else the collection has of them.
   */
  async #characters(job: Job, work: Work, start: () => void): Promise<void> {
    const from = Date.now();
    const stopped = () => job.gone || job.work !== work;
    let pictures = 0;
    const found = await peopleOf(this.store, job.anime!, async ({ people }) => {
      if (stopped()) return;
      // Two of one name can't be told apart on the list: the more important of them.
      const had = new Set<string>();
      work.characters = people.filter((c) => { const k = nameKey(c.name) || c.name; return !had.has(k) && !!had.add(k); });
      job.members = work.characters.map((c) => ({ name: c.name, role: c.ja ?? c.en, thumb: c.picture, voices: { ja: c.ja, en: c.en } }));
      job.version += 1;
      pictures += await this.#readDrawings(people.flatMap((c) => c.picture ?? []), stopped);
      if (stopped()) return;
      if (work.ownIn) this.#again(job, work); else start();
    }, stopped);
    if (stopped()) return;
    let collected = 0;
    try {
      collected = await collectionOf(this.store, { ...found, people: work.characters }, (id, looks) => { work.looks.set(id, looks); }, stopped);
    } catch (err) {
      // Their own pictures name most of them by themselves.
      logEvent("Cast", "collection not read", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err) });
    }
    if (stopped()) return;
    if (collected) this.#again(job, work);
    logEvent("Cast", "characters read", { ratingKey: job.ratingKey, title: found.titles[0] ?? "", characters: work.characters.length, pictures, inCollection: collected, ms: Date.now() - from });
  }

  /** Pictures of characters not read before, read; how many there were. */
  async #readDrawings(urls: readonly string[], stopped: () => boolean): Promise<number> {
    const fresh = [...new Set(urls)].filter((u) => this.store.drawn(u) === undefined);
    await this.#fetched(fresh, stopped, async (batch) => { for (const [url, looks] of await this.#faces.drawings(batch)) this.store.keepDrawn(url, looks); });
    return fresh.length;
  }

  /** More is known of the cast: who is who is worked out again with the next stretch. */
  #again(job: Job, work: Work): void {
    if (job.gone) return;
    if (work.handed) this.#faces.cast(job.key, this.#who(job, work), this.#fixes(job, work));
    work.resort = true;
  }

  /** Photos not read before, read; how many there were. */
  async #read(urls: readonly string[], stopped: () => boolean = () => false): Promise<number> {
    const fresh = [...new Set(urls)].filter((u) => this.store.photo(u) === undefined);
    await this.#fetched(fresh, stopped, async (batch) => { for (const [url, face] of await this.#faces.photos(batch)) this.store.keepPhoto(url, face); });
    return fresh.length;
  }
  /** Fetched, a dozen at a time, and handed on by the handful. */
  async #fetched(urls: readonly string[], stopped: () => boolean, on: (batch: Array<{ url: string; bytes: Uint8Array }>) => Promise<void>): Promise<void> {
    const got: Array<{ url: string; bytes: Uint8Array }> = [];
    const hand = async (least: number) => { while (got.length >= least && got.length) await on(got.splice(0, 8)); };
    await eachOf(urls, 12, async (url) => {
      if (stopped()) return;
      const bytes = await photoBytes(url);
      if (!bytes) return;
      got.push({ url, bytes });
      await hand(8);
    });
    await hand(1);
  }

  /** Everybody it may be, with what each is called in the film. */
  #who(job: Job, work: Work): Who {
    if (!job.anime) return { portraits: this.#portraits(job), drawn: null, names: job.members.map((m) => (m.role ? m.role.split(/\s*[/|]\s*/) : [])) };
    const drawn = work.characters.map((c, person): Drawn => ({ person, main: c.main, own: c.picture ? this.store.drawn(c.picture) ?? [] : [], looks: work.looks.get(c.id) ?? [] }));
    return { portraits: [], drawn, names: work.characters.map((c) => [c.name, ...c.also]) };
  }

  #portraits(job: Job): Portrait[] {
    const faces = (urls: readonly string[]) => urls.flatMap((u) => { const f = this.store.photo(u); return f ? [f] : []; });
    const read = (urls: readonly string[]) => faces(urls).map((f) => f.vector);
    // A head turned aside is like any other turned the same way: such a photo is held to what a still is (grouping.ts).
    const turned = new Set(job.members.flatMap((m, i) => faces([...(m.thumb ? [m.thumb] : []), ...(job.work?.urls.get(i)?.photos ?? [])]).filter((f) => f.aside > TURNED).map((f) => toText(f.vector))));
    const own = job.members.map((m, i) => trusted(read(m.thumb ? [m.thumb] : []), read(job.work?.urls.get(i)?.photos ?? [])));
    return job.members.flatMap((m, person): Portrait[] => {
      const costume = read(job.work?.urls.get(person)?.costume ?? []).filter((v) => inCostume(v, own[person]!, own.filter((_, i) => i !== person)));
      const aside = (v: Float32Array) => turned.has(toText(v));
      const vectors = own[person]!.filter((v) => !aside(v));
      const stills = [...costume, ...own[person]!.filter(aside), ...this.store.looksOf(m.name)];
      return vectors.length || stills.length ? [{ person, vectors, stills }] : [];
    });
  }

  #fixes(job: Job, work: Work): Fix[] {
    const at = new Map(job.members.map((m, i) => [nameKey(m.name), i]));
    return this.store.fixesFor(work.showKey ?? job.ratingKey).flatMap(({ person, vector }) => {
      const i = person === null ? null : at.get(person);
      return i === undefined ? [] : [{ person: i, vector }];
    });
  }

  /** One stretch after another, whichever matters most just then, until there is none. */
  async #run(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (let next = this.#next(); next; next = this.#next()) {
        const { job, work } = next;
        const from = Date.now();
        try {
          if (!work.handed) {
            await this.#faces.title(job.key, this.#who(job, work), this.#fixes(job, work), work.stepS, work.endS, work.had);
            work.handed = true;
            work.had = null;
          }
          await this.#look(next);
        } catch (err) {
          if (job.gone || !job.work) continue;
          job.wrong += 1;
          logEvent("Cast", "a stretch could not be looked at", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err), turn: job.wrong });
          // Once is an accident; three times is this title, or this machine.
          if (job.wrong >= 3) this.#end(job, "failed");
          continue;
        }
        // Reading the film far ahead of everybody is never in a hurry.
        if (next.film && next.cost >= FAR_FILM) await this.#rest((Date.now() - from) * RESTS);
      }
    } finally {
      this.#running = false;
    }
  }

  /** For so long, or until something near a viewer is wanted. */
  async #rest(ms: number): Promise<void> {
    for (const until = Date.now() + ms; Date.now() < until;) {
      await new Promise((r) => { setTimeout(r, Math.min(200, ms)); });
      const next = this.#next();
      if (!next || next.cost < FAR_PREVIEWS) return;
    }
  }

  #next(): Next | null {
    let best: Next | null = null;
    const now = Date.now();
    for (const job of this.#jobs.values()) {
      const { work } = job;
      if (!work || job.gone || work.finishing) continue;
      const here = [...job.viewers.values()].filter((v) => now - v.seen < HERE_MS).map((v) => v.at);
      const away = (from: number, to: number) => Math.min(...here.map((at) => (to > at ? Math.max(0, from - at) : (at - to) * BEHIND + 1)));
      const consider = (film: boolean, stretch: number, cost: number) => {
        if (!best || cost < best.cost || (cost === best.cost && work.servedAt < best.work.servedAt)) best = { job, work, film, stretch, cost };
      };
      const { previews, film } = work;
      if (previews) {
        const length = previews.stretch * work.stepS;
        previews.done.forEach((done, i) => {
          // Where the film has been read there is nothing left for them to say.
          if (done || (film && filmDone(film.done, i * length, (i + 1) * length))) return;
          const far = here.length ? away(i * length, (i + 1) * length) : 0;
          consider(false, i, !here.length ? UNWATCHED + i : far > NEAR_S ? FAR_PREVIEWS + far : far);
        });
      }
      // The film itself is only read for somebody who is watching it.
      if (film && here.length && work.ownIn) {
        film.done.forEach((done, i) => {
          if (done) return;
          const far = away(i * FILM_STRETCH_S, (i + 1) * FILM_STRETCH_S);
          consider(true, i, far > NEAR_S ? FAR_FILM + far : (previews ? PREVIEWS_FIRST_S : 0) + far);
        });
      }
    }
    return best;
  }

  async #look({ job, work, film, stretch, cost }: Next): Promise<void> {
    const sort = cost < FAR_PREVIEWS || work.resort;
    let got: { ms: number; pictures: number; why: string | null; result: ScanResult | null };
    if (film) {
      // More photos have come in: who is known already is told first, and then the film gone on with.
      if (work.resort && work.looked) {
        const { result } = await this.#faces.previews(job.key, [], { sort: true, done: false });
        if (job.gone || !work.film) return;
        work.resort = false;
        if (result) this.#keep(job, result);
      }
      const { done } = work.film!;
      let many = 1;
      while (cost >= FAR_FILM && many < FAR_STRETCHES && done[stretch + many] === false) many += 1;
      const from = stretch * FILM_STRETCH_S;
      got = await this.#faces.film(job.key, work.film!.from, from, Math.min(many * FILM_STRETCH_S, Math.max(1, work.endS - from)), sort);
      if (job.gone || !work.film) return;
      if (got.why) {
        work.film.failed += 1;
        logEvent("Cast", "the film could not be read", { ratingKey: job.ratingKey, atS: from, why: got.why, turn: work.film.failed });
        if (work.film.failed < FILM_FAILS) { await new Promise((r) => { setTimeout(r, 1000); }); return; }
        // Its previews are what there is, then.
        work.film = null;
        job.source = work.previews ? "plex" : null;
        if (!work.previews) this.#end(job, "failed");
        else this.#done(job, work);
        return;
      }
      work.film.failed = 0;
      done.fill(true, stretch, stretch + many);
    } else {
      const { pictures, every, samples, stretch: length, done } = work.previews!;
      const from = stretch * length;
      const some = Array.from({ length: Math.min(length, samples - from) }, (_, i) => ({ n: from + i, bytes: pictures.jpeg((from + i) * every) }));
      got = await this.#faces.previews(job.key, some, { sort, done: false });
      if (job.gone) return;
      done[stretch] = true;
    }
    if (got.result) work.resort = false;
    work.looked += got.pictures;
    job.pictures = work.looked;
    work.servedAt = Date.now();
    work.workMs += got.ms;
    if (got.result) this.#keep(job, got.result);
    if (Date.now() - work.savedAt > SAVE_EVERY_MS) await this.#save(job, work);
    this.#done(job, work);
  }

  #done(job: Job, work: Work): void {
    if (work.finishing || !(work.film ? work.film.done.every(Boolean) : work.previews!.done.every(Boolean))) return;
    work.finishing = true;
    void this.#finish(job, work);
  }

  /** What there is of a title, to go on from another time. */
  async #save(job: Job, work: Work): Promise<void> {
    work.savedAt = Date.now();
    if (!work.handed || !work.looked) return;
    const done = { previews: [...(work.previews?.done ?? [])], film: [...(work.film?.done ?? [])], pictures: work.looked };
    const scan = await this.#faces.save(job.key).catch(() => null);
    if (scan && !job.gone) this.store.keepUnfinished(job.partId, work.size, { ...done, scan });
  }

  /** Titles everybody has left: kept as far as they are, and let go. */
  async tidy(): Promise<void> {
    for (const job of [...this.#jobs.values()]) {
      const { work } = job;
      if (!work?.film || work.finishing || job.gone || Date.now() - Math.max(job.startedAt, ...[...job.viewers.values()].map((v) => v.seen)) < LEFT_MS) continue;
      // Its previews are gone through all the same: that is quick, and the next time it is there from the start.
      if (work.previews && !work.previews.done.every(Boolean)) continue;
      await this.#save(job, work);
      if (Date.now() - Math.max(0, ...[...job.viewers.values()].map((v) => v.seen)) < LEFT_MS) continue;
      logEvent("Cast", "scan put aside, nobody is watching", { ratingKey: job.ratingKey, share: `${Math.round(shareOf(work) * 100)}%`, workMs: Math.round(work.workMs) });
      job.gone = true;
      this.#faces.forget(job.key);
      this.#jobs.delete(job.key);
      this.#finished.get(job.key)?.();
      this.#finished.delete(job.key);
    }
  }

  #keep(job: Job, result: ScanResult): void {
    job.result = result;
    job.version += 1;
    if (job.firstMs === null && result.cast.length) {
      job.firstMs = Date.now() - job.startedAt;
      logEvent("Cast", "first names", { ratingKey: job.ratingKey, ms: job.firstMs, pictures: job.pictures, names: result.cast.length });
      adminHooks.processing({ at: Date.now(), kind: "cast names", ratingKey: job.ratingKey, ms: job.firstMs, ok: true, detail: { named: result.cast.length, ...detailOf(job) } });
    }
  }

  /** All of it is in: with everyone's photos read, who is who is gone over once more and kept. */
  async #finish(job: Job, work: Work): Promise<void> {
    try {
      await Promise.race([work.photos, new Promise((r) => { setTimeout(r, PHOTOS_MOST_MS).unref(); })]);
      if (job.gone) return;
      if (!work.handed) { work.finishing = false; void this.#run(); return; }
      this.#faces.cast(job.key, this.#who(job, work), this.#fixes(job, work));
      const { result, ms } = await this.#faces.previews(job.key, [], { sort: true, done: true });
      if (job.gone || !result) return;
      work.workMs += ms;
      this.#keep(job, result);
      job.completeMs = Date.now() - job.startedAt;
      const kept: KeptScan = {
        members: job.members, covered: result.covered, film: result.film, source: job.source ?? "plex", pictures: work.looked, tookMs: job.completeMs, morePhotos: morePhotosOn(), ...(job.anime ? { drawn: true as const } : {}),
        found: result.found!.map(({ vector, weight: _w, samples, ...p }): KeptPerson => ({ ...p, vector: toText(vector), samples: samples.length, at: samples[0]?.at ?? null })),
      };
      this.store.keepTitle({ partId: job.partId, size: work.size, ratingKey: job.ratingKey, showKey: work.showKey, title: work.title }, kept, result.found!.map((p) => p.samples.map((x) => x.jpeg)));
      // What a character looks like in one title says nothing of the next one's.
      if (!job.anime) for (const p of result.found!) {
        if (p.person !== null && p.shown && p.sure >= LEARN_SURE && p.weight >= LEARN_WEIGHT) this.store.keepLook(job.members[p.person]!.name, p.vector, p.weight);
      }
      logEvent("Cast", "scan complete", {
        ratingKey: job.ratingKey, from: job.source ?? "", pictures: work.looked, named: result.cast.length, unnamed: result.found!.filter((p) => !p.shown).length, firstMs: job.firstMs ?? "", ms: job.completeMs, workMs: Math.round(work.workMs),
      });
      job.workMs = work.workMs;
      adminHooks.processing({ at: Date.now(), kind: "cast scan", ratingKey: job.ratingKey, ms: job.completeMs, ok: true,
        detail: { named: result.cast.length, credited: job.members.length, frames: work.looked, workS: Math.round(work.workMs / 1000), ...detailOf(job) } });
      this.#end(job);
    } catch (err) {
      if (job.gone || !job.work) return;
      // The process went away with it: all of it again, unless that keeps happening.
      job.wrong += 1;
      work.finishing = false;
      if (job.wrong >= 3) { this.#end(job, "failed"); return; }
      logEvent("Cast", "scan could not be finished", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err) });
      void this.#run();
    }
  }

  #end(job: Job, why?: CastWhy): void {
    if (why) this.#stop(job, why);
    else {
      const nobody = !job.result?.cast.length;
      job.work = null;
      job.state = nobody ? "unavailable" : "ready";
      if (nobody) job.why = "no-cast";
      job.version += 1;
    }
    this.#finished.get(job.key)?.();
    this.#finished.delete(job.key);
  }

  #fromStore(job: Job, kept: KeptScan): void {
    job.members = kept.members;
    job.result = resultOf(kept);
    job.kept = true;
    job.keptAt = this.store.row(job.partId)?.at ?? null;
    job.keptMs = kept.tookMs;
    if (kept.drawn) job.anime = [];
    job.source = kept.source;
    job.pictures = kept.pictures;
    job.state = job.result.cast.length ? "ready" : "unavailable";
    if (job.state === "unavailable") job.why = "no-cast";
    job.version += 1;
  }

  /** Finished ones nobody has asked after for longest go; they are in the store. */
  #letGo(): void {
    const done = [...this.#jobs.values()].filter((j) => !j.work && j.state !== "starting");
    for (const j of done.slice(0, Math.max(0, done.length - DONE_KEPT))) this.#jobs.delete(j.key);
  }

  /** What is being looked at now, for the dashboard. */
  now(): Array<{ partId: number; ratingKey: string; title: string; state: CastState; share: number; watched: boolean }> {
    return [...this.#jobs.values()].filter((j) => j.work || j.state === "starting")
      .map((j) => ({ partId: j.partId, ratingKey: j.ratingKey, title: j.work?.title ?? "", state: j.state, share: j.work ? shareOf(j.work) : 0, watched: watched(j) }));
  }

  /**
   * Somebody put right by hand: this face is `name`, or nobody in the cast.
   * It holds for the whole title, for every other episode of its show, and,
   * for one of the cast, for whatever else they are in.
   */
  fix(partId: number, index: number, name: string | null): KeptScan | null {
    const row = this.store.row(partId);
    const face = row?.scan.found[index];
    if (!row || !face) return null;
    const vector = toVector(face.vector);
    // Known by their lines alone: there is no face to put right.
    if (!vector.length) return null;
    const { drawn } = row.scan;
    const person = name === null ? null : row.scan.members.findIndex((m) => nameKey(m.name) === nameKey(name));
    if (person === -1) return null;
    const before = face.person === null ? null : row.scan.members[face.person]?.name ?? null;
    if (!drawn && before && (name === null || nameKey(before) !== nameKey(name))) this.store.dropLooksLike(before, vector);
    const scope = row.showKey ?? row.ratingKey;
    this.store.keepFix(scope, name, vector);
    if (name !== null && !drawn) this.store.keepLook(name, vector, 10, true);
    // The same face in what was looked at already: this title, and the show's other episodes.
    for (const other of row.showKey === null ? [row] : this.store.episodes(row.showKey)) {
      let changed = false;
      const to = name === null ? null : other.scan.members.findIndex((m) => nameKey(m.name) === nameKey(name));
      if (to === -1) continue;
      other.scan.found.forEach((f, i) => {
        if (!(other.partId === partId && i === index) && like(toVector(f.vector), vector) < (drawn ? SAME_DRAWN : SAME_FACE)) return;
        Object.assign(f, { person: to, shown: to !== null, sure: to === null ? 0 : 1, byHand: true });
        changed = true;
      });
      if (!changed) continue;
      this.store.keepTitle(other, other.scan);
      const job = [...this.#jobs.values()].find((j) => j.partId === other.partId && !j.work);
      if (job) { job.result = resultOf(other.scan); job.version += 1; }
    }
    return this.store.row(partId)?.scan ?? null;
  }

  /** Looked at afresh the next time it is played, or now for whoever is playing it. */
  again(partId: number): boolean {
    const had = this.store.forgetTitle(partId);
    for (const job of this.#jobs.values()) if (job.partId === partId && !job.work && job.state !== "starting") this.#jobs.delete(job.key);
    return had;
  }

  /** Off, another Plex, or everything to be looked at again: nothing that was under way goes on. */
  drop(): void {
    for (const job of this.#jobs.values()) { job.gone = true; this.#finished.get(job.key)?.(); }
    this.#finished.clear();
    this.#jobs.clear();
    this.#parts.clear();
    this.#preparing.clear();
    this.#faces.stop();
  }

  close(): void { clearInterval(this.#tidying); this.drop(); this.store.close(); }
}

interface Next { job: Job; work: Work; film: boolean; stretch: number; cost: number }

const filmDone = (done: readonly boolean[], fromS: number, toS: number) => done.slice(Math.floor(fromS / FILM_STRETCH_S), Math.ceil(toS / FILM_STRETCH_S)).every(Boolean);
/** How much of a title has been gone through: of the film, where that is read. */
function shareOf({ film, previews }: Work): number {
  const done = film?.done ?? previews?.done ?? [];
  return done.filter(Boolean).length / Math.max(1, done.length);
}

const SAME_FACE = 0.7;
const SAME_DRAWN = 0.9;
const like = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i += 1) s += a[i]! * b[i]!; return s; };
const watched = (job: Job) => [...job.viewers.values()].some((v) => Date.now() - v.seen < HERE_MS);

/** What is handed out, from what was kept: each person's stretches put together. */
export function resultOf(kept: KeptScan): ScanResult {
  const by = new Map<number, Span[]>();
  for (const f of kept.found) if (f.shown && f.person !== null) by.set(f.person, [...(by.get(f.person) ?? []), ...f.spans]);
  return {
    covered: kept.covered, film: kept.film,
    cast: [...by].sort((a, b) => a[0] - b[0]).map(([person, spans]) => ({ person, spans: joined(spans, BRIDGE_S) })),
  };
}

/** Everyone credited, as Plex has them; for an episode its own cast first, then the show's. */
export function membersOf(meta: PlexTitle, show: PlexTitle | null): Member[] {
  const members: Member[] = [];
  const had = new Set<string>();
  for (const r of [...(meta.Role ?? []), ...(show?.Role ?? []).slice(0, REGULARS)]) {
    if (!r.tag || had.has(nameKey(r.tag))) continue;
    had.add(nameKey(r.tag));
    members.push({ name: r.tag, role: r.role || null, thumb: r.thumb || null });
  }
  return members;
}

/** A photo as it is, or through Plex where it can't be had from here. */
async function photoBytes(url: string): Promise<Uint8Array | null> {
  const MOST = 6 * 1024 * 1024;
  const whole = async (res: Response) => {
    if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MOST) { res.body?.cancel().catch(() => {}); return null; }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length && bytes.length <= MOST ? bytes : null;
  };
  if (/^https:\/\//.test(url)) {
    const direct = await fetch(url, { signal: AbortSignal.timeout(10_000) }).then(whole).catch(() => null);
    if (direct) return direct;
  }
  return plexFetch("/photo/:/transcode", { url, width: "480", height: "720", minSize: "1" }).then(whole).catch(() => null);
}

let scanner: CastScanner | null = null;
/** The one there is, made when it is first asked for. */
export function castScanner(): CastScanner { return (scanner ??= new CastScanner()); }
/** Whether titles were ever scanned here and are still kept. Where it was never turned on nothing is made just to look. */
export const castKept = (): boolean => (scanner !== null || castFileThere()) && castScanner().store.count() > 0;
export function closeCast(): void { scanner?.close(); scanner = null; }

onSettings(["CAST_IN_SCENE", "CAST_SCAN", "CAST_LIBRARIES", "PLEX_URL", "PLEX_TOKEN", "FFMPEG_PATH", "MEDIA_PATH_MAP"], () => { ffmpegThere = null; scanner?.drop(); });
