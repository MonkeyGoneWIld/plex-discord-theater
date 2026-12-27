/**
 * "Cast in this scene": which of a title's actors are on screen, worked out
 * from the preview pictures Plex already has of it, the first time it is
 * played. Nothing is scanned that nobody watches.
 *
 * It goes as the subtitles do (embedded-subtitles.ts): where the viewers are
 * comes first, what is ready is handed out as it comes, and every answer says
 * which stretches of the film it is good for. A skip somewhere that hasn't
 * been looked at moves the scan there. Two rooms watching two titles take
 * turns, a minute of film at a time.
 */
import { onSettings } from "../live-settings.js";
import { logEvent } from "../logger.js";
import { ffmpegPreviewsOn } from "../ffmpeg/config.js";
import { madePreview } from "../ffmpeg/previews.js";
import { plexFetch, plexJSON } from "../plex.js";
import { idList } from "../settings-schema.js";
import { FaceProcess } from "./face-process.js";
import type { Portrait } from "./grouping.js";
import { eachOf, inCostume, morePhotos, morePhotosOn, trusted, type PhotoUrls, type TitleIds } from "./photos.js";
import { MAX_PICTURES_BYTES, Pictures } from "./pictures.js";
import { CastStore, nameKey, toText, toVector, type KeptPerson, type KeptScan, type Member } from "./store.js";
import { joined, type Span } from "./timeline.js";
import type { Fix, ScanResult } from "./title-scan.js";

/** A picture is looked at every so many seconds of film, or as often as there is one. */
const STEP_S = 4;
/** Handed over together, seconds of film. */
const STRETCH_S = 60;
/** Where a viewer said they are is good for this long. */
const HERE_MS = 20_000;
/** Around a viewer, names are worked out again with every stretch: seconds behind and ahead. */
const NEAR_S = [60, 240] as const;
/** Titles whose pictures are in memory at once. */
const MOST_AT_ONCE = 3;
/** Behind a viewer matters less than ahead of them. */
const BEHIND = 4;
/** What nobody is watching (left, or the episode after this one) waits for what somebody is. */
const UNWATCHED = 1e6;
/** The other photos wait for the first few stretches, or this long. */
const PHOTOS_AFTER = 5;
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
/** Stretches of one person this close together are one, once put right by hand. */
const BRIDGE_S = 12;

export type CastState = "starting" | "scanning" | "ready" | "unavailable";
/** Why there is nothing to scan: no previews in Plex, nobody credited with a photo, or it went wrong. */
export type CastWhy = "no-pictures" | "no-cast" | "failed";

export interface CastProgress {
  pictures: number;
  of: number;
  /** Since it was first asked for. */
  ms: number;
  /** Until the first name was known, and until all of it was in; null until then, and for one kept from before. */
  firstMs: number | null;
  completeMs: number | null;
  /** Kept from an earlier time it was played. */
  kept: boolean;
  source: "plex" | "ffmpeg" | null;
}
export interface CastAnswer {
  on: true;
  state: CastState;
  why?: CastWhy;
  sig: string;
  progress: CastProgress;
  /** Left out when nothing changed since `sig`. */
  data?: { people: Member[]; cast: Array<[person: number, spans: Span[]]>; unknown: Span[][]; covered: Span[] };
}

interface PlexPart { id?: number; indexes?: string; size?: number; duration?: number }
interface PlexTitle {
  ratingKey?: string; type?: string; title?: string; duration?: number; index?: number; parentIndex?: number;
  grandparentRatingKey?: string; grandparentTitle?: string; librarySectionID?: number | string;
  Guid?: Array<{ id?: string }>; Role?: Array<{ tag?: string; role?: string; thumb?: string }>;
  Media?: Array<{ Part?: PlexPart[] }>;
}

interface Job {
  key: string;
  ratingKey: string;
  partId: number;
  state: CastState;
  why?: CastWhy;
  members: Member[];
  result: ScanResult | null;
  version: number;
  startedAt: number;
  firstMs: number | null;
  completeMs: number | null;
  kept: boolean;
  source: "plex" | "ffmpeg" | null;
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
  pictures: Pictures;
  size: number;
  title: string;
  showKey: string | null;
  every: number;
  stepS: number;
  endS: number;
  samples: number;
  /** Samples to a stretch, and which stretches are in. */
  stretch: number;
  done: boolean[];
  looked: number;
  resort: boolean;
  urls: Map<number, PhotoUrls>;
  photos: Promise<void>;
  photosIn: boolean;
  handed: boolean;
  finishing: boolean;
  servedAt: number;
  workMs: number;
}

