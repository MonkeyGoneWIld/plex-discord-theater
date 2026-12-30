/**
 * The admin page with made-up rooms, for working on it without a bot, Plex
 * or Discord: `npm run build -w packages/client`, then `npm run dev:admin`,
 * then http://localhost:3730 (or `npm run dev:admin -w packages/client` for
 * the page itself on 5174, rebuilt on every change). The password is
 * ADMIN_PASSWORD, or "admin-fixture" when that is unset; FIXTURE_FIRST_RUN=1
 * is a server just installed, with no password and nothing filled in, and
 * FIXTURE_LOST=1 one whose saved settings couldn't be read.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "admin-fixture-"));
process.env.LOG_TO_FILE = "0";
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-fixture-logs-"));
process.env.LOG_DIR = logDir;
// For the wiki's picture of the Cast page: a scan kept by a real server, where the posters are (see POSTERS).
const scans = path.join(import.meta.dirname, ".posters", "cast.sqlite");
if (fs.existsSync(scans)) fs.copyFileSync(scans, path.join(process.env.THUMB_CACHE_DIR, "cast.sqlite"));
const day = new Date().toISOString().slice(0, 10);
const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();
fs.writeFileSync(path.join(logDir, `theater-${day}.log`), [
  `${at(300)} [Discord] instance registered room=i-156985 guild=999000111000000001 channel=888000111000000001`,
  `${at(290)} [FFmpeg] copying session=1dcef3c0 ratingKey=58861 fromS=0 video=hevc hdr=SDR bits=10 audio=ac3 2ch → aac 2ch 256k`,
  `${at(288)} [Sync] a stream of their own, by what each can play room=i-156985 from=427812:0 to=427812:0/8bit who=robin why=hevc+tenBit`,
  `${at(287)} [FFmpeg] re-encoding session=0e9e5924 ratingKey=58861 why=10-bit picture: frames dropped on this player video=hevc → hevc Main 4000k`,
  `${at(286)} [PlexReport] showing a stream in Plex's Now Playing session=1dcef3c0 ratingKey=58861`,
  `${at(200)} [WARN] [HLS] Stop refused — others are still on this stream session=eec5874e reason=effect-cleanup`,
  `${at(120)} [ERROR] [Plex] metadata request failed status=503 path=/library/metadata/58861`,
  `${at(60)} [client:pv5xdvgb] [Buffer] stall ended stalledMs=840 bufAheadS=12.4`,
].join("\n") + "\n");
fs.writeFileSync(path.join(logDir, "theater-2026-11-09.log"), `2026-11-09T18:00:00.000Z [Sync] yesterday's line\n`);

const firstRun = process.env.FIXTURE_FIRST_RUN === "1";
const password = firstRun ? "" : process.env.ADMIN_PASSWORD?.trim() || "admin-fixture";
const port = Number(process.env.ADMIN_PORT) || 3730;
// Settings as a compose file would give them, all made up.
if (!firstRun) {
  Object.assign(process.env, {
    DISCORD_CLIENT_ID: "100000000000000009", DISCORD_CLIENT_SECRET: "fixture-secret", REDIRECT_URI: "https://theater.example.com",
    PLEX_URL: "http://127.0.0.1:32400", PLEX_TOKEN: "fixture-token", ALLOWED_GUILD_IDS: "999000111000000001,777000222000000001,555000333000000001,990000000000000003",
    SERVER_USER_IDS: "777000222000000001:200000000000000001,200000000000000002,402115789012345678", SERVER_SESSION_HOURS: "777000222000000001:72", TMDB_API_KEY: "fixture-key", PLAYBACK_ENGINE: "ffmpeg", CAST_IN_SCENE: "1",
    MEDIA_PATH_MAP: "/data/media=>/media", DIRECT_STREAM_MAX_KBPS: "150000", WARM_CACHE: "0",
  });
}
if (process.env.FIXTURE_LOST === "1") fs.writeFileSync(path.join(process.env.THUMB_CACHE_DIR, "settings.json"), "");
await import("../src/services/settings-store.js");

const { createAdminApp, adminDbPath } = await import("../src/admin/server.js");
const { AdminPassword } = await import("../src/admin/password.js");
const { Recorder } = await import("../src/admin/recorder.js");
const { setAdminHooks } = await import("../src/services/admin-hooks.js");
const { rememberStreamNotes } = await import("../src/services/stream-notes.js");
const { attachWebSocketServer } = await import("../src/services/sync.js");
const { createSession, grantSession } = await import("../src/middleware/auth.js");
const { instanceHosts } = await import("../src/routes/discord.js");
const { openInstance, seenInstance } = await import("../src/services/open-instances.js");
const { WebSocket } = await import("ws");
const { backfill, AGENTS } = await import("./admin-fixture-history.js");

// Its history, recorded as on a real server, into the fixture's own folder:
// six weeks of it made up first, for the graphs.
await backfill(adminDbPath(), Date.now());
// Which servers the bot was added to: one three weeks ago and used before that, one never, one already when it was first looked at.
const FILM_CLUB = "999000111000000001";
/** The servers it is in, as Discord lists them with a bot token: two where it is used, and some where nobody has yet. */
const ADDED = [
  { id: FILM_CLUB, name: "Film Club", members: 1_284 }, { id: "777000222000000001", name: "Late Shows", members: 96 },
  ...["Harbour Lights", "Pixel Garden", "The Long Table", "Night Shift", "Cartographers", "Tea and Static", "Old Projector", "Second Breakfast", "Quiet Hours", "Weekend Matinee", "Paper Lanterns", "Studio B"]
    .map((name, i) => ({ id: `61200044400000${String(1000 + i * 37)}`, name, members: 12 + i * i * 41 })),
];
const recorder = new Recorder({
  dbPath: adminDbPath(), askAdded: async (id) => ({ added: ADDED.some((s) => s.id === id), at: null }), listServers: async () => ADDED,
});
{
  const db = new Database(adminDbPath());
  const DAY = 86_400_000;
  const put = db.prepare("INSERT OR IGNORE INTO server_installs (guild_id, at, added, since) VALUES (?, ?, ?, ?)");
  const found = Date.now() - 21 * DAY;
  put.run(FILM_CLUB, Date.now() - 38 * DAY, 0, null);
  put.run(FILM_CLUB, found, 1, found - 9 * 60_000);
  put.run("555000333000000001", Date.now() - 38 * DAY, 0, null);
  put.run("333000444000000001", Date.now() - DAY, 0, null);
  put.run("777000222000000001", Date.now() - 12 * DAY, 1, null);
  db.close();
}
setAdminHooks(recorder);
recorder.start();
// Posters and running times, made up: a coloured card with the title's first letters.
const FIXTURE_TITLES: Record<string, [string, string, number, string | null, number | null, number | null]> = {
  "58859": ["episode", "The Night Taxi", 24, "Ghost Stories", 1, 1], "58860": ["episode", "The Red Paper", 24, "Ghost Stories", 1, 2],
  "58861": ["episode", "The Piano", 24, "Ghost Stories", 1, 3], "80001": ["movie", "Perfect Blue", 81, null, null, null],
  "80002": ["movie", "Paprika", 90, null, null, null], "80003": ["movie", "Tokyo Godfathers", 92, null, null, null],
  "173951": ["movie", "The Long Goodbye", 112, null, null, null], "95397": ["episode", "Good News About Hell", 57, "Severance", 1, 1],
  "129": ["movie", "Spirited Away", 125, null, null, null], "80004": ["movie", "Millennium Actress", 87, null, null, null],
};
/** In the years they came out: with their posters in, any other looks wrong. */
const YEARS: Record<string, number> = { "Perfect Blue": 1997, "Paprika": 2006, "Tokyo Godfathers": 2003, "The Long Goodbye": 1973, "Spirited Away": 2001, "Millennium Actress": 2001 };
/** For the wiki's pictures: real posters, "<title>.jpg", where this folder has them. It stays out of the repository; without it the cards are drawn. */
const POSTERS = path.join(import.meta.dirname, ".posters");
const fixtureTitles = {
  info: async (ratingKey: string) => {
    const f = FIXTURE_TITLES[ratingKey];
    return f ? { ratingKey, type: f[0], title: f[1], show: f[3], season: f[4], episode: f[5], year: f[0] === "movie" ? YEARS[f[1]] ?? 1990 + (Number(ratingKey) % 30) : null,
      durationS: f[2] * 60, poster: true,
      tracks: { 1: "English (AAC Stereo)", 2: "Japanese (AC3 5.1)", 3: "English (SRT)", 4: "English (SDH, PGS)" } } : null;
  },
  poster: async (ratingKey: string) => {
    const own = path.join(POSTERS, `${ratingKey.replace(/\D/g, "")}.jpg`);
    if (fs.existsSync(own)) return { type: "image/jpeg", body: fs.readFileSync(own) };
    const f = FIXTURE_TITLES[ratingKey];
    if (!f) return null;
    const name = f[3] ?? f[1];
    const real = path.join(POSTERS, `${name}.jpg`);
    if (fs.existsSync(real)) return { type: "image/jpeg", body: fs.readFileSync(real) };
    const hue = (Number(ratingKey) * 47) % 360;
    const letters = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`
      + `<stop offset="0" stop-color="hsl(${hue} 55% 42%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 60% 18%)"/></linearGradient></defs>`
      + `<rect width="300" height="450" fill="url(#g)"/><text x="150" y="250" font-family="Georgia, serif" font-size="96" font-weight="700" `
      + `fill="rgba(255,255,255,.9)" text-anchor="middle">${letters}</text></svg>`;
    return { type: "image/svg+xml", body: Buffer.from(svg) };
  },
};
// What Plex has to choose from, for the settings that name libraries, collections or titles.
const FIXTURE_CHOICES = {
  library: [["1", "Movies", "Movies"], ["2", "TV Shows", "TV shows"], ["3", "Anime Movies", "Movies"], ["4", "Anime", "TV shows"]],
  collection: [["7001", "A24", "Movies · 41 titles"], ["7002", "Christmas Classics", "Movies · 18 titles"], ["7003", "Halloween Night", "Movies · 26 titles"],
    ["7004", "Satoshi Kon", "Anime Movies · 4 titles"], ["7005", "Studio Ghibli", "Anime Movies · 23 titles"], ["7006", "Weekend Binge", "TV Shows · 9 titles"]],
  title: [...Object.entries(FIXTURE_TITLES).filter(([, t]) => t[0] === "movie").map(([k, t]) => [k, t[1], `${YEARS[t[1]] ?? 1990 + (Number(k) % 30)} · Movie`]),
    ["91001", "Severance", "2022 · TV show"], ["91002", "Ghost Stories", "2000 · TV show"], ["91003", "The Lord of the Rings: The Fellowship of the Ring", "2001 · Movie"]],
} as Record<"library" | "collection" | "title", string[][]>;
const fixtureChoices = {
  search: async (of: "library" | "collection" | "title", q: string) => {
    await new Promise((r) => setTimeout(r, 200));
    return FIXTURE_CHOICES[of].filter((c) => c[1]!.toLowerCase().includes(q.trim().toLowerCase())).map(([key, name, detail]) => ({ key: key!, name: name!, detail: detail! }));
  },
  named: async (of: "library" | "collection" | "title", keys: string[]) =>
    FIXTURE_CHOICES[of].filter((c) => keys.includes(c[0]!)).map(([key, name, detail]) => ({ key: key!, name: name!, detail: detail! })),
};
// The names of its Discord servers and channels, as an Activity would have said them.
for (const [id, name, guildId] of [["999000111000000001", "Film Club", null], ["888000111000000001", "Movie Night", "999000111000000001"],
  ["777000222000000001", "Late Shows", null], ["666000222000000001", "Main Hall", "777000222000000001"], ["555000333000000001", "Study Group", null],
  ["444000333000000001", "Lounge", "555000333000000001"]] as Array<[string, string, string | null]>) {
  // Channels as Discord types them, for their icons: two voice channels and a text one.
  recorder.place({ at: Date.now(), kind: guildId ? "channel" : "guild", id, name, guildId,
    channelType: guildId ? (id === "444000333000000001" ? 0 : 2) : null });
}
// Two who aren't on the lists of who may use it, and tried: one in a server of their own, one in a personal chat.
for (const e of [{ userId: "402115789012345690", username: "sam", guildId: "333000444000000001", guildName: "Weekend Watchers" },
  { userId: "402115789012345691", username: "noor", guildId: null }]) recorder.refused({ at: Date.now() - 25 * 60_000, ...e });
// Who opened it: some turned away, one error, one who never signed in, and three who didn't come through Discord.
{
  const ago = (min: number) => Date.now() - min * 60_000;
  const DISCORD = AGENTS.desktop;
  const heard: Array<Parameters<typeof recorder.visit>[0]> = [];
  const visit = (o: Record<string, unknown>) => heard.push({ step: "join", via: "signed", visitId: null, userId: null, username: null, guildId: undefined, channelId: null, roomId: null,
    status: 200, code: null, message: null, ip: null, country: null, agent: DISCORD, path: "/", ...o } as never);
  const SAM = { userId: "402115789012345690", username: "sam", guildId: "333000444000000001", guildName: "Weekend Watchers", channelId: "444111555000000001" };
  const NOT_HERE = { status: 403, code: "guild-not-permitted", message: "This Discord server is not authorized to use this activity. Please contact the owner to request access." };
  for (const min of [27, 26, 25]) visit({ at: ago(min), ...SAM, ...NOT_HERE });
  visit({ at: ago(25), userId: "402115789012345691", username: "noor", guildId: null, channelId: "444111555000000002", status: 403, code: "user-not-permitted", agent: AGENTS.iphone,
    message: "You are not on the list of users who can start this activity in personal chats. You can join once an authorized user starts it." });
  visit({ at: ago(190), userId: "402115789012345692", username: "ivy", guildId: "999000111000000001", channelId: "888000111000000001", step: "page", agent: AGENTS.android });
  visit({ at: ago(320), userId: "402115789012345693", username: "theo", guildId: "999000111000000001", channelId: "888000111000000001", step: "sign-in", status: 400, message: "Token exchange failed" });
  visit({ at: ago(44), userId: "402115789012345679", username: "jo", guildId: "999000111000000001", channelId: "888000111000000001", agent: AGENTS.firefox, status: 403, code: "user-not-permitted",
    message: "You are not on this server's list of users who can start this activity. You can join once an authorized user starts it, or contact the owner to request access." });
  const outside = (min: number, ip: string, country: string | null, agent: string, paths: string[], status = 401) => {
    paths.forEach((p, i) => visit({ at: ago(min) + i * 20_000, step: "request", via: "direct", ip, country, agent, path: p, status,
      ...(status >= 400 ? { code: "not-through-discord", message: "This activity can only be opened in Discord. Please start it from a Discord server or chat." } : {}) }));
  };
  outside(75, "203.0.113.42", "CA", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0", ["/", "/api/plex/sections"]);
  outside(400, "198.51.100.23", "NL", "python-requests/2.32.3", ["/", "/.env", "/wp-login.php", "/admin", "/api/v1/users", "/config.json", "/login"]);
  outside(1_500, "192.168.1.40", null, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36", ["/"], 200);
  for (const e of heard.sort((x, y) => x.at - y.at)) recorder.visit(e);
}
const access = new AdminPassword(process.env.THUMB_CACHE_DIR, (text) => console.log(`[Admin] ${text}`), password);
access.offerSetup(`http://localhost:${port}`);
const server = http.createServer(createAdminApp({ password: access, recorder, titles: fixtureTitles, choices: fixtureChoices,
  // What Seerr would say of each request now: one available, one declined, the rest pending.
  requestState: async (_type, tmdbId) => (tmdbId === 129 ? { mediaStatus: 5, requestStatus: 2 } : tmdbId === 95396 ? { mediaStatus: 1, requestStatus: 3 } : { mediaStatus: 2, requestStatus: 1 }) }));
attachWebSocketServer(server);
await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
const origin = `http://127.0.0.1:${port}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function join(roomId: string, userId: string, username: string, device: string) {
  // As signing in from where the activity runs grants it (routes/discord.ts).
  const guildId = instanceHosts.get(roomId)?.guildId ?? null;
  const token = createSession(userId, guildId ? [guildId] : []);
  grantSession(token, roomId, guildId);
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?token=${token}`);
  const seen: Array<{ type: string }> = [];
  ws.on("message", (d) => seen.push(JSON.parse(String(d))));
  // Closed while its settings are lost (FIXTURE_LOST): nobody gets in.
  const open = await new Promise<boolean>((r) => { ws.once("open", () => r(true)); ws.once("error", () => r(false)); });
  if (!open) return () => {};
  ws.send(JSON.stringify({ type: "join", sessionToken: token, instanceId: roomId, userId, username, device }));
  for (let i = 0; i < 80 && !seen.some((m) => m.type === "state"); i++) await sleep(25);
  const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
  send({ type: "watching", value: true });
  return send;
}

