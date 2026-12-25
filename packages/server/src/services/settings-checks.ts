/**
 * Trying a service with the settings in force, for the dashboard: whether
 * Plex answers, and which one it is; whether a key is taken. Asked for after
 * a change, so a wrong one is found out there and not by whoever watches next.
 *
 * What comes back is a sentence for the page. Nothing of a key or token is in
 * it, nor in the log.
 */
import type { SettingDef } from "./settings-schema.js";

export type CheckName = NonNullable<SettingDef["check"]>;
export interface CheckResult {
  ok: boolean;
  text: string;
}

const TIMEOUT_MS = 10_000;
const good = (text: string): CheckResult => ({ ok: true, text });
const bad = (text: string): CheckResult => ({ ok: false, text });
/** A setting to try with: the one in force, or one about to be saved. */
type Setting = (name: string) => string;
export const inForce: Setting = (name) => process.env[name]?.trim() ?? "";

/** Why a request got no answer, in words. */
function unreachable(who: string, err: unknown): CheckResult {
  const e = err as { name?: string; cause?: { code?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return bad(`${who} did not answer in time`);
  const code = e?.cause?.code;
  return bad(code === "ENOTFOUND" ? `${who} could not be found at this address`
    : code === "ECONNREFUSED" ? `${who} refused the connection. Check the address and port`
    : `${who} could not be reached`);
}

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** Plex, at the address and with the token given. */
export function askPlex(env: Setting, path: string): Promise<Response> {
  return get(`${env("PLEX_URL").replace(/\/$/, "")}${path}`, { "X-Plex-Token": env("PLEX_TOKEN"), "X-Plex-Client-Identifier": "plex-discord-theater" });
}

const checks: Record<CheckName, (env: Setting) => Promise<CheckResult>> = {
  async plex(env) {
    if (!env("PLEX_URL") || !env("PLEX_TOKEN")) return bad("Enter both the Plex address and the Plex token");
    try {
      const res = await askPlex(env, "/");
      if (res.status === 401 || res.status === 403) return bad("Plex answered, but rejected the Plex token");
      if (!res.ok) return bad(`Plex answered with an error (${res.status})`);
      const body = (await res.json()) as { MediaContainer?: { friendlyName?: string; version?: string } };
      const { friendlyName, version } = body.MediaContainer ?? {};
      return good(`Connected to ${friendlyName || "Plex"}${version ? `, version ${version.split("-")[0]}` : ""}`);
    } catch (err) {
      return unreachable("Plex", err);
    }
  },
  async plexAccount(env) {
    const token = env("PLEX_ACCOUNT_TOKEN");
    if (!token) return bad("No Plex account token is set");
    try {
      const res = await get("https://plex.tv/api/v2/user", { "X-Plex-Token": token, "X-Plex-Client-Identifier": "plex-discord-theater" });
      if (res.status === 401 || res.status === 403) return bad("Plex rejected the Plex account token");
      if (!res.ok) return bad(`Plex answered with an error (${res.status})`);
      const user = (await res.json()) as { username?: string; title?: string };
      return good(`Signed in to Plex as ${user.username || user.title || "this account"}`);
    } catch (err) {
      return unreachable("Plex", err);
    }
  },
  async discord(env) {
    const id = env("DISCORD_CLIENT_ID");
    const secret = env("DISCORD_CLIENT_SECRET");
    if (!id || !secret) return bad("Enter both the application ID and the client secret");
    try {
      // A token for the application itself: the one thing that needs both to be right.
      const res = await fetch("https://discord.com/api/v10/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
        body: new URLSearchParams({ grant_type: "client_credentials", scope: "identify" }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) {
        void res.body?.cancel().catch(() => {});
        return good("Discord accepted the application ID and secret");
      }
      return res.status === 400 || res.status === 401
        ? bad("Discord rejected the application ID or the client secret")
        : bad(`Discord answered with an error (${res.status})`);
    } catch (err) {
      return unreachable("Discord", err);
    }
  },
  async bot(env) {
    const token = env("DISCORD_BOT_TOKEN");
    if (!token) return bad("No bot token is set");
    try {
      const res = await get("https://discord.com/api/v10/applications/@me", { Authorization: `Bot ${token}` });
      if (res.status === 401 || res.status === 403) return bad("Discord rejected this bot token");
      if (!res.ok) return bad(`Discord answered with an error (${res.status})`);
      const app = (await res.json()) as { id?: string; name?: string };
      return app.id && env("DISCORD_CLIENT_ID") && app.id !== env("DISCORD_CLIENT_ID")
        ? bad(`This token belongs to another application, ${app.name ?? app.id}`)
        : good(`Discord accepted the token${app.name ? ` for ${app.name}` : ""}`);
    } catch (err) {
      return unreachable("Discord", err);
    }
  },
  async tmdb(env) {
    const key = env("TMDB_API_KEY");
    if (!key) return bad("No TMDB key is set");
    try {
      const res = await get(`https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(key)}`);
      void res.body?.cancel().catch(() => {});
      return res.ok ? good("TMDB accepted the key")
        : res.status === 401 ? bad("TMDB rejected this key. Copy the API Key, not the Read Access Token")
        : bad(`TMDB answered with an error (${res.status})`);
    } catch (err) {
      return unreachable("TMDB", err);
    }
  },
  async tvdb(env) {
    const key = env("TVDB_API_KEY");
    if (!key) return bad("No TheTVDB key is set");
    try {
      const pin = env("TVDB_PIN");
      const res = await fetch(`${env("TVDB_API_BASE").replace(/\/$/, "") || "https://api4.thetvdb.com/v4"}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(pin ? { apikey: key, pin } : { apikey: key }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      void res.body?.cancel().catch(() => {});
      return res.ok ? good("TheTVDB accepted the key")
        : res.status === 401 ? bad(pin ? "TheTVDB rejected this key or PIN" : "TheTVDB rejected this key. A subscriber key also needs its PIN")
        : bad(`TheTVDB answered with an error (${res.status})`);
    } catch (err) {
      return unreachable("TheTVDB", err);
    }
  },
  async seerr(env) {
    const url = env("SEERR_URL").replace(/\/$/, "");
    if (!url) return bad("No Seerr address is set");
    try {
      const status = await get(`${url}/api/v1/status`);
      if (!status.ok) return bad(`Seerr answered with an error (${status.status})`);
      const { version } = (await status.json().catch(() => ({}))) as { version?: string };
      const login = await fetch(`${url}/api/v1/auth/plex`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ authToken: env("PLEX_ACCOUNT_TOKEN") || env("PLEX_TOKEN") }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      void login.body?.cancel().catch(() => {});
      return login.ok ? good(`Connected to Seerr${version ? `, version ${version}` : ""}`)
        : bad("Seerr answered, but did not accept the Plex account token");
    } catch (err) {
      return unreachable("Seerr", err);
    }
  },
};

/** By the settings in force, or by ones about to be saved. */
export async function checkSetting(name: unknown, by: Setting = inForce): Promise<CheckResult | null> {
  if (typeof name !== "string" || !Object.hasOwn(checks, name)) return null;
  return checks[name as CheckName](by);
}
