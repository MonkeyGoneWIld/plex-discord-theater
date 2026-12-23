/**
 * Every setting the dashboard can change: what it is called, what it takes,
 * and what to say to someone who asks what it is for.
 *
 * A setting keeps the name and the form it has always had in the environment
 * (kilobits, milliseconds, "0" or "off"), so a compose file still works and
 * the code that reads it is the same. The page shows it in the units a
 * person would choose (`scale`), and on or off for a switch.
 *
 * The words here are the page's own: plain, professional, and short. `help`
 * is shown when someone asks for it, not before.
 */

export type SettingGroup =
  | "connection" | "access" | "titles" | "streaming" | "engine" | "storage" | "logs" | "advanced";

export const SETTING_GROUPS: ReadonlyArray<{ id: SettingGroup; title: string; about: string }> = [
  { id: "connection", title: "Connection", about: "How the bot reaches Discord and your Plex server." },
  { id: "access", title: "Access", about: "Who can use the activity, and where." },
  { id: "titles", title: "Titles and requests", about: "Services that add details, missing episodes and requests." },
  { id: "streaming", title: "Streaming", about: "Quality, bitrates and subtitles. Changes apply to streams started afterwards." },
  { id: "engine", title: "FFmpeg engine", about: "Streams made by this server instead of by Plex. Changes apply to streams started afterwards." },
  { id: "storage", title: "Caches", about: "Artwork and title pages kept ready." },
  { id: "logs", title: "Logs", about: "What is written to the log files, and for how long." },
  { id: "advanced", title: "Advanced", about: "Integrations and maintenance." },
];

/** Of another setting: that it has this value, or one of these, or (`filled`) anything at all; or any or all of several. */
export type When = { name: string; is: string | readonly string[] } | { name: string; filled: true } | { any: readonly When[] } | { all: readonly When[] };

interface Common {
  name: string;
  group: SettingGroup;
  label: string;
  /** Shown when asked for: what it does, and where to get it. */
  help: string;
  link?: { text: string; url: string };
  required?: boolean;
  /** What is used when it is empty, in words, for the field to show. */
  whenEmpty?: string;
  /** Only means anything while this holds of other settings. */
  only?: When;
  /** Belongs to the one over it, and is shown in under it. */
  nested?: true;
  /** The heading it stands under within its group; one without goes on under the last. */
  section?: string;
  /** Can be tried from the page (settings-checks.ts), by this name. */
  check?: "discord" | "plex" | "plexAccount" | "tmdb" | "tvdb" | "seerr" | "bot";
}
export type SettingDef = Common & (
  | { type: "text"; placeholder?: string; pattern?: RegExp; wrong?: string }
  | { type: "url"; placeholder?: string; https?: boolean }
  | { type: "secret" }
  | { type: "number"; unit?: string; min: number; max: number; scale?: number; whole?: boolean; standard?: number; words?: Record<string, string> }
  /** `on` and `off` are what the environment has for each. */
  | { type: "switch"; on: string; off: string; standard: boolean }
  | { type: "choice"; choices: ReadonlyArray<{ value: string; label: string; only?: Common["only"] }>; standard: string }
  /** Discord IDs, one after another. */
  | { type: "ids"; of: "server" | "user" }
  /** A size with a unit in the environment ("10G"), gigabytes on the page. */
  | { type: "size"; standard: number; min: number; max: number }
  /** Pairs of paths: "from=>to", comma separated. */
  | { type: "paths" }
);

const DAY_MS = 86_400_000;
const PORTAL = { text: "Discord Developer Portal", url: "https://discord.com/developers/applications" };
const engine = { name: "PLAYBACK_ENGINE", is: "ffmpeg" };
const serversLimited = { name: "LIMIT_SERVERS", is: "on" };
const usersLimited = { name: "LIMIT_USERS", is: "on" };
const COPY_ID = "To copy an ID, turn on Developer Mode in Discord under Settings, Advanced, then right click";