// A room on two streams of an episode: the host's 10-bit copy, and a viewer's
// own 8-bit re-encode, their player dropping 10-bit frames.
const ghosts = "i-156985-fixture";
instanceHosts.set(ghosts, { hostUserId: "100000000000000001", guildId: "999000111000000001", channelId: "888000111000000001", createdAt: Date.now() - 40 * 60_000 });
const copy = crypto.randomUUID();
rememberStreamNotes(copy, {
  engine: "ffmpeg", video: "copy", kbps: 3837, videoFrom: "HEVC Main 10 · 10-bit · SDR · 1440×1080 · 23.976 fps", range: "SDR",
  audio: "transcode", audioFrom: "AC3 2.0", audioTo: "AAC 2.0", audioKbps: 256, audioReason: "Unsupported codec (AC3)",
});
const host = await join(ghosts, "100000000000000001", "alex", AGENTS.desktop);
host({ type: "play", ratingKey: "58861", title: "Ghost Stories — S01E03", subtitles: false, hlsSessionId: copy,
  position: 312, sessionOffset: 0, audioStreamId: 0, subtitleStreamId: 0 });
const kit = await join(ghosts, "402115789012345678", "kit", AGENTS.iphone);
const jo = await join(ghosts, "402115789012345679", "jo", AGENTS.firefox);
const robin = await join(ghosts, "402115789012345680", "robin", AGENTS.chrome);
robin({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 0 });
const encode = crypto.randomUUID();
rememberStreamNotes(encode, {
  engine: "ffmpeg", encoder: "qsv", video: "transcode", reason: "10-bit picture: transcoded at this viewer's request",
  kbps: 4000, allowed: 20000, videoFrom: "HEVC Main 10 · 10-bit · SDR · 1440×1080 · 23.976 fps", videoTo: "HEVC Main · 1440×1080", range: "SDR",
  audio: "copy", audioFrom: "AAC 2.0",
});
await sleep(100);
robin({ type: "variant-session", hlsSessionId: encode, sessionOffset: 0 });
// Subtitles each player draws itself over the host's stream: kit English,
// jo the SDH ones; kit turns them off a little later (Activity's Subtitle
// column, History's Subtitles).
kit({ type: "set-tracks", audioStreamId: 0, subtitleStreamId: 3, drawn: true });
jo({ type: "set-tracks", audioStreamId: 0, subtitleStreamId: 4, drawn: true });
setTimeout(() => kit({ type: "set-tracks", audioStreamId: 0, subtitleStreamId: 0, drawn: true }), 25_000);
// Each player's segments, as it says it had them: alex's from the server
// through Montreal, kit's nine in ten out of the cache Toronto shares with it,
// jo's all from the server through Tokyo, robin's on its own stream.
let segment = 0;
const fetched = () => {
  const first = segment === 0;
  const sns = Array.from({ length: first ? 40 : 2 }, () => ++segment);
  for (const [say, session, colo, late, hit] of [[host, copy, "YUL", 0, () => 0], [kit, copy, "YYZ", 1, (sn: number) => (sn % 10 ? 1 : 0)],
    [jo, copy, "NRT", 2, () => 0], [robin, encode, "YYZ", 0, () => 0]] as const) {
    const got = sns.map((sn) => [sn, colo, 3_000 - late * 900, 2_600 - late * 900, 1_900_000, 1_900_000 * hit(sn)]);
    setTimeout(() => say({ type: "hand", colo, session, sn: segment, inHandS: 28, got }), late * 60);
  }
};
fetched();
setInterval(fetched, 8_000);

