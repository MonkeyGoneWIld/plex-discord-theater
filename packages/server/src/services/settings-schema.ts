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
  | "connection" | "access" | "features" | "titles" | "streaming" | "engine" | "storage" | "logs" | "advanced";

export const SETTING_GROUPS: ReadonlyArray<{ id: SettingGroup; title: string; about: string }> = [
  { id: "connection", title: "Connection", about: "Connections to Discord and the Plex server." },
  { id: "access", title: "Access", about: "Controls who can use the activity, and where." },
  { id: "features", title: "Features", about: "Optional features of the activity." },
  { id: "titles", title: "Titles and requests", about: "External services for title details, missing episodes and requests." },
  { id: "streaming", title: "Streaming", about: "Quality, bitrates and subtitles. Changes apply to new streams." },
  { id: "engine", title: "FFmpeg engine", about: "Settings for streams produced by this server instead of Plex. Changes apply to new streams." },
  { id: "storage", title: "Caches", about: "Storage and preloading of artwork and title pages." },
  { id: "logs", title: "Logs", about: "Log content and retention." },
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
  /** What an administrator has to know before turning it on: always shown, in the setup too. */
  caution?: string;
  /** How to get its value, one step after another, shown under `help`. */
  steps?: readonly string[];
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
  /** Libraries, collections or titles in Plex, by key, one after another. */
  | { type: "plex"; of: "library" | "collection" | "title" }
  /** Servers, and for each the users of its own list: "server:user,user;server:". */
  | { type: "serverUsers"; wrong?: string; tooMany?: string }
  /** Servers, and for each a number of hours: "server:hours;server:hours". */
  | { type: "serverHours" }
  /** A size with a unit in the environment ("10G"), gigabytes on the page. */
  | { type: "size"; standard: number; min: number; max: number }
  /** Pairs of paths: "from=>to", comma separated. */
  | { type: "paths" }
);

