/**
 * What one request may not do to everybody else (the audit of 23 December):
 * end the server with an address it can't read, leave a page waiting for an
 * answer because a handler failed, use up strangers' requests, or go on for
 * ever on a sign-in from long ago.
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hardening-"));
process.env.THUMB_CACHE_DIR = dir;
process.env.LOG_TO_FILE = "0";
process.env.DISCORD_CLIENT_ID = "999999999999999999";
process.env.DISCORD_CLIENT_SECRET = "made-up";
process.env.REDIRECT_URI = "https://theater.example.com";

const { default: express } = await import("express");
const { answerFailures } = await import("../src/services/async-routes.js");
const { fromThisMachine } = await import("../src/middleware/local-request.js");
const { hlsLimiters } = await import("../src/middleware/hls-limit.js");
const { createInternalSession, createSession, isValidSession } = await import("../src/middleware/auth.js");
const { default: discordRoutes } = await import("../src/routes/discord.js");
const { attachWebSocketServer, closeWebSocketServer } = await import("../src/services/sync.js");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}
let uncaught = 0;
process.on("uncaughtException", (err) => { uncaught++; console.log("  uncaught:", String(err)); });

const app = express();
app.use(express.json());
app.get("/api/fails", async () => { await Promise.resolve(); throw new Error("disk full, with a path in it"); });
app.get("/api/fails-midway", async (_req, res) => { res.setHeader("Content-Length", "100"); res.write("part of it"); await Promise.resolve(); throw new Error("gone"); });
app.get("/api/fails-after", async (_req, res) => { res.json({ ok: true }); await Promise.resolve(); throw new Error("late"); });
app.get("/api/ok", async (_req, res) => { res.json({ ok: true }); });
app.use("/api/limited", hlsLimiters(3), (_req, res) => { res.json({ ok: true }); });
app.use("/api", discordRoutes);
app.use(answerFailures);
const server = http.createServer(app);
attachWebSocketServer(server);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
const origin = `http://127.0.0.1:${port}`;

console.log("— an address that is none —");
const raw = (text: string) => new Promise<string>((done) => {
  const s = net.connect(port, "127.0.0.1", () => s.write(text));
  let got = "";
  s.on("data", (d) => { got += d; });
  s.on("close", () => done(got));
  s.on("error", () => done("error"));
  setTimeout(() => s.destroy(), 1500);
});
const upgrade = (target: string, host: string) => raw(`GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
for (const [target, host] of [["//", "x"], ["/ws", "a b"], ["/ws", "x:99999"], ["/ws", "[x"], ["/ws?token=nobody", "x"]] as const) await upgrade(target, host);
check("asked for as a socket: nothing thrown, and the server goes on", [uncaught, (await fetch(`${origin}/api/ok`)).status], [0, 200]);

console.log("— a handler that fails —");
const failed = await fetch(`${origin}/api/fails`, { signal: AbortSignal.timeout(3000) });
check("is answered, with nothing of what went wrong", [failed.status, await failed.json()], [500, { error: "Something went wrong on the server. Please try again." }]);
check("  part way through an answer: broken off, not taken for whole", await fetch(`${origin}/api/fails-midway`, { signal: AbortSignal.timeout(3000) }).then((r) => r.text()).then(() => "whole", () => "broken off"), "broken off");
check("  after it: only the log hears of it", (await fetch(`${origin}/api/fails-after`)).status, 200);
check("  JSON that isn't: said as that", (await fetch(`${origin}/api/register`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" })).status, 400);

console.log("— whose requests they are —");
const [ann, bob] = [createSession("500000000000000001", []), createSession("500000000000000002", [])];
const ask = async (token?: string) => (await fetch(`${origin}/api/limited`, { headers: token ? { authorization: `Bearer ${token}` } : {} })).status;
const anns: number[] = [];
for (let i = 0; i < 5; i++) anns.push(await ask(ann));
check("one person's are counted for that person", anns, [200, 200, 200, 429, 429]);
check("  and not for somebody else behind the same address", [await ask(bob), await ask()], [200, 200]);
check("  a second page of theirs counts with the first", await ask(createSession("500000000000000001", [])), 429);
const from = (remoteAddress: string, headers: Record<string, string> = {}) => fromThisMachine({ socket: { remoteAddress }, headers });
check("from this machine: only by itself, not through a proxy on it", [from("127.0.0.1"), from("::ffff:127.0.0.1"), from("127.0.0.1", { "x-forwarded-for": "1.2.3.4" }), from("127.0.0.1", { "cf-connecting-ip": "1.2.3.4" }), from("172.18.0.1")], [true, true, false, false, false]);

console.log("— Discord busy as somebody signs in —");
{
  const real = globalThis.fetch;
  let who: Array<() => Response> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://discord.com/")) return real(input, init);
    if (url.endsWith("/token")) return Response.json({ access_token: "made-up" });
    if (url.endsWith("/guilds")) return Response.json([]);
    return (who.shift() ?? (() => new Response("", { status: 500 })))();
  }) as typeof fetch;
  const signIn = async () => {
    const res = await real(`${origin}/api/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "x" }) });
    const body = (await res.json()) as { code?: string; session_token?: string };
    return [res.status, body.code ?? null, !!body.session_token];
  };
  const me = () => Response.json({ id: "500000000000000003", username: "sam" });
  who = [() => new Response("", { status: 429, headers: { "retry-after": "0.1" } }), me];
  check("it is asked again, and lets them in", await signIn(), [200, null, true]);
  who = [];
  check("  still not saying: told to try again, with no session that fits nowhere", await signIn(), [503, "unavailable", false]);
  globalThis.fetch = real;
}

console.log("— a sign-in from long ago —");
{
  const now = Date.now;
  const DAY = 24 * 60 * 60 * 1000;
  const token = createSession("500000000000000004", []);
  const own = createInternalSession();
  let held = 0;
  for (let d = 0.5; d < 12; d += 0.5) {
    Date.now = () => now() + d * DAY;
    if (isValidSession(token)) held = d;
    isValidSession(own);
  }
  check("used twice a day, it ends about a week on", held >= 7 && held <= 8, true);
  check("  the server's own goes on", isValidSession(own), true);
  Date.now = now;
}

closeWebSocketServer();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
