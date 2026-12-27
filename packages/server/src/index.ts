import "dotenv/config";
// The settings saved in the dashboard, into process.env before anything reads
// one: every import below is evaluated after this one.
import { reportSettings, settingsLost, settingsMissing } from "./services/settings-store.js";
// Installs the console tee as a side effect of being imported, so every later
// line also lands in <data>/logs. Must stay above the imports below: ESM
// evaluates modules in import order, and auth.ts / watch-history.ts both log
// while initialising. Calling initLogger() further down would run after them.
import { closeLogger } from "./services/logger.js";
import { answerFailures } from "./services/async-routes.js";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "path";
import fs from "node:fs";
import { fileURLToPath } from "url";
import discordRoutes, { closeInstanceDb } from "./routes/discord.js";
import luckyRoutes from "./routes/lucky.js";
import castRoutes from "./routes/cast.js";
import { closeCast } from "./services/cast/scanner.js";
import plexRoutes, { COPY_LIMIT_KBPS } from "./routes/plex.js";
import seerrRoutes from "./routes/seerr.js";
import historyRoutes from "./routes/history.js";
import plexAccountRoutes from "./routes/plex-account.js";
import logRoutes from "./routes/logs.js";
import qbtManagerRoutes from "./routes/qbt-manager.js";
import presenceRoutes from "./routes/presence.js";
import { startAdminServer } from "./admin/server.js";
import { meterUpload } from "./services/upload-meter.js";
import { requireAuth, closeSessionDb } from "./middleware/auth.js";
import { proxyAuth, proxyAuthRequired, loadProxyAuthKey } from "./middleware/proxy-auth.js";
import { hlsLimiters } from "./middleware/hls-limit.js";
import { fromThisMachine } from "./middleware/local-request.js";
import { noteVisits, visitReport, withVisitId } from "./services/visits.js";
import { knownPerson, perPerson } from "./middleware/per-person.js";
import * as thumbCache from "./services/thumb-cache.js";
import { startCacheWarmer, stopCacheWarmer } from "./services/cache-warmer.js";
import { closeHistoryDb } from "./services/watch-history.js";
import { closePlexAccountsDb } from "./services/plex-accounts.js";
import { closeDetailCache } from "./services/detail-cache.js";
import { anyRoomPlaying, attachWebSocketServer, closeWebSocketServer } from "./services/sync.js";
import { directStreamCacheDir, directStreamMemoryBytes } from "./services/direct-stream.js";
import { startDataCleanup } from "./services/data-cleanup.js";
import { transcodeCacheBytes } from "./services/segment-prefetch.js";
import { checkFfmpeg, detectHardware, ffmpegPreviewsOn, mediaPathMap, segmentMemoryBytes } from "./services/ffmpeg/config.js";
import { checkLibraryPaths, libraryReadabilityText } from "./services/ffmpeg/library-check.js";
import { plexJSON } from "./services/plex.js";
import { answerOnFormerPort, FORMER_PORT } from "./services/former-ports.js";
import { lookAtPlexServer } from "./services/plex-server.js";
import { ACCESS_SETTINGS, accessInWords } from "./services/guild-access.js";
import { closeOpenInstancesDb } from "./services/open-instances.js";
import { liveSettings, onSettings } from "./services/live-settings.js";

reportSettings();

/**
 * What the activity needs before it can work at all. A server without it used
 * to stop at once; now it runs, for the dashboard, where it is filled in, and
 * the activity says that it hasn't been set up until then.
 */
let missing: string[] = [];
liveSettings(["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "PLEX_URL", "PLEX_TOKEN", "REDIRECT_URI"], () => {
  const was = missing.length;
  missing = settingsMissing();
  if (missing.length) console.warn(`[Settings] the activity waits for these to be set in the dashboard: ${missing.join(", ")}`);
  else if (was) console.log("[Settings] everything the activity needs is set");
});
/** Nothing missing, and the settings are the owner's own (settings-store.ts settingsLost). */
const ready = () => missing.length === 0 && !settingsLost();
const NOT_SET_UP = {
  code: "not-set-up",
  error: "This activity has not been set up yet. The owner can complete the setup in the dashboard.",
} as const;

