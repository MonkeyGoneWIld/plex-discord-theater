import crypto from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Request, Response, NextFunction } from "express";
import { getSessionUserId, isInternalSession, isValidSession, sessionOpenIn, sessionRefusal, sessionSignedByDiscord } from "./auth.js";
import { adminHooks } from "../services/admin-hooks.js";
import { openToAll, serverRefusal, someMayOpen } from "../services/guild-access.js";
import { liveSettings, onSettings } from "../services/live-settings.js";

/**
 * Discord's proxy authentication: every request that comes through Discord's
 * activity proxy (the app's *.discordsays.com address) can carry a payload
 * Discord signed with the application's key —
 *
 *   X-Discord-Proxy-Payload  base64 JSON: who is asking, created_at, expires_at
 *   X-Signature-Timestamp    the payload's created_at
 *   X-Signature-Ed25519      Discord's signature over the payload
 *
 * — once "Proxy Authentication" is on for the application in the Developer
 * Portal. With DISCORD_PROXY_AUTH=require the server answers only such
 * requests: the activity can't be loaded, browsed or streamed by going to the
 * server's own address from a browser, or by anything else that isn't Discord.
 * Off (the default, since the setting has to be on in the portal first), a
 * request carrying the headers is still checked, so forged ones are refused.
 *
 * The key is the application's public key: DISCORD_PUBLIC_KEY, or else read
 * from Discord at startup (it's public: /applications/<id>/rpc).
 *
 * Not checked: the health probe (Docker's, from inside), presence artwork
 * (fetched by Discord's image proxy from outside the activity), and the
 * qBittorrent manager's endpoint, which has its own key.
 *
 * Discord's proxy signs only requests that carry its token, which it keeps in
 * a cookie in the activity's frame. A browser that keeps no cookie there —
 * Firefox with its stricter privacy settings — gets the page signed (Discord's
 * launch carries a ticket) and nothing after it: on 17 December Firefox's
 * request for the page's script came unsigned, was refused, and the activity
 * stayed black, where the live version, without this, played. So two things
 * unsigned are let through even when it is required: the page's build files
 * (the same public scripts, styles and fonts for everybody, nothing of the
 * library or the films), and requests carrying a session made on a sign-in
 * Discord did sign (the client asks the SDK for a ticket for it — the proxy
 * signs a request carrying one, cookie or not; auth.ts sessionSignedByDiscord).
 * A browser that isn't Discord gets neither: no signed sign-in, no session.
 */

let required = false;
liveSettings(["DISCORD_PROXY_AUTH"], () => {
  required = ["require", "required", "true", "on", "1", "yes"].includes((process.env.DISCORD_PROXY_AUTH ?? "").trim().toLowerCase());
});
export function proxyAuthRequired(): boolean {
  return required;
}

/** Asked for by something that isn't a viewer, and never signed. */
export const NOT_FOR_VIEWERS = [/^\/api\/health$/, /^\/api\/presence\/artwork(\/|$)/, /^\/api\/integrations\/qbt-manager(\/|$)/];
/** The page's build files: Vite's hashed bundles under /assets, and the files at the top beside the page. */
const BUILD_FILE = /^\/(?:assets\/[^/]+|[^/]+\.(?:js|mjs|css|map|woff2?|ttf|otf|png|jpe?g|gif|svg|ico|webp|avif|webmanifest))$/i;
/** Signing in and joining, before a session has anything of its own. */
const SIGN_IN = /^\/api\/(token|register)$/;
/** Seconds of clock difference forgiven on expires_at. */
const EXPIRY_SKEW_S = 30;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

let publicKey: crypto.KeyObject | null = null;
/** The application `publicKey` is of. */
let keyApp = "";
/**
 * The keys before it, when the application or its key was changed while people
 * watched. Their requests are signed for the application they opened the
 * activity in until they leave it, so a session that was already signed in
 * goes on by the key it came in on. Nobody new comes in by one.
 */
const formerKeys: Array<{ key: crypto.KeyObject; app: string }> = [];
let keyLoading: Promise<void> | null = null;
let keyFailedAt = 0;

// Another application, or another key for it: looked up again.
onSettings(["DISCORD_CLIENT_ID", "DISCORD_PUBLIC_KEY"], () => {
  if (publicKey) formerKeys.unshift({ key: publicKey, app: keyApp });
  formerKeys.splice(3);
  publicKey = null;
  keyFailedAt = 0;
  void (keyLoading ?? Promise.resolve()).then(() => { publicKey = null; return loadProxyAuthKey(); });
});

function keyFromHex(hex: string): crypto.KeyObject {
  const raw = Buffer.from(hex.trim(), "hex");
  if (raw.length !== 32) throw new Error("a Discord public key is 32 bytes of hex");
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
}

