import crypto from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Request, Response, NextFunction } from "express";
import { getSessionUserId } from "./auth.js";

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
 */

const MODE = (process.env.DISCORD_PROXY_AUTH ?? "").trim().toLowerCase();
export const proxyAuthRequired = ["require", "required", "true", "on", "1", "yes"].includes(MODE);

const EXEMPT = [/^\/api\/health$/, /^\/api\/presence\/artwork(\/|$)/, /^\/api\/integrations\/qbt-manager(\/|$)/];
/** Seconds of clock difference forgiven on expires_at. */
const EXPIRY_SKEW_S = 30;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

let publicKey: crypto.KeyObject | null = null;
let keyLoading: Promise<void> | null = null;
let keyFailedAt = 0;

function keyFromHex(hex: string): crypto.KeyObject {
  const raw = Buffer.from(hex.trim(), "hex");
  if (raw.length !== 32) throw new Error("a Discord public key is 32 bytes of hex");
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
}

/** Load the application's public key; called at startup and again after a failure. */
export function loadProxyAuthKey(): Promise<void> {
  if (publicKey) return Promise.resolve();
  if (keyLoading) return keyLoading;
  keyLoading = (async () => {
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
    } finally {
      keyLoading = null;
    }
  })();
  return keyLoading;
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
function payloadUserId(payload: ProxyPayload): string | null {
  for (const key of ["user_id", "userId"]) if (typeof payload[key] === "string") return payload[key] as string;
  const user = payload.user;
  if (user && typeof user === "object" && typeof (user as { id?: unknown }).id === "string") return (user as { id: string }).id;
  return null;
}

let shapeLogged = false;
const loggedRefusals = new Map<string, number>();

function noteRefusal(reason: string, path: string): void {
  const n = (loggedRefusals.get(reason) ?? 0) + 1;
  loggedRefusals.set(reason, n);
  // The first few of each kind, then every hundredth: enough to see, not a flood.
  if (n <= 5 || n % 100 === 0) console.warn("[ProxyAuth] refused", { reason, path: path.slice(0, 80), count: n });
}

export type ProxyCheck =
  | { ok: true; payload: ProxyPayload | null }
  | { ok: false; status: number; reason: string };

/**
 * Check a request's proxy headers. `token` is the session it carries, if
 * any: a payload that names a Discord user must name that session's user.
 */
export function checkProxyHeaders(headers: IncomingHttpHeaders, token?: string, now = Date.now()): ProxyCheck {
  const signature = header(headers, "x-signature-ed25519");
  const timestamp = header(headers, "x-signature-timestamp");
  const payloadB64 = header(headers, "x-discord-proxy-payload");
  if (!signature && !timestamp && !payloadB64) {
    return proxyAuthRequired ? { ok: false, status: 401, reason: "not through Discord" } : { ok: true, payload: null };
  }
  if (!signature || !timestamp || !payloadB64) return { ok: false, status: 401, reason: "incomplete proxy headers" };
  if (!publicKey) {
    if (Date.now() - keyFailedAt > 30_000) void loadProxyAuthKey();
    return { ok: false, status: 503, reason: "public key not loaded yet" };
  }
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
  let verified = false;
  try {
    const sig = signatureBytes(signature);
    verified = crypto.verify(null, payloadBytes, publicKey, sig)
      // Discord's examples sign the payload alone; a signature over the
      // timestamp and payload together is Discord's too, so it's taken as well.
      || crypto.verify(null, Buffer.concat([Buffer.from(timestamp), payloadBytes]), publicKey, sig);
  } catch {
    verified = false;
  }
  if (!verified) return { ok: false, status: 401, reason: "invalid signature" };

  if (!shapeLogged) {
    shapeLogged = true;
    const shape = Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, Array.isArray(v) ? "array" : typeof v]));
    console.log("[ProxyAuth] signed requests are arriving; payload fields:", JSON.stringify(shape));
  }

  const signedUser = payloadUserId(payload);
  if (signedUser && token) {
    const sessionUser = getSessionUserId(token);
    if (sessionUser && sessionUser !== signedUser) return { ok: false, status: 401, reason: "session belongs to another user" };
  }
  return { ok: true, payload };
}

/** For the socket upgrade, which has no Express response: why it's refused, or null. */
export function proxyAuthRefusal(headers: IncomingHttpHeaders, token?: string): string | null {
  const check = checkProxyHeaders(headers, token);
  if (check.ok) return null;
  noteRefusal(check.reason, "socket");
  return check.reason;
}

export function proxyAuth(req: Request, res: Response, next: NextFunction): void {
  if (EXEMPT.some((re) => re.test(req.path))) {
    next();
    return;
  }
  const authorization = req.headers.authorization;
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : (typeof req.query.token === "string" ? req.query.token : undefined);
  const check = checkProxyHeaders(req.headers, token);
  if (!check.ok) {
    noteRefusal(check.reason, req.path);
    if (req.path.startsWith("/api/")) {
      res.status(check.status).json({
        code: "not-through-discord",
        error: "This can only be used inside Discord, as an activity.",
      });
    } else {
      res.status(check.status).type("text").send("This can only be used inside Discord, as an activity.");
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
