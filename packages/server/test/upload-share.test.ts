/**
 * Sharing the bot's one upload (sync.ts tellLoading, trailFor): what each
 * player is told of the others — whether anybody else is short of picture,
 * whether that is the host, and, beside another player on its stream who
 * shares Discord's cache with it, how far that one has it. On 12 December a
 * viewer behind a VPN near the bot filled 150 s while the host, on the same
 * Wi-Fi, sat at 0 to 35 s.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "upload-share-"));
const { attachWebSocketServer, closeWebSocketServer } = await import("../src/services/sync.js");
const { createSession } = await import("../src/middleware/auth.js");
const { instanceHosts } = await import("../src/routes/discord.js");
const { noteSegmentFetch, sharesCache } = await import("../src/services/cache-links.js");
/** Four segments one location had first, and what came of asking for them at another: from the cache, or from the bot. */
const found = (first: string, then: string, share: boolean) => {
  for (let sn = 0; sn < 4; sn++) {
    const t = Date.now() - 10_000 + sn * 1000;
    noteSegmentFetch(`${first}${then}`, sn, { userId: "a", colo: first, from: t, till: t + 200, bytes: 1e6, hitBytes: 0 });
    noteSegmentFetch(`${first}${then}`, sn, { userId: "b", colo: then, from: t + 500, till: t + 600, bytes: 1e6, hitBytes: share ? 1e6 : 0 });
  }
};
found("DXB", "FRA", false);

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

const server = http.createServer();
attachWebSocketServer(server);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Msg = Record<string, any>;

class Client {
  ws!: WebSocket;
  seen: Msg[] = [];
  constructor(readonly userId: string, readonly name: string) {}
  async connect(instanceId: string) {
    const token = createSession(this.userId, null);
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    await new Promise<void>((r, j) => { this.ws.once("open", () => r()); this.ws.once("error", j); });
    this.ws.on("message", (d) => this.seen.push(JSON.parse(String(d))));
    this.send({ type: "join", sessionToken: token, instanceId, userId: this.userId, username: this.name, hevc: true });
    await sleep(60);
  }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
  /** The last word on the others, as this player last heard it. */
  told(): { value: boolean; host: boolean; trail: unknown } | null {
    const m = this.seen.filter((x) => x.type === "others-loading").at(-1);
    return m ? { value: m.value, host: m.host, trail: m.trail } : null;
  }
  /** The least the others have in hand, as this player last heard it: undefined, never told. */
  least(): unknown {
    const m = this.seen.filter((x) => x.type === "others-loading").at(-1);
    return m ? m.least : undefined;
  }
  close() { this.ws.close(); }
}
async function join(room: string, userId: string, name: string) {
  const c = new Client(userId, name);
  await c.connect(room);
  return c;
}

instanceHosts.set("share-1", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
const host = await join("share-1", "u-host", "host");
const near = await join("share-1", "u-near", "near");
const far = await join("share-1", "u-far", "far");

console.log("— who is short —");
check("nobody short: nothing said", [host.told(), near.told(), far.told()], [null, null, null]);
far.send({ type: "loading", value: true });
await sleep(60);
check("a viewer short: the others hear somebody is, not the host",
  [host.told(), near.told()], [{ value: true, host: false, trail: null }, { value: true, host: false, trail: null }]);
check("  and the short one hears nothing of itself", far.told(), null);
host.send({ type: "loading", value: true });
await sleep(60);
check("the host short too: the viewers hear it is the host",
  [near.told(), far.told()], [{ value: true, host: true, trail: null }, { value: true, host: true, trail: null }]);
check("  the host hears somebody else is, not itself", host.told(), { value: true, host: false, trail: null });
far.send({ type: "loading", value: false });
host.send({ type: "loading", value: false });
await sleep(60);
check("nobody short again: all told so", [host.told()?.value, near.told()?.value, far.told()?.value], [false, false, false]);

console.log("\n— behind one Cloudflare location, on one stream —");
host.send({ type: "hand", colo: "DXB", session: "s-1", sn: 12 });
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 9 });
far.send({ type: "hand", colo: "FRA", session: "s-1", sn: 30 });
await sleep(60);
check("the one behind trails the one in front, to the last segment it has whole",
  near.told()?.trail, { session: "s-1", upTo: 12 });