const DAY_MS = 86_400_000;
const PORTAL = { text: "Discord Developer Portal", url: "https://discord.com/developers/applications" };
const WIKI = "https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki";
const engine = { name: "PLAYBACK_ENGINE", is: "ffmpeg" };
const lucky = { name: "LUCKY_BUTTON", is: "on" };
const luckyFrom = (is: string): When => ({ all: [lucky, { name: "LUCKY_PLAYS", is }] });
const serversLimited = { name: "LIMIT_SERVERS", is: "on" };
/** Where nothing is, there is nothing to give anybody besides. */
const somethingLimited: When = { any: [serversLimited, { name: "SERVER_USER_IDS", filled: true }] };
const COPY_ID = "To obtain an ID, enable Developer Mode in Discord under Settings, Advanced, then right-click";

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
    help: "Identifies the Discord application. Available in the Developer Portal under General Information, as Application ID.",
    link: PORTAL,
  },
  {
    name: "DISCORD_CLIENT_SECRET", group: "connection", label: "Discord client secret", type: "secret", required: true, check: "discord",
    help: "Authenticates users with Discord. In the Developer Portal, open OAuth2 and select Reset Secret to generate a new one. Discord displays it only once.",
    link: PORTAL,
  },
  {
    name: "REDIRECT_URI", group: "connection", label: "Public address", type: "url", https: true, required: true,
    placeholder: "https://theater.example.com",
    help: "Public HTTPS address of this server. It must match the address in URL Mappings and the OAuth2 redirect in the Developer Portal.",
    link: PORTAL,
  },
  {
    name: "ALLOWED_ORIGINS", group: "connection", label: "Additional allowed addresses", type: "text",
    whenEmpty: "The public address only",
    help: "Additional addresses permitted to call this server, separated by commas. The public address is always permitted. Not required for most installations.",
  },
  {
    name: "PLEX_URL", group: "connection", label: "Plex address", type: "url", required: true, check: "plex",
    placeholder: "http://192.168.1.10:32400",
    help: "Address at which this container reaches the Plex server, typically its local network address on port 32400. Localhost refers to the container itself and is not supported.",
  },
  {
    name: "PLEX_TOKEN", group: "connection", label: "Plex token", type: "secret", required: true, check: "plex",
    help: "Lets the bot browse your Plex library and play from it. Use a separate Plex account made for the bot and added to your Plex Home, not the owner's account. What is played is then recorded in the bot's watch history instead of yours, and Skip Intro and Skip Credits still work.",
    steps: [
      "In a private browser window, sign in at app.plex.tv with the bot's account.",
      "Open the browser's developer tools (F12), select Network, and enter plex.direct in the filter.",
      "Open a film or episode from your library, then select one of the requests in the list.",
      "Under Headers, copy the value of X-Plex-Token. In some requests it is at the end of the address instead.",
    ],
    link: { text: "Setting up the bot's account and its tokens", url: `${WIKI}/Plex-Setup#1-create-a-plex-account-for-the-bot` },
  },
  {
    name: "PLEX_ACCOUNT_TOKEN", group: "connection", label: "Plex account token", type: "secret", check: "plexAccount",
    whenEmpty: "The Plex token",
    help: "Signs the bot in to Plex's online service, which does not accept the Plex token above. Required for the details of titles outside your library and for requests through Seerr. Take it from the same account as the Plex token.",
    steps: [
      "In the same window, keep Network open and enter provider.plex.tv in the filter.",
      "Search Plex for a title that is not in your library and open its page.",
      "Select one of the requests in the list. Under Headers, copy the value of X-Plex-Token.",
    ],
    link: { text: "Getting the Plex account token", url: `${WIKI}/Plex-Setup#3-get-the-plex-account-token-recommended` },
  },

  // ── Access ────────────────────────────────────────────────────
  {
    name: "LIMIT_SERVERS", group: "access", section: "Discord servers", label: "Restrict by server", type: "switch", on: "1", off: "0", standard: false,
    help: "Restricts the activity to the allowed servers. While disabled, it is available in every Discord server. If enabled with no allowed servers, only users with additional access can start it.",
  },
  {
    // Whose members may start it in personal chats, too: in use for that with the limit off.
    name: "ALLOWED_GUILD_IDS", group: "access", label: "Allowed servers", type: "ids", of: "server", nested: true,
    only: { any: [serversLimited, { name: "PERSONAL_CHATS", is: "members" }] },
    whenEmpty: "No servers are allowed yet",
    help: `Discord servers in which the activity is available. Servers can also be allowed from the Discord Servers page. ${COPY_ID} the server and select Copy Server ID.`,
  },
  {
    // Beside the allowed servers on the page, each with its own; on its own there while every server is allowed.
    name: "SERVER_USER_IDS", group: "access", label: "User restrictions by server", type: "serverUsers",
    whenEmpty: "Everyone can start the activity in every server",
    help: `Restricts who can start the activity in individual servers. Each server has its own list of users, and servers without a list are open to all of their members. Once started, the activity is open to everyone in the same channel. ${COPY_ID} the server or user and select Copy ID.`,
  },
  {
    // Shown with each server's own users, where it has any.
    name: "SERVER_SESSION_HOURS", group: "access", label: "Session time limits by server", type: "serverHours", only: { name: "SERVER_USER_IDS", filled: true },
    whenEmpty: "No server has a time limit",
    help: "Maximum duration of a session in a server that is restricted to selected users. Each server has its own limit, and none unless it is enabled. When the limit is reached, participants are notified that the session has timed out and must be restarted.",
  },
  {
    // USER_SERVER_IDS is shown with it: one list of people, each in every server or in some.
    name: "ANY_SERVER_USER_IDS", group: "access", label: "Additional access for users", type: "ids", of: "user", only: somethingLimited,
    whenEmpty: "No users have additional access",
    help: "Lets individual users start the activity where the rules above would not. For each user, choose every server or only the servers you select. This only adds access. It does not remove access from anyone, and does not restrict any server. Others in the channel can join, and the session continues until the last participant leaves or the time limit is reached.",
  },
  {
    name: "USER_SERVER_IDS", group: "access", label: "Additional access to selected servers", type: "serverUsers", only: somethingLimited,
    wrong: "Give each user as their ID, a colon, and the IDs of their servers", tooMany: "Up to 500 users, with 500 servers each, can be listed",
    whenEmpty: "No users have additional access to selected servers",
    help: "The servers in which each user can start the activity, in addition to where the rules above allow it.",
  },
  {
    name: "ALLOWED_USER_SESSION_HOURS", group: "access", label: "Session time limit for these users", type: "number", unit: "hours", nested: true,
    min: 1, max: 720, whole: true, standard: 72, words: { off: "No limit" },
    only: { all: [serversLimited, { any: [{ name: "ANY_SERVER_USER_IDS", filled: true }, { name: "USER_SERVER_IDS", filled: true }] }] },
    help: "Maximum duration of a session that these users start in a server that is not allowed. When the limit is reached, participants are notified that the session has timed out and must be restarted. In allowed servers, the time limit of the server applies, if it has one.",
  },
  {
    name: "PERSONAL_CHATS", group: "access", section: "Personal chats", label: "Personal chat access", type: "choice", standard: "everyone",
    choices: [
      { value: "everyone", label: "Everyone" },
      { value: "members", label: "Members of allowed servers", only: serversLimited },
      { value: "users", label: "Selected users only" },
      { value: "off", label: "No one" },
    ],
    help: "Determines who can start the activity in direct messages and group calls. Members of allowed servers includes only members who can start it in the server itself: in a server set to selected users, those users. Once started, it is open to everyone in the chat.",
  },
  {
    name: "PERSONAL_CHAT_USER_IDS", group: "access", label: "Allowed users in personal chats", type: "ids", of: "user", nested: true, only: { name: "PERSONAL_CHATS", is: ["users", "members"] },
    whenEmpty: "No users are allowed yet",
    help: "Users permitted to start the activity in direct messages and group calls. This list is independent of the users allowed in servers.",
  },
  {
    name: "PERSONAL_CHAT_SESSION_HOURS", group: "access", label: "Session time limit in personal chats", type: "number", unit: "hours", nested: true,
    min: 1, max: 720, whole: true, standard: 24, words: { off: "No limit" }, only: { name: "PERSONAL_CHATS", is: ["users", "members"] },
    help: "Maximum duration of a session in a personal chat once others have joined it. The time starts when the first user who cannot start the activity there joins. While only authorized users take part, there is no limit. When the limit is reached, participants are notified that the session has timed out and must be restarted.",
  },
  {
    name: "HOST_REQUESTS", group: "access", section: "Host and security", label: "Host requests", type: "switch", on: "on", off: "off", standard: true,
    help: "Allows viewers to request the host role while the host is away. The host can decline. If there is no response, the role is transferred.",
  },
  {
    name: "DISCORD_PROXY_AUTH", group: "access", label: "Require Discord proxy authentication", type: "switch", on: "require", off: "", standard: false,
    help: "Accepts only requests signed by Discord, which prevents access from outside Discord. Proxy Authentication must first be enabled for the application in the Developer Portal. Otherwise, no one can connect.",
    link: PORTAL,
  },
  {
    name: "DISCORD_PUBLIC_KEY", group: "access", label: "Discord public key", type: "text",
    pattern: /^[0-9a-f]{64}$/i, wrong: "A public key is 64 characters, 0 to 9 and a to f", whenEmpty: "Read from Discord",
    help: "Verifies Discord's signature on each request. It is retrieved from Discord automatically and is required only if this server cannot reach Discord. Available in the Developer Portal under General Information.",
    link: PORTAL,
  },
  {
    name: "DISCORD_BOT_TOKEN", group: "access", label: "Discord bot token", type: "secret", check: "bot",
    help: "Optional. Allows the server to verify with Discord that a session is genuine and that the user is a participant, and to show on the Discord Servers page when the bot was added to each server. In the Developer Portal, open Bot and select Reset Token to generate one.",
    link: PORTAL,
  },

  // ── Features ──────────────────────────────────────────────────
  {
    name: "CAST_IN_SCENE", group: "features", label: "Cast in this scene", type: "switch", on: "1", off: "0", standard: false,
    help: "Adds an icon to the player that shows which actors are in the current scene, or in anime which characters and who voices them. Each viewer enables it in the activity's settings, for one session at a time. Nothing is scanned until somebody does, and the result is kept. Other animated titles are not scanned. With a TMDB or TheTVDB API key, more actors are recognized.",
    caution: "This feature is CPU intensive. Scanning a two hour movie uses about two processor cores for about 25 minutes, up to four in the first minutes, and about 1 GB of memory while it is being watched. Only turn it on if your server has the resources to spare.",
  },
  {
    name: "CAST_SCAN", group: "features", label: "Scan", type: "choice", standard: "video", nested: true, only: { name: "CAST_IN_SCENE", is: "on" },
    choices: [
      { value: "video", label: "Video" },
      { value: "previews", label: "Preview thumbnails only" },
    ],
    help: "Video reads the title itself while it is being watched and is the most accurate, including in dark scenes and fast dialogue. It runs at low priority and only while somebody has the feature enabled: about two processor cores for about 25 minutes for a two hour movie, and longer in 4K. Preview thumbnails only uses the small images Plex has already generated. It finishes in under a minute and recognizes fewer actors.",
  },
  {
    name: "CAST_LIBRARIES", group: "features", label: "Libraries", type: "plex", of: "library", nested: true, only: { name: "CAST_IN_SCENE", is: "on" },
    whenEmpty: "Available in all libraries.",
    help: "Limits the feature to the selected Plex libraries.",
  },
  {
    name: "LUCKY_BUTTON", group: "features", label: "I'm Feeling Lucky button", type: "switch", on: "1", off: "0", standard: false,
    help: "Adds a button to the search bar that starts a title immediately, without opening its page. It is available to the host. Shows continue from the host's current episode, or start at the first episode if the host has not watched them. Movies resume from the host's last position.",
  },
  {
    name: "LUCKY_PLAYS", group: "features", label: "Titles to play", type: "choice", standard: "all", nested: true, only: lucky,
    choices: [
      { value: "all", label: "Any movie or TV show" },
      { value: "movies", label: "Any movie" },
      { value: "shows", label: "Any TV show" },
      { value: "libraries", label: "From selected libraries" },
      { value: "collections", label: "From selected collections" },
      { value: "titles", label: "Selected titles" },
    ],
    help: "Determines which titles the button can start. One is chosen at random each time. To always start the same title, choose Selected titles and add only that title.",
  },
  {
    name: "LUCKY_LIBRARIES", group: "features", label: "Selected libraries", type: "plex", of: "library", nested: true, only: luckyFrom("libraries"),
    whenEmpty: "No libraries are selected. The button is hidden until one is added.",
    help: "Every title in these Plex libraries can be started.",
  },
  {
    name: "LUCKY_COLLECTIONS", group: "features", label: "Selected collections", type: "plex", of: "collection", nested: true, only: luckyFrom("collections"),
    whenEmpty: "No collections are selected. The button is hidden until one is added.",
    help: "Every title in these Plex collections can be started. Titles added to a collection in Plex are included automatically.",
  },
  {
    name: "LUCKY_TITLES", group: "features", label: "Selected titles", type: "plex", of: "title", nested: true, only: luckyFrom("titles"),
    whenEmpty: "No titles are selected. The button is hidden until one is added.",
    help: "Movies and TV shows the button can start. With a single title, the button always starts that title.",
  },

  // ── Titles and requests ───────────────────────────────────────
  {
    name: "TMDB_API_KEY", group: "titles", label: "TMDB API key", type: "secret", check: "tmdb",
    help: "Provides collections, similar titles and cast pages. Available with a free TMDB account under Settings, API.",
    link: { text: "TMDB API settings", url: "https://www.themoviedb.org/settings/api" },
  },
  {
    name: "TVDB_API_KEY", group: "titles", label: "TheTVDB API key", type: "secret", check: "tvdb",
    whenEmpty: "Episode lists from TMDB",
    help: "Identifies missing episodes using the same numbering as Sonarr. A project key is available from TheTVDB at no cost.",
    link: { text: "TheTVDB API information", url: "https://thetvdb.com/api-information" },
  },
  {
    name: "TVDB_PIN", group: "titles", label: "TheTVDB PIN", type: "secret", check: "tvdb",
    help: "Required only for a subscriber key. Project keys do not have a PIN.",
  },
  {
    name: "SEERR_URL", group: "titles", label: "Seerr address", type: "url", check: "seerr", placeholder: "http://192.168.1.10:5055",
    whenEmpty: "Requests are off",
    help: "Address of the Overseerr or Jellyseerr server. Enables requests for titles that are not in the library, made with the Plex account token.",
  },

  // ── Streaming ─────────────────────────────────────────────────
  {
    name: "DIRECT_STREAM", group: "streaming", label: "Direct streaming", type: "switch", on: "1", off: "0", standard: true,
    help: "Delivers the original video, unmodified, to compatible devices. This provides the highest quality with the lowest server load. While disabled, every title is transcoded.",
  },
  {
    name: "DIRECT_STREAM_MAX_KBPS", group: "streaming", label: "Maximum direct streaming bitrate", type: "number", unit: "Mbps", scale: 1000,
    min: 1, max: 1000, standard: 100,
    help: "Files with a higher average bitrate are transcoded. Each viewer receives the full bitrate, so the value should reflect the available upload bandwidth and the usual number of viewers.",
  },
  {
    name: "VIDEO_BITRATE_KBPS", group: "streaming", label: "Transcode bitrate", type: "number", unit: "Mbps", scale: 1000, min: 0.3, max: 400, standard: 20,
    help: "Average bitrate of transcoded streams. Higher values improve quality and increase upload bandwidth per viewer.",
  },
  {
    name: "VIDEO_PEAK_BITRATE_KBPS", group: "streaming", label: "Peak transcode bitrate", type: "number", unit: "Mbps", scale: 1000, min: 0.3, max: 1000, standard: 200,
    help: "Maximum bitrate of transcoded streams during demanding scenes.",
  },
  {
    name: "HEVC_TRANSCODE", group: "streaming", label: "Transcode to HEVC", type: "switch", on: "1", off: "0", standard: true,
    help: "Provides higher quality than H.264 at the same bitrate, for compatible devices. With the Plex engine, this requires Plex Pass, a supported GPU and HEVC encoding enabled in the Plex transcoder settings.",
  },
  {
    name: "AV1_TRANSCODE", group: "streaming", label: "Transcode to AV1", type: "switch", on: "1", off: "0", standard: true, only: engine,
    help: "Applies to the FFmpeg engine, for devices with hardware AV1 decoding, if this server's GPU supports AV1 encoding.",
  },
  {
    name: "STYLED_SUBTITLES", group: "streaming", label: "Styled subtitles", type: "switch", on: "on", off: "off", standard: true,
    help: "Renders ASS subtitles with their original fonts, colours and positions. While disabled, they are displayed as plain text in each viewer's selected style.",
  },
  {
    name: "SUBTITLE_PREFETCH", group: "streaming", label: "Subtitle preloading", type: "switch", on: "1", off: "0", standard: true,
    help: "Prepares up to three subtitle tracks per title in advance, so that they are available immediately. Disable this on systems with slow storage.",
  },
  {
    name: "DIRECT_STREAM_MEMORY_MB", group: "streaming", label: "Direct streaming memory", type: "number", unit: "MB", min: 64, max: 1_048_576, whole: true, standard: 6144,
    help: "Memory shared by all direct streams. Data beyond this limit is stored on disk.",
  },
  {
    name: "TRANSCODE_CACHE_MB", group: "streaming", label: "Transcoding memory", type: "number", unit: "MB", min: 64, max: 1_048_576, whole: true, standard: 2048,
    help: "Memory shared by all transcoded streams. Data beyond this limit remains on the Plex server.",
  },

  // ── The FFmpeg engine ─────────────────────────────────────────
  {
    name: "PLAYBACK_ENGINE", group: "engine", label: "Playback engine", type: "choice", standard: "plex",
    choices: [{ value: "plex", label: "Plex" }, { value: "ffmpeg", label: "FFmpeg, in this container" }],
    help: "Determines how streams are produced. Plex requires no additional configuration. FFmpeg processes files directly and provides faster seeking, HDR and seek bar previews. It requires the library to be mounted in this container and a GPU for transcoding.",
  },
  {
    name: "MEDIA_PATH_MAP", group: "engine", label: "Library paths", type: "paths", only: engine, whenEmpty: "The same paths Plex uses",
    help: "Required only if the library is mounted at a different path than in Plex. Specify the path used by Plex and the corresponding path in this container.",
  },
  {
    name: "FFMPEG_HWACCEL", group: "engine", label: "Hardware encoding", type: "choice", standard: "auto", only: engine,
    choices: [
      { value: "auto", label: "Automatic" }, { value: "qsv", label: "Intel Quick Sync" }, { value: "vaapi", label: "VAAPI" },
      { value: "nvenc", label: "NVIDIA NVENC" }, { value: "none", label: "CPU only" },
    ],
    help: "Automatic selects Intel Quick Sync, then VAAPI, and otherwise uses the CPU. Select NVENC for NVIDIA GPUs. The hardware is verified when the setting is saved.",
  },
  {
    name: "FFMPEG_HWACCEL_DEVICE", group: "engine", label: "GPU device", type: "text", only: engine, whenEmpty: "/dev/dri/renderD128",
    pattern: /^(\/[\w./-]+|\d{1,2})$/, wrong: "Enter a device path, or a GPU number for NVENC",
    help: "Specifies the GPU on systems with more than one: a render device such as /dev/dri/renderD129, or a GPU number for NVENC.",
  },
  {
    name: "FFMPEG_HW_DECODE", group: "engine", label: "GPU decoding", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Disable this if the GPU cannot decode certain files. Encoding continues to use the GPU.",
  },
  {
    name: "FFMPEG_MAX_ENCODES", group: "engine", label: "Maximum concurrent transcodes", type: "number", min: 1, max: 64, whole: true, only: engine,
    whenEmpty: "6 on a GPU, 2 on the CPU",
    help: "When this limit is reached, further transcodes are handled by Plex. Direct streams are not counted.",
  },
  {
    name: "FFMPEG_PRESET", group: "engine", label: "Encoder preset", type: "choice", standard: "", only: engine,
    choices: [
      { value: "", label: "Automatic" },
      ...["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"].map((p) => ({ value: p, label: `${p[0]!.toUpperCase()}${p.slice(1)}` })),
    ],
    help: "Slower presets improve quality at the same bitrate and require more processing power.",
  },
  {
    name: "FFMPEG_LOOKAHEAD", group: "engine", label: "Stream preparation", type: "number", unit: "seconds", min: 30, max: 86_400, whole: true, only: engine,
    whenEmpty: "The whole title",
    help: "Determines how far ahead of playback each stream is prepared. Preparing the whole title provides immediate seeking. A limit reduces disk space and GPU usage.",
  },
  {
    name: "FFMPEG_AUDIO_CHANNELS", group: "engine", label: "Audio conversion", type: "choice", standard: "6", only: engine,
    choices: [{ value: "6", label: "5.1 surround" }, { value: "2", label: "Stereo" }],
    help: "Output format of surround audio on devices that do not support the original.",
  },
  {
    name: "FFMPEG_HDR_REENCODE", group: "engine", label: "HDR in transcoded streams", type: "choice", standard: "keep", only: engine,
    choices: [{ value: "keep", label: "Keep HDR" }, { value: "tonemap", label: "Always convert to SDR" }],
    help: "Preserves HDR for compatible displays, or converts all transcoded streams to SDR.",
  },
  {
    name: "FFMPEG_HDR_ON_SDR", group: "engine", label: "HDR on SDR displays", type: "choice", standard: "browser", only: engine,
    choices: [{ value: "browser", label: "Converted by the player" }, { value: "server", label: "Converted by this server" }],
    help: "HDR can be converted by the player, which requires no transcoding, or by the server, which creates a separate stream for each affected viewer.",
  },
  {
    name: "FFMPEG_HDR_ON_SDR_NITS", group: "engine", label: "HDR brightness on SDR displays", type: "number", unit: "nits", min: 100, max: 1000, whole: true, standard: 200, only: engine,
    help: "Applies when the player converts HDR. Lower values produce a brighter picture. Values below 200 have no further effect.",
  },
  {
    name: "FFMPEG_TONEMAP", group: "engine", label: "Tone mapping", type: "choice", standard: "mobius", only: engine,
    choices: [["mobius", "Mobius"], ["reinhard", "Reinhard"], ["hable", "Hable"], ["bt2390", "BT.2390"], ["linear", "Linear"], ["gamma", "Gamma"], ["clip", "Clip"]]
      .map(([value, label]) => ({ value: value!, label: label! })),
    help: "Method used by the server to convert HDR to SDR. Mobius corresponds to the Plex app for Windows.",
  },
  {
    name: "FFMPEG_SUBTITLES", group: "engine", label: "Direct subtitle extraction", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Reads text subtitles directly from the media files, which is faster than retrieving them from Plex.",
  },
  {
    name: "FFMPEG_PGS", group: "engine", label: "Render image subtitles in the player", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Blu-ray and DVD subtitles are rendered by the player, which preserves direct streaming. While disabled, they are burned in, which requires transcoding.",
  },
  {
    name: "FFMPEG_PGS_MAX_GB", group: "engine", label: "Image subtitle storage", type: "number", unit: "GB", min: 0.1, max: 10_000, standard: 2, only: engine,
    help: "The least recently used subtitles are removed when this limit is reached.",
  },
  {
    name: "FFMPEG_PREVIEWS", group: "engine", label: "Generate seek bar previews", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Generates preview images for titles without them in Plex, when a title is first opened.",
  },
  {
    name: "FFMPEG_PREVIEWS_MAX_GB", group: "engine", label: "Preview storage", type: "number", unit: "GB", min: 0.1, max: 10_000, standard: 20, only: engine,
    help: "The least recently used previews are removed when this limit is reached.",
  },
  {
    name: "FFMPEG_SEGMENT_MEMORY_MB", group: "engine", label: "Segment memory", type: "number", unit: "MB", min: 0, max: 1_048_576, whole: true, standard: 512, only: engine,
    help: "Keeps the segments currently in use in memory, so that each is read from disk only once. A value of 0 disables this.",
  },
  {
    name: "FFMPEG_REPORT_TO_PLEX", group: "engine", label: "Report streams to Plex", type: "switch", on: "1", off: "0", standard: true, only: engine,
    help: "Displays streams in the Plex dashboard and in Tautulli, and saves watch progress.",
  },
  {
    name: "FFMPEG_FALLBACK_TO_PLEX", group: "engine", label: "Fall back to Plex", type: "switch", on: "on", off: "off", standard: true, only: engine,
    help: "Uses Plex if FFmpeg cannot produce a stream. Disabling this is recommended only for testing.",
  },

  // ── Caches ────────────────────────────────────────────────────
  {
    name: "THUMB_CACHE_MAX_SIZE", group: "storage", label: "Artwork cache size", type: "size", standard: 10, min: 0.1, max: 100_000,
    help: "Disk space for posters and other artwork. The oldest images are removed when this limit is reached.",
  },
  {
    name: "THUMB_CACHE_TTL_MS", group: "storage", label: "Artwork retention", type: "number", unit: "days", scale: DAY_MS, min: 1, max: 3650, standard: 90,
    help: "Older images are retrieved from Plex again.",
  },
  {
    name: "WARM_CACHE", group: "storage", label: "Preload title pages", type: "switch", on: "1", off: "0", standard: true,
    help: "Loads details, artwork and episode lists in advance. Preloading is paused during playback.",
  },
  {
    name: "WARM_CACHE_MAX_ITEMS", group: "storage", label: "Titles to preload", type: "number", min: 1, max: 1_000_000, whole: true, standard: 600, words: { all: "All titles" },
    only: { name: "WARM_CACHE", is: "on" },
    help: "The most recent titles are preloaded first. Select All to preload the entire library, which may take several hours initially.",
  },
  {
    name: "WARM_CACHE_ARTWORK", group: "storage", label: "Preload artwork", type: "switch", on: "1", off: "0", standard: true, only: { name: "WARM_CACHE", is: "on" },
    help: "Includes posters, backdrops, cast photos and episode images.",
  },
  {
    name: "WARM_CACHE_EPISODES", group: "storage", label: "Preload seasons and episodes", type: "switch", on: "1", off: "0", standard: true, only: { name: "WARM_CACHE", is: "on" },
    help: "Includes every season and episode of preloaded shows.",
  },
  {
    name: "WARM_CACHE_INTERVAL_MIN", group: "storage", label: "Refresh interval", type: "number", unit: "hours", scale: 60, min: 0.5, max: 500, standard: 4, only: { name: "WARM_CACHE", is: "on" },
    help: "Determines how often preloaded titles are checked for changes.",
  },
  {
    name: "WARM_CACHE_DELAY_MS", group: "storage", label: "Delay between requests", type: "number", unit: "ms", min: 0, max: 60_000, whole: true, standard: 250, only: { name: "WARM_CACHE", is: "on" },
    help: "Longer delays reduce the load on Plex.",
  },

  // ── Logs ──────────────────────────────────────────────────────
  {
    name: "LOG_TO_FILE", group: "logs", label: "Write log files", type: "switch", on: "1", off: "0", standard: true,
    help: "Stores a daily log file in the data folder. Required by the Logs page. Passwords and tokens are never logged.",
  },
  {
    name: "LOG_RETENTION_DAYS", group: "logs", label: "Log retention", type: "number", unit: "days", min: 1, max: 3650, whole: true, standard: 7,
    help: "Older log files are deleted. If the files together exceed 20 times the maximum file size (at least 1.25 GB), the oldest are deleted sooner.",
  },
  {
    name: "LOG_MAX_FILE_MB", group: "logs", label: "Maximum log file size", type: "number", unit: "MB", min: 1, max: 10_000, whole: true, standard: 64,
    help: "When this size is reached, logging continues in a new file.",
  },
  {
    name: "DEBUG", group: "logs", label: "Detailed logging", type: "switch", on: "1", off: "0", standard: false,
    help: "Logs every video request. This increases log size approximately fivefold and is intended for troubleshooting.",
  },

  // ── Advanced ──────────────────────────────────────────────────
  {
    name: "QBT_MANAGER_API_KEY", group: "advanced", label: "qBittorrent manager key", type: "secret",
    help: "Allows plex-qbt-manager to read the upload bandwidth required by active streams. The value must match its THEATER_API_KEY.",
  },
  {
    name: "ADMIN_SECRET", group: "advanced", label: "Maintenance password", type: "secret",
    help: "Authorizes a maintenance command that stops all Plex streams. Not required for most installations.",
  },
  {
    name: "PLEX_LINK_SECRET", group: "advanced", label: "Account link key", type: "secret",
    whenEmpty: "The Discord client secret",
    help: "Encrypts linked Plex accounts. Existing links are preserved if it is changed here. Retain a copy when moving the data folder to another server.",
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
    case "ids":
    case "plex": return idList(v).join(",");
    case "serverUsers": return serverUsersText(serverUserLists(v));
    case "serverHours": return serverHoursText(serverHours(v));
    default: return v;
  }
}

