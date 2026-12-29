/** What the admin API sends (packages/server/src/admin/data.ts), as the page reads it. */

export type Notes = Record<string, string | number>;

/** A viewer's play so far (admin/recorder.ts). */
export interface ViewerData {
  watchedS: number;
  httpBytes: number;
  /** From other viewers' players, and what theirs sent them: a play from before December 2026 only, when players still shared video. */
  p2pBytes?: number;
  upBytes?: number;
  edgeBytes: number;
  edgeHitBytes: number;
  botBytes: number;
  stalls: number;
  stalledMs: number;
  errors: number;
}

export interface Client {
  userId: string;
  username: string | null;
  role: "host" | "co-host" | "viewer";
  connected: boolean;
  watching: boolean;
  away: boolean;
  loading: boolean;
  joinedAt: number;
  variantKey: string | null;
  subtitleStreamId: number;
  quality: number;
  caps: string[];
  av1Encode: boolean;
  /** Its browser's user agent, as it gave it on joining (clients.ts clientName). */
  device?: string | null;
  /** While the admin page records. */
  data?: ViewerData;
  /**
   * What their player is doing, from its own log: stopped for data
   * ("buffering"), loading the start or after a seek, or playing (null).
   * Null when it hasn't said for half a minute.
   */
  player?: {
    stall: "buffering" | "start" | "seek" | "device" | null;
    sinceMs: number | null;
    /** Its last sample: how far from the room it is (null for the host), and how much it has downloaded ahead, seconds. */
    driftS?: number | null;
    aheadS?: number | null;
    /** Those over the last ten minutes: [time, drift, ahead]. */
    health?: Array<[number, number | null, number | null]>;
  } | null;
}

/** A stream made here, by ffmpeg: how fast and on what (server engine.ts ffmpegProgress). */
export interface StreamProgress {
  encode: boolean;
  state: "making" | "paused" | "giving way" | "made" | "failed";
  speedX: number;
  recentX: number | null;
  aheadS: number;
  cores: number | null;
  gpu: Array<{ engine: string; share: number }> | null;
}

export interface Stream {
  variantKey: string;
  hlsSessionId: string | null;
  audioStreamId: number;
  subtitleStreamId: number;
  quality: number;
  ownerUserId: string | null;
  sessionOffset: number;
  idleS: number | null;
  viewers: string[];
  isHostStream: boolean;
  engine: "ffmpeg" | "plex" | null;
  decision: "copy" | "transcode" | null;
  reason: string | null;
  summary: string;
  kbps: number | null;
  kbpsSource: string | null;
  plexTranscodeKey: string | null;
  plexClientId: string | null;
  notes: Notes;
  notesAt: number | null;
  /** Null for Plex's streams, which don't say. */
  progress?: StreamProgress | null;
}

export interface Room {
  id: string;
  ratingKey: string | null;
  title: string | null;
  playing: boolean;
  positionS: number;
  waiting: boolean;
  /** While it waits for the host's picture: what for ("a stream is starting", "a seek"…), and the host's track change behind it. */
  waitingWhy?: string | null;
  switching?: string | null;
  hostWaiting: boolean;
  stateAgeS: number;
  hostHeartbeatAgeS: number | null;
  hostVariantKey: string | null;
  hostSubtitleId: number;
  coHostIds: string[];
  queue: Array<{ ratingKey: string; title: string; type: string }>;
  held: boolean;
  heldFor: { hostUserId: string; guildId: string | null; channelId: string | null } | null;
  clients: Client[];
  away: Array<{ userId: string; ratingKey: string | null; variantKey: string; quality: number }>;
  discord: { guildId: string | null; channelId: string | null; hostUserId: string | null; startedAt: number | null };
  streams: Stream[];
  playId?: number | null;
  /** Names of people it mentions who have left it. */
  names?: Record<string, string>;
  /** Delivery over the last minutes: [time, server, Discord cache], bits a second. */
  flow?: { stepS: number; windowS: number; points: Array<[number, number, number]> } | null;
  /** What Discord's cache could have answered of its session so far, and did. */
  cache?: CacheUse | null;
  /** "Cast in this scene" for its title, where somebody in it has that on. */
  cast?: PlayCast | null;
  /** When everybody in it is sent out, by the time limit set for where it is; null for none. */
  endsAt?: number | null;
}