export interface CastFor { ratingKey: string; partId: number | null; viewer: string; at?: number; since?: string }

/** On unless turned off, and in the libraries chosen, or in all of them. */
export function castOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return !["0", "off", "false", "no"].includes((env.CAST_IN_SCENE ?? "").trim().toLowerCase());
}
function libraryIn(section: number | string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const chosen = idList(env.CAST_LIBRARIES ?? "");
  return !chosen.length || (section !== undefined && chosen.includes(String(section)));
}

const idOf = (guids: PlexTitle["Guid"], of: string) => {
  const n = Number.parseInt(guids?.find((g) => g.id?.startsWith(`${of}://`))?.id?.slice(of.length + 3) ?? "", 10);
  return Number.isFinite(n) ? n : null;
};

const idsOf = (meta: PlexTitle, show: PlexTitle | null): TitleIds => ({
  kind: meta.type === "movie" ? "movie" : "episode", tmdb: idOf((show ?? meta).Guid, "tmdb"), tvdb: idOf((show ?? meta).Guid, "tvdb"),
  ...(meta.parentIndex !== undefined && meta.index !== undefined ? { season: meta.parentIndex, episode: meta.index } : {}),
});

/** What looks at the pictures: a process of its own (face-process.ts), or a test's. */
export type Faces = Pick<FaceProcess, "photos" | "title" | "cast" | "forget" | "pictures" | "stop">;

export class CastScanner {
  readonly store: CastStore;
  readonly #faces: Faces;
  readonly #jobs = new Map<string, Job>();
  /** Which part each title was last asked about with, so that a player needn't ask Plex which it is. */
  readonly #parts = new Map<string, { at: number; meta: Promise<PlexTitle | null> }>();
  #loaded = 0;
  readonly #queue: Array<{ job: Job; go: () => void }> = [];
  #running = false;