/** Load the application's public key; called at startup and again after a failure. */
export function loadProxyAuthKey(): Promise<void> {
  if (publicKey) return Promise.resolve();
  if (keyLoading) return keyLoading;
  const loading = (async () => {
    keyApp = process.env.DISCORD_CLIENT_ID ?? "";
    try {
      const fromEnv = process.env.DISCORD_PUBLIC_KEY;
      if (fromEnv) {
        publicKey = keyFromHex(fromEnv);
        return;
      }
      const appId = process.env.DISCORD_CLIENT_ID;
      if (!appId) throw new Error("no DISCORD_CLIENT_ID to look the key up by");
      const res = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/rpc`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Discord answered ${res.status}`);
      const body = (await res.json()) as { verify_key?: unknown };
      if (typeof body.verify_key !== "string") throw new Error("Discord gave no verify_key");
      publicKey = keyFromHex(body.verify_key);
    } catch (err) {
      keyFailedAt = Date.now();
      console.warn("[ProxyAuth] couldn't load the application's public key:", err instanceof Error ? err.message : String(err));
    }
  })();
  keyLoading = loading;
  // Not in the function itself: with DISCORD_PUBLIC_KEY it is done before it
  // returns, so it stayed "loading" for good and no other key was ever read.
  return loading.finally(() => { if (keyLoading === loading) keyLoading = null; });
}

/** How long a signed request waits for a key that is being looked up. */
const KEY_WAIT_MS = 5_000;

/**
 * A signed request that nothing can check yet, the key being looked up: what
 * it waits for, or null. The server listens before Discord has answered, and
 * the pages people have open ask at once: on 22 December each restart of the
 * test bot refused their segments, logs and pages for its first moments.
 */
export function proxyKeyOnItsWay(headers: IncomingHttpHeaders, token?: string): Promise<void> | null {
  if (publicKey || !keyLoading || !header(headers, "x-discord-proxy-payload")) return null;
  if (formerKeys.length && token && isValidSession(token)) return null;
  let timer: ReturnType<typeof setTimeout>;
  const enough = new Promise<void>((resolve) => { timer = setTimeout(resolve, KEY_WAIT_MS); });
  return Promise.race([keyLoading, enough]).finally(() => clearTimeout(timer));
}

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function signatureBytes(signature: string): Buffer {
  return /^[0-9a-f]{128}$/i.test(signature) ? Buffer.from(signature, "hex") : Buffer.from(signature, "base64");
}

export interface ProxyPayload {
  [key: string]: unknown;
  created_at?: unknown;
  expires_at?: unknown;
}

/** The Discord user a payload names, if it names one. */
export function payloadUserId(payload: ProxyPayload): string | null {
  for (const key of ["user_id", "userId"]) if (typeof payload[key] === "string") return payload[key] as string;
  const user = payload.user;
  if (user && typeof user === "object" && typeof (user as { id?: unknown }).id === "string") return (user as { id: string }).id;
  return null;
}

let shapeLogged = false;
/** Whether a request signed by Discord has come in since the server started: whether Proxy Authentication is on over there. */
export function signedByDiscordSeen(): boolean {
  return shapeLogged;
}
const loggedRefusals = new Map<string, number>();

/**
 * Where a refused request came from, to tell a stray browser from Discord:
 * its address and agent, and the names of its headers (never their values).
 * Three refusals two minutes before the first launch on 11 December came from
 * something that wasn't Discord, and the log couldn't say what.
 */
function origin(headers: IncomingHttpHeaders, ip?: string): Record<string, string> {
  const from = header(headers, "cf-connecting-ip") ?? header(headers, "x-forwarded-for")?.split(",")[0]?.trim() ?? ip ?? "?";
  return {
    from,
    agent: (header(headers, "user-agent") ?? "none").slice(0, 120),
    headers: Object.keys(headers).filter((h) => !/^(authorization|cookie)$/i.test(h)).sort().join(" "),
  };
}

function noteRefusal(reason: string, path: string, headers: IncomingHttpHeaders, ip?: string): void {
  const n = (loggedRefusals.get(reason) ?? 0) + 1;
  loggedRefusals.set(reason, n);
  // The first few of each kind, then every hundredth: enough to see, not a flood.
  if (n <= 5 || n % 100 === 0) console.warn("[ProxyAuth] refused", { reason, path: path.slice(0, 80), count: n, ...origin(headers, ip) });
}

export type ProxyCheck =
  | { ok: true; payload: ProxyPayload | null }
  /** `payload`: refused, but signed by Discord for whoever it names. */
  | { ok: false; status: number; reason: string; code?: string; error?: string; payload?: ProxyPayload };