/** Each server's own list of users, from "server:user,user;server:". One with nobody after it is limited to nobody. */
export function serverUserLists(value: string): Map<string, string[]> {
  const lists = new Map<string, string[]>();
  for (const part of value.split(";")) {
    const [server, users = ""] = part.split(":").map((x) => x.trim());
    if (server) lists.set(server, [...new Set([...(lists.get(server) ?? []), ...idList(users)])]);
  }
  return lists;
}
/** In one order, whichever a server was added in: the same lists are the same text. */
export const serverUsersText = (lists: ReadonlyMap<string, readonly string[]>): string => [...lists].sort(([a], [b]) => (a < b ? -1 : 1)).map(([server, users]) => `${server}:${users.join(",")}`).join(";");

/** Each server's own number of hours, from "server:hours;server:hours". One without a number of 1 or more has none. */
export function serverHours(value: string): Map<string, number> {
  return new Map(value.split(";").flatMap((part) => {
    const [server, hours] = part.split(":").map((x) => x.trim());
    return server && Number(hours) >= 1 ? [[server, Number(hours)] as const] : [];
  }));
}
export const serverHoursText = (hours: ReadonlyMap<string, number>): string => [...hours].sort(([a], [b]) => (a < b ? -1 : 1)).map(([server, n]) => `${server}:${n}`).join(";");
export const MAX_SESSION_HOURS = 720;