/** How far "Cast in this scene" is with a session's title, or was as it ended (packages/server/src/services/admin-hooks.ts CastInfo). */
export interface PlayCast {
  partId: number;
  state: "starting" | "scanning" | "ready" | "unavailable";
  why?: "animated" | "no-pictures" | "no-cast" | "failed";
  /** Its characters are what is recognized, and not actors. */
  anime: boolean;
  source: "film" | "plex" | "ffmpeg" | null;
  /** How much of the title was gone through, 0 to 1, and how much of that in an earlier session. */
  share: number;
  from: number;
  named: number;
  credited: number;
  pictures: number;
  firstMs: number | null;
  ms: number;
  workMs: number | null;
  /** When it was scanned, where that was before this session. */
  keptAt: number | null;
  /** When a player last asked, and whose players have. */
  at: number;
  users: string[];
}

/** What one viewer's player sent another's, by user id: a play from before December 2026. */
export interface Share {
  from: string;
  to: string;
  bytes: number;
}


/** A title's poster and running time (admin/titles.ts). */
export interface TitleInfo {
  ratingKey: string;
  type: string | null;
  title: string | null;
  show: string | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  durationS: number | null;
  poster: boolean;
  /** Its audio and subtitle tracks' names, by Plex stream id. */
  tracks?: Record<string, string>;
}

export interface Overview {
  at: number;
  totals: {
    rooms: number;
    people: number;
    watching: number;
    streams: number;
    copied: number;
    reencoded: number;
    feedKbps: number;
  };
  rooms: Room[];
  /** Whether there is a Cast page to show: the feature is on, or something was scanned while it was. */
  cast?: boolean;
}

export interface LogFile { name: string; bytes: number; modified: string }
export interface LogLine { n: number; at: string | null; level: "error" | "warn" | "info"; tag: string | null; client: string | null; text: string }
export interface LogResult { file: string | null; lines: LogLine[]; scanned: number; matched: number }

export interface SettingsView { system: Record<string, string | number | null> }

/** Of another setting: that it has this value, or one of these, or anything at all; or any or all of several. */
export type When = { name: string; is: string | string[] } | { name: string; filled: true } | { any: When[] } | { all: When[] };

/** A setting as the page shows and changes it (packages/server/src/services/settings-schema.ts). */
/** What a setting can be a list of, that only Plex knows. */
export type PlexKind = "library" | "collection" | "title";
export interface PlexChoice {
  key: string;
  name: string;
  detail: string;
}

export interface SettingField {
  name: string;
  group: string;
  label: string;
  help: string;
  /** What an administrator has to know before turning it on: always shown. */
  caution?: string;
  /** How to get its value, one step after another. */
  steps?: string[];
  link?: { text: string; url: string };
  required?: boolean;
  whenEmpty?: string;
  only?: When;
  /** Belongs to the one over it. */
  nested?: true;
  /** The heading it stands under within its group; one without goes on under the last. */
  section?: string;
  check?: string;
  type: "text" | "url" | "secret" | "number" | "switch" | "choice" | "ids" | "plex" | "serverUsers" | "serverHours" | "size" | "paths";
  placeholder?: string;
  unit?: string;
  min?: number;
  max?: number;
  whole?: boolean;
  words?: Record<string, string>;
  standard?: string | number | boolean;
  choices?: Array<{ value: string; label: string; only?: When }>;
  of?: "server" | "user" | PlexKind;
  /** In the page's own terms: "on" and "off", megabits, days. Keys and tokens in full. */
  value: string;
  set: boolean;
  /** Given in the compose file too, and whether that is the value used. */
  compose: null | "used" | "overridden";
}
/** The lists of who may start the activity (Settings, Access), and who tried and couldn't. A list whose limit is off is null. */
export interface AccessLists {
  servers: string[] | null;
  /** The servers limited to users of their own, and who they are. */
  serverUsers: Record<string, string[]>;
  /** For how many hours one may run in each of those that has a limit. */
  serverHours: Record<string, number>;
  /** In every server, whatever is limited: there while anything is. */
  everyServer: string[] | null;
  /** For a user, the servers they may start it in besides, whatever is limited there. */
  userServers: Record<string, string[]>;
  personal: string[] | null;
  personalChats: "off" | "everyone" | "members" | "users";
  /** `personal`: in a personal chat. With neither that nor a server, it isn't known where. */
  turnedAway: Array<{ userId: string; username: string | null; guildId: string | null; guildName: string | null; personal: boolean; times: number; lastAt: number }>;
}
export type AccessList = "servers" | "everyServer" | "personal";
export interface ConfigView {
  groups: Array<{ id: string; title: string; about: string; settings: SettingField[] }>;
  /** Required and still empty: the Activity waits for them. */
  missing: string[];
  /** The saved settings couldn't be read: the Activity waits for the ones shown to be confirmed. */
  lost: boolean;
  passwordSetAt: number | null;
  container: Array<{ name: string; label: string; standard: string; value: string | null }>;
}