// A film, everyone on one copy.
const film = "i-204417-fixture";
instanceHosts.set(film, { hostUserId: "200000000000000001", guildId: "777000222000000001", channelId: "666000222000000001", createdAt: Date.now() - 55 * 60_000 });
// Open for most of its three days: the time left stands out.
openInstance({ instanceId: film, guildId: "777000222000000001", channelId: "666000222000000001", openedBy: "200000000000000001" }, Date.now() - (71 * 60 + 38) * 60_000);
seenInstance(film);
const filmCopy = crypto.randomUUID();
rememberStreamNotes(filmCopy, {
  fallback: "", video: "copy", kbps: 18450, quality: "Original", videoFrom: "H.264 High · 8-bit · SDR · 1920×1080 · 24 fps", range: "SDR", audio: "copy", audioFrom: "AAC 5.1",
});
const filmHost = await join(film, "200000000000000001", "nightowl", AGENTS.vesktop);
filmHost({ type: "play", ratingKey: "173951", title: "The Long Goodbye", subtitles: false, hlsSessionId: filmCopy,
  position: 4210, sessionOffset: 0, audioStreamId: 0, subtitleStreamId: 0 });
const marlowe = await join(film, "200000000000000002", "marlowe", AGENTS.android);
filmHost({ type: "pause" });
// Both at London.
filmHost({ type: "hand", colo: "LHR", session: filmCopy, sn: 1 });
marlowe({ type: "hand", colo: "LHR", session: filmCopy, sn: 1 });

