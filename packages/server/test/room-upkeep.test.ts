/**
 * Who drives a stream, and who hosts a room, when somebody steps out of the
 * player, is away too long, opens the activity twice, or never comes back (the
 * audit of 23 December). Real sockets against the real sync server; no Plex.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "room-upkeep-"));
process.env.LOG_TO_FILE = "0";
process.env.PDT_EMPTY_ROOM_HOLD_MS = "400";
process.env.PDT_AWAY_HOLD_MS = "300";
process.env.PDT_IDLE_STREAM_GRACE_MS = "250";
process.env.PDT_STREAM_SWEEP_MS = "100";
process.env.PDT_HOSTLESS_MS = "300";

const { attachWebSocketServer, checkRoomsAccess, closeWebSocketServer, mayStartTranscode, REPLACED_CLOSE } = await import("../src/services/sync.js");
const { createSession } = await import("../src/middleware/auth.js");
const { instanceHosts } = await import("../src/routes/discord.js");

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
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
  closed: number | null = null;
  token = "";
  constructor(readonly userId: string) {}
  async connect(instanceId: string) {
    this.token = createSession(this.userId, null);
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${this.token}`);
    await new Promise<void>((r, j) => { this.ws.once("open", () => r()); this.ws.once("error", j); });
    this.ws.on("message", (d) => this.seen.push(JSON.parse(String(d))));
    this.ws.on("close", (code) => { this.closed = code; });
    this.join(instanceId);
    await sleep(60);
    return this;
  }
  join(instanceId: string) { this.send({ type: "join", sessionToken: this.token, instanceId, userId: this.userId, username: this.userId }); }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
  async watching(value: boolean) { this.send({ type: "watching", value }); await sleep(40); }
  last(type: string) { return [...this.seen].reverse().find((m) => m.type === type); }
  drives() { return this.last("variant")?.isOwner === true; }
  /** As the roster has it, which everyone in the room is sent. */
  hosts() { return [...this.seen].reverse().find((m) => Array.isArray(m.participants))?.participants.find((p: Msg) => p.userId === this.userId)?.isHost === true; }
}
const place = (id: string, host = "u-host") => instanceHosts.set(id, { hostUserId: host, guildId: null, channelId: null, createdAt: Date.now() });
async function play(host: Client) {
  const sid = crypto.randomUUID();
  host.send({ type: "play", ratingKey: "100", title: "A Film", subtitles: false, hlsSessionId: sid, position: 0, sessionOffset: 0, audioStreamId: 1, subtitleStreamId: 0 });
  await sleep(60);
  return sid;
}
const tracks = async (c: Client, audioStreamId: number) => { c.send({ type: "set-tracks", audioStreamId, subtitleStreamId: 0 }); await sleep(60); };

console.log("— the driver of a stream steps out of the player —");
{
  place("up-1");
  const [host, ann, bob] = [await new Client("u-host").connect("up-1"), await new Client("u-ann").connect("up-1"), await new Client("u-bob").connect("up-1")];
  await play(host);
  for (const c of [host, ann, bob]) await c.watching(true);
  await tracks(ann, 2);
  await tracks(bob, 2);
  check("Ann drives the dub she and Bob are on", [ann.drives(), bob.drives()], [true, false]);
  await ann.watching(false);
  check("  out of the player: Bob does, who can restart it", [ann.drives(), bob.drives()], [false, true]);
  await ann.watching(true);
  check("  and goes on doing so when she is back", [ann.drives(), bob.drives()], [false, true]);
  await bob.watching(false);
  await ann.watching(false);
  await ann.watching(true);
  check("  with nobody else watching it, it is whoever watches", ann.drives(), true);
  for (const c of [host, ann, bob]) c.ws.terminate();
  await sleep(500);
}