// ─── The history (packages/server/src/admin/recorder.ts) ─────────

export interface Play {
  id: number;
  roomId: string;
  ratingKey: string;
  title: string | null;
  guildId: string | null;
  channelId: string | null;
  hostUserId: string | null;
  hostName: string | null;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  endBy: string | null;
  /** How it ended, where known: "finished", "closed", "next episode", "co-host", … */
  endCause?: string | null;
  startPosS: number | null;
  lastPosS: number | null;
  playedS: number;
  peakViewers: number;
  /** The title's length, seconds, once Plex has said. */
  durationS?: number | null;
  /** Where it stopped, of the title's length, 0 to 1; null when the length isn't known. */
  progress?: number | null;
  /** What it played of what was left of the title when it started, 0 to 1 (the server's engagementOf). */
  share?: number | null;
  /** How far it got, in a word (the server's engagementOf). */
  engagement?: Engagement | null;
}

export type Engagement = "watching" | "watched" | "engaged" | "sampled" | "abandoned";

export interface PlaySummary extends Play {
  viewers: number;
  names: string[];
  streams: number;
  reencoded: number;
  bytes: number;
  botBytes: number;
  cacheBytes: number;
  p2pBytes: number;
  stalls: number;
  /** What Discord's cache could have answered, and did (CacheUse); null for a session from before they were counted. */
  cacheableBytes?: number | null;
  cachedBytes?: number | null;
  /** Everything received as that was counted, and what of it came from the cache. */
  receivedBytes?: number | null;
  fromCacheBytes?: number | null;
}

/**
 * What Discord's cache could have answered of a session, and did. Of each
 * segment viewers who share a cache received, everything but one copy could
 * have come from it; what did, counts up to that
 * (packages/server/src/admin/recorder.ts CacheUse).
 */
export interface CacheUse {
  gotBytes: number;
  hitBytes: number;
  cacheableBytes: number;
  cachedBytes: number;
  /** Those who share, by stream; then viewers who share with nobody, a group each. */
  groups: Array<{
    variantKey: string;
    viewers: Array<{ userId: string; colos: string[]; gotBytes: number; hitBytes: number }>;
    gotBytes: number;
    hitBytes: number;
    cacheableBytes: number;
    cachedBytes: number;
  }>;
}

/** A subtitle a viewer had on, by Plex stream id (0 for none), and the seconds they watched with it. */
export interface SubtitleUse {
  id: number;
  watchedS: number;
}

export interface PlayViewer extends ViewerData {
  userId: string;
  username: string | null;
  role: string | null;
  firstSeen: number;
  lastSeen: number;
  /** Their subtitles in the order first used; null when not recorded (before December 2026). */
  subtitles?: SubtitleUse[] | null;
}

export interface PlayStream {
  id: number;
  hlsSessionId: string;
  variantKey: string | null;
  engine: string | null;
  decision: string | null;
  reason: string | null;
  summary: string | null;
  audioStreamId: number | null;
  subtitleStreamId: number | null;
  quality: number | null;
  ownerUserId: string | null;
  offsetS: number | null;
  kbps: number | null;
  notes: Notes;
  startedAt: number;
  endedAt: number | null;
  peakViewers: number;
}

export interface PlayEvent {
  id: number;
  at: number;
  kind: string;
  userId: string | null;
  username: string | null;
  posS: number | null;
  detail: Record<string, unknown> | null;
}

/** Where in the title the room was: [time, position in seconds (below 0: a break), playing 1 or 0]. */
export type TrackPoint = [number, number, number];