/** Who may start the activity in a personal chat: a direct message or a group call. */
export type PersonalChats = "off" | "everyone" | "members" | "users";
/** What the setting says, as a word or as any other switch would have it. Null where it says nothing; anything else is off. */
export function personalChatsWord(value: string | undefined): PersonalChats | null {
  const v = (value ?? "").trim().toLowerCase();
  if (!v) return null;
  if (v === "members" || v === "users") return v;
  return ["everyone", "1", "on", "true", "yes"].includes(v) ? "everyone" : "off";
}

export const SETTINGS: readonly SettingDef[] = [
  // ── Connection ────────────────────────────────────────────────
  {
    name: "DISCORD_CLIENT_ID", group: "connection", label: "Discord application ID", type: "text", required: true, check: "discord",
    pattern: /^\d{17,20}$/, wrong: "An application ID is 17 to 20 digits",
    help: "Identifies your Discord application. Open your application in the Developer Portal and copy the Application ID from General Information.",
    link: PORTAL,
  },
  {
    name: "DISCORD_CLIENT_SECRET", group: "connection", label: "Discord client secret", type: "secret", required: true, check: "discord",
    help: "Lets the bot sign people in with Discord. Open your application in the Developer Portal, go to OAuth2 and select Reset Secret to receive a new one. Discord shows it once.",
    link: PORTAL,
  },
  {
    name: "REDIRECT_URI", group: "connection", label: "Public address", type: "url", https: true, required: true,
    placeholder: "https://theater.example.com",
    help: "The public HTTPS address that leads to this server. It must match the address in URL Mappings and the redirect under OAuth2 in the Developer Portal.",
    link: PORTAL,
  },
  {
    name: "ALLOWED_ORIGINS", group: "connection", label: "Other allowed addresses", type: "text",
    whenEmpty: "The public address only",
    help: "Addresses whose pages may call this server, separated by commas. The public address is always allowed, so most servers can leave this empty.",
  },
  {
    name: "PLEX_URL", group: "connection", label: "Plex address", type: "url", required: true, check: "plex",
    placeholder: "http://192.168.1.10:32400",
    help: "Your Plex server as this container reaches it. Use its local network address and port 32400. Localhost refers to the container itself and does not work.",
  },
  {
    name: "PLEX_TOKEN", group: "connection", label: "Plex server token", type: "secret", required: true, check: "plex",
    help: "Gives the bot access to your Plex library. Plex explains how to find it: open any title in Plex Web, choose Get Info, then View XML, and copy the token at the end of the address.",
    link: { text: "Finding a Plex token", url: "https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/" },
  },
  {
    name: "PLEX_ACCOUNT_TOKEN", group: "connection", label: "Plex account token", type: "secret", check: "plexAccount",
    whenEmpty: "The server token",
    help: "The server owner's plex.tv token. It provides descriptions for titles that are not in your library and signs the bot in to Seerr. The server token is rejected by these services.",
    link: { text: "Finding a Plex token", url: "https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/" },
  },

  // ── Access ────────────────────────────────────────────────────
  {
    name: "LIMIT_SERVERS", group: "access", section: "In Discord servers", label: "Limit servers", type: "switch", on: "1", off: "0", standard: false,
    help: "When off, the activity can be used in any Discord server. When on, it can only be used in the servers you list, and in none while the list is empty.",
  },
  {
    // Whose members may start it in personal chats, too: in use for that with the limit off.
    name: "ALLOWED_GUILD_IDS", group: "access", label: "Allowed servers", type: "ids", of: "server", nested: true,
    only: { any: [serversLimited, { name: "PERSONAL_CHATS", is: "members" }] },
    whenEmpty: "No servers are listed yet",
    help: `The Discord servers where the activity can be used. You can also allow a server from the Discord Servers page. ${COPY_ID} the server and select Copy Server ID.`,
  },
  {
    name: "LIMIT_USERS", group: "access", label: "Limit users", type: "switch", on: "1", off: "0", standard: false,
    help: "When off, everyone in a server can start the activity there. When on, only the users you list can start it, and nobody can while the list is empty. Once it has started, everyone in the same place can join.",
  },
  {
    name: "ALLOWED_USER_IDS", group: "access", label: "Allowed users", type: "ids", of: "user", nested: true, only: usersLimited,
    whenEmpty: "No users are listed yet",
    help: `The users who can start the activity in a server. When servers are limited as well, this applies in the allowed servers. You can also allow a user from the Users page. ${COPY_ID} the user and select Copy User ID.`,
  },
  {
    name: "ANY_SERVER_USER_IDS", group: "access", label: "Users allowed in every server", type: "ids", of: "user", only: { any: [serversLimited, usersLimited] },
    whenEmpty: "None",
    help: "Optional, for exceptions to the limits above. These users can start the activity in every server, including servers that are not listed. Everyone there can join, and the activity continues after the person who started it leaves, until the last person has left.",
  },
  {
    name: "ALLOWED_USER_SESSION_HOURS", group: "access", label: "Time limit in servers that are not listed", type: "number", unit: "hours", nested: true,
    min: 1, max: 720, whole: true, standard: 72, only: { all: [serversLimited, { name: "ANY_SERVER_USER_IDS", filled: true }] },
    help: "How long an activity can run in a server that is not listed. When the time is up, everyone is told that the session has timed out and that the activity must be restarted. Allowed servers and personal chats have no limit.",
  },
  {
    name: "PERSONAL_CHATS", group: "access", section: "In personal chats", label: "Who can start it in personal chats", type: "choice", standard: "everyone",
    choices: [
      { value: "everyone", label: "Everyone" },
      { value: "members", label: "Members of the allowed servers", only: serversLimited },
      { value: "users", label: "Only selected users" },
      { value: "off", label: "Nobody" },
    ],
    help: "Personal chats are direct messages and group calls. Once the activity has started, everyone in the chat can join. Select Nobody to turn it off in personal chats.",
  },
  {
    name: "PERSONAL_CHAT_USER_IDS", group: "access", label: "Users allowed in personal chats", type: "ids", of: "user", nested: true, only: { name: "PERSONAL_CHATS", is: ["users", "members"] },
    whenEmpty: "No users are listed yet",
    help: "These users can start the activity in any direct message or group call. They are separate from the users allowed in servers.",
  },
  {
    name: "HOST_REQUESTS", group: "access", section: "Host and security", label: "Host requests", type: "switch", on: "on", off: "off", standard: true,
    help: "Lets viewers ask for the host role when the host is away. The host can decline, and the role passes on if there is no answer.",
  },
  {
    name: "DISCORD_PROXY_AUTH", group: "access", label: "Require requests through Discord", type: "switch", on: "require", off: "", standard: false,
    help: "Accepts only requests signed by Discord, so the activity cannot be opened from a browser outside Discord. Turn on Proxy Authentication for your application in the Developer Portal first. Without it, nobody can connect.",
    link: PORTAL,
  },
  {
    name: "DISCORD_PUBLIC_KEY", group: "access", label: "Discord public key", type: "text",
    pattern: /^[0-9a-f]{64}$/i, wrong: "A public key is 64 characters, 0 to 9 and a to f", whenEmpty: "Read from Discord",
    help: "Used to check Discord's signature on each request. It is read from Discord automatically. Enter it only if this server cannot reach Discord. It is under General Information in the Developer Portal.",
    link: PORTAL,
  },
  {
    name: "DISCORD_BOT_TOKEN", group: "access", label: "Discord bot token", type: "secret", check: "bot",
    help: "Optional. Lets the server confirm with Discord that an activity is real and that the person joining is in it. Open Bot in the Developer Portal and select Reset Token to receive one.",
    link: PORTAL,
  },

  // ── Titles and requests ───────────────────────────────────────
  {
    name: "TMDB_API_KEY", group: "titles", label: "TMDB API key", type: "secret", check: "tmdb",
    help: "Adds collections, similar titles and cast pages. Create a free account at TMDB, open Settings, then API, and copy the API Key.",
    link: { text: "TMDB API settings", url: "https://www.themoviedb.org/settings/api" },
  },
  {
    name: "TVDB_API_KEY", group: "titles", label: "TheTVDB API key", type: "secret", check: "tvdb",
    whenEmpty: "Episode lists from TMDB",
    help: "Lists the episodes missing from a season with the same numbering Sonarr uses. Request a free project key from TheTVDB.",
    link: { text: "TheTVDB API information", url: "https://thetvdb.com/api-information" },
  },
  {
    name: "TVDB_PIN", group: "titles", label: "TheTVDB PIN", type: "secret", check: "tvdb",
    help: "Needed only for a subscriber key. Project keys have no PIN.",
  },
  {
    name: "SEERR_URL", group: "titles", label: "Seerr address", type: "url", check: "seerr", placeholder: "http://192.168.1.10:5055",
    whenEmpty: "Requests are off",
    help: "Your Overseerr or Jellyseerr address. It adds a Request button to titles that are not in your library. Requests are made with the Plex account token above.",
  },

  // ── Streaming ─────────────────────────────────────────────────
  {
    name: "DIRECT_STREAM", group: "streaming", label: "Send the original video", type: "switch", on: "1", off: "0", standard: true,
    help: "Sends a file's own video, unchanged, to devices that can play it. This gives the best picture with the least work for the server. When off, every title is transcoded.",
  },
  {
    name: "DIRECT_STREAM_MAX_KBPS", group: "streaming", label: "Highest bitrate for original video", type: "number", unit: "Mbps", scale: 1000,
    min: 1, max: 1000, standard: 100,
    help: "Files with a higher average bitrate are transcoded instead. Each viewer receives the full bitrate, so choose a value your upload speed can carry for the usual number of viewers.",
  },
  {
    name: "VIDEO_BITRATE_KBPS", group: "streaming", label: "Transcode bitrate", type: "number", unit: "Mbps", scale: 1000, min: 0.3, max: 400, standard: 20,
    help: "The average bitrate of a transcoded stream. A higher value gives a better picture and uses more upload for each viewer.",
  },
  {
    name: "VIDEO_PEAK_BITRATE_KBPS", group: "streaming", label: "Transcode peak bitrate", type: "number", unit: "Mbps", scale: 1000, min: 0.3, max: 1000, standard: 200,
    help: "The highest bitrate a transcoded stream may reach in demanding scenes.",
  },
  {
    name: "HEVC_TRANSCODE", group: "streaming", label: "Transcode to HEVC", type: "switch", on: "1", off: "0", standard: true,
    help: "HEVC looks better than H.264 at the same bitrate. It is used only for devices that can play it. With Plex, it needs Plex Pass, a supported GPU and HEVC encoding turned on in Plex's transcoder settings.",
  },
  {
    name: "AV1_TRANSCODE", group: "streaming", label: "Transcode to AV1", type: "switch", on: "1", off: "0", standard: true, only: engine,
    help: "Used by the FFmpeg engine for devices that play AV1 in hardware, when this server's GPU can encode it.",
  },
  {
    name: "STYLED_SUBTITLES", group: "streaming", label: "Styled subtitles", type: "switch", on: "on", off: "off", standard: true,
    help: "Draws ASS subtitles with their own fonts, colours and positions. When off, they are shown as plain lines in each viewer's chosen style.",
  },
  {
    name: "SUBTITLE_PREFETCH", group: "streaming", label: "Prepare subtitles in advance", type: "switch", on: "1", off: "0", standard: true,
    help: "Reads up to three of a title's subtitles before anyone selects them, so switching is immediate. Turn it off if your disks are slow.",
  },
  {
    name: "DIRECT_STREAM_MEMORY_MB", group: "streaming", label: "Memory for original video", type: "number", unit: "MB", min: 64, max: 1_048_576, whole: true, standard: 6144,
    help: "Memory shared by every stream that sends the original video. The remainder of each stream is kept on disk.",
  },
  {
    name: "TRANSCODE_CACHE_MB", group: "streaming", label: "Memory for transcoded video", type: "number", unit: "MB", min: 64, max: 1_048_576, whole: true, standard: 2048,
    help: "Memory shared by every transcoded stream. Plex keeps the remainder on its own disk.",
  },

  // ── The FFmpeg engine ─────────────────────────────────────────
  {
    name: "PLAYBACK_ENGINE", group: "engine", label: "Playback engine", type: "choice", standard: "plex",
    choices: [{ value: "plex", label: "Plex" }, { value: "ffmpeg", label: "FFmpeg, in this container" }],
    help: "Plex makes every stream by default and needs nothing extra. FFmpeg makes them here from your files, which gives faster seeking, HDR and seek bar previews. It needs your library mounted in this container, and a GPU mapped in for transcoding.",
  },
  {
    name: "MEDIA_PATH_MAP", group: "engine", label: "Library paths", type: "paths", only: engine, whenEmpty: "The same paths Plex uses",
    help: "Needed only when your library is mounted here at a different path than in Plex. Give the path Plex uses and the path in this container.",
  },
  {
    name: "FFMPEG_HWACCEL", group: "engine", label: "Hardware encoding", type: "choice", standard: "auto", only: engine,
    choices: [
      { value: "auto", label: "Automatic" }, { value: "qsv", label: "Intel Quick Sync" }, { value: "vaapi", label: "VAAPI" },
      { value: "nvenc", label: "NVIDIA NVENC" }, { value: "none", label: "CPU only" },
    ],
    help: "Automatic tries Intel Quick Sync, then VAAPI, and uses the CPU when neither works. Choose NVENC for an NVIDIA GPU. The hardware is tested again as soon as this is saved.",
  },
  {
    name: "FFMPEG_HWACCEL_DEVICE", group: "engine", label: "GPU device", type: "text", only: engine, whenEmpty: "/dev/dri/renderD128",
    pattern: /^(\/[\w./-]+|\d{1,2})$/, wrong: "Enter a device path, or a GPU number for NVENC",
    help: "The GPU to use when there is more than one. Enter a render device such as /dev/dri/renderD129, or a GPU number for NVENC.",
  },
  {
    name: "FFMPEG_HW_DECODE", group: "engine", label: "Decode on the GPU", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Turn this off if the GPU fails to read some files. Encoding still uses the GPU.",
  },
  {
    name: "FFMPEG_MAX_ENCODES", group: "engine", label: "Transcodes at once", type: "number", min: 1, max: 64, whole: true, only: engine,
    whenEmpty: "6 on a GPU, 2 on the CPU",
    help: "When this many transcodes are running, Plex makes the next one. Streams of the original video are not counted.",
  },
  {
    name: "FFMPEG_PRESET", group: "engine", label: "Encoder preset", type: "choice", standard: "", only: engine,
    choices: [
      { value: "", label: "Automatic" },
      ...["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"].map((p) => ({ value: p, label: `${p[0]!.toUpperCase()}${p.slice(1)}` })),
    ],
    help: "A slower preset gives a slightly better picture at the same bitrate and needs more processing power.",
  },
  {
    name: "FFMPEG_LOOKAHEAD", group: "engine", label: "Prepare ahead", type: "number", unit: "seconds", min: 30, max: 86_400, whole: true, only: engine,
    whenEmpty: "The whole title",
    help: "How far ahead of the room each stream is prepared. The whole title gives immediate seeking. A limit saves disk space and GPU time.",
  },
  {
    name: "FFMPEG_AUDIO_CHANNELS", group: "engine", label: "Converted audio", type: "choice", standard: "6", only: engine,
    choices: [{ value: "6", label: "5.1 surround" }, { value: "2", label: "Stereo" }],
    help: "The format surround sound is converted to for devices that cannot play the original.",
  },
  {
    name: "FFMPEG_HDR_REENCODE", group: "engine", label: "HDR in transcodes", type: "choice", standard: "keep", only: engine,
    choices: [{ value: "keep", label: "Keep HDR" }, { value: "tonemap", label: "Always convert to SDR" }],
    help: "Keeps HDR for devices that can show it, or converts every transcode to SDR.",
  },
  {
    name: "FFMPEG_HDR_ON_SDR", group: "engine", label: "HDR on SDR screens", type: "choice", standard: "browser", only: engine,
    choices: [{ value: "browser", label: "Converted by the player" }, { value: "server", label: "Converted by this server" }],
    help: "The player can convert HDR for an SDR screen itself, which needs no transcode. The server can also do it, which gives each viewer on an SDR screen their own stream.",
  },
  {
    name: "FFMPEG_HDR_ON_SDR_NITS", group: "engine", label: "HDR brightness on SDR screens", type: "number", unit: "nits", min: 100, max: 1000, whole: true, standard: 200, only: engine,
    help: "Used when the player converts HDR. A lower value gives a brighter picture. Values under 200 look the same as 200.",
  },
  {
    name: "FFMPEG_TONEMAP", group: "engine", label: "Tone mapping", type: "choice", standard: "mobius", only: engine,
    choices: [["mobius", "Mobius"], ["reinhard", "Reinhard"], ["hable", "Hable"], ["bt2390", "BT.2390"], ["linear", "Linear"], ["gamma", "Gamma"], ["clip", "Clip"]]
      .map(([value, label]) => ({ value: value!, label: label! })),
    help: "The method used when this server converts HDR to SDR. Mobius matches the Plex app for Windows.",
  },
  {
    name: "FFMPEG_SUBTITLES", group: "engine", label: "Read subtitles from the file", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Reads text subtitles directly from your files, which is faster than asking Plex for them.",
  },
  {
    name: "FFMPEG_PGS", group: "engine", label: "Draw picture subtitles in the player", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Blu-ray and DVD subtitles are drawn by each player, so the original video can still be sent. When off, they are burned in, which needs a transcode.",
  },
  {
    name: "FFMPEG_PGS_MAX_GB", group: "engine", label: "Disk for picture subtitles", type: "number", unit: "GB", min: 0.1, max: 10_000, standard: 2, only: engine,
    help: "The least recently used subtitles are removed when this is full.",
  },
  {
    name: "FFMPEG_PREVIEWS", group: "engine", label: "Make seek bar previews", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Makes preview images for titles that have none in Plex, the first time each title is opened.",
  },
  {
    name: "FFMPEG_PREVIEWS_MAX_GB", group: "engine", label: "Disk for previews", type: "number", unit: "GB", min: 0.1, max: 10_000, standard: 20, only: engine,
    help: "The least recently used previews are removed when this is full.",
  },
  {
    name: "FFMPEG_SEGMENT_MEMORY_MB", group: "engine", label: "Memory for current segments", type: "number", unit: "MB", min: 0, max: 1_048_576, whole: true, standard: 512, only: engine,
    help: "Keeps the video that rooms are loading now in memory, so it is read from disk once for everyone. Zero turns it off.",
  },
  {
    name: "FFMPEG_REPORT_TO_PLEX", group: "engine", label: "Show streams in Plex", type: "switch", on: "1", off: "0", standard: true, only: engine,
    help: "Reports this server's streams to Plex, so they appear in its dashboard and in Tautulli, and watch progress is saved.",
  },
  {
    name: "FFMPEG_FALLBACK_TO_PLEX", group: "engine", label: "Use Plex when FFmpeg cannot", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Leaves a stream to Plex when FFmpeg cannot make it. Turn it off only for testing.",
  },

  // ── Caches ────────────────────────────────────────────────────
  {
    name: "THUMB_CACHE_MAX_SIZE", group: "storage", label: "Artwork cache size", type: "size", standard: 10, min: 0.1, max: 100_000,
    help: "Disk space for posters and other artwork. The oldest images are removed when it is full.",
  },
  {
    name: "THUMB_CACHE_TTL_MS", group: "storage", label: "Keep artwork for", type: "number", unit: "days", scale: DAY_MS, min: 1, max: 3650, standard: 90,
    help: "Images older than this are loaded from Plex again.",
  },
  {
    name: "WARM_CACHE", group: "storage", label: "Prepare title pages in the background", type: "switch", on: "1", off: "0", standard: true,
    help: "Loads details, artwork and episode lists before anyone opens a title. It pauses while a room is playing.",
  },
  {
    name: "WARM_CACHE_MAX_ITEMS", group: "storage", label: "Titles to prepare", type: "number", min: 1, max: 1_000_000, whole: true, standard: 600, words: { all: "All titles" },
    only: { name: "WARM_CACHE", is: "on" },
    help: "The newest titles are prepared first. Enter All to prepare the whole library, which can take several hours the first time.",
  },
  {
    name: "WARM_CACHE_ARTWORK", group: "storage", label: "Prepare artwork", type: "switch", on: "1", off: "0", standard: true, only: { name: "WARM_CACHE", is: "on" },
    help: "Includes posters, backdrops, cast photos and episode images.",
  },
  {
    name: "WARM_CACHE_EPISODES", group: "storage", label: "Prepare seasons and episodes", type: "switch", on: "1", off: "0", standard: true, only: { name: "WARM_CACHE", is: "on" },
    help: "Includes every season and episode of the shows that are prepared.",
  },
  {
    name: "WARM_CACHE_INTERVAL_MIN", group: "storage", label: "Refresh every", type: "number", unit: "hours", scale: 60, min: 0.5, max: 500, standard: 4, only: { name: "WARM_CACHE", is: "on" },
    help: "How often the prepared titles are checked for changes.",
  },
  {
    name: "WARM_CACHE_DELAY_MS", group: "storage", label: "Pause between requests", type: "number", unit: "ms", min: 0, max: 60_000, whole: true, standard: 250, only: { name: "WARM_CACHE", is: "on" },
    help: "A longer pause places less load on Plex.",
  },

  // ── Logs ──────────────────────────────────────────────────────
  {
    name: "LOG_TO_FILE", group: "logs", label: "Write log files", type: "switch", on: "1", off: "0", standard: true,
    help: "Keeps a log file for each day in the data folder. The Logs page needs it. Passwords and tokens are never written.",
  },
  {
    name: "LOG_RETENTION_DAYS", group: "logs", label: "Keep logs for", type: "number", unit: "days", min: 1, max: 3650, whole: true, standard: 7,
    help: "Older log files are deleted.",
  },
  {
    name: "LOG_MAX_FILE_MB", group: "logs", label: "Largest log file", type: "number", unit: "MB", min: 1, max: 10_000, whole: true, standard: 64,
    help: "The day's log continues in a new file when it reaches this size.",
  },
  {
    name: "DEBUG", group: "logs", label: "Detailed logging", type: "switch", on: "1", off: "0", standard: false,
    help: "Records every video request. Logs become about five times larger, so use it only while looking into a problem.",
  },

  // ── Advanced ──────────────────────────────────────────────────
  {
    name: "QBT_MANAGER_API_KEY", group: "advanced", label: "qBittorrent manager key", type: "secret",
    help: "Lets plex-qbt-manager read how much upload the current streams need. Use the same value as its THEATER_API_KEY.",
  },
  {
    name: "ADMIN_SECRET", group: "advanced", label: "Maintenance password", type: "secret",
    help: "Accepted by one maintenance command that stops every stream on Plex. Most servers can leave it empty.",
  },
  {
    name: "PLEX_LINK_SECRET", group: "advanced", label: "Account link key", type: "secret",
    whenEmpty: "The Discord client secret",
    help: "Encrypts the Plex accounts people have linked. Changing it here keeps those links. Keep a copy if you move the data folder to another server.",
  },
];

