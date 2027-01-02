import { fromThisMachine } from "../middleware/local-request.js";
import { Router, type Request, type Response } from "express";
import { Readable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { progressivePreview } from "../services/preview-stream.js";
import { sendPlaylist, sequenceOf } from "../services/send-playlist.js";
import { plexFailure, plexFetch, plexFetchSegment, plexJSON, plexUrl } from "../services/plex.js";
import { isUhd, UHD_MIN_WIDTH, playableVersionOrder, resolutionLabel, channelLabel, editionOf, transcodeFrame, plexReencodeKbps, qualityKbps, pictureFacts, type PictureFacts, type PictureSource } from "../services/media-versions.js";
import { startPrefetch, stopPrefetch, getCachedSegment, updatePrefetchPosition } from "../services/segment-prefetch.js";
import {
  startDirectStream,
  stopDirectStream,
  isDirectStreamKey,
  directStreamRefused,
  directStreamPlaylist,
  directStreamSegment,
  partBounds,
  updateDirectStreamPosition,
  type CopiedSegment,
} from "../services/direct-stream.js";
import { isTvdbConfigured, tvdbSeasonEpisodes } from "../services/tvdb.js";
import * as thumbCache from "../services/thumb-cache.js";
import { logEvent } from "../services/logger.js";
import { adminHooks } from "../services/admin-hooks.js";
import { fileKeyframes } from "../services/keyframes.js";
import { sessionHostUserId, sessionHasOtherWatchers, mayStart, mayStartTranscode, roomHasStream, roomPositionForSession, streamsDrivenBy } from "../services/sync.js";
import { getSessionUserId } from "../middleware/auth.js";
import { LruMap } from "../services/lru.js";
import { rememberStreamNotes } from "../services/stream-notes.js";
import { parseSubtitles, type Cue } from "../services/subtitles.js";
import {
  decodeSubtitle,
  prefetchEmbeddedSubtitles,
  readEmbeddedSubtitle,
  embeddedSubtitleText,
  embeddedSubtitleKeptAt,
  isCaptions,
  type EmbeddedSubtitle,
  type FileSubtitle,
  type ReadOptions,
} from "../services/embedded-subtitles.js";
import { fileRanges, indexesLines, mkvSubtitleIndex, mkvSubtitleText, subtitleTrackFor } from "../services/mkv-subtitles.js";
import { mapPlexRatings } from "../services/ratings.js";
import { clearDetailCache,
  DETAIL_MAX_AGE_MS,
  invalidateDetailCache,
  readDetailCache,
  readSeasonEpisodes,
  writeDetailCache,
  writeSeasonEpisodes,
} from "../services/detail-cache.js";
import { titleRules, type TitleRules } from "../services/title-rules.js";
import { onOtherPlexServer } from "../services/plex-server.js";
import { clearLibraryIndex, findIndexedLibraryItem } from "../services/library-index.js";
import { playedThreshold } from "../services/played-state.js";
import { episodesInSameFile, sameFileRun } from "../services/episode-files.js";
import { markOriginalAudio } from "../services/original-language.js";
import { audioNotes, type AudioDecision, type SourceAudio } from "../services/stream-audio.js";
import {
  audioChannels, encodePreset, fallbackToPlex, ffmpegEngineOn, ffmpegHardware, ffmpegPreviewsOn, gpuDecodeOn, gpuEncodesAv1, gpuEncodesHevc, hdrOnSdrNits, hwDevice,
  keepHdrOnReencode, localPath, lowPowerVaapi, lowPowerVaapiAv1, maxEncodes, readable, recheckHardware, sizeOnDisk, styledSubtitlesOn, tonemapAlgo, tonemapper,
} from "../services/ffmpeg/config.js";
import {
  ALL_CAPS, AUDIO_KBPS, aboveHd as aboveHdSize, HARDWARE_NAMES, NO_CAPS, copyArgs, copyNeeds, encodeArgs, encodeTargetKbps, hdrClass, hdrPicture, inputArgs, pickBurn,
  planCopy, planEncode, surroundAac, tonemapCurve, type AudioOut, type EncodeRequest, type PlayerCap, type PlayerCaps, type SourceStream, type SourceVersion,
} from "../services/ffmpeg/plan.js";
import { probe, probedAlready, probeExtradata, probeHdrMeta, probeOnce, soundPadTo, trackMismatch } from "../services/ffmpeg/probe.js";
import { bitmapCodecOf, vobsubHeader } from "../services/ffmpeg/bitmap-subtitles.js";
import { prepareBurn, sidecarOnMount } from "../services/ffmpeg/burn-files.js";
import { madePreview, makePreview, previewBody, previewPartOf, rememberPreviewPart } from "../services/ffmpeg/previews.js";
import { pgsAhead, pgsBytes, pgsIndexOf, pgsStatus, pgsTitle, type PgsSource } from "../services/ffmpeg/picture-subtitles.js";
import {
  fontFile, fontsOfFilm, fontUses, keptFontNames, styledAss, type SubtitleFont,
} from "../services/ffmpeg/styled-subtitles.js";
import {
  ffmpegEncodesRunning,
  ffmpegKeyRetired,
  ffmpegPlaylist,
  ffmpegRefused,
  ffmpegSegment,
  ffmpegSessionKnown,
  ffmpegTitleStreaming,
  isFfmpegKey,
  isFfmpegSession,
  keepFfmpegAlive,
  startFfmpegRun,
  stopAllFfmpegSessions,
  stopFfmpegSession,
  updateFfmpegPosition,
} from "../services/ffmpeg/engine.js";
import { reportAllStopped } from "../services/ffmpeg/plex-report.js";
import { liveSettings, onSettings } from "../services/live-settings.js";

const router = Router();

/** The Discord user behind this request, from the session token requireAuth
 *  already validated. Null for a request that carries none. */
function sessionUserId(req: Request): string | null {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ")
    ? header.slice(7)
    : typeof req.query.token === "string"
      ? req.query.token
      : undefined;
  return token ? getSessionUserId(token) : null;
}
// Verbose HLS logging. On outside production, or force it in a production
// container by setting DEBUG=1 (e.g. in docker-compose) without flipping
// NODE_ENV and its other production behaviour.
let DEBUG!: boolean;
liveSettings(["DEBUG"], () => { DEBUG = process.env.DEBUG === "1" || process.env.NODE_ENV !== "production"; });

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NUMERIC_RE = /^\d+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROXY_PATH_LENGTH = 500;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);


const ALLOWED_MEDIA_TYPES = new Set([
  "video/MP2T",
  "video/mp2t",
  "application/vnd.apple.mpegurl",
]);

// The Plex URL regex, compiled once for each address Plex has been given.
let PLEX_URL_REGEX!: RegExp;
liveSettings(["PLEX_URL"], () => {
  const plexBase = process.env.PLEX_URL?.replace(/\/$/, "") ?? "";
  // Without an address there is nothing to match, where "" would match every path.
  PLEX_URL_REGEX = plexBase ? new RegExp(escapeRegExp(plexBase) + "(/[^\\s]{1,500})", "g") : /(?!)/g;
});
const RELATIVE_URL_REGEX = /^(?!#)(?!https?:\/\/)(?!\/api\/plex\/)(.{1,500}\.(?:m3u8|ts).{0,200})$/gm;
const PLEX_TOKEN_REGEX = /[?&]X-Plex-Token=[^&\s]*/g;

/** Parse a positive-integer env var, falling back to a default. */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? parseInt(raw, 10) : NaN;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

// Re-encode bitrate (kbps). The target is what a re-encode aims for on
// average; the peak bounds spikes. Per-viewer bandwidth scales linearly with
// this, so it's the single biggest bandwidth lever. 20000/200000 by default.
let VIDEO_BITRATE_KBPS!: number;
let VIDEO_PEAK_BITRATE_KBPS!: number;

/**
 * Offer Plex HEVC as well as H.264 when everyone in the room can decode it.
 *
 * HEVC looks as good as H.264 at about two thirds of the bitrate, so at the
 * same setting the picture is simply better. It needs Plex Pass, hardware
 * encoding on Intel or NVIDIA, and "Enable HEVC video encoding" in Plex; a
 * server without those just answers with H.264. On unless set to 0. The
 * decode happens in each viewer's Discord, and a viewer who can't is kept on
 * H.264 — see mayStartHevc.
 */
let HEVC_TRANSCODE!: boolean;
/** AV1_TRANSCODE=0: the ffmpeg engine's re-encodes are never AV1, even for a
 *  player that decodes it on its GPU and a GPU that encodes it. */
let AV1_TRANSCODE!: boolean;

/**
 * Let Plex copy the video instead of re-encoding it, whenever everyone in the
 * room can decode it — H.264 always, HEVC (8- or 10-bit) when every player says
 * so. The audio is still converted to AAC where it needs to be, and anything
 * Plex can't copy (a burned subtitle, a file over the bitrate cap, a codec the
 * room can't play) is re-encoded exactly as before. Copied streams are played
 * through a playlist this server builds from the segments themselves — see
 * services/direct-stream.ts for why Plex's own can't be used. On unless set
 * to 0.
 */
let DIRECT_STREAM!: boolean;

/**
 * The highest *average* bitrate a file may have and still be copied, in kbps.
 * Above it the file is re-encoded at VIDEO_BITRATE_KBPS instead. Unset, it is
 * 100000, or VIDEO_BITRATE_KBPS where that is higher: a file is never
 * re-encoded at more than it averages.
 *
 * A copy is the file's own bitrate, and every viewer pulls all of it from this
 * server: a 30 Mbps remux watched by two people is 60 Mbps of upload. A home
 * connection that can't carry that stalls the stream, where a re-encode at a
 * bitrate it can carry only looks slightly softer.
 *
 * The average, because that is what a connection has to carry. Peaks are what
 * the players' buffers are for: a film averaging 18 Mbps can run past 60 for a
 * few seconds at a time, and judging it on those would rule out nearly every
 * Blu-ray. See COPY_ASK_KBPS for how Plex is kept from judging it on them.
 */
export let COPY_LIMIT_KBPS!: number;
/** A re-encode's peak in force — see VIDEO_BITRATE_KBPS. */
export let TRANSCODE_PEAK_KBPS!: number;

// All of them from the settings, and again when one is changed: streams
// started from then on go by it.
liveSettings([
  "VIDEO_BITRATE_KBPS", "VIDEO_PEAK_BITRATE_KBPS", "HEVC_TRANSCODE", "AV1_TRANSCODE", "DIRECT_STREAM", "DIRECT_STREAM_MAX_KBPS",
], () => {
  VIDEO_BITRATE_KBPS = envInt("VIDEO_BITRATE_KBPS", 20000);
  VIDEO_PEAK_BITRATE_KBPS = envInt("VIDEO_PEAK_BITRATE_KBPS", Math.max(200000, VIDEO_BITRATE_KBPS));
  TRANSCODE_PEAK_KBPS = VIDEO_PEAK_BITRATE_KBPS;
  HEVC_TRANSCODE = process.env.HEVC_TRANSCODE !== "0";
  AV1_TRANSCODE = process.env.AV1_TRANSCODE !== "0";
  DIRECT_STREAM = process.env.DIRECT_STREAM !== "0";
  COPY_LIMIT_KBPS = envInt("DIRECT_STREAM_MAX_KBPS", Math.max(100000, VIDEO_BITRATE_KBPS));
});
/**
 * What a copy is asked of Plex at, once this server has decided by the file's
 * average that it may be copied.
 *
 * Plex judges a copy on the file's peaks against the bitrate it is asked for,
 * and re-encodes anything over it: a film averaging 18.4 Mbps was refused at
 * every ask from 25 to 50 Mbps. So it is asked at a bitrate no film's peaks
 * reach, and the decision stays the average's. If Plex re-encodes anyway — a
 * codec the room can't play — it is asked again at the re-encode's own
 * bitrate, so this never becomes the size of a re-encode.
 */
const COPY_ASK_KBPS = 200_000;

/** A viewer's quality ceiling (QUALITY_LEVELS_KBPS) at or under which a
 *  re-encode is 720p: 1080p at 4 Mbps is mostly blocks. */
const QUALITY_720P_KBPS = 4000;

// ─── Types ──────────────────────────────────────────────────────

interface PlexDirectory {
  key: string;
  title: string;
  type: string;
}

interface PlexStream extends PictureSource {
  id: number;
  streamType: number;
  codec?: string;
  channels?: number;
  language?: string;
  languageCode?: string;
  displayTitle?: string;
  extendedDisplayTitle?: string;
  title?: string;
  selected?: boolean;
  /** The file's own default flag for this stream, unlike `selected`, which
   *  follows whatever was last chosen through Plex. */
  default?: boolean;
  /**
   * Present only on a stream Plex can serve as a file of its own — a sidecar
   * subtitle sitting next to the video, rather than a track muxed inside it.
   * The value is the path to fetch it from, e.g. "/library/streams/863366".
   *
   * This is the whole difference between a subtitle that can be timed-shifted
   * and one that cannot: a sidecar is text this server can read, and an
   * embedded track is something only the transcoder ever sees.
   */
  key?: string;
  /** Container of a sidecar: "srt", "ass", "vtt". Absent on embedded streams. */
  format?: string;
  /** Its place among the file's streams — which, for a subtitle inside the
   *  file, says which of the file's tracks it is (mkv-subtitles.ts). */
  index?: number;
}

interface PlexPart {
  id: number;
  /** Where Plex serves the file itself: "/library/parts/<id>/<time>/file.mkv". */
  key?: string;
  /** Bytes. With the part's id, what tells a replaced file from the old one. */
  size?: number;
  /** The file's path on Plex's side: its name says its edition (editionOf). */
  file?: string;
  /**
   * "sd" when Plex has generated BIF video preview thumbnails for this part,
   * i.e. when /library/parts/<id>/indexes/sd/<offsetMs> will resolve. Absent
   * when the library has preview generation disabled (the default) or the item
   * hasn't been indexed yet.
   */
  indexes?: string;
  Stream?: PlexStream[];
}

interface PlexMedia {
  id?: number;
  /** Plex's own bucket: "4k", "1080", "720", "480", "sd". Coarser than `height`
   *  and occasionally absent, so it is only the fallback. */
  videoResolution?: string;
  height?: number;
  width?: number;
  /** kbps. */
  bitrate?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  container?: string;
  /** The label set in Plex when the file was added as a named version. */
  title?: string;
  Part?: PlexPart[];
}

/**
 * The playable versions of an item, best first.
 *
 * The order is decided by playableVersionOrder — including the rule that puts
 * a 4K copy after every lower-resolution one, for what it costs to carry.
 * Everything here is the Plex-shaped mapping around that answer.
 *
 * `mediaIndex` is the position in Plex's own Media array: it is what the
 * transcode decision takes, so it stays tied to the original list rather than
 * to this one.
 */
interface MediaVersion {
  mediaIndex: number;
  partId: number | null;
  label: string;
  /** The cut its file's name says it is — IMAX, Extended… — see editionOf. */
  edition: string | null;
  resolution: string;
  /** A 4K file (isUhd). */
  uhd: boolean;
  /** The file's own picture size, for sizing its transcode — see transcodeFrame. */
  width: number | null;
  height: number | null;
  /** The file's overall bitrate in kbps, for DIRECT_STREAM_MAX_KBPS. */
  bitrate: number | null;
  /** Its video, for saying why it was re-encoded: Plex's codec name
   *  ("h264", "hevc", "vc1"…) and bit depth. */
  videoCodec: string | null;
  bitDepth: number | null;
  /** What its picture is — HDR or not, and so on — for Stats for nerds. */
  picture: PictureFacts | null;
  /** The file's size in bytes, for telling a replaced file from the one a
   *  subtitle was read out of — see subtitleFingerprint. */
  fileSize: number | null;
  /** Where Plex serves the file — its first bytes say whether it can be
   *  copied (services/keyframes.ts). */
  partKey: string | null;
  previewThumbs: boolean;
  audioTracks: ReturnType<typeof mapAudioTracks>;
  subtitleTracks: ReturnType<typeof mapSubtitleTracks>;
}

function mapVersions(media: PlexMedia[] | undefined, rules: TitleRules): MediaVersion[] {
  if (!media || media.length === 0) return [];
  return playableVersionOrder(media).map((mediaIndex) => {
    const m = media[mediaIndex];
    const part = m.Part?.[0];
    const streams = part?.Stream ?? [];
    // A version Plex has a name for uses it; otherwise it is described by what
    // it is, which is what anyone choosing between two files wants to know:
    // its edition first, then its picture and sound.
    const edition = editionOf(part?.file);
    const described = [
      edition,
      resolutionLabel(m),
      m.videoCodec ? m.videoCodec.toUpperCase() : null,
      channelLabel(m.audioChannels),
    ].filter(Boolean).join(" \u00b7 ");
    return {
      mediaIndex,
      partId: part?.id ?? null,
      label: m.title?.trim() || described,
      edition,
      resolution: resolutionLabel(m),
      uhd: isUhd(m),
      width: m.width ?? null,
      height: m.height ?? null,
      bitrate: m.bitrate ?? null,
      videoCodec: m.videoCodec ?? null,
      bitDepth: streams.find((s) => s.streamType === 1)?.bitDepth ?? null,
      picture: pictureFacts(streams.find((s) => s.streamType === 1), m),
      fileSize: part?.size ?? null,
      partKey: part?.key ?? null,
      previewThumbs: part?.indexes === "sd",
      audioTracks: mapAudioTracks(streams),
      subtitleTracks: mapSubtitleTracks(streams, rules),
    };
  });
}

/**
 * Raw Plex intro/credits marker. Offsets are in MILLISECONDS.
 * `type` is left as a plain string because Plex has added marker types over
 * time (e.g. "commercial") — a narrow union would turn an unknown type into a
 * compile error rather than a harmless runtime no-op in mapMarkers().
 */
interface PlexMarker {
  id?: number;
  type: string;
  startTimeOffset?: number;
  endTimeOffset?: number;
}

/** Normalized marker sent to the client. Times are SECONDS (video.currentTime units). */
interface SkipMarker {
  type: "intro" | "credits";
  start: number;
  end: number;
}

export interface PlexMetadataItem {
  ratingKey: string;
  title: string;
  year?: number;
  /** Release or air date, "YYYY-MM-DD". An episode's is the day it aired. */
  originallyAvailableAt?: string;
  addedAt?: number;
  updatedAt?: number;
  type: string;
  thumb?: string;
  summary?: string;
  duration?: number;
  /** Movie cut/edition label, e.g. "Director's Cut", "Extended Edition",
   *  "IMAX Edition". Set on the file's edition in Plex; absent on a plain
   *  theatrical release. */
  editionTitle?: string;
  art?: string;
  Genre?: Array<{ tag: string }>;
  Media?: PlexMedia[];
  Marker?: PlexMarker[];
  index?: number;
  parentIndex?: number;
  parentTitle?: string;
  // Plex sends these; they're declared here for next-episode resolution only and
  // deliberately NOT forwarded by mapItem(), so existing responses are unchanged.
  parentRatingKey?: string;
  grandparentRatingKey?: string;
  grandparentTitle?: string;
  grandparentThumb?: string;
  leafCount?: number;
  childCount?: number;
  // Present on items that live in a local library section; absent on online
  // (Discover) results returned when /hubs/search is called with includeExternal.
  librarySectionID?: number;
  guid?: string;
  contentRating?: string;
  rating?: number | string;
  ratingImage?: string;
  audienceRating?: number | string;
  audienceRatingImage?: string;
  Rating?: Array<{ image?: string; type?: string; value?: number | string | null }>;
  /** External ids, e.g. { id: "imdb://tt123" }, { id: "tmdb://456" }. */
  Guid?: Array<{ id?: string }>;
  /** Collections this item belongs to (present with includeCollections=1). The
   *  `tag` is the collection's title; used to find the real collection (with its
   *  ratingKey/childCount) in the section's collection list. */
  Collection?: Array<{ tag: string; id?: number }>;
  /** Cast, in Plex's billing order. `tag` is the actor, `role` the character. */
  Role?: PlexTag[];
  Director?: PlexTag[];
  Writer?: PlexTag[];
}

/** A credited person. `thumb` is a full remote URL (TMDB), not a Plex path. */
interface PlexTag {
  /** Plex's own tag id. Filtering a section by `?actor=<id>` / `?director=<id>`
   *  gives exactly the library items this person appears in, which is what the
   *  person page is built from. */
  id?: number;
  tag: string;
  role?: string;
  thumb?: string;
}

// ─── Library browsing ────────────────────────────────────────────

/**
 * GET /api/plex/played-threshold
 * The share of the runtime that counts as watched for a title with no credits
 * marker — see services/played-state. Kept apart from /config: HLS start waits
 * on /config, and this costs a Plex round trip the first time.
 */
router.get("/played-threshold", async (_req: Request, res: Response) => {
  res.json({ threshold: await playedThreshold() });
});

/**
 * GET /api/plex/sections
 * List all library sections (Movies, TV Shows, etc.)
 */
const ALLOWED_SECTION_TYPES = new Set(["movie", "show"]);

router.get("/sections", async (_req: Request, res: Response) => {
  try {
    const data = await plexJSON<{ MediaContainer: { Directory?: PlexDirectory[] } }>("/library/sections");
    const directories = data.MediaContainer.Directory || [];
    const sections = directories
      .filter((d) => ALLOWED_SECTION_TYPES.has(d.type))
      .map((d) => ({
        id: d.key,
        title: d.title,
        type: d.type,
      }));
    res.json({ sections });
  } catch (err) {
    console.error("Sections error:", err);
    res.status(502).json({ error: "Failed to fetch library sections" });
  }
});

/**
 * GET /api/plex/home
 * Returns the Plex "homepage" hubs — Continue Watching, Recently Added,
 * and any Collections/other hubs configured to show on Home — the same
 * data the official Plex homepage renders (via /hubs), as opposed to
 * /sections/:id/all which only returns one library's raw item list.
 */
interface PlexHub {
  hubIdentifier: string;
  title: string;
  type: string;
  Metadata?: PlexMetadataItem[];
}

router.get("/home", async (_req: Request, res: Response) => {
  try {
    const data = await plexJSON<{ MediaContainer: { Hub?: PlexHub[] } }>(
      "/hubs",
      // Items per hub row on the Home page.
      { count: "50" },
    );

    const hubs = (data.MediaContainer.Hub || [])
      // Only keep hubs relevant to movie/show libraries and drop empty ones
      // (this app only supports "movie" and "show" sections — see
      // ALLOWED_SECTION_TYPES above — so music/photo hubs are filtered out).
      // "Continue Watching" / "On Deck" are dropped in favour of this app's own
      // history (see services/watch-history.ts): Plex's hubs track the single
      // shared Plex account, so every host would see everyone else's progress.
      .filter((h) => h.Metadata && h.Metadata.length > 0)
      .filter((h) => !h.hubIdentifier?.startsWith("home.continue"))
      .filter((h) => !h.hubIdentifier?.startsWith("home.ondeck"))
      .filter((h) => h.title !== "On Deck")
      .filter((h) => h.title !== "Recently Released Episodes")
      .filter((h) => !h.hubIdentifier?.includes("recentlyaired"))
      .map((h) => ({
        hubIdentifier: h.hubIdentifier,
        title: h.title,
        type: h.type,
        items: h.Metadata!.map(mapItem),
      }));

    res.json({ hubs });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError") console.warn("Home hubs error:", plexFailure(err));
    else console.error("Home hubs error:", err);
    res.status(502).json({ error: "Failed to fetch home hubs" });
  }
});

/**
 * GET /api/plex/sections/:id/genres
 * List all genres available in a library section.
 */
router.get("/sections/:id/genres", async (req: Request, res: Response) => {
  const id = req.params.id as string;
  if (!NUMERIC_RE.test(id)) {
    res.status(400).json({ error: "Invalid section ID" });
    return;
  }

  try {
    const data = await plexJSON<{
      MediaContainer: { Directory?: Array<{ key: string; title: string }> };
    }>(`/library/sections/${id}/genre`);
    const genres = (data.MediaContainer.Directory || []).map((d) => ({
      id: d.key,
      title: d.title,
    }));
    res.json({ genres });
  } catch (err) {
    console.error("Genres error:", err);
    res.status(502).json({ error: "Failed to fetch genres" });
  }
});

/**
 * GET /api/plex/sections/:id/all
 * List all items in a library section.
 * Optional query params:
 *   genre - comma-separated numeric genre IDs (AND logic)
 *   sort  - one of: titleSort:asc, year:desc, year:asc, addedAt:desc, rating:desc
 */
const ALLOWED_SORTS = new Set([
  "titleSort:asc",
  "year:desc",
  "year:asc",
  "addedAt:desc",
  "rating:desc",
  "audienceRating:desc",
]);

router.get("/sections/:id/all", async (req: Request, res: Response) => {
  const id = req.params.id as string;
  if (!NUMERIC_RE.test(id)) {
    res.status(400).json({ error: "Invalid section ID" });
    return;
  }

  const start = Math.max(0, parseInt(req.query.start as string, 10) || 0);
  const size = Math.min(200, Math.max(1, parseInt(req.query.size as string, 10) || 50));

  const params: Record<string, string> = {
    "X-Plex-Container-Start": String(start),
    "X-Plex-Container-Size": String(size),
  };

  // Genre filter — validate each ID is numeric
  const genreParam = req.query.genre as string | undefined;
  if (genreParam) {
    const ids = genreParam.split(",");
    if (ids.every((g) => NUMERIC_RE.test(g))) {
      params.genre = ids.join(",");
    } else {
      res.status(400).json({ error: "Invalid genre IDs" });
      return;
    }
  }

  // Sort — whitelist allowed values
  const sortParam = req.query.sort as string | undefined;
  if (sortParam) {
    if (ALLOWED_SORTS.has(sortParam)) {
      params.sort = sortParam;
    } else {
      res.status(400).json({ error: "Invalid sort value" });
      return;
    }
  }

  try {
    const data = await plexJSON<{
      MediaContainer: { Metadata?: PlexMetadataItem[]; totalSize?: number };
    }>(`/library/sections/${id}/all`, params);
    const items = (data.MediaContainer.Metadata || []).map(mapItem);
    const totalSize = data.MediaContainer.totalSize ?? items.length;
    res.json({ items, totalSize, start, size });
  } catch (err) {
    console.error("Section items error:", err);
    res.status(502).json({ error: "Failed to fetch section items" });
  }
});

/**
 * GET /api/plex/search?q=<query>
 * Search across all Plex libraries.
 */
router.get("/search", async (req: Request, res: Response) => {
  const q = req.query.q;
  if (!q || typeof q !== "string") {
    res.status(400).json({ error: "Missing query parameter q" });
    return;
  }
  if (q.length > 200) {
    res.status(400).json({ error: "Query too long" });
    return;
  }

  try {
    // Local library search, plus Plex's online Discover catalog in parallel.
    // Discover is best-effort — if it fails, local results still return.
    const [data, discover] = await Promise.all([
      plexJSON<{
        MediaContainer: {
          Hub?: Array<{
            hubIdentifier?: string;
            type?: string;
            Metadata?: PlexMetadataItem[];
            /** People hubs carry Directory entries rather than Metadata — the
             *  name is `tag` here, not `title`. */
            Directory?: Array<{
              /** The tag id. Filtering a section by it is how Plex's own UI
               *  turns an actor into their filmography — see libraryCreditsFor. */
              id?: number;
              tag?: string;
              title?: string;
              thumb?: string;
              type?: string;
              /** Present on library objects (collections, titles); absent on tags. */
              ratingKey?: string;
            }>;
          }>;
        };
      }>("/hubs/search", { query: q, limit: "30" }),
      searchDiscover(q),
    ]);

    const hubs = data.MediaContainer.Hub || [];
    const items: Array<ReturnType<typeof mapItem> & { inLibrary: boolean; guid?: string }> = [];
    const localGuids = new Set<string>();
    // Cast and crew whose names match, collected separately from the titles.
    //
    // Which container Plex puts these in has changed across versions — some put
    // people in `Directory` under a role-named hub, some in `Metadata` with a
    // tag type — and the hub identifier is spelled differently again ("actor"
    // vs "search.actor"). Rather than pin one shape, this accepts a person from
    // either container whenever the hub or the entry looks person-shaped.
    const people: Array<{ name: string; thumb: string | null }> = [];
    const seenPeople = new Set<string>();
    const addPerson = (name?: string, thumb?: string) => {
      if (!name || seenPeople.has(name)) return;
      seenPeople.add(name);
      people.push({
        name,
        thumb: thumb
          ? thumb.startsWith("http") ? externalThumbUrl(thumb) : `/api/plex/thumb${thumb}`
          : null,
      });
    };

    for (const hub of hubs) {
      // Only the hub identifier decides this. An entry's own `type` is "tag" for
      // people, genres and collections alike, so testing it can't tell them
      // apart — that's what put a collection in the People row.
      const peopleHub = PERSON_HUB_RE.test(hub.hubIdentifier ?? "");
      for (const d of hub.Directory ?? []) {
        // A ratingKey means a library object (a collection, a title), not a
        // person tag — a second guard in case a build files people elsewhere.
        if (peopleHub && d.ratingKey == null) addPerson(d.tag ?? d.title, d.thumb);
      }
      if (!hub.Metadata) continue;
      for (const m of hub.Metadata) {
        // Some builds return people as Metadata rather than Directory.
        if (peopleHub) {
          addPerson(m.title, m.thumb);
          continue;
        }
        // Titles only. Episodes and seasons matched on their own names, which
        // buried the show they belong to under a list of its parts.
        if (m.type !== "movie" && m.type !== "show") continue;
        if (m.guid) localGuids.add(m.guid);
        items.push({ ...mapItem(m), inLibrary: true });
      }
    }

    // Append online results the user doesn't already own. Only movies/shows —
    // the client can't do anything with a bare person/etc — and only ones with
    // a poster (no art usually means a low-value stub).
    const candidates = discover.filter(
      (m) => (m.type === "movie" || m.type === "show") && !!m.thumb,
    );
    // Ownership: an item is owned if it appeared in the local search OR a library
    // guid lookup finds it. Discover surfaces titles the local text search misses
    // (e.g. "spiderman brand" → owned Spider-Man), so the local results alone
    // don't dedup. Lookups are cached, so as-you-type stays cheap.
    const owned = await Promise.all(
      candidates.map((m) =>
        !m.guid ? Promise.resolve(false)
          : localGuids.has(m.guid) ? Promise.resolve(true)
            : isGuidInLibrary(m.guid),
      ),
    );

    candidates.forEach((m, i) => {
      if (owned[i]) return;
      items.push({
        ...mapItem(m),
        // Online items may have no local ratingKey; the client uses this as a
        // list key, so fall back to the (unique) guid.
        ratingKey: m.ratingKey ?? m.guid ?? m.title,
        // Carry the guid so the client can fetch Discover detail metadata for it.
        guid: m.guid,
        inLibrary: false,
        thumb: externalThumbUrl(m.thumb),
      });
    });

    res.json({ items, people });
  } catch (err) {
    console.error("Search error:", err);
    res.status(502).json({ error: "Failed to search Plex" });
  }
});

/**
 * Hub identifiers Plex uses for people — "actor", "search.director", "writers".
 *
 * Anchored to the role word as a whole token, because Plex labels every
 * tag-shaped hub with `type: "tag"` — genres, moods, labels *and collections*
 * all share it. Matching "tag" swept collections into the People row, so a
 * collection named "The Space Odyssey Series" was offered as a person. The hub
 * identifier is the only field that actually names the role.
 */
const PERSON_HUB_RE = /(^|\.)(actor|director|writer|producer)s?$/i;

/**
 * GET /api/plex/discover/meta?guid=plex://movie/<id>
 * Detail metadata for an online (Discover) title the user doesn't own — summary,
 * genres, runtime, rating. Comes from Plex's cloud provider since there's no
 * local library item. Fields degrade gracefully when the provider omits them.
 */
router.get("/discover/meta", async (req: Request, res: Response) => {
  const guid = req.query.guid;
  if (typeof guid !== "string" || !guid.startsWith("plex://")) {
    res.status(400).json({ error: "Invalid or missing guid" });
    return;
  }
  const id = guid.split("/").pop();
  if (!id) {
    res.status(400).json({ error: "Invalid guid" });
    return;
  }
  try {
    const m = await fetchDiscoverMeta(id);
    if (!m) {
      res.status(404).json({ error: "Details not available" });
      return;
    }
    res.json({
      title: m.title,
      year: m.year ?? null,
      summary: m.summary ?? null,
      genres: (m.Genre || []).map((g) => g.tag),
      duration: m.duration ?? null,
      contentRating: m.contentRating ?? null,
      type: m.type,
      thumb: m.thumb ? externalThumbUrl(m.thumb) : null,
      // TMDB id (for requesting via Seerr), pulled from the external id list.
      tmdbId: tmdbIdFromGuids(m.Guid),
      ratings: mapPlexRatings(m),
      // Credits, when Plex's online catalog carries them for this title.
      cast: mapCredits(m.Role),
      directors: mapCredits(m.Director, 10, "Director"),
      writers: mapCredits(m.Writer, 10, "Writer"),
    });
  } catch (err) {
    console.error("Discover meta error:", err);
    res.status(502).json({ error: "Failed to fetch details" });
  }
});

/** Plex's online catalog lives on separate cloud hosts from the local server.
 *  Discover = search/hubs (thin records); metadata = fuller detail (summary, …). */
const DISCOVER_BASE = "https://discover.provider.plex.tv";
const METADATA_BASE = "https://metadata.provider.plex.tv";

/**
 * Token for plex.tv provider (Discover) calls. The local PLEX_TOKEN is a *server*
 * token, which the cloud provider rejects with "Invalid token" on endpoints that
 * validate (metadata) — search happens to be lenient. Set PLEX_ACCOUNT_TOKEN to
 * your plex.tv account token for details to work; falls back to PLEX_TOKEN.
 */
function providerToken(): string | undefined {
  return process.env.PLEX_ACCOUNT_TOKEN || process.env.PLEX_TOKEN;
}

// Cache of guid → in-library, so repeated ownership checks (search-as-you-type)
// don't re-hit Plex for the same title.
//
// LruMap, like every other cache in this file. They were plain Maps that
// checked a TTL when read and never removed anything, so they grew with the
// number of distinct titles, searches, people and TMDB ids the process had ever
// seen and only shrank on restart — a stale entry stopped being *returned* but
// went on being *held*. The caps below are generous (a big library's worth) and
// exist to bound the worst case, not to make anything miss.
const ownedGuidCache = new LruMap<string, { owned: boolean; at: number }>(2_000);
const OWNED_GUID_TTL_MS = 10 * 60 * 1000;

/**
 * Whether a plex:// guid exists in any local library section. Used to dedup
 * Discover results the local text search didn't surface (it matches differently
 * than Discover). Errors resolve to false — show the online result rather than
 * risk hiding a real one.
 */
async function isGuidInLibrary(guid: string): Promise<boolean> {
  const hit = ownedGuidCache.get(guid);
  if (hit && Date.now() - hit.at < OWNED_GUID_TTL_MS) return hit.owned;
  let owned = false;
  try {
    const data = await plexJSON<{ MediaContainer: { size?: number } }>("/library/all", { guid });
    owned = (data.MediaContainer.size ?? 0) > 0;
  } catch {
    owned = false;
  }
  ownedGuidCache.set(guid, { owned, at: Date.now() });
  return owned;
}

/**
 * Fetch a single title's metadata from the Discover cloud provider by its id
 * (the trailing segment of a plex:// guid). Best-effort: null on any failure.
 */
/** Pull the IMDb id out of a metadata item's external id list (e.g. "imdb://tt0111161"). */
function imdbIdFromGuids(guids?: Array<{ id?: string }>): string | null {
  const hit = guids?.find((g) => g.id?.startsWith("imdb://"));
  const id = hit?.id?.slice("imdb://".length);
  return id && /^tt\d{5,10}$/.test(id) ? id : null;
}

/** Pull the TMDB id out of a metadata item's external id list (e.g. "tmdb://550"). */
function tvdbIdFromGuids(guids?: Array<{ id?: string }>): number | null {
  const hit = guids?.find((g) => g.id?.startsWith("tvdb://"));
  if (!hit?.id) return null;
  const n = parseInt(hit.id.slice("tvdb://".length), 10);
  return Number.isFinite(n) ? n : null;
}

function tmdbIdFromGuids(guids?: Array<{ id?: string }>): number | null {
  const hit = guids?.find((g) => g.id?.startsWith("tmdb://"));
  if (!hit?.id) return null;
  const n = parseInt(hit.id.slice("tmdb://".length), 10);
  return Number.isFinite(n) ? n : null;
}

// Local library items don't always carry a tmdb:// guid — older metadata agents
// only store tvdb/imdb ids. When the direct lookup misses, resolve via Plex's
// metadata provider using the item's plex:// guid (the same path Discover uses),
// so Seerr season requests still work. Cache successes only: a provider outage
// must not disable season requests for the rest of the server's lifetime.
const tmdbIdCache = new LruMap<string, number>(2_000);

async function resolveTmdbId(m: PlexMetadataItem): Promise<number | null> {
  const direct = tmdbIdFromGuids(m.Guid);
  if (direct != null) return direct;
  // Only shows need the provider fallback for season requests; movies that lack a
  // tmdb guid are rare and not season-requestable anyway.
  if (m.type !== "show") return null;
  const key = String(m.ratingKey ?? "");
  if (key && tmdbIdCache.has(key)) return tmdbIdCache.get(key)!;
  // plex://show/<providerId> — the provider metadata endpoint keys on <providerId>.
  const providerId = /^plex:\/\/[^/]+\/(.+)$/.exec(m.guid ?? "")?.[1] ?? null;
  let resolved: number | null = null;
  if (providerId) {
    const pm = await fetchDiscoverMeta(providerId);
    resolved = pm ? tmdbIdFromGuids(pm.Guid) : null;
  }
  if (key && resolved != null) tmdbIdCache.set(key, resolved);
  return resolved;
}

async function fetchProviderMeta(base: string, id: string, token: string): Promise<PlexMetadataItem | null> {
  const url = new URL(`${base}/library/metadata/${encodeURIComponent(id)}`);
  // The metadata endpoint reads the X-Plex-* identity from the QUERY STRING, not
  // headers (unlike search), and 401s without the full set. Mirror what the Plex
  // web client sends.
  const params: Record<string, string> = {
    "X-Plex-Token": token,
    "X-Plex-Client-Identifier": OUR_CLIENT_ID,
    "X-Plex-Product": "Plex Discord Theater",
    "X-Plex-Version": "1.0.0",
    "X-Plex-Platform": "Web",
    "X-Plex-Provider-Version": "7.2",
    "X-Plex-Language": "en",
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn("[Discover] meta failed:", new URL(base).host, res.status);
      return null;
    }
    const data = (await res.json()) as { MediaContainer?: { Metadata?: PlexMetadataItem[] } };
    return data.MediaContainer?.Metadata?.[0] ?? null;
  } catch (err) {
    console.warn("[Discover] meta error:", new URL(base).host, err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDiscoverMeta(id: string): Promise<PlexMetadataItem | null> {
  const token = providerToken();
  if (!token) return null;
  // Prefer the metadata provider (fuller detail — has the summary Plex shows);
  // fall back to the discover provider if it returns nothing/no summary.
  const meta = await fetchProviderMeta(METADATA_BASE, id, token);
  if (meta?.summary) return meta;
  const discover = await fetchProviderMeta(DISCOVER_BASE, id, token);
  return discover?.summary ? discover : (meta ?? discover);
}

/**
 * Search Plex's online Discover catalog (titles not necessarily in the library),
 * authenticated with the plex.tv account token. Separate cloud host, so it can't
 * go through plexFetch. Best-effort: returns [] on any failure so search still
 * works from local results alone.
 */
async function searchDiscover(query: string): Promise<PlexMetadataItem[]> {
  const token = providerToken();
  if (!token) return [];
  const url = new URL(`${DISCOVER_BASE}/library/search`);
  url.searchParams.set("query", query);
  url.searchParams.set("limit", "15");
  url.searchParams.set("searchTypes", "movies,tv");
  url.searchParams.set("searchProviders", "discover");
  url.searchParams.set("X-Plex-Token", token);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "X-Plex-Client-Identifier": OUR_CLIENT_ID,
        "X-Plex-Product": "Plex Discord Theater",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn("[Discover] search failed:", res.status);
      return [];
    }
    const data = (await res.json()) as { MediaContainer?: Record<string, unknown> };
    return extractDiscoverItems(data);
  } catch (err) {
    console.warn("[Discover] search error:", err);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pull Metadata items out of the Discover response, tolerating shape variants
 * across Plex versions (Metadata[] directly, SearchResult[].Metadata, or
 * SearchResults[].SearchResult[].Metadata).
 */
function extractDiscoverItems(data: { MediaContainer?: Record<string, unknown> }): PlexMetadataItem[] {
  const mc = data.MediaContainer;
  if (!mc) return [];
  const out: PlexMetadataItem[] = [];
  const push = (m: unknown) => {
    if (m && typeof m === "object" && "title" in m) out.push(m as PlexMetadataItem);
  };
  if (Array.isArray(mc.Metadata)) mc.Metadata.forEach(push);
  if (Array.isArray(mc.SearchResult)) {
    mc.SearchResult.forEach((r: unknown) => push((r as { Metadata?: unknown })?.Metadata));
  }
  if (Array.isArray(mc.SearchResults)) {
    for (const group of mc.SearchResults as Array<{ SearchResult?: unknown }>) {
      if (Array.isArray(group?.SearchResult)) {
        group.SearchResult.forEach((r: unknown) => push((r as { Metadata?: unknown })?.Metadata));
      }
    }
  }
  return out;
}

/**
 * Same-origin proxy URL for an online (Discover) result's artwork.
 *
 * The image lives on Plex's cloud rather than the local server, so it's routed
 * through the /thumb handler's `url=` fetch (the local photo transcoder pulls and
 * resizes it). Returns null when absent; the client falls back to a placeholder.
 *
 * VERIFY: the exact form of an external result's thumb (absolute URL vs Plex path)
 * is version-dependent — confirm against a real response and adjust if needed.
 */
function externalThumbUrl(thumb: string | undefined): string | null {
  if (!thumb) return null;
  // No w/h here — the client's card helper appends those (and the token), so
  // adding them would duplicate the params.
  return `/api/plex/thumb/photo/:/transcode?url=${encodeURIComponent(thumb)}`;
}

/** How many cast members the detail pages show. Plex's own list is unbounded and
 *  the tail is bit parts with no headshots, which make for a poor row. */
const MAX_CAST = 30;

/**
 * Map Plex's Role/Director/Writer tags to the client's credit shape.
 *
 * Person thumbs are absolute URLs on Plex's own metadata CDN rather than local
 * library paths, so they go through the same external-image proxy the Discover
 * posters use — the client never talks to that CDN directly.
 */
function mapCredits(tags: PlexTag[] | undefined, limit = MAX_CAST, roleFallback?: string) {
  return (tags || []).slice(0, limit).map((t) => ({
    id: t.id ?? null,
    name: t.tag,
    // Plex sets `role` (the character) on cast only — a Director/Writer tag has
    // none, so without the fallback those entries render with a blank subtitle.
    role: t.role ?? roleFallback ?? null,
    thumb: t.thumb
      ? t.thumb.startsWith("http")
        ? externalThumbUrl(t.thumb)
        : `/api/plex/thumb${t.thumb}`
      : null,
  }));
}

/**
 * GET /api/plex/meta/:ratingKey
 * Get detailed metadata for a single item.
 */
router.get("/meta/:ratingKey", async (req: Request, res: Response) => {
  const ratingKey = req.params.ratingKey as string;
  if (!NUMERIC_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }

  try {
    // Asked for fresh, past both caches: by a player whose tracks Plex refused,
    // because the file was replaced since and its part and track ids are new.
    if (req.query.fresh === "1") invalidateTitleDetailCaches(ratingKey);
    else await checkFiles(ratingKey);
    const payload = await buildMeta(ratingKey);
    if (!payload) {
      res.status(404).json({ error: "Item not found" });
      return;
    }
    // Every episode a multi-episode file plays, so the player and presence can
    // name them all. Added per request rather than stored in the payload, which
    // is persisted for days and would hide this from every cached episode.
    const fileEpisodes = payload.type === "episode"
      ? await episodesInSameFile(ratingKey).catch(() => [])
      : [];
    const shown = withFfmpegPreviews(ratingKey, payload);
    res.json(fileEpisodes.length > 1 ? { ...shown, fileEpisodes } : shown);
  } catch (err) {
    console.error("Metadata error:", err);
    res.status(502).json({ error: "Failed to fetch metadata" });
  }
});

/**
 * The /meta payload, memoised.
 *
 * Assembling it costs a Plex metadata call plus TMDB id resolution, and the
 * detail page can't paint without it — so the result is cached and the cache is
 * pre-warmed at startup (see services/cache-warmer.ts). Exported for the warmer.
 *
 * Returns null when Plex has no such item, which the route turns into a 404.
 * Nulls are deliberately not cached: a 404 here usually means the library is
 * mid-scan, and pinning that answer for an hour would outlast the cause.
 */
/**
 * With the ffmpeg engine, previews offered for a version Plex has none for:
 * made when first asked for, from the file on the mount (ffmpeg/previews.ts).
 * Optimistic, as previewThumbs may be — a file not on the mount is a 404 the
 * player takes as "no frames". Added per request, never stored in the payload.
 */
function withFfmpegPreviews(ratingKey: string, payload: Record<string, unknown>): Record<string, unknown> {
  const versions = payload.versions as Array<{ partId: number | null; mediaIndex: number; previewThumbs: boolean }> | undefined;
  if (!ffmpegPreviewsOn() || !versions?.some((v) => !v.previewThumbs && v.partId != null)) return payload;
  for (const v of versions) if (v.partId != null) rememberPreviewPart(v.partId, ratingKey, v.mediaIndex);
  return {
    ...payload,
    previewThumbs: payload.partId != null || payload.previewThumbs === true,
    versions: versions.map((v) => (v.partId != null ? { ...v, previewThumbs: true } : v)),
  };
}

/** How long a preview request waits for ffmpeg to make the part's previews. */
const PREVIEW_WAIT_MS = 5 * 60_000;

/**
 * Previews ffmpeg makes for a part Plex has none for — waited for while the
 * viewer still asks, up to PREVIEW_WAIT_MS, and made on regardless — or null
 * when they can't be.
 */
async function ffmpegPreview(partId: number, res: Response): Promise<{ file: string; bytes: number } | null> {
  const title = ffmpegPreviewsOn() ? previewPartOf(partId) : null;
  if (!title) return null;
  const source = await ffmpegSource(title.ratingKey, title.mediaIndex).catch(() => null);
  if (!source?.file || source.partId !== partId || !source.durationS) return null;
  const film = localPath(source.file);
  if (!readable(film)) return null;
  const making = makePreview({
    partId, fileSize: source.fileSize ?? null, film, durationS: source.durationS,
    hdr: hdrClass(source.streams.find((s) => s.streamType === 1)) !== "SDR",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const file = await Promise.race([
    making,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PREVIEW_WAIT_MS);
      res.once("close", () => resolve(null));
    }),
  ]);
  clearTimeout(timer);
  return file ? madePreview(partId, source.fileSize ?? null) : null;
}

/** When each title's files were last held up against Plex's, for its saved /meta. */
const filesCheckedAt = new LruMap<string, number>(2_000);
/** How often, at most, a title's files are held up against Plex's. */
const FILES_CHECK_EVERY_MS = 60_000;
/** How long a page waits for that: past it, the saved answer stands, and a
 *  change found after is there the next time. */
const FILES_CHECK_WAIT_MS = 1_500;

/** A version list's files: where each is in Plex's list, its part and its size. */
function filesOf(versions: unknown): string {
  if (!Array.isArray(versions)) return "";
  return (versions as Array<Partial<MediaVersion>>).map((v) => `${v.mediaIndex}:${v.partId ?? ""}:${v.fileSize ?? ""}`).join("|");
}

/**
 * Drop a title's saved detail when Plex's files for it are no longer the ones
 * it lists: a file replaced, added or taken away. A saved /meta stands for an
 * hour in memory and a week on disk, and the warmer holds titles up to Plex's
 * every four hours: on 24 October Project Hail Mary, its 4K file replaced and
 * the old one put back beside it, offered only its 1080p copy until the bot
 * was restarted. Asked about from its page (the /meta route) — not from a
 * stream's start, which shouldn't wait on Plex for it.
 */
async function checkFiles(ratingKey: string): Promise<void> {
  const saved = metaCache.get(ratingKey)?.payload ?? readDetailCache<Record<string, unknown>>("meta", ratingKey)?.payload;
  if (!saved || (saved.type !== "movie" && saved.type !== "episode")) return;
  const at = filesCheckedAt.get(ratingKey);
  if (at !== undefined && Date.now() - at < FILES_CHECK_EVERY_MS) return;
  filesCheckedAt.set(ratingKey, Date.now());
  const check = plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(`/library/metadata/${ratingKey}`)
    .then((data) => {
      const m = data.MediaContainer.Metadata?.[0];
      if (!m) return;
      const now = mapVersions(m.Media, titleRules(ratingKey));
      if (filesOf(now) === filesOf(saved.versions)) return;
      logEvent("Streams", "a title's files changed in Plex since its page was saved; building it again", {
        ratingKey, versionsWere: Array.isArray(saved.versions) ? saved.versions.length : 0, versionsNow: now.length,
      });
      invalidateTitleDetailCaches(ratingKey);
      for (const key of [...ffmpegSources.keys()]) if (key.startsWith(`${ratingKey}:`)) ffmpegSources.delete(key);
    })
    .catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([check, new Promise<void>((resolve) => { timer = setTimeout(resolve, FILES_CHECK_WAIT_MS); })]);
  clearTimeout(timer);
}

// Another Plex server has other titles under the same numbers: nothing kept of
// the last one's is any of this one's (services/plex-server.ts).
onOtherPlexServer(() => {
  metaCache.clear();
  relatedCache.clear();
  ownedGuidCache.clear();
  tmdbIdCache.clear();
  filesCheckedAt.clear();
  showOriginalLanguageCache.clear();
  libraryMatchCache.clear();
  personTagIdCache.clear();
  mediaDurations.clear();
  ffmpegSources.clear();
  sectionListCache = null;
  clearLibraryIndex();
  clearDetailCache();
});

export async function buildMeta(ratingKey: string): Promise<Record<string, unknown> | null> {
  const rules = subtitleRules(ratingKey);
  const hit = metaCache.get(ratingKey);
  if (hit && Date.now() - hit.at < META_CACHE_TTL_MS && hit.payload.subtitleRules === rules) {
    return rememberDuration(ratingKey, hit.payload);
  }

  const persisted = readDetailCache<Record<string, unknown>>("meta", ratingKey);
  if (
    persisted &&
    Date.now() - persisted.cachedAt < DETAIL_MAX_AGE_MS &&
    persisted.payload.payloadVersion === META_PAYLOAD_VERSION &&
    persisted.payload.subtitleRules === rules
  ) {
    metaCache.set(ratingKey, { payload: persisted.payload, at: Date.now() });
    return rememberDuration(ratingKey, persisted.payload);
  }

  // Past its age a saved row is rebuilt, but it is still a better answer than
  // an error when Plex can't be reached. Not put back in memory, so the next
  // request tries Plex again.
  let payload: Record<string, unknown> | null;
  try {
    payload = await buildMetaUncached(ratingKey);
  } catch (err) {
    if (persisted) return rememberDuration(ratingKey, persisted.payload);
    throw err;
  }
  if (!payload) return null;
  // An incomplete show must also bypass this outer cache, or a failed ID
  // lookup would still hide requestable seasons for an hour.
  if (!(payload.type === "show" && payload.tmdbId == null)) {
    metaCache.set(ratingKey, { payload, at: Date.now() });
    writeDetailCache("meta", ratingKey, payload);
  }
  return rememberDuration(ratingKey, payload);
}

/**
 * Record a /meta payload's duration for the Plex timeline (see mediaDurations),
 * and hand the payload back.
 *
 * Every way out of buildMeta goes through here, the cached ones included. Only
 * a fresh build used to record it — and the persisted cache answers for nearly
 * every title after a restart, so Plex was told duration=0 for almost
 * everything played.
 */
function rememberDuration(ratingKey: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof payload.duration === "number" && payload.duration > 0) {
    mediaDurations.set(ratingKey, payload.duration);
  }
  return payload;
}

/**
 * The shape of a saved /meta payload. Raise it when the payload gains a field
 * the client relies on. A saved row from an older shape is then rebuilt when it
 * is next read, instead of answering without the field for up to a week. It is
 * still the answer if that rebuild fails. 2 added originallyAvailableAt; 3
 * added each version's width and height; 4 made embedded text subtitles
 * drawable and added `sidecar`; 5 added each version's bitrate; 6 its video
 * codec and bit depth; 7 its file size; 8 each audio track's default flag; 9
 * which audio tracks are in the title's original language; 10 left out
 * subtitles Plex can't read, counted every file beside the media as a
 * sidecar, not only the ones in a text format, and added each version's part
 * key. 11 added each version's picture (HDR and so on), which Stats for nerds
 * shows: rows saved before it had none, and Edgerunners showed no range. 12
 * offered a 4K file beside a lower copy (after it) and marked each version
 * `uhd`. 14 named each version's edition, from its file's name, in its label
 * and as `edition`: Project Hail Mary's 1.43 IMAX and IMAX 4K files were both
 * "4K · HEVC · 7.1". 15 gave an untagged audio track the title's original
 * language as `assumedLanguageCode`, when no track has it.
 */
export const META_PAYLOAD_VERSION = 15;

/**
 * The subtitles the player is told it draws itself besides text: PGS and
 * closed captions, which only the ffmpeg engine hands it (mapSubtitleTracks).
 * Each /meta says which rules built it, and one built under other rules is
 * built again rather than answered from. A saved row outlives a redeploy to
 * the other engine: Avengers: Endgame's, saved on 28 October while bot 2 ran
 * the Plex engine, still had its PGS tracks for Plex to burn in once bot 2 was
 * back on ffmpeg, and the player asked for one burned in.
 */
export function subtitleRules(ratingKey?: string): string {
  const { pictures, fromFile } = titleRules(ratingKey);
  return ["text", pictures && "pgs", fromFile && "captions"].filter(Boolean).join("+");
}

const metaCache = new LruMap<string, { payload: Record<string, unknown>; at: number }>(2_000);
const META_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

/** The /collections response: the item's collections plus TMDB recommendations. */
export interface RelatedPayload {
  collections: unknown[];
  recommendations: unknown[];
}

const relatedCache = new LruMap<string, { payload: RelatedPayload; at: number }>(2_000);
const RELATED_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours — this rarely changes

/** A fresh cached /collections payload, or null. Exported for the warmer, which
 *  uses it to skip anything already warm. */
export function getRelatedCached(ratingKey: string): RelatedPayload | null {
  const hit = relatedCache.get(ratingKey);
  if (hit && Date.now() - hit.at < RELATED_CACHE_TTL_MS) return hit.payload;
  const persisted = readDetailCache<RelatedPayload>("related", ratingKey);
  // Past its age a saved row is rebuilt — see DETAIL_MAX_AGE_MS. The route
  // still falls back to it if the rebuild fails.
  if (!persisted || Date.now() - persisted.cachedAt >= DETAIL_MAX_AGE_MS) return null;
  relatedCache.set(ratingKey, { payload: persisted.payload, at: Date.now() });
  return persisted.payload;
}

/** Drop both layers before rebuilding a title whose Plex updatedAt changed. */
export function invalidateTitleDetailCaches(ratingKey: string): void {
  metaCache.delete(ratingKey);
  relatedCache.delete(ratingKey);
  invalidateDetailCache(ratingKey);
}

function mapAudioTracks(streams: PlexStream[]) {
  return streams
    .filter((s) => s.streamType === 2)
    .map((s) => ({
      id: s.id,
      title: s.extendedDisplayTitle || s.displayTitle || s.title || "Unknown",
      codec: s.codec ?? null,
      channels: s.channels ?? null,
      language: s.language ?? null,
      languageCode: s.languageCode ?? null,
      selected: !!s.selected,
      default: !!s.default,
    }));
}

/**
 * Subtitle containers this server can turn into WebVTT, and so can hand to the
 * client to draw itself.
 *
 * Text only. An image-based subtitle (PGS, VobSub) is a sequence of bitmaps
 * that only a renderer can turn into a picture, so those stay with the
 * transcoder and get burned in like everything else.
 */
const TEXT_SUBTITLE_FORMATS = new Set(["srt", "subrip", "vtt", "webvtt", "ass", "ssa", "text", "mov_text", "tx3g"]);

/** Whether this subtitle is a sidecar file this server can read as text. */
function isSidecarText(s: PlexStream): boolean {
  if (!s.key) return false;
  const kind = (s.format || s.codec || "").toLowerCase();
  return TEXT_SUBTITLE_FORMATS.has(kind);
}

/**
 * Whether this subtitle is text stored inside the media file.
 *
 * Those used to be burned in, because there was no file to fetch, and burning
 * a subtitle means re-encoding the picture — which made "subtitles on" the
 * commonest reason a copyable file wasn't copied. Plex will read one out as SRT
 * (readEmbeddedSubtitle), so it can be drawn like a sidecar instead.
 */
function isEmbeddedText(s: PlexStream, rules: TitleRules): boolean {
  if (s.key) return false;
  // Closed captions: only ffmpeg reads them out as text, from the picture.
  return TEXT_SUBTITLE_FORMATS.has((s.codec || "").toLowerCase()) || (isCaptions(s.codec) && rules.fromFile);
}

/**
 * Whether this is a picture subtitle the player draws: PGS (a Blu-ray's), in
 * the file or beside it; VobSub (a DVD's) or DVB (a broadcast's), in the file.
 *
 * With the ffmpeg engine (FFMPEG_PGS) the player draws those itself, from the
 * .sup the /pgs route cuts out of the film, rather than having them burned
 * into a re-encode: PGS was most of what kept a copyable film from being
 * copied. VobSub and DVB are made PGS as they are cut (bitmap-subtitles.ts).
 * A VobSub beside the film (.idx and .sub) is still burned in.
 */
function isDrawnPicture(s: PlexStream): boolean {
  const kind = (s.codec || s.format || "").toLowerCase();
  return kind === "pgs" || kind === "hdmv_pgs_subtitle" || (!s.key && bitmapCodecOf(kind) !== null);
}

/**
 * Whether Plex can do nothing at all with this subtitle: a track inside the
 * file whose codec it doesn't know. It reports those as "none" — Foil Arms and
 * Hog: Swines has one, an SDH track nothing here can decode. It can't be read
 * out as text, and it can't be burned in either: asked for, it took down every
 * transcode Plex started ("no decoder found for: none"), Plex started it over
 * and over, and the film never loaded. Such a track isn't offered.
 */
function isUnreadableSubtitle(s: PlexStream): boolean {
  if (s.key) return false;
  const codec = (s.codec || "").toLowerCase();
  return !codec || codec === "none" || codec === "unknown";
}

function mapSubtitleTracks(streams: PlexStream[], rules: TitleRules) {
  return streams
    .filter((s) => s.streamType === 3 && !isUnreadableSubtitle(s))
    .map((s) => ({
      id: s.id,
      title: s.extendedDisplayTitle || s.displayTitle || s.title || "Unknown",
      codec: s.codec ?? null,
      language: s.language ?? null,
      languageCode: s.languageCode ?? null,
      selected: !!s.selected,
      /**
       * Whether the client can fetch and draw this one itself.
       *
       * Which is also whether it can be timed against the picture: burned-in
       * subtitles are pixels in the video frames by the time anyone sees them,
       * and no amount of asking moves them. See the /subtitles route.
       *
       * Text inside the file counts too. If it then can't be read, the
       * /subtitles route refuses it and the player asks for a stream with it
       * burned in instead, so it is never shown twice or not at all. So does
       * PGS with the ffmpeg engine (`picture`), from the /pgs route.
       */
      external: isSidecarText(s) || isEmbeddedText(s, rules) || (isDrawnPicture(s) && rules.pictures),
      /** Pictures rather than text: drawn from the /pgs route's .sup. */
      picture: isDrawnPicture(s) && rules.pictures ? true : undefined,
      /**
       * A file of its own, as opposed to a track inside the media file —
       * fetched from somewhere else, most often, and so not necessarily timed
       * to this cut of the film. A starting subtitle is one of these only when
       * the file has nothing in the language itself (see the client's
       * matchSubtitleTrack).
       */
      sidecar: !!s.key,
    }));
}

async function buildMetaUncached(ratingKey: string): Promise<Record<string, unknown> | null> {
    const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${ratingKey}`,
      // includeGuids so the external-id list (tmdb://…) is present — needed to
      // offer Seerr season requests for library shows.
      { includeMarkers: "1", includeGuids: "1" },
    );
    const metadata = data.MediaContainer.Metadata;
    if (!metadata || metadata.length === 0) return null;
    const m = metadata[0];
    // The versions worth offering, best first — see mapVersions. Everything the
    // player needs (part id, tracks, preview frames) is per-version, because a
    // second file of the same film is a different set of audio and subtitle
    // streams, not the same ones again.
    const versions = mapVersions(m.Media, titleRules(ratingKey));
    const defaultVersion = versions[0] ?? null;
    const audioTracks = defaultVersion?.audioTracks ?? [];
    const subtitleTracks = defaultVersion?.subtitleTracks ?? [];

    const tmdbId = await resolveTmdbId(m);
    // IMDb id (when Plex stored one) — the preferred key for external ratings.
    const imdbId = imdbIdFromGuids(m.Guid);
    // The tracks the player's "Original language" means: see original-language.
    const originalLanguage = await originalLanguageOf(m, tmdbId);
    for (const v of versions) markOriginalAudio(v.audioTracks, originalLanguage);

    return {
      payloadVersion: META_PAYLOAD_VERSION,
      subtitleRules: subtitleRules(ratingKey),
      ratingKey: m.ratingKey,
      title: m.title,
      year: m.year,
      // The full date an episode page shows in place of the year.
      originallyAvailableAt: m.originallyAvailableAt ?? null,
      summary: m.summary,
      duration: m.duration,
      // Cut/edition label ("Director's Cut", "Extended Edition", …) when this
      // file is a special edition; null for a plain theatrical release.
      editionTitle: m.editionTitle ?? null,
      thumb: m.thumb ? `/api/plex/thumb${m.thumb}` : null,
      // Show (grandparent) poster for episodes — lets clients prefer the portrait
      // show art over the landscape episode still. Null for movies.
      showThumb: m.grandparentThumb ? `/api/plex/thumb${m.grandparentThumb}` : null,
      art: m.art ? `/api/plex/thumb${m.art}` : null,
      genres: (m.Genre || []).map((g) => g.tag),
      type: m.type,
      // Episode ancestry, carried the same way mapItem does it.
      //
      // A viewer's player is built entirely from a ratingKey and a title — sync
      // state has nothing else — so without these an episode arrives typed as a
      // film with no show behind it: it renders as a bare episode name, and
      // reaching the end drops the viewer back on the episode rather than on the
      // show. Absent for movies, so nothing else changes.
      ...(m.index != null && { index: m.index }),
      ...(m.parentIndex != null && { parentIndex: m.parentIndex }),
      ...(m.parentTitle != null && { parentTitle: m.parentTitle }),
      ...(m.parentRatingKey != null && { parentRatingKey: m.parentRatingKey }),
      ...(m.grandparentRatingKey != null && { grandparentRatingKey: m.grandparentRatingKey }),
      ...(m.grandparentTitle != null && { showTitle: m.grandparentTitle }),
      partId: defaultVersion?.partId ?? null,
      /** Whether hover-preview frames exist for this part (see PlexPart.indexes). */
      previewThumbs: defaultVersion?.previewThumbs ?? false,
      audioTracks,
      subtitleTracks,
      // Always sent, even for the single-file case that is nearly everything.
      // The client draws a picker only when there is more than one, but it needs
      // versions[0] regardless: that is the file the transcode has to be told to
      // play, and for a title with both a 4K and a 1080p copy it is emphatically
      // not Plex's index 0.
      versions,
      markers: mapMarkers(m.Marker),
      // TMDB id — lets the client offer Seerr season requests for library shows.
      tmdbId,
      // IMDb id — used by the client to look up external ratings. Null when
      // Plex's metadata agent never stored one.
      imdbId,
      ratings: mapPlexRatings(m),
      // Credits for the detail page's Cast & Crew row. Episodes carry their own
      // guest cast; shows carry the series regulars.
      cast: mapCredits(m.Role),
      directors: mapCredits(m.Director, 10, "Director"),
      writers: mapCredits(m.Writer, 10, "Writer"),
    };
}

/**
 * GET /api/plex/children/:ratingKey
 * Get children of a container (show → seasons, season → episodes).
 */
router.get("/children/:ratingKey", async (req: Request, res: Response) => {
  const ratingKey = req.params.ratingKey as string;
  if (!NUMERIC_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }

  try {
    const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${ratingKey}/children`,
    );
    const items = (data.MediaContainer.Metadata || []).map(mapItem);
    res.json({ items });
  } catch (err) {
    console.error("Children error:", err);
    res.status(502).json({ error: "Failed to fetch children" });
  }
});

/**
 * Largest a collection may be to appear on an item's detail page. Curated sets
 * fit under this and render as "also in this collection" rows; sprawling
 * auto-collections like "Trending" (40+ items) are filtered out so they don't
 * take over the page. Inclusive — a collection of exactly this many still shows.
 *
 * Movies get a higher cap than shows: film franchises/box sets run large (e.g.
 * a 20+ Marvel or Bond collection) and are still worth showing, whereas a show's
 * collections are typically small and a big one is more likely noise.
 */
const COLLECTION_MAX_ITEMS_MOVIE = 30;
const COLLECTION_MAX_ITEMS_SHOW = 10;

/** The size cap for a given item type. */
function collectionMaxItems(type: string): number {
  return type === "movie" ? COLLECTION_MAX_ITEMS_MOVIE : COLLECTION_MAX_ITEMS_SHOW;
}

// ─── TMDB collections ───────────────────────────────────────────
//
// A Plex library collection only contains items you own, so it can't show the
// franchise films you're missing. TMDB knows the full membership, so when a
// TMDB_API_KEY is configured we fetch the movie's TMDB collection and render the
// whole franchise — owned films playable, the rest as "Not in library" cards
// that open the existing request flow. Movies only; TMDB has no TV equivalent.
let TMDB_API_KEY: string | undefined;
liveSettings(["TMDB_API_KEY"], () => { TMDB_API_KEY = process.env.TMDB_API_KEY?.trim() || undefined; });
const TMDB_API_BASE = "https://api.themoviedb.org/3";

interface TmdbPart {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
}

// Cache movie→collection and collection→parts (both including misses) so
// browsing detail pages doesn't re-hit TMDB for the same title.
const tmdbMovieCollectionCache = new LruMap<number, { id: number; name: string } | null>(2_000);
const tmdbCollectionCache = new LruMap<number, { name: string; parts: TmdbPart[] } | null>(1_000);

/**
 * What TMDB said it doesn't have, and when: not asked again for a day. Its
 * missing seasons came back 404 on every warm pass, the same ones each time
 * (/tv/72844/season/2 43 times in a week to 11 December), and were all the
 * TMDB warnings in the log.
 */
const tmdbNotFound = new LruMap<string, number>(5_000);
const TMDB_NOT_FOUND_MS = 24 * 60 * 60 * 1000;

async function tmdbGet<T>(path: string, params?: Record<string, string>): Promise<T | null> {
  if (!TMDB_API_KEY) return null;
  const missKey = `${path}?${new URLSearchParams(params ?? {}).toString()}`;
  const missedAt = tmdbNotFound.get(missKey);
  if (missedAt !== undefined && Date.now() - missedAt < TMDB_NOT_FOUND_MS) return null;
  const url = new URL(`${TMDB_API_BASE}${path}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
    if (!res.ok) {
      if (res.status === 404) {
        // Said once a day: it isn't there, and won't be asked for again until
        // then. Nothing wrong: TMDB has no such season, often one TVDB counts.
        if (missedAt === undefined) console.log("[TMDB] not found:", path);
        tmdbNotFound.set(missKey, Date.now());
      } else {
        console.warn("[TMDB] request failed:", path, res.status);
      }
      return null;
    }
    return (await res.json()) as T;
  } catch (err) {
    console.warn("[TMDB] request error:", path, err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Map a TMDB cast/crew array to the same credit shape the Plex path produces,
 * so the client renders one component for library and Discover titles alike.
 */
function tmdbCredits<T extends { name?: string; profile_path?: string | null }>(
  people: T[] | undefined,
  limit: number,
  roleOf: (p: T) => string | undefined,
) {
  return (people ?? [])
    .filter((p) => p.name)
    .slice(0, limit)
    .map((p) => ({
      name: p.name as string,
      role: roleOf(p) || null,
      thumb: p.profile_path
        ? externalThumbUrl(`https://image.tmdb.org/t/p/w185${p.profile_path}`)
        : null,
    }));
}

/** The TMDB collection a movie belongs to, or null when it's a standalone film
 *  (or TMDB has no key/entry). Cached, misses included; a request that failed
 *  outright isn't, so TMDB being down for a moment doesn't stick. */
async function tmdbMovieCollection(tmdbId: number): Promise<{ id: number; name: string } | null> {
  if (tmdbMovieCollectionCache.has(tmdbId)) return tmdbMovieCollectionCache.get(tmdbId)!;
  const data = await tmdbGet<{ belongs_to_collection?: { id: number; name: string } | null }>(
    `/movie/${tmdbId}`,
  );
  if (!data) return null;
  const coll = data.belongs_to_collection ?? null;
  tmdbMovieCollectionCache.set(tmdbId, coll);
  return coll;
}

/**
 * A film's or show's original language, as TMDB has it ("ja", "en"). Cached;
 * a request that failed outright isn't, so TMDB being down doesn't stick.
 */
const tmdbOriginalLanguageCache = new LruMap<string, string | null>(5_000);
async function tmdbOriginalLanguage(kind: "movie" | "tv", tmdbId: number): Promise<string | null> {
  const key = `${kind}:${tmdbId}`;
  if (tmdbOriginalLanguageCache.has(key)) return tmdbOriginalLanguageCache.get(key)!;
  const data = await tmdbGet<{ original_language?: string }>(`/${kind}/${tmdbId}`);
  if (!data) return null;
  const lang = typeof data.original_language === "string" && /^[a-z]{2,3}$/.test(data.original_language)
    ? data.original_language
    : null;
  tmdbOriginalLanguageCache.set(key, lang);
  return lang;
}

/** An episode's show's original language, by the show's rating key. */
const showOriginalLanguageCache = new LruMap<string, string | null>(5_000);

/**
 * The language a title was made in: a film's own, an episode's show's. Null
 * without TMDB, or when it has no TMDB id — the player then goes by the file.
 */
async function originalLanguageOf(m: PlexMetadataItem, tmdbId: number | null): Promise<string | null> {
  try {
    if (m.type === "movie") return tmdbId != null ? await tmdbOriginalLanguage("movie", tmdbId) : null;
    if (m.type !== "episode" || !m.grandparentRatingKey) return null;
    const showKey = String(m.grandparentRatingKey);
    if (showOriginalLanguageCache.has(showKey)) return showOriginalLanguageCache.get(showKey)!;
    // An episode's own TMDB id is the episode's; the language is the show's.
    const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${showKey}`,
      { includeGuids: "1" },
    );
    const show = data.MediaContainer.Metadata?.[0];
    const showTmdbId = show ? await resolveTmdbId(show) : null;
    const lang = showTmdbId != null ? await tmdbOriginalLanguage("tv", showTmdbId) : null;
    if (lang != null || showTmdbId == null) showOriginalLanguageCache.set(showKey, lang);
    return lang;
  } catch {
    return null;
  }
}

/** Every film in a TMDB collection, or null on failure. Cached, misses included;
 *  a request that failed outright isn't. */
async function tmdbCollectionParts(collectionId: number): Promise<{ name: string; parts: TmdbPart[] } | null> {
  if (tmdbCollectionCache.has(collectionId)) return tmdbCollectionCache.get(collectionId)!;
  const data = await tmdbGet<{ name?: string; parts?: TmdbPart[] }>(`/collection/${collectionId}`);
  if (!data) return null;
  const result =
    Array.isArray(data.parts) ? { name: data.name ?? "Collection", parts: data.parts } : null;
  tmdbCollectionCache.set(collectionId, result);
  return result;
}

/** Loose title key for matching a TMDB part to a library item — case- and
 *  punctuation-insensitive, so "Spider-Man: Homecoming" == "spidermanhomecoming". */
function collectionTitleKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Release year of a TMDB part, or null. */
function tmdbPartYear(part: TmdbPart): number | undefined {
  const y = part.release_date ? parseInt(part.release_date.slice(0, 4), 10) : NaN;
  return Number.isFinite(y) ? y : undefined;
}

/** A collection member sent to the client. Extends a mapped library item with
 *  the two fields an out-of-library (TMDB) member needs: the inLibrary=false
 *  flag MovieCard keys off, and the tmdbId that drives its request flow. */
type CollectionItem = ReturnType<typeof mapItem> & { inLibrary?: boolean; tmdbId?: number };

/** TMDB "recommendations" results for a movie or show (same shape as parts,
 *  plus the alternate date/name fields TV uses). */
async function tmdbRecommendations(kind: "movie" | "tv", tmdbId: number): Promise<TmdbPart[]> {
  const data = await tmdbGet<{ results?: TmdbPart[] }>(`/${kind}/${tmdbId}/recommendations`);
  return Array.isArray(data?.results) ? data!.results! : [];
}

/** Release/air year of a TMDB result (movies use release_date, TV first_air_date). */
function tmdbResultYear(part: TmdbPart): number | undefined {
  const raw = part.release_date ?? part.first_air_date;
  const y = raw ? parseInt(raw.slice(0, 4), 10) : NaN;
  return Number.isFinite(y) ? y : undefined;
}

// Cache tmdbId → the library item that matches it (or null), so recommendation
// rows don't re-resolve the same title on every visit. Keyed by type since a
// movie and a show can share a tmdbId across their separate id spaces.
const libraryMatchCache = new LruMap<string, PlexMetadataItem | null>(5_000);

/**
 * The library item matching a TMDB result, or null when it isn't owned. Resolved
 * via Plex search (not the `?guid=tmdb://…` filter, which only matches an item's
 * *primary* plex:// guid and so misses owned titles whose TMDB id is a secondary
 * guid). Among the search hits it prefers, in order:
 *   1. an exact TMDB-id match (the search asks for guids) — authoritative, and
 *      immune to naming differences;
 *   2. an exact normalised-title match within a year;
 *   3. a title that is a prefix/suffix of the other within the same year — so
 *      Plex's "Daredevil" still matches TMDB's "Marvel's Daredevil".
 */
async function findLibraryMatch(part: TmdbPart, type: string): Promise<PlexMetadataItem | null> {
  const title = part.title ?? part.name ?? "";
  const key = `${type}:${part.id}`;
  const indexed = findIndexedLibraryItem({
    tmdbId: part.id,
    title,
    type,
    year: tmdbResultYear(part),
  });
  if (indexed !== undefined) return indexed as PlexMetadataItem | null;
  if (libraryMatchCache.has(key)) return libraryMatchCache.get(key)!;
  let found: PlexMetadataItem | null = null;
  if (title) {
    try {
      const data = await plexJSON<{ MediaContainer: { Hub?: Array<{ Metadata?: PlexMetadataItem[] }> } }>(
        "/hubs/search",
        { query: title, limit: "12", includeGuids: "1" },
      );
      const wantKey = collectionTitleKey(title);
      const year = tmdbResultYear(part);
      // Library hits of the right type (a section id means it's owned, not an
      // online Discover result).
      const candidates = (data.MediaContainer.Hub || [])
        .flatMap((h) => h.Metadata || [])
        .filter((c) => c.type === type && c.librarySectionID != null && c.title != null);

      const yearOk = (c: PlexMetadataItem) =>
        year == null || c.year == null || Math.abs(c.year - year) <= 1;
      const keyOf = (c: PlexMetadataItem) => collectionTitleKey(c.title!);

      found =
        // 1. Exact TMDB id — authoritative regardless of how the title is spelled.
        candidates.find((c) => tmdbIdFromGuids(c.Guid) === part.id) ??
        // 2. Exact normalised title within a year.
        candidates.find((c) => keyOf(c) === wantKey && yearOk(c)) ??
        // 3. Prefix/suffix title (e.g. "daredevil" ⊂ "marvelsdaredevil"), same
        //    year — a studio prefix TMDB adds shouldn't drop the match. Guard on
        //    a real year so a short title can't loosely match an unrelated one.
        candidates.find(
          (c) =>
            year != null &&
            c.year === year &&
            (keyOf(c).includes(wantKey) || wantKey.includes(keyOf(c))),
        ) ??
        null;
    } catch {
      found = null;
    }
  }
  libraryMatchCache.set(key, found);
  return found;
}

/**
 * GET /api/plex/collections/:ratingKey
 * The (small) collections this library item belongs to, each with its members —
 * for the "also in this collection" rows on a movie/show detail page. The item
 * itself is kept in each row (as Plex does on its own detail pages), and
 * collections larger than the per-type cap (movies 30, shows 10) are dropped
 * entirely.
 *
 * For movies, when a TMDB_API_KEY is set, the film's TMDB collection supplies
 * the *full* franchise: owned films render as playable cards, missing ones as
 * "Not in library" cards (inLibrary=false + tmdbId) that open the request flow —
 * so the row shows the whole set, not only what's owned. The matching owned-only
 * Plex collection is dropped in favour of this fuller row; any unrelated Plex
 * collections (e.g. a personal "Christmas Movies") are kept as-is.
 *
 * Also returns `recommendations` — TMDB's "you might also like" list for the
 * "More Like This" row — computed here (rather than in its own endpoint) so it
 * can exclude anything already shown in a collection above. See
 * buildRecommendations for the library-first, fill-to-target ordering.
 *
 * Returns { collections: [], recommendations: [] } (never an error) when there's
 * nothing to show, so the client can render each row or nothing.
 */
router.get("/collections/:ratingKey", async (req: Request, res: Response) => {
  const ratingKey = req.params.ratingKey as string;
  if (!NUMERIC_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }

  const cached = getRelatedCached(ratingKey);
  if (cached) {
    res.json(cached);
    return;
  }
  // Every success path goes through here so the answer is cached once, wherever
  // it was produced. Assembling it costs several Plex calls plus a TMDB
  // recommendations lookup, which is why these rows lagged the rest of the page.
  const send = (payload: RelatedPayload) => {
    relatedCache.set(ratingKey, { payload, at: Date.now() });
    writeDetailCache("related", ratingKey, payload);
    res.json(payload);
  };

  try {
    // Which collections does this item belong to? Plex only lists them on the
    // item's own metadata (as Collection tags), and only with includeCollections.
    // includeGuids brings the external-id list (tmdb://…) needed to resolve the
    // TMDB collection below.
    const metaData = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${ratingKey}`,
      { includeCollections: "1", includeGuids: "1" },
    );
    const m = metaData.MediaContainer.Metadata?.[0];
    if (!m) {
      res.status(404).json({ error: "Item not found" });
      return;
    }

    const sectionId = m.librarySectionID;
    // Not a local library item (online result) — nothing to show.
    if (sectionId == null) {
      send({ collections: [], recommendations: [] });
      return;
    }

    // Size cap depends on the item type — movies allow larger sets than shows.
    const maxItems = collectionMaxItems(m.type);
    // Resolved once — used for the movie's TMDB franchise row and for the
    // recommendations row below. Null when there's no TMDB id (or no key).
    const itemTmdbId = TMDB_API_KEY ? await resolveTmdbId(m) : null;

    // ── Owned rows: the small Plex collections this item is in ──────────
    // Each carries its owned members (used both to render the row and, below, to
    // tell which TMDB franchise films are already in the library).
    const memberTitles = new Set((m.Collection || []).map((c) => c.tag).filter(Boolean));
    const plexRows: Array<{ ratingKey: string; title: string; children: PlexMetadataItem[] }> = [];
    if (memberTitles.size > 0) {
      // The item's Collection tags carry only titles — the ratingKey (to list
      // members) and childCount (to size-filter) live on the section's
      // collection list, matched back by title.
      const collData = await plexJSON<{
        MediaContainer: { Metadata?: PlexMetadataItem[]; Directory?: PlexMetadataItem[] };
      }>(`/library/sections/${sectionId}/collections`);
      const sectionCollections =
        collData.MediaContainer.Metadata || collData.MediaContainer.Directory || [];

      // Only the small collections this item is in — sized down here so a large
      // collection (Trending) is skipped without ever fetching its members.
      const matched = sectionCollections.filter(
        (c) =>
          memberTitles.has(c.title) &&
          (c.childCount ?? 0) > 0 &&
          (c.childCount ?? 0) <= maxItems,
      );
      for (const c of matched) {
        const childrenData = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
          `/library/collections/${c.ratingKey}/children`,
        );
        const children = childrenData.MediaContainer.Metadata || [];
        if (children.length > 0) plexRows.push({ ratingKey: String(c.ratingKey), title: c.title, children });
      }
    }

    // ── Franchise row: the full TMDB collection, owned + missing (movies) ──
    let tmdbRow: { ratingKey: string; title: string; items: CollectionItem[] } | null = null;
    let consumedPlexRatingKey: string | null = null;
    if (m.type === "movie" && TMDB_API_KEY) {
      const coll = itemTmdbId != null ? await tmdbMovieCollection(itemTmdbId) : null;
      const collParts = coll ? await tmdbCollectionParts(coll.id) : null;
      // Same size cap as Plex collections (movie cap) — skip a sprawling
      // franchise entirely.
      if (coll && collParts && collParts.parts.length > 0 && collParts.parts.length <= maxItems) {
        // Everything the library owns that could be a franchise film: this movie
        // plus every member of the matched Plex collections, keyed by loose title.
        const ownedByTitle = new Map<string, PlexMetadataItem>();
        const addOwned = (item: PlexMetadataItem) => {
          if (item.title) ownedByTitle.set(collectionTitleKey(item.title), item);
        };
        addOwned(m);
        for (const row of plexRows) for (const child of row.children) addOwned(child);

        // Chronological, but undated films (typically unreleased entries with no
        // year, always out-of-library) sort to the very end rather than the front
        // — an empty release_date would otherwise sort before every real date.
        const parts = [...collParts.parts].sort((a, b) =>
          (a.release_date || "9999-99-99").localeCompare(b.release_date || "9999-99-99"),
        );
        const items: CollectionItem[] = await Promise.all(
          parts.map(async (part) => {
            const partTitle = part.title ?? part.name ?? "";
            // Prefer the item from the movie's Plex collection (no lookup needed);
            // otherwise search the library, so a franchise film that's owned but
            // not in any Plex collection still resolves as owned instead of
            // wrongly showing "Not in library".
            const owned =
              ownedByTitle.get(collectionTitleKey(partTitle)) ?? (await findLibraryMatch(part, "movie"));
            if (owned) return mapItem(owned);
            // Missing from the library — a non-playable, requestable card. Poster
            // is proxied the same way as Discover search results.
            return {
              ratingKey: `tmdb:${part.id}`,
              title: partTitle,
              year: tmdbPartYear(part),
              type: "movie",
              thumb: part.poster_path
                ? externalThumbUrl(`https://image.tmdb.org/t/p/w500${part.poster_path}`)
                : null,
              inLibrary: false,
              tmdbId: part.id,
            } as CollectionItem;
          }),
        );
        tmdbRow = { ratingKey: `tmdb-collection:${coll.id}`, title: coll.name, items };

        // Drop the Plex collection that is this same franchise so the page doesn't
        // show two near-identical rows; unrelated personal collections stay. The
        // TMDB row already holds those owned films (resolved to their library
        // ratingKeys), so a Plex collection whose every member appears in the TMDB
        // row is the duplicate. Matching on ratingKey — not title — survives films
        // Plex and TMDB name differently (e.g. the regional "Salazar's Revenge" vs
        // "Dead Men Tell No Tales"), which a title match would miss, leaving both
        // rows on screen.
        const tmdbOwnedKeys = new Set(
          items.filter((it) => it.inLibrary !== false).map((it) => String(it.ratingKey)),
        );
        const franchiseRow = plexRows.find(
          (row) =>
            row.children.length > 0 &&
            row.children.every((child) => tmdbOwnedKeys.has(String(child.ratingKey))),
        );
        if (franchiseRow) consumedPlexRatingKey = franchiseRow.ratingKey;
      }
    }

    // Franchise row first, then the remaining (unrelated) owned collections. The
    // item being viewed stays in every row — Plex keeps it on its own detail
    // pages too.
    const collections: Array<{ ratingKey: string; title: string; items: CollectionItem[] }> = [];
    const seenTitles = new Set<string>();
    // Never emit two rows with the same collection name. The ratingKey dedup above
    // drops the Plex collection matching the TMDB franchise, but as a safety net
    // this also collapses an identically-named Plex collection it missed (or a
    // duplicate collection in the library), so "Pirates of the Caribbean
    // Collection" can't render twice. First one wins — the TMDB row leads.
    const add = (row: { ratingKey: string; title: string; items: CollectionItem[] }) => {
      const key = collectionTitleKey(row.title);
      if (seenTitles.has(key)) return;
      seenTitles.add(key);
      collections.push(row);
    };
    if (tmdbRow) add(tmdbRow);
    for (const row of plexRows) {
      if (row.ratingKey === consumedPlexRatingKey) continue;
      add({ ratingKey: row.ratingKey, title: row.title, items: row.children.map(mapItem) });
    }

    // ── "More Like This": TMDB recommendations, minus collection items ──
    const recommendations = await buildRecommendations(m, itemTmdbId, collections);

    send({ collections, recommendations });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError") console.warn("Collections error:", plexFailure(err));
    else console.error("Collections error:", err);
    // A saved answer past its age is still better than none.
    const stale = readDetailCache<RelatedPayload>("related", ratingKey);
    if (stale) {
      res.json(stale.payload);
      return;
    }
    res.status(502).json({ error: "Failed to fetch collections" });
  }
});

// How many TMDB recommendations to resolve ownership for (bounds the per-title
// Plex searches), and the size the row is topped up to with out-of-library
// suggestions when the library doesn't supply enough on its own.
const RECOMMENDATIONS_POOL = 20;
const RECOMMENDATIONS_MIN_TOTAL = 8;

/**
 * Build the "More Like This" row for a movie/show from TMDB recommendations.
 *
 * Titles already shown in one of the page's collection rows are excluded (no
 * repeats). What's left is split into library titles and out-of-library ones;
 * every library title is shown, and out-of-library titles top the row up only
 * until it reaches RECOMMENDATIONS_MIN_TOTAL. So a library-rich list shows all
 * of its owned matches and nothing external, while a sparse one is filled with
 * requestable suggestions to the target size.
 *
 * Empty without a TMDB key / id, for episodes-and-the-like, or on any failure —
 * the row is a nicety, never allowed to break the page.
 */
async function buildRecommendations(
  m: PlexMetadataItem,
  itemTmdbId: number | null,
  collections: Array<{ items: CollectionItem[] }>,
): Promise<CollectionItem[]> {
  if (!TMDB_API_KEY || itemTmdbId == null || (m.type !== "movie" && m.type !== "show")) return [];
  try {
    // Everything already on the page (in a collection row) — excluded so a
    // suggestion never duplicates a collection entry. Keyed loosely by title,
    // plus by tmdbId for the out-of-library collection members that carry one.
    const shownTitleKeys = new Set<string>();
    const shownTmdbIds = new Set<number>();
    for (const coll of collections)
      for (const it of coll.items) {
        if (it.title) shownTitleKeys.add(collectionTitleKey(it.title));
        if (it.tmdbId != null) shownTmdbIds.add(it.tmdbId);
      }

    const kind = m.type === "show" ? "tv" : "movie";
    const recs = (await tmdbRecommendations(kind, itemTmdbId))
      // Needs a poster to render a card and an id to resolve/request; drop any
      // that's already shown in a collection above.
      .filter((r) => r.id != null && !!r.poster_path)
      .filter(
        (r) =>
          !shownTmdbIds.has(r.id) &&
          !shownTitleKeys.has(collectionTitleKey(r.title ?? r.name ?? "")),
      )
      .slice(0, RECOMMENDATIONS_POOL);

    // Resolve library ownership for each in parallel — owned ones become
    // playable cards, the rest requestable "not in library" cards.
    const resolved = await Promise.all(
      recs.map(async (r) => {
        const owned = await findLibraryMatch(r, m.type);
        if (owned) return { inLibrary: true, item: mapItem(owned) as CollectionItem };
        const external: CollectionItem = {
          ratingKey: `tmdb:${r.id}`,
          title: r.title ?? r.name ?? "",
          year: tmdbResultYear(r),
          type: m.type,
          thumb: externalThumbUrl(`https://image.tmdb.org/t/p/w500${r.poster_path}`),
          inLibrary: false,
          tmdbId: r.id,
        };
        return { inLibrary: false, item: external };
      }),
    );

    // A search-resolved owned title can still turn out to be a collection member
    // (the pre-filter keys off the TMDB title, the match off Plex's) — drop those.
    const libraryRecs = resolved
      .filter((r) => r.inLibrary)
      .map((r) => r.item)
      .filter((it) => !it.title || !shownTitleKeys.has(collectionTitleKey(it.title)));
    const externalRecs = resolved.filter((r) => !r.inLibrary).map((r) => r.item);

    // Show every library suggestion; fill with out-of-library ones only up to
    // the target total.
    const fill = Math.max(0, RECOMMENDATIONS_MIN_TOTAL - libraryRecs.length);
    return [...libraryRecs, ...externalRecs.slice(0, fill)];
  } catch (err) {
    console.error("Recommendations error:", err);
    return [];
  }
}

/**
 * GET /api/plex/tmdb/meta?tmdbId=123&type=movie|show
 * Full detail metadata for an out-of-library collection/recommendation member.
 * Those carry a TMDB id but no plex:// guid, so /discover/meta (which keys off
 * the guid) can't resolve them — their detail page would otherwise show no
 * description. Returns the same shape as /discover/meta so ExternalDetail renders
 * it identically. Requires TMDB_API_KEY.
 */
router.get("/tmdb/meta", async (req: Request, res: Response) => {
  const tmdbId = String(req.query.tmdbId ?? "");
  const type = String(req.query.type ?? "movie");
  if (!NUMERIC_RE.test(tmdbId) || (type !== "movie" && type !== "show")) {
    res.status(400).json({ error: "Invalid tmdbId or type" });
    return;
  }
  if (!TMDB_API_KEY) {
    res.status(404).json({ error: "Details not available" });
    return;
  }
  try {
    const data = await tmdbGet<{
      title?: string;
      name?: string;
      overview?: string;
      release_date?: string;
      first_air_date?: string;
      runtime?: number;
      episode_run_time?: number[];
      poster_path?: string | null;
      genres?: Array<{ name?: string }>;
      credits?: {
        cast?: Array<{ name?: string; character?: string; profile_path?: string | null }>;
        crew?: Array<{ name?: string; job?: string; profile_path?: string | null }>;
      };
    }>(
      `/${type === "show" ? "tv" : "movie"}/${tmdbId}`,
      // Credits ride along on the detail request rather than costing a second
      // round trip — the cast row is rendered with the rest of the page.
      { append_to_response: "credits" },
    );
    if (!data) {
      res.status(404).json({ error: "Details not available" });
      return;
    }
    const yearStr = (data.release_date ?? data.first_air_date ?? "").slice(0, 4);
    // Movie runtime is a single value; TV reports a per-episode array.
    const runtimeMin = data.runtime ?? data.episode_run_time?.[0] ?? null;
    // TMDB-only recommendation items do not carry a plex:// guid. Resolve the
    // title through Plex Discover so their ratings still come from Plex rather
    // than silently disappearing on the external detail page.
    const externalTitle = data.title ?? data.name ?? "";
    let ratings = mapPlexRatings({});
    if (externalTitle) {
      const matches = await searchDiscover(externalTitle);
      const normalizedTitle = externalTitle.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const match = matches.find((candidate) =>
        tmdbIdFromGuids(candidate.Guid) === Number(tmdbId)
        && candidate.type === type,
      ) ?? matches.find((candidate) => {
        const candidateTitle = String(candidate.title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        return candidate.type === type && candidateTitle === normalizedTitle
          && (candidate.year == null || !yearStr || candidate.year === Number(yearStr));
      });
      if (match) {
        // Search records can omit Rating[] even though the full Plex provider
        // record has it. Follow the plex:// guid when available.
        const providerId = /^plex:\/\/[^/]+\/(.+)$/.exec(match.guid ?? "")?.[1];
        const detailed = providerId ? await fetchDiscoverMeta(providerId) : null;
        ratings = mapPlexRatings(detailed ?? match);
      }
    }
    res.json({
      title: externalTitle,
      year: yearStr ? Number(yearStr) : null,
      summary: data.overview || null,
      genres: (data.genres ?? []).map((g) => g.name).filter(Boolean),
      duration: runtimeMin != null ? runtimeMin * 60000 : null,
      contentRating: null,
      type,
      thumb: data.poster_path
        ? externalThumbUrl(`https://image.tmdb.org/t/p/w500${data.poster_path}`)
        : null,
      tmdbId: Number(tmdbId),
      ratings,
      // Same credit shape the library meta endpoint returns, so the detail pages
      // render one Cast & Crew component regardless of where the title came from.
      cast: tmdbCredits(data.credits?.cast, MAX_CAST, (c) => c.character),
      directors: tmdbCredits(
        (data.credits?.crew ?? []).filter((c) => c.job === "Director"), 10, (c) => c.job,
      ),
      writers: tmdbCredits(
        (data.credits?.crew ?? []).filter((c) => c.job === "Writer" || c.job === "Screenplay"),
        10,
        (c) => c.job,
      ),
    });
  } catch (err) {
    console.error("TMDB meta error:", err);
    res.status(502).json({ error: "Failed to fetch details" });
  }
});

/**
 * The library's movie and TV sections, cached.
 *
 * The list changes about never and the person page wants it every time it
 * opens. Short-lived rather than permanent so a library added mid-session still
 * turns up without a restart.
 */
let sectionListCache: { at: number; sections: Array<{ id: string; type: string }> } | null = null;
const SECTION_LIST_TTL_MS = 5 * 60 * 1000;

async function browsableSections(): Promise<Array<{ id: string; type: string }>> {
  const now = Date.now();
  if (sectionListCache && now - sectionListCache.at < SECTION_LIST_TTL_MS) {
    return sectionListCache.sections;
  }
  const data = await plexJSON<{ MediaContainer: { Directory?: PlexDirectory[] } }>("/library/sections");
  const sections = (data.MediaContainer.Directory || [])
    .filter((d) => ALLOWED_SECTION_TYPES.has(d.type))
    .map((d) => ({ id: d.key, type: d.type }));
  sectionListCache = { at: now, sections };
  return sections;
}

/**
 * The roles a person page asks Plex about, and the filter each is spelled with.
 *
 * Writers and producers are here as well as the two the cast row links from,
 * because the question the page answers is "what have they made" and a
 * director-writer's writing credits are not a footnote. Plex ignores a filter a
 * section doesn't index, which costs one empty answer.
 */
const PERSON_FILTERS = ["actor", "director", "writer", "producer"] as const;
type PersonFilter = (typeof PERSON_FILTERS)[number];

/** name → the tag id per role, misses included. A name Plex doesn't index won't
 *  start being indexed on the next page view. */
const personTagIdCache = new LruMap<string, Map<PersonFilter, number>>(2_000);

/**
 * The ids Plex files a person's credits under — one per role, not one per person.
 *
 * This is the part that isn't obvious. Plex tags are typed: the same human is a
 * different row in the tags table as an actor and as a director, with a
 * different id in each. Filtering `?director=` with the id from the actor hub
 * matches nothing, silently — which is how a director's own films came back as
 * "not in library" on their own page while their two acting credits came back
 * fine.
 *
 * The search hubs are already split by role, so the id for each comes from the
 * hub named after it.
 *
 * Asked of Plex rather than passed down from whichever credit was clicked:
 * every surface that can open a person page would otherwise have to carry it,
 * and a previous attempt at that shipped a version where no credit carried one
 * and every cast member was silently unclickable.
 */
async function personTagIds(name: string): Promise<Map<PersonFilter, number>> {
  const key = name.toLowerCase();
  const cached = personTagIdCache.get(key);
  if (cached) return cached;
  const ids = new Map<PersonFilter, number>();
  try {
    const data = await plexJSON<{
      MediaContainer: {
        Hub?: Array<{
          hubIdentifier?: string;
          Directory?: Array<{ id?: number; tag?: string; title?: string; ratingKey?: string }>;
        }>;
      };
    }>("/hubs/search", { query: name, limit: "10" });
    for (const hub of data.MediaContainer.Hub || []) {
      // Same test the search route uses: only the hub identifier tells a person
      // apart from a genre or a collection, which share the "tag" type. The
      // captured word is the role, which is also the filter's name.
      const role = PERSON_HUB_RE.exec(hub.hubIdentifier ?? "")?.[2]?.toLowerCase();
      if (!role) continue;
      const filter = PERSON_FILTERS.find((f) => f === role);
      if (!filter || ids.has(filter)) continue;
      for (const d of hub.Directory || []) {
        // A ratingKey means a library object, not a tag.
        if (d.ratingKey != null || d.id == null) continue;
        if ((d.tag ?? d.title ?? "").toLowerCase() !== key) continue;
        ids.set(filter, d.id);
        break;
      }
    }
  } catch {
    // Leaves the map empty, which sends the caller down the TMDB path.
  }
  personTagIdCache.set(key, ids);
  return ids;
}

/**
 * Everything in the library credited to one person, asked of Plex directly.
 *
 * Plex indexes its own cast and crew: filtering a section by the person's tag
 * id returns exactly the titles they are credited on, already scoped to what is
 * actually on the shelf. A handful of requests to a server on the LAN, and
 * every one of them is the answer.
 *
 * One id per role, because Plex's tags are typed and the same human has a
 * different id as an actor than as a director — see personTagIds.
 *
 * The alternative — and what this used to do, despite the comment above it
 * saying otherwise for months — was to ask TMDB who they are, ask TMDB for
 * their complete filmography, and then test up to eighty of those credits for
 * ownership one by one. Three internet round trips and eighty lookups to
 * produce a list Plex already had, which is where the five to ten seconds went.
 */
async function libraryCreditsFor(tagIds: Map<PersonFilter, number>) {
  const sections = await browsableSections();
  const byKey = new Map<string, { item: ReturnType<typeof mapItem>; type: string }>();
  // What was found, in the two shapes a TMDB credit can be recognised by, so the
  // out-of-library half below can leave out what is already on the shelf.
  const ownedTmdbIds = new Set<number>();
  const ownedTitleKeys = new Set<string>();

  await Promise.all(
    sections.flatMap((section) =>
      [...tagIds].map(async ([filter, tagId]) => {
        try {
          const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
            `/library/sections/${section.id}/all`,
            // The guids come back in the same response, which is what makes
            // matching against TMDB exact instead of a title comparison.
            { [filter]: String(tagId), includeGuids: "1" },
          );
          for (const m of data.MediaContainer.Metadata || []) {
            const item = mapItem(m);
            // Someone can be both actor and director on the same title; the
            // page lists it once either way.
            if (!byKey.has(item.ratingKey)) byKey.set(item.ratingKey, { item, type: section.type });
            const tmdbId = tmdbIdFromGuids(m.Guid);
            if (tmdbId != null) ownedTmdbIds.add(tmdbId);
            // Belt and braces: not every Plex agent files a tmdb:// guid, and a
            // title match is better than showing the same film twice.
            if (m.title) ownedTitleKeys.add(collectionTitleKey(m.title));
          }
        } catch {
          // One filter failing (an older server that doesn't index directors,
          // say) must not cost the rest of the page.
        }
      }),
    ),
  );

  const of = (type: string) =>
    [...byKey.values()].filter((e) => e.type === type).map((e) => e.item).sort(byReleaseDate);
  return { movies: of("movie"), shows: of("show"), ownedTmdbIds, ownedTitleKeys };
}

/** Newest first, which is the order both halves of a person page are shown in. */
const byReleaseDate = (a: { year?: number }, b: { year?: number }) => (b.year ?? 0) - (a.year ?? 0);

/**
 * A ceiling on the out-of-library half, which is otherwise unbounded.
 *
 * Every card loads its poster eagerly and the rows aren't virtualised, so "all
 * of them" for someone with four hundred credits is four hundred images. High
 * enough to be "all of them" for anybody with a real career.
 */
const MAX_EXTERNAL_CREDITS = 200;

/**
 * The rest of someone's filmography: what they are credited on that the library
 * doesn't have, as requestable cards.
 *
 * Same shape and same treatment as the out-of-library half of "More Like This",
 * so a card behaves identically wherever it is met.
 */
function externalCreditsFor(
  credits: TmdbCredit[],
  mediaType: string,
  type: string,
  ownedTmdbIds: Set<number>,
  ownedTitleKeys: Set<string>,
): CollectionItem[] {
  const seen = new Set<number>();
  const out: CollectionItem[] = [];
  for (const c of credits) {
    if (c.media_type !== mediaType || c.id == null) continue;
    // A poster is what makes a card; an entry without one is a stub.
    if (!c.poster_path) continue;
    if (seen.has(c.id) || ownedTmdbIds.has(c.id)) continue;
    const title = c.title ?? c.name ?? "";
    if (!title || ownedTitleKeys.has(collectionTitleKey(title))) continue;
    seen.add(c.id);
    out.push({
      ratingKey: `tmdb:${c.id}`,
      title,
      year: tmdbResultYear(c),
      type,
      thumb: externalThumbUrl(`https://image.tmdb.org/t/p/w500${c.poster_path}`),
      inLibrary: false,
      tmdbId: c.id,
    });
  }
  return out.sort(byReleaseDate).slice(0, MAX_EXTERNAL_CREDITS);
}

/**
 * Who someone is and everything they are credited on, from TMDB.
 *
 * Two round trips — the id has to be looked up before the credits can be asked
 * for — and both are optional. With no TMDB key, or a name it doesn't know, the
 * page falls back to the library half alone, which is the part that matters.
 */
async function tmdbPersonAndCredits(name: string) {
  const person = await tmdbPerson(name).catch(() => null);
  if (!person) return { person: null, credits: [] as TmdbCredit[] };
  const credits = await tmdbGet<{ cast?: TmdbCredit[]; crew?: TmdbCredit[] }>(
    `/person/${person.tmdbId}/combined_credits`,
  ).catch(() => null);
  return {
    person,
    // Parts they played plus films they directed — the two the cast row links
    // from, and the same pair the library half is filtered on. Appearances as
    // themselves are dropped: see isPerformance.
    credits: [
      ...(credits?.cast ?? []).filter(isPerformance),
      ...(credits?.crew ?? []).filter((c) => c.job === "Director"),
    ],
  };
}

/**
 * GET /api/plex/person?name=<name>
 *
 * A cast/crew member's page: their biography and photo, everything in the
 * library they worked on, and the rest of their career behind it as requestable
 * cards. Split into movies and shows.
 *
 * When Plex indexes the person the filmography comes straight from it, and the
 * only thing left to wait on is TMDB. When it doesn't — somebody credited on
 * nothing you own — it falls back to reconstructing the filmography out of TMDB
 * credits and ownership checks, which is slow and says so in the log.
 *
 * The biography has no Plex equivalent either way, so it comes from TMDB,
 * matched by name, and is fetched alongside the filmography rather than before
 * it. It's optional: with no TMDB key, or no match, the page still lists the
 * filmography and simply omits the prose.
 */
router.get("/person", async (req: Request, res: Response) => {
  const name = typeof req.query.name === "string" ? req.query.name.trim().slice(0, 200) : "";
  if (!name) {
    res.status(400).json({ error: "Missing name" });
    return;
  }
  // One id per role Plex knows this person in. Empty means Plex has never
  // heard of them, which is the only case the slow path is for.
  const tagIds = await personTagIds(name);

  if (tagIds.size > 0) {
    try {
      // Side by side: the library half is local and quick, the TMDB half is two
      // round trips, and the page wants both. Waiting for them in turn made the
      // page as slow as the sum of the two for no reason.
      const [owned, extra] = await Promise.all([
        libraryCreditsFor(tagIds),
        tmdbPersonAndCredits(name),
      ]);
      const rest = (mediaType: string, type: string) =>
        externalCreditsFor(extra.credits, mediaType, type, owned.ownedTmdbIds, owned.ownedTitleKeys);
      // What's on the shelf first, then the rest of the career behind it — the
      // same order, and the same requestable cards, as "More Like This".
      const movies = [...owned.movies, ...rest("movie", "movie")];
      const shows = [...owned.shows, ...rest("tv", "show")];
      logEvent("Person", "filmography from Plex", {
        name,
        // Which roles Plex knows them in, and under which id. A page missing
        // half a career is usually a role missing from this list.
        tags: [...tagIds].map(([role, id]) => `${role}=${id}`).join(" "),
        movies: `${owned.movies.length}+${movies.length - owned.movies.length}`,
        shows: `${owned.shows.length}+${shows.length - owned.shows.length}`,
      });
      res.json({
        name: extra.person?.name ?? name,
        thumb: extra.person?.thumb ?? null,
        biography: extra.person?.biography ?? null,
        birthday: extra.person?.birthday ?? null,
        deathday: extra.person?.deathday ?? null,
        placeOfBirth: extra.person?.placeOfBirth ?? null,
        knownFor: extra.person?.knownFor ?? null,
        movies,
        shows,
      });
      return;
    } catch (err) {
      // Plex couldn't answer — fall through to the TMDB reconstruction below
      // rather than showing an empty page.
      console.error("Person credits error (falling back to TMDB):", err);
    }
  }

  // Plex doesn't index this person, so their filmography has to be rebuilt out
  // of TMDB credits and one ownership check per credit. Slow and worth saying so.
  logEvent("Person", "no Plex tag, rebuilding from TMDB", { name });

  try {
    const person = await tmdbPerson(name);
    if (!person) {
      // No TMDB key, or nobody by that name. The page still renders — it just
      // has nothing to show, which is a truthful answer rather than an error.
      res.json({ name, thumb: null, biography: null, birthday: null, deathday: null,
                 placeOfBirth: null, knownFor: null, movies: [], shows: [] });
      return;
    }

    const credits = await tmdbGet<{
      cast?: TmdbCredit[];
      crew?: TmdbCredit[];
    }>(`/person/${person.tmdbId}/combined_credits`);

    // Same rule as the fast path above: parts played and films directed. Other
    // crew jobs would pad the page with titles nobody associates with the
    // person, and appearances as themselves are not parts at all.
    const all = [
      ...(credits?.cast ?? []).filter(isPerformance),
      ...(credits?.crew ?? []).filter((c) => c.job === "Director"),
    ];

    // Most-known first, so the per-title library lookups below are spent on the
    // credits actually worth showing.
    const rank = (c: TmdbCredit) => c.popularity ?? 0;
    const pick = (mediaType: string) => {
      const byId = new Map<number, TmdbCredit>();
      for (const c of all) {
        if (c.media_type !== mediaType || c.id == null) continue;
        if (!byId.has(c.id)) byId.set(c.id, c);
      }
      return [...byId.values()].sort((a, b) => rank(b) - rank(a)).slice(0, MAX_PERSON_CREDITS);
    };

    // Only what's actually here. findLibraryMatch is the same ownership check the
    // recommendation rows use, and it's cached, so a second visit is nearly free.
    const resolve = async (credits: TmdbCredit[], type: string) => {
      const matches = await Promise.all(
        credits.map(async (c) => {
          const owned = await findLibraryMatch(c, type);
          return owned ? mapItem(owned) : null;
        }),
      );
      return matches.filter((m): m is ReturnType<typeof mapItem> => m !== null);
    };

    const [movies, shows] = await Promise.all([
      resolve(pick("movie"), "movie"),
      resolve(pick("tv"), "show"),
    ]);

    const byYear = (a: { year?: number }, b: { year?: number }) => (b.year ?? 0) - (a.year ?? 0);
    movies.sort(byYear);
    shows.sort(byYear);

    res.json({
      name: person.name,
      thumb: person.thumb,
      biography: person.biography,
      birthday: person.birthday,
      deathday: person.deathday,
      placeOfBirth: person.placeOfBirth,
      knownFor: person.knownFor,
      movies,
      shows,
    });
  } catch (err) {
    console.error("Person error:", err);
    res.status(502).json({ error: "Failed to fetch person" });
  }
});

/** Credits to test for ownership per kind. Beyond this the tail is bit parts
 *  and guest spots, and each one costs a library lookup. */
const MAX_PERSON_CREDITS = 40;

/** A TMDB combined-credits entry. Extends TmdbPart so it can be handed straight
 *  to findLibraryMatch, which is the same ownership test the related rows use. */
interface TmdbCredit extends TmdbPart {
  media_type?: string;
  job?: string;
  popularity?: number;
  /** The part played. "Self", "Himself" and friends mean they turned up as
   *  themselves, which is not a part — see isPerformance. */
  character?: string;
  genre_ids?: number[];
}

/**
 * Characters that mean somebody appeared rather than acted.
 *
 * TMDB files a talk show sofa, a documentary interview and a clip of old
 * footage as cast credits, all with the person's own name in the character
 * field. On a page meant to answer "what have they been in", those are noise —
 * a working actor's list is otherwise half chat shows.
 */
const APPEARANCE_CHARACTER_RE =
  /^\s*(self|him\s*self|her\s*self|them\s*selves)\b|\(?\barchive footage\b/i;

/**
 * TMDB genre ids for formats nobody is cast in: talk (10767), news (10763),
 * reality (10764). The character field usually gives these away on its own;
 * this catches the ones filed with no character at all.
 */
const APPEARANCE_GENRE_IDS = new Set([10763, 10764, 10767]);

/** Whether a cast credit is a part they played, rather than an appearance. */
function isPerformance(credit: TmdbCredit): boolean {
  if (APPEARANCE_CHARACTER_RE.test(credit.character ?? "")) return false;
  return !(credit.genre_ids ?? []).some((g) => APPEARANCE_GENRE_IDS.has(g));
}

/** TMDB person lookup by name, cached (misses included — a name TMDB doesn't
 *  know won't start knowing it on the next page view). A request that failed
 *  outright isn't: kept, TMDB down for a moment left the person without a
 *  biography or the rest of their career until the server restarted. */
const tmdbPersonCache = new LruMap<string, TmdbPerson | null>(2_000);

interface TmdbPerson {
  tmdbId: number;
  name: string;
  thumb: string | null;
  biography: string | null;
  birthday: string | null;
  deathday: string | null;
  placeOfBirth: string | null;
  knownFor: string | null;
}

async function tmdbPerson(name: string): Promise<TmdbPerson | null> {
  const key = name.toLowerCase();
  if (tmdbPersonCache.has(key)) return tmdbPersonCache.get(key)!;

  const search = await tmdbGet<{ results?: Array<{ id: number }> }>("/search/person", {
    query: name,
  });
  if (!search) return null;
  const id = search.results?.[0]?.id;
  let result: TmdbPerson | null = null;
  if (id != null) {
    const p = await tmdbGet<{
      name?: string;
      biography?: string;
      birthday?: string | null;
      deathday?: string | null;
      place_of_birth?: string | null;
      known_for_department?: string | null;
      profile_path?: string | null;
    }>(`/person/${id}`);
    if (p) {
      result = {
        tmdbId: id,
        name: p.name ?? name,
        thumb: p.profile_path
          ? externalThumbUrl(`https://image.tmdb.org/t/p/w500${p.profile_path}`)
          : null,
        biography: p.biography || null,
        birthday: p.birthday || null,
        deathday: p.deathday || null,
        placeOfBirth: p.place_of_birth || null,
        knownFor: p.known_for_department || null,
      };
    } else {
      return null;
    }
  }
  tmdbPersonCache.set(key, result);
  return result;
}

/**
 * GET /api/plex/siblings/:ratingKey
 * Resolve the episodes either side of this one: { episode, prev, next } — the
 * two neighbours each nullable, and `episode` saying whether there is a series
 * around this item at all.
 *
 * Uses /allLeaves, which returns every episode of a show already ordered by
 * season then episode — so "the elements either side of mine" give season
 * rollover (S1E10 → S2E1, and back) for free, with no extra request and no
 * boundary special case. Both directions come from one pass, so previous costs
 * nothing on top of next.
 *
 * Returns 200 with nulls — rather than an error — for movies, the first/last
 * episode, and anything unresolvable, since "there is no episode that way" is a
 * normal answer the client renders as a disabled button. `episode` is what
 * separates the two: at the end of a series the client draws the button greyed
 * out, and on a film it draws no episode buttons at all.
 *
 * Note: a show with a Season 0 has its specials in allLeaves (usually first), so
 * the last special rolls into S1E1. Rare, and filtering would need a rule about
 * whether the current episode is itself a special.
 */
/** How many episodes of one season we'll describe. Long-running soaps aside, no
 *  real season approaches this; it bounds a hostile or broken id. */
const MAX_SEASON_EPISODES = 200;

/** A TMDB episode, as TMDB returns it. */
interface TmdbRawEpisode {
  episode_number?: number;
  name?: string;
  overview?: string;
  air_date?: string | null;
  still_path?: string | null;
  runtime?: number | null;
}

/**
 * The shape both sources are normalised into.
 *
 * `still` is already a URL this server will serve — TMDB paths through the
 * poster proxy, TVDB artwork through the external-image route — so the client
 * never has to know which source it got.
 */
interface SeasonEpisode {
  episodeNumber: number;
  name: string;
  overview: string | null;
  airDate: string | null;
  still: string | null;
  runtime: number | null;
}

async function tmdbSeasonEpisodes(tmdbId: number, season: number): Promise<SeasonEpisode[] | null> {
  if (!TMDB_API_KEY) return null;
  const data = await tmdbGet<{ episodes?: TmdbRawEpisode[] }>(`/tv/${tmdbId}/season/${season}`);
  if (!data?.episodes) return null;
  return data.episodes
    .filter((e) => typeof e.episode_number === "number")
    .slice(0, MAX_SEASON_EPISODES)
    .map((e) => ({
      episodeNumber: e.episode_number!,
      name: e.name || `Episode ${e.episode_number}`,
      overview: e.overview || null,
      airDate: e.air_date || null,
      still: e.still_path
        ? `/api/seerr/poster?w=w300&path=${encodeURIComponent(e.still_path)}`
        : null,
      runtime: typeof e.runtime === "number" ? e.runtime : null,
    }));
}

/**
 * Does this list agree with Plex about which episodes are in this season?
 *
 * The check that stops the wrong source being used. If Plex holds episode 9 and
 * the source's season 3 stops at 8, the two are not numbering the season the
 * same way — and the visible symptom is exactly the one that prompted this:
 * episodes reported missing that actually belong to a different season. Extra
 * episodes in the source are the normal case (that is what a gap *is*);
 * episodes Plex has and the source doesn't are the tell.
 */
function agreesWithPlex(episodes: SeasonEpisode[], plexNumbers: number[]): boolean {
  if (plexNumbers.length === 0) return true;
  const have = new Set(episodes.map((e) => e.episodeNumber));
  return plexNumbers.every((n) => have.has(n));
}

/**
 * GET /api/plex/season-episodes/:seasonRatingKey
 *
 * Every episode this season is supposed to contain, aired or not, so the client
 * can subtract what Plex holds and show the gaps.
 *
 * TVDB first when it is configured and the show carries a tvdb guid, because
 * that is the numbering Sonarr monitors — an episode called missing here is
 * only actionable if the thing that would fetch it agrees the episode belongs
 * to this season. TMDB is the fallback, and also wins when TVDB's numbering
 * disagrees with Plex's own: a source that can't account for episodes already
 * on disk is describing a different season.
 */
router.get("/season-episodes/:seasonRatingKey", async (req: Request, res: Response) => {
  const seasonRatingKey = req.params.seasonRatingKey as string;
  if (!NUMERIC_RE.test(seasonRatingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  try {
    res.json(await seasonEpisodes(seasonRatingKey));
  } catch (err) {
    console.error("[Season] episode list error:", err);
    res.status(502).json({ error: "Failed to fetch season episodes" });
  }
});

interface SeasonEpisodesPayload {
  source: "tvdb" | "tmdb" | null;
  episodes: SeasonEpisode[];
}

/**
 * How long a season's episode list is reused. It changes when an episode is
 * announced or an air date moves, so a day old is still right nearly always,
 * and every rebuild is three Plex calls and a TVDB or TMDB lookup. The
 * warmer refreshes them at half this, so a page rarely meets an expired one.
 */
const SEASON_EPISODES_TTL_MS = 24 * 60 * 60 * 1000;

/** A season's episode list, from disk while it is under a day old. */
async function seasonEpisodes(seasonRatingKey: string): Promise<SeasonEpisodesPayload> {
  const saved = readSeasonEpisodes<SeasonEpisodesPayload>(seasonRatingKey);
  if (saved && Date.now() - saved.cachedAt < SEASON_EPISODES_TTL_MS) return saved.payload;
  try {
    const { payload, settled } = await buildSeasonEpisodes(seasonRatingKey);
    if (settled) writeSeasonEpisodes(seasonRatingKey, payload);
    return payload;
  } catch (err) {
    // An old list is still better than none.
    if (saved) return saved.payload;
    throw err;
  }
}

/**
 * Rebuild a season's episode list ahead of anyone opening the season — for
 * the cache warmer. Leaves one under half its age alone. `beforeFetch` runs
 * only when it is rebuilt. Never throws.
 */
export async function warmSeasonEpisodes(
  seasonRatingKey: string,
  beforeFetch?: () => Promise<void>,
): Promise<"cached" | "fetched" | "failed"> {
  const saved = readSeasonEpisodes<SeasonEpisodesPayload>(seasonRatingKey);
  if (saved && Date.now() - saved.cachedAt < SEASON_EPISODES_TTL_MS / 2) return "cached";
  try {
    await beforeFetch?.();
    const { payload, settled } = await buildSeasonEpisodes(seasonRatingKey);
    if (!settled) return "failed";
    writeSeasonEpisodes(seasonRatingKey, payload);
    return "fetched";
  } catch {
    return "failed";
  }
}

/** Whether there is anywhere to get season episode lists from. Without TVDB or
 *  TMDB every list is empty, and warming them would only ask Plex. */
export function seasonEpisodeSourcesConfigured(): boolean {
  return isTvdbConfigured() || !!TMDB_API_KEY;
}

/** The list, and whether it can be saved. */
async function buildSeasonEpisodes(
  seasonRatingKey: string,
): Promise<{ payload: SeasonEpisodesPayload; settled: boolean }> {
  const seasonData = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
    `/library/metadata/${seasonRatingKey}`,
  );
  const season = seasonData.MediaContainer.Metadata?.[0];
  const seasonNumber = season?.index;
  const showKey = season?.parentRatingKey;
  if (seasonNumber == null || !showKey) {
    return { payload: { source: null, episodes: [] }, settled: true };
  }

  // Guids live on the series, not on the season.
  const showData = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
    `/library/metadata/${showKey}`,
    { includeGuids: "1" },
  );
  const show = showData.MediaContainer.Metadata?.[0];
  const tvdbId = tvdbIdFromGuids(show?.Guid);
  const tmdbId = show ? await resolveTmdbId(show) : null;

  // What Plex actually holds, so the source can be checked against it.
  const childData = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
    `/library/metadata/${seasonRatingKey}/children`,
  );
  const plexNumbers = (childData.MediaContainer.Metadata ?? [])
    .map((e) => e.index)
    .filter((n): n is number => typeof n === "number");

  let fromTvdb: SeasonEpisode[] | null = null;
  if (tvdbId != null && isTvdbConfigured()) {
    const raw = await tvdbSeasonEpisodes(tvdbId, seasonNumber);
    fromTvdb = raw
      ? raw.map((e) => ({
          episodeNumber: e.episodeNumber,
          name: e.name,
          overview: e.overview,
          airDate: e.airDate,
          // TVDB artwork is an absolute URL; the thumb route proxies any
          // https source through images.plex.tv, so this reaches nothing new.
          still: e.image ? externalThumbUrl(e.image) : null,
          runtime: e.runtime,
        }))
      : null;
  }
  const fromTmdb = tmdbId != null ? await tmdbSeasonEpisodes(tmdbId, seasonNumber) : null;

  let source: "tvdb" | "tmdb" | null = null;
  let episodes: SeasonEpisode[] = [];
  if (fromTvdb && agreesWithPlex(fromTvdb, plexNumbers)) {
    source = "tvdb";
    episodes = fromTvdb;
  } else if (fromTmdb && agreesWithPlex(fromTmdb, plexNumbers)) {
    source = "tmdb";
    episodes = fromTmdb;
    if (fromTvdb) {
      logEvent("Season", "TVDB disagrees with Plex numbering, using TMDB", {
        season: seasonRatingKey,
        seasonNumber,
        plexEpisodes: plexNumbers.length,
        tvdbEpisodes: fromTvdb.length,
      });
    }
  } else if (fromTvdb || fromTmdb) {
    // Neither accounts for everything on disk. Report nothing rather than
    // invent gaps: a wrong list is worse than no list, because it asks people
    // to request episodes they already have under a different number.
    logEvent("Season", "no source agrees with Plex numbering, reporting no gaps", {
      season: seasonRatingKey,
      seasonNumber,
      plexEpisodes: plexNumbers.length,
      tvdb: fromTvdb?.length ?? "none",
      tmdb: fromTmdb?.length ?? "none",
    });
  }

  // Both sources answer null for "nothing here" and for a failed request
  // alike. A list where every source asked came back null may be an outage,
  // so it is answered but not saved.
  const asked = (tvdbId != null && isTvdbConfigured()) || (tmdbId != null && !!TMDB_API_KEY);
  const settled = !asked || fromTvdb != null || fromTmdb != null;
  return { payload: { source, episodes: episodes.slice(0, MAX_SEASON_EPISODES) }, settled };
}

router.get("/siblings/:ratingKey", async (req: Request, res: Response) => {
  const ratingKey = req.params.ratingKey as string;
  if (!NUMERIC_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }

  try {
    const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${ratingKey}`,
    );
    const m = data.MediaContainer.Metadata?.[0];
    if (!m) {
      res.status(404).json({ error: "Item not found" });
      return;
    }

    // `episode` answers a different question from prev/next: whether there is
    // a series around this item at all. A film and the last episode of a show
    // both have nothing after them, and the player draws its episode buttons
    // for one and not the other.
    if (m.type !== "episode" || !m.grandparentRatingKey) {
      res.json({ episode: false, prev: null, next: null });
      return;
    }

    const leavesData = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${m.grandparentRatingKey}/allLeaves`,
    );
    const leaves = (leavesData.MediaContainer.Metadata || []).filter((e) => e.type === "episode");
    const i = leaves.findIndex((e) => e.ratingKey === ratingKey);
    // -1 covers merged/split shows where the leaf list doesn't contain our key.
    if (i === -1) {
      res.json({ episode: true, prev: null, next: null });
      return;
    }

    // Episodes that share this one's file (S02E18-E19) are the same playback,
    // not neighbours: next is the first episode after the whole file, and
    // previous is the start of the file before it.
    const { start, end } = sameFileRun(leaves, i);
    const prev = start > 0 ? sameFileRun(leaves, start - 1).start : -1;
    res.json({
      episode: true,
      prev: prev >= 0 ? mapItem(leaves[prev]) : null,
      next: end < leaves.length - 1 ? mapItem(leaves[end + 1]) : null,
    });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError") console.warn("Sibling episode error:", plexFailure(err));
    else console.error("Sibling episode error:", err);
    res.status(502).json({ error: "Failed to resolve sibling episodes" });
  }
});

/**
 * PUT /api/plex/streams/:partId
 * Set audio/subtitle stream selection on a media part before transcoding.
 */
router.put("/streams/:partId", async (req: Request, res: Response) => {
  const partId = req.params.partId as string;
  if (!NUMERIC_RE.test(partId)) {
    res.status(400).json({ error: "Invalid part ID" });
    return;
  }

  const { audioStreamID, subtitleStreamID } = req.body ?? {};
  const params: Record<string, string> = { allParts: "1" };
  if (audioStreamID != null && NUMERIC_RE.test(String(audioStreamID))) {
    params.audioStreamID = String(audioStreamID);
  }
  if (subtitleStreamID != null) {
    const id = String(subtitleStreamID);
    if (id === "0" || NUMERIC_RE.test(id)) {
      params.subtitleStreamID = id;
    }
  }

  try {
    const plexRes = await plexFetch(`/library/parts/${partId}`, params, undefined, "PUT");
    if (!plexRes.ok) {
      logEvent("Streams", "Plex refused the tracks for a part", { partId, ...params, status: plexRes.status });
      res.status(plexRes.status).json({ error: "Failed to set streams" });
      return;
    }
    // Every cached /meta payload carries `selected` flags on its audio and
    // subtitle tracks, which this call just changed. Only one item's entry is
    // actually stale, but the mapping from partId back to ratingKey isn't
    // tracked — and this fires once per playback start, so clearing the lot
    // costs a single re-fetch rather than serving a wrong track list.
    metaCache.clear();
    res.json({ ok: true });
  } catch (err) {
    console.error("Set streams error:", err);
    res.status(502).json({ error: "Failed to set streams" });
  }
});

// ─── Sidecar subtitles ──────────────────────────────────────────

/**
 * A parsed sidecar, kept so repeated opens of the same episode by a roomful of
 * people cost one read of the file rather than one each. Keyed by stream id,
 * which is per media part and so never collides across titles.
 */
const subtitleCache = new LruMap<string, { cues: Cue[]; at: number }>(200);
const SUBTITLE_CACHE_TTL_MS = 30 * 60 * 1000;
/** The stretch of lines a player that says where it is gets while a subtitle
 *  inside the file is still being read: a little behind it, and well ahead. */
const SUBTITLE_WINDOW_BEFORE_S = 60;
const SUBTITLE_WINDOW_AHEAD_S = 600;

/**
 * Text subtitles inside the media file, read out by Plex and drawn by the
 * player, so subtitles being on no longer means re-encoding the video to burn
 * them in — see services/embedded-subtitles.ts. Plex reads whichever subtitle
 * the item has selected, so it is selected under the item lock.
 *
 * `at` is where the player asking is: the lines around there are read on their
 * own if the read from the start hasn't got there — out of the file through
 * its index when it is a Matroska file that has one (fileLines), or by Plex
 * reading from there for a subtitle it converts. An ASS track it copies, and a
 * copy started mid-film holds every line back until the end.
 *
 * With PLAYBACK_ENGINE=ffmpeg and the file mounted here, ffmpeg reads it
 * instead, from anywhere, ASS too (subtitleFile); Plex if that fails.
 */
async function embeddedSubtitle(
  ratingKey: string, mediaIndex: number, streamId: string, fingerprint: string | null,
  codec: string | null, at?: number,
): Promise<EmbeddedSubtitle> {
  const copied = ["ass", "ssa"].includes((codec ?? "").toLowerCase());
  const fromFile = await subtitleFile(ratingKey, mediaIndex, Number(streamId));
  const durationMs = Number((await buildMeta(ratingKey).catch(() => null))?.duration);
  return readEmbeddedSubtitle({
    streamId,
    ratingKey,
    mediaIndex,
    fingerprint,
    durationS: durationMs > 0 ? durationMs / 1000 : null,
    withTrackSelected: (start) => withItemLock(ratingKey, async () => {
      await selectTracksForStart(ratingKey, mediaIndex, null, Number(streamId));
      return start();
    }),
    fileLines: () => fileLines(ratingKey, mediaIndex, Number(streamId)),
    readsFromAnywhere: !copied || !!fromFile,
    fromFile,
  }, at);
}

/**
 * Where ffmpeg reads a subtitle straight out of its file: PLAYBACK_ENGINE=ffmpeg,
 * the file mounted here, the subtitle a stream of it Plex has placed. Null
 * leaves it to Plex.
 */
async function subtitleFile(ratingKey: string, mediaIndex: number, streamId: number): Promise<FileSubtitle | null> {
  if (!titleRules(ratingKey).fromFile) return null;
  try {
    const source = await ffmpegSource(ratingKey, mediaIndex);
    const sub = source?.streams.find((s) => s.streamType === 3 && s.id === streamId);
    if (!source?.file || !sub || sub.key || sub.index == null) return null;
    const file = localPath(source.file);
    if (!readable(file)) return null;
    // Captions are read off the picture's frames, on the file's own times.
    const startS = isCaptions(sub.codec)
      ? (await probeOnce(`${file}:${source.fileSize ?? "?"}`, inputArgs({ local: file })))?.startS ?? null
      : undefined;
    return { file, index: sub.index, codec: sub.codec ?? null, ...(startS !== undefined ? { startS } : {}) };
  } catch {
    return null;
  }
}

/**
 * How to read one subtitle's lines around a place straight out of its file,
 * or null when that can't be done for certain: not Matroska, an index that
 * doesn't list the subtitle's lines, or tracks that don't line up with Plex's
 * streams — see mkv-subtitles.ts.
 */
async function fileLines(
  ratingKey: string, mediaIndex: number, streamId: number,
): Promise<((from: number, to: number) => Promise<string | null>) | null> {
  const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(`/library/metadata/${ratingKey}`);
  const media = data.MediaContainer.Metadata?.[0]?.Media?.[mediaIndex];
  const part = media?.Part?.[0] as (PlexPart & { file?: string }) | undefined;
  if (!part?.key || !(media?.container === "mkv" || /\.mkv$/i.test(part.key))) return null;
  // Closed captions are in the picture's frames, never the index.
  if (isCaptions(part.Stream?.find((s) => s.id === streamId)?.codec)) return null;
  // Out of the file itself when it is mounted here (PLAYBACK_ENGINE=ffmpeg).
  const local = titleRules(ratingKey).fromFile && part.file ? localPath(part.file) : null;
  const range = local && readable(local) ? fileRanges(local) : undefined;
  const index = await mkvSubtitleIndex(part.key, part.size ?? null, range);
  if (!index) return null;
  const streams = (part.Stream ?? [])
    .filter((s) => s.streamType === 3 && !s.key)
    .map((s) => ({ id: s.id, codec: s.codec ?? null, index: s.index ?? null }));
  const track = subtitleTrackFor(index, streams, streamId);
  if (!track || !indexesLines(index, track)) {
    logEvent("Subtitles", "this file's index doesn't say where its subtitle lines are; Plex reads them", {
      ratingKey, streamId, tracks: index.tracks.length, plexStreams: streams.length,
    });
    return null;
  }
  const partKey = part.key;
  return (from, to) => mkvSubtitleText(partKey, index, track, from, to, range);
}

/** Guard against a "subtitle" that is really a video file. Comfortably larger
 *  than any real subtitle, typeset anime included — see embedded-subtitles.ts,
 *  where an 8 MB limit turned Kaguya-sama's away. */
const MAX_SUBTITLE_BYTES = 64 * 1024 * 1024;

/**
 * A sidecar's cues, from the cache or from Plex — the file it is, fetched and
 * parsed. On failure, the status the route answers with and why.
 */
async function loadSidecar(
  streamId: string, title?: { ratingKey: string; mediaIndex: number },
): Promise<{ cues: Cue[] } | { status: number; error: string }> {
  const hit = subtitleCache.get(streamId);
  if (hit && Date.now() - hit.at < SUBTITLE_CACHE_TTL_MS) return { cues: hit.cues };

  const sidecarStarted = Date.now();
  const got = await sidecarBytes(streamId, title);
  if ("status" in got) return got;
  const { raw, onMount } = got;

  // Sidecars are UTF-8 far more often than not, and the ones that are not are
  // usually Latin-1. Decoding strictly first means a mis-encoded file is
  // detected rather than silently filled with replacement characters.
  const parsed = parseSubtitles(decodeSubtitle(raw));
  if (!parsed || parsed.cues.length === 0) {
    logEvent("Subtitles", "sidecar could not be read as text", {
      streamId, bytes: raw.byteLength, cues: parsed?.cues.length ?? "unparsed",
    });
    return { status: 415, error: "Unsupported subtitle format" };
  }

  subtitleCache.set(streamId, { cues: parsed.cues, at: Date.now() });
  logEvent("Subtitles", "sidecar ready to draw", {
    streamId, format: parsed.format, cues: parsed.cues.length, from: onMount ? onMount.file : "plex",
  });
  adminHooks.processing({ at: Date.now(), kind: "sidecar", ratingKey: title?.ratingKey ?? null, ms: Date.now() - sidecarStarted, ok: true,
    detail: { streamId: Number(streamId), format: parsed.format, cues: parsed.cues.length, by: onMount ? "file" : "plex" } });
  return { cues: parsed.cues };
}

/**
 * A sidecar's bytes: off the mount, with the ffmpeg engine, when it is found
 * there for certain (burn-files.ts findSidecar); Plex's otherwise.
 */
async function sidecarBytes(
  streamId: string, title?: { ratingKey: string; mediaIndex: number },
): Promise<{ raw: ArrayBuffer | Buffer; onMount: { file: string } | null } | { status: number; error: string }> {
  const onMount = title ? await sidecarFromMount(title.ratingKey, title.mediaIndex, Number(streamId)) : null;
  let raw: ArrayBuffer | Buffer;
  if (onMount) {
    raw = onMount.bytes;
  } else {
    const plexRes = await plexFetch(`/library/streams/${streamId}`);
    if (!plexRes.ok) return { status: plexRes.status === 404 ? 404 : 502, error: "Subtitle not available" };
    // Plex does not always send a length for these, so the cap is enforced on
    // what actually arrived rather than on what was promised.
    raw = await plexRes.arrayBuffer();
  }
  if (raw.byteLength > MAX_SUBTITLE_BYTES) {
    logEvent("Subtitles", "sidecar too large to be a subtitle", {
      streamId, bytes: raw.byteLength,
    });
    return { status: 413, error: "Subtitle too large" };
  }
  return { raw, onMount };
}

/** A version's file on the mount, with the ffmpeg engine, when it can be read there. */
async function mountedFile(ratingKey: string, mediaIndex: number): Promise<string | null> {
  if (!titleRules(ratingKey).engine) return null;
  try {
    const source = await ffmpegSource(ratingKey, mediaIndex);
    const film = source?.file ? localPath(source.file) : null;
    return film && readable(film) ? film : null;
  } catch {
    return null;
  }
}

/** A sidecar's file on the mount (FFMPEG_SUBTITLES), when it is found there. */
async function sidecarFromMount(
  ratingKey: string, mediaIndex: number, streamId: number,
): Promise<{ file: string; bytes: Buffer } | null> {
  if (!titleRules(ratingKey).fromFile) return null;
  try {
    const source = await ffmpegSource(ratingKey, mediaIndex);
    const sub = source?.streams.find((s) => s.streamType === 3 && s.id === streamId && s.key);
    if (!source?.file || !sub) return null;
    const film = localPath(source.file);
    return readable(film) ? sidecarOnMount(film, sub) : null;
  } catch {
    return null;
  }
}

/** Whether to read a title's other subtitles ahead of anyone asking — on unless
 *  SUBTITLE_PREFETCH=0. Read per call, so a test can turn it on and off. */
function subtitlePrefetchOn(): boolean {
  return process.env.SUBTITLE_PREFETCH !== "0";
}

/**
 * At most this many of a title's subtitles are read ahead: the one someone
 * watches, and others in its language.
 *
 * Each read is Plex going through the whole file. Eight of them, every
 * language a title had, kept the disks busy for minutes under whatever played
 * next — Hot Fuzz's took 20-56 seconds apiece. The ones worth having ready are
 * the alternatives to the subtitle being watched: full and signs-only, SDH and
 * not, in the same language.
 */
const SUBTITLE_READ_AHEAD_MAX = 3;

/** Titles whose subtitles have been read ahead lately — all of them, or only
 *  the one somebody looking at the title would get: once is enough. */
const subtitlesPrefetched = new LruMap<string, number>(400);
const SUBTITLE_PREFETCH_AGAIN_MS = 30 * 60_000;

/**
 * The subtitle an item has selected right now, from Plex rather than the
 * metadata cache, whose `selected` flags are as old as the cache entry. Null
 * when it can't be told.
 */
async function currentSubtitleSelection(ratingKey: string, mediaIndex: number): Promise<number | null> {
  try {
    const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(
      `/library/metadata/${ratingKey}`,
    );
    const streams = data.MediaContainer.Metadata?.[0]?.Media?.[mediaIndex]?.Part?.[0]?.Stream;
    if (!streams) return null;
    return streams.find((s) => s.streamType === 3 && s.selected)?.id ?? 0;
  } catch {
    return null;
  }
}

/**
 * Read a title's text subtitles ahead of anyone switching to them.
 *
 * Switching to one used to mean waiting while Plex went through the film for
 * it. Sidecars are fetched at once — they are small files. Tracks inside the
 * file are queued behind whatever is being read (prefetchEmbeddedSubtitles),
 * `first` leading, then the ones likeliest to be wanted: the same language as
 * it, the languages of the title's audio, English, then the rest in order —
 * up to PREFETCH_EMBEDDED_MAX.
 *
 * Reading one means selecting it on the item, which Plex keeps (and shows in
 * its own apps, and this server reads back as a title's default). So each read
 * puts back whatever was selected before it, once Plex has seen it.
 */
async function prefetchSubtitles(
  ratingKey: string,
  mediaIndex: number,
  first: number | null,
  /**
   * "all" for a title playing or up next. "first" for one somebody is only
   * looking at: just the subtitle they would get, behind everything wanted
   * sooner, and dropped if they move on to another before it starts.
   */
  scope: "all" | "first" = "all",
  from?: string,
  /** Asked before each read starts; false drops it. */
  stillWanted?: () => boolean,
): Promise<void> {
  if (!subtitlePrefetchOn()) return;
  const key = `${ratingKey}:${mediaIndex}:${scope}:${first ?? "selected"}`;
  const last = subtitlesPrefetched.get(key);
  if (last !== undefined && Date.now() - last < SUBTITLE_PREFETCH_AGAIN_MS) return;
  subtitlesPrefetched.set(key, Date.now());

  let version: MediaVersion | null = null;
  let durationS: number | null = null;
  try {
    const meta = await buildMeta(ratingKey);
    const versions = meta?.versions as MediaVersion[] | undefined;
    version = versions?.find((v) => v.mediaIndex === mediaIndex) ?? null;
    const durationMs = Number(meta?.duration);
    durationS = durationMs > 0 ? durationMs / 1000 : null;
  } catch {
    // Nothing to go on; nothing is read ahead.
  }
  if (!version) return;

  // A picture subtitle (PGS) to start on is cut out of the film ahead instead,
  // so the stream starts with it made — unless whoever is looking moves on to
  // another page before a cut is free.
  const starting = version.subtitleTracks.find((t) => t.id === first)
    ?? (scope === "all" ? version.subtitleTracks.find((t) => t.selected) : undefined);
  if (starting?.picture) {
    const fingerprint = subtitleFingerprint(version);
    if (!fingerprint || !titleRules(ratingKey).pictures || (stillWanted && !stillWanted())) return;
    pgsTitle(pgsKey(fingerprint, starting.id), ratingKey);
    pgsAhead(pgsKey(fingerprint, starting.id), () => pgsSource(ratingKey, mediaIndex, starting.id), from ?? `title:${ratingKey}`);
    return;
  }

  // The subtitle being watched (or about to be), and for "all" the others in
  // its language — up to SUBTITLE_READ_AHEAD_MAX in all. Nothing without one:
  // with subtitles off there is nothing to have ready.
  const text = version.subtitleTracks.filter((t) => t.external && !t.picture);
  const lead = text.find((t) => t.id === first) ?? (scope === "all" ? text.find((t) => t.selected) : undefined) ?? null;
  if (!lead) return;
  const lang = (t: { languageCode: string | null; language: string | null }) =>
    (t.languageCode ?? t.language ?? "").toLowerCase();
  // Not captions unless they are the one: reading them decodes the whole picture.
  const sameLanguage = scope === "all"
    ? text.filter((t) => t !== lead && lang(t) !== "" && lang(t) === lang(lead) && !isCaptions(t.codec))
    : [];
  const picked = [lead, ...sameLanguage].slice(0, SUBTITLE_READ_AHEAD_MAX);
  for (const t of picked.filter((t) => t.sidecar)) {
    try {
      await loadSidecar(String(t.id), { ratingKey, mediaIndex });
    } catch {
      // Fetched again when someone picks it, and reported then.
    }
  }

  const ordered = picked.filter((t) => !t.sidecar);
  if (ordered.length === 0) return;

  const fingerprint = subtitleFingerprint(version);
  const files = await Promise.all(ordered.map((t) => subtitleFile(ratingKey, mediaIndex, t.id)));
  const reads: ReadOptions[] = ordered.map((t, i) => {
    let before: number | null = null;
    return {
      streamId: String(t.id),
      ratingKey,
      mediaIndex,
      fingerprint,
      durationS,
      fromFile: files[i],
      withTrackSelected: (start) => withItemLock(ratingKey, async () => {
        before = await currentSubtitleSelection(ratingKey, mediaIndex);
        await selectTracksForStart(ratingKey, mediaIndex, null, t.id);
        return start();
      }),
      afterAnswer: async () => {
        if (before !== null && before !== t.id) {
          await selectTracksForStart(ratingKey, mediaIndex, null, before);
        }
      },
    };
  });
  const queued = prefetchEmbeddedSubtitles(reads, { soon: scope === "all", from, stillWanted });
  if (queued > 0) {
    logEvent("Subtitles", scope === "all"
      ? "reading a title's subtitles in one language ahead"
      : "reading ahead the subtitle a title being looked at would start with", {
      ratingKey, queued, language: lang(lead) || "unknown",
      sidecars: picked.length - ordered.length,
      left: text.length - picked.length,
    });
  }
}

/**
 * POST /api/plex/subtitles/prefetch
 *
 * Read a title's subtitles before anyone plays it. `{ ratingKey, mediaIndex?,
 * first?, scope? }` — `first` the subtitle this viewer would start on, which
 * goes first. "all" (the default) for the episode coming up next: everything,
 * soon. "first" for a title someone has open: only that one, and only if
 * nothing wanted sooner is waiting. Answers at once; the reading happens
 * behind it, one subtitle at a time across the whole server.
 */
router.post("/subtitles/prefetch", async (req: Request, res: Response) => {
  const { ratingKey, mediaIndex, first, scope } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof ratingKey !== "string" || !NUMERIC_RE.test(ratingKey)) {
    res.status(400).json({ error: "Invalid rating key" });
    return;
  }
  const index = Number.isInteger(mediaIndex) && (mediaIndex as number) >= 0
    ? (mediaIndex as number)
    : await defaultMediaIndex(ratingKey);
  const firstId = Number.isInteger(first) && (first as number) > 0 ? (first as number) : null;
  const range = scope === "first" ? "first" : "all";
  if (range === "first" && firstId === null) {
    res.json({ ok: true, queued: false });
    return;
  }
  // Who is browsing, so their next page replaces this one's guess.
  const from = range === "first" ? `user:${sessionUserId(req) ?? "?"}` : undefined;
  // For the title someone is watching: not worth reading once it stops.
  const stillWanted = (req.body as Record<string, unknown>)?.watching === true && titleIsStreaming(ratingKey)
    ? () => titleIsStreaming(ratingKey)
    : undefined;
  void prefetchSubtitles(ratingKey, index, firstId, range, from, stillWanted).catch((err) =>
    console.warn("[Subtitles] couldn't read ahead:", err));
  res.json({ ok: true, queued: true });
});

/**
 * Which file a subtitle inside it was read from: the media part, and its size.
 * A file replaced since — a better release, a repack — reads again.
 */
function subtitleFingerprint(version: { partId: number | null; fileSize?: number | null }): string | null {
  if (version.partId == null) return null;
  return `${version.partId}:${version.fileSize ?? "?"}`;
}

/**
 * GET /api/plex/subtitles/:streamId
 *
 * One sidecar subtitle, as cues in seconds.
 *
 * The client draws these itself rather than having Plex burn them into the
 * picture, which is what makes them adjustable: burned subtitles are pixels in
 * the video frames by the time they arrive, and no amount of asking moves them
 * relative to the audio. Text can be shifted by adding a number to it.
 *
 * A sidecar is fetched as the file it is. A track inside the media file needs
 * `?ratingKey=` (and `mediaIndex=` for a second version) and is read out through
 * Plex — see embeddedSubtitle. That takes a while the first time, so the answer
 * carries `complete: false` and the cues so far until it is done, and the
 * player asks again. One that couldn't be read is refused, and the player then
 * asks for a stream with it burned in.
 *
 * A player that says where it is (`at`, seconds) is answered as soon as there
 * are lines for there, with those from SUBTITLE_WINDOW_BEFORE_S before it to
 * SUBTITLE_WINDOW_AHEAD_S after (`from`, `to`, on whole minutes, so that the
 * stretch stays put while it plays on), and `covered`: the stretches where
 * every line has come, which tell a quiet moment in the film from one whose
 * lines are still on their way. With `since`, the `sig` of its last answer,
 * nothing changed there is answered with `unchanged`.
 */
router.get("/subtitles/:streamId", async (req: Request, res: Response) => {
  const streamId = req.params.streamId as string;
  if (!NUMERIC_RE.test(streamId)) {
    res.status(400).json({ error: "Invalid stream ID" });
    return;
  }

  const ratingKey = typeof req.query.ratingKey === "string" && NUMERIC_RE.test(req.query.ratingKey)
    ? req.query.ratingKey
    : null;
  let title: { ratingKey: string; mediaIndex: number } | undefined;
  if (ratingKey) {
    const requested = Number(req.query.mediaIndex);
    const mediaIndex = Number.isInteger(requested) && requested >= 0 ? requested : await defaultMediaIndex(ratingKey);
    title = { ratingKey, mediaIndex };
    // Only this one. The title's others in its language are read once the
    // player has a buffer to spare for it, and asks (readSameLanguageAhead).
    const track = await subtitleTrackOf(ratingKey, mediaIndex, Number(streamId));
    if (track?.picture) {
      res.status(404).json({ error: "A picture subtitle: see /pgs" });
      return;
    }
    if (track?.external && track.sidecar === false) {
      const where = Number(req.query.at);
      const at = typeof req.query.at === "string" && Number.isFinite(where) && where >= 0 ? where : undefined;
      const sub = await embeddedSubtitle(ratingKey, mediaIndex, streamId, track.fingerprint, track.codec ?? null, at);
      if (sub.state === "unreadable") {
        res.status(404).json({ error: "Subtitle not available" });
        return;
      }
      if (sub.state === "ready" || at === undefined) {
        if (sub.state === "reading") res.setHeader("Cache-Control", "no-store");
        res.json({ cues: sub.cues, complete: sub.state === "ready" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      const from = Math.max(0, Math.floor((at - SUBTITLE_WINDOW_BEFORE_S) / 60) * 60);
      const to = Math.ceil((at + SUBTITLE_WINDOW_AHEAD_S) / 60) * 60;
      const cues = sub.cues.filter((c) => c.end > from && c.start < to);
      // What the player would draw here, and where it is known to be all of it.
      const here = sub.covered
        .filter(([a, b]) => (b === null || b > from) && a < to)
        .map(([a, b]) => [Math.max(a, from), b === null ? to : Math.min(b, to)]);
      const sig = `${cues.length}:${cues.at(-1)?.start ?? -1}:${here.join(";")}`;
      if (req.query.since === sig) {
        res.json({ unchanged: true, complete: false, covered: sub.covered, from, to, sig });
        return;
      }
      res.json({ cues, complete: false, covered: sub.covered, from, to, sig });
      return;
    }
  }

  try {
    const loaded = await loadSidecar(streamId, title);
    if ("status" in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    res.json({ cues: loaded.cues, complete: true });
  } catch (err) {
    console.error("[Subtitles] fetch error:", err);
    res.status(502).json({ error: "Failed to fetch subtitle" });
  }
});

// ─── Styled ASS subtitles ───────────────────────────────────────

/** An ASS script, as it is handed out: kept by its stream and file. */
interface StyledScript {
  v: string;
  /** Whether it is typeset, for the log (styled-subtitles.ts styledAss). */
  typeset: boolean;
  text: string;
  gz?: Buffer;
  logged?: boolean;
  /** When each of the film's fonts is drawn with (fontUses), for the fonts it was worked out for. */
  uses?: { fonts: string; by: Map<string, Array<[number, number]>> };
}
const styledScripts = new LruMap<string, StyledScript>(12);

/** The ASS subtitle a request names, when it is one. */
async function assTrack(req: Request): Promise<{
  ratingKey: string; mediaIndex: number; streamId: string; codec: string | null; fingerprint: string | null; embedded: boolean;
} | null> {
  const streamId = req.params.streamId as string;
  const ratingKey = typeof req.query.ratingKey === "string" ? req.query.ratingKey : "";
  if (!NUMERIC_RE.test(streamId) || !NUMERIC_RE.test(ratingKey)) return null;
  const requested = Number(req.query.mediaIndex);
  const mediaIndex = Number.isInteger(requested) && requested >= 0 ? requested : await defaultMediaIndex(ratingKey);
  const track = await subtitleTrackOf(ratingKey, mediaIndex, Number(streamId));
  if (!track || track.picture || !/^(ass|ssa)$/i.test(track.codec ?? "")) return null;
  return {
    ratingKey, mediaIndex, streamId, codec: track.codec ?? null, fingerprint: track.fingerprint,
    embedded: !!track.external && track.sidecar === false,
  };
}

/**
 * An ASS subtitle's script, whole: as the read of it out of the film kept it
 * (embedded-subtitles.ts) — started here if nothing has started it — or the
 * sidecar's file. "reading" until that read is done; null when it can't be had.
 *
 * `ask`: through embeddedSubtitle even when it is kept, for one kept short of
 * the film's end to be read again first (its recheck). Kept here by when it was
 * kept, so a read again is handed out, not the script made before it.
 */
async function assScript(
  t: NonNullable<Awaited<ReturnType<typeof assTrack>>>, ask = false,
): Promise<StyledScript | "reading" | null> {
  let sub: Awaited<ReturnType<typeof embeddedSubtitle>> | null = null;
  if (t.embedded && ask) {
    sub = await embeddedSubtitle(t.ratingKey, t.mediaIndex, t.streamId, t.fingerprint, t.codec);
    if (sub.state === "unreadable") return null;
  }
  const keyNow = () => `${t.streamId}:${t.fingerprint ?? ""}:${t.embedded ? embeddedSubtitleKeptAt(t.streamId) ?? "" : ""}`;
  const hit = styledScripts.get(keyNow());
  if (hit) return hit;
  let text: string | null;
  if (t.embedded) {
    text = embeddedSubtitleText(t.streamId, t.fingerprint);
    if (text === null) {
      sub ??= await embeddedSubtitle(t.ratingKey, t.mediaIndex, t.streamId, t.fingerprint, t.codec);
      if (sub.state === "unreadable") return null;
      text = embeddedSubtitleText(t.streamId, t.fingerprint);
      if (text === null) return sub.state === "reading" ? "reading" : null;
    }
  } else {
    const got = await sidecarBytes(t.streamId, { ratingKey: t.ratingKey, mediaIndex: t.mediaIndex });
    if ("status" in got) return null;
    text = decodeSubtitle(got.raw);
  }
  const script: StyledScript = {
    v: createHash("sha1").update(text).digest("hex").slice(0, 16),
    typeset: styledAss(text),
    text,
  };
  styledScripts.set(keyNow(), script);
  return script;
}

/** The fonts the film carries, for its ASS subtitles: none without the engine
 *  to take them out with, or when it has none. */
async function assFonts(ratingKey: string, mediaIndex: number, fingerprint: string | null): Promise<SubtitleFont[]> {
  if (!titleRules(ratingKey).fromFile || !fingerprint) return [];
  const source = await ffmpegSource(ratingKey, mediaIndex).catch(() => null);
  if (!source) return [];
  const local = source.file ? localPath(source.file) : null;
  const fromMount = !!local && readable(local);
  const input = fromMount
    ? inputArgs({ local: local! })
    : source.partKey
      ? inputArgs({ url: `${process.env.PLEX_URL!.replace(/\/$/, "")}${source.partKey}`, token: process.env.PLEX_TOKEN! })
      : null;
  if (!input) return [];
  const probed = await probeOnce(`${fromMount ? local : source.partKey}:${source.fileSize ?? "?"}`, input);
  return fontsOfFilm(fingerprint, input, probed);
}

/**
 * GET /api/plex/ass/:streamId?ratingKey=&mediaIndex=
 *
 * Whether an ASS subtitle is drawn as its script has it (StyledSubtitleLayer),
 * as Plex draws every one, or as plain lines in the viewer's look (the
 * /subtitles route):
 *
 *   { state: "reading" }  until the read of it out of the film is done;
 *   { state: "plain" }    with STYLED_SUBTITLES=off;
 *   { state: "styled", v, bytes, fonts }  its script is /ass/:streamId/script
 *                         with `v`, and its fonts /subtitle-fonts/:id; each
 *                         font's `uses`, the stretches of film it is drawn
 *                         with, none for one no line uses (missing when its
 *                         names couldn't be read).
 *
 * 404 when it isn't an ASS subtitle, or can't be had.
 */
router.get("/ass/:streamId", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const read = await assFor(req, res, true);
  if (!read) return;
  const { t, script } = read;
  if (!t || script === null) {
    res.status(404).json({ error: "No such ASS subtitle" });
    return;
  }
  if (script === "reading") {
    res.json({ state: "reading" });
    return;
  }
  if (!styledSubtitlesOn()) {
    res.json({ state: "plain" });
    return;
  }
  const fonts = await assFonts(t.ratingKey, t.mediaIndex, t.fingerprint);
  if (!script.logged) {
    script.logged = true;
    logEvent("Subtitles", "an ASS subtitle, drawn as its script has it", {
      ratingKey: t.ratingKey, streamId: t.streamId, typeset: script.typeset, bytes: Buffer.byteLength(script.text),
      fonts: fonts.length, fontNames: fonts.map((f) => f.name).join(", ") || "none",
    });
  }
  // When each font is drawn with, so a player fetches those its picture's
  // next minute needs first, and the rest as it has picture to spare.
  const ids = fonts.map((f) => f.id).join(",");
  if (script.uses?.fonts !== ids) {
    script.uses = { fonts: ids, by: fontUses(script.text, fonts.map((f) => ({ id: f.id, names: keptFontNames(f.id) }))) };
  }
  const uses = script.uses.by;
  res.json({
    state: "styled", v: script.v, bytes: Buffer.byteLength(script.text),
    fonts: fonts.map((f) => (uses.has(f.id) ? { ...f, uses: uses.get(f.id) } : f)),
  });
});

/** The track asked for and its script; null once Plex couldn't be asked, which is answered here as /subtitles answers it: the player asks again. */
async function assFor(req: Request, res: Response, ...how: [boolean?]) {
  try {
    const t = await assTrack(req);
    return { t, script: t ? await assScript(t, ...how) : null };
  } catch (err) {
    console.error("[Subtitles] ASS subtitle error:", err);
    res.status(502).json({ error: "The subtitle could not be read. Please try again." });
    return null;
  }
}

/** GET /api/plex/ass/:streamId/script?ratingKey=&mediaIndex=&v= — the script,
 *  gzipped where that is taken; kept by the browser when `v` is its own. */
router.get("/ass/:streamId/script", async (req: Request, res: Response) => {
  const read = await assFor(req, res);
  if (!read) return;
  const { t, script } = read;
  if (!t || script === null || script === "reading") {
    res.status(404).json({ error: "No such ASS subtitle" });
    return;
  }
  const kept = req.query.v === script.v;
  res.setHeader("Cache-Control", kept ? "private, max-age=2592000, immutable" : "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Vary", "Accept-Encoding");
  if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    script.gz ??= gzipSync(script.text);
    res.setHeader("Content-Encoding", "gzip");
    res.end(script.gz);
    return;
  }
  res.end(script.text);
});

/** GET /api/plex/subtitle-fonts/:id — a font a film carries, by the hash of
 *  its bytes: the same in every film that has it, and kept for good. */
router.get("/subtitle-fonts/:id", (req: Request, res: Response) => {
  const id = req.params.id as string;
  const file = fontFile(id);
  if (!file) {
    res.status(404).json({ error: "No such font" });
    return;
  }
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("Content-Type", id.endsWith(".otf") ? "font/otf" : id.endsWith(".ttc") ? "font/collection" : "font/ttf");
  res.sendFile(file);
});

/** A picture subtitle's kind, as a log or the player says it. */
function pictureKindOf(codec: string | null | undefined): string {
  const bitmap = bitmapCodecOf(codec);
  return bitmap === "vobsub" ? "VobSub" : bitmap === "dvb" ? "DVB" : "PGS";
}

/**
 * Where a picture subtitle comes from: its track in the film, checked against the
 * file as a stream's are (probe.ts), or the .sup beside it — off the mount,
 * else from Plex. Null when it can't be had.
 */
async function pgsSource(ratingKey: string, mediaIndex: number, streamId: number): Promise<PgsSource | null> {
  const source = await ffmpegSource(ratingKey, mediaIndex).catch(() => null);
  const sub = source?.streams.find((s) => s.streamType === 3 && s.id === streamId);
  if (!source || !sub) return null;
  const local = source.file ? localPath(source.file) : null;
  const fromMount = !!local && readable(local);
  if (sub.key) {
    return {
      kind: "file",
      bytes: async () => {
        const onMount = fromMount ? sidecarOnMount(local, sub) : null;
        if (onMount) return onMount.bytes;
        const res = await plexFetch(`/library/streams/${sub.id}`);
        return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      },
    };
  }
  if (sub.index == null) return null;
  const input = fromMount
    ? inputArgs({ local: local! })
    : source.partKey
      ? inputArgs({ url: `${process.env.PLEX_URL!.replace(/\/$/, "")}${source.partKey}`, token: process.env.PLEX_TOKEN! })
      : null;
  if (!input) return null;
  const probed = await probeOnce(`${fromMount ? local : source.partKey}:${source.fileSize ?? "?"}`, input);
  const differs = probed ? trackMismatch([sub], probed) : null;
  if (differs) {
    logEvent("Subtitles", "a picture subtitle's track isn't where Plex says", { ratingKey, streamId, why: differs });
    return null;
  }
  // A Matroska film's display sets read alone, through its index, when it has them.
  const streams = source.streams
    .filter((s) => s.streamType === 3 && !s.key)
    .map((s) => ({ id: s.id, codec: s.codec ?? null, index: s.index ?? null }));
  const indexed = fromMount && probed && (source.container === "mkv" || /\.mkv$/i.test(local!))
    ? await pgsIndexOf(local!, source.partKey ?? local!, source.fileSize ?? null, streams, streamId, probed.startS)
      .catch(() => null)
    : null;
  if (fromMount && !indexed) {
    logEvent("Subtitles", "a picture subtitle isn't in the film's index; ffmpeg reads the film for it", { ratingKey, streamId });
  }
  // A VobSub or DVB track, made PGS as it is cut: a VobSub's colours and
  // canvas are in its header (the .idx's text).
  const codec = bitmapCodecOf(sub.codec);
  const bitmap = codec && {
    codec,
    header: codec === "vobsub"
      ? vobsubHeader(await probeExtradata(`${fromMount ? local : source.partKey}:${source.fileSize ?? "?"}:${sub.index}`, input, sub.index))
      : null,
    filmHeight: source.height ?? null,
  };
  return { kind: "film", input, index: sub.index, indexed, bitmap };
}

/** The PGS subtitle a /pgs request names, and what its cut is called. */
async function pgsTrack(req: Request): Promise<{ key: string; ratingKey: string; mediaIndex: number; streamId: number } | null> {
  const streamId = req.params.streamId as string;
  const ratingKey = typeof req.query.ratingKey === "string" ? req.query.ratingKey : "";
  if (!titleRules(ratingKey).pictures || !NUMERIC_RE.test(streamId) || !NUMERIC_RE.test(ratingKey)) return null;
  const requested = Number(req.query.mediaIndex);
  const mediaIndex = Number.isInteger(requested) && requested >= 0 ? requested : await defaultMediaIndex(ratingKey);
  const track = await subtitleTrackOf(ratingKey, mediaIndex, Number(streamId));
  if (!track?.picture || !track.fingerprint) return null;
  const key = pgsKey(track.fingerprint, Number(streamId));
  pgsTitle(key, ratingKey);
  return { key, ratingKey, mediaIndex, streamId: Number(streamId) };
}

/** What a PGS subtitle's cut is called: the file it is in, and its stream. */
function pgsKey(fingerprint: string, streamId: number): string {
  return `${fingerprint.replace(/[^0-9a-z]+/gi, "-")}-${streamId}`;
}

/**
 * GET /api/plex/pgs/:streamId?ratingKey=&mediaIndex=&at=
 *
 * A PGS subtitle for the player to draw (PictureSubtitleLayer), as the pieces
 * it is being cut out of the film in — picture-subtitles.ts — and whether all
 * of it is there. The first ask starts the cut, from `at` (film seconds,
 * where the player is). 404 for a subtitle that can't be drawn: the player
 * then asks for a stream with it burned in.
 */
router.get("/pgs/:streamId", async (req: Request, res: Response) => {
  const track = await pgsTrack(req);
  if (!track) {
    res.status(404).json({ error: "Subtitle not available" });
    return;
  }
  const at = Number(req.query.at);
  const status = pgsStatus(track.key, () => pgsSource(track.ratingKey, track.mediaIndex, track.streamId),
    Number.isFinite(at) && at >= 0 ? at : 0);
  res.setHeader("Cache-Control", "no-store");
  res.json(status);
});

/**
 * GET /api/plex/pgs/:streamId/:piece?ratingKey=&mediaIndex=&from=&v=
 *
 * A piece's bytes from `from` to what has been cut so far. All of a made
 * subtitle's piece, asked for by the `v` its status gave, is the same bytes for
 * as long as that is: the browser keeps it.
 */
router.get("/pgs/:streamId/:piece", async (req: Request, res: Response) => {
  const track = await pgsTrack(req);
  const piece = Number(req.params.piece);
  const from = Number(req.query.from ?? 0);
  if (!track || !Number.isInteger(piece) || piece < 0 || !Number.isInteger(from) || from < 0) {
    res.status(404).json({ error: "Subtitle not available" });
    return;
  }
  const gzip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  const got = await pgsBytes(track.key, piece, from, gzip);
  if (!got) {
    res.status(404).json({ error: "No such piece" });
    return;
  }
  const kept = got.whole && got.v !== null && req.query.v === got.v;
  res.setHeader("Cache-Control", kept ? "private, max-age=2592000, immutable" : "no-store");
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Vary", "Accept-Encoding");
  if (got.gzipped) res.setHeader("Content-Encoding", "gzip");
  res.end(got.bytes);
});

// ─── Scrub previews ─────────────────────────────────────────────

/**
 * Ceiling on a preview index, as a guard rather than a working limit.
 *
 * A BIF carries every preview frame in the file, so its size follows the
 * runtime: a two hour film is around 720 frames at Plex's ten second SD
 * interval, a six hour one 2,160, and a server generating at two seconds three
 * times that again. At 64MB this was the length of the video deciding whether
 * it got previews, which is exactly backwards — the client reads the index off
 * the front of the response and shows frames as they arrive, so a long file
 * costs a longer tail rather than a failure.
 *
 * What is left is a bound on something pathological, well past any real file.
 */
const MAX_PREVIEW_INDEX_BYTES = 1024 * 1024 * 1024;

/**
 * GET /api/plex/preview/:partId/index
 *
 * The part's whole BIF preview index, relayed as-is for the client to slice.
 *
 * The alternative is the per-frame form Plex also offers, and which the player
 * still falls back to: /library/parts/<id>/indexes/sd/<offsetMs>, one request
 * per frame. That costs a round trip out to Plex for every distinct position
 * the cursor rests on, and through Discord's proxy those land well after the
 * cursor has moved on. One file up front is about the bandwidth of two hundred
 * of those requests, and makes every frame after it free.
 *
 * `progressive=2&pass=<0-3>` sends one pass of the progressive stream: the
 * player asks for each as its video buffer allows. `over=<seconds>` spreads it
 * over that long, for a player whose buffer never does.
 */
router.get("/preview/:partId/index", async (req: Request, res: Response) => {
  const partId = req.params.partId as string;
  const pass = req.query.pass === undefined ? undefined : Number(req.query.pass);
  const over = req.query.over === undefined ? 0 : Number(req.query.over);
  if (!NUMERIC_RE.test(partId) || (pass !== undefined && !(Number.isInteger(pass) && pass >= 0 && pass <= 3)) ||
      !(Number.isInteger(over) && over >= 0 && over <= 120)) {
    res.status(400).end();
    return;
  }

  try {
    const plexRes = await plexFetch(`/library/parts/${partId}/indexes/sd`);
    let body: ReadableStream<Uint8Array> | null = plexRes.body;
    let declared = plexRes.headers.get("content-length");
    let from = "plex";
    if (!plexRes.ok) {
      plexRes.body?.cancel().catch(() => {});
      // With the ffmpeg engine, made here instead (ffmpeg/previews.ts).
      const made = plexRes.status === 404 ? await ffmpegPreview(Number(partId), res) : null;
      if (res.destroyed) return;
      if (!made) {
        // 404 is ordinary — it means Plex has not generated previews for this
        // file. The client reads it as "no frames" rather than as a failure.
        res.status(plexRes.status === 404 ? 404 : 502).end();
        return;
      }
      body = previewBody(made.file);
      declared = String(made.bytes);
      from = "ffmpeg";
    }

    if (declared && parseInt(declared, 10) > MAX_PREVIEW_INDEX_BYTES) {
      body?.cancel().catch(() => {});
      res.status(502).end();
      return;
    }

    // Opt-in keeps older clients' ordinary BIF reader working.
    if ((req.query.progressive === "1" || req.query.progressive === "2") && body) {
      const version = req.query.progressive === "2" ? 2 : 1;
      const transfer = randomUUID().slice(0, 8);
      const startedAt = performance.now();
      const abort = new AbortController();
      const cancel = () => abort.abort();
      res.on("close", cancel);
      if (res.destroyed) abort.abort();
      res.setHeader("Content-Type", `application/x-plex-preview-v${version}`);
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.setHeader("X-Accel-Buffering", "no");
      // Passes are a v2 layout; a v1 request always gets the whole stream.
      const onePass = version === 2 ? pass : undefined;
      logEvent("Preview", "transfer started", { partId, transfer, transport: `progressive-v${version}`, pass: onePass, from, ...(over ? { overS: over } : {}) });
      try {
        await pipeline(Readable.from(progressivePreview(body, abort.signal, (progress) => {
          logEvent("Preview", "tier sent", {
            partId, transfer, ...progress, elapsedMs: Math.round(performance.now() - startedAt),
          });
        }, version, onePass, over * 1000)), res);
      } finally {
        res.off("close", cancel);
      }
      return;
    }

    logEvent("Preview", "transfer started", { partId, transport: "legacy-bif", from });
    res.setHeader("Content-Type", "application/octet-stream");
    if (declared) res.setHeader("Content-Length", declared);
    // The frames for a part never change. The client holds them for the length
    // of the stream on its own, so this only matters on coming back to the
    // same episode later.
    res.setHeader("Cache-Control", "private, max-age=86400");
    // Streamed rather than buffered: this is the one response on the server
    // measured in megabytes rather than kilobytes, and it needs no inspection.
    await pipeBody(body, res);
  } catch (err) {
    // The player going away mid-transfer — leaving the title, switching to
    // another — closes the stream under it. Nothing failed.
    if (res.destroyed || (err as NodeJS.ErrnoException | null)?.code === "ERR_STREAM_PREMATURE_CLOSE") return;
    if ((err as { name?: string } | null)?.name === "AbortError") console.warn("Preview index error:", plexFailure(err));
    else console.error("Preview index error:", err);
    if (res.headersSent) res.end();
    else res.status(502).end();
  }
});


// ─── Image proxy ────────────────────────────────────────────────

const THUMB_BROWSER_CACHE_SECONDS = 90 * 24 * 60 * 60;
const THUMB_BROWSER_CACHE_CONTROL = `public, max-age=${THUMB_BROWSER_CACHE_SECONDS}, immutable`;
const MAX_THUMB_DIMENSION = 2_000;

/**
 * GET /api/plex/thumb/*
 * Proxy Plex images (posters, artwork).
 * Optional query params ?w=320&h=480 to resize via Plex's photo transcoder.
 */
router.get("/thumb/*", async (req: Request, res: Response) => {
  const imagePath = "/" + (req.params[0] as string);
  if (imagePath.length > MAX_PROXY_PATH_LENGTH || !isAllowedThumbPath(imagePath)) {
    res.status(400).end();
    return;
  }

  const w = req.query.w as string | undefined;
  const h = req.query.h as string | undefined;
  if (w && !NUMERIC_RE.test(w)) { res.status(400).end(); return; }
  if (h && !NUMERIC_RE.test(h)) { res.status(400).end(); return; }
  const width = w ? Number(w) : null;
  const height = h ? Number(h) : null;
  if (
    (width != null && (width < 1 || width > MAX_THUMB_DIMENSION)) ||
    (height != null && (height < 1 || height > MAX_THUMB_DIMENSION))
  ) {
    res.status(400).end();
    return;
  }

  // External (Discover) artwork: a ?url= pointing at a cloud poster (TMDB or
  // Plex CDN). Host-allowlisted so this can't become an open image proxy. When
  // present, the server fetches this URL directly (see below) rather than the
  // local library path — the local Plex server doesn't have these images.
  const externalUrl = typeof req.query.url === "string" ? req.query.url : undefined;
  if (req.query.url !== undefined) {
    if (externalUrl === undefined || imagePath !== "/photo/:/transcode" || !isAllowedExternalImage(externalUrl)) {
      res.status(400).end();
      return;
    }
  }

  const request: ThumbRequest = { imagePath, externalUrl, width, height };
  const cacheKey = thumbCacheKey(request);

  // Check server-side cache first
  const cached = thumbCache.get(cacheKey);
  if (cached) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", THUMB_BROWSER_CACHE_CONTROL);
    res.send(cached.data);
    return;
  }

  try {
    const result = await fetchThumb(request);
    if (!result.ok) {
      res.status(result.status).end();
      return;
    }

    // Store in cache (fire-and-forget, don't block response)
    try {
      thumbCache.set(cacheKey, result.contentType, result.data);
    } catch (cacheErr) {
      console.error("Thumb cache write error:", cacheErr);
    }

    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Cache-Control", THUMB_BROWSER_CACHE_CONTROL);
    res.send(result.data);
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError") console.warn("Thumb proxy error:", plexFailure(err));
    else console.error("Thumb proxy error:", err);
    res.status(502).end();
  }
});

/** One image the thumb proxy serves: a Plex path, or external art, at a size. */
interface ThumbRequest {
  imagePath: string;
  externalUrl?: string;
  width: number | null;
  height: number | null;
}

/**
 * The thumb-cache key for one image at one size.
 *
 * Shared by the route and the cache warmer, which has to fill exactly the
 * entries the route will look for. External images are resized here rather
 * than relying on each provider to honour dimensions. Version the key so old
 * original-size cache entries are not mistaken for the new exact-size variants.
 */
function thumbCacheKey({ imagePath, externalUrl, width, height }: ThumbRequest): string {
  if (externalUrl) return `ext:v2:${externalUrl}:${width ?? "original"}x${height ?? "original"}`;
  return width != null && height != null ? `${imagePath}:${width}x${height}` : imagePath;
}

type ThumbResult =
  | { ok: true; contentType: string; data: Buffer }
  | { ok: false; status: number };

/** Fetch one image from Plex (or through it, for external art), sized and checked. */
async function fetchThumb({ imagePath, externalUrl, width, height }: ThumbRequest): Promise<ThumbResult> {
  // External artwork is fetched directly (Plex's transcoder won't reliably
  // pull non-Plex CDNs like TMDB). Local images use the photo transcoder when
  // resizing, otherwise a raw local fetch.
  const plexRes = externalUrl
    ? await fetchExternalImage(externalUrl)
    : width != null && height != null
      ? await plexFetch("/photo/:/transcode", {
          width: String(width),
          height: String(height),
          minSize: "1",
          upscale: "1",
          url: imagePath,
        })
      : await plexFetch(imagePath);

  if (!plexRes.ok) {
    plexRes.body?.cancel().catch(() => {});
    return { ok: false, status: plexRes.status };
  }
  const normalizedContentType = plexRes.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  // Only an image is passed on. Whatever else a path under /library/ answers
  // with — a listing, a file — is not artwork, and is none of the caller's.
  if (!normalizedContentType?.startsWith("image/")) {
    plexRes.body?.cancel().catch(() => {});
    return { ok: false, status: 502 };
  }
  const resolvedType = ALLOWED_IMAGE_TYPES.has(normalizedContentType)
    ? normalizedContentType
    : "application/octet-stream";

  const contentLength = plexRes.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > 10 * 1024 * 1024) {
    plexRes.body?.cancel().catch(() => {});
    return { ok: false, status: 502 };
  }

  // Buffer the response so we can cache it
  let data = Buffer.from(await plexRes.arrayBuffer());
  if (data.length > 10 * 1024 * 1024) return { ok: false, status: 502 };

  // Plex's local photo transcoder already sizes local art. Cloud portraits
  // and TMDB posters bypass it, so resize those once on the bot and persist
  // the compact result. The browser then downloads only the pixels it draws.
  if (
    externalUrl && width != null && height != null &&
    resolvedType !== "image/gif" && resolvedType !== "application/octet-stream"
  ) {
    data = await sharp(data)
      .rotate()
      .resize(width, height, { fit: "cover", position: "centre" })
      .toBuffer();
  }
  return { ok: true, contentType: resolvedType, data };
}

/**
 * Put one image in the thumb cache ahead of anyone asking for it — for the
 * cache warmer.
 *
 * `url` is an artwork URL as the API hands it to the client
 * (`/api/plex/thumb/...`), and the size is the one the client asks for, so the
 * entry is the one the route will look up. Held to the route's own checks.
 * `beforeFetch` runs only when the image has to come from Plex, which lets the
 * warmer hold that request without holding the cache checks. Never throws:
 * one bad image must not end a warm-up pass.
 */
export async function warmThumb(
  url: string,
  width: number,
  height: number,
  beforeFetch?: () => Promise<void>,
): Promise<"cached" | "fetched" | "failed"> {
  const PREFIX = "/api/plex/thumb";
  if (!url.startsWith(`${PREFIX}/`)) return "failed";
  let imagePath: string;
  let externalUrl: string | undefined;
  try {
    const parsed = new URL(url, "http://local");
    // Express hands the route its wildcard already decoded.
    imagePath = decodeURIComponent(parsed.pathname.slice(PREFIX.length));
    externalUrl = parsed.searchParams.get("url") ?? undefined;
  } catch {
    return "failed";
  }
  if (imagePath.length > MAX_PROXY_PATH_LENGTH || !isAllowedThumbPath(imagePath)) return "failed";
  if (externalUrl !== undefined && (imagePath !== "/photo/:/transcode" || !isAllowedExternalImage(externalUrl))) {
    return "failed";
  }

  const request: ThumbRequest = { imagePath, externalUrl, width, height };
  const cacheKey = thumbCacheKey(request);
  if (thumbCache.has(cacheKey)) return "cached";
  try {
    await beforeFetch?.();
    const result = await fetchThumb(request);
    if (!result.ok) return "failed";
    thumbCache.set(cacheKey, result.contentType, result.data);
    return "fetched";
  } catch {
    return "failed";
  }
}

// ─── HLS helpers ────────────────────────────────────────────────

const OUR_CLIENT_ID = "plex-discord-theater";

/**
 * Maps our session UUID → Plex's internal transcode key.
 * Plex generates its own key (visible in segment URLs like session/<key>/base/...)
 * which differs from the X-Plex-Session-Identifier we send. We need the Plex key
 * to reliably stop transcodes.
 */
const plexTranscodeKeys = new Map<string, string>();
/** Maps our session UUID → the ratingKey being played (needed for timeline stopped). */
const sessionRatingKeys = new Map<string, string>();
/**
 * Every session a master manifest was asked for since this server started.
 * One that isn't here is from before a restart: its stream went with the old
 * process, and the ping says so (`known: false`) for its player to rebuild it.
 */
const sessionsStarted = new Set<string>();
/**
 * Where each stream that carries on from another numbers its segments from
 * (send-playlist.ts withSequence): said by the player that started it, and
 * kept for everybody who asks for it after, so that all of them count alike.
 */
const sessionSequences = new LruMap<string, number>(2_000);

/** Whether any stream of this title is running now. */
function titleIsStreaming(ratingKey: string): boolean {
  for (const key of sessionRatingKeys.values()) if (key === ratingKey) return true;
  return ffmpegTitleStreaming(ratingKey);
}
/**
 * Maps our session UUID → which of the item's files it is playing.
 *
 * The host chooses a version and its index rides on the manifest request. Every
 * later request for that session — a viewer joining, a seek, a reconnect — omits
 * it, because only the host's detail page ever knew about it, so it is
 * remembered here instead of being threaded through the sync protocol. A session
 * plays one file for its whole life, which makes this a safe thing to cache.
 */
const sessionMediaIndex = new Map<string, number>();
/**
 * Maps our session UUID → the video codec Plex said it would send.
 *
 * Only HEVC matters: it is the one a newcomer might not be able to decode, and
 * the sync server asks isHevcSession to find out whether a room has to be moved
 * back to H.264. "unknown" means HEVC was offered and the decision couldn't be
 * read, which has to be treated as HEVC — guessing wrong the other way leaves
 * someone with no picture.
 */
const sessionVideoCodec = new Map<string, string>();
/** Maps ratingKey → duration in ms, for the timeline updates we send Plex. Filled
 *  by buildMeta; read through durationFor, which fills it on a miss. */
const mediaDurations = new LruMap<string, number>(5_000);
const PLEX_SESSION_KEY_RE = /session\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i;

/** Look up the Plex internal transcode key for one of our session UUIDs. */
export function getPlexTranscodeKey(sessionId: string): string | undefined {
  return plexTranscodeKeys.get(sessionId);
}

/** Record the video codec a session's decision settled on. */
export function recordSessionVideoCodec(sessionId: string, codec: string): void {
  sessionVideoCodec.set(sessionId, codec.toLowerCase());
}

/** Whether this session's video is (or may be) HEVC. */
export function isHevcSession(sessionId: string): boolean {
  const codec = sessionVideoCodec.get(sessionId);
  return codec !== undefined && codec !== "h264" && codec !== "av1" && codec !== "vp9";
}

/** What an ffmpeg session's sound needs: Opus, FLAC, AC3 or EAC3, copied as
 *  it is, or Opus or FLAC made of what browsers don't play (convertedAudio). */
const sessionAudioNeeds = new Map<string, PlayerCap[]>();

export function recordSessionAudioNeeds(sessionId: string, needs: PlayerCap[]): void {
  if (needs.length) sessionAudioNeeds.set(sessionId, needs);
  else sessionAudioNeeds.delete(sessionId);
}

/** Sessions whose picture is HDR as it is sent: a copy of an HDR film, or a
 *  re-encode that kept it — for a screen that shows HDR (PlayerCaps.hdr). */
const hdrSessions = new Set<string>();

export function recordSessionHdr(sessionId: string, hdr: boolean): void {
  if (hdr) hdrSessions.add(sessionId);
  else hdrSessions.delete(sessionId);
}

/** What a copy needs of a player for its picture, rather than its sound (copyNeeds). */
const PICTURE_NEEDS: ReadonlySet<PlayerCap> = new Set<PlayerCap>(["hevc", "av1", "vp9", "hi10", "hdr", "tenBit", "uhd"]);

/** Sessions whose picture is 10 bits as it is sent (PlayerCaps.tenBit). */
const tenBitSessions = new Set<string>();

export function recordSessionTenBit(sessionId: string, tenBit: boolean): void {
  if (tenBit) tenBitSessions.add(sessionId);
  else tenBitSessions.delete(sessionId);
}

/** Sessions whose picture is above 1080p as it is sent (PlayerCaps.uhd). */
const uhdSessions = new Set<string>();

export function recordSessionUhd(sessionId: string, uhd: boolean): void {
  if (uhd) uhdSessions.add(sessionId);
  else uhdSessions.delete(sessionId);
}

/** Whether a picture, as Plex describes it (PictureFacts), is HDR as a player
 *  shows it: Dolby Vision 8.2 and 10.2 are SDR underneath (plan.ts hdrPicture). */
function hdrShown(picture: PictureFacts | null | undefined): boolean {
  return !!picture?.hdr && !/^Dolby Vision P(?:8|10)\.2$/.test(picture.hdr);
}

/**
 * What this session's stream needs its players to decode beyond H.264 and AAC
 * in MPEG-TS (PlayerCaps): HEVC or AV1 by its picture, and 10 bits played
 * smoothly by one in 10 bits, Opus or FLAC by its sound, and a screen that
 * shows HDR for an HDR picture not labelled for each screen. Whoever on it can't
 * is put on a stream of their own — see the sync server's seatOf.
 */
export function sessionNeeds(sessionId: string): PlayerCap[] {
  const needs: PlayerCap[] = [];
  if (isHevcSession(sessionId)) needs.push("hevc");
  if (sessionVideoCodec.get(sessionId) === "av1") needs.push("av1");
  if (sessionVideoCodec.get(sessionId) === "vp9") needs.push("vp9");
  // A copy of 10-bit H.264: only a re-encode to HEVC or AV1 is 10 bits otherwise.
  if (sessionVideoCodec.get(sessionId) === "h264" && tenBitSessions.has(sessionId)) needs.push("hi10");
  if (hdrSessions.has(sessionId)) needs.push("hdr");
  if (tenBitSessions.has(sessionId)) needs.push("tenBit");
  if (uhdSessions.has(sessionId)) needs.push("uhd");
  return [...needs, ...(sessionAudioNeeds.get(sessionId) ?? [])];
}

/**
 * Sessions re-encoded only because whoever started them can't decode the
 * file as it is — an HEVC or AV1 picture nothing else stopped from being
 * copied, Opus or FLAC sound made AAC — and what for. Anyone on such a stream
 * who decodes that is better off on a copy of their own — see the sync
 * server's seatOf.
 */
const withheldFor = new Map<string, PlayerCap[]>();

/** What this session was re-encoded for want of; empty when it wasn't. */
export function sessionWithheld(sessionId: string): PlayerCap[] {
  return withheldFor.get(sessionId) ?? [];
}

export function isHevcWithheldSession(sessionId: string): boolean {
  return sessionWithheld(sessionId).includes("hevc");
}

/** Say what a session was re-encoded only for want of — at its start. */
export function recordWithheld(sessionId: string, caps: PlayerCap[]): void {
  if (caps.length) withheldFor.set(sessionId, caps);
  else withheldFor.delete(sessionId);
}

/** Say whether a session was re-encoded only for want of HEVC — at its start. */
export function recordHevcWithheld(sessionId: string, withheld = true): void {
  recordWithheld(sessionId, withheld ? ["hevc"] : []);
}

/** Look up the ratingKey for one of our session UUIDs. */
export function getSessionRatingKey(sessionId: string): string | undefined {
  return sessionRatingKeys.get(sessionId);
}

/** Return the stable client identifier used for all Plex requests. */
export function getSessionClientId(_sessionId: string): string {
  return OUR_CLIENT_ID;
}

/**
 * Active Plex transcode keys. Segment requests for keys NOT in this set
 * are rejected at our proxy to prevent viewer hls.js from hitting Plex
 * after the host stops (which creates phantom state blocking new transcodes).
 */
const activeTranscodeKeys = new Set<string>();

/**
 * Sessions currently being stopped. Prevents the WebSocket stop handler and
 * HTTP DELETE handler from racing to send duplicate stop calls to Plex,
 * which creates phantom per-client state blocking new transcodes.
 */
const stoppingSessions = new Set<string>();

/** Check if a session is already being stopped (used by sync.ts). */
export function isSessionStopping(sessionId: string): boolean {
  return stoppingSessions.has(sessionId);
}

/** Mark a session as currently stopping (used by sync.ts). */
export function markSessionStopping(sessionId: string): void {
  stoppingSessions.add(sessionId);
}

/** Clear the stopping flag for a session (used by sync.ts). */
export function clearSessionStopping(sessionId: string): void {
  stoppingSessions.delete(sessionId);
}

/**
 * Every Plex transcode key allocated during this server instance's lifetime,
 * mapped to the timestamp when the key was first seen. Used by flushStaleTranscodes
 * to identify orphaned transcodes that belong to us. Entries older than 24h are
 * pruned periodically to prevent unbounded growth on long-running servers.
 */
const allKnownPlexKeys = new Map<string, number>();
const KNOWN_KEY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
// Grace window after a transcode key is first seen during which a segment 404 is
// always treated as "ahead of the transcode head", never as a dead session. A
// fresh transcode (notably after a far-seek restart) hasn't filled its head yet
// and may not appear in /transcode/sessions, so the liveness check would false-
// negative and strand every client in a 410 buffering loop.
const TRANSCODE_DEAD_GRACE_MS = 20_000;

setInterval(() => {
  const cutoff = Date.now() - KNOWN_KEY_TTL_MS;
  for (const [key, ts] of allKnownPlexKeys) {
    if (ts < cutoff) allKnownPlexKeys.delete(key);
  }
}, 60 * 60 * 1000).unref(); // prune every hour

// Last host-reported playback position per session. `posChangedAt` is when the
// position last actually advanced — used to detect a stalled (frozen but still
// playing) timeline, distinct from the host merely going silent.
const hostPingInfo = new Map<
  string,
  { timeMs: number; at: number; posChangedAt: number; playing: boolean }
>();
const HOST_SILENT_MS = 25_000;
// How long the reported position may sit frozen (while still playing) before we
// nudge Plex's timeline forward to keep the encoder from parking.
const STALL_NUDGE_MS = 8_000;

// DIAGNOSTIC: transcode "head" per plexKey — the highest segment index Plex has
// actually delivered, and when it last advanced. Lets us log when the head
// freezes (clients requesting past a head that isn't moving = the stall).
const transcodeHead = new Map<string, { maxSeg: number; at: number; stallLogAt: number }>();
const HEAD_STALL_MS = 12_000;

/** Numeric segment index from a proxied .ts path (−1 if not a .ts). */
function segIndexOf(segPath: string): number {
  const m = segPath.match(/(\d+)\.ts(?:$|\?)/);
  return m ? parseInt(m[1], 10) : -1;
}

/** Record that Plex delivered a segment — advances the tracked head. */
function noteHeadAdvance(key: string, segPath: string): void {
  const idx = segIndexOf(segPath);
  if (idx < 0) return;
  const h = transcodeHead.get(key);
  if (!h) {
    transcodeHead.set(key, { maxSeg: idx, at: Date.now(), stallLogAt: 0 });
  } else if (idx > h.maxSeg) {
    // DIAGNOSTIC: if we'd logged this head as stalled, note that it recovered —
    // that's the signal the timeline nudge actually un-parked the encoder.
    if (h.stallLogAt > 0) {
      if (DEBUG) console.log("[HLS] Head resumed %s → seg %d (was stalled at %d)",
        key.substring(0, 8), idx, h.maxSeg);
      h.stallLogAt = 0;
    }
    h.maxSeg = idx;
    h.at = Date.now();
  }
}

/**
 * Sessions stopped while they were still being started. Plex takes seconds to
 * answer a start, and a player that leaves, skips or changes track in them
 * asks for the stop at once: there was nothing to stop yet, so nothing was,
 * and the start went on to a stream nobody had, read into memory for as long
 * as the server ran. The start looks here as it finishes (see manifestInFlight).
 */
const stoppedWhileStarting = new Set<string>();

/** Mark a Plex transcode key as stopped — segment requests will be rejected. */
export function markTranscodeStopped(sessionId: string): void {
  if (manifestInFlight.has(sessionId)) stoppedWhileStarting.add(sessionId);
  sessionAskedAt.delete(sessionId);
  stopPrefetch(sessionId);
  stopDirectStream(sessionId);
  stopFfmpegSession(sessionId);
  transcodeControlKey.delete(sessionId);
  const plexKey = plexTranscodeKeys.get(sessionId);
  if (plexKey) {
    activeTranscodeKeys.delete(plexKey);
    transcodeHead.delete(plexKey);
  }
  plexTranscodeKeys.delete(sessionId);
  sessionRatingKeys.delete(sessionId);
  sessionMediaIndex.delete(sessionId);
  sessionVideoCodec.delete(sessionId);
  sessionAudioNeeds.delete(sessionId);
  hdrSessions.delete(sessionId);
  tenBitSessions.delete(sessionId);
  uhdSessions.delete(sessionId);
  withheldFor.delete(sessionId);
  manifestCache.delete(sessionId);
  hostPingInfo.delete(sessionId);
  // DIAGNOSTIC: should trend back toward 0 between watch sessions.
  if (DEBUG) console.log("[HLS] Transcode stopped for session", sessionId.substring(0, 8),
    `— active transcodes: ${activeTranscodeKeys.size}`);
}

/**
 * Call `ping` or `stop` under /video/:/transcode/universal.
 *
 * These two take a `session` parameter. Which identifier goes in it is
 * settled under transcodeControl — it is the transcode key Plex allocated, not
 * our UUID, whatever the teardown line below suggests. The parameter *name* is
 * what this comment is for: passing `transcodeSessionId` instead gets a bare
 * 400 and, only in Plex's own log:
 *
 *     ERROR - [Req#…/Transcode] Missing required query parameter session
 *
 * which is how this went unnoticed. Every keep-alive ping the server had ever
 * sent was rejected — 11 for 11 in the captured session — so nothing told Plex
 * a client was still watching and no transcode was ever cleanly stopped. Plex's
 * own teardown line names the session by our UUID
 * ("Terminating session 0x…:a3cbf0ac-…"), which is the confirmation that this
 * is the identifier it wants.
 *
 * `decision` and `start.m3u8` are the endpoints that take `transcodeSessionId`.
 * The asymmetry is Plex's; don't tidy these into one shape.
 */
function plexTranscodeControl(
  action: "ping" | "stop",
  sessionIdentifier: string,
  clientId: string = OUR_CLIENT_ID,
  // Inferred from plexFetch: a bare `Response` here would resolve to Express's,
  // which is imported into this module and shadows the fetch global.
): ReturnType<typeof plexFetch> {
  return plexFetch(
    `/video/:/transcode/universal/${action}`,
    { session: sessionIdentifier },
    {
      "X-Plex-Session-Identifier": sessionIdentifier,
      "X-Plex-Client-Identifier": clientId,
    },
  );
}

/**
 * Which identifier a session's ping/stop calls should carry.
 *
 * Empty until one of them has been answered with something other than a 404,
 * at which point it holds whichever identifier worked. Per session, because the
 * answer could in principle differ between them, and cleared with the session.
 */
const transcodeControlKey = new Map<string, string>();

/**
 * `ping` / `stop` for one of our sessions, trying Plex's own transcode key when
 * our session id is refused.
 *
 * The comment on plexTranscodeControl says `session` means the identifier we
 * supplied, and that passing Plex's transcode GUID is a silent 400. Plex's own
 * log says otherwise about the first half: every one of these keyed on our UUID
 * comes back 404 — 804 rejected keep-alives and every single stop in one day's
 * traffic, with matching `Completed: ... 404 GET /video/:/transcode/universal/
 * ping?session=<our-uuid>` lines on the Plex side. Nothing was keeping the
 * transcode alive (the timeline posts were doing that by accident) and nothing
 * was ever cleanly stopped, so abandoned encoders piled up until Plex timed
 * them out.
 *
 * Settled since: scripts/diagnose-direct-stream.mjs stops its own session both
 * ways against a real server, and it is Plex's key that works — our id gets
 * 404, the key gets 200, every time. So the key goes first now and our id is
 * only the fallback, for the moment before the key is known. Whichever answers
 * is still remembered and logged, in case some other Plex version disagrees.
 */
async function transcodeControl(
  action: "ping" | "stop",
  sessionId: string,
  clientId: string = OUR_CLIENT_ID,
): Promise<{ ok: boolean; status: number }> {
  const remembered = transcodeControlKey.get(sessionId);
  const plexKey = plexTranscodeKeys.get(sessionId);
  const candidates = remembered
    ? [remembered]
    : plexKey && plexKey !== sessionId
      ? [plexKey, sessionId]
      : [sessionId];

  let last = { ok: false, status: 0 };
  for (const candidate of candidates) {
    try {
      const res = await plexTranscodeControl(action, candidate, clientId);
      last = { ok: res.ok, status: res.status };
      if (res.ok) {
        if (!remembered) {
          transcodeControlKey.set(sessionId, candidate);
          logEvent("HLS", "transcode control identifier resolved", {
            session: sessionId.substring(0, 8),
            action,
            using: candidate === sessionId ? "our-session-id" : "plex-transcode-key",
          });
        }
        return last;
      }
      // Only a 404 is "wrong identifier". Anything else is a real failure and
      // trying the other one just doubles it.
      if (res.status !== 404) return last;
    } catch (err) {
      console.error("[HLS] transcode", action, "failed for",
        sessionId.substring(0, 8), err);
      return { ok: false, status: 0 };
    }
  }
  return last;
}

/**
 * Our session id for a Plex transcode key, while we still hold the mapping.
 * Undefined once the session has been torn down, which is exactly when a
 * transcode shows up as an orphan — see the caller for what to do then.
 */
function sessionIdForPlexKey(plexKey: string): string | undefined {
  for (const [sessionId, key] of plexTranscodeKeys) {
    if (key === plexKey) return sessionId;
  }
  return undefined;
}

/**
 * Stop one of our sessions' transcodes, whichever identifier Plex accepts.
 * Exported for sync.ts, which tears down on the WebSocket path.
 */
export async function stopTranscodeSession(
  sessionId: string,
  clientId?: string,
): Promise<{ ok: boolean; status: number }> {
  return transcodeControl("stop", sessionId, clientId);
}

/** Stop a transcode Plex lists, by its own key (the last part of the path it gives), and by our id for it only where that isn't known. */
async function stopOnPlex(key: string, ourId?: string): Promise<{ ok: boolean; status: number }> {
  let last = { ok: false, status: 0 };
  for (const id of [key.split("/").pop() || key, ourId]) {
    if (!id) continue;
    const res = await plexTranscodeControl("stop", id);
    last = { ok: res.ok, status: res.status };
    if (res.status !== 404) break;
  }
  return last;
}

/** Stop a single Plex HLS transcode, identified the way `stop` expects. */
async function stopTranscodeKey(sessionIdentifier: string): Promise<void> {
  const res = await plexTranscodeControl("stop", sessionIdentifier);
  if (!res.ok) {
    console.warn("[HLS] stopTranscodeKey", sessionIdentifier.substring(0, 8), "→", res.status);
  }
}

/**
 * A title's duration in ms for a timeline update, or undefined if Plex has none.
 *
 * Almost always already known: the detail page reads /meta, and a start that
 * doesn't name a version reads it for the default one. A start that does name
 * one reads nothing, and an entry can age out of the map, so a miss reads it
 * through the metadata cache rather than reporting duration=0, which leaves
 * Plex tracking progress against nothing ("progress of 3437358/0ms").
 */
export async function durationFor(ratingKey: string): Promise<number | undefined> {
  const known = mediaDurations.get(ratingKey);
  if (known) return known;
  try {
    await buildMeta(ratingKey);
  } catch {
    // A failed lookup costs the timeline its duration, never the timeline.
  }
  return mediaDurations.get(ratingKey);
}

/**
 * POST a Plex timeline "playing" update so it knows the playback position and
 * keeps transcoding ahead (Plex throttles/stalls the encoder without one).
 */
async function postTimeline(
  sessionId: string, ratingKey: string, timeMs: number, clientId: string,
  state: "playing" | "buffering" = "playing",
): Promise<void> {
  const duration = await durationFor(ratingKey);
  await plexFetch(
    "/:/timeline",
    {
      ratingKey,
      key: `/library/metadata/${ratingKey}`,
      state,
      time: String(Math.round(timeMs)),
      duration: duration ? String(duration) : "0",
      identifier: "com.plexapp.plugins.library",
    },
    { "X-Plex-Session-Identifier": sessionId, "X-Plex-Client-Identifier": clientId },
    "POST",
  );
}

/** How long after it started a key of ours is still taken for one of ours when it isn't on Plex's list: a player can still ask for its segments. */
const GONE_AFTER_MS = 30 * 60_000;

/**
 * Reap orphaned transcodes: ones we started (in allKnownPlexKeys) and have
 * already marked stopped (no longer in activeTranscodeKeys) but that Plex still
 * shows running — i.e. the normal stop/terminate failed to kill them. Safe
 * across concurrent parties because a *live* transcode is always in
 * activeTranscodeKeys and therefore skipped. Runs on a timer to keep Plex from
 * accumulating zombie encoders (which eventually overloads it).
 */
async function reapOrphanTranscodes(): Promise<void> {
  // Nothing of ours could be left on Plex: no reason to ask it every minute.
  // One that has ended stays in the list until a look finds Plex has let it go
  // too. This went by what is running now, so with one room it stopped looking
  // as soon as the room closed, which is when there is something to find.
  if (allKnownPlexKeys.size === 0) return;
  try {
    const data = await plexJSON<{
      MediaContainer: { TranscodeSession?: Array<{ key?: string; protocol?: string }> };
    }>("/transcode/sessions");
    const there = new Set((data.MediaContainer.TranscodeSession ?? []).map((t) => t.key?.split("/").pop()));
    for (const [key, seenAt] of allKnownPlexKeys) {
      if (!there.has(key) && !activeTranscodeKeys.has(key) && Date.now() - seenAt > GONE_AFTER_MS) allKnownPlexKeys.delete(key);
    }
    for (const t of data.MediaContainer.TranscodeSession ?? []) {
      const keyUuid = t.key?.split("/").pop();
      if (!keyUuid || t.protocol !== "hls") continue;
      if (allKnownPlexKeys.has(keyUuid) && !activeTranscodeKeys.has(keyUuid)) {
        console.warn("[HLS] Reaping orphan transcode", keyUuid.substring(0, 8));
        await stopTranscodeKey(keyUuid).catch(() => {});
      }
    }
  } catch (err) {
    // Log rather than swallow — if /transcode/sessions is 403/unreachable the
    // reaper is silently useless, and we need to know (it's the safety net).
    console.warn("[HLS] Orphan reaper could not read /transcode/sessions:",
      err instanceof Error ? err.message : err);
  }
}
setInterval(() => { reapOrphanTranscodes(); }, 60_000).unref();

/** When each session's player last asked for its master, its playlist or a ping. */
const sessionAskedAt = new Map<string, number>();
/** A stream in no room that nobody has asked for in this long is nobody's. */
const NOBODYS_AFTER_MS = 3 * 60_000;

/** Take a stream down that nobody is watching: Plex told, and everything held of it let go. */
async function abandonStream(sessionId: string, ratingKey: string | null): Promise<void> {
  const plexKey = plexTranscodeKeys.get(sessionId);
  if (plexKey) await transcodeControl("stop", sessionId).catch(() => {});
  markTranscodeStopped(sessionId);
  if (!plexKey) return;
  await notifyPlexStopped(ratingKey, sessionId).catch(() => {});
  await terminatePlexSession(plexKey).catch(() => {});
}

/**
 * Streams whose player went before the room had taken them up: its page
 * closed, or its connection lost, while Plex was still starting it. No stop
 * comes for those, and a copied film's was kept being read into memory.
 */
async function sweepNobodysStreams(now = Date.now()): Promise<void> {
  for (const sessionId of [...plexTranscodeKeys.keys()]) {
    if (roomHasStream(sessionId) || manifestInFlight.has(sessionId) || stoppingSessions.has(sessionId)) continue;
    const asked = Math.max(sessionAskedAt.get(sessionId) ?? 0, hostPingInfo.get(sessionId)?.at ?? 0);
    if (!asked) {
      sessionAskedAt.set(sessionId, now);
      continue;
    }
    if (now - asked < NOBODYS_AFTER_MS) continue;
    logEvent("HLS", "a stream no room has, and nobody has asked for: taken down", {
      session: sessionId.substring(0, 8), ratingKey: sessionRatingKeys.get(sessionId) ?? "unknown", quietS: Math.round((now - asked) / 1000),
    });
    await abandonStream(sessionId, sessionRatingKeys.get(sessionId) ?? null);
  }
}
setInterval(() => { void sweepNobodysStreams().catch((err) => console.warn("[HLS] couldn't sweep streams:", err)); }, 60_000).unref();
/** For the tests: the sweep, at a time of theirs. */
export const sweepStreamsForTests = sweepNobodysStreams;

/**
 * Notify Plex that playback has stopped via the timeline endpoint.
 * This clears per-client session state that persists after the transcode is killed,
 * preventing 400 errors on subsequent transcode starts.
 */
export async function notifyPlexStopped(ratingKey: string | null, sessionId: string): Promise<void> {
  // Use the tracked ratingKey if caller doesn't provide one
  const effectiveRatingKey = ratingKey || sessionRatingKeys.get(sessionId) || "0";
  const duration = effectiveRatingKey === "0" ? undefined : await durationFor(effectiveRatingKey);
  try {
    const res = await plexFetch(
      "/:/timeline",
      {
        ratingKey: effectiveRatingKey,
        key: `/library/metadata/${effectiveRatingKey}`,
        state: "stopped",
        time: "0",
        duration: duration ? String(duration) : "0",
        identifier: "com.plexapp.plugins.library",
      },
      {
        "X-Plex-Session-Identifier": sessionId,
        "X-Plex-Client-Identifier": OUR_CLIENT_ID,
      },
      "POST",
    );
    console.log("[HLS] Timeline stopped for session:", sessionId.substring(0, 8),
      "ratingKey:", effectiveRatingKey, "→", res.status);
  } catch (err) {
    console.log("[HLS] Timeline stopped failed (non-fatal):", err);
  }
}

/**
 * Whether the "can't read /status/sessions" warning has already been given.
 *
 * It is a configuration problem, not an event: it stays true for every teardown
 * for as long as the process lives, and repeating it buries the one teardown
 * that matters. Said once, with what to do about it.
 */
let sessionListForbidden = false;

/**
 * Safely terminate a specific Plex session using the official API.
 * Triple safety:
 * 1. Matches TranscodeSession.key against our exact plexKey
 * 2. Verifies Player.machineIdentifier is ours
 * 3. Verifies plexKey exists in our allKnownPlexKeys map
 * This ensures we never terminate another bot instance's or external user's session.
 */
async function terminatePlexSession(plexKey: string): Promise<void> {
  if (!allKnownPlexKeys.has(plexKey)) {
    if (DEBUG) console.log("[HLS] Terminate skipped — plexKey not in allKnownPlexKeys:", plexKey.substring(0, 8));
    return;
  }

  try {
    const data = await plexJSON<{
      MediaContainer: {
        Metadata?: Array<{
          Player?: { machineIdentifier?: string };
          TranscodeSession?: { key?: string };
          Session?: { id?: string };
        }>;
      };
    }>("/status/sessions");

    const sessions = data.MediaContainer.Metadata || [];
    for (const s of sessions) {
      const transcodeKey = s.TranscodeSession?.key;
      const keyUuid = transcodeKey?.split("/").pop();

      if (keyUuid !== plexKey) continue;
      if (!s.Player?.machineIdentifier?.startsWith("plex-discord-theater")) continue;

      const sessionId = s.Session?.id;
      if (!sessionId) continue;

      console.log("[HLS] Terminating Plex session:", sessionId, "for transcode key:", plexKey.substring(0, 8));
      const termParams: Record<string, string> = { sessionId, reason: "Playback ended" };
      const termRes = await plexFetch(
        "/status/sessions/terminate", termParams, undefined, "POST",
      );
      if (!termRes.ok) console.warn("[HLS] Terminate returned", termRes.status);
      return;
    }

    if (DEBUG) console.log("[HLS] No matching Plex session found for terminate:", plexKey.substring(0, 8));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Plex refusing PLEX_TOKEN, which no amount of retrying changes. Listing
    // and ending sessions are owner-level calls, so a token belonging to a
    // managed or shared user is turned away here while still being perfectly
    // good for everything else the app does. Non-fatal: the transcode is
    // stopped by its own endpoint before this runs, so only Plex's "now
    // playing" entry lingers. Worth one line rather than a page of HTML on
    // every teardown — there were sixteen of those in one ten-minute session.
    if (message.includes("401") || message.includes("403")) {
      if (!sessionListForbidden) {
        sessionListForbidden = true;
        console.warn(
          `[HLS] Plex refused to list sessions (${message.includes("401") ? "401" : "403"}),`,
          "so finished ones linger in Now Playing and the orphan reaper cannot run.",
          "Plex answers those two calls only for the server owner's token; with an account of the bot's own this is expected.",
          "Playback is unaffected; transcodes still stop normally.",
        );
      }
      return;
    }
    console.warn("[HLS] Terminate session failed (non-fatal):", message);
  }
}

export { terminatePlexSession };

/**
 * Ping Plex to keep a transcode session alive. Called server-side per room.
 *
 * Resolves false when Plex says the session is gone, so the caller can stop
 * pinging it. Without that signal the room timer kept calling this every 30s
 * for sessions Plex had already discarded — in one evening's log, four dead
 * sessions accounted for 36 rejected keep-alives, each one a wasted round trip
 * and a misleading warning.
 */
export async function pingPlexTranscode(hlsSessionId: string): Promise<boolean> {
  // Made here, by ffmpeg: nothing on Plex to keep alive. Gone, once it has stopped.
  if (ffmpegSessionKnown(hlsSessionId)) return keepFfmpegAlive(hlsSessionId);
  let alive = true;
  try {
    // Tries our session id first and Plex's transcode key on a 404 — see
    // transcodeControl for why neither can be assumed.
    const res = await transcodeControl("ping", hlsSessionId);
    if (!res.ok) {
      // Loud, because a silently-rejected keep-alive is exactly the failure this
      // call site had for its entire life.
      logEvent("HLS", "server-side keep-alive rejected", {
        session: hlsSessionId.substring(0, 8),
        status: res.status,
      });
      // 404 is Plex saying it has no such session. Anything else (5xx, a blip)
      // is worth retrying — only "gone" means gone.
      if (res.status === 404) alive = false;
    }
  } catch (err) {
    console.error("[HLS] Server-side ping failed for", hlsSessionId.substring(0, 8), err);
  }

  // #4: keep Plex's timeline advancing ourselves when the host has gone silent
  // (e.g. backgrounded tab throttling its ping timer). Without an advancing
  // position Plex stops encoding ahead and the head freezes, stalling everyone.
  // When the host is actively pinging it drives the timeline, so we stay out.
  const host = hostPingInfo.get(hlsSessionId);
  const ratingKey = sessionRatingKeys.get(hlsSessionId);
  if (host && ratingKey && Date.now() - host.at > HOST_SILENT_MS) {
    const duration = await durationFor(ratingKey);
    // Two reasons the host stops pinging, needing opposite timelines:
    //   • backgrounded tab still playing — the position was advancing right up to
    //     the silence, so extrapolate forward at ~1x to keep Plex encoding ahead.
    //   • stalled — the position was already frozen before the silence, so the
    //     client is starved; report state=buffering at the frozen position so Plex
    //     keeps producing the stuck segment instead of racing its head past it.
    const wasStalled = host.at - host.posChangedAt > STALL_NUDGE_MS;
    const estMs = host.timeMs + (Date.now() - host.at);
    const reportMs = wasStalled ? host.timeMs : (duration ? Math.min(estMs, duration) : estMs);
    try {
      await postTimeline(hlsSessionId, ratingKey, reportMs, getSessionClientId(hlsSessionId),
        wasStalled ? "buffering" : "playing");
      if (DEBUG) console.log("[HLS] Server-driven timeline for", hlsSessionId.substring(0, 8),
        "→", (reportMs / 1000).toFixed(0) + "s", wasStalled ? "(host silent, stalled)" : "(host silent)");
    } catch (err) {
      console.error("[HLS] Server-driven timeline failed for", hlsSessionId.substring(0, 8), err);
    }
  }

  return alive;
}

/**
 * Stop transcode sessions created by our app (plex-discord-theater).
 * When ratingKey is provided, only stops sessions for that specific media item
 * to avoid killing unrelated watch parties in other guilds.
 */
/**
 * Sessions a room is currently streaming, which nothing may flush.
 *
 * One item can now have several transcodes running at once — one per audio and
 * subtitle combination someone in the room has chosen — and the stale-transcode
 * flush below stops *every* transcode of an item it recognises as ours. That was
 * safe when a room had exactly one stream and anything else was by definition an
 * orphan. It is now the difference between clearing a leak and killing the
 * stream of everyone watching in another language, so the rooms register their
 * live sessions here and the flush steps over them.
 */
const protectedSessions = new Set<string>();

/** Mark a session as live. Called by the sync layer when a variant starts. */
export function protectSession(sessionId: string): void {
  protectedSessions.add(sessionId);
}

/** Drop the protection when the variant is torn down. */
export function releaseSession(sessionId: string): void {
  protectedSessions.delete(sessionId);
}

async function flushStaleTranscodes(ratingKey?: string, exceptKey?: string): Promise<number> {
  let stopped = 0;

  // 1. Check /status/sessions for active playback sessions (client-visible)
  try {
    const data = await plexJSON<{
      MediaContainer: {
        Metadata?: Array<{
          Player?: { machineIdentifier?: string; product?: string };
          TranscodeSession?: { key?: string };
          Session?: { id?: string };
          key?: string;
        }>;
      };
    }>("/status/sessions");

    const sessions = data.MediaContainer.Metadata || [];
    console.log("[HLS] /status/sessions:", sessions.length);
    for (const s of sessions) {
      const player = s.Player;
      // Match both the base identifier and per-session identifiers (plex-discord-theater-XXXXXXXX)
      const isOurs =
        player?.machineIdentifier?.startsWith("plex-discord-theater") ||
        player?.product === "Plex Discord Theater";
      if (!isOurs) continue;

      // If ratingKey filter provided, only flush sessions for the same media
      if (ratingKey && s.key && !s.key.includes(`/metadata/${ratingKey}`)) {
        continue;
      }

      const key = s.TranscodeSession?.key;
      // Session.id is the identifier we handed Plex when the transcode started;
      // the TranscodeSession key is Plex's own, and what `stop` goes by.
      const sessionKey = s.Session?.id;
      // Live for someone else in the room — a different audio or subtitle
      // track of the same title. See protectedSessions.
      if (sessionKey && protectedSessions.has(sessionKey)) continue;
      if (key) {
        // Never stop the transcode we're currently bringing up.
        if (exceptKey && key.split("/").pop() === exceptKey) continue;
        try {
          if ((await stopOnPlex(key, sessionKey)).ok) stopped++;
        } catch {}
      } else if (sessionKey) {
        // Direct stream session (no TranscodeSession). These can still block new
        // transcodes on the same client identifier.
        if (DEBUG) console.log("[HLS] Stopping direct-stream session:", sessionKey);
        try {
          if ((await plexTranscodeControl("stop", sessionKey)).ok) stopped++;
        } catch {}
      }
    }
  } catch {}

  // 2. Check /transcode/sessions for orphaned transcodes (server-side only).
  //    These are transcode processes that persist after the client disconnects
  //    and don't appear in /status/sessions. Only kill HLS transcodes (our protocol).
  try {
    const data = await plexJSON<{
      MediaContainer: {
        TranscodeSession?: Array<{
          key?: string;
          protocol?: string;
          videoDecision?: string;
        }>;
      };
    }>("/transcode/sessions");

    const transcodes = data.MediaContainer.TranscodeSession || [];
    if (DEBUG) console.log("[HLS] /transcode/sessions count:", transcodes.length);
    for (const t of transcodes) {
      // Only kill HLS transcodes whose Plex key we recognize from a manifest we parsed.
      // Extract UUID from /transcode/sessions/<uuid> path
      const keyUuid = t.key?.split("/").pop();
      if (keyUuid && keyUuid === exceptKey) continue;
      // Never kill a transcode that's still live for someone — only orphans we
      // started and already marked stopped. Protects other concurrent parties.
      if (keyUuid && activeTranscodeKeys.has(keyUuid)) continue;
      if (t.key && t.protocol === "hls" && keyUuid && allKnownPlexKeys.has(keyUuid)) {
        if (DEBUG) console.log("[HLS] Killing orphaned HLS transcode:", t.key);
        let ok = false;
        try {
          ok = (await stopOnPlex(keyUuid, sessionIdForPlexKey(keyUuid))).ok;
          if (ok) stopped++;
        } catch {}
        if (!ok) await terminatePlexSession(keyUuid).catch(() => {});
      }
    }
  } catch {}

  return stopped;
}

// ─── HLS manifest cache (for viewer session sharing) ────────────
/** Cache rewritten master manifests so viewers reusing a host's sessionId
 *  don't trigger a second Plex transcode request. */
const manifestCache = new Map<string, { manifest: string; createdAt: number }>();
/** Dedup concurrent manifest requests — prevents duplicate decision+start calls to Plex */
const manifestInFlight = new Map<string, Promise<string>>();
const MANIFEST_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Prune stale entries every 2 minutes — but keep a manifest as long as its
// transcode is still alive, so a session's manifest outlives the TTL and can be
// reused for its whole life (the transcode is torn down via markTranscodeStopped,
// which clears the manifest). Only genuinely orphaned manifests get swept.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of manifestCache) {
    if (now - entry.createdAt <= MANIFEST_CACHE_TTL_MS) continue;
    if (isFfmpegSession(key)) continue;
    const plexKey = plexTranscodeKeys.get(key);
    if (!plexKey || !activeTranscodeKeys.has(plexKey)) manifestCache.delete(key);
  }
}, 2 * 60 * 1000).unref();

/**
 * The file this item plays when nobody has said otherwise — the first entry of
 * the same list the picker is built from, so the two can't disagree.
 *
 * Reads through the metadata cache, which the detail page has almost always
 * filled by the time anything is played; the cold path costs one Plex lookup on
 * a request that is about to make two more. Falls back to Plex's own first file
 * if the lookup fails, which is the behaviour from before versions existed.
 */
/**
 * The file a track belongs to, by its stream id, or null when no file of the
 * item has any of these. Stream ids belong to one file, so a request that names
 * its tracks names its file too.
 *
 * Only a host that chose a copy on the title's page sends the copy. One that
 * took a stream over — a window popped out of Discord, a viewer promoted —
 * sends the room's tracks and nothing else, so its next stream (a track
 * change, a restart) started on the default copy: Endgame on 28 October went
 * from the 4K copy to the 1080p one with the 4K copy's audio id, and lost its
 * subtitle. 0 names nothing (the default audio, or no subtitle).
 */
async function mediaIndexHolding(ratingKey: string, streamIds: unknown[]): Promise<number | null> {
  const ids = streamIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return null;
  try {
    const meta = await buildMeta(ratingKey);
    const versions = meta?.versions as Array<{
      mediaIndex?: number;
      audioTracks?: Array<{ id: number }>;
      subtitleTracks?: Array<{ id: number }>;
    }> | undefined;
    const holding = versions?.find((v) =>
      [...(v.audioTracks ?? []), ...(v.subtitleTracks ?? [])].some((t) => ids.includes(t.id)));
    return holding?.mediaIndex ?? null;
  } catch {
    return null;
  }
}

/**
 * Which of a title's files a session plays, for Plex's Now Playing
 * (ffmpeg/plex-report.ts). Null when the title has one file, which Plex needs
 * no telling of, or the session is no more.
 */
export async function fileOfSession(ratingKey: string, sessionId: string): Promise<number | null> {
  const mediaIndex = sessionMediaIndex.get(sessionId);
  if (mediaIndex === undefined) return null;
  const meta = await buildMeta(ratingKey);
  return ((meta?.versions as unknown[] | undefined)?.length ?? 0) > 1 ? mediaIndex : null;
}

async function defaultMediaIndex(ratingKey: string): Promise<number> {
  try {
    const meta = await buildMeta(ratingKey);
    const versions = meta?.versions as Array<{ mediaIndex?: number }> | undefined;
    return versions?.[0]?.mediaIndex ?? 0;
  } catch (err) {
    console.warn("[HLS] Couldn't resolve default version for", ratingKey, err);
    return 0;
  }
}

/**
 * Serialises "choose the tracks, then start the transcode" per item.
 *
 * Track selection in Plex is a property of the *item*, not of a session: it is a
 * PUT to /library/parts with allParts=1, and the transcode that follows reads
 * whatever the item is set to at that moment. Two people starting different
 * audio tracks of the same film at the same time would otherwise interleave
 * their PUT and their decision call, and both would get whichever selection
 * happened to land second.
 *
 * Holding a per-item lock across the pair makes each start atomic. Once a
 * transcode is running it has already captured its decision and is unaffected by
 * later changes to the item — which is precisely what allows several tracks of
 * one film to play at once.
 */
const itemStartLocks = new Map<string, Promise<void>>();

function withItemLock<T>(ratingKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = itemStartLocks.get(ratingKey) ?? Promise.resolve();
  // Runs whether the previous holder resolved or threw — a failed start must
  // not wedge the queue for the item.
  const run = prev.then(fn, fn);
  const tail = run.then(() => {}, () => {});
  itemStartLocks.set(ratingKey, tail);
  void tail.then(() => {
    if (itemStartLocks.get(ratingKey) === tail) itemStartLocks.delete(ratingKey);
  });
  return run;
}

/**
 * Point the item at one variant's tracks, immediately before its transcode
 * starts. Only meaningful inside withItemLock.
 *
 * Deliberately does NOT clear the metadata cache, unlike the standalone
 * /streams route. The `selected` flags on a track list describe whichever
 * variant started most recently, which is no longer a useful answer to "what am
 * I listening to" — each client tracks its own choice instead. Clearing the
 * cache here would also mean a metadata refetch per variant start.
 */
async function selectTracksForStart(
  ratingKey: string,
  mediaIndex: number,
  audioStreamID: number | null,
  subtitleStreamID: number | null,
): Promise<void> {
  if (audioStreamID == null && subtitleStreamID == null) return;
  try {
    const meta = await buildMeta(ratingKey);
    const versions = meta?.versions as Array<{ mediaIndex?: number; partId?: number | null }> | undefined;
    const partId =
      versions?.find((v) => v.mediaIndex === mediaIndex)?.partId ??
      (meta?.partId as number | null | undefined) ??
      null;
    if (partId == null) return;
    const params: Record<string, string> = { allParts: "1" };
    if (audioStreamID != null) params.audioStreamID = String(audioStreamID);
    if (subtitleStreamID != null) params.subtitleStreamID = String(subtitleStreamID);
    await plexFetch(`/library/parts/${partId}`, params, undefined, "PUT");
    if (DEBUG) console.log("[HLS] Tracks set for part", partId, params);
  } catch (err) {
    // A failed selection means the transcode comes up on the item's previous
    // tracks, which is wrong but playable. Failing the whole start would be worse.
    console.warn("[HLS] Couldn't set tracks before start:", err);
  }
}

/**
 * Whether a title's metadata is known and doesn't offer this subtitle for this
 * version — one Plex can't read (see isUnreadableSubtitle), named by a player
 * that picked it before it stopped being offered. False when that can't be
 * told: a version the list leaves out, or metadata that didn't load.
 */
async function subtitleNotOffered(ratingKey: string, mediaIndex: number, streamId: number): Promise<boolean> {
  try {
    const meta = await buildMeta(ratingKey);
    if (!meta) return false;
    type Sub = { id: number };
    const versions = meta.versions as Array<{ mediaIndex?: number; subtitleTracks?: Sub[] }> | undefined;
    const tracks = versions
      ? versions.find((v) => v.mediaIndex === mediaIndex)?.subtitleTracks
      : mediaIndex === 0 ? (meta.subtitleTracks as Sub[] | undefined) : undefined;
    return !!tracks && !tracks.some((t) => t.id === streamId);
  } catch {
    return false;
  }
}

/** One subtitle track from a title's metadata, as mapSubtitleTracks made it. */
async function subtitleTrackOf(
  ratingKey: string, mediaIndex: number, streamId: number,
): Promise<{
  id: number; codec?: string | null; external?: boolean; sidecar?: boolean; picture?: boolean; fingerprint: string | null;
} | null> {
  try {
    const meta = await buildMeta(ratingKey);
    type Sub = { id: number; codec?: string | null; external?: boolean; sidecar?: boolean; picture?: boolean };
    const versions = meta?.versions as
      | Array<{ mediaIndex?: number; partId: number | null; fileSize?: number | null; subtitleTracks?: Sub[] }>
      | undefined;
    const version = versions?.find((v) => v.mediaIndex === mediaIndex);
    const tracks = version?.subtitleTracks ?? (meta?.subtitleTracks as Sub[] | undefined) ?? [];
    const track = tracks.find((t) => t.id === streamId);
    return track ? { ...track, fingerprint: version ? subtitleFingerprint(version) : null } : null;
  } catch {
    return null;
  }
}

/**
 * The largest picture to ask Plex for — see transcodeFrame.
 *
 * Through buildMeta, so a start that already knows its version still costs
 * Plex nothing when the title is cached. A version the list doesn't have, or
 * a lookup that fails, gets the old fixed 1920x1080.
 */
/** What a stream start needs to know about the file it plays. */
interface VersionFacts {
  width: number | null;
  height: number | null;
  bitrate: number | null;
  videoCodec: string | null;
  bitDepth: number | null;
  picture: PictureFacts | null;
  partKey: string | null;
  fileSize: number | null;
  /** Its audio tracks as the file has them, for what Plex does with one. */
  audioTracks: SourceAudio[];
}

/** The version a start plays, from buildMeta; null when that can't be had. */
async function versionFacts(ratingKey: string, mediaIndex: number): Promise<VersionFacts | null> {
  try {
    const meta = await buildMeta(ratingKey);
    const versions = meta?.versions as Array<Partial<VersionFacts> & { mediaIndex?: number }> | undefined;
    const v = versions?.find((x) => x.mediaIndex === mediaIndex);
    if (!v) return null;
    return {
      width: v.width ?? null,
      height: v.height ?? null,
      bitrate: v.bitrate ?? null,
      videoCodec: v.videoCodec ?? null,
      bitDepth: v.bitDepth ?? null,
      picture: v.picture ?? null,
      partKey: v.partKey ?? null,
      fileSize: v.fileSize ?? null,
      audioTracks: (v.audioTracks ?? []).map((t) => ({ id: t.id, codec: t.codec ?? null, channels: t.channels ?? null })),
    };
  } catch {
    return null;
  }
}

/** Above 1080p: copied, and re-encoded at its own size, only for a player
 *  that decodes it smoothly (PlayerCaps.uhd); see plan.ts planCopy. */
const aboveHd = (v: VersionFacts | null) => aboveHdSize(v?.width, v?.height);

const mbpsText = (kbps: number) => `${(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)} Mbps`;

/**
 * Why Plex, asked for a copy, re-encoded instead — from what is known about
 * the file and the room, since Plex's answer doesn't say. Its own log does
 * ("video.bitrate limitation applies", "Calculated bandwidth … exceeds"), and
 * the last case here is that one: a file is judged on its peaks, which can be
 * twice its average.
 */
/** Why an open-GOP H.264 film is re-encoded: Plex's copy of one doesn't play. */
const OPEN_GOP = "Open-GOP keyframes";

function refusedCopyReason(version: VersionFacts | null, askedKbps: number, roomHevc: boolean): string {
  const codec = version?.videoCodec?.toLowerCase() ?? null;
  if (codec && codec !== "h264" && codec !== "hevc") {
    return `Unsupported video codec (${codec.toUpperCase()})`;
  }
  if (codec === "hevc" && !roomHevc) return "HEVC: not decoded by this player";
  if (codec === "h264" && (version?.bitDepth ?? 8) > 8) return `${version!.bitDepth}-bit H.264: no browser decoder`;
  // Asked above any peak, the bitrate wasn't it — see COPY_ASK_KBPS.
  if (askedKbps >= COPY_ASK_KBPS) return "Declined by Plex";
  if (version?.bitrate) {
    return `Peaks over ${mbpsText(askedKbps)} (avg ${mbpsText(version.bitrate)})`;
  }
  return `Declined by Plex at ${mbpsText(askedKbps)}`;
}

/**
 * Notes for the player about the stream a master playlist starts, as
 * EXT-X-SESSION-DATA, which hls.js hands over with the playlist: copied or
 * re-encoded, why, and at what bitrate — "Stats for nerds" shows them. In the
 * playlist rather than an API of its own because everyone on the stream loads
 * this same playlist, so a viewer who joined later sees what the driver did.
 * Kept by session for the admin page too (services/stream-notes.ts).
 */
/** What a re-encode sends, for the dashboard: "AV1 · 1860×1044", "HEVC Main 10 · 3840×2160". Null when unknown. */
export function videoOutText(codec: string | undefined, tenBit: boolean, width?: number, height?: number): string | null {
  const names: Record<string, string> = { h264: "H.264", hevc: `HEVC ${tenBit ? "Main 10" : "Main"}`, av1: "AV1", vp9: "VP9" };
  const name = codec ? names[codec.toLowerCase()] : undefined;
  if (!name) return null;
  const bits = tenBit && codec!.toLowerCase() !== "hevc" ? " · 10-bit" : "";
  return `${name}${bits}${width && height ? ` · ${width}×${height}` : ""}`;
}

function streamNotes(sessionId: string, notes: Record<string, string | number | null>): string[] {
  rememberStreamNotes(sessionId, notes);
  return Object.entries(notes)
    .filter(([, v]) => v !== null && v !== "")
    .map(([k, v]) => `#EXT-X-SESSION-DATA:DATA-ID="com.pdt.${k}",VALUE="${String(v).replace(/["\r\n]/g, "'")}"`);
}

// ─── The ffmpeg engine ──────────────────────────────────────────

/** A version's file and streams as plan.ts takes them, from Plex's metadata. */
const ffmpegSources = new LruMap<string, { at: number; source: SourceVersion | null }>(200);
const FFMPEG_SOURCE_TTL_MS = 5 * 60_000;

async function ffmpegSource(ratingKey: string, mediaIndex: number, fresh = false): Promise<SourceVersion | null> {
  const key = `${ratingKey}:${mediaIndex}`;
  const hit = ffmpegSources.get(key);
  if (hit && !fresh && Date.now() - hit.at < FFMPEG_SOURCE_TTL_MS) return hit.source;
  const data = await plexJSON<{ MediaContainer: { Metadata?: PlexMetadataItem[] } }>(`/library/metadata/${ratingKey}`);
  const durationMs = data.MediaContainer.Metadata?.[0]?.duration;
  const media = data.MediaContainer.Metadata?.[0]?.Media?.[mediaIndex] as (PlexMedia & { Part?: Array<PlexPart & { file?: string }> }) | undefined;
  const part = media?.Part?.[0];
  const source: SourceVersion | null = part
    ? {
        container: media?.container ?? null,
        width: media?.width ?? null,
        height: media?.height ?? null,
        partKey: part.key ?? null,
        file: part.file ?? null,
        durationS: durationMs ? durationMs / 1000 : null,
        bitrateKbps: media?.bitrate ?? null,
        fileSize: part.size ?? null,
        partId: part.id ?? null,
        streams: (part.Stream ?? []) as SourceStream[],
      }
    : null;
  ffmpegSources.set(key, { at: Date.now(), source });
  return source;
}

/**
 * Start this session's stream with ffmpeg and return its master playlist: a
 * copy when the file may be copied and ffmpeg can copy it, otherwise a
 * re-encode (plan.ts). Otherwise why it is left to Plex, which Stats for nerds
 * shows: what ffmpeg can't make (Dolby Vision 5 without OpenCL, a text
 * subtitle with no text to draw it from), a file that isn't what Plex last
 * read (its size, its streams: probe.ts), every encode slot taken, or a run
 * that didn't start.
 */
async function startWithFfmpeg(o: {
  sessionId: string;
  ratingKey: string;
  mediaIndex: number;
  offsetS: number;
  audioStreamID: number | null;
  /** What the driver's player decodes beyond H.264 and AAC, and whether its
   *  screen shows HDR (sync.ts mayStart). */
  caps: StartCaps;
  quality: number;
  fileKbps: number | null;
  audioTracks: SourceAudio[];
  /** Whether the file may be copied, and why not. */
  copy: boolean;
  notCopied: string | null;
  /** H.264 whose keyframes aren't IDR frames (keyframes.ts): copied in fMP4. */
  openGop?: boolean;
  /** A re-encode's: target and peak kbps, largest picture, and HEVC allowed. */
  transcodeKbps: number;
  peakKbps: number;
  frame: string;
  hevcEncode: boolean;
  /** What the file's picture is, for Stats for nerds. */
  picture: PictureFacts | null;
  /** The subtitle burned into the picture, if any. */
  burnSubtitleId?: number | null;
  /** The sessions of the streams this one replaces: see startFfmpegRun. */
  replaces?: string[];
}): Promise<{ manifest: string } | { fallback: string }> {
  const session = o.sessionId.substring(0, 8);
  // From the request to ffmpeg running: the Theater Dashboard's "stream setup".
  const setupStarted = Date.now();
  const setUp = (encode: boolean) => adminHooks.processing({ at: Date.now(), kind: "stream setup", hlsSessionId: o.sessionId,
    ratingKey: o.ratingKey, ms: Date.now() - setupStarted, ok: true, detail: { encode, fromS: o.offsetS } });
  const toPlex = (fallback: string, log: string, extra: Record<string, unknown> = {}) => {
    logEvent("FFmpeg", `${log}; left to Plex`, { session, ratingKey: o.ratingKey, ...extra });
    adminHooks.processing({ at: Date.now(), kind: "stream setup", hlsSessionId: o.sessionId, ratingKey: o.ratingKey,
      ms: Date.now() - setupStarted, ok: false, detail: { why: log, fromS: o.offsetS } });
    return { fallback };
  };
  let source: SourceVersion | null = null;
  try {
    source = await ffmpegSource(o.ratingKey, o.mediaIndex);
  } catch (err) {
    return toPlex("couldn't read the title from Plex", "couldn't read the title from Plex", { err: String(err) });
  }
  if (!source) return toPlex("no file for this version", "no file for this version");

  // From the mount when the file is there; otherwise through Plex's own file
  // endpoint, which is a plain read of the file, not a transcode.
  const local = source.file ? localPath(source.file) : null;
  const fromMount = !!local && readable(local);
  let input: string[];
  if (fromMount) {
    // A file replaced since Plex last read it: Plex's streams are the old
    // file's, and its numbers may not be this one's. Plex is asked again
    // first, in case it has read the new one since this was cached.
    let size = sizeOnDisk(local!);
    if (source.fileSize && size !== null && size !== source.fileSize) {
      source = await ffmpegSource(o.ratingKey, o.mediaIndex, true).catch(() => source);
      size = sizeOnDisk(local!);
      if (source?.fileSize && size !== null && size !== source.fileSize) {
        return toPlex("the file on disk isn't the one Plex last read", "the file on disk isn't the one Plex last read", {
          file: local, onDisk: size, plex: source.fileSize,
        });
      }
      if (!source) return toPlex("no file for this version", "no file for this version");
    }
    input = inputArgs({ local: local! });
  } else if (source.partKey) {
    input = inputArgs({ url: `${process.env.PLEX_URL!.replace(/\/$/, "")}${source.partKey}`, token: process.env.PLEX_TOKEN! });
  } else {
    return toPlex("nothing to read the file from", "nothing to read the file from");
  }
  // ffprobe's streams, once per file, asked while the stream is planned.
  const fileKey = `${fromMount ? local : source.partKey}:${source.fileSize ?? "?"}`;
  const probeFresh = !probedAlready(fileKey);
  const probeStarted = Date.now();
  const probed = probeOnce(fileKey, input);
  if (probeFresh) {
    void probed.then((found) => adminHooks.processing({ at: Date.now(), kind: "probe", hlsSessionId: o.sessionId, ratingKey: o.ratingKey,
      ms: Date.now() - probeStarted, ok: !!found, detail: { streams: found?.streams.length ?? 0, from: fromMount ? "file" : "plex" } }));
  }
  const tracksDiffer = async (used: Array<SourceStream | null | undefined>): Promise<string | null> => {
    const found = await probed;
    if (!found) {
      logEvent("FFmpeg", "ffprobe couldn't read the file; its tracks are unchecked", { session, ratingKey: o.ratingKey });
      return null;
    }
    return trackMismatch(used.filter((s): s is SourceStream => !!s), found);
  };
  // Converted sound that stops before the picture: filled with silence to the
  // picture's end (plan.ts audioArgs). Verity, 18 November.
  const padSoundTo = async (audio: (SourceStream & { index: number }) | null, copied: boolean): Promise<number | null> => {
    if (!audio || copied) return null;
    const found = await probed;
    const to = soundPadTo(found, audio.index);
    if (to !== null) {
      const soundEndsS = found?.streams.find((s) => s.index === audio.index)?.durationS ?? null;
      logEvent("FFmpeg", "the sound stops before the picture: read on its own, and silent from there to the end", {
        session, ratingKey: o.ratingKey, soundEndsS: soundEndsS?.toFixed(2), pictureEndsS: to.toFixed(2),
      });
      adminHooks.streamIssue({ at: Date.now(), hlsSessionId: o.sessionId, ratingKey: o.ratingKey, kind: "short sound",
        detail: { ...(soundEndsS !== null ? { soundEndsS: Math.round(soundEndsS * 100) / 100 } : {}), pictureEndsS: Math.round(to * 100) / 100 } });
    }
    return to;
  };

  const durationS = source.durationS ?? null;
  const okFor = (c: PlayerCaps) => ({
    hevcOk: c.hevc, av1Ok: c.av1, opusOk: c.opus, flacOk: c.flac, ac3Ok: c.ac3, eac3Ok: c.eac3, hdrOk: c.hdr,
    tenBitOk: c.tenBit, uhdOk: c.uhd === true, hi10Ok: c.hi10 === true, vp9Ok: c.vp9 === true,
    surroundOk: c.surround !== false,
  });
  const copyAsk = {
    audioStreamId: o.audioStreamID || null, ...okFor(o.caps), sdrPeakNits: hdrOnSdrNits(), audioChannels: audioChannels(),
    openGop: o.openGop === true,
  };
  /** HDR labelled for each screen (hdr-init.ts), for the log and Stats for nerds. */
  const mappedAt = (nits: number | null) => nits !== null ? ` (mapped at ${nits} nits)` : "";
  /** What a screen in HDR is told of the film's HDR, when it is labelled for
   *  each screen: its frames' own SEI goes for the label to count. */
  const filmHdr = (nits: number | null) => nits !== null ? probeHdrMeta(fileKey, input) : Promise.resolve(null);
  const copyPlan = o.copy ? planCopy(source, copyAsk) : null;
  // What only the driver's player kept from being copied — an AV1 or HEVC
  // picture re-encoded, Opus, FLAC, AC3 or EAC3 made AAC, HDR tone-mapped for
  // a screen in SDR: whoever on the stream has it has a copy of their own
  // (sessionWithheld, sync.ts seatOf).
  if (copyPlan) {
    const full = planCopy(source, { ...copyAsk, ...okFor(ALL_CAPS) });
    const got = copyPlan.ok ? copyNeeds(copyPlan) : [];
    const lost = full.ok ? copyNeeds(full).filter((c) => !got.includes(c) && !o.caps[c]) : [];
    if (lost.length) recordWithheld(o.sessionId, [...new Set<PlayerCap>([...sessionWithheld(o.sessionId), ...lost])]);
  }
  let video: {
    codec: "h264" | "hevc" | "av1" | "vp9"; width: number; height: number; audio: SourceStream | null; audioCopy: boolean;
    audioWhy: string | null; audioOut: AudioOut | null; kbps: number | null;
  };
  let key: string;
  let reason: string | null = null;
  /** What the quality level allowed a re-encode, before it was matched to the
   *  file (plan.ts sourceMatchedKbps); null for a copy. */
  let allowedKbps: number | null = null;
  /** The stream's dynamic range, for Stats for nerds. */
  let range: string | null = null;
  /** What made the picture, for Stats for nerds: null for a copy. */
  let encoder: string | null = null;
  /** A re-encode that kept the film's HDR (plan.ts planEncode). */
  let hdrKept = false;
  /** A picture sent in 10 bits (PlayerCaps.tenBit). */
  let tenBit = false;
  /** HDR labelled for each screen (hdr-init.ts). */
  let perScreen = false;
  if (copyPlan?.ok) {
    const differ = await tracksDiffer([copyPlan.video, copyPlan.audio]);
    if (differ) return toPlex(`tracks differ from Plex's: ${differ}`, "the file's tracks aren't Plex's", { why: differ });
    const copy = { ...copyPlan, padSoundToS: await padSoundTo(copyPlan.audio, copyPlan.audioCopy) };
    const started = await startFfmpegRun({
      sessionId: o.sessionId,
      ratingKey: o.ratingKey,
      codec: copyPlan.codec,
      fmp4: copyPlan.fmp4,
      sdrPeakNits: copyPlan.sdrPeakNits,
      hdrMeta: filmHdr(copyPlan.sdrPeakNits),
      targetKbps: o.fileKbps,
      offsetS: o.offsetS,
      args: copyArgs(copy, input, o.offsetS, durationS),
      fromStart: (toS) => copyArgs(copy, input, 0, durationS, undefined, toS),
      replaces: o.replaces,
    });
    if (!started.ok) return toPlex(`ffmpeg didn't start: ${started.why}`, "run didn't start", { why: started.why });
    key = started.key;
    setUp(false);
    video = { ...copyPlan, kbps: o.fileKbps };
    tenBit = copyPlan.tenBit;
    perScreen = copyPlan.sdrPeakNits !== null;
    range = `${o.picture ? o.picture.hdr ?? "SDR" : copyPlan.hdr}${mappedAt(copyPlan.sdrPeakNits)}`;
    logEvent("FFmpeg", "copying", {
      session, ratingKey: o.ratingKey, fromS: o.offsetS, video: copyPlan.codec,
      hdr: copyPlan.sdrPeakNits !== null
        ? `${copyPlan.hdr} labelled for each screen, SDR at ${copyPlan.sdrPeakNits} nits for the browser to map` : copyPlan.hdr,
      bits: copyPlan.tenBit ? 10 : 8,
      audio: audioText(copyPlan),
      segments: copyPlan.fmp4 ? "fMP4" : "MPEG-TS",
      source: fromMount ? "mount" : "plex",
    });
  } else {
    reason = o.notCopied ?? (copyPlan && !copyPlan.ok ? copyPlan.why : "not copied");
    await recheckHardware();
    const busy = ffmpegEncodesRunning(o.sessionId);
    if (busy >= maxEncodes()) {
      return toPlex(`encode slots full (${busy}/${maxEncodes()})`, "every encode slot is taken", { running: busy, max: maxEncodes() });
    }
    const [maxWidth, maxHeight] = o.frame.split("x").map(Number);
    const hardware = ffmpegHardware();
    // A text subtitle, or a picture one beside the film: its file made ready
    // for ffmpeg to draw from (burn-files.ts).
    let burnFiles: Pick<EncodeRequest, "burnFile" | "burnFonts" | "burnFileStartS"> = {};
    const picked = o.burnSubtitleId ? pickBurn(source, o.burnSubtitleId) : null;
    if (picked?.ok && picked.kind !== "picture") {
      const sub = picked.sub;
      const fingerprint = source.partId != null ? `${source.partId}:${source.fileSize ?? "?"}` : null;
      const ready = await prepareBurn(`${sub.id}-${fingerprint ?? "?"}`, {
        sub, kind: picked.kind, film: fromMount ? local : null, input, probed: await probed,
        storedText: () => embeddedSubtitleText(String(sub.id), fingerprint),
        indexText: async () => {
          const read = await fileLines(o.ratingKey, o.mediaIndex, sub.id);
          return read ? read(0, Infinity) : null;
        },
        sidecarBytes: async () => {
          const res = await plexFetch(`/library/streams/${sub.id}`);
          return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
        },
        startOf: async (file) => (await probe(inputArgs({ local: file })))?.startS ?? null,
      });
      if (!ready.ok) {
        // Read out now, for the next start: a seek, or the next viewer.
        if (picked.kind === "text" && !sub.key) {
          void embeddedSubtitle(o.ratingKey, o.mediaIndex, String(sub.id), fingerprint, sub.codec ?? null)
            .catch(() => {});
        }
        return toPlex(ready.why, "can't burn the subtitle in", { why: ready.why, subtitle: sub.id });
      }
      burnFiles = { burnFile: ready.file, burnFonts: ready.fonts, burnFileStartS: ready.fileStartS };
      logEvent("FFmpeg", "subtitle made ready to burn in", {
        session, ratingKey: o.ratingKey, subtitle: sub.id, kind: picked.kind, from: ready.from, fonts: ready.fonts ? "yes" : "no",
      });
    }
    const thisFile = `${source.partId ?? o.ratingKey}:${source.fileSize ?? "?"}`;
    const ask: EncodeRequest = {
      audioStreamId: o.audioStreamID || null, hevcOk: o.hevcEncode && gpuEncodesHevc(), hardware,
      // Not for a stream whose copy was held back: that one is H.264 and AAC,
      // everyone else who can on a copy (sync.ts seatOf).
      av1Ok: AV1_TRANSCODE && o.caps.av1Encode && gpuEncodesAv1() && !refuses(gpuCantMakeAv1, thisFile) && sessionWithheld(o.sessionId).length === 0,
      av1LowPower: lowPowerVaapiAv1(),
      kbps: o.transcodeKbps, peakKbps: o.peakKbps, maxWidth, maxHeight, keepHdr: keepHdrOnReencode(),
      hdrOk: o.caps.hdr, tenBitOk: o.caps.tenBit, sdrPeakNits: hdrOnSdrNits(), tonemapper: tonemapper(), tonemapAlgo: tonemapAlgo(), burn: o.burnSubtitleId ?? null,
      audioChannels: audioChannels(), opusOk: o.caps.opus, surroundOk: o.caps.surround !== false, preset: encodePreset(), lowPower: lowPowerVaapi(),
      gpuDecode: gpuDecodeOn() && !refuses(gpuCantDecode, thisFile) ? undefined : false, ...burnFiles,
    };
    let plan = planEncode(source, ask);
    if (!plan.ok) return toPlex(plan.why, "can't make it", { why: plan.why, notCopied: reason });
    const differ = await tracksDiffer([plan.video, plan.audio, plan.burn?.kind === "picture" ? plan.burn.sub : null]);
    if (differ) return toPlex(`tracks differ from Plex's: ${differ}`, "the file's tracks aren't Plex's", { why: differ });
    // The same track whatever the retry, so the same fill.
    const padSoundToS = await padSoundTo(plan.audio, plan.audioCopy);
    const fromStart = (p: typeof plan) => p.ok ? (toS: number) => encodeArgs({ ...p, padSoundToS }, input, 0, durationS, hwDevice(), toS) : undefined;
    const run = (p: Extract<typeof plan, { ok: true }>, firstTry = false) => startFfmpegRun({
      firstTry, sessionId: o.sessionId, ratingKey: o.ratingKey, codec: p.codec, encode: true,
      // AV1 is made in fragmented MP4, as an AV1 copy is; so is Opus sound.
      fmp4: p.fmp4, sdrPeakNits: p.sdrPeakNits, hdrMeta: filmHdr(p.sdrPeakNits),
      targetKbps: encodeTargetKbps(p), offsetS: o.offsetS,
      args: encodeArgs({ ...p, padSoundToS }, input, o.offsetS, durationS, hwDevice()),
      fromStart: fromStart(p), replaces: o.replaces,
    });
    // What it falls back on, known before it starts: a try with nothing after
    // it that fails is the title's failure, and counted as one (engine fail()).
    const without = (o: Partial<EncodeRequest>) => { const p = planEncode(source, { ...ask, ...o }); return p.ok ? p : null; };
    const onCpu = plan.gpuDecode ? without({ gpuDecode: false }) : null;
    let notAv1 = plan.codec === "av1" ? without({ av1Ok: false }) : null;
    let started = await run(plan, !!(onCpu || notAv1));
    // The GPU decodes the codec but not this file: decoded on the CPU instead.
    if (!started.ok && onCpu) {
      logEvent("FFmpeg", "GPU decode didn't start; decoding on the CPU", { session, ratingKey: o.ratingKey, why: started.why });
      const gaveUp = started.gaveUp;
      plan = onCpu;
      notAv1 = plan.codec === "av1" ? without({ av1Ok: false, gpuDecode: false }) : null;
      started = await run(plan, !!notAv1);
      if (started.ok && gaveUp) keepRefusal(gpuCantDecode, thisFile);
    }
    // The GPU's AV1 encoder wouldn't make this one: H.264 or HEVC, as before.
    if (!started.ok && notAv1) {
      logEvent("FFmpeg", "AV1 encode didn't start; re-encoding without it", { session, ratingKey: o.ratingKey, why: started.why });
      const gaveUp = started.gaveUp;
      plan = notAv1;
      started = await run(plan);
      if (started.ok && gaveUp) keepRefusal(gpuCantMakeAv1, thisFile);
    }
    if (!started.ok) return toPlex(`ffmpeg didn't start: ${started.why}`, "run didn't start", { why: started.why });
    key = started.key;
    setUp(true);
    video = { ...plan, kbps: plan.kbps };
    allowedKbps = plan.askedKbps;
    hdrKept = plan.hdrTrc !== null && plan.sdrPeakNits === null;
    tenBit = plan.tenBit;
    perScreen = plan.sdrPeakNits !== null;
    range = plan.sdrPeakNits !== null ? `HDR10 (kept, mapped at ${plan.sdrPeakNits} nits)`
      : plan.hdrTrc ? `${plan.hdrTrc === "arib-std-b67" ? "HLG" : "HDR10"} (kept)`
      : plan.tonemap ? `SDR (tone-mapped from ${o.picture?.hdr ?? plan.hdr})` : "SDR";
    encoder = `${HARDWARE_NAMES[plan.hardware]} · ${plan.gpuDecode ? "GPU" : "CPU"} decode`;
    // The curve the filter is given, not FFMPEG_TONEMAP's name for it.
    const curve = plan.tonemap && tonemapCurve(plan.tonemap.algo, plan.tonemap.via);
    logEvent("FFmpeg", "re-encoding", {
      session, ratingKey: o.ratingKey, fromS: o.offsetS, why: reason,
      video: `${plan.video.codec} → ${plan.codec}${plan.codec === "hevc" ? plan.tenBit ? " Main10" : " Main" : ""} ${plan.width}x${plan.height} ${plan.kbps}k (peak ${plan.peakKbps}k)`,
      // Below what the quality level allows: matched to the source's own.
      matched: plan.sourceKbps ? `${plan.sourceKbps}k ${plan.video.codec} source; ${plan.askedKbps}k allowed` : "no",
      hdr: plan.sdrPeakNits !== null ? `${plan.hdr} kept, labelled for each screen, SDR at ${plan.sdrPeakNits} nits for the browser to map`
        : plan.hdrTrc ? `${plan.hdr} kept`
        : plan.tonemap && curve ? `${plan.hdr} → SDR, ${curve.algo}${curve.param === undefined ? "" : ` ${curve.param}`} on ${plan.tonemap.via}${plan.tonemap.dovi ? " with its Dolby Vision" : ""}`
        : plan.hdr,
      // Whether the driver's screen showed HDR: one in SDR is sent HDR
      // labelled for its browser to map, or tone-mapped (PlayerCaps.hdr).
      ...(plan.hdr !== "SDR" ? { screen: o.caps.hdr ? "HDR" : "SDR" } : {}),
      on: plan.hardware, preset: plan.preset ?? "default", decode: plan.gpuDecode ? "gpu" : "cpu",
      deinterlace: plan.interlaced, filled: plan.color.fill ?? "none",
      burn: plan.burn
        ? `${plan.burn.sub.codec} #${plan.burn.sub.index ?? "sidecar"}${plan.burn.sub.language ? ` (${plan.burn.sub.language})` : ""}` +
          `${plan.burn.kind === "picture" ? "" : `, ${plan.burn.kind}`}${plan.burn.stretch ? ", stretched" : ""}`
        : "none",
      audio: audioText(plan),
      segments: plan.fmp4 ? "fMP4" : "MPEG-TS",
      source: fromMount ? "mount" : "plex",
    });
  }

  recordSessionVideoCodec(o.sessionId, video.codec);
  recordSessionTenBit(o.sessionId, tenBit);
  recordSessionUhd(o.sessionId, aboveHdSize(video.width, video.height));
  // An HDR copy, or a re-encode that kept HDR: whoever on it has a screen in
  // SDR gets a stream made for it (sync.ts seatOf). Not one labelled for a
  // screen in SDR already: anyone can watch that.
  recordSessionHdr(o.sessionId, copyPlan?.ok && reason === null
    ? hdrPicture(copyPlan.hdr) && copyPlan.sdrPeakNits === null : hdrKept);
  // A re-encode's Opus 7.1 too: whoever on it doesn't decode Opus gets a
  // stream of their own (sync.ts seatOf).
  // And AAC above stereo, copied or made: whoever's player can't decode it
  // (PlayerCaps.surround, Android's) gets Opus or stereo of their own.
  recordSessionAudioNeeds(o.sessionId, copyPlan?.ok && reason === null
    ? copyNeeds(copyPlan).filter((c) => !PICTURE_NEEDS.has(c))
    : [...(video.audioOut?.codec === "opus" ? ["opus" as const] : []), ...(surroundAac(video) ? ["surround" as const] : [])]);
  const decided: AudioDecision | null = video.audio
    ? {
        id: video.audio.id,
        decision: video.audioCopy ? "copy" : "transcode",
        codec: video.audioCopy ? (video.audio.codec ?? "aac").toLowerCase() : video.audioOut?.codec ?? "aac",
        channels: video.audioCopy ? video.audio.channels ?? null : video.audioOut?.channels ?? 2,
        bitrate: video.audioCopy ? null : video.audioOut?.kbps ?? AUDIO_KBPS,
      }
    : null;
  const notes = streamNotes(o.sessionId, {
    engine: "ffmpeg",
    encoder,
    video: reason === null ? "copy" : "transcode",
    reason,
    kbps: video.kbps,
    quality: o.quality || null,
    allowed: reason === null ? null : allowedKbps,
    videoFrom: o.picture?.text ?? null,
    // What a re-encode is sent as: the dashboard read Redline as H.264 on
    // 11 November, its host on AV1 and its viewer on HEVC.
    videoTo: reason === null ? null : videoOutText(video.codec, tenBit, video.width, video.height),
    range,
    perScreen: perScreen ? 1 : null,
    ...audioNotes(decided, o.audioTracks, video.audioWhy),
  });
  const playlist = segProxyUrl(`${TRANSCODE_PREFIX}session/${key}/base/index.m3u8`);
  // One variant, no CODECS: hls.js reads the codecs out of the segments, as it
  // does for Plex's playlists, which don't declare them either.
  const bandwidth = Math.round((video.kbps ?? 8000) * 1000);
  const manifest = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    ...notes,
    `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${video.width}x${video.height}`,
    playlist,
    "",
  ].join("\n");
  manifestCache.set(o.sessionId, { manifest, createdAt: Date.now() });
  return { manifest };
}

/**
 * Files the GPU was tried on and couldn't decode, or make AV1 of, where another
 * way worked: each start of one waited for the same attempt to fail first.
 * Tried again after an hour — a GPU that was busy or out of memory gave up as
 * well — and forgotten with its settings, and with the server.
 */
const GPU_REFUSAL_MS = 60 * 60_000;
const gpuCantDecode = new Map<string, number>();
const gpuCantMakeAv1 = new Map<string, number>();
onSettings(["FFMPEG_HWACCEL", "FFMPEG_HWACCEL_DEVICE"], () => { gpuCantDecode.clear(); gpuCantMakeAv1.clear(); });
const refuses = (of: Map<string, number>, file: string) => Date.now() - (of.get(file) ?? 0) < GPU_REFUSAL_MS;
function keepRefusal(of: Map<string, number>, file: string): void {
  of.delete(file);
  of.set(file, Date.now());
  if (of.size > 2_000) of.delete(of.keys().next().value!);
}

/** A plan's sound, for the log. */
function audioText(plan: { audio: SourceStream | null; audioCopy: boolean; audioOut: AudioOut | null }): string {
  if (!plan.audio) return "none";
  const from = `${plan.audio.codec} ${plan.audio.channels ?? "?"}ch`;
  return plan.audioCopy ? `${from} copied`
    : `${from} → ${plan.audioOut?.codec ?? "aac"} ${plan.audioOut?.channels ?? 2}ch ${plan.audioOut?.kbps ?? AUDIO_KBPS}k`;
}

// ─── HLS streaming ──────────────────────────────────────────────

/**
 * GET /api/plex/hls/:ratingKey/:sessionId/master.m3u8
 * Start a Plex HLS transcode session and return rewritten manifest.
 * The client generates the sessionId (UUID) and passes it in the URL.
 */
/** Whether a transcode may be started — mayStartTranscode, unless a test says otherwise. */
let startAllowed: typeof mayStartTranscode = mayStartTranscode;
/** For the tests about something else than who may start one: starts without a room. */
export function allowStartsWithoutRoom(): void {
  startAllowed = () => true;
}
/** The streams a new one of its driver's replaces — streamsDrivenBy, unless a test says otherwise. */
let replacedStreams: typeof streamsDrivenBy = streamsDrivenBy;
/** For the tests, which have no room: which streams a new one replaces. */
export function replaceStreamsForTests(streams: typeof streamsDrivenBy): void {
  replacedStreams = streams;
}
type StartCaps = PlayerCaps & { av1Encode: boolean };
/** What a start may use beyond H.264 and AAC — mayStart, unless a test says otherwise. */
let startCaps = (userId: string | null, ratingKey: string): StartCaps => userId !== null ? mayStart(userId, ratingKey)
  : { ...NO_CAPS, av1Encode: false };
/** For the tests, which have no room: what the player starting a stream decodes. */
export function capsForTests(caps: StartCaps): void {
  startCaps = () => ({ ...caps });
}

router.get(
  "/hls/:ratingKey/:sessionId/master.m3u8",
  async (req: Request, res: Response) => {
    const ratingKey = req.params.ratingKey as string;
    const sessionId = req.params.sessionId as string;
    const userId = sessionUserId(req);

    if (!NUMERIC_RE.test(ratingKey)) {
      res.status(400).json({ error: "Invalid rating key" });
      return;
    }
    if (!UUID_RE.test(sessionId)) {
      res.status(400).json({ error: "Invalid session ID" });
      return;
    }
    // Only for somebody in a room, and only for what it plays — see
    // mayStartTranscode. Before anything here asks Plex for anything. A player
    // refused while its connection to the room is being made again is told as
    // for any failed load, and asks again.
    if (!startAllowed(userId, ratingKey, sessionId)) {
      logEvent("HLS", "refused a stream for somebody not playing it in a room", {
        user: userId ?? "none",
        ratingKey,
        session: sessionId.substring(0, 8),
      });
      res.status(403).json({ error: "Not playing this in a room" });
      return;
    }

    // A stream carrying on from another, numbered on from its segments: see
    // sessionSequences. Its master, and so its playlist, says so to everybody.
    sessionAskedAt.set(sessionId, Date.now());
    const askedSeq = sequenceOf(req.query.seq);
    if (askedSeq) sessionSequences.set(sessionId, askedSeq);
    const seq = askedSeq ?? sessionSequences.get(sessionId) ?? null;
    if (seq) res.locals.pdtSeq = seq;

    // Optional offset (seconds) — a real seek/restart. Parsed up front because a
    // request WITH an offset must start a fresh transcode at that position, while
    // one WITHOUT should reuse the session's existing transcode if it's alive.
    // Down to the second, never up: the player goes on from exactly where it
    // asked, inside the stream, and a stream begun after that point skips the
    // difference. On 29 October an audio switch at 674.60 was re-encoded from
    // 675, and everybody went on from 674.98.
    const offsetSec = Math.floor(parseFloat(req.query.offset as string));
    let offset = Number.isFinite(offsetSec) && offsetSec > 0 ? String(offsetSec) : undefined;
    // Only its driver starts a running stream over somewhere else: everybody
    // on it is given its id, and any of them could have ended it for the rest.
    const drivenBy = offset ? sessionHostUserId(sessionId) : null;
    if (drivenBy && drivenBy !== userId && (plexTranscodeKeys.has(sessionId) || isFfmpegSession(sessionId))) {
      logEvent("HLS", "a place asked for by somebody not driving the stream, which goes on as it is", { session: sessionId.substring(0, 8), ratingKey, user: userId ?? "none" });
      offset = undefined;
    }

    // Which of the item's files to play, in order of who knows best: the client
    // that chose it (the host's detail page, on its first request), then this
    // session's remembered answer, then the file the requested tracks belong
    // to, then the item's own default.
    //
    // That last fallback is not a formality. Every route into playback except
    // the detail page — the queue, auto-advance to the next episode, a viewer
    // following the room — sends nothing, and Plex's own index 0 is the *4K*
    // copy on exactly the titles this feature exists for. Defaulting to 0 there
    // would send the 4K file, and its cost, to a room nobody picked it for.
    const requestedMedia = Number(req.query.mediaIndex);
    const mediaIndex = Number.isInteger(requestedMedia) && requestedMedia >= 0
      ? requestedMedia
      : sessionMediaIndex.get(sessionId)
        ?? (await mediaIndexHolding(ratingKey, [req.query.audioStreamID, req.query.subtitleStreamID]))
        ?? (await defaultMediaIndex(ratingKey));
    sessionMediaIndex.set(sessionId, mediaIndex);

    // Reuse the running transcode for this session rather than starting a new one.
    // A viewer joining, a reconnect, a promoted host, or a re-focus all re-request
    // this manifest; keying reuse on "is the transcode still alive" (not a 10-min
    // manifest TTL) keeps ONE transcode per session for its whole life instead of
    // orphaning the live one — which killed everyone's stream. A request with an
    // offset is a deliberate seek/restart and falls through to a fresh transcode.
    const cached = manifestCache.get(sessionId);
    const livePlexKey = plexTranscodeKeys.get(sessionId);
    if (cached && !offset && ((livePlexKey && activeTranscodeKeys.has(livePlexKey)) || isFfmpegSession(sessionId))) {
      if (DEBUG) console.log("[HLS] Reusing live transcode for session:", sessionId.substring(0, 8),
        livePlexKey ? `plexKey: ${livePlexKey.substring(0, 8)}` : "(ffmpeg)");
      await sendPlaylist(req, res, cached.manifest);
      return;
    }

    // No place asked for, and nothing running for it: a room's stream starts
    // again where the room is, never at the top. A player taking up a room's
    // stream asks with no place, expecting it running; on 18 October the one
    // jordan came back to had stopped seconds before, started again at 0:00
    // an hour and 48 minutes behind the room, and the player chased the room
    // through it a stretch at a time until it stuck.
    if (!offset) {
      const roomAt = roomPositionForSession(sessionId, ratingKey);
      if (roomAt !== null && roomAt >= 1) {
        offset = String(Math.round(roomAt));
        logEvent("HLS", "a room's stream asked for with no place isn't running: starting it where the room is", {
          session: sessionId.substring(0, 8), ratingKey, atS: offset,
        });
      }
    }

    // Dedup concurrent manifest requests — if another request is already doing
    // the decision+start round-trip for this session, wait for it instead of
    // sending duplicate calls that race on Plex's per-client state
    const inFlight = manifestInFlight.get(sessionId);
    if (inFlight) {
      try {
        const manifest = await inFlight;
        await sendPlaylist(req, res, manifest);
      } catch (err) {
        res.status(502).json({ error: "Failed to start HLS session" });
      }
      return;
    }

    // "burn" when the stream is to have a subtitle burned into its picture,
    // otherwise "none". A subtitle the player draws itself is never asked for
    // here — the player decides which kind it has, and a stream carries only
    // the burned kind, so that everyone drawing their own can share it.
    const requestedSubtitleMode = req.query.subtitles === "burn" ? "burn" : "none";
    // The viewer's own ceiling on this stream — see QUALITY_LEVELS_KBPS
    // (services/media-versions.ts).
    const quality = qualityKbps(req.query.quality);

    // The tracks this session wants. Present once a room can hold more than one
    // combination at a time: the caller owns a variant and names the audio and
    // subtitle streams it is for, and the pair is applied to the item under a
    // lock immediately before the decision call — see selectTracksForStart.
    // Absent from an older client, which then gets whatever the item is already
    // set to, exactly as before.
    const trackNum = (v: unknown): number | null => {
      const n = Number(v);
      return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const audioStreamID = trackNum(req.query.audioStreamID);
    const subtitleStreamID = trackNum(req.query.subtitleStreamID);

    console.log("[HLS] Master manifest requested for ratingKey:", ratingKey, "session:", sessionId.substring(0, 8), offset ? `offset:${offset}s` : "");
    sessionsStarted.add(sessionId);

    // Core manifest fetch logic — wrapped in a promise for in-flight deduplication
    const fetchManifest = async (
      subtitleMode: "burn" | "none",
      { videoResolution, hevc, copy, copyKbps, transcodeKbps, peakKbps, notCopied, refused, quality, fileKbps, audioTracks, picture, fallback, allowedKbps, tenBitFile }: {
        videoResolution: string;
        /** Which way HEVC is offered: as what Plex encodes to, as something it
         *  may copy, or not at all. */
        hevc: "encode" | "copy" | false;
        /** Whether Plex may copy the video rather than re-encode it. */
        copy: boolean;
        /** The bitrate a copy is asked for at, and a re-encode is made at and
         *  allowed to peak to. */
        copyKbps: number;
        transcodeKbps: number;
        peakKbps: number;
        /** Why it isn't even asked for as a copy, when it isn't. */
        notCopied: string | null;
        /** The file's picture is above 8 bits. */
        tenBitFile: boolean;
        /** Why Plex declined, if it does — see refusedCopyReason. */
        refused: (askedKbps: number) => string;
        /** The viewer's ceiling, kbps, or 0. */
        quality: number;
        /** The file's own bitrate, which is a copy's, when Plex knows it. */
        fileKbps: number | null;
        /** The file's audio tracks, for what Plex does with the one playing. */
        audioTracks: SourceAudio[];
        /** What the file's picture is, for Stats for nerds. */
        picture: PictureFacts | null;
        /** Why the ffmpeg engine left this stream to Plex, when it did. */
        fallback?: string | null;
        /** What the viewer's ceiling (or the server's rate) allowed a
         *  re-encode, before it was matched to the file (plexReencodeKbps). */
        allowedKbps?: number | null;
      },
    ): Promise<string> => {
      const params: Record<string, string> = {
        hasMDE: "1",
        path: `/library/metadata/${ratingKey}`,
        mediaIndex: String(mediaIndex),
        partIndex: "0",
        protocol: "hls",
        fastSeek: "1",
        directPlay: "0",
        // Copying the video was switched off in July after copied streams
        // wedged at a fixed point mid-episode. The segments were never the
        // problem; Plex's playlist for them is (services/direct-stream.ts), and a
        // copied stream is now played through one built from the segments
        // instead. With DIRECT_STREAM=0 every title is re-encoded, as then.
        directStream: copy ? "1" : "0",
        directStreamAudio: "1",
        videoResolution,
        // A stream that may be copied asks at the copy limit, since Plex
        // re-encodes anything over the bitrate it is asked for. If Plex then
        // re-encodes it anyway, it is asked again at the transcode bitrate
        // below, so a re-encode never comes out at the copy limit.
        videoBitrate: String(copy ? copyKbps : transcodeKbps),
        peakBitrate: String(copy ? Math.max(peakKbps, copyKbps) : peakKbps),
        videoQuality: "99",
        autoAdjustQuality: "0",
        location: "lan",
        mediaBufferSize: "102400",
        // Shorter segments transcode faster individually, so Plex can start
        // delivering them sooner on cold start. At 3s segments, Plex only needs
        // to transcode ~3s of video before the first segment is ready (vs ~6s
        // with the default). Trade-off: more HTTP requests, but each is smaller.
        secondsPerSegment: "3",
        subtitles: subtitleMode,
      };
      if (offset) params.offset = offset;

      // HEVC comes first when Plex should encode to it, after H.264 when it is
      // only there to be copied. Either way Plex's own HEVC limits are swapped
      // for one allowing 10-bit: its Chrome profile caps HEVC at 8-bit, which
      // turned away the copy of every 10-bit file — most of the HEVC there is.
      function profileExtra(offer: "encode" | "copy" | false): string {
        return [
          "add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts" +
            `&videoCodec=${offer === "encode" ? "hevc,h264" : offer === "copy" ? "h264,hevc" : "h264"}` +
            "&audioCodec=aac&replace=true)",
          ...(offer
            ? ["add-limitation(scope=videoCodec&scopeName=hevc&type=upperBound&name=video.bitDepth&value=10&replace=true)"]
            : []),
        ].join("+");
      }

      // Use a single stable client identifier so Plex counts us as one player.
      // Per-session IDs caused Plex to count each session as a separate stream,
      // hitting the "remote streams per user" limit after 2 sessions.
      // The decision + timeline stopped flow properly clears per-client state between sessions.
      const hlsHeaders = {
        "X-Plex-Session-Identifier": sessionId,
        /**
         * What we can play, in Plex's profile language: HLS in MPEG-TS, H.264
         * (and HEVC when the room can decode it — see HEVC_TRANSCODE), AAC
         * audio. Plex may encode to any codec listed, not only the first: with
         * "h264,hevc" offered for a copy it encoded HEVC — see profileExtra.
         *
         * `replace=true` is what makes Plex read any of it. Without it this
         * target is added *behind* the HLS target Plex's own Chrome profile
         * already has, and Plex takes the first match — so neither our codecs
         * nor our audio were ever used. Every TrueHD, DTS or AC3 film came out
         * as stereo mp3 (Deadpool, TrueHD 7.1: mp3 2.0), including after an
         * extra add-transcode-target-audio-codec meant to fix exactly that, and
         * offering HEVC changed nothing. scripts/diagnose-direct-stream.mjs puts
         * each wording to a real server; this is the one that took.
         *
         * Audio that is already AAC is still copied untouched — see
         * directStreamAudio.
         */
        "X-Plex-Client-Profile-Extra": profileExtra(hevc),
        "X-Plex-Client-Identifier": OUR_CLIENT_ID,
        "X-Plex-Product": "Plex Discord Theater",
        "X-Plex-Platform": "Chrome",
        "X-Plex-Device": "Browser",
      };

      // Call the decision endpoint first to prime Plex's per-client session state.
      // Without this, Plex can reject start.m3u8 with 400 if it has stale per-client
      // state from a previous session (even though the transcode itself was stopped).
      const decisionPath = "/video/:/transcode/universal/decision";
      // Whatever an earlier start of this session was, this one is decided anew.
      sessionVideoCodec.delete(sessionId);
      sessionAudioNeeds.delete(sessionId);
      hdrSessions.delete(sessionId);
      tenBitSessions.delete(sessionId);
      uhdSessions.delete(sessionId);
      // Whether Plex is copying the video, which decides who serves it. A
      // decision that can't be read counts as copying when copying was allowed:
      // the measured playlist plays a re-encoded stream just as well, while
      // Plex's own playlist for a copied one is the thing that breaks.
      let videoCopied = false;
      // And what it does with the audio — see services/stream-audio.ts.
      let audioDecided: AudioDecision | null = null;
      const decide = async (): Promise<void> => {
        videoCopied = false;
        audioDecided = null;
        try {
          const decisionRes = await plexFetch(decisionPath, { ...params, transcodeSessionId: sessionId }, hlsHeaders);
          // Log the decision body — contains generalDecisionCode that tells us
          // whether Plex will direct play (1000), transcode (1001), or error (2xxx/4xxx)
          try {
            const decBody = await decisionRes.json() as Record<string, unknown>;
            const mc = decBody.MediaContainer as Record<string, unknown> | undefined;
            // What Plex settled on. Worth a place on this line because it is the
            // only cheap way to see whether the client profile above was
            // understood: the alternative is digging a codec out of the
            // transcoder statistics XML after the fact, which is where the mp3
            // audio hid for as long as it did.
            const media = (
              (mc?.Metadata as Array<Record<string, unknown>> | undefined)?.[0]
                ?.Media as Array<Record<string, unknown>> | undefined
            )?.[0];
            // The stream's own entry is the more specific of the two; the
            // media-level field is the fallback.
            const videoStream = (
              (media?.Part as Array<Record<string, unknown>> | undefined)?.[0]
                ?.Stream as Array<Record<string, unknown>> | undefined
            )?.find((st) => st.streamType === 1);
            const videoCodec = videoStream?.codec ?? media?.videoCodec;
            const audioStream = (
              (media?.Part as Array<Record<string, unknown>> | undefined)?.[0]
                ?.Stream as Array<Record<string, unknown>> | undefined
            )?.find((st) => st.streamType === 2);
            if (audioStream) {
              const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);
              audioDecided = {
                id: num(audioStream.id),
                decision: typeof audioStream.decision === "string" ? audioStream.decision : null,
                codec: typeof audioStream.codec === "string" ? audioStream.codec : null,
                channels: num(audioStream.channels),
                bitrate: num(audioStream.bitrate),
              };
            }
            if (typeof videoCodec === "string" && videoCodec) {
              recordSessionVideoCodec(sessionId, videoCodec);
            }
            console.log("[HLS] Decision:", decisionRes.status,
              "code:", mc?.generalDecisionCode, mc?.generalDecisionText,
              "→", videoCodec ?? "?", "+", media?.audioCodec ?? "?",
              "| frame", videoResolution, hevc ? `| HEVC offered (${hevc})` : "",
              `| ${params.videoBitrate} kbps`,
              copy ? `| video ${videoStream?.decision ?? "?"}` : "");
            if (copy && (videoStream?.decision === "copy" || videoStream?.decision === undefined)) {
              videoCopied = true;
            }
          } catch {
            console.log("[HLS] Decision:", decisionRes.status, "(no body)");
            if (copy) videoCopied = true;
          }
          if (!decisionRes.ok) {
            console.error("[HLS] Decision returned non-OK status:", decisionRes.status,
              "— transcode start may fail");
          }
        } catch (err) {
          console.log("[HLS] Decision failed (non-fatal):", err);
          if (copy) videoCopied = true;
        }
      };
      await decide();
      // Asked for a copy and re-encoded anyway (a codec the room can't play, a
      // file whose peaks are over the limit): ask again as the re-encode it is
      // going to be — at the transcode bitrate, so it is the size it would have
      // been without Direct Stream, and without HEVC unless HEVC_TRANSCODE says
      // to encode to it. Offered for copying, Plex took HEVC as what to encode
      // to as well, whatever HEVC_TRANSCODE said.
      const askedKbps = Number(params.videoBitrate);
      if (copy && !videoCopied && (copyKbps > transcodeKbps || hevc === "copy")) {
        params.videoBitrate = String(transcodeKbps);
        params.peakBitrate = String(peakKbps);
        if (hevc === "copy") hlsHeaders["X-Plex-Client-Profile-Extra"] = profileExtra(false);
        sessionVideoCodec.delete(sessionId);
        await decide();
      }
      // No readable answer: assume the worst of what was offered.
      if (!sessionVideoCodec.has(sessionId)) {
        recordSessionVideoCodec(sessionId, hevc ? "unknown" : "h264");
      }
      // Plex's copy of an HDR picture is HDR; its re-encodes are tone-mapped.
      recordSessionHdr(sessionId, videoCopied && hdrShown(picture));
      // Its copy of a 10-bit picture is 10 bits, and so is its re-encode to
      // HEVC; to H.264 it is 8. Whoever chose 8 bits is moved off it.
      recordSessionTenBit(sessionId, tenBitFile && (videoCopied || isHevcSession(sessionId)));

      // Pass session as both a query param and header (matching plex-mpv-shim behavior)
      const startParams = { ...params, transcodeSessionId: sessionId };
      const hlsPath = "/video/:/transcode/universal/start.m3u8";
      let plexRes = await plexFetch(hlsPath, startParams, hlsHeaders);

      // On 400, flush stale transcodes and retry with increasing delays.
      // Plex can take several seconds to fully release resources after a transcode is killed.
      // Don't stop the current session — it was never started, so stopping it sends a ghost
      // request with our UUID that pollutes Plex's per-client state.
      if (plexRes.status === 400) {
        console.log("[HLS] Start returned 400, flushing stale transcodes...");
        let flushed = await flushStaleTranscodes(ratingKey);
        console.log("[HLS] Flushed", flushed, "stale transcode(s)");

        for (let attempt = 1; attempt <= 3 && plexRes.status === 400; attempt++) {
          const delay = flushed > 0 ? 3000 + attempt * 1500 : 2000 * attempt;
          console.log("[HLS] Retry", attempt, "in", delay, "ms");
          await new Promise((r) => setTimeout(r, delay));
          if (attempt === 2 && plexRes.status === 400) {
            const reflushed = await flushStaleTranscodes(ratingKey);
            if (reflushed > 0) {
              flushed += reflushed;
              console.log("[HLS] Re-flushed", reflushed, "more transcode(s)");
              await new Promise((r) => setTimeout(r, 3000));
            }
          }
          // Re-prime decision before retry
          try {
            const retryDecision = await plexFetch(decisionPath, { ...params, transcodeSessionId: sessionId }, hlsHeaders);
            console.log("[HLS] Retry decision:", retryDecision.status);
          } catch {}
          plexRes = await plexFetch(hlsPath, startParams, hlsHeaders);
          console.log("[HLS] Retry", attempt, "result:", plexRes.status);
        }
      }

      if (!plexRes.ok) {
        const text = await plexRes.text();
        console.error("HLS start error:", plexRes.status, text.substring(0, 200));
        throw new Error(`Plex returned ${plexRes.status}`);
      }

      const m3u8 = await plexRes.text();

      // Extract Plex's internal transcode key from the manifest URLs
      // (e.g. "session/ce1be0e5-.../base/index.m3u8" → "ce1be0e5-...")
      const plexKeyMatch = m3u8.match(PLEX_SESSION_KEY_RE);
      if (plexKeyMatch) {
        // Started again under the same session: the one before is over, and
        // was left counted as running, to be neither stopped nor reaped.
        const before = plexTranscodeKeys.get(sessionId);
        if (before && before !== plexKeyMatch[1]) {
          activeTranscodeKeys.delete(before);
          transcodeHead.delete(before);
          transcodeControlKey.delete(sessionId);
          void stopTranscodeKey(before).catch(() => {});
        }
        plexTranscodeKeys.set(sessionId, plexKeyMatch[1]);
        sessionRatingKeys.set(sessionId, ratingKey);
        activeTranscodeKeys.add(plexKeyMatch[1]);
        allKnownPlexKeys.set(plexKeyMatch[1], Date.now());
        console.log("[HLS] Plex transcode key:", plexKeyMatch[1].substring(0, 8),
          "for session:", sessionId.substring(0, 8),
          // DIAGNOSTIC (DEBUG only): active transcode count — climbing over a
          // session means old ones aren't being reaped (the terminate-403 /
          // stale-flush problem), which is what eventually overloads Plex.
          DEBUG ? `— active transcodes: ${activeTranscodeKeys.size}` : "");

        // Start pre-fetching segments to absorb Plex's HTTP throttle. After a
        // seek the transcode begins at `offset`, so start there (segments are
        // secondsPerSegment=3s each) — the prefetcher now bounds itself to a
        // window ahead of the head and retries near-head 404s, so it tracks the
        // head instead of racing past it and starving the seek target.
        //
        // A copied stream is measured and served by the Direct Stream tracker
        // instead, which fetches strictly in order: this prefetcher's 3s
        // arithmetic and parallel fetches would ask Plex for segments out of
        // order, and Plex answers that by renumbering the stream.
        if (videoCopied) {
          startDirectStream(sessionId, plexKeyMatch[1], ratingKey, offset ? parseInt(offset, 10) : 0, fileKbps);
        } else {
          const startSeg = offset ? Math.floor(parseInt(offset, 10) / 3) : 0;
          startPrefetch(sessionId, plexKeyMatch[1], startSeg);
        }
      } else {
        console.error("[HLS] FATAL: Could not extract Plex transcode key from manifest for session:",
          sessionId.substring(0, 8), "— aborting session to prevent phantom state");
        try {
          await plexTranscodeControl("stop", sessionId);
        } catch {}
        await notifyPlexStopped(ratingKey, sessionId);
        throw new Error("Could not extract Plex transcode key from manifest");
      }

      // Send initial timeline "playing" at position 0 so Plex unthrottles delivery.
      // Without this, Plex throttles segment HTTP delivery to ~1x because it has no
      // playback position context. Subsequent pings update the position.
      postTimeline(sessionId, ratingKey, offset ? parseFloat(offset) * 1000 : 0, OUR_CLIENT_ID)
        .catch(() => {}); // fire-and-forget

      const reason = videoCopied ? null : notCopied ?? (copy ? refused(askedKbps) : null);
      if (reason && copy) {
        logEvent("DirectStream", "Plex re-encoded a title it was asked to copy", {
          ratingKey, session: sessionId.substring(0, 8), askedKbps, why: reason,
        });
      }
      const notes = streamNotes(sessionId, {
        fallback: fallback ?? null,
        video: videoCopied ? "copy" : "transcode",
        reason,
        // Roughly what each viewer pulls: the file's own rate for a copy.
        kbps: videoCopied ? fileKbps : Number(params.videoBitrate),
        quality: quality || null,
        // A re-encode under what was allowed was matched to the file, and a
        // higher ceiling makes it again as it is (client lib/quality).
        allowed: videoCopied ? null : allowedKbps ?? null,
        // The file's picture, and the stream's range: a copy's is the file's,
        // and Plex re-encodes to SDR, tone-mapping an HDR file.
        videoFrom: picture?.text ?? null,
        videoTo: videoCopied ? null : videoOutText(sessionVideoCodec.get(sessionId), false),
        range: videoCopied ? picture ? picture.hdr ?? "SDR" : null
          : picture?.hdr ? `SDR (tone-mapped from ${picture.hdr})` : picture ? "SDR" : null,
        ...audioNotes(audioDecided, audioTracks),
      });
      // With nobody's token: it is kept for everyone on the stream, and handed
      // to them as it is. Each one's own goes on as it is sent (sendPlaylist).
      const rewritten = rewriteManifestUrls(m3u8)
        .replace(/^#EXTM3U[^\n]*\n/, (head) => `${head}${notes.map((n) => `${n}\n`).join("")}`);
      // Cache for viewer session sharing
      manifestCache.set(sessionId, { manifest: rewritten, createdAt: Date.now() });
      return rewritten;
    };

    // Store promise in in-flight map so concurrent requests wait on it.
    // The item lock wraps the pair below it: the track selection this variant
    // needs, and the decision + start that captures it.
    stoppedWhileStarting.delete(sessionId);
    const promise = withItemLock(ratingKey, async () => {
      // Never a subtitle Plex can't read: the film plays without it rather than
      // not at all — see isUnreadableSubtitle.
      let subtitleId = subtitleStreamID;
      let subtitleMode: "burn" | "none" = requestedSubtitleMode;
      if (subtitleId && await subtitleNotOffered(ratingKey, mediaIndex, subtitleId)) {
        logEvent("HLS", "leaving out a subtitle Plex can't read", {
          ratingKey, session: sessionId.substring(0, 8), subtitle: subtitleId,
        });
        subtitleId = 0;
        subtitleMode = "none";
      }
      // Decided per start, so a room that has gained someone who can't decode
      // HEVC gets H.264 from its next transcode on — and likewise AV1, Opus
      // and FLAC, which only the ffmpeg engine copies.
      const caps = startCaps(userId, ratingKey);
      const roomHevc = caps.hevc;
      const version = await versionFacts(ratingKey, mediaIndex);
      const kbps = version?.bitrate ?? null;
      // A viewer's ceiling is what a re-encode of their stream is made at,
      // within what this server would send anyone: its copy limit.
      const ceilingKbps = Math.max(VIDEO_BITRATE_KBPS, COPY_LIMIT_KBPS);
      const transcodeKbps = quality ? Math.min(ceilingKbps, quality) : VIDEO_BITRATE_KBPS;
      // A copy is judged here on the file's average, against the limit and
      // the viewer's ceiling, and Plex asked at what no peak reaches — see
      // COPY_ASK_KBPS. A file whose bitrate Plex doesn't know can't be judged
      // here, and is left to Plex at the limit, as before.
      const copyKbps = kbps !== null
        ? COPY_ASK_KBPS
        : quality ? Math.min(ceilingKbps, quality) : ceilingKbps;
      const peakKbps = Math.max(
        transcodeKbps,
        Math.round(transcodeKbps * VIDEO_PEAK_BITRATE_KBPS / VIDEO_BITRATE_KBPS),
      );
      // Copied unless something rules it out before Plex is even asked — and
      // what does is the reason the player shows.
      let notCopied: string | null = null;
      if (!DIRECT_STREAM) notCopied = "Direct Stream disabled";
      else if (aboveHd(version) && !caps.uhd) {
        // 4K is sent as it is to a player that decodes it smoothly; this one
        // gets 1080p (PlayerCaps.uhd).
        notCopied = (version?.width ?? 0) >= UHD_MIN_WIDTH
          ? "4K: this player can't decode it smoothly" : "Above 1080p: this player can't decode it smoothly";
      } else if (subtitleMode === "burn") {
        // Picture subtitles (PGS, VobSub) can only be burned in. A text one is
        // burned in when it couldn't be drawn — Plex failed to read it out.
        const burned = subtitleId ? await subtitleTrackOf(ratingKey, mediaIndex, subtitleId) : null;
        notCopied = burned?.picture
          ? `Subtitle burn-in (${pictureKindOf(burned.codec)})`
          : burned?.external
            ? "Subtitle burn-in (text unreadable)"
            : "Subtitle burn-in (image-based)";
      }
      else if (quality && kbps !== null && kbps > quality) {
        notCopied = `${mbpsText(kbps)} over ${mbpsText(quality)} quality cap`;
      } else if (kbps !== null && kbps > COPY_LIMIT_KBPS) {
        notCopied = `${mbpsText(kbps)} over ${mbpsText(COPY_LIMIT_KBPS)} server cap`;
        logEvent("DirectStream", "re-encoding a file whose average is above DIRECT_STREAM_MAX_KBPS", {
          ratingKey, session: sessionId.substring(0, 8), kbps, capKbps: COPY_LIMIT_KBPS,
        });
      } else if (directStreamRefused(ratingKey)) notCopied = "Direct Stream failed earlier";
      // An open-GOP Blu-ray (services/keyframes.ts): the ffmpeg engine copies
      // it in fMP4, whose index marks every keyframe as a place to start and
      // cut, as Plex's MPEG-TS didn't (8 October). Plex's engine re-encodes it.
      const openGop = notCopied === null && version?.videoCodec?.toLowerCase() === "h264" && !!version.partKey &&
        (await fileKeyframes(version.partKey, version.fileSize, await mountedFile(ratingKey, mediaIndex))) === "not-idr";
      if (openGop && !ffmpegEngineOn()) notCopied = OPEN_GOP;
      let copy = notCopied === null;
      recordHevcWithheld(sessionId, copy && !roomHevc && version?.videoCodec?.toLowerCase() === "hevc");
      const frame = quality && quality <= QUALITY_720P_KBPS ? "1280x720" : transcodeFrame(version ?? {}, caps.uhd === true);
      // With PLAYBACK_ENGINE=ffmpeg, the stream is made here, from the file —
      // copied or re-encoded, a subtitle burned in — and Plex isn't asked for
      // anything. Whatever ffmpeg can't make, or won't start, is Plex's, as
      // before, with the reason in Stats for nerds — or, with
      // FFMPEG_FALLBACK_TO_PLEX=off, fails to start.
      let fallback: string | null = null;
      if (ffmpegEngineOn()) {
        const tried = ffmpegRefused(ratingKey)
          ? { fallback: "ffmpeg failed on this title lately" }
          : await startWithFfmpeg({
              sessionId, ratingKey, mediaIndex, offsetS: offset ? Number(offset) : 0, audioStreamID, caps,
              burnSubtitleId: subtitleMode === "burn" && subtitleId ? subtitleId : null,
              quality, fileKbps: kbps, audioTracks: version?.audioTracks ?? [],
              copy, notCopied, openGop, transcodeKbps, peakKbps, frame, hevcEncode: roomHevc && HEVC_TRANSCODE,
              picture: version?.picture ?? null,
              replaces: replacedStreams(userId, ratingKey).filter((id) => id !== sessionId),
            });
        if ("manifest" in tried) return tried.manifest;
        if (!fallbackToPlex()) {
          throw new Error(`ffmpeg couldn't make this stream, and FFMPEG_FALLBACK_TO_PLEX is off: ${tried.fallback}`);
        }
        fallback = tried.fallback;
      }
      // Left to Plex, an open-GOP film is re-encoded: its copy doesn't play.
      if (openGop && copy) {
        copy = false;
        notCopied = OPEN_GOP;
      }
      // Plex keeps a picture at its own size when the frame allows it.
      recordSessionUhd(sessionId, caps.uhd === true && aboveHd(version));
      await selectTracksForStart(ratingKey, mediaIndex, audioStreamID, subtitleId);
      // HDR for a screen in SDR is Plex's to map to SDR, as its own player in
      // a browser on such a screen has it done: a re-encode, in H.264, which
      // Plex tone-maps — clean in Avengers: Endgame's dark scenes on 28
      // October, where the player's lift of the HDR copy broke them up (see
      // PlayerCaps.hdr). Whoever on it has a screen that shows HDR gets a copy
      // of their own (sync.ts seatOf).
      const hdrForSdr = hdrShown(version?.picture) && !caps.hdr;
      if (hdrForSdr && copy) recordWithheld(sessionId, [...new Set<PlayerCap>([...sessionWithheld(sessionId), "hdr"])]);
      // 8 bits, as this viewer chose (the player's lib/tenBit): H.264 alone,
      // since Plex re-encodes a 10-bit picture to 10 bits in HEVC. Until 22
      // December only the ffmpeg engine went by the choice: here the same
      // 10-bit copy went on, and the player said it was transcoded.
      // Two of Plex's re-encodes to HEVC come out broken, so for these Plex is
      // offered H.264 alone, as for a browser that can't play HEVC, and as
      // Plex's own player in Firefox is:
      // - an AV1 file, which Plex re-encodes whatever it is offered (its HLS
      //   can't carry AV1): The 'Burbs on the 265K, 28 October, AV1 10-bit
      //   through its VAAPI pipeline to HEVC 10-bit, played as flickering
      //   purple boxes;
      // - a subtitle burned in: Avengers: Endgame with its PGS, 28 October,
      //   HEVC 10-bit with the subtitle laid over on the GPU (overlay_vaapi on
      //   p010) to HEVC 10-bit, played its sound over a black picture, and
      //   300, HEVC 10-bit too, looked the same. Without the subtitle the same
      //   re-encode was fine.
      const plexBreaksHevc = version?.videoCodec?.toLowerCase() === "av1" || subtitleMode === "burn";
      // 8 bits, as this viewer chose (the player's lib/tenBit): H.264 alone,
      // since Plex re-encodes a 10-bit picture to 10 bits in HEVC. Until 22
      // December only the ffmpeg engine went by the choice: here the same
      // 10-bit copy went on, and the player said it was transcoded. Only
      // where it would otherwise have been 10 bits: a player with no HEVC, or
      // a film Plex re-encodes to H.264 anyway, gets 8 bits as it is, and for
      // its own reason. HEVC is kept from it with the 10 bits, so whoever
      // plays both isn't sat on this H.264 (sync.ts seatOf).
      const tenBitFile = (version?.bitDepth ?? 8) > 8;
      const eightBit = tenBitFile && !caps.tenBit && roomHevc && !plexBreaksHevc && !hdrForSdr &&
        (HEVC_TRANSCODE || (copy && version?.videoCodec?.toLowerCase() === "hevc"));
      if (eightBit) recordWithheld(sessionId, [...new Set<PlayerCap>([...sessionWithheld(sessionId), "hevc", "tenBit"])]);
      const hevc = plexBreaksHevc || hdrForSdr || eightBit ? false : roomHevc && HEVC_TRANSCODE ? "encode" : roomHevc && copy ? "copy" : false;
      // A re-encode at no more than the file's picture needs (plexReencodeKbps):
      // HEVC only when asked to encode to it; one offered for copying that Plex
      // re-encodes is asked again for H.264.
      const reencodeKbps = plexReencodeKbps(transcodeKbps, version, frame, hevc === "encode" ? "hevc" : "h264");
      return fetchManifest(subtitleMode, {
        videoResolution: frame,
        hevc,
        copy: copy && !hdrForSdr && !eightBit,
        copyKbps,
        transcodeKbps: reencodeKbps,
        allowedKbps: transcodeKbps,
        peakKbps: Math.max(reencodeKbps, Math.round(reencodeKbps * VIDEO_PEAK_BITRATE_KBPS / VIDEO_BITRATE_KBPS)),
        notCopied: copy && hdrForSdr ? `${version?.picture?.hdr} for a screen in SDR`
          : copy && eightBit ? "10-bit picture: transcoded at this viewer's request" : notCopied,
        tenBitFile,
        refused: (asked) => refusedCopyReason(version, asked, roomHevc),
        quality,
        fileKbps: kbps,
        audioTracks: version?.audioTracks ?? [],
        picture: version?.picture ?? null,
        fallback,
      });
    }).then(async (manifest) => {
      if (!stoppedWhileStarting.has(sessionId)) return manifest;
      logEvent("HLS", "stopped while it was starting: taken down again", { session: sessionId.substring(0, 8), ratingKey });
      await abandonStream(sessionId, ratingKey);
      throw new Error("stopped while it was starting");
    });
    manifestInFlight.set(sessionId, promise);

    try {
      const manifest = await promise;
      await sendPlaylist(req, res, manifest);
      // Its other subtitles aren't read here: the player asks for those in the
      // language it draws, once its buffer can spare Plex the time.
    } catch (err) {
      console.error("HLS start error:", err);
      res.status(502).json({ error: "Failed to start HLS session" });
    } finally {
      manifestInFlight.delete(sessionId);
      stoppedWhileStarting.delete(sessionId);
    }
  },
);

/**
 * GET /api/plex/hls/seg?p=<encoded-plex-path>
 * Proxy HLS segments and sub-manifests from Plex.
 * The Plex path is passed as a query parameter to avoid special characters
 * (like ":/" in Plex transcode paths) being mangled by proxies.
 */
/**
 * Transcoded .ts segments are immutable for the life of a session — allow
 * clients and Discord's cache (EDGE_SEGMENT_ROUTE) to reuse them for 5 minutes so hls.js
 * recovery/retry refetches and multi-viewer fan-out don't hit Plex again.
 * Sub-manifests grow as the transcode progresses and must never be cached.
 */
function setSegmentCacheHeaders(res: Response, segPath: string): void {
  if (/\.(?:ts|m4s|mp4)$/.test(segPath)) {
    res.setHeader("Cache-Control", "public, max-age=300, immutable");
  } else if (segPath.endsWith(".m3u8")) {
    res.setHeader("Cache-Control", "no-cache");
  }
}

/**
 * Check whether a Plex HLS transcode session is still alive server-side.
 *
 * A 404 on a segment is ambiguous: the transcode may have been killed (ping
 * timeout, resource pressure), OR the requested segment is simply ahead of the
 * transcode head — which happens legitimately when the viewer seeks forward,
 * since Plex transcodes linearly and hasn't produced that segment yet. Only the
 * former should mark the session dead, so we confirm against /transcode/sessions
 * before poisoning it. Marking a healthy session dead makes every subsequent
 * segment short-circuit to 410, stranding playback in a permanent buffering loop.
 */
async function isTranscodeSessionAlive(plexKey: string): Promise<boolean> {
  try {
    const data = await plexJSON<{
      MediaContainer: { TranscodeSession?: Array<{ key?: string }> };
    }>("/transcode/sessions");
    const sessions = data.MediaContainer.TranscodeSession || [];
    return sessions.some((t) => t.key?.split("/").pop() === plexKey);
  } catch {
    // If we can't tell, assume alive — don't kill a possibly-healthy session.
    return true;
  }
}

/** The playlist or a segment of a copied stream — see the /hls/seg route. */
function serveDirectStream(req: Request, res: Response, plexKey: string, segPath: string): Promise<void> {
  return serveMeasured(req, res, segPath, {
    playlist: (urlFor) => directStreamPlaylist(plexKey, urlFor),
    segment: (path) => directStreamSegment(plexKey, path),
  });
}

/**
 * The playlist or a segment of a stream measured here — a Plex copy
 * (direct-stream.ts) or an ffmpeg run (ffmpeg/engine.ts), which are served
 * alike.
 */
/**
 * A segment of a copied stream the bot couldn't answer with, said in the log
 * — once a stream for each kind, then how many more every half minute. On
 * 15 November the player failed one segment of Verity for 12 minutes and
 * the bot's log said nothing of it, so nothing said why.
 */
const unserved = new Map<string, { at: number; more: number }>();
function noteUnserved(segPath: string, what: string, extra: Record<string, unknown> = {}): void {
  const key = segPath.match(PLEX_SESSION_KEY_RE)?.[1] ?? "?";
  const id = `${key}|${what}`;
  const seen = unserved.get(id);
  const now = Date.now();
  if (seen && now - seen.at < 30_000) {
    seen.more++;
    return;
  }
  unserved.set(id, { at: now, more: 0 });
  if (unserved.size > 500) unserved.delete(unserved.keys().next().value!);
  console.warn(`[HLS seg] couldn't serve a segment: ${what}`, {
    stream: key.substring(0, 8), seg: segPath.split("/").pop()?.split("?")[0], ...extra,
    ...(seen?.more ? { moreSinceLast: seen.more } : {}),
  });
}

async function serveMeasured(
  req: Request,
  res: Response,
  segPath: string,
  stream: {
    playlist: (urlFor: (path: string, bytes: number) => string) => Promise<string | "retry" | null>;
    segment: (path: string) => CopiedSegment | "gone" | null;
  },
): Promise<void> {
  if (segPath.endsWith(".m3u8")) {
    // Each segment's size rides on its URL, for the player to fetch it in
    // parts — see segmentPart.
    const playlist = await stream.playlist((path, bytes) => {
      const url = segProxyUrl(path);
      return url.startsWith("/api/") ? `${url}&n=${bytes}` : url;
    });
    if (playlist === null) {
      res.status(410).end();
      return;
    }
    if (playlist === "retry") {
      res.setHeader("Retry-After", "1");
      res.status(503).end();
      return;
    }
    res.setHeader("Cache-Control", "no-cache");
    await sendPlaylist(req, res, playlist);
    return;
  }
  const segment = stream.segment(segPath);
  // Measured, then let go — its stream ended, or the disk refused it. The
  // player restarts where it is, which beats asking Plex for an old segment
  // and having it renumber.
  if (segment === "gone") {
    noteUnserved(segPath, "its file is gone (410)");
    res.status(410).end();
    return;
  }
  if (!segment) {
    noteUnserved(segPath, "not one of the stream's (404)");
    res.status(404).end();
    return;
  }
  // The ffmpeg engine's fragmented MP4 (an init segment, then .m4s), or MPEG-TS.
  // Kept by caches only once it has been read, and all of it: an answer that
  // it couldn't be is nobody's to keep.
  const isSegment = (whole = true) => {
    if (whole) setSegmentCacheHeaders(res, segPath);
    else res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", /\.(?:m4s|mp4)$/.test(segPath) ? "video/mp4" : "video/MP2T");
  };
  // One of the parts the player asked for at once. Its own URL, so a cache
  // between here and the player keeps each part apart.
  // From memory, or from disk once memory was full; a file gone from under a
  // stream that has just ended is that stream's segment gone.
  const read = async (start: number, end: number): Promise<Buffer | null> => {
    try {
      const got = await segment.read(start, end);
      // Fewer bytes than its size says: the player throws the part away and asks again.
      isSegment(got.length === end - start);
      if (got.length !== end - start) noteUnserved(segPath, "its file is shorter than it was", { asked: end - start, got: got.length, bytes: segment.bytes });
      return got;
    } catch (err) {
      noteUnserved(segPath, "its file couldn't be read (410)", { error: err instanceof Error ? err.message : String(err) });
      res.status(410).end();
      return null;
    }
  };
  if (req.query.parts !== undefined) {
    const bounds = partBounds(segment.bytes, Number(req.query.part), Number(req.query.parts));
    if (!bounds) {
      noteUnserved(segPath, "a part it doesn't have (400)", { part: req.query.part, parts: req.query.parts, bytes: segment.bytes });
      res.status(400).end();
      return;
    }
    const part = await read(bounds[0], bounds[1]);
    if (part) res.send(part);
    return;
  }
  // A byte range of one, as a browser asks to complete what its cache holds of
  // it: a whole segment back would start it over.
  const range = typeof req.headers.range === "string"
    ? req.headers.range.match(/^bytes=(\d+)-(\d*)$/)
    : null;
  if (range) {
    const from = Number(range[1]);
    const to = range[2] ? Math.min(Number(range[2]), segment.bytes - 1) : segment.bytes - 1;
    if (from > to) {
      res.setHeader("Content-Range", `bytes */${segment.bytes}`);
      res.status(416).end();
      return;
    }
    const piece = await read(from, to + 1);
    if (!piece) return;
    res.setHeader("Content-Range", `bytes ${from}-${to}/${segment.bytes}`);
    res.status(206).send(piece);
    return;
  }
  const whole = await read(0, segment.bytes);
  if (whole) res.send(whole);
}

router.get(["/hls/seg", "/hls/seg.mp4"], async (req: Request, res: Response) => {
  // What isn't a segment is never kept by Discord's cache (EDGE_SEGMENT_ROUTE):
  // Cloudflare keeps a 404 or 410 three minutes unless told, and a segment
  // asked for just ahead of its transcode would stay missing for everyone.
  // A segment's own headers replace it (setSegmentCacheHeaders).
  if (req.path === "/hls/seg.mp4") res.setHeader("Cache-Control", "no-store");
  const rawPath = req.query.p;
  if (!rawPath || typeof rawPath !== "string") {
    if (DEBUG) console.log("[HLS seg] Missing p param. Query:", req.query);
    res.status(400).json({ error: "Missing segment path" });
    return;
  }
  const segPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;

  if (segPath.length > MAX_PROXY_PATH_LENGTH || !isAllowedProxyPath(segPath) || !SEGMENT_PATH_RE.test(segPath)) {
    if (DEBUG) console.log("[HLS seg] Path rejected by validation");
    res.status(400).end();
    return;
  }

  const segKeyMatch = segPath.match(PLEX_SESSION_KEY_RE);

  // A stream the ffmpeg engine makes is answered entirely from here, and a
  // key of its that has ended is gone: neither is ever passed to Plex.
  if (segKeyMatch && isFfmpegKey(segKeyMatch[1])) {
    const key = segKeyMatch[1];
    await serveMeasured(req, res, segPath, {
      playlist: (urlFor) => ffmpegPlaylist(key, urlFor),
      // An HDR picture labelled for each screen: its init for the player's (hdr-init.ts).
      segment: (path) => ffmpegSegment(key, path, req.query.screen === "hdr" ? "hdr" : "sdr"),
    });
    return;
  }
  if (segKeyMatch && ffmpegKeyRetired(segKeyMatch[1])) {
    res.status(410).end();
    return;
  }

  // Block segment requests for stopped transcode sessions.
  // After the host stops, the viewer's hls.js keeps fetching for a moment —
  // those requests hitting Plex create phantom state that blocks new transcodes.
  if (segKeyMatch && allKnownPlexKeys.has(segKeyMatch[1]) && !activeTranscodeKeys.has(segKeyMatch[1])) {
    res.status(410).end(); // Gone — transcode was stopped
    return;
  }

  if (DEBUG) console.log("[HLS seg] Fetching:", segPath.substring(0, 120));

  // A copied stream is answered entirely from here: its playlist is the one
  // measured from its segments, and its segments are never fetched from Plex on
  // a client's behalf — see services/direct-stream.ts.
  if (segKeyMatch && isDirectStreamKey(segKeyMatch[1])) {
    await serveDirectStream(req, res, segKeyMatch[1], segPath);
    return;
  }

  // Check pre-fetch cache first — serves instantly if the segment was already fetched
  const cachedSeg = getCachedSegment(segPath);
  if (cachedSeg) {
    setSegmentCacheHeaders(res, segPath);
    if (segPath.endsWith(".ts")) {
      res.setHeader("Content-Type", "video/MP2T");
    } else if (segPath.endsWith(".m3u8")) {
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    } else {
      res.setHeader("Content-Type", "application/octet-stream");
    }
    if (DEBUG) console.log("[HLS seg] Cache HIT:", segPath.substring(0, 80));
    if (segKeyMatch) noteHeadAdvance(segKeyMatch[1], segPath);
    res.send(cachedSeg);
    return;
  }

  try {
    const plexRes = await plexFetchSegment(segPath);

    if (!plexRes.ok) {
      // Drain the body so the underlying TCP connection is returned to the pool
      plexRes.body?.cancel().catch(() => {});

      // A 404 for a segment can mean the transcode was killed server-side
      // (ping timeout, resource pressure) OR that the segment is simply ahead of
      // the transcode head after a forward seek — Plex transcodes linearly, so a
      // far-ahead segment doesn't exist yet. Only the former should mark the
      // session dead; doing so on a healthy session poisons activeTranscodeKeys
      // and strands playback in a permanent 410 loop. Confirm the transcode is
      // actually gone before marking dead; otherwise pass the 404 through and let
      // the client restart the transcode at the seek offset.
      if (plexRes.status === 404 && segKeyMatch) {
        const key = segKeyMatch[1];
        // A just-started transcode (e.g. right after a far-seek restart) legitimately
        // 404s on segments ahead of its head, and Plex may not list it in
        // /transcode/sessions yet — so isTranscodeSessionAlive would return a false
        // negative and mark it dead. That poisons activeTranscodeKeys and short-
        // circuits every later request to 410, stranding the host AND all viewers in
        // a permanent buffering loop (worse with viewers: many concurrent ahead-of-head
        // 404s hit the window at once). Never mark a young key dead — by definition it
        // is still filling its head, not gone.
        const startedAt = allKnownPlexKeys.get(key) ?? 0;
        const ageMs = Date.now() - startedAt;
        if (ageMs > TRANSCODE_DEAD_GRACE_MS &&
            activeTranscodeKeys.has(key) && !(await isTranscodeSessionAlive(key))) {
          console.warn("[HLS seg] Transcode", key.substring(0, 8),
            "gone — marking dead");
          activeTranscodeKeys.delete(key);
          res.status(410).end();
          return;
        }
        // DIAGNOSTIC: the transcode is alive but a client wants a segment past
        // the head — if the head hasn't advanced in a while, it's frozen (Plex
        // stopped encoding forward). Log once per ~10s while it stays stuck.
        const h = transcodeHead.get(key);
        const reqSeg = segIndexOf(segPath);
        if (h && reqSeg > h.maxSeg) {
          const stalledMs = Date.now() - h.at;
          if (stalledMs > HEAD_STALL_MS && Date.now() - h.stallLogAt > 10_000) {
            h.stallLogAt = Date.now();
            if (DEBUG) console.warn("[HLS seg] Head STALLED %s at seg %d for %ss — client wants seg %d",
              key.substring(0, 8), h.maxSeg, (stalledMs / 1000).toFixed(0), reqSeg);
          }
        }
        if (DEBUG) console.log("[HLS seg] 404 for", segPath.substring(0, 80),
          ageMs <= TRANSCODE_DEAD_GRACE_MS
            ? `— transcode ${key.substring(0, 8)} young (${ageMs}ms), segment ahead of head`
            : "— transcode alive, segment ahead of head");
        res.status(404).end();
        return;
      }
      console.error("HLS seg proxy error:", plexRes.status, segPath.substring(0, 100));
      res.status(plexRes.status).end();
      return;
    }

    setSegmentCacheHeaders(res, segPath);
    const contentType = plexRes.headers.get("content-type")?.split(";")[0];
    if (contentType && ALLOWED_MEDIA_TYPES.has(contentType)) {
      res.setHeader("Content-Type", contentType);
    } else if (segPath.endsWith(".ts")) {
      res.setHeader("Content-Type", "video/MP2T");
    } else if (segPath.endsWith(".m3u8")) {
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    } else {
      res.setHeader("Content-Type", "application/octet-stream");
    }

    // If this is a sub-manifest, rewrite all URLs (including bare filenames like 00000.ts)
    if (segPath.endsWith(".m3u8")) {
      const m3u8 = await plexRes.text();
      const baseDir = segPath.substring(0, segPath.lastIndexOf("/") + 1);
      await sendPlaylist(req, res, rewriteManifestUrls(m3u8, true, baseDir));
      return;
    }

    // DIAGNOSTIC: a live .ts came back from Plex — the head reached this segment.
    if (segKeyMatch) noteHeadAdvance(segKeyMatch[1], segPath);
    // Its size, where Plex says it and nothing was unzipped on the way.
    const size = plexRes.headers.get("content-length");
    if (size && /^\d+$/.test(size) && !plexRes.headers.get("content-encoding")) res.setHeader("Content-Length", size);
    await pipeBody(plexRes.body, res);
  } catch (err) {
    console.error("HLS segment proxy error:", err);
    res.status(502).end();
  }
});

/**
 * GET /api/plex/hls/ping/:sessionId?time=<ms>
 * Keep a transcode session alive and update Plex timeline with current position.
 * Without timeline updates, Plex throttles segment delivery because it doesn't
 * know the client's playback position and rate-limits to ~1x realtime.
 */
router.get("/hls/ping/:sessionId", async (req: Request, res: Response) => {
  const sessionId = req.params.sessionId as string;
  if (!UUID_RE.test(sessionId)) {
    res.status(400).json({ error: "Invalid session ID" });
    return;
  }

  // A stream from before this server last started: nothing of it is left here,
  // and every segment of it now answers 404 as if it were still coming. On 4
  // November Snowden played out its buffer after a restart and waited on them
  // for good. Its player rebuilds it where it is.
  if (!sessionsStarted.has(sessionId)) {
    res.json({ ok: true, known: false });
    return;
  }

  // Made here, by ffmpeg: where the driver is, for how far ahead to make it.
  // Nothing on Plex to keep alive, nor a timeline to post: plex-report.ts
  // tells Plex what plays, from the room's clock.
  if (ffmpegSessionKnown(sessionId)) {
    const timeMs = Number(req.query.time);
    if (Number.isFinite(timeMs)) updateFfmpegPosition(sessionId, timeMs / 1000);
    keepFfmpegAlive(sessionId);
    res.json({ ok: true });
    return;
  }

  try {
    const clientId = getSessionClientId(sessionId);

    // A ping for a session we no longer hold a transcode key for means a client
    // is still running its keep-alive loop against a stream that's already gone
    // — an orphaned interval, or a client that missed the teardown. Either way
    // it's invisible from the client side, so surface it here.
    //
    // Gated on having seen this session ping before, because the client fires
    // its first ping immediately on start to get Plex's timeline moving, and
    // that races the master-manifest request that registers the transcode key.
    // The ping won that race every time in practice, so warning on it flagged
    // every healthy session start as a fault.
    if (!plexTranscodeKeys.has(sessionId) && hostPingInfo.has(sessionId)) {
      logEvent("Ping", "for unknown/stopped session", {
        session: sessionId.substring(0, 8),
        knownRatingKey: sessionRatingKeys.has(sessionId),
      });
    }

    // Ping to keep the transcode alive — see transcodeControl for which
    // identifier this ends up using. Not before there is one: the client's
    // first ping races the start (see above), and Plex answers a ping for a
    // transcode it hasn't begun with a 404, which logged a "rejected
    // keep-alive" at every single start.
    if (plexTranscodeKeys.has(sessionId) || transcodeControlKey.has(sessionId)) {
      const pingRes = await transcodeControl("ping", sessionId, clientId);
      if (!pingRes.ok) {
        logEvent("Ping", "Plex rejected keep-alive", {
          session: sessionId.substring(0, 8),
          status: pingRes.status,
        });
      }
    }

    // Send timeline update so Plex knows our playback position.
    // Without this, Plex throttles HTTP segment delivery to ~1x realtime.
    const timeMs = typeof req.query.time === "string" ? parseInt(req.query.time, 10) : NaN;
    // playing=0 means an intentional pause; absent (older client) is treated as
    // playing so the nudge still helps.
    const playing = req.query.playing !== "0";
    const ratingKey = sessionRatingKeys.get(sessionId);
    if (ratingKey && Number.isFinite(timeMs)) {
      const now = Date.now();
      const prev = hostPingInfo.get(sessionId);
      const posAdvanced = !prev || Math.abs(timeMs - prev.timeMs) > 500;
      // Coming back from a pause restarts the clock even if the position hasn't
      // moved yet: the first ping after a resume arrives within milliseconds of
      // it, so the position legitimately hasn't changed — and carrying the whole
      // paused duration forward made that ping look like a multi-minute stall
      // and reported `buffering` to Plex for a stream that had just resumed.
      const resumed = !!prev && !prev.playing && playing;
      const posChangedAt = posAdvanced || resumed ? now : prev!.posChangedAt;
      const frozenMs = now - posChangedAt;

      // DIAGNOSTIC: near-zero Δpos over several seconds of wall time = frozen
      // timeline, which is what makes Plex park the encoder and stall everyone.
      // The client's forward buffer (seconds) rides along so a drain-to-zero is
      // visible right next to the position and (server-side) the transcode head.
      const wallMs = prev ? now - prev.at : 0;
      const posDeltaMs = prev ? timeMs - prev.timeMs : 0;
      // `playing` is the whole difference between a stall and a pause.
      //
      // Without it a paused stream reported "TIMELINE STALLED" every ten
      // seconds for as long as it stayed paused — 82 of them in one hour, all
      // saying nothing except that somebody had pressed pause. A diagnostic
      // that fires constantly during normal use is worse than none, because it
      // is what a real stall then hides inside.
      const stalled = !!prev && playing && wallMs > 4000 && Math.abs(posDeltaMs) < 500;
      const bufS = typeof req.query.buffer === "string" ? req.query.buffer : "?";
      if (DEBUG) console.log("[Ping] %s pos=%ss Δpos=%ss buf=%ss / %ss wall%s playing=%s",
        sessionId.substring(0, 8), (timeMs / 1000).toFixed(1),
        (posDeltaMs / 1000).toFixed(1), bufS, (wallMs / 1000).toFixed(1),
        stalled ? "  ⚠ TIMELINE STALLED" : "", playing ? "1" : "0");

      // Two conditions worth calling out even when DEBUG is off, because both
      // precede a stream dying and neither is obvious in the ping stream:
      //  - a gap far longer than the 10s cadence (client backgrounded, network
      //    dropped, or a second ping loop was killed off)
      //  - the position jumping by more than the time that passed, which means a
      //    seek happened without the transcode restarting
      //
      // Neither is about the transcode's survival. The room keeps every stream
      // it holds alive on its own thirty-second timer whether anyone is in the
      // player or not — see startSessionPing in sync.ts — so what these measure
      // is a *client* going quiet, which is a different and much smaller thing
      // than it used to sound like.
      if (prev && wallMs > 25_000) {
        logEvent("Ping", "client stopped reporting its position", {
          session: sessionId.substring(0, 8),
          gapS: wallMs / 1000,
          posS: timeMs / 1000,
        });
      }
      // Against the time that passed, not against zero. Somebody who steps out
      // of the player for a minute comes back a minute further into the film,
      // because the room went on without them: the position moved exactly as
      // much as the clock did, which is the opposite of a seek. Comparing to
      // zero called that a jump — and called it one twice per walk back.
      if (prev && Math.abs(posDeltaMs - wallMs) > 30_000) {
        logEvent("Ping", "position jumped without restart", {
          session: sessionId.substring(0, 8),
          fromS: prev.timeMs / 1000,
          toS: timeMs / 1000,
          overWallS: wallMs / 1000,
        });
      }
      if (stalled) {
        logEvent("Ping", "timeline stalled", {
          session: sessionId.substring(0, 8),
          posS: timeMs / 1000,
          frozenForS: frozenMs / 1000,
          bufferS: bufS,
        });
      }

      hostPingInfo.set(sessionId, { timeMs, at: now, posChangedAt, playing });

      // Anchor the prefetch ceiling to the viewer. Without this the prefetcher
      // hangs its window off the transcode head, which it advances itself, and
      // the whole thing runs away to the end of the file.
      updatePrefetchPosition(sessionId, timeMs / 1000);
      updateDirectStreamPosition(sessionId, timeMs / 1000);

      // If the reported position has frozen while still playing, the host's
      // playback stalled and the client is starved. Match what Plex's own web
      // client does here (verified from its HAR): report state=buffering at the
      // real, frozen position — do NOT advance it. Buffering tells Plex to keep
      // producing the segment the client is stuck on; the previous forward
      // "nudge" moved the transcode head *past* that segment, which is what
      // turned a transient encoder stall into a permanent one. A real pause
      // reports playing=false and stays a plain playing timeline at its position.
      const stalledWhilePlaying = playing && frozenMs > STALL_NUDGE_MS;
      if (stalledWhilePlaying && DEBUG) console.log(
        "[HLS] Host stalled — reporting buffering %s @ %ss",
        sessionId.substring(0, 8), (timeMs / 1000).toFixed(0));
      postTimeline(sessionId, ratingKey, timeMs, clientId,
        stalledWhilePlaying ? "buffering" : "playing").catch(() => {}); // fire-and-forget
    }

    res.json({ ok: true });
  } catch (err) {
    console.error("Ping error:", err);
    res.status(502).json({ error: "Ping failed" });
  }
});

/**
 * GET /api/plex/hls/session/:sessionId/version
 *
 * Which of the item's files this session is playing, as an index into Plex's
 * Media array. Null when the session isn't running one — it hasn't started, or
 * it has already been torn down.
 *
 * Exists because only the host's detail page ever chooses a version, and part
 * ids and stream ids belong to a file: a co-host listing the default copy's
 * subtitles while a different copy plays offers choices that quietly do
 * nothing. Everyone already knows the session id, so this is the cheapest way
 * to let everyone resolve the same file — cheaper than carrying it in room
 * state, which is a protocol change for one field.
 *
 * No race to worry about: the host registers the index by requesting the
 * manifest, and only announces the session id to the room once that manifest
 * has parsed. A client that has a session id to ask about is therefore asking
 * after the answer exists.
 */
router.get("/hls/session/:sessionId/version", (req: Request, res: Response) => {
  const sessionId = req.params.sessionId as string;
  if (!UUID_RE.test(sessionId)) {
    res.status(400).json({ error: "Invalid session ID" });
    return;
  }
  res.json({ mediaIndex: sessionMediaIndex.get(sessionId) ?? null });
});

/**
 * DELETE /api/plex/hls/session/:sessionId
 * Stop a transcode session.
 */
router.delete(
  "/hls/session/:sessionId",
  async (req: Request, res: Response) => {
    const sessionId = req.params.sessionId as string;
    if (!UUID_RE.test(sessionId)) {
      res.status(400).json({ error: "Invalid session ID" });
      return;
    }

    // The client tags every teardown with the branch that asked for it. Logged
    // with the session's last known playback state so a stop that arrives
    // mid-stream can be read without guessing: which code path, how far in, how
    // much buffer was left, and how long since the last ping.
    const reason = typeof req.query.reason === "string" ? req.query.reason.slice(0, 64) : "unspecified";

    // Refuse a teardown from anyone who isn't the room's current host.
    //
    // Handing the host role over and then closing the tab immediately killed
    // the stream for the whole room: the outgoing tab unmounted before the
    // demotion message reached it, so it still believed it owned the session
    // and its cleanup DELETEd the transcode the new host had just adopted.
    // The client releases ownership optimistically now, but that is a race
    // either way — this is the check that actually settles it.
    const stopper = sessionUserId(req);
    const owner = sessionHostUserId(sessionId);
    if (owner && stopper && owner !== stopper) {
      logEvent("HLS", "Stop refused — requester is not the host", {
        session: sessionId.substring(0, 8),
        reason,
        stopper,
        host: owner,
      });
      // 200, not an error: the caller is tearing down correctly by its own
      // reckoning, and it has nothing useful to do with a failure here.
      res.json({ ok: true, ignored: "not-host" });
      return;
    }

    // Still someone's picture. The requester may well be entitled to stop it —
    // they are the one driving it — but a stream is shared by everyone on the
    // same tracks, and leaving the player is not a decision on their behalf.
    // The stream dies when the last of them goes, which the sync layer handles.
    if (sessionHasOtherWatchers(sessionId, stopper)) {
      logEvent("HLS", "Stop refused — others are still on this stream", {
        session: sessionId.substring(0, 8),
        reason,
        stopper,
      });
      res.json({ ok: true, ignored: "still-watched" });
      return;
    }

    const lastPing = hostPingInfo.get(sessionId);
    logEvent("HLS", "Stop requested", {
      session: sessionId.substring(0, 8),
      reason,
      lastPosS: lastPing ? (lastPing.timeMs / 1000).toFixed(1) : "none",
      sinceLastPingMs: lastPing ? Date.now() - lastPing.at : "none",
      ratingKey: sessionRatingKeys.get(sessionId) ?? "unknown",
      hadPlexKey: plexTranscodeKeys.has(sessionId),
    });

    // Made here, by ffmpeg: nothing to tell Plex, stopped already or not.
    if (ffmpegSessionKnown(sessionId)) {
      markTranscodeStopped(sessionId);
      res.json({ ok: true });
      return;
    }

    if (stoppingSessions.has(sessionId)) {
      if (DEBUG) console.log("[HLS] Stop session", sessionId.substring(0, 8), "(already stopping via sync)");
      res.json({ ok: true });
      return;
    }
    stoppingSessions.add(sessionId);

    try {
      // Clear cached manifest
      manifestCache.delete(sessionId);
      const ratingKey = sessionRatingKeys.get(sessionId) || null;
      const plexKey = plexTranscodeKeys.get(sessionId);

      // Only send the stop to Plex if we still have a valid Plex transcode key.
      // If the mapping is gone, the WebSocket handler already stopped it — sending
      // a stop for a session Plex has forgotten creates ghost state that blocks
      // new transcodes. The key gates the call; the *identifier* sent is our
      // session id, which is what `stop` matches on.
      if (plexKey) {
        try {
          const stopRes = await transcodeControl("stop", sessionId, OUR_CLIENT_ID);
          console.log("[HLS] Stop session", sessionId.substring(0, 8),
            `(plex key: ${plexKey.substring(0, 8)})`, "→", stopRes.status);
        } catch (err) {
          console.error("Stop session error:", err);
          res.status(502).json({ error: "Stop failed" });
          return;
        } finally {
          // Always clear mappings and notify Plex — even on error the transcode
          // key should not be reused, and notifyPlexStopped prevents stale 400s
          activeTranscodeKeys.delete(plexKey);
          // Not just the maps: this also stops the prefetch poller and clears
          // the transcode head and host-ping entries. Deleting by hand here
          // left the poller hitting Plex every 2s with up to 100 segments
          // pinned, and — because only two prefetch sessions may run at once —
          // starved the *next* thing played of any prefetch at all.
          markTranscodeStopped(sessionId);
          await notifyPlexStopped(ratingKey, sessionId);
          if (plexKey) await terminatePlexSession(plexKey);
        }
      } else if (manifestInFlight.has(sessionId)) {
        // Still starting: taken down as soon as there is something to stop.
        stoppedWhileStarting.add(sessionId);
      } else {
        sessionRatingKeys.delete(sessionId);
        if (DEBUG) console.log("[HLS] Stop session", sessionId.substring(0, 8),
          "(already stopped via sync)");
      }

      res.json({ ok: true });
    } finally {
      stoppingSessions.delete(sessionId);
    }
  },
);

/**
 * DELETE /api/plex/hls/sessions
 * Kill ALL active transcode sessions. Useful for flushing stale sessions
 * that weren't properly stopped (e.g. during development).
 */
router.delete("/hls/sessions", async (req: Request, res: Response) => {
  // Kills every watch party on this Plex server, so the gate must not depend on
  // an environment variable being set correctly.
  //
  // It used to be `NODE_ENV !== "production" || matching ADMIN_SECRET`, and the
  // deployment this was written for does not set NODE_ENV — which is visible in
  // its own logs, since the DEBUG-only lines are all there. So the escape hatch
  // was wide open to any authenticated user: one request, every stream in every
  // room dead. The deployment that forgets NODE_ENV is exactly the one that
  // shouldn't be trusted with this, so the check is now positive: either the
  // request came from this machine, or it carries the secret.
  const adminSecret = process.env.ADMIN_SECRET;
  const hasSecret =
    !!adminSecret && req.headers["x-admin-secret"] === adminSecret;
  if (!fromThisMachine(req) && !hasSecret) {
    logEvent("HLS", "kill-all refused", {
      peer: req.socket.remoteAddress || "unknown",
      adminSecretConfigured: !!adminSecret,
    });
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  // The streams made here, by ffmpeg, aren't on Plex's list.
  const ffmpeg = stopAllFfmpegSessions("stopped by the kill-all command");
  try {
    const data = await plexJSON<{
      MediaContainer: {
        Metadata?: Array<{
          Session?: { id?: string };
          TranscodeSession?: { key?: string };
          Player?: { machineIdentifier?: string };
        }>;
      };
    }>("/status/sessions");

    const sessions = data.MediaContainer.Metadata || [];
    if (DEBUG) console.log("[HLS] Active sessions:", sessions.length);

    let stopped = 0;
    for (const s of sessions) {
      // Only kill sessions started by our app (skip other Plex clients)
      if (!s.Player?.machineIdentifier?.startsWith("plex-discord-theater")) continue;

      const key = s.TranscodeSession?.key;
      if (key) {
        try {
          const { ok, status } = await stopOnPlex(key, s.Session?.id);
          if (DEBUG) console.log("[HLS] Killed session", key, "→", status);
          if (ok) stopped++;
        } catch (err) {
          console.error("[HLS] Failed to kill session", key, err);
        }
      }
    }

    res.json({ total: sessions.length, stopped, ffmpeg });
  } catch (err) {
    console.error("Kill sessions error:", err);
    res.status(502).json({ error: "Failed to fetch/kill sessions" });
  }
});

// ─── Helpers ────────────────────────────────────────────────────

export function mapItem(m: PlexMetadataItem) {
  return {
    ratingKey: m.ratingKey,
    title: m.title,
    year: m.year,
    type: m.type,
    thumb: m.thumb ? `/api/plex/thumb${m.thumb}` : null,
    ...(m.originallyAvailableAt != null && { originallyAvailableAt: m.originallyAvailableAt }),
    ...(m.index != null && { index: m.index }),
    ...(m.parentIndex != null && { parentIndex: m.parentIndex }),
    ...(m.parentTitle != null && { parentTitle: m.parentTitle }),
    // Ancestor keys — let the client build a full breadcrumb path (show/season)
    // for episodes reached without walking through those views (search, etc.).
    ...(m.parentRatingKey != null && { parentRatingKey: m.parentRatingKey }),
    ...(m.grandparentRatingKey != null && { grandparentRatingKey: m.grandparentRatingKey }),
    ...(m.grandparentTitle != null && { showTitle: m.grandparentTitle }),
    ...(m.grandparentThumb != null && { showThumb: `/api/plex/thumb${m.grandparentThumb}` }),
    ...(m.leafCount != null && { leafCount: m.leafCount }),
    ...(m.childCount != null && { childCount: m.childCount }),
    ...(m.summary != null && { summary: m.summary }),
    ...(m.duration != null && { duration: m.duration }),
  };
}

const SKIPPABLE_MARKER_TYPES = new Set(["intro", "credits"]);

/**
 * Normalize Plex markers for the client: keep only skippable types and convert
 * millisecond offsets to seconds, so the client can compare directly against
 * video.currentTime and seek without any unit arithmetic of its own.
 *
 * Always returns an array — libraries without intro detection simply yield [],
 * which the client renders as "no button" with no null handling. Degenerate
 * zero-length markers are dropped so the button can't flash on and instantly off.
 */
function mapMarkers(markers: PlexMarker[] | undefined): SkipMarker[] {
  if (!markers) return [];
  return markers
    .filter((m) => SKIPPABLE_MARKER_TYPES.has(m.type))
    .map((m) => ({
      type: m.type as "intro" | "credits",
      start: (m.startTimeOffset ?? 0) / 1000,
      end: (m.endTimeOffset ?? 0) / 1000,
    }))
    .filter((m) => Number.isFinite(m.start) && Number.isFinite(m.end) && m.end > m.start)
    .sort((a, b) => a.start - b.start);
}

/**
 * Reject paths with traversal sequences, double slashes, null bytes,
 * backslashes, or a query or fragment of their own.
 *
 * The query matters because plexUrl takes a path as a URL: a `?` inside one
 * starts a query Plex reads, with the bot's token beside it — an encoded `%3F`
 * in a thumbnail's path reached Plex as `/library/sections/1/refresh?force=1`.
 * No path the bot hands out has one; a thumbnail's size and an external
 * image's address are parameters of the request, not of its path.
 */
function isAllowedProxyPath(p: string): boolean {
  let decoded = p;
  let prev: string;
  do {
    prev = decoded;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return false;
    }
  } while (decoded !== prev);

  return (
    !/\.\./.test(decoded) &&
    !/\/\//.test(decoded) &&
    !decoded.includes("\0") &&
    !decoded.includes("\\") &&
    !/[?#]/.test(decoded)
  );
}

/**
 * What a segment request may ask Plex for: a playlist or a segment of one of
 * Plex's own transcode sessions, the only thing the playlists the bot hands out
 * ever name. Anything else was passed straight to Plex with the bot's token —
 * its settings, who is watching what, a library scan — and the answer handed
 * back to whoever asked.
 */
const SEGMENT_PATH_RE =
  /^\/video\/:\/transcode\/universal\/session\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:ts|m4s|mp4|m3u8)$/i;

const ALLOWED_THUMB_PREFIXES = ["/library/", "/photo/"];

function isAllowedThumbPath(p: string): boolean {
  return isAllowedProxyPath(p) && ALLOWED_THUMB_PREFIXES.some(prefix => p.startsWith(prefix));
}

/**
 * Guard for the external-artwork `?url=` on the thumb proxy — prevents it from
 * becoming an open image proxy. Relative Plex paths are resolved by the local
 * server (same safety as a normal thumb); absolute URLs must be Plex-hosted.
 *
 * VERIFY: if online results carry artwork on a non-Plex CDN, add its host here.
 */
function isAllowedExternalImage(u: string): boolean {
  if (u.startsWith("/")) return isAllowedThumbPath(u);
  try {
    // Any https source is fine: external art is fetched via images.plex.tv (see
    // fetchExternalImage), so our server only ever connects to that one host —
    // the source URL is just a param Plex's proxy resolves. This avoids an
    // ever-growing per-CDN allowlist while keeping our own SSRF surface to one host.
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

/** Downsize TMDB's multi-MB "original" posters before proxying, so Plex isn't
 *  asked to pull a huge source. Other CDNs already serve poster-sized art. */
function sizedExternalImage(url: string): string {
  return url.replace(/(image\.tmdb\.org\/t\/p\/)(original|w\d+)(\/)/, "$1w500$3");
}

/**
 * Fetch an external poster through Plex's public image proxy (images.plex.tv),
 * which fetches + resizes the source. This means one host handles every source
 * CDN (TMDB, TheTVDB, Amazon, fanart, …) — no per-CDN allowlist to chase — and
 * our server only ever connects to images.plex.tv. Sized to 320x480 to match
 * local library posters. No auth needed.
 */
async function fetchExternalImage(url: string): Promise<globalThis.Response> {
  const proxied =
    `https://images.plex.tv/photo?width=320&height=480&minSize=1&upscale=1` +
    `&url=${encodeURIComponent(sizedExternalImage(url))}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    return await fetch(proxied, {
      headers: { Accept: "image/*" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Rewrite Plex URLs in an m3u8 manifest to route through our proxy.
 *
 * Master manifests from Plex contain relative paths like:
 *   session/<id>/base/index.m3u8
 * These are relative to /video/:/transcode/universal/ on Plex, so we
 * rewrite them to /api/plex/hls/seg/video/:/transcode/universal/session/...
 *
 * Sub-manifests contain bare filenames like "00000.ts" which hls.js
 * resolves relative to the sub-manifest URL — these are left untouched.
 *
 * Nobody's token is in them: Safari's native player, which can only say who it
 * is in the address, has its own put on as they are sent (sendPlaylist).
 */
const TRANSCODE_PREFIX = "/video/:/transcode/universal/";

/**
 * Where a player asks for a segment: the /hls/seg route under a name ending
 * in .mp4, for the cache in front of the Activity. Discord's proxy is a
 * Cloudflare Worker, which reads through Cloudflare's cache, and Cloudflare
 * keeps only what a path's extension says it may — .mp4 and .js, not .ts,
 * .m4s or none. On 6 November the app's script through discordsays.com came
 * back MISS, then HIT, while every viewer's /hls/seg?p=… came to the bot. A
 * segment is the same bytes for every viewer of a stream (public, 5 minutes:
 * setSegmentCacheHeaders), so the first in each of Cloudflare's data centres
 * fetches it from here and the rest are handed Discord's copy. Its
 * Content-Type still says what it is.
 *
 * Not for playlists, which grow, nor for Safari's native player, whose URLs
 * carry its own token and would be a copy for each viewer.
 */
const EDGE_SEGMENT_ROUTE = "/api/plex/hls/seg.mp4";

function segProxyUrl(plexPath: string): string {
  // A segment at EDGE_SEGMENT_ROUTE, for Discord's cache to keep (see there).
  return `${plexPath.endsWith(".m3u8") ? "/api/plex/hls/seg" : EDGE_SEGMENT_ROUTE}?p=${encodeURIComponent(plexPath)}`;
}

function rewriteManifestUrls(m3u8: string, isSubManifest = false, baseDir = ""): string {
  let result = m3u8;

  const cleanPlexToken = (path: string) => path.replace(PLEX_TOKEN_REGEX, "");

  // Rewrite absolute Plex URLs (e.g. http://localhost:32400/video/...)
  PLEX_URL_REGEX.lastIndex = 0;
  result = result.replace(PLEX_URL_REGEX, (_match: string, path: string) =>
    segProxyUrl(cleanPlexToken(path)),
  );

  // Rewrite relative paths in the manifest.
  // Master manifests: prepend the Plex transcode prefix (e.g. session/<id>/base/index.m3u8)
  // Sub-manifests: prepend the sub-manifest's base directory (e.g. 00000.ts → full Plex path)
  RELATIVE_URL_REGEX.lastIndex = 0;
  const prefix = isSubManifest ? baseDir : TRANSCODE_PREFIX;
  result = result.replace(RELATIVE_URL_REGEX, (_match: string, path: string) =>
    segProxyUrl(`${prefix}${cleanPlexToken(path)}`),
  );

  return result;
}

/**
 * Stream a fetch response body to an Express response, with error logging, at
 * the player's pace: no more is read from Plex than the connection takes (a
 * player reading slowly used to have the whole body held in memory for it),
 * and none once the player has gone (it used to be read to the end regardless).
 */
export async function pipeBody(
  body: ReadableStream<Uint8Array> | null,
  res: Response,
): Promise<void> {
  if (!body) {
    res.end();
    return;
  }
  const reader = body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.writableEnded || res.destroyed) {
        await reader.cancel();
        break;
      }
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const go = () => {
            res.off("drain", go);
            res.off("close", go);
            resolve();
          };
          res.on("drain", go);
          res.on("close", go);
        });
      }
    }
    if (!res.writableEnded) res.end();
  } catch (err) {
    console.error("Stream pipe error:", err);
    await reader.cancel().catch(() => {});
    // Broken off, not ended: ended, a segment half here was a whole one to the
    // player and to Discord's cache, which gave it to everybody for five minutes.
    if (!res.writableEnded) res.destroy();
  }
}

/** Stop transcode sessions started by this server instance during graceful shutdown.
 *  Only affects sessions in our plexTranscodeKeys map; other Plex clients are untouched. */
export async function stopAllActiveSessions(): Promise<void> {
  stopAllFfmpegSessions("server shutting down");
  await reportAllStopped().catch(() => {});
  const entries = [...plexTranscodeKeys.entries()];
  for (const [sessionId, plexKey] of entries) {
    const ratingKey = sessionRatingKeys.get(sessionId) || null;
    try {
      // By Plex's own key, which the mapping still has here: see transcodeControl.
      const res = await transcodeControl("stop", sessionId);
      console.log("[Shutdown] Stopped transcode:", plexKey.substring(0, 8), "→", res.status);
    } catch {}
    markTranscodeStopped(sessionId);
    await notifyPlexStopped(ratingKey, sessionId).catch(() => {});
    await terminatePlexSession(plexKey).catch(() => {});
  }
}

export default router;