// An Activity opened with nothing chosen yet.
const idle = "i-310021-fixture";
instanceHosts.set(idle, { hostUserId: "300000000000000001", guildId: "555000333000000001", channelId: "444000333000000001", createdAt: Date.now() - 2 * 60_000 });
await join(idle, "300000000000000001", "lurker", AGENTS.edge);

// Each viewer's player, saying every 10 seconds what it has had: some from
// the bot, some from Discord's cache.
const viewers = ["100000000000000001", "402115789012345678", "402115789012345679", "402115789012345680", "200000000000000001", "200000000000000002"];
let sampled = 0;
// How far each player is from the room, and what it has downloaded ahead: robin's
// re-encode drifts and runs low now and then; the film's players are paused.
const driftOf = (i: number, k: number) => (i === 0 || i === 4 ? "n/a(host)" : i === 3 ? Math.sin(k / 3) * 0.13 : Math.sin(k + i) * 0.04);
const aheadOf = (i: number, k: number) => (i === 3 ? 4 + Math.abs(Math.sin(k / 2)) * 16 : i >= 4 ? 60 : 28 + Math.sin(k + i) * 6);
const feed = () => {
  // The first time, the last two minutes' worth: the sync and buffer charts have something to draw at once.
  const first = sampled === 0;
  const ks = first ? Array.from({ length: 12 }, (_, j) => j + 1) : [sampled + 1];
  sampled = ks[ks.length - 1];
  const now = Date.now();
  viewers.forEach((userId, i) => {
    recorder.clientLog({ at: now, userId, clientId: `fixture${i}`, entries: ks.map((k) => {
      const mb = k * (3 + i);
      return {
        t: now - (sampled - k) * 10_000, level: "LOG", tag: "Health", msg: "sample",
        data: { session: "fixture", httpMB: mb, edgeHitMB: (mb * 0.4).toFixed(1), edgeMB: (mb * 0.9).toFixed(1),
          driftS: driftOf(i, k), downloadedAheadS: aheadOf(i, k),
          bufAheadS: Math.min(30, aheadOf(i, k)), heapUsedMB: 180 + i * 20 + (k % 5) * 4,
          // robin's player drops frames now and then; the paused film shows none.
          ...(i < 4 ? { framesShown: 240, framesDropped: i === 3 && k % 4 === 0 ? 18 : 0 } : { framesShown: 0, framesDropped: 0 }),
          ...(i === 3 && Math.abs(Math.sin(k / 3)) > 0.7 ? { rateX: 1.02 } : {}),
          // Where each player is: the episode playing from 312 s, the film paused at 4210 s.
          ...(i < 4 ? { posS: 312 + k * 10, paused: false, playedS: 10 } : { posS: 4210, paused: true, playedS: 0 }) },
      };
    }) });
  });
  // What the bot's port sent in those ten seconds: about the two streams' worth.
  recorder.sent({ at: Date.now(), bytes: 11_500_000 + (sampled % 3) * 1_000_000 });
  if (sampled === 13) {
    const t = Date.now();
    recorder.clientLog({ at: t, userId: "402115789012345680", clientId: "fixture3", entries: [
      { t: t - 4_000, level: "WARN", tag: "Video", msg: "waiting (buffer starved)", data: { posS: 340, paused: false, seeking: false } },
      { t: t - 1_600, level: "LOG", tag: "Video", msg: "playing", data: { posS: 340, paused: false, seeking: false } },
    ] });
  }
};
setTimeout(feed, 3_000);
setInterval(feed, 10_000);