const byName = new Map(SETTINGS.map((s) => [s.name, s]));
export function settingDef(name: string): SettingDef | undefined {
  return byName.get(name);
}

/**
 * Settings that say how the container is put together (its ports, folders and
 * programs), so they stay with it in the compose file.
 */
export const CONTAINER_SETTINGS: ReadonlyArray<{ name: string; label: string; standard: string }> = [
  { name: "PORT", label: "Activity port", standard: "3725" },
  { name: "ADMIN_PORT", label: "Dashboard port", standard: "3730" },
  { name: "ADMIN_HOST", label: "Dashboard listens on", standard: "Every address of the container" },
  { name: "THUMB_CACHE_DIR", label: "Data folder", standard: "The data folder of the installation" },
  { name: "STREAM_CACHE_DIR", label: "Folder for video being played", standard: "Inside the data folder" },
  { name: "LOG_DIR", label: "Log folder", standard: "Inside the data folder" },
  { name: "FFMPEG_PATH", label: "FFmpeg", standard: "Included in the container" },
  { name: "FFPROBE_PATH", label: "FFprobe", standard: "Included in the container" },
];

const SIZE = /^(\d+(?:\.\d+)?)\s*([KMGT])?B?$/i;
const GIGS: Record<string, number> = { K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024 };
const tidy = (n: number) => String(Math.round(n * 1000) / 1000);
/** A setting turned off, whichever word the compose file uses for it (settings-store.ts puts the reader's own in force). */
const OFF_WORDS = ["0", "off", "false", "no"];

