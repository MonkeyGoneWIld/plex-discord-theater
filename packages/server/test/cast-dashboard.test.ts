/**
 * The dashboard's Cast page (admin/cast.ts): the titles looked at, who was
 * found in one with small pictures of them, and a name put right.
 */
import express from "express";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cast-admin-"));
process.env.PLEX_TOKEN = "test-token";
delete process.env.CAST_IN_SCENE;

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const { castPages, castShown } = await import("../src/admin/cast.js");
const { castScanner, closeCast } = await import("../src/services/cast/scanner.js");
const { toText } = await import("../src/services/cast/store.js");
check("a new installation: it is off, there is no Cast page, and nothing is made to find that out", [castShown(), fs.existsSync(path.join(process.env.THUMB_CACHE_DIR, "cast.sqlite"))], [false, false]);
process.env.CAST_IN_SCENE = "1";
const vector = (i: number) => { const v = new Float32Array(128); v[i] = 1; return toText(v); };
const found = (person: number | null, i: number, shown: boolean) => ({ person, shown, sure: shown ? 0.7 : 0.2, seconds: 36, vector: vector(i), samples: 1, at: 100, spans: [[96, 130]] as Array<[number, number]> });
const scan = {
  members: [{ name: "Ann", role: "A", thumb: null }, { name: "Bob", role: null, thumb: null }], covered: [[0, 200]] as Array<[number, number]>, film: [], source: "plex" as const, pictures: 50, tookMs: 900, morePhotos: true,
  found: [found(0, 1, true), found(null, 2, false)],
};
castScanner().store.keepTitle({ partId: 5, size: 1, ratingKey: "50", showKey: null, title: "A Film" }, scan, [[Buffer.from("the face")], []]);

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
  check("a face", [res.headers.get("content-type"), await res.text()], ["image/jpeg", "the face"]);
  check("how it was read, and for how long each was seen", [body.source, (body.found as unknown as Array<Record<string, unknown>>)[0]!.seconds], ["plex", 36]);
  check("one that isn't there", [(await get("/api/cast/5/face/9/0")).status, (await get("/api/cast/5/face/0/9")).status], [404, 404]);
}

console.log("— put right —");
{
  check("a name of the cast", await post("/api/cast/5/fix", { index: 1, name: "Bob" }), 200);
  check("is there from then on", ((await get("/api/cast/5")).body.found as unknown as Array<Record<string, unknown>>).map((f) => [f.person, f.shown, f.byHand]), [[0, true, false], [1, true, true]]);
  check("nobody in the cast", [await post("/api/cast/5/fix", { index: 1, name: null }), ((await get("/api/cast/5")).body.found as unknown as Array<Record<string, unknown>>)[1]!.shown], [200, false]);
  check("a name that isn't, a face that isn't, and nonsense", [await post("/api/cast/5/fix", { index: 1, name: "Zed" }), await post("/api/cast/5/fix", { index: 7, name: "Bob" }), await post("/api/cast/5/fix", { index: "1" }), await post("/api/cast/5/fix", {})], [404, 404, 400, 400]);
  process.env.CAST_IN_SCENE = "0";
  check("turned off: the page stays in the menu for what was scanned before", castShown(), true);
  check("scanned again: gone until it is played", [await post("/api/cast/5/again", {}), (await get("/api/cast")).body.total], [200, 0]);
  check("  and with nothing scanned there is no page", castShown(), false);
  process.env.CAST_IN_SCENE = "1";
  check("  on again: it is there from the start", castShown(), true);
  check("what was put right is kept", castScanner().store.fixesFor("50").length, 1);
}

console.log("— anime —");
{
  castScanner().store.keepTitle({ partId: 8, size: 1, ratingKey: "80", showKey: null, title: "A Drawn Film" }, {
    members: [{ name: "Hotaru", role: "Mio Kisaragi", thumb: null, voices: { ja: "Mio Kisaragi", en: null } }], covered: [[0, 60]], film: [[0, 60]], source: "film", pictures: 120, tookMs: 1000, morePhotos: false, drawn: true,
    found: [{ person: 0, shown: true, sure: 1, seconds: 20, vector: "", samples: 0, at: null, spans: [[10, 30]] }],
  });
  const { body } = await get("/api/cast/8");
  check("said to be anime, and somebody known by their lines alone", [body.anime, (body.found as unknown as Array<Record<string, unknown>>).map((f) => [f.person, f.shown, f.heard])], [true, [[0, true, true]]]);
  check("who has no face to put right", await post("/api/cast/8/fix", { index: 0, name: null }), 404);
}

console.log("— signed out —");
signedIn = false;
check("nothing of it", await Promise.all([get("/api/cast"), get("/api/cast/5"), get("/api/cast/5/face/0/0")]).then((l) => l.map((r) => r.status)), [401, 401, 401]);
check("and nothing done", [await post("/api/cast/5/fix", { index: 0, name: null }), await post("/api/cast/5/again", {})], [401, 401]);

closeCast();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