/**
 * Check a request's proxy headers. `token` is the session it carries, if
 * any: a payload that names a Discord user must name that session's user.
 */
export function checkProxyHeaders(headers: IncomingHttpHeaders, token?: string, now = Date.now(), path = ""): ProxyCheck {
  const signature = header(headers, "x-signature-ed25519");
  const timestamp = header(headers, "x-signature-timestamp");
  const payloadB64 = header(headers, "x-discord-proxy-payload");
  if (!signature && !timestamp && !payloadB64) {
    return required ? { ok: false, status: 401, reason: "not through Discord" } : { ok: true, payload: null };
  }
  if (!signature || !timestamp || !payloadB64) return { ok: false, status: 401, reason: "incomplete proxy headers" };
  if (!publicKey && Date.now() - keyFailedAt > 30_000) void loadProxyAuthKey();
  const keys = [
    ...(publicKey ? [{ key: publicKey, app: process.env.DISCORD_CLIENT_ID ?? "" }] : []),
    ...(formerKeys.length && token && isValidSession(token) ? formerKeys : []),
  ];
  if (!keys.length) return { ok: false, status: 503, reason: "public key not loaded yet" };
  const payloadBytes = Buffer.from(payloadB64, "base64");
  let payload: ProxyPayload;
  try {
    const parsed = JSON.parse(payloadBytes.toString("utf8"));
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    payload = parsed as ProxyPayload;
  } catch {
    return { ok: false, status: 401, reason: "unreadable payload" };
  }
  if (String(payload.created_at) !== timestamp) return { ok: false, status: 401, reason: "timestamp doesn't match payload" };
  if (typeof payload.expires_at !== "number" || payload.expires_at + EXPIRY_SKEW_S < Math.floor(now / 1000)) {
    return { ok: false, status: 401, reason: "expired proxy token" };
  }
  let by: (typeof keys)[number] | undefined;
  try {
    const sig = signatureBytes(signature);
    // Discord's examples sign the payload alone; a signature over the
    // timestamp and payload together is Discord's too, so it's taken as well.
    const signers = keys.filter(({ key }) => crypto.verify(null, payloadBytes, key, sig)
      || crypto.verify(null, Buffer.concat([Buffer.from(timestamp), payloadBytes]), key, sig));
    // Of the application the payload names, where one is: a public key left
    // in the settings after the application was changed is the old one's, and
    // people inside were taken for the new one's and refused.
    by = signers.find(({ app }) => app === payload.application_id) ?? signers[0];
  } catch {
    by = undefined;
  }
  if (!by) {
    return publicKey ? { ok: false, status: 401, reason: "invalid signature" }
      : { ok: false, status: 503, reason: "public key not loaded yet" };
  }

  if (!shapeLogged) {
    shapeLogged = true;
    const shape = Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, Array.isArray(v) ? "array" : typeof v]));
    console.log("[ProxyAuth] signed requests are arriving; payload fields:", JSON.stringify(shape));
  }

  // Signed by Discord for this application, and from somewhere it may be used:
  // the guild Discord names (11 December: application_id, user_id, guild_id,
  // channel_id, surface…) holds every request to that, not only the launch.
  // Where not everybody may start one, that is an activity somebody who may
  // opened there, and signing in, on the way to opening or joining one. Signing
  // in is let through wherever it is: /register turns away whoever may not be
  // there, in the same words, and the dashboard can then say who it was by
  // name, which only the sign-in tells (25 December).
  const appId = by.app;
  if (appId && typeof payload.application_id === "string" && payload.application_id !== appId) {
    return { ok: false, status: 401, reason: "signed for another application" };
  }
  const signedGuild = typeof payload.guild_id === "string" && payload.guild_id ? payload.guild_id : null;
  if (signedGuild && !openToAll(signedGuild)) {
    const somebodyMay = someMayOpen(signedGuild);
    if (!SIGN_IN.test(path) && !(token && sessionOpenIn(token, signedGuild))) {
      const who = payloadUserId(payload);
      // The dashboard shows who was turned away, and where, to be let in from
      // there. Where one may be open for them to join, this can be the page of
      // somebody on their way into it, and /register says who was turned away.
      if (who && !somebodyMay) adminHooks.refused({ at: now, userId: who, username: null, guildId: signedGuild });
      return { ok: false, status: 403, reason: "server not permitted", payload, ...(token ? sessionRefusal(token, signedGuild) : serverRefusal(signedGuild, who)) };
    }
  }

  const signedUser = payloadUserId(payload);
  if (signedUser && token) {
    const sessionUser = getSessionUserId(token);
    if (sessionUser && sessionUser !== signedUser) return { ok: false, status: 401, reason: "session belongs to another user" };
  }
  return { ok: true, payload };
}

