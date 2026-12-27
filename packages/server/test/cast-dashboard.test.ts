/**
 * The dashboard's Cast page (admin/cast.ts): the titles looked at, who was
 * found in one, a face cut out of Plex's own preview, and a name put right.
 */
import express from "express";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cast-admin-"));
process.env.PLEX_TOKEN = "test-token";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

// A preview that is red where the face is, and blue around it.
const frame = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#0000ff" } })
  .composite([{ input: await sharp({ create: { width: 40, height: 60, channels: 3, background: "#ff0000" } }).png().toBuffer(), left: 200, top: 40 }]).jpeg({ quality: 95 }).toBuffer();
const asked: string[] = [];
const plex = http.createServer((req, res) => {
  asked.push(new URL(req.url!, "http://plex").pathname);
  if (/^\/library\/parts\/5\/indexes\/sd\/\d+$/.test(asked[asked.length - 1]!)) res.end(frame);
  else { res.writeHead(404); res.end(); }
});
await new Promise<void>((r) => { plex.listen(0, "127.0.0.1", r); });
process.env.PLEX_URL = `http://127.0.0.1:${(plex.address() as AddressInfo).port}`;

const { castPages } = await import("../src/admin/cast.js");
const { castScanner, closeCast } = await import("../src/services/cast/scanner.js");
const { toText } = await import("../src/services/cast/store.js");
const vector = (i: number) => { const v = new Float32Array(128); v[i] = 1; return toText(v); };
const found = (person: number | null, i: number, shown: boolean) => ({ person, shown, sure: shown ? 0.7 : 0.2, pictures: 9, vector: vector(i), samples: [{ picture: 25, box: [0.625, 0.2222, 0.125, 0.3333] as [number, number, number, number] }], spans: [[96, 130]] as Array<[number, number]> });
const scan = {
  members: [{ name: "Ann", role: "A", thumb: null }, { name: "Bob", role: null, thumb: null }], covered: [[0, 200]] as Array<[number, number]>, pictures: 50, stepS: 4, every: 2, tookMs: 900, morePhotos: true,
  found: [found(0, 1, true), found(null, 2, false)],
};
castScanner().store.keepTitle({ partId: 5, size: 1, ratingKey: "50", showKey: null, title: "A Film" }, scan);

const app = express();
app.use(express.json());
let signedIn = true;
castPages(app, (_req, res, next) => { if (signedIn) next(); else res.status(401).json({ error: "Sign in first" }); });
const server = http.createServer(app);
await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const get = async (p: string) => { const r = await fetch(at + p); return { status: r.status, body: await r.json() as Record<string, never> }; };
const post = async (p: string, body: unknown) => (await fetch(at + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;

console.log("— the titles —");
{
  const { body } = await get("/api/cast");
  check("each with who was named, and who wasn't", [body.total, body.on, (body.titles as unknown as Array<Record<string, unknown>>).map((t) => [t.title, t.named, t.credited, t.unnamed])], [1, true, [["A Film", 1, 2, 1]]]);
  check("nothing that names a face goes out", JSON.stringify(body).includes(vector(1)), false);
  check("by name", [(await get("/api/cast?q=film")).body.total, (await get("/api/cast?q=other")).body.total], [1, 0]);
}

console.log("— one of them —");
{
  const { body } = await get("/api/cast/5");
  check("everyone found", (body.found as unknown as Array<Record<string, unknown>>).map((f) => [f.index, f.person, f.shown, f.samples, f.from]), [[0, 0, true, 1, 96], [1, null, false, 1, 96]]);
  check("one that was never looked at", (await get("/api/cast/6")).status, 404);
  const res = await fetch(`${at}/api/cast/5/face/0/0`);
  const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
  const middle = ((info.height / 2) * info.width + info.width / 2) * info.channels;
  check("a face: cut out of Plex's preview of that moment", [res.headers.get("content-type"), info.width, info.height, data[middle]! > 200, data[middle + 2]! < 60], ["image/jpeg", 144, 144, true, true]);
  check("asked for at its time", asked.some((p) => p.endsWith("/100000")), true);
  check("one that isn't there", [(await get("/api/cast/5/face/9/0")).status, (await get("/api/cast/5/face/0/9")).status], [404, 404]);
}

console.log("— put right —");
{
  check("a name of the cast", await post("/api/cast/5/fix", { index: 1, name: "Bob" }), 200);
  check("is there from then on", ((await get("/api/cast/5")).body.found as unknown as Array<Record<string, unknown>>).map((f) => [f.person, f.shown, f.byHand]), [[0, true, false], [1, true, true]]);
  check("nobody in the cast", [await post("/api/cast/5/fix", { index: 1, name: null }), ((await get("/api/cast/5")).body.found as unknown as Array<Record<string, unknown>>)[1]!.shown], [200, false]);
  check("a name that isn't, a face that isn't, and nonsense", [await post("/api/cast/5/fix", { index: 1, name: "Zed" }), await post("/api/cast/5/fix", { index: 7, name: "Bob" }), await post("/api/cast/5/fix", { index: "1" }), await post("/api/cast/5/fix", {})], [404, 404, 400, 400]);
  check("scanned again: gone until it is played", [await post("/api/cast/5/again", {}), (await get("/api/cast")).body.total], [200, 0]);
  check("what was put right is kept", castScanner().store.fixesFor("50").length, 1);
}

console.log("— signed out —");
signedIn = false;
check("nothing of it", await Promise.all([get("/api/cast"), get("/api/cast/5"), get("/api/cast/5/face/0/0")]).then((l) => l.map((r) => r.status)), [401, 401, 401]);
check("and nothing done", [await post("/api/cast/5/fix", { index: 0, name: null }), await post("/api/cast/5/again", {})], [401, 401]);

closeCast();
server.close();
plex.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