  constructor(store = new CastStore(), faces: (onGone: () => void) => Faces = (onGone) => new FaceProcess(onGone)) {
    this.store = store;
    this.#faces = faces(() => {
      // Whatever it had is gone with it: the titles under way are handed over again.
      for (const job of this.#jobs.values()) if (job.work) { job.work.handed = false; job.work.done.fill(false); job.work.looked = 0; }
    });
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
        key, ratingKey: ask.ratingKey, partId: part.id, state: "starting", members: [], result: null, version: 0, startedAt: Date.now(),
        firstMs: null, completeMs: null, kept: false, source: null, viewers: new Map(), work: null, failedAt: 0, wrong: 0, gone: false,
      };
      this.#jobs.set(key, job);
      this.#letGo();
      void this.#start(job, meta, part);
    }
    if (ask.at !== undefined) job.viewers.set(ask.viewer, { at: ask.at, seen: Date.now() });
    return this.#answerOf(job, ask.since);
  }

  #answerOf(job: Job, since?: string): CastAnswer {
    const sig = `${job.partId}.${job.startedAt.toString(36)}.${job.version}`;
    return {
      on: true, state: job.state, ...(job.why ? { why: job.why } : {}), sig,
      progress: {
        pictures: job.work?.looked ?? job.result?.pictures ?? 0, of: job.work?.samples ?? job.result?.pictures ?? 0,
        ms: Date.now() - job.startedAt, firstMs: job.firstMs, completeMs: job.completeMs, kept: job.kept, source: job.source,
      },
      ...(since === sig ? {} : {
        data: {
          people: job.members,
          cast: (job.result?.cast ?? []).map((c): [number, Span[]] => [c.person, c.spans]),
          unknown: job.result?.unknown ?? [],
          covered: job.result?.covered ?? [],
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
      const members = membersOf(meta, show);
      const from = Date.now();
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
      // Looked at before there was a key to TMDB or TheTVDB: more of them can be named now.
      if (kept && (kept.morePhotos || !morePhotosOn())) {
        this.#fromStore(job, kept);
        return;
      }
      if (meta.type !== "movie" && meta.type !== "episode") { this.#stop(job, "no-cast"); return; }
      const show = meta.type === "episode" && meta.grandparentRatingKey ? await this.#meta(meta.grandparentRatingKey) : null;
      job.members = membersOf(meta, show);
      job.version += 1;
      const turn = this.#turn(job);
      await turn.come;
      try {
        if (job.gone) return;
        const got = await this.#pictures(job, part, size);
        if (job.gone) return;
        if (!got) { this.#stop(job, "no-pictures"); return; }
        await this.#scan(job, meta, show, got, size);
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
  }

  /** The preview file, from Plex; or the one ffmpeg makes for the seek bar where Plex has none. */
  async #pictures(job: Job, part: PlexPart, size: number): Promise<Pictures | null> {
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
      await new Promise((r) => { setTimeout(r, MADE_AGAIN_MS).unref(); });
    }
    return null;
  }

  async #scan(job: Job, meta: PlexTitle, show: PlexTitle | null, pictures: Pictures, size: number): Promise<void> {
    const every = Math.max(1, Math.round(STEP_S / pictures.interval));
    const stepS = pictures.interval * every;
    const samples = Math.ceil(pictures.count / every);
    const stretch = Math.max(1, Math.round(STRETCH_S / stepS));
    const work: Work = {
      pictures, size, every, stepS, samples, stretch, endS: Math.max(pictures.count * pictures.interval, (meta.duration ?? 0) / 1000),
      title: show ? `${show.title ?? meta.grandparentTitle ?? ""} · S${meta.parentIndex ?? "?"}E${meta.index ?? "?"} · ${meta.title ?? ""}` : meta.title ?? "",
      showKey: meta.grandparentRatingKey ?? null, done: new Array<boolean>(Math.ceil(samples / stretch)).fill(false),
      looked: 0, resort: false, urls: new Map(), photos: Promise.resolve(), photosIn: false, handed: false, finishing: false, servedAt: 0, workMs: 0,
    };
    // Plex's own photo of each is enough to start with, and the faces of the film can be looked for before they are in.
    const own = this.#read(job.members.flatMap((m) => (m.thumb ? [m.thumb] : []))).catch(() => 0).then(() => this.#again(job, work));
    job.work = work;
    job.state = "scanning";
    job.version += 1;
    logEvent("Cast", "scan started", { ratingKey: job.ratingKey, partId: job.partId, cast: job.members.length, pictures: samples, stepS, from: job.source ?? "", afterMs: Date.now() - job.startedAt });
    work.photos = own.then(() => this.#otherPhotos(job, work, idsOf(meta, show))).catch((err: unknown) => {
      logEvent("Cast", "other photos not read", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err) });
    }).finally(() => { work.photosIn = true; });
    await new Promise<void>((done) => { this.#finished.set(job.key, done); void this.#run(); });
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
    while (work.looked < PHOTOS_AFTER * work.stretch && Date.now() - from < PHOTOS_AFTER_MS && !job.gone) await new Promise((r) => { setTimeout(r, 150).unref(); });
    if (job.gone) return;
    const read = await this.#read([...job.members.slice(had).flatMap((m) => (m.thumb ? [m.thumb] : [])), ...[...urls.values()].flatMap((u) => [...u.costume, ...u.photos])], () => job.gone);
    this.#again(job, work);
    logEvent("Cast", "other photos read", { ratingKey: job.ratingKey, cast: job.members.length, photos: [...urls.values()].reduce((n, u) => n + u.photos.length, 0), costume: [...urls.values()].reduce((n, u) => n + u.costume.length, 0), new: read, ms: Date.now() - from });
  }

  /** More is known of the cast: who is who is worked out again with the next stretch. */
  #again(job: Job, work: Work): void {
    if (job.gone) return;
    if (work.handed) this.#faces.cast(job.key, this.#portraits(job), this.#fixes(job, work));
    work.resort = true;
  }

  /** Photos not read before, read; how many there were. */
  async #read(urls: readonly string[], stopped: () => boolean = () => false): Promise<number> {
    const fresh = [...new Set(urls)].filter((u) => this.store.photo(u) === undefined);
    const got: Array<{ url: string; bytes: Uint8Array }> = [];
    const hand = async (least: number) => {
      while (got.length >= least && got.length) {
        const batch = got.splice(0, 8);
        for (const [url, vector] of await this.#faces.photos(batch)) this.store.keepPhoto(url, vector);
      }
    };
    await eachOf(fresh, 12, async (url) => {
      if (stopped()) return;
      const bytes = await photoBytes(url);
      if (!bytes) return;
      got.push({ url, bytes });
      await hand(8);
    });
    await hand(1);
    return fresh.length;
  }

  #portraits(job: Job): Portrait[] {
    const vectors = (urls: readonly string[]) => urls.flatMap((u) => { const v = this.store.photo(u); return v ? [v] : []; });
    const own = job.members.map((m, i) => trusted(vectors(m.thumb ? [m.thumb] : []), vectors(job.work?.urls.get(i)?.photos ?? [])));
    return job.members.flatMap((m, person): Portrait[] => {
      const costume = vectors(job.work?.urls.get(person)?.costume ?? []).filter((v) => inCostume(v, own[person]!, own.filter((_, i) => i !== person)));
      const stills = [...costume, ...this.store.looksOf(m.name)];
      return own[person]!.length || stills.length ? [{ person, vectors: own[person]!, stills }] : [];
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
        const { job, work, stretch } = next;
        try {
          if (!work.handed) {
            await this.#faces.title(job.key, this.#portraits(job), this.#fixes(job, work), work.stepS, work.endS);
            work.handed = true;
          }
          await this.#look(job, work, stretch);
        } catch (err) {
          if (job.gone || !job.work) continue;
          job.wrong += 1;
          logEvent("Cast", "a stretch could not be looked at", { ratingKey: job.ratingKey, why: err instanceof Error ? err.message : String(err), turn: job.wrong });
          // Once is an accident; three times is this title, or this machine.
          if (job.wrong >= 3) this.#end(job, "failed");
        }
      }
    } finally {
      this.#running = false;
    }
  }

  #next(): { job: Job; work: Work; stretch: number } | null {
    let best: { job: Job; work: Work; stretch: number; cost: number } | null = null;
    for (const job of this.#jobs.values()) {
      const { work } = job;
      if (!work || job.gone || work.finishing) continue;
      const now = Date.now();
      const here = [...job.viewers.values()].filter((v) => now - v.seen < HERE_MS).map((v) => v.at);
      for (let i = 0; i < work.done.length; i += 1) {
        if (work.done[i]) continue;
        const from = i * work.stretch * work.stepS;
        const to = from + work.stretch * work.stepS;
        const cost = here.length ? Math.min(...here.map((at) => (to > at ? Math.max(0, from - at) : (at - to) * BEHIND + 1))) : UNWATCHED + from;
        if (!best || cost < best.cost || (cost === best.cost && work.servedAt < best.work.servedAt)) best = { job, work, stretch: i, cost };
      }
    }
    return best;
  }

  async #look(job: Job, work: Work, stretch: number): Promise<void> {
    const from = stretch * work.stretch;
    const pictures = Array.from({ length: Math.min(work.stretch, work.samples - from) }, (_, i) => ({ n: from + i, bytes: work.pictures.jpeg((from + i) * work.every) }));
    const at = from * work.stepS;
    const near = [...job.viewers.values()].some((v) => at >= v.at - NEAR_S[0] - STRETCH_S && at <= v.at + NEAR_S[1]);
    const { ms, result } = await this.#faces.pictures(job.key, pictures, { sort: near || work.resort, done: false });
    if (job.gone) return;
    work.resort = false;
    work.done[stretch] = true;
    work.looked += pictures.length;
    work.servedAt = Date.now();
    work.workMs += ms;
    if (result) this.#keep(job, result);
    if (work.done.every(Boolean)) {
      work.finishing = true;
      void this.#finish(job, work);
    }
  }

  #keep(job: Job, result: ScanResult): void {
    job.result = result;
    job.version += 1;
    if (job.firstMs === null && result.cast.length) {
      job.firstMs = Date.now() - job.startedAt;
      logEvent("Cast", "first names", { ratingKey: job.ratingKey, ms: job.firstMs, pictures: result.pictures, names: result.cast.length });
    }
  }

  /** All of it is in: with everyone's photos read, who is who is gone over once more and kept. */
  async #finish(job: Job, work: Work): Promise<void> {
    try {
      await Promise.race([work.photos, new Promise((r) => { setTimeout(r, PHOTOS_MOST_MS).unref(); })]);
      if (job.gone) return;
      if (!work.handed) { work.finishing = false; void this.#run(); return; }
      this.#faces.cast(job.key, this.#portraits(job), this.#fixes(job, work));
      const { result, ms } = await this.#faces.pictures(job.key, [], { sort: true, done: true });
      if (job.gone || !result) return;
      work.workMs += ms;
      this.#keep(job, result);
      job.completeMs = Date.now() - job.startedAt;
      const kept: KeptScan = {
        members: job.members, covered: result.covered, pictures: result.pictures, stepS: work.stepS, every: work.every, tookMs: job.completeMs, morePhotos: morePhotosOn(),
        found: result.found!.map(({ vector, weight: _w, ...p }): KeptPerson => ({ ...p, vector: toText(vector) })),
      };
      this.store.keepTitle({ partId: job.partId, size: work.size, ratingKey: job.ratingKey, showKey: work.showKey, title: work.title }, kept);
      for (const p of result.found!) {
        if (p.person !== null && p.shown && p.sure >= LEARN_SURE && p.weight >= LEARN_WEIGHT) this.store.keepLook(job.members[p.person]!.name, p.vector, p.weight);
      }
      logEvent("Cast", "scan complete", {
        ratingKey: job.ratingKey, pictures: result.pictures, named: result.cast.length, unnamed: result.unknown.length, firstMs: job.firstMs ?? "", ms: job.completeMs, workMs: Math.round(work.workMs),
      });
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
      // Nobody has a photo to be known by, and nobody was.
      const nobody = !job.result?.cast.length && !this.#portraits(job).length;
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
    job.state = kept.found.some((p) => p.shown) || kept.members.some((m) => m.thumb) ? "ready" : "unavailable";
    if (job.state === "unavailable") job.why = "no-cast";
    job.version += 1;
  }

  /** Finished ones nobody has asked after for longest go; they are in the store. */
  #letGo(): void {
    const done = [...this.#jobs.values()].filter((j) => !j.work && j.state !== "starting");
    for (const j of done.slice(0, Math.max(0, done.length - DONE_KEPT))) this.#jobs.delete(j.key);
  }

  /** What is being looked at now, for the dashboard. */
  now(): Array<{ partId: number; ratingKey: string; title: string; state: CastState; pictures: number; of: number; watched: boolean }> {
    return [...this.#jobs.values()].filter((j) => j.work || j.state === "starting")
      .map((j) => ({ partId: j.partId, ratingKey: j.ratingKey, title: j.work?.title ?? "", state: j.state, pictures: j.work?.looked ?? 0, of: j.work?.samples ?? 0, watched: watched(j) }));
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
    const person = name === null ? null : row.scan.members.findIndex((m) => nameKey(m.name) === nameKey(name));
    if (person === -1) return null;
    const before = face.person === null ? null : row.scan.members[face.person]?.name ?? null;
    if (before && (name === null || nameKey(before) !== nameKey(name))) this.store.dropLooksLike(before, vector);
    const scope = row.showKey ?? row.ratingKey;
    this.store.keepFix(scope, name, vector);
    if (name !== null) this.store.keepLook(name, vector, 10, true);
    // The same face in what was looked at already: this title, and the show's other episodes.
    for (const other of row.showKey === null ? [row] : this.store.episodes(row.showKey)) {
      let changed = false;
      const to = name === null ? null : other.scan.members.findIndex((m) => nameKey(m.name) === nameKey(name));
      if (to === -1) continue;
      other.scan.found.forEach((f, i) => {
        if (!(other.partId === partId && i === index) && like(toVector(f.vector), vector) < SAME_FACE) return;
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

  close(): void { this.drop(); this.store.close(); }
}

const SAME_FACE = 0.7;
const like = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i += 1) s += a[i]! * b[i]!; return s; };
const watched = (job: Job) => [...job.viewers.values()].some((v) => Date.now() - v.seen < HERE_MS);

/** What is handed out, from what was kept: each person's stretches put together. */
export function resultOf(kept: KeptScan): ScanResult {
  const by = new Map<number, Span[]>();
  for (const f of kept.found) if (f.shown && f.person !== null) by.set(f.person, [...(by.get(f.person) ?? []), ...f.spans]);
  return {
    covered: kept.covered, pictures: kept.pictures,
    cast: [...by].sort((a, b) => a[0] - b[0]).map(([person, spans]) => ({ person, spans: joined(spans, BRIDGE_S) })),
    unknown: kept.found.filter((f) => !f.shown && !f.byHand).map((f) => f.spans),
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
export function closeCast(): void { scanner?.close(); scanner = null; }

onSettings(["CAST_IN_SCENE", "CAST_LIBRARIES", "PLEX_URL", "PLEX_TOKEN"], () => { scanner?.drop(); });
