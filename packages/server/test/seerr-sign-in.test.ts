/**
 * Seerr's sign-in is used once Seerr has saved it, and made once for requests
 * that need it together. Seerr (express-session) sends its answer but for the
 * last byte, saves the session, and then sends that byte: on 21 December the
 * live bot used the session from the headers on, was refused with 403 straight
 * after signing in, and a show's page had no missing seasons to request.
 *
 *   npx tsx packages/server/test/seerr-sign-in.test.ts
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}

const saved = new Set<string>();
let signIns = 0;
const seerr = http.createServer((req, res) => {
  if (req.url === "/api/v1/auth/plex") {
    const sid = `connect.sid=s${++signIns}`;
    const body = JSON.stringify({ id: 1 });
    res.writeHead(200, { "content-type": "application/json", "content-length": body.length, "set-cookie": `${sid}; Path=/; HttpOnly` });
    res.write(body.slice(0, -1));
    setTimeout(() => { saved.add(sid); res.end(body.slice(-1)); }, 150);
    return;
  }
  if (!saved.has(req.headers.cookie ?? "")) { res.writeHead(403).end("{}"); return; }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ seasons: [{ seasonNumber: 1, name: "Season 1", episodeCount: 8 }], mediaInfo: { status: 4 } }));
});
await new Promise<void>((r) => seerr.listen(0, "127.0.0.1", r));
process.env.SEERR_URL = `http://127.0.0.1:${(seerr.address() as AddressInfo).port}`;
process.env.PLEX_TOKEN = "made-up";
delete process.env.PLEX_ACCOUNT_TOKEN;

const { default: express } = await import("express");
const { default: seerrRoutes } = await import("../src/routes/seerr.js");
const app = express();
app.use("/api/seerr", seerrRoutes);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const get = async (path: string) => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/seerr${path}`);
  return { status: res.status, body: (await res.json()) as { status?: number | null; seasons?: unknown[] } };
};

const [status, tv] = await Promise.all([get("/status?tmdbId=65329&mediaType=tv"), get("/tv/65329")]);
check("a show's page just after the bot started: its status and its seasons", [status.body.status, tv.status, tv.body.seasons?.length], [4, 200, 1]);
check("  on one sign-in between them", signIns, 1);
saved.clear();
const again = await Promise.all([get("/tv/1"), get("/tv/2"), get("/status?tmdbId=3&mediaType=movie")]);
check("the session gone from Seerr: signed in again, once, and answered", [again.map((r) => r.status), signIns], [[200, 200, 200], 2]);

server.close();
seerr.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