/** ALLOWED_ORIGINS, and the public address, which is always one of them. */
let allowedOrigins: string[] = [];
liveSettings(["ALLOWED_ORIGINS", "REDIRECT_URI"], () => {
  const own = (() => {
    try { return [new URL(process.env.REDIRECT_URI ?? "").origin]; } catch { return []; }
  })();
  const given = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  allowedOrigins = [...new Set([...given, ...own])];
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set("trust proxy", 1);
const PORT = parseInt(process.env.PORT || "3725", 10);


app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // 'wasm-unsafe-eval' — libass, which draws typeset ASS subtitles
        // (StyledSubtitleLayer), is WebAssembly in a worker, and the worker's
        // script is served under this same policy. It lets WebAssembly be
        // compiled and nothing else: eval and new Function stay refused.
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        // blob: — hls.js attaches its MediaSource via URL.createObjectURL, so
        // without it the <video> src is refused.
        mediaSrc: ["'self'", "blob:"],
        // data: — Vite inlines any asset under 4 KB, which is five of the six
        // ratings icons. Under 'self' alone they were blocked and rendered as
        // broken images, while the one file over the limit loaded fine.
        imgSrc: ["'self'", "data:"],
        // hls.js builds its transmuxer worker from a blob. Refused, it falls
        // back to demuxing on the main thread — silently, no error, just jank.
        workerSrc: ["'self'", "blob:"],
        connectSrc: ["'self'", "https://discord.com", "https://*.discord.com", "https://*.discordsays.com", "wss://*.discord.gg", "wss://*.discordsays.com", "wss:", "ws:"],
        // Discord embeds Activities in an iframe from *.discordsays.com —
        // frame-ancestors must allow it or the browser blocks the embed
        frameAncestors: ["'self'", "https://discord.com", "https://*.discord.com", "https://*.discordsays.com"],
      },
    },
    frameguard: false, // Allow Discord iframe embedding (X-Frame-Options superseded by frame-ancestors)
  }),
);

// Who opens the activity, for the dashboard: first, to hear every answer (services/visits.ts).
app.use(noteVisits);
app.post("/api/visit", ...visitReport);

// Discord's signed proxy headers, before anything is answered — see proxy-auth.ts.
void loadProxyAuthKey();
app.use(proxyAuth);

app.use(
  cors({
    origin: (_origin, answer) => answer(null, allowedOrigins),
    methods: ["GET", "POST", "PUT", "DELETE"],
  }),
);

// Log batches are the one payload that legitimately exceeds the general 10kb
// ceiling — a couple of hundred player events with their fields attached. Runs
// first so body-parser marks the body as read and the global limit below skips
// it; every other route keeps the tighter cap.
app.use("/api/logs", express.json({ limit: "512kb" }));
app.use(express.json({ limit: "10kb" }));

const isDev = process.env.NODE_ENV !== "production";

// Twenty a person. Where Discord hasn't signed who it is, an address is as
// many people as Cloudflare has behind it (see per-person.ts).
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: (req, res) => (isDev || !knownPerson(req, res) ? 200 : 20),
  keyGenerator: perPerson,
  message: { code: "too-many-attempts", error: "Too many attempts. Please wait a few minutes, then try again." },
  standardHeaders: true,
  legacyHeaders: false,
});
// Asked again by Try again, while somebody waits for the activity to be
// started: on a sign-in already made, so nothing can be guessed with it.
const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 1000 : 200,
  keyGenerator: perPerson,
  message: { code: "too-many-attempts", error: "Too many attempts. Please wait a few minutes, then try again." },
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 5000 : 600,
  keyGenerator: perPerson,
  // The cache warmer, which calls our own routes over loopback: a full pass is
  // 600 requests against a budget of 600, and it stopped itself halfway.
  skip: fromThisMachine,
  standardHeaders: true,
  legacyHeaders: false,
});

// Thumbnails get their own high ceiling — a single 200-item library page
// fires ~200 poster requests, so counting them against the general API
// limiter locked users out of every /api endpoint mid-browse.
const thumbLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 50000 : 5000,
  keyGenerator: perPerson,
  standardHeaders: true,
  legacyHeaders: false,
});

// Segments, not the parts they are asked for in — see hlsLimiters.
const hlsLimiter = hlsLimiters(isDev ? 50000 : 3000);

// Diagnostics ship on a timer from every connected client, so they'd eat most
// of the general budget on their own. Own ceiling, sized for a full room.
const logLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 20000 : 4000,
  keyGenerator: perPerson,
  standardHeaders: true,
  legacyHeaders: false,
});

// Who is on screen, asked for as it is worked out: once a second at first, and
// a player going from episode to episode would use up the general budget.
const castLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 20000 : 1500,
  keyGenerator: perPerson,
  standardHeaders: true,
  legacyHeaders: false,
});

