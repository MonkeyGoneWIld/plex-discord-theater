/**
 * Whether the application was added to a Discord server, or is only used there.
 *
 * Discord lets an app be added to a server by somebody who manages it, and to
 * an account by anybody: then they can start its activity in every server they
 * are in, one that has never heard of it included. An activity looks the same
 * either way. What tells them apart is the application's own commands: Discord
 * lets it read them for a server it was added to, and answers "Missing Access"
 * for any other (25 December: tried with servers of both kinds, some with the
 * owner in them). It takes no more than the client ID and secret.
 *
 * Discord doesn't say when it was added, except of a bot in the server, to the
 * bot itself: with a bot token that is asked too, and which servers it is in,
 * the ones nobody has opened the activity in among them.
 */
import { onSettings } from "./live-settings.js";

const API = "https://discord.com/api/v10";
const WAIT_MS = 8_000;
const MISSING_ACCESS = 50001;

export interface Added {
  added: boolean;
  /** When, where Discord says. */
  at: number | null;
}

let bearer: { token: string; until: number } | null = null;
let botId: string | null = null;
/** Told to wait: not asked again until then. */
let quietUntil = 0;
onSettings(["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_BOT_TOKEN"], () => {
  bearer = null;
  botId = null;
});

const json = async (res: Response) => (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;

/** A token of the application's own, which lasts a week. */
async function appToken(): Promise<string | null> {
  if (bearer && bearer.until > Date.now()) return bearer.token;
  const [id, secret] = [process.env.DISCORD_CLIENT_ID, process.env.DISCORD_CLIENT_SECRET];
  if (!id || !secret) return null;
  const res = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "applications.commands.update" }),
    signal: AbortSignal.timeout(WAIT_MS),
  });
  const body = (await json(res)) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!res.ok || typeof body?.access_token !== "string") {
    // Refused now is refused in a minute: the settings have to change first, or Discord to be better.
    quietUntil = Date.now() + 5 * 60_000;
    return null;
  }
  bearer = { token: body.access_token, until: Date.now() + Math.max(60, (Number(body.expires_in) || 3_600) - 3_600) * 1_000 };
  return bearer.token;
}

/** When the bot joined a server it is in, with a bot token; null without one, or where it was added without its bot. */
async function joinedAt(guildId: string): Promise<number | null> {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) return null;
  const get = (path: string) => fetch(`${API}${path}`, { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(WAIT_MS) });
  if (!botId) {
    const me = (await json(await get("/users/@me"))) as { id?: unknown } | null;
    if (typeof me?.id !== "string") return null;
    botId = me.id;
  }
  const res = await get(`/guilds/${encodeURIComponent(guildId)}/members/${botId}`);
  const member = res.ok ? (await json(res)) as { joined_at?: unknown } | null : (await res.body?.cancel(), null);
  const at = typeof member?.joined_at === "string" ? Date.parse(member.joined_at) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** A server the bot is added to, as Discord lists it. */
export interface ListedServer { id: string; name: string; members: number | null }
/** As many as Discord gives at a time, and no more than so many times: it is asked again every ten minutes. */
const LIST_PAGE = 200;
const LIST_PAGES = 25;

/** Every server its bot is in, whether anybody has opened the activity there or not; null without a bot token, or where Discord didn't say. */
export async function listServers(): Promise<ListedServer[] | null> {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token || Date.now() < quietUntil) return null;
  const out: ListedServer[] = [];
  try {
    for (let n = 0; n < LIST_PAGES; n += 1) {
      const after = out.length ? `&after=${out[out.length - 1]!.id}` : "";
      const res = await fetch(`${API}/users/@me/guilds?limit=${LIST_PAGE}&with_counts=true${after}`, { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(WAIT_MS) });
      const body = await json(res);
      if (!res.ok || !Array.isArray(body)) {
        if (res.status === 429) quietUntil = Date.now() + Math.min(300, Number((body as { retry_after?: unknown } | null)?.retry_after) || 5) * 1_000;
        return null;
      }
      for (const g of body as Array<{ id?: unknown; name?: unknown; approximate_member_count?: unknown }>) {
        if (typeof g?.id === "string" && typeof g.name === "string") out.push({ id: g.id, name: g.name, members: Number.isInteger(g.approximate_member_count) ? Number(g.approximate_member_count) : null });
      }
      if (body.length < LIST_PAGE) break;
    }
    return out;
  } catch {
    return null;
  }
}

/** Whether it is added to this server now; null where Discord didn't say. */
export async function askAdded(guildId: string): Promise<Added | null> {
  if (Date.now() < quietUntil) return null;
  try {
    const token = await appToken();
    if (!token) return null;
    const res = await fetch(`${API}/applications/${encodeURIComponent(process.env.DISCORD_CLIENT_ID!)}/guilds/${encodeURIComponent(guildId)}/commands`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(WAIT_MS),
    });
    if (res.ok) {
      await res.body?.cancel();
      return { added: true, at: await joinedAt(guildId).catch(() => null) };
    }
    const body = (await json(res)) as { code?: unknown; retry_after?: unknown } | null;
    if (res.status === 403 && body?.code === MISSING_ACCESS) return { added: false, at: null };
    if (res.status === 401) bearer = null;
    if (res.status === 429) quietUntil = Date.now() + Math.min(300, Number(body?.retry_after) || 5) * 1_000;
    return null;
  } catch {
    // Discord away: asked again next time.
    return null;
  }
}