// How long the server took to prepare each stream: probing the files, setting the streams up,
// their first segments, robin's subtitles and the episode's seek previews; the film's copy finished.
setTimeout(() => {
  const t = Date.now();
  const step = (kind: string, hlsSessionId: string | null, ratingKey: string, ms: number, ago: number, detail: Record<string, unknown> = {}, ok = true) =>
    recorder.processing({ at: t - ago, kind: kind as never, hlsSessionId, ratingKey, ms, ok, detail });
  step("probe", copy, "58861", 412, 118_000, { streams: 4, from: "file" });
  step("stream setup", copy, "58861", 960, 117_500, { encode: false, fromS: 0 });
  step("first segment", copy, "58861", 1_340, 116_000, { encode: false, fromS: 0 });
  step("stream setup", encode, "58861", 1_480, 100_000, { encode: true, fromS: 0 });
  step("first segment", encode, "58861", 2_870, 97_000, { encode: true, fromS: 0 });
  step("subtitle", null, "58861", 2_140, 110_000, { streamId: 3, by: "ffmpeg", format: "srt", cues: 412, whole: true });
  step("previews", null, "58861", 18_400, 90_000, { frames: 708, everyS: 2 });
  step("probe", filmCopy, "173951", 380, 115_000, { streams: 3, from: "file" });
  step("stream setup", filmCopy, "173951", 820, 114_800, { encode: false, fromS: 4210 });
  step("first segment", filmCopy, "173951", 1_120, 113_500, { encode: false, fromS: 4210 });
  step("picture subtitle", null, "173951", 41_300, 70_000, { pieces: 3, bytes: 1_840_000 });
  step("whole file", filmCopy, "173951", 64_000, 50_000, { encode: false, fromS: 4210, endS: 6720, madeS: 2510, speedX: 39.2 });
}, 2_000);