// Nothing works until the required settings are in: said as that, and not as
// whatever would fail first.
app.use("/api", (req, res, next) => {
  if (ready() || req.path === "/health") next();
  else res.status(503).json(NOT_SET_UP);
});

// Private service polling has its own authentication and rate budget.
app.use("/api/integrations/qbt-manager", qbtManagerRoutes);
app.use("/api/token", authLimiter);
app.use("/api/register", registerLimiter);
app.use("/api/plex/hls/seg", hlsLimiter);
app.use("/api/plex/hls/seg.mp4", hlsLimiter);
app.use("/api/plex/hls/ping", hlsLimiter);
app.use("/api/plex/thumb", thumbLimiter);
app.use("/api/logs", logLimiter);
app.use("/api/cast", castLimiter);
// General API limiter — skip paths that have their own dedicated limiter
app.use("/api", (req, res, next) => {
  if (
    req.path.startsWith("/plex/hls/seg") ||
    req.path.startsWith("/plex/hls/ping") ||
    req.path.startsWith("/plex/thumb") ||
    req.path.startsWith("/logs") ||
    req.path === "/cast" ||
    req.path.startsWith("/cast/") ||
    req.path === "/presence/artwork" ||
    req.path.startsWith("/presence/artwork/") ||
    req.path === "/token" ||
    req.path === "/register"
  ) {
    return next();
  }
  return apiLimiter(req, res, next);
});

/**
 * GET /api/health
 *
 * Reports whether the thing this server exists to proxy is actually reachable.
 * The container HEALTHCHECK used to hit `/`, which express.static answers from
 * disk without involving Plex at all — so the container stayed green through a
 * total Plex outage and the status meant nothing.
 *
 * Unauthenticated on purpose (Docker's health probe has no session) but it
 * reveals nothing beyond up/down, and the result is cached so a probe every 30s
 * can't turn into a Plex request every 30s per prober.
 */
let healthAt = 0;
let healthOk = false;
const HEALTH_TTL_MS = 20_000;

app.get("/api/health", async (_req, res) => {
  // Waiting to be set up isn't ill: there is no Plex to reach yet.
  if (!ready()) {
    res.json({ status: "setup", plex: "not set", uptimeS: Math.round(process.uptime()) });
    return;
  }
  const now = Date.now();
  if (now - healthAt > HEALTH_TTL_MS) {
    try {
      const { plexFetch } = await import("./services/plex.js");
      const probe = await plexFetch("/identity");
      probe.body?.cancel().catch(() => {});
      healthOk = probe.ok;
    } catch {
      healthOk = false;
    }
    healthAt = now;
  }
  res.status(healthOk ? 200 : 503).json({
    status: healthOk ? "ok" : "degraded",
    plex: healthOk ? "reachable" : "unreachable",
    uptimeS: Math.round(process.uptime()),
  });
});

app.use("/api", discordRoutes);
app.use("/api/presence", presenceRoutes);
app.use("/api/plex", requireAuth, plexRoutes);
app.use("/api/lucky", requireAuth, luckyRoutes);
app.use("/api/cast", requireAuth, castRoutes);
app.use("/api/seerr", requireAuth, seerrRoutes);
app.use("/api/history", requireAuth, historyRoutes);
app.use("/api/plex-account", requireAuth, plexAccountRoutes);
app.use("/api/logs", requireAuth, logRoutes);

const clientDist = path.resolve(__dirname, "../../client/dist");
const indexPath = path.join(clientDist, "index.html");

/**
 * The Discord application id, handed to the browser at request time.
 *
 * Vite resolves `import.meta.env` at *build* time, so the id used to be a
 * string literal compiled into the bundle — which meant an image was built for
 * one Discord application and setting DISCORD_CLIENT_ID in compose did nothing
 * for the client half. Anyone running a prebuilt image got someone else's id
 * and an Activity that never initialised.
 *
 * Injecting it here makes one image work for every deployment, which is what
 * the environment variable always implied. The client prefers this over its
 * compiled fallback; see useDiscord.ts.
 *
 * JSON.stringify does the quoting and escaping. The `<` is escaped separately
 * because a JSON string may legally contain `</script>`, which would close the
 * tag early — the value is our own env var rather than user input, but this is
 * cheap and the failure would be baffling.
 */
function indexHtml(): string {
  const html = fs.readFileSync(indexPath, "utf8");
  const literal = JSON.stringify(process.env.DISCORD_CLIENT_ID ?? "").replace(/</g, "\\u003c");
  return html.replace(
    "</head>",
    `  <script>window.__DISCORD_CLIENT_ID__=${literal};</script>\n  </head>`,
  );
}