export interface PlayDetail {
  play: Play;
  viewers: PlayViewer[];
  streams: PlayStream[];
  events: PlayEvent[];
  /** Each viewer's last joins, client switches and role changes in the room before the session opened. */
  lead?: PlayEvent[];
  /** The room's position over the session. */
  track?: TrackPoint[];
  /** What of the title each viewer watched: [from, to] in seconds of it, by user id. */
  watched?: Record<string, Array<[number, number]>>;
  /** What each viewer's player sent another's, most first: a play from before December 2026. */
  shares?: Share[];
  /** What its players had, minute by minute: [minute's start, server, Discord's cache, other viewers (an old play's)] bytes. */
  flow?: Array<[number, number, number, number]>;
  /** Each viewer's own position over the session, by user id. */
  positions?: Record<string, TrackPoint[]>;
  /** Each viewer's player every 10 seconds, by user id (sessions recorded from this version on). */
  health?: Record<string, HealthPoint[]>;
  /** How long each step of preparing the title and its streams took. */
  processing?: ProcessingStep[];
  /** What Discord's cache could have answered, and did; null for a session from before they were counted. */
  cache?: CacheUse | null;
  /** "Cast in this scene" for its title; null where nobody had that on. */
  cast?: PlayCast | null;
}

/**
 * A viewer's player at one sample: [time, offset from the room in seconds (null for the host), downloaded
 * ahead in seconds, browser buffer in seconds, bytes from the server, from Discord's cache, from other
 * viewers and sent to them since the sample before, frames shown, frames dropped, memory in MB, peers,
 * playback rate].
 */
export type HealthPoint = [number, number | null, number | null, number | null, number, number, number, number,
  number | null, number | null, number | null, number | null, number | null];

export type ProcessingKind = "probe" | "stream setup" | "first segment" | "whole file" | "stream failed" | "subtitle"
  | "subtitle window" | "picture subtitle" | "sidecar" | "previews" | "cast names" | "cast scan";

export interface ProcessingStep {
  id: number;
  at: number;
  kind: ProcessingKind | string;
  hlsSessionId: string | null;
  ms: number;
  ok: boolean;
  detail: Record<string, unknown>;
}

/** The server's load over a period, a step at a time. */
export interface SystemLoad {
  from: number;
  to: number;
  stepMs: number;
  cores: number;
  memTotalMb: number;
  points: Array<{ at: number; cpuPct: number | null; cpuMaxPct: number | null; botCpuPct: number | null; memPct: number | null;
    memMaxPct: number | null; rssMb: number | null; load1: number | null; streams: number; encodes: number; viewers: number; sentBps: number }>;
}

export interface PersonSummary extends ViewerData {
  userId: string;
  username: string | null;
  firstSeen: number;
  lastSeen: number;
  plays: number;
  hosted: number;
  launches: number;
  requests: number;
  lastTitle: string | null;
}

export interface PersonPlay extends Play, ViewerData {
  role: string | null;
  firstSeen: number;
  lastSeen: number;
}

export interface TitleRequest {
  id: number;
  at: number;
  userId: string | null;
  username: string | null;
  mediaType: string;
  tmdbId: number;
  seasons: number[] | "all" | null;
  title: string | null;
  outcome: string;
  status: number | null;
  error: string | null;
  /** What Seerr says of it now; null when it couldn't be asked. */
  current?: { mediaStatus: number | null; requestStatus: number | null } | null;
}

export interface PersonPlace {
  guildId: string | null;
  channelId: string | null;
  launches: number;
  joins: number;
  first: number;
  last: number;
}

export interface PersonDetail {
  person: PersonSummary;
  plays: PersonPlay[];
  requests: TitleRequest[];
  places: PersonPlace[];
  /** Every client they were seen on, latest first, with what its player plays. */
  clients?: Array<{ device: string; caps: string[] | null; av1Encode: boolean; first: number; last: number; sessions: number }>;
  /** Seconds as host, co-host and viewer, in all their sessions. */
  roleS?: { host: number; coHost: number; viewer: number };
}

export interface PlaceChannel {
  guildId: string | null;
  channelId: string | null;
  launches: number;
  joins: number;
  people: number;
  names: Array<{ userId: string; username: string | null }>;
  plays: number;
  playedS: number;
  first: number | null;
  last: number | null;
}

