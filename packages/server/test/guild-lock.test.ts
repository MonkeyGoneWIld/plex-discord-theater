/**
 * The guild allowlist (ALLOWED_GUILD_IDS) holds everywhere, not only at
 * /register, and Discord's proxy authentication keeps out anything that isn't
 * Discord (11 December). Until then a session from /api/token used every route
 * whether or not it had ever been let into an allowed server.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "guild-lock-"));
process.env.ALLOWED_GUILD_IDS = "111111111111111111";
process.env.DISCORD_PROXY_AUTH = "require";
process.env.LOG_TO_FILE = "0";

const { default: express } = await import("express");
const { default: discordRoutes, closeInstanceDb } = await import("../src/routes/discord.js");
const { createInternalSession, createSession, requireAuth, sessionHasInstance } = await import("../src/middleware/auth.js");
const { loadProxyAuthKey, proxyAuth, proxyAuthRefusal, proxyKeyOnItsWay, setProxyAuthKeyForTests, checkProxyHeaders } = await import("../src/middleware/proxy-auth.js");
const { instanceLocation } = await import("../src/services/guild-access.js");
const { setAdminHooks } = await import("../src/services/admin-hooks.js");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

// A key of our own standing in for the application's.
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const rawPublic = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("hex");
setProxyAuthKeyForTests(rawPublic);
function signed(payload: Record<string, unknown>, sigEncoding: "hex" | "base64" = "hex"): Record<string, string> {
  const bytes = Buffer.from(JSON.stringify(payload));
  return {
    "x-discord-proxy-payload": bytes.toString("base64"),
    "x-signature-timestamp": String(payload.created_at),
    "x-signature-ed25519": crypto.sign(null, bytes, privateKey).toString(sigEncoding),
  };
}
const nowS = () => Math.floor(Date.now() / 1000);
const fresh = (extra: Record<string, unknown> = {}) => signed({ created_at: nowS(), expires_at: nowS() + 300, ...extra });

const ALLOWED = "111111111111111111";
const OTHER = "222222222222222222";
const CHANNEL = "333333333333333333";
const inAllowed = `i-1000-gc-${ALLOWED}-${CHANNEL}`;
const inOther = `i-1001-gc-${OTHER}-${CHANNEL}`;

const app = express();
app.use(proxyAuth);
app.use(express.json());
app.use("/api", discordRoutes);
app.get("/api/plex/library", requireAuth, (_req, res) => { res.json({ ok: true }); });
app.get("/api/health", (_req, res) => { res.json({ ok: true }); });
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(method: string, url: string, token: string | null, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(`${origin}${url}`, {
    method,
    headers: { ...headers, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: { code?: string } = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, code: json.code ?? null };
}

// — Proxy authentication —
check("not through Discord: refused", (await call("GET", "/api/plex/library", null, {})).status, 401);
check("the health probe needs no signature", (await call("GET", "/api/health", null, {})).status, 200);
const forged = fresh();
forged["x-signature-ed25519"] = "00".repeat(64);
check("a forged signature: refused", (await call("GET", "/api/plex/library", null, forged)).status, 401);
check("an expired payload: refused",
  (await call("GET", "/api/plex/library", null, signed({ created_at: nowS() - 900, expires_at: nowS() - 600 }))).status, 401);
const mismatched = fresh();
mismatched["x-signature-timestamp"] = String(nowS() - 5);
check("a timestamp that isn't the payload's: refused", (await call("GET", "/api/plex/library", null, mismatched)).status, 401);
check("a hex signature is read", checkProxyHeaders(fresh() as never, undefined).ok, true);
check("…and a base64 one", checkProxyHeaders(signed({ created_at: nowS(), expires_at: nowS() + 60 }, "base64") as never).ok, true);

// — Who the dashboard hears was turned away —
{
  const { saveSettings } = await import("../src/services/settings-store.js");
  const noted: unknown[] = [];
  setAdminHooks({ refused: (e) => { noted.push([e.userId, e.guildId]); } });
  const page = () => checkProxyHeaders(fresh({ guild_id: OTHER, user_id: "500000000000000003" }) as never, undefined, Date.now(), "/").ok;
  check("opened in a server that isn't on the list, with nothing open elsewhere: noted", [page(), noted], [false, [["500000000000000003", OTHER]]]);
  saveSettings({ ANY_SERVER_USER_IDS: "500000000000000001" });
  noted.length = 0;
  page();
  check("  not where somebody allowed in every server may have opened it: they may be on their way into it", noted, []);
  saveSettings({ ANY_SERVER_USER_IDS: "" });
  // An allowed server, with only some people allowed in it.
  noted.length = 0;
  const there = (path: string) => { const r = checkProxyHeaders(fresh({ guild_id: ALLOWED, user_id: "500000000000000003" }) as never, undefined, Date.now(), path); return [r.ok, r.ok ? null : r.code ?? null]; };
  saveSettings({ SERVER_USER_IDS: `${ALLOWED}:` });
  check("in an allowed server where nobody is listed: refused, and noted", [there("/"), noted.length], [[false, "user-not-permitted"], 1]);
  check("  signing in is let through even so, for /register to say, once it is known who it is", [there("/api/token"), there("/api/register"), there("/api/plex/library")[0]], [[true, null], [true, null], false]);
  saveSettings({ SERVER_USER_IDS: `${ALLOWED}:500000000000000001` });
  check("  with somebody listed: signing in is let through, for /register to say", there("/api/token"), [true, null]);
  saveSettings({ SERVER_USER_IDS: "" });
  setAdminHooks(null);
}

// — The allowlist, through Discord —
const member = createSession("u-member", [ALLOWED, OTHER]);
check("signed in but not yet registered: no library",
  await call("GET", "/api/plex/library", member, fresh()), { status: 403, code: "guild-not-permitted" });
check("registering from a server not on the list: refused, and said why",
  await call("POST", "/api/register", member, fresh(), { instanceId: inOther, userId: "u-member", guildId: OTHER, channelId: CHANNEL }),
  { status: 403, code: "guild-not-permitted" });
check("naming the allowed server for an instance in another: refused",
  (await call("POST", "/api/register", member, fresh(), { instanceId: inOther, userId: "u-member", guildId: ALLOWED, channelId: CHANNEL })).status, 403);
check("an instance id that names no server: refused",
  (await call("POST", "/api/register", member, fresh(), { instanceId: "i-1002-made-up", userId: "u-member", guildId: ALLOWED, channelId: CHANNEL })).status, 403);
check("a DM: refused with its own words",
  (await call("POST", "/api/register", member, fresh(), { instanceId: "i-1003-pc-444444444444444444", userId: "u-member", guildId: null, channelId: "444444444444444444" })).code, "dm-not-permitted");
check("still no library after all that", (await call("GET", "/api/plex/library", member, fresh())).status, 403);
check("registering in the allowed server: let in",
  (await call("POST", "/api/register", member, fresh(), { instanceId: inAllowed, userId: "u-member", guildId: ALLOWED, channelId: CHANNEL })).status, 200);
check("and now the library opens", (await call("GET", "/api/plex/library", member, fresh())).status, 200);
check("its socket may join that party", sessionHasInstance(member, inAllowed), true);
check("but not another", sessionHasInstance(member, inOther), false);

check("a payload naming another user can't use this session",
  (await call("GET", "/api/plex/library", member, fresh({ user_id: "u-somebody-else" }))).status, 401);
check("one naming its own user can", (await call("GET", "/api/plex/library", member, fresh({ user_id: "u-member" }))).status, 200);

const outsider = createSession("u-outsider", [OTHER]);
check("somebody else in the allowed server can't join with a session from elsewhere",
  (await call("GET", "/api/plex/library", outsider, fresh())).status, 403);

// What Discord signs names the server (11 December: application_id, user_id,
// guild_id, channel_id): held to the allowlist on every request.
check("a signed request from a server not on the list: refused, even with a let-in session",
  await call("GET", "/api/plex/library", member, fresh({ user_id: "u-member", guild_id: OTHER })), { status: 403, code: "guild-not-permitted" });
check("  and from the allowed one: through", (await call("GET", "/api/plex/library", member, fresh({ user_id: "u-member", guild_id: ALLOWED }))).status, 200);
check("  the page itself still loads there, to say so", (await call("GET", "/index.html", null, fresh({ guild_id: OTHER }))).status, 404);
process.env.DISCORD_CLIENT_ID = "999999999999999999";
check("signed for another application: refused",
  (await call("GET", "/api/plex/library", member, fresh({ application_id: "888888888888888888", guild_id: ALLOWED }))).status, 401);
check("  signed for this one: through",
  (await call("GET", "/api/plex/library", member, fresh({ application_id: "999999999999999999", guild_id: ALLOWED }))).status, 200);
delete process.env.DISCORD_CLIENT_ID;

// The cache warmer asks the server itself, over loopback: on 11 December its
// collections pass was refused by both the allowlist and Proxy Authentication.
const internal = createInternalSession();
check("the server's own session, from this machine, unsigned: through", (await call("GET", "/api/plex/library", internal, {})).status, 200);
check("  an ordinary session the same way: still refused", (await call("GET", "/api/plex/library", member, {})).status, 401);

// Firefox with its stricter privacy settings keeps no cookie in Discord's
// frame, and the proxy signs only what carries one: on 17 December the page
// came signed and its script didn't, was refused, and the activity stayed
// black. The build files go through unsigned, and so does a session made on a
// sign-in Discord signed (the client asks for a ticket for it).
check("the page's script, unsigned: not refused (no such file here)", (await call("GET", "/assets/index-DL48uAfn.js", null, {})).status, 404);
check("  a font beside the page, the same", (await call("GET", "/inter.woff2", null, {})).status, 404);
check("  but nothing under /api that way", (await call("GET", "/api/plex/library.js", null, {})).status, 401);
check("  nor a build file's name with a forged signature", (await call("GET", "/assets/index-DL48uAfn.js", null, forged)).status, 401);
const firefox = createSession("u-firefox", [ALLOWED], true);
check("a session Discord signed the sign-in of, registering unsigned: let in",
  (await call("POST", "/api/register", firefox, {}, { instanceId: inAllowed, userId: "u-firefox", guildId: ALLOWED, channelId: CHANNEL })).status, 200);
check("  and the library, unsigned", (await call("GET", "/api/plex/library", firefox, {})).status, 200);
check("  its socket too", proxyAuthRefusal({} as never, firefox), null);
check("  a forged signature with it: still refused", (await call("GET", "/api/plex/library", firefox, forged)).status, 401);
check("  a payload naming somebody else with it: still refused", (await call("GET", "/api/plex/library", firefox, fresh({ user_id: "u-somebody-else" }))).status, 401);
check("a session from an unsigned sign-in, unsigned: still refused", (await call("GET", "/api/plex/library", member, {})).status, 401);
check("  its socket too", proxyAuthRefusal({} as never, member), "not through Discord");
check("no session at all, unsigned: refused", proxyAuthRefusal({} as never, undefined), "not through Discord");

check("where an instance id says it is", instanceLocation(inAllowed), { guildId: ALLOWED, channelId: CHANNEL });
check("a DM's says nowhere", instanceLocation("i-1003-pc-444444444444444444"), null);

// Just started, the key still being asked for: people's pages ask at once, and
// on 22 December each restart of the test bot refused them for a moment.
{
  const real = globalThis.fetch;
  let answer: () => Response = () => Response.json({ verify_key: rawPublic });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).startsWith("https://discord.com/")) return real(input, init);
    await new Promise((r) => setTimeout(r, 250));
    return answer();
  }) as typeof fetch;
  process.env.DISCORD_CLIENT_ID = "999999999999999999";
  setProxyAuthKeyForTests(null);
  void loadProxyAuthKey();
  check("the key still being looked up: a signed request waits for it, and is let in", (await call("GET", "/api/plex/library", member, fresh({ guild_id: ALLOWED }))).status, 200);
  check("  nothing waits once it is there", proxyKeyOnItsWay(fresh() as never), null);
  setProxyAuthKeyForTests(null);
  void loadProxyAuthKey();
  const [late, unsigned] = await Promise.all([call("GET", "/api/plex/library", member, forged), call("GET", "/api/plex/library", null, {})]);
  check("  a forged one waits too, and is refused; an unsigned one is refused at once", [late.status, unsigned.status], [401, 401]);
  answer = () => new Response("", { status: 500 });
  setProxyAuthKeyForTests(null);
  void loadProxyAuthKey();
  check("  Discord not saying: refused as unavailable, not as forged", (await call("GET", "/api/plex/library", member, fresh({ guild_id: ALLOWED }))).code, "unavailable");
  globalThis.fetch = real;
  delete process.env.DISCORD_CLIENT_ID;
}

// The application changed, the public key saved in the settings still the old one's.
{
  const { saveSettings } = await import("../src/services/settings-store.js");
  process.env.DISCORD_CLIENT_ID = "999999999999999999";
  process.env.DISCORD_PUBLIC_KEY = rawPublic;
  setProxyAuthKeyForTests(null);
  await loadProxyAuthKey();
  const inside = createSession("500000000000000001", [ALLOWED]);
  await call("POST", "/api/register", inside, fresh({ application_id: "999999999999999999", guild_id: ALLOWED }), { instanceId: inAllowed, userId: "500000000000000001", guildId: ALLOWED, channelId: CHANNEL });
  saveSettings({ DISCORD_CLIENT_ID: "888888888888888888" });
  await new Promise((r) => setTimeout(r, 20));
  const old = checkProxyHeaders(fresh({ application_id: "999999999999999999", guild_id: ALLOWED }) as never, inside);
  check("another application, the old one's key still saved: people inside go on", old.ok, true);
  check("  somebody new by the old one doesn't come in", checkProxyHeaders(fresh({ application_id: "999999999999999999", guild_id: ALLOWED }) as never, undefined).ok, false);
  delete process.env.DISCORD_PUBLIC_KEY;
  delete process.env.DISCORD_CLIENT_ID;
}

server.close();
closeInstanceDb();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