export function idList(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

export type SettingCheck = { value: string } | { error: string };

/** What the page sent for a setting, checked, as the environment has it: "" clears it. */
export function readSetting(def: SettingDef, given: unknown): SettingCheck {
  if (typeof given !== "string") return { error: "This value is not valid" };
  const v = given.trim();
  if (v.length > (def.type === "ids" || def.type === "plex" ? 16_000 : def.type === "serverUsers" || def.type === "serverHours" ? 200_000 : 4000) || /[\r\n\0]/.test(v)) return { error: "This value is too long" };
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
    case "plex": {
      const keys = idList(v);
      if (keys.some((k) => !/^\d{1,12}$/.test(k))) return { error: "Choose from the list" };
      if (keys.length > 500) return { error: "Up to 500 can be selected" };
      return { value: keys.join(",") };
    }
    case "serverUsers": {
      if (v.split(";").some((part) => part.trim() && part.split(":").length !== 2)) return { error: def.wrong ?? "Give each server as its ID, a colon, and its user IDs" };
      const lists = serverUserLists(v);
      const wrong = [...lists].flat(2).find((id) => !/^\d{17,20}$/.test(id));
      if (wrong) return { error: `${wrong.slice(0, 24)} is not a Discord ID. An ID is 17 to 20 digits` };
      if (lists.size > 500 || [...lists.values()].some((users) => users.length > 500)) return { error: def.tooMany ?? "Up to 500 servers, with 500 users each, can be listed" };
      return { value: serverUsersText(lists) };
    }
    case "serverHours": {
      const parts = v.split(";").filter((part) => part.trim()).map((part) => part.split(":").map((x) => x.trim()));
      if (parts.length > 500) return { error: "Up to 500 servers can have a time limit" };
      const wrong = parts.find(([server]) => !/^\d{17,20}$/.test(server ?? ""));
      if (wrong) return { error: `${String(wrong[0]).slice(0, 24)} is not a Discord ID. An ID is 17 to 20 digits` };
      if (parts.some(([, hours, more]) => more !== undefined || !/^\d{1,4}$/.test(hours ?? "") || Number(hours) < 1 || Number(hours) > MAX_SESSION_HOURS)) {
        return { error: `Enter a time limit from 1 to ${MAX_SESSION_HOURS} hours for each server` };
      }
      return { value: serverHoursText(new Map(parts.map(([server, hours]) => [server!, Number(hours)] as const))) };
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