// Read once at startup, and again for another application id: this is on the
// path of every page load. A miss is not fatal: in development the client is
// served by Vite and this file does not exist.
let cachedIndex: string | null = null;
liveSettings(["DISCORD_CLIENT_ID"], () => {
  try {
    cachedIndex = indexHtml();
  } catch {
    console.warn("[Client] no built index.html — serving the API only");
  }
});

/** The page before the server is set up: without an application id Discord's own code can't start, to say anything. */
const SETUP_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Plex Discord Theater</title>
<style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:#0d0d0d;color:#f0f0f0;font:15px/1.5 Inter,system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}h1{font-size:20px;font-weight:600;margin:0}p{margin:0;max-width:440px;color:#a0a0a0}</style></head>
<body><h1>Setup required</h1><p>${NOT_SET_UP.error}</p></body></html>`;

// index: false so "/" falls through to the handler below rather than being
// answered from disk, which would skip the injection above.
app.use(express.static(clientDist, { index: false }));
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!ready()) {
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(SETUP_PAGE);
    return;
  }
  if (cachedIndex === null) {
    res.status(404).end();
    return;
  }
  // Each load has an id of its own in it, so none may be kept for the next.
  res.setHeader("Cache-Control", "no-cache");
  res.type("html").send(withVisitId(cachedIndex, res));
});
app.use(answerFailures);

/**
 * Say which optional integrations are actually on.
 *
 * Every one of these fails *silently* when unconfigured — no ratings row, no
 * collection or recommendation rows, no request button, Discover detail 401s —
 * and each one has been mistaken for a bug at some point. One line at startup
 * turns "why is this row empty" into something you can answer by reading the
 * log you already have.
 */
function reportIntegrations(): void {
  const on = (name: string, enabled: boolean, note = "") =>
    `${enabled ? "✓" : "·"} ${name}${enabled || !note ? "" : ` (${note})`}`;
  // The VPS relay is gone: Discord's proxy, and its cache, is the relay now.
  // A server still given its settings says they do nothing, rather than
  // leaving whoever set them to wonder why the relay sees no traffic.
  if (process.env.VPS_RELAY_URL || process.env.VPS_RELAY_KEY) {
    console.warn("[Config] VPS_RELAY_URL and VPS_RELAY_KEY are no longer used: segments go through Discord's proxy, which caches them for every viewer, and the players share them. They can be removed.");
  }
  console.log(
    "[Config]",
    [
      on("TMDB", !!process.env.TMDB_API_KEY, "no collections / recommendations / person pages"),
      on("TVDB", !!process.env.TVDB_API_KEY?.trim(), "missing-episode lists fall back to TMDB numbering"),
      on("Requests", !!process.env.SEERR_URL, "Seerr request flow off"),
      on("Discover", !!process.env.PLEX_ACCOUNT_TOKEN, "online search detail may 401"),
      on("HEVC", process.env.HEVC_TRANSCODE !== "0", "H.264 only"),
      on(
        `Direct Stream for files averaging up to ${COPY_LIMIT_KBPS} kbps`,
        process.env.DIRECT_STREAM !== "0",
        "every title re-encoded",
      ),
      `Access: ${accessInWords()}`,
      on("Proxy authentication", proxyAuthRequired(), "reachable outside Discord; turn it on once it is on in the Developer Portal"),
    ].join("   "),
  );
  const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
  console.log(
    "[Config] films being played:",
    `copied ones kept until the stream ends, ${mb(directStreamMemoryBytes())} in memory (DIRECT_STREAM_MEMORY_MB)`,
    `and the rest on disk at ${directStreamCacheDir()} (STREAM_CACHE_DIR);`,
    `re-encoded ones ${mb(transcodeCacheBytes())} in memory (TRANSCODE_CACHE_MB), the rest on Plex's disk`,
  );
}

/**
 * Which engine makes the streams, and for ffmpeg whether it is there to.
 * PLAYBACK_ENGINE=ffmpeg without ffmpeg falls back to Plex for everything.
 */