console.log("— the host back from a pop-out —");
{
  place("up-2");
  const [host, ann] = [await new Client("u-host").connect("up-2"), await new Client("u-ann").connect("up-2")];
  await play(host);
  await host.watching(true);
  await ann.watching(true);
  host.ws.close();
  await sleep(80);
  check("away: Ann drives the host's stream", ann.drives(), true);
  const back = await new Client("u-host").connect("up-2");
  await back.watching(true);
  check("  back and watching, its picture still to come: Ann goes on driving", [back.hosts(), back.drives(), ann.drives()], [true, false, true]);
  const says = async (o: Msg) => { back.send({ type: "heartbeat", position: 1, playing: true, waiting: false, transportRevision: back.last("state")?.transportRevision ?? 0, ...o }); await sleep(40); };
  await says({ catchingUp: true });
  check("  catching up with the room: still Ann", [back.drives(), ann.drives()], [false, true]);
  await says({});
  check("  caught up: the host drives it again", [back.drives(), ann.drives()], [true, false]);
  for (const c of [back, ann]) c.ws.terminate();
  await sleep(500);
}

console.log("— a stream of one's own, left for longer than it is kept running —");
{
  place("up-3");
  const [host, ann] = [await new Client("u-host").connect("up-3"), await new Client("u-ann").connect("up-3")];
  await play(host);
  await host.watching(true);
  await ann.watching(true);
  await tracks(ann, 2);
  const own = crypto.randomUUID();
  ann.send({ type: "variant-session", hlsSessionId: own, sessionOffset: 0 });
  await sleep(60);
  check("Ann's own is running", [ann.last("variant")?.variantKey, ann.last("variant")?.hlsSessionId === own], ["2:0", true]);
  await ann.watching(false);
  await sleep(700);
  check("  out of the player a while: ended, and she is told to start it again", [ann.last("variant")?.variantKey, ann.last("variant")?.hlsSessionId, ann.drives()], ["2:0", null, true]);
  await ann.watching(true);
  const next = crypto.randomUUID();
  check("  which she may, as the one who drives it", mayStartTranscode("u-ann", "100", next), true);
  ann.send({ type: "variant-session", hlsSessionId: next, sessionOffset: 5 });
  await sleep(60);
  check("  and it is hers again", ann.last("variant")?.hlsSessionId, next);
  for (const c of [host, ann]) c.ws.terminate();
  await sleep(500);
}

console.log("— the same account twice, and one connection joining twice —");
{
  place("up-4");
  const phone = await new Client("u-host").connect("up-4");
  const pc = await new Client("u-host").connect("up-4");
  await sleep(60);
  check("the first is closed with a code of its own, so it doesn't dial again", [phone.closed, pc.closed], [REPLACED_CLOSE, null]);
  place("up-5");
  pc.join("up-5");
  await sleep(60);
  check("a second join on one connection: closed", pc.closed, 1008);
  await sleep(500);
}

console.log("— a room whose host never comes back —");
{
  place("up-6");
  const [host, ann] = [await new Client("u-host").connect("up-6"), await new Client("u-ann").connect("up-6")];
  await play(host);
  ann.ws.close();
  await sleep(40);
  host.ws.close();
  await sleep(600);
  const again = await new Client("u-ann").connect("up-6");
  check("everybody gone and its hold over: the first one in is host", again.hosts(), true);
  again.ws.terminate();
  await sleep(500);
  // As after a restart of the server: the record names a host who isn't there.
  place("up-7", "u-gone");
  const cat = await new Client("u-cat").connect("up-7");
  checkRoomsAccess();
  check("somebody else is still on record as host: waited for", [cat.hosts(), !!cat.last("host-promoted")], [false, false]);
  await sleep(350);
  checkRoomsAccess();
  await sleep(40);
  check("  but not for ever", [!!cat.last("host-promoted"), instanceHosts.get("up-7")?.hostUserId], [true, "u-cat"]);
  cat.ws.terminate();
}

await sleep(100);
closeWebSocketServer();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