export interface PlaceGuild extends Omit<PlaceChannel, "channelId" | "names"> {
  channels: PlaceChannel[];
  /** When the bot was added to it, and when not, newest first; empty where that isn't known. */
  installs: InstallPeriod[];
}
/** The servers the bot is added to: found so at `from`, and known not to be at `since`, the same where Discord said when. */
export interface AddedServers {
  /** Discord listed them all: with a bot token. Without, those somebody has opened the activity in are known. */
  complete: boolean;
  servers: Array<{ guildId: string; members: number | null; from: number | null; since: number | null }>;
}
/** How it was in a server for a time (packages/server/src/admin/installs.ts). */
export interface InstallPeriod {
  /** Null is since ever, and `to` null until now. */
  from: number | null;
  to: number | null;
  /** Null: from before it was first looked at. */
  added: boolean | null;
  /** When it was last known to be otherwise: the same as `from` where Discord said the time. */
  since: number | null;
  visits: number;
  sessions: number;
}

export interface UsageRow {
  id: number;
  at: number;
  kind: string;
  roomId: string | null;
  userId: string | null;
  username: string | null;
  guildId: string | null;
  channelId: string | null;
}

/** What came of a visit: let in and watched something, or nothing; turned away; an error; gone before they were in; or not through Discord. */
export type VisitResult = "watched" | "idle" | "refused" | "failed" | "unfinished" | "outside";

/** Somebody opening the activity (packages/server/src/admin/visits.ts). */
export interface Visit {
  id: number;
  at: number;
  lastAt: number;
  enteredAt: number | null;
  result: VisitResult;
  /** In a room now. */
  here: boolean;
  /** Not through Discord. */
  direct: boolean;
  signedIn: boolean;
  userId: string | null;
  username: string | null;
  /** Whether the Users page has them. */
  known: boolean;
  guildId: string | null;
  personal: boolean;
  channelId: string | null;
  roomId: string | null;
  /** The last thing they were told instead of being let in, or as they were put out. */
  code: string | null;
  message: string | null;
  saidAt: number | null;
  tries: number;
  agent: string | null;
  ip: string | null;
  country: string | null;
  requests: number;
  served: boolean;
  paths: string[];
  watchedS: number;
  titles: Array<{ playId: number; title: string | null; watchedS: number }>;
}
export interface VisitPage {
  visits: Visit[];
  /** By the other filters. */
  results: Record<VisitResult, number>;
  servers: Array<{ guildId: string; visits: number }>;
  users: Array<{ userId: string; username: string | null; visits: number }>;
}

export interface CacheItem {
  name: string;
  title: string | null;
  ratingKey: string | null;
  bytes: number | null;
  at: number | null;
  detail?: string;
}

export interface CacheView {
  id: string;
  name: string;
  what: string;
  where: string;
  bytes: number;
  limitBytes: number | null;
  items: number;
  kept: string;
  list: CacheItem[];
  listNote: string | null;
}

export interface CacheSums {
  plays?: number;
  httpBytes: number;
  edgeBytes: number;
  edgeHitBytes: number;
  botBytes: number;
  hitShare: number | null;
}

export interface CachesResult {
  at: number;
  caches: CacheView[];
  discord: {
    day: CacheSums;
    week: CacheSums;
    all: CacheSums;
    titles: Array<CacheSums & { ratingKey: string; title: string | null }>;
  } | null;
}

// ─── Graphs and the history file ────────────────────────────────

export interface GraphDay {
  /** The date, written as its midnight in UTC: a day in the time zone asked for, not an instant. */
  day: number;
  plays: number;
  playedS: number;
  peakViewers: number;
  people: number;
  watchedS: number;
  httpBytes: number;
  edgeBytes: number;
  edgeHitBytes: number;
  botBytes: number;
  stalls: number;
  stalledMs: number;
  errors: number;
  streams: number;
  copies: number;
  reencodes: number;
  requests: number;
  launches: number;
  /** What the bot's port sent, and its busiest minute in kilobits a second. */
  sentBytes: number;
  peakKbps: number;
  /** What Discord's cache could have answered of the sessions started then, and did (CacheUse). */
  cacheableBytes: number;
  cachedBytes: number;
}

/** The bot's upload over minutes something played. */
export interface UploadRates {
  minutes: number;
  avgKbps: number | null;
  p95Kbps: number | null;
  peakKbps: number | null;
  /** Over whole minutes of one stream: what was sent over that stream's bitrate. */
  perStream: number | null;
  perStreamMinutes: number;
}