/** `value`, as the environment has it, in the page's own terms: "" when it is empty or can't be read. */
export function shownSetting(def: SettingDef, value: string): string {
  const v = value.trim();
  switch (def.type) {
    case "switch": {
      if (!v) return def.standard ? "on" : "off";
      // On unless it says off, or off unless it says on, as each is read.
      return def.standard
        ? (OFF_WORDS.includes(v.toLowerCase()) ? "off" : "on")
        : (["1", "on", "true", "yes", "require", "required"].includes(v.toLowerCase()) ? "on" : "off");
    }
    case "choice": {
      const known = def.choices.find((c) => c.value === v.toLowerCase());
      return known ? known.value : def.standard;
    }
    case "number": {
      if (!v) return "";
      const word = def.words && Object.keys(def.words).find((w) => w === v.toLowerCase());
      if (word) return word;
      const n = Number(v);
      return Number.isFinite(n) ? tidy(n / (def.scale ?? 1)) : "";
    }
    case "size": {
      const m = SIZE.exec(v);
      return m ? tidy(Number(m[1]) * GIGS[(m[2] ?? "M").toUpperCase()]!) : "";
    }
    case "ids": return idList(v).join(",");
    default: return v;
  }
}

export function idList(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

export type SettingCheck = { value: string } | { error: string };

/** What the page sent for a setting, checked, as the environment has it: "" clears it. */
export function readSetting(def: SettingDef, given: unknown): SettingCheck {
  if (typeof given !== "string") return { error: "This value is not valid" };
  const v = given.trim();
  if (v.length > (def.type === "ids" ? 16_000 : 4000) || /[\r\n\0]/.test(v)) return { error: "This value is too long" };
  if (!v) return def.required ? { error: "This setting is required" } : { value: "" };
  switch (def.type) {
    case "switch":
      if (v !== "on" && v !== "off") return { error: "Choose on or off" };
      return { value: v === "on" ? def.on : def.off };
    case "choice":
      return def.choices.some((c) => c.value === v) ? { value: v } : { error: "Choose one of the options" };
    case "number": {
      const word = def.words && Object.keys(def.words).find((w) => w === v.toLowerCase());
      if (word) return { value: word };
      const n = Number(v);
      if (!Number.isFinite(n)) return { error: "Enter a number" };
      if (n < def.min || n > def.max) return { error: `Enter a number from ${def.min} to ${def.max}` };
      if (def.whole && !Number.isInteger(n)) return { error: "Enter a whole number" };
      return { value: String(Math.round(n * (def.scale ?? 1) * 1000) / 1000) };
    }
    case "size": {
      const n = Number(v);
      if (!Number.isFinite(n) || n < def.min || n > def.max) return { error: `Enter a number from ${def.min} to ${def.max}` };
      return { value: `${tidy(n)}G` };
    }
    case "ids": {
      const ids = idList(v);
      const wrong = ids.find((id) => !/^\d{17,20}$/.test(id));
      if (wrong) return { error: `${wrong.slice(0, 24)} is not a Discord ID. An ID is 17 to 20 digits` };
      if (ids.length > 500) return { error: "Up to 500 IDs can be listed" };
      return { value: ids.join(",") };
    }
    case "url": {
      let url: URL;
      try {
        url = new URL(v);
      } catch {
        return { error: `Enter a full address, such as ${def.placeholder ?? "https://example.com"}` };
      }
      if (url.protocol !== "https:" && (def.https || url.protocol !== "http:")) {
        return { error: def.https ? "The address must start with https" : "The address must start with http or https" };
      }
      return { value: v.replace(/\/+$/, "") };
    }
    case "paths": {
      const pairs = v.split(",").map((p) => p.split("=>").map((s) => s.trim()));
      if (pairs.some((p) => p.length !== 2 || !p[0] || !p[1])) return { error: "Give both paths for each folder" };
      return { value: pairs.map((p) => p.join("=>")).join(",") };
    }
    case "text":
      return !def.pattern || def.pattern.test(v) ? { value: v } : { error: def.wrong ?? "This value is not valid" };
    case "secret":
      return { value: v };
  }
}