async function reportEngine(): Promise<void> {
  if (process.env.PLAYBACK_ENGINE?.trim().toLowerCase() !== "ffmpeg") {
    console.log("[Config] playback engine: Plex");
    return;
  }
  const found = await checkFfmpeg();
  if (!found.ok) {
    console.warn(`[Config] playback engine: ffmpeg wanted (PLAYBACK_ENGINE=ffmpeg) but not found (${found.error}); every stream goes to Plex`);
    return;
  }
  const map = mediaPathMap();
  const hw = await detectHardware();
  console.log(
    "[Config] playback engine: ffmpeg —",
    `${found.version};`,
    `copies H.264, HEVC and AV1 files itself, HDR included, and Opus and FLAC sound, for the players that decode them;`,
    `re-encodes on ${hw.note}, subtitles burned in (text ones from their text, with their fonts);`,
    `${segmentMemoryBytes() / 1024 ** 2} MB of segments kept in memory;`,
    ffmpegPreviewsOn() ? "previews made for files Plex has none for;" : "no previews made (FFMPEG_PREVIEWS=off);",
    map.length ? `library at ${map.map(([from, to]) => `${from} → ${to}`).join(", ")} (MEDIA_PATH_MAP)` : "library at Plex's own paths",
  );
  try {
    const libraries = await checkLibraryPaths((p) => plexJSON(p));
    const text = libraryReadabilityText(libraries);
    const short = libraries.some((l) => l.looked > 0 && l.readable < l.looked);
    (short ? console.warn : console.log)(`[Config] library on the mount: ${text}`);
  } catch (err) {
    console.warn(`[Config] library on the mount: couldn't ask Plex for files to look for (${String(err)})`);
  }
}

// Said again when any of it is changed; and ffmpeg and the GPU looked for
// again, as at a start, when what they go by is.
onSettings([
  "TMDB_API_KEY", "TVDB_API_KEY", "SEERR_URL", "PLEX_ACCOUNT_TOKEN", "HEVC_TRANSCODE", "DIRECT_STREAM", "DIRECT_STREAM_MAX_KBPS",
  "VIDEO_BITRATE_KBPS", "DIRECT_STREAM_MEMORY_MB", "TRANSCODE_CACHE_MB", "DISCORD_PROXY_AUTH", ...ACCESS_SETTINGS,
], reportIntegrations);
let engineReport: Promise<void> = Promise.resolve();
onSettings([
  "PLAYBACK_ENGINE", "MEDIA_PATH_MAP", "FFMPEG_HWACCEL", "FFMPEG_HWACCEL_DEVICE", "FFMPEG_TONEMAP", "FFMPEG_SEGMENT_MEMORY_MB", "FFMPEG_PREVIEWS", "PLEX_URL", "PLEX_TOKEN",
], () => { engineReport = engineReport.then(reportEngine, reportEngine); });

const server = app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  // How long from the process starting to taking requests: a player rides a
  // restart out on what it holds, so this is what it has to cover.
  console.log(`[Startup] taking requests ${process.uptime().toFixed(1)} s after the process started`);
  reportIntegrations();
  void lookAtPlexServer();
  engineReport = reportEngine();
  startDataCleanup(directStreamCacheDir());
  // Pre-fill the detail-page caches (metadata, cast, collections, related) in
  // the background so opening a title doesn't wait on Plex and TMDB. Started
  // from the listen callback because it calls back into our own HTTP port.
  startCacheWarmer(Number(PORT), anyRoomPlaying);
});

const formerPort = answerOnFormerPort(server, "PORT", FORMER_PORT, [process.env.ADMIN_PORT?.trim()]);
attachWebSocketServer(server);
// What the port sends, for the dashboard's server upload.
meterUpload(server);

// The dashboard, on a port of its own (ADMIN_PORT).
const admin = startAdminServer(PORT);

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down gracefully`);
  stopCacheWarmer();
  // Its live feeds hold their connections open; they would keep it up.
  admin?.close();
  const { stopAllActiveSessions } = await import("./routes/plex.js");
  await Promise.race([
    stopAllActiveSessions(),
    new Promise<void>((resolve) => setTimeout(resolve, 8000)),
  ]);
  // Close WebSocket connections first — server.close() won't complete while
  // WS connections are alive (they hold the underlying HTTP upgrade sockets open)
  closeWebSocketServer();
  formerPort?.close();
  closeCast();
  server.close(() => {
    thumbCache.close();
    closeSessionDb();
    closeInstanceDb();
    closeOpenInstancesDb();
    closeHistoryDb();
    closePlexAccountsDb();
    closeDetailCache();
    closeLogger(); // last — everything above may still log on the way out
    process.exit(0);
  });
  // Fallback: force exit if server.close() hangs (e.g. lingering keep-alive connections)
  setTimeout(() => {
    console.warn("Shutdown timeout — forcing exit");
    closeLogger();
    process.exit(1);
  }, 15000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