export interface Graphs {
  /** Sessions by how far they got through their title; unknown where its length isn't known. */
  engagement?: Record<Engagement | "unknown", number>;
  /** How long each processing step took, by transcode or not where that is said. */
  processing?: Array<{ kind: string; encode: boolean | null; count: number; failed: number; avgMs: number | null; p50Ms: number | null;
    p95Ms: number | null; maxMs: number | null }>;
  /** The median time from ffmpeg starting to its first segment, bucket by bucket. */
  processingDays?: Array<{ day: number; way: "copy" | "transcode"; p50Ms: number; count: number }>;
  /** Sessions and watch time by Discord server, bucket by bucket. */
  serverDays?: Array<{ day: number; guildId: string | null; plays: number; watchedS: number }>;
  /** Requests by outcome, bucket by bucket. */
  requestDays?: Array<{ day: number; outcome: string; requests: number }>;
  days: number;
  lastHours: number | null;
  /** What each of `daily` is: a day, or an hour for three days or less. */
  bucket: "day" | "hour";
  /** The time zone its days, hours and weekdays are in. */
  zone: string;
  from: number;
  to: number;
  totals: Omit<GraphDay, "day" | "peakViewers"> & { hitShare: number | null };
  daily: GraphDay[];
  hours: Array<{ hour: number; plays: number; playedS: number }>;
  weekdays: Array<{ weekday: number; plays: number; playedS: number }>;
  titles: Array<{ ratingKey: string; title: string | null; plays: number; people: number; watchedS: number }>;
  people: Array<{ userId: string; username: string | null; plays: number; watchedS: number; bytes: number }>;
  servers: Array<{ guildId: string | null; plays: number; people: number; watchedS: number }>;
  reasons: Array<{ reason: string; streams: number }>;
  reasonDays?: Array<{ day: number; reason: string; streams: number }>;
  heat?: Array<{ weekday: number; hour: number; plays: number; playedS: number }>;
  clients?: Array<{ device: string | null; sessions: number; people: number; watchedS: number; stalls: number; stalledMs: number;
    ownStreams: number; transcoded: number }>;
  problems?: Array<{ ratingKey: string; title: string | null; shortSound: number; earlyEnd: number; burned: number; toneMapped: number;
    sessions: number; lastAt: number; lastPlayId: number | null }>;
  upload: UploadRates & {
    since: number | null;
    sentBytes: number;
    allMinutes: number;
    peakAt: number | null;
    byViewers: Array<UploadRates & { viewers: number }>;
  };
}

/** Discord servers' and channels' names, by id. */
export interface PlaceNames {
  guilds: Record<string, string>;
  channels: Record<string, string>;
  /** Channels' Discord types, where an Activity in them said: 0 text, 2 voice, 13 stage, … */
  channelTypes?: Record<string, number>;
  /** By server, each time the bot was found added to it or not, oldest first: when, whether added from then on, and when it was last known to be otherwise. */
  installs?: Record<string, Array<[at: number, added: 0 | 1, since: number | null]>>;
}

export interface HistorySummary {
  path: string;
  bytes: number;
  plays: number;
  open: number;
  events: number;
  usage: number;
  visits: number;
  requests: number;
  people: number;
  first: number | null;
  last: number | null;
}

export interface TrimCounts {
  before: number;
  plays: number;
  events: number;
  usage: number;
  visits: number;
  requests: number;
  people: number;
}

/** A title looked at for "Cast in this scene" (server admin/cast.ts). */
export interface CastTitle { partId: number; ratingKey: string; showKey: string | null; title: string; at: number; named: number; credited: number; unnamed: number; anime?: true }
export interface CastTitles {
  on: boolean;
  total: number;
  titles: CastTitle[];
  now: Array<{ partId: number; ratingKey: string; title: string; state: "starting" | "scanning" | "ready" | "unavailable"; share: number; watched: boolean }>;
}
/** Somebody told apart in it, by their place in what was kept. */
export interface CastFace { index: number; person: number | null; shown: boolean; sure: number; seconds: number; byHand: boolean; samples: number; from: number | null; heard?: true }
export interface CastOfTitle extends CastTitle { source: "film" | "plex" | "ffmpeg"; pictures: number; tookMs: number; members: Array<{ name: string; role: string | null }>; found: CastFace[] }