/** Why a request that wasn't from an allowed place was refused: not from Discord at all, or from it and not to be confirmed. */
function inWords(check: { status: number; reason: string }): { code: string; error: string } {
  if (check.reason === "not through Discord") return { code: "not-through-discord", error: "This activity can only be opened in Discord. Please start it from a Discord server or chat." };
  if (check.status === 503) return { code: "unavailable", error: "The server cannot verify requests from Discord at the moment. Please try again in a minute." };
  return { code: "not-verified", error: "Your connection from Discord could not be verified. Please close the activity and start it again." };
}

/** For the socket upgrade, which has no Express response: why it's refused, or null. */
export function proxyAuthRefusal(headers: IncomingHttpHeaders, token?: string): string | null {
  const check = checkProxyHeaders(headers, token);
  if (check.ok) return null;
  if (unsignedButSigned(check, token, "socket", headers)) return null;
  noteRefusal(check.reason, "socket", headers);
  return check.reason;
}

/** Sessions already said to have come in unsigned on their signed sign-in, so it is said once each. */
const unsignedSaid = new Set<string>();

/**
 * Unsigned — carrying no proxy headers at all — but with a session made on a
 * sign-in Discord signed: from inside Discord, in a browser that keeps no
 * cookie there (see the top). A forged or broken signature is still refused.
 */
function unsignedButSigned(check: ProxyCheck, token: string | undefined, path: string, headers: IncomingHttpHeaders): boolean {
  if (check.ok || check.reason !== "not through Discord" || !token || !sessionSignedByDiscord(token)) return false;
  if (!unsignedSaid.has(token)) {
    if (unsignedSaid.size > 500) unsignedSaid.clear();
    unsignedSaid.add(token);
    console.log("[ProxyAuth] unsigned, let in on a session Discord signed the sign-in of (a browser keeping no cookie in Discord's frame)", {
      path: path.slice(0, 80), agent: (header(headers, "user-agent") ?? "none").slice(0, 120),
    });
  }
  return true;
}

export function proxyAuth(req: Request, res: Response, next: NextFunction): void {
  if (NOT_FOR_VIEWERS.some((re) => re.test(req.path))) {
    next();
    return;
  }
  const authorization = req.headers.authorization;
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : (typeof req.query.token === "string" ? req.query.token : undefined);
  // The server asking itself (the cache warmer): its own session, from this
  // machine's socket, which no header can fake.
  const peer = req.socket.remoteAddress ?? "";
  if ((peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1") && isInternalSession(token)) {
    next();
    return;
  }
  const wait = proxyKeyOnItsWay(req.headers, token);
  if (wait) {
    void wait.then(() => { if (!res.destroyed) checked(req, res, next, token); }).catch(next);
    return;
  }
  checked(req, res, next, token);
}

function checked(req: Request, res: Response, next: NextFunction, token: string | undefined): void {
  const check = checkProxyHeaders(req.headers, token, Date.now(), req.path);
  // Turned away or not, who Discord says it is: for the dashboard's visits only (services/visits.ts).
  if (!check.ok && check.payload) res.locals.discordSaid = check.payload;
  // The page's own scripts, styles and fonts, unsigned: the same for
  // everybody and nothing of the library (see the top).
  if (!check.ok && check.reason === "not through Discord" && (req.method === "GET" || req.method === "HEAD") && BUILD_FILE.test(req.path)) {
    next();
    return;
  }
  if (unsignedButSigned(check, token, req.path, req.headers)) {
    res.locals.discordProxy = null;
    next();
    return;
  }
  // The page itself loads in a server that isn't permitted, so it can say so
  // in its own words; everything it asks of the server is refused.
  if (!check.ok && check.reason === "server not permitted" && !req.path.startsWith("/api/")) {
    next();
    return;
  }
  if (!check.ok) {
    noteRefusal(check.reason, req.path, req.headers, req.ip);
    const { code, error } = check.error ? { code: check.code ?? "not-through-discord", error: check.error } : inWords(check);
    // For the dashboard, where the answer is only words.
    res.locals.refusedAs = code;
    if (req.path.startsWith("/api/")) {
      res.status(check.status).json({ code, error });
    } else {
      res.status(check.status).type("text").send(error);
    }
    return;
  }
  res.locals.discordProxy = check.payload;
  next();
}

/** For tests. */
export function setProxyAuthKeyForTests(hex: string | null): void {
  publicKey = hex ? keyFromHex(hex) : null;
  shapeLogged = false;
}