// "Cast in this scene": alex and robin have it on, and the episode is still being scanned; the film was scanned a week ago.
const scanFrom = Date.now() - 9 * 60_000;
const castAsked = () => {
  const at = Date.now();
  const share = Math.min(1, 0.31 + (at - scanFrom - 9 * 60_000) / 1_500_000);
  for (const userId of ["100000000000000001", "402115789012345680"]) {
    recorder.castUse({ at, userId, ratingKey: "58861", partId: 61073, state: share < 1 ? "scanning" : "ready", anime: true, source: "film", share, from: 0.12,
      named: 9 + Math.floor(share * 6), credited: 34, pictures: Math.round(share * 2_880), firstMs: 7_400, ms: at - scanFrom, workMs: (at - scanFrom) * 0.7, keptAt: null });
  }
  recorder.castUse({ at, userId: "200000000000000002", ratingKey: "173951", partId: 210850, state: "ready", anime: false, source: "film", share: 1, from: 0,
    named: 21, credited: 38, pictures: 13_440, firstMs: null, ms: 2_710_000, workMs: null, keptAt: at - 7 * 86_400_000 });
};
setTimeout(() => {
  castAsked();
  setInterval(castAsked, 5_000);
  recorder.processing({ at: Date.now() - 500_000, kind: "cast names", ratingKey: "58861", ms: 7_400, ok: true, detail: { named: 4, anime: true, source: "film", from: 12 } });
  recorder.processing({ at: Date.now() - 20_000, kind: "cast scan", ratingKey: "173951", ms: 2_710_000, ok: true, detail: { named: 21, credited: 38, frames: 13_440, workS: 1_840, source: "film" } });
}, 4_000);