check("  the one in front trails nobody", host.told()?.trail ?? null, null);
check("  nor does one at another location, however far it is", far.told()?.trail ?? null, null);
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 12 });
await sleep(60);
check("level: the host leads, the other trails it — side by side, each would have every part from the bot",
  [host.told()?.trail ?? null, near.told()?.trail], [null, { session: "s-1", upTo: 12 }]);
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 14 });
await sleep(60);
check("the other ahead: the other way round", [host.told()?.trail, near.told()?.trail ?? null], [{ session: "s-1", upTo: 14 }, null]);
host.send({ type: "hand", colo: "DXB", session: "s-2", sn: 3 });
await sleep(60);
check("on different streams nobody trails", [host.told()?.trail ?? null, near.told()?.trail ?? null], [null, null]);
host.send({ type: "hand", colo: "DXB", session: "s-1", sn: 2 });
near.send({ type: "hand", colo: "bad colo", session: "s-1", sn: 20 });
await sleep(60);
check("a location that isn't one is no location", host.told()?.trail ?? null, null);
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 20 });
await sleep(60);
check("  and a real one is", host.told()?.trail, { session: "s-1", upTo: 20 });
await sleep(6_200);
host.send({ type: "hand", colo: "DXB", session: "s-1", sn: 3 });
await sleep(60);
check("one that has said nothing for six seconds isn't trailed", host.told()?.trail ?? null, null);
far.send({ type: "hand", colo: "DXB", session: "s-1", sn: 3 });
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 3 });
await sleep(60);
check("level with the host too: both viewers trail the host", [far.told()?.trail, near.told()?.trail], [{ session: "s-1", upTo: 3 }, { session: "s-1", upTo: 3 }]);
host.send({ type: "hand", colo: "DXB", session: "s-2", sn: 3 });
await sleep(60);
check("two viewers level, the host elsewhere: the lower id leads", [far.told()?.trail ?? null, near.told()?.trail ?? null], [null, { session: "s-1", upTo: 3 }]);

console.log("\n— at locations that share a cache, and at ones nobody knows of —");
found("YUL", "YYZ", true);
host.send({ type: "hand", colo: "YUL", session: "s-1", sn: 12 });
near.send({ type: "hand", colo: "YYZ", session: "s-1", sn: 9 });
far.send({ type: "hand", colo: "FRA", session: "s-1", sn: 2 });
await sleep(60);
check("Toronto trails Montreal, found to share with it", near.told()?.trail, { session: "s-1", upTo: 12 });
check("  a viewer at a location nobody knows of yet tries it", far.told()?.trail, { session: "s-1", upTo: 12 });
// What it had by trying, said with the message its place comes in.
const got = (hit: number) => [3, 4, 5].map((sn) => [sn, "FRA", 900, 100, 1e6, hit]);
host.send({ type: "hand", colo: "YUL", session: "s-1", sn: 14, got: [3, 4, 5].map((sn) => [sn, "YUL", 5000, 4000, 1e6, 0]) });
await sleep(60);
far.send({ type: "hand", colo: "FRA", session: "s-1", sn: 5, got: [...got(0), ["x"], [9, "??", 1, 1, 1, 1], [9, "FRA", 1, 1, 5, 9]] });
await sleep(60);
check("  had none of them from the cache: found not to share, and fetches for itself", [sharesCache("YUL", "FRA"), far.told()?.trail ?? null], ["no", null]);
host.send({ type: "hand", colo: "SIN", session: "s-1", sn: 2 });
near.send({ type: "hand", colo: "LHR", session: "s-1", sn: 30 });
await sleep(60);
check("the host never tries one: its stops are everybody's", host.told()?.trail ?? null, null);

// Each fetches only so far past the least the others have (the client's
// lib/evenShare): on 17 December a far host held 2 to 11 s beside a viewer
// with 16 to 20 fetching on, and the room stopped twice for the host.
console.log("\n— how much the others have in hand —");
for (const c of [host, near, far]) c.send({ type: "watching", value: true });
host.send({ type: "hand", colo: "YYZ", session: "s-1", sn: 40, inHandS: 4.6 });
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 41, inHandS: 18.2 });
far.send({ type: "hand", colo: "JNB", session: "s-1", sn: 42, inHandS: 26 });
await sleep(60);
check("each told the least any other player has, in whole seconds", [host.least(), near.least(), far.least()], [18, 4, 4]);
far.send({ type: "activity-away", away: true });
host.send({ type: "hand", colo: "YYZ", session: "s-1", sn: 40, inHandS: 4.6 });
await sleep(60);
check("one away from the activity isn't counted", host.least(), 18);
far.send({ type: "activity-away", away: false });
near.send({ type: "watching", value: false });
host.send({ type: "hand", colo: "YYZ", session: "s-1", sn: 40, inHandS: 4.6 });
await sleep(60);
check("  nor one out of the player", host.least(), 26);
near.send({ type: "watching", value: true });
host.send({ type: "hand", colo: "YYZ", session: "s-1", sn: 40, inHandS: 999 });
near.send({ type: "hand", colo: "DXB", session: "s-1", sn: 41, inHandS: 18.2 });
await sleep(60);
check("one with everything to the film's end is no reason to hold back", far.least(), 18);
host.send({ type: "hand", colo: "YYZ", session: "s-1", sn: 40, inHandS: -3 });
await sleep(60);
check("  and a number that isn't one isn't counted", far.least(), 18);
await sleep(6_200);
far.send({ type: "hand", colo: "JNB", session: "s-1", sn: 42, inHandS: 26 });
await sleep(60);
check("nobody fresh beside it: null, fetch as far as ever", far.least(), null);

near.close();
await sleep(60);

[host, far].forEach((c) => c.close());
await sleep(60);
closeWebSocketServer();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