// For the Requests and Caches pages: a few requests, and files in the caches.
recorder.request({ at: Date.now() - 30 * 60_000, userId: "402115789012345678", mediaType: "movie", tmdbId: 129,
  seasons: null, outcome: "requested", status: 2, error: null, title: Promise.resolve("Spirited Away") });
recorder.request({ at: Date.now() - 12 * 60_000, userId: "402115789012345679", mediaType: "tv", tmdbId: 95396,
  seasons: [1, 2], outcome: "already requested", status: 409, error: null, title: Promise.resolve("Severance") });
recorder.request({ at: Date.now() - 2 * 60_000, userId: "200000000000000002", mediaType: "tv", tmdbId: 1399,
  seasons: "all", outcome: "failed", status: 500, error: "Seerr: no Sonarr server is set up", title: Promise.resolve("Game of Thrones") });
const cacheDir = process.env.THUMB_CACHE_DIR!;
fs.mkdirSync(path.join(cacheDir, "previews"), { recursive: true });
fs.writeFileSync(path.join(cacheDir, "previews", "123456-320-i2.bif"), Buffer.alloc(3_400_000));
fs.mkdirSync(path.join(cacheDir, "subtitles-pgs"), { recursive: true });
fs.writeFileSync(path.join(cacheDir, "subtitles-pgs", "58860-7.sup"), Buffer.alloc(820_000));
console.log(`Admin fixture on http://localhost:${port} (password: ADMIN_PASSWORD, or the fixture's default)`);
