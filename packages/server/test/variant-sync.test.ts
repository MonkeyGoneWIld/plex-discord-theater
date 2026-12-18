/**
 * Exercises the per-viewer track feature against a real sync server: real
 * WebSockets, real room state, real host succession. Plex is never reached —
 * nothing here starts a transcode, so the assertions are about which stream
 * each client is told to play and who is told to drive it.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "variant-sync-"));
// A room everybody has left is kept this long here, not half a minute.
const HOLD_MS = 800;
process.env.PDT_EMPTY_ROOM_HOLD_MS = String(HOLD_MS);
// And a viewer's own stream is kept this long for them to come back to.
const AWAY_MS = 600;
process.env.PDT_AWAY_HOLD_MS = String(AWAY_MS);

// Imported only now: the session, instance and history stores open their
// databases wherever THUMB_CACHE_DIR points as they load, and a static import
// would load them before the line above runs.
const { attachWebSocketServer, closeWebSocketServer, sessionHasOtherWatchers, adminRooms } = await import("../src/services/sync.js");
const { createSession } = await import("../src/middleware/auth.js");
const { instanceHosts } = await import("../src/routes/discord.js");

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

  async connect(instanceId: string, join: Msg = {}) {
    const token = createSession(this.userId, null);
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    await new Promise<void>((r, j) => { this.ws.once("open", () => r()); this.ws.once("error", j); });
    this.ws.on("message", (d) => this.seen.push(JSON.parse(String(d))));
    this.send({ type: "join", sessionToken: token, instanceId, userId: this.userId, username: this.name, ...join });
    await sleep(60);
  }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
  /** The most recent message of a type, or undefined. */
  last(type: string): Msg | undefined {
    for (let i = this.seen.length - 1; i >= 0; i--) if (this.seen[i].type === type) return this.seen[i];
    return undefined;
  }
  count(type: string) { return this.seen.filter((m) => m.type === type).length; }
  clear() { this.seen = []; }
  /** Which stream this client believes it is on, and whether it drives it. */
  stream() {
    const v = this.last("variant");
    return v ? { key: v.variantKey, session: v.hlsSessionId, owner: v.isOwner } : null;
  }
  close() { this.ws.close(); }
}

const uuid = () => crypto.randomUUID();

async function room(id: string, names: string[]) {
  instanceHosts.set(id, { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const cs: Client[] = [];
  for (const n of names) {
    const c = new Client(n === "host" ? "u-host" : `u-${n}`, n);
    await c.connect(id);
    cs.push(c);
  }
  return cs;
}

/**
 * The room's position as a joiner would be told it — the only honest way to
 * read the clock from outside, since the server excludes a sender from its own
 * broadcasts and a probe has no history to colour what it is told.
 */
async function clockOf(instanceId: string): Promise<number> {
  const probe = new Client("u-probe-" + Math.random().toString(36).slice(2, 8), "probe");
  await probe.connect(instanceId);
  const pos = probe.last("state")?.position as number;
  probe.close();
  await sleep(30);
  return pos;
}

const near = (actual: number, expected: number, tol = 1.5) =>
  Math.abs(actual - expected) <= tol ? "ok" : `${actual} (wanted ~${expected})`;

/** Host starts a title on audio A(1) / subtitle none(0). */
async function startPlayback(host: Client, ratingKey = "100") {
  const sid = uuid();
  host.send({
    type: "play", ratingKey, title: "A Film", subtitles: false,
    hlsSessionId: sid, position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 0,
  });
  await sleep(60);
  return sid;
}

console.log("\n— everyone starts on the host's stream —");
{
  const [host, a, b] = await room("inst-1", ["host", "a", "b"]);
  const sid = await startPlayback(host);
  check("host is on its own stream", host.stream()?.key, "1:0");
  // Which title the assignment is for. A client is told about the item and the
  // stream in two messages that do not always land together, so anything acting
  // on a change of title needs to tell a fresh assignment from a leftover one.
  check("and it names the title it is for", a.last("variant")?.ratingKey, "100");
  check("viewer a shares it", a.stream()?.key, "1:0");
  check("viewer b shares it", b.stream()?.key, "1:0");
  check("one Plex session between them", new Set([a.stream()?.session, b.stream()?.session]).size, 1);
  check("and it is the host's", a.stream()?.session, sid);
  check("the host drives it", host.stream()?.owner, true);
  check("viewers do not", [a.stream()?.owner, b.stream()?.owner], [false, false]);
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— a viewer forks onto their own stream —");
{
  const [host, a, b] = await room("inst-2", ["host", "a", "b"]);
  const sid = await startPlayback(host);
  [host, a, b].forEach((c) => c.clear());
  a.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(60);
  check("a is on a new stream", a.stream()?.key, "2:0");
  check("with no session yet, so a must start one", a.stream()?.session, null);
  check("a drives it", a.stream()?.owner, true);
  check("the host is untouched", host.last("variant"), undefined);
  check("and so is b", b.last("variant"), undefined);

  // a brings up its transcode and reports it
  const aSid = uuid();
  a.send({ type: "variant-session", hlsSessionId: aSid, sessionOffset: 120 });
  await sleep(60);
  check("a's stream now has a session", a.stream()?.session, aSid);
  check("still nobody else's business", b.last("variant"), undefined);
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— a second viewer choosing the same tracks reuses that stream —");
{
  const [host, a, b, c] = await room("inst-3", ["host", "a", "b", "c"]);
  await startPlayback(host);
  a.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(50);
  const aSid = uuid();
  a.send({ type: "variant-session", hlsSessionId: aSid, sessionOffset: 120 });
  await sleep(50);
  [host, a, b, c].forEach((x) => x.clear());

  b.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(60);
  check("b lands on the stream a already had", b.stream()?.session, aSid);
  check("no second transcode was asked for", b.stream()?.owner, false);
  check("a keeps driving it", a.stream()?.owner, true);
  check("c is still with the host", c.last("variant"), undefined);
  [host, a, b, c].forEach((x) => x.close());
}

console.log("\n— the host's change carries to their own audience only —");
{
  const [host, a, b, c] = await room("inst-4", ["host", "a", "b", "c"]);
  await startPlayback(host);
  // c forks to audio 3
  c.send({ type: "set-tracks", audioStreamId: 3, subtitleStreamId: 0 });
  await sleep(50);
  const cSid = uuid();
  c.send({ type: "variant-session", hlsSessionId: cSid, sessionOffset: 100 });
  await sleep(50);
  [host, a, b, c].forEach((x) => x.clear());

  host.send({ type: "set-tracks", audioStreamId: 5, subtitleStreamId: 0 });
  await sleep(60);
  check("the host moved", host.stream()?.key, "5:0");
  check("a came along", a.stream()?.key, "5:0");
  check("b came along", b.stream()?.key, "5:0");
  check("c did not", c.last("variant"), undefined);
  check("the host's group shares one new stream",
    new Set([host.stream()?.session, a.stream()?.session, b.stream()?.session]).size, 1);
  [host, a, b, c].forEach((x) => x.close());
}

console.log("\n— succession prefers someone on the host's stream —");
{
  const [host, a, b, c] = await room("inst-5", ["host", "a", "b", "c"]);
  await startPlayback(host);
  // b is a co-host but forks away; a stays on the host's stream as a plain viewer.
  host.send({ type: "set-cohost", userId: "u-b", value: true });
  await sleep(50);
  b.send({ type: "set-tracks", audioStreamId: 9, subtitleStreamId: 0 });
  await sleep(50);
  [a, b, c].forEach((x) => x.clear());

  host.close();
  await sleep(120);
  check("the plain viewer on the host's stream wins over the co-host who left it",
    a.last("host-promoted") !== undefined, true);
  check("the co-host is told, not promoted", b.last("host-promoted"), undefined);
  [a, b, c].forEach((x) => x.close());
}

console.log("\n— handing the role over leaves you a co-host —");
{
  const [host, a, b] = await room("inst-9b", ["host", "a", "b"]);
  await startPlayback(host);
  [host, a, b].forEach((c) => c.clear());

  host.send({ type: "promote-host", userId: "u-a" });
  await sleep(80);

  const roster = (b.last("participants")?.participants ?? []) as Array<any>;
  const role = (id: string) => {
    const p = roster.find((x) => x.userId === id);
    return p ? [p.isHost === true, p.isCoHost === true] : "missing";
  };

  check("the target is host", role("u-a"), [true, false]);
  // Passing the role is usually "you drive for a bit", not "I am done here".
  check("the outgoing host keeps transport control", role("u-host"), [false, true]);
  check("nobody else gained anything", role("u-b"), [false, false]);
  // The role and the stream must transfer as one operation. A host that still
  // follows somebody else's stream cannot start/announce the next episode.
  check("the new host drives the inherited stream", a.stream()?.owner, true);
  check("the outgoing host no longer drives it", host.stream()?.owner, false);

  // And it is a real grant, not a label: a co-host may pause the room.
  b.clear();
  host.send({ type: "pause", position: 120 });
  await sleep(60);
  check("and can actually use it", !!b.last("pause"), true);

  // The new host outranks it and can take it away again.
  a.send({ type: "set-cohost", userId: "u-host", value: false });
  await sleep(60);
  const after = (b.last("participants")?.participants ?? []) as Array<any>;
  check("the new host can withdraw it",
    after.find((x) => x.userId === "u-host")?.isCoHost === true, false);

  [host, a, b].forEach((c) => c.close());
}

console.log("\n— a successor on another stream strands nobody —");
{
  const [host, a, b] = await room("inst-6", ["host", "a", "b"]);
  await startPlayback(host);
  // a forks; b stays with the host.
  a.send({ type: "set-tracks", audioStreamId: 7, subtitleStreamId: 0 });
  await sleep(50);
  const aSid = uuid();
  a.send({ type: "variant-session", hlsSessionId: aSid, sessionOffset: 60 });
  await sleep(50);
  // Host hands over to a deliberately, across streams.
  host.send({ type: "promote-host", userId: "u-a" });
  await sleep(80);
  [a, b].forEach((x) => x.clear());

  check("b keeps the stream it was watching", b.last("variant"), undefined);
  // The new host now changes tracks: only their own group moves, and b is not in it.
  a.send({ type: "set-tracks", audioStreamId: 8, subtitleStreamId: 0 });
  await sleep(60);
  check("the new host moves alone", a.stream()?.key, "8:0");
  check("b is still not moved", b.last("variant"), undefined);

  // Once the host joins b's stream, a later change takes b with them.
  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 0 });
  await sleep(60);
  b.clear();
  a.send({ type: "set-tracks", audioStreamId: 4, subtitleStreamId: 0 });
  await sleep(60);
  check("having joined b, the host now carries b along", b.stream()?.key, "4:0");
  [host, a, b].forEach((x) => x.close());
}

console.log("\n— the timeline stays one timeline —");
{
  const [host, a] = await room("inst-7", ["host", "a"]);
  await startPlayback(host);
  a.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(50);
  a.send({ type: "variant-session", hlsSessionId: uuid(), sessionOffset: 0 });
  await sleep(50);
  a.clear(); host.clear();

  host.send({ type: "seek", position: 900 });
  await sleep(60);
  check("a seek reaches the other stream", a.last("seek")?.position, 900);
  host.send({ type: "pause", position: 900 });
  await sleep(60);
  check("so does a pause", a.last("pause")?.position, 900);
  [host, a].forEach((x) => x.close());
}

console.log("\n— a driver leaving hands the stream on —");
{
  const [host, a, b] = await room("inst-8", ["host", "a", "b"]);
  await startPlayback(host);
  a.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(50);
  const aSid = uuid();
  a.send({ type: "variant-session", hlsSessionId: aSid, sessionOffset: 0 });
  await sleep(50);
  b.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(60);
  check("b joined a's stream", b.stream()?.session, aSid);
  // The guard that stops a departing driver taking everyone else's picture
  // with them — see sessionHasOtherWatchers and the stop route.
  check("the stream is shared, so a may not stop it",
    sessionHasOtherWatchers(aSid, "u-a"), true);
  check("b is not blocked by their own presence",
    sessionHasOtherWatchers(aSid, "u-b"), true);
  b.clear();

  a.close();
  await sleep(120);
  check("b inherits the stream rather than losing it", b.stream()?.owner, true);
  check("and stays on the same session", b.stream()?.session, aSid);
  check("with a gone, b is alone and may stop it",
    sessionHasOtherWatchers(aSid, "u-b"), false);
  [host, b].forEach((x) => x.close());
}

console.log("\n— the scenario end to end —");
{
  // Host + 3 viewers on audio A; one viewer on audio C. Host moves to B.
  const [host, v1, v2, v3, odd] = await room("inst-9", ["host", "v1", "v2", "v3", "odd"]);
  const hostSid = await startPlayback(host);          // audio A = 1
  odd.send({ type: "set-tracks", audioStreamId: 3, subtitleStreamId: 0 });   // audio C
  await sleep(50);
  const oddSid = uuid();
  odd.send({ type: "variant-session", hlsSessionId: oddSid, sessionOffset: 300 });
  await sleep(50);

  const live = () => new Set(
    [host, v1, v2, v3, odd].map((c) => c.stream()?.session).filter(Boolean));
  check("two streams for five people", live().size, 2);
  check("four of them share the host's",
    [host, v1, v2, v3].every((c) => c.stream()?.session === hostSid), true);

  [host, v1, v2, v3, odd].forEach((c) => c.clear());
  host.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });  // audio B
  await sleep(60);
  check("the host's three came along to B",
    [v1, v2, v3].map((c) => c.stream()?.key), ["2:0", "2:0", "2:0"]);
  check("the one on C was not touched", odd.last("variant"), undefined);
  check("the host drives the new stream", host.stream()?.owner, true);

  const bSid = uuid();
  host.send({ type: "variant-session", hlsSessionId: bSid, sessionOffset: 300 });
  await sleep(60);
  check("its followers are moved onto it",
    [v1, v2, v3].every((c) => c.stream()?.session === bSid), true);
  check("still two streams, not five",
    new Set([host, v1, v2, v3].map((c) => c.stream()?.session).concat([oddSid])).size, 2);

  v3.clear();
  v3.send({ type: "set-tracks", audioStreamId: 3, subtitleStreamId: 0 });
  await sleep(60);
  check("v3 reuses the existing C stream", v3.stream()?.session, oddSid);
  check("and does not become its driver", v3.stream()?.owner, false);

  [v1, v2, v3, odd].forEach((c) => c.clear());
  host.close();
  await sleep(140);
  const promoted = [v1, v2, v3, odd].filter((c) => c.last("host-promoted"));
  check("exactly one successor", promoted.length, 1);
  check("and they were on the host's stream",
    promoted[0] === v1 || promoted[0] === v2, true);
  [v1, v2, v3, odd].forEach((c) => c.close());
}

console.log("\n— the host drives its new stream, whoever joined first —");
{
  // The viewer is in the room before the host, as somebody waiting for the
  // host to start is.
  instanceHosts.set("inst-9b", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const early = new Client("u-early", "early");
  await early.connect("inst-9b");
  const host = new Client("u-host", "host");
  await host.connect("inst-9b");
  await startPlayback(host);
  [host, early].forEach((c) => c.clear());
  host.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0 });
  await sleep(60);
  check("the viewer comes along", early.stream()?.key, "2:0");
  check("the host drives the stream it asked for", host.stream()?.owner, true);
  check("and the viewer follows it", early.stream()?.owner, false);
  [host, early].forEach((c) => c.close());
}

console.log("\n— the room follows the host's playhead, both ways —");
{
  const [host, a] = await room("inst-10", ["host", "a"]);
  await startPlayback(host);
  // Put the room at a known point and let it run.
  host.send({ type: "seek", position: 1000 });
  await sleep(60);

  const clock = () => clockOf("inst-10");

  check("a seek sets the clock", near(await clock(), 1000), "ok");

  // The room's position is the host's playhead. A stalling host reports the
  // same number twice, and the room waits with it rather than walking off —
  // which is what it did when reports behind the clock were discarded, leaving
  // the room permanently ahead of the one person everyone is watching.
  host.send({ type: "heartbeat", position: 1000, playing: true });
  await sleep(60);
  await sleep(2500);
  host.send({ type: "heartbeat", position: 1000, playing: true });
  await sleep(60);
  check("a stalled host holds the room with it", near(await clock(), 1000, 0.8), "ok");

  // Forward reports are ordinary progress.
  host.send({ type: "heartbeat", position: 1400, playing: true });
  await sleep(60);
  check("a forward report moves the clock", near(await clock(), 1400), "ok");

  // Backward ones are followed too, and the small ones are the point: a host
  // half a second down on the clock is still the timeline. Discarding those was
  // the whole bug, and it hid behind a threshold big enough to look harmless.
  await sleep(1200);
  host.send({ type: "heartbeat", position: 1400.5, playing: true });
  await sleep(60);
  check("a small backward report moves it as readily",
    near(await clock(), 1400.5, 0.5), "ok");

  // Large ones too — a host that restarted somewhere else entirely.
  host.send({ type: "heartbeat", position: 1300, playing: true });
  await sleep(60);
  check("and a large one", near(await clock(), 1300), "ok");

  // Between reports it still runs, so a joiner lands where the host is now
  // rather than where it was up to five seconds ago.
  await sleep(1500);
  const ran = await clock();
  check("the clock runs on between reports",
    ran >= 1301 ? "ok" : `clock sat at ${ran}`, "ok");

  [host, a].forEach((c) => c.close());
}

console.log("\n— the clock waits for the host to really start —");
{
  const [host, a] = await room("inst-10b", ["host", "a"]);
  const clock = () => clockOf("inst-10b");

  // "play" says where a transcode was asked to begin. No frame of it exists
  // yet, and on a loaded server the host can be a dozen seconds from its first
  // one. Running the clock through that gap is how the room ends up ahead of
  // its own host for the rest of the film.
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 3000, sessionOffset: 3000,
    audioStreamId: 1, subtitleStreamId: 0,
  });
  await sleep(60);
  await sleep(1500);
  check("an announced start does not run on its own", near(await clock(), 3000), "ok");

  // The first heartbeat is the moment a playhead really exists there.
  host.send({ type: "heartbeat", position: 3001, playing: true });
  await sleep(60);
  await sleep(1500);
  const after = await clock();
  check("the host's first report starts the clock",
    after >= 3002 ? "ok" : `clock sat at ${after}`, "ok");

  [host, a].forEach((c) => c.close());
}

console.log("\n— a restart does not move the room —");
{
  const [host, a] = await room("inst-11", ["host", "a"]);
  await startPlayback(host);
  host.send({ type: "seek", position: 2000 });
  await sleep(60);
  a.clear();

  // Five seconds pass while the host reloads its transcode, then it re-announces
  // with the position it had *before* the load — which is what used to rewind
  // everybody by exactly that long.
  await sleep(1500);
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 2000, sessionOffset: 2000,
    audioStreamId: 1, subtitleStreamId: 0,
  });
  await sleep(60);
  const told = a.last("play")?.position as number;
  check("the re-announce carries the clock, not the stale snapshot",
    told >= 2001 ? "ok" : `told ${told}, clock had moved past 2001`, "ok");
  // And the clock as it stood, once, with somebody's picture to wait for: the
  // room waits for it there, and it stood 2001.5 — the time since the last
  // anchor counted twice put it at 2003, ahead of the host, and everybody
  // else loaded that place.
  a.send({ type: "watching", value: true });
  // A skip the host already has the picture for: the room goes straight on.
  host.send({ type: "seek", position: 3000, ready: true });
  await sleep(60);
  a.clear();
  await sleep(1500);
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 3000, sessionOffset: 3000,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  const waitedAt = a.last("room-waiting");
  check("the room waits for the restarted stream", waitedAt?.waiting, true);
  check("where the clock stood, the reload counted once",
    near(waitedAt?.position ?? NaN, 3001.5, 0.4), "ok");
  check("and that is what everybody is told", near(a.last("play")?.position ?? NaN, 3001.5, 0.4), "ok");

  // A different title is a real start and does set the clock.
  host.send({
    type: "play", ratingKey: "200", title: "Another", subtitles: false,
    hlsSessionId: uuid(), position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 0,
  });
  await sleep(60);
  check("a new title starts its own clock", a.last("play")?.position, 0);
  [host, a].forEach((c) => c.close());
}

console.log("\n— a host that comes back behind takes the room with it —");
{
  const [host, a] = await room("inst-11b", ["host", "a"]);
  await startPlayback(host);
  host.send({ type: "seek", position: 4000 });
  await sleep(60);
  const clock = () => clockOf("inst-11b");

  // A track change: the host tears its transcode down, and while it has no
  // media it sends nothing. The clock free-runs across the gap so that everyone
  // still playing carries on undisturbed.
  await sleep(1500);
  check("the clock free-runs while the host rebuilds",
    (await clock()) >= 4001 ? "ok" : "clock stopped", "ok");

  // It comes back, and lands wherever the room got to — normally on the clock,
  // and here deliberately short of it, as a host whose new transcode could not
  // reach the target would be. Whatever it reports is where the room is: the
  // alternative is a room that sits ahead of the only playhead in it, which is
  // exactly what put a viewer twelve seconds clear of the host.
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 4001, sessionOffset: 4001,
    audioStreamId: 2, subtitleStreamId: 0,
  });
  await sleep(60);
  host.send({ type: "heartbeat", position: 4001, playing: true });
  await sleep(60);
  check("the room re-anchors on the host that came back", near(await clock(), 4001), "ok");

  // And it stays there: no residue of the free-run survives to be added to the
  // next one.
  host.send({ type: "heartbeat", position: 4002, playing: true });
  await sleep(60);
  check("no lead is carried over from the rebuild", near(await clock(), 4002), "ok");

  [host, a].forEach((c) => c.close());
}

console.log("\n— the evening that broke —");
{
  const [host, a] = await room("inst-13", ["host", "a"]);
  const clock = () => clockOf("inst-13");

  // Replays a real session, compressed. The host announced 5737.8 and then
  // took 12.7 seconds to produce a frame, because Plex was transcoding two HDR
  // streams and scanning the library at the same time. The room ran through
  // that load, never came back, and sat exactly 12.73s ahead of its own host
  // for the rest of the film — with anyone who switched subtitles landing
  // neatly on the clock and therefore that far ahead of what the host was
  // watching. A pause was the only thing that ever fixed it.
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: true,
    hlsSessionId: uuid(), position: 5737.8, sessionOffset: 5737.8,
    audioStreamId: 1, subtitleStreamId: 5,
  });
  await sleep(60);
  await sleep(1500);
  check("the room waits out the host's load", near(await clock(), 5737.8), "ok");

  // Frames at last, and from here the host reports as it plays.
  let pos = 5737.8;
  for (let i = 0; i < 3; i++) {
    host.send({ type: "heartbeat", position: pos, playing: true });
    await sleep(60);
    const lead = (await clock()) - pos;
    check(`the room stays with the host, report ${i + 1}`,
      lead < 1 ? "ok" : `room is ${lead.toFixed(2)}s ahead`, "ok");
    await sleep(500);
    pos += 0.5;
  }

  // The viewer drops subtitles, which forks them onto a stream of their own.
  // They start it at whatever the room says the position is, so that number
  // has to be the host's.
  a.send({ type: "watching", value: true });
  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 0 });
  await sleep(60);
  check("a fork inherits the host's position, not a runaway clock",
    near(await clock(), pos, 1.2), "ok");

  [host, a].forEach((c) => c.close());
}

console.log("\n— ending one title and starting another takes the room with you —");
{
  const [host, a, b] = await room("inst-14", ["host", "a", "b"]);
  const sid1 = await startPlayback(host);
  check("everyone starts together", [a.stream()?.session, b.stream()?.session], [sid1, sid1]);

  a.clear(); b.clear();
  host.send({ type: "stop" });
  await sleep(60);
  check("the stop reaches everyone", [!!a.last("stop"), !!b.last("stop")], [true, true]);

  // Nothing is playing, so nothing should be handed a stream — including
  // somebody who arrives now. A client that keeps the stream it was last told
  // about is holding a session id for a transcode that has been killed, and the
  // next thing it plays adopts that id instead of announcing itself: the host
  // ends up watching the new title alone while the room sits on the old one.
  const probe = new Client("u-probe-stop", "probe");
  await probe.connect("inst-14");
  check("and a joiner is told there is no stream", probe.last("state")?.variant, null);
  probe.close();
  await sleep(30);

  // Now a different title.
  a.clear(); b.clear();
  const sid2 = uuid();
  host.send({
    type: "play", ratingKey: "200", title: "Another", subtitles: false,
    hlsSessionId: sid2, position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 0,
  });
  await sleep(60);

  check("the viewers are told what is playing now",
    [a.last("play")?.ratingKey, b.last("play")?.ratingKey], ["200", "200"]);
  check("and which stream to play it from",
    [a.stream()?.session, b.stream()?.session], [sid2, sid2]);
  check("on the host's tracks", [a.stream()?.key, b.stream()?.key], ["1:0", "1:0"]);
  check("with the host driving", host.stream()?.owner, true);
  check("and neither of them", [a.stream()?.owner, b.stream()?.owner], [false, false]);

  [host, a, b].forEach((c) => c.close());
}

console.log("\n— stepping out of the player keeps your stream —");
{
  const [host, a] = await room("inst-12", ["host", "a"]);
  await startPlayback(host);
  a.send({ type: "watching", value: true });
  a.send({ type: "set-tracks", audioStreamId: 4, subtitleStreamId: 0 });
  await sleep(60);
  const aSid = uuid();
  a.send({ type: "variant-session", hlsSessionId: aSid, sessionOffset: 100 });
  await sleep(60);
  check("a is driving its own stream", a.stream()?.session, aSid);

  // Back out of the player, still in the room.
  a.send({ type: "watching", value: false });
  await sleep(80);
  check("the stream is held for the walk back",
    sessionHasOtherWatchers(aSid, "nobody"), true);

  // Straight back in — same session, no new transcode.
  a.clear();
  a.send({ type: "watching", value: true });
  await sleep(60);
  check("and is still theirs on return", sessionHasOtherWatchers(aSid, "nobody"), true);

  // Leaving the room for real does release it.
  a.close();
  await sleep(120);
  check("leaving the room releases it", sessionHasOtherWatchers(aSid, "nobody"), false);
  host.close();
}

console.log("\n— rejoining the host's stream on request —");
{
  const [host, a, b] = await room("inst-12", ["host", "a", "b"]);
  const hostSid = await startPlayback(host);
  // a forks onto its own tracks and brings a transcode up.
  a.send({ type: "set-tracks", audioStreamId: 4, subtitleStreamId: 0 });
  await sleep(50);
  a.send({ type: "variant-session", hlsSessionId: uuid(), sessionOffset: 100 });
  await sleep(50);
  check("a is on a stream of its own", a.stream()?.key, "4:0");
  [host, a, b].forEach((c) => c.clear());

  // Its stream can't keep up, so it asks to go back to whatever the host has.
  a.send({ type: "rejoin-host" });
  await sleep(60);
  check("a lands on the host's tracks", a.stream()?.key, "1:0");
  check("and on the host's existing transcode", a.stream()?.session, hostSid);
  check("without becoming its driver", a.stream()?.owner, false);
  check("nobody else was disturbed", b.last("variant"), undefined);

  // Asking again from the host's own stream is a no-op.
  a.clear();
  a.send({ type: "rejoin-host" });
  await sleep(60);
  check("asking twice changes nothing", a.last("variant"), undefined);
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— subtitles each player draws share one stream —");
{
  const [host, a, b] = await room("inst-drawn", ["host", "a", "b"]);
  const sid = await startPlayback(host);
  [host, a, b].forEach((c) => c.clear());

  // a picks a text subtitle, which a's player draws itself.
  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 7, drawn: true });
  await sleep(60);
  const toA = a.last("variant");
  check("a stays on the host's stream", [toA?.variantKey, toA?.hlsSessionId], ["1:0", sid]);
  check("and is told its own subtitle, burned into nothing", [toA?.subtitleStreamId, toA?.burnedSubtitleId], [7, 0]);
  check("so a has nothing to start", toA?.isOwner, false);
  check("b keeps seeing no subtitle", b.last("variant")?.subtitleStreamId ?? 0, 0);

  // b picks a different one.
  b.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 8, drawn: true });
  await sleep(60);
  check("b is on the same stream too", b.last("variant")?.hlsSessionId, sid);
  check("with its own subtitle", b.last("variant")?.subtitleStreamId, 8);
  check("and a still has a's", a.last("variant")?.subtitleStreamId, 7);

  // The host changes their own drawn subtitle: nobody else had theirs.
  [host, a, b].forEach((c) => c.clear());
  host.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 9, drawn: true });
  await sleep(60);
  check("the host's stream doesn't restart", host.last("variant")?.hlsSessionId, sid);
  check("people who picked their own keep them",
    [a.last("variant")?.subtitleStreamId ?? 7, b.last("variant")?.subtitleStreamId ?? 8], [7, 8]);
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— the host's subtitle carries to everyone seeing what the host sees —");
{
  const [host, a, b] = await room("inst-drawn-2", ["host", "a", "b"]);
  const sid = await startPlayback(host);
  b.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 8, drawn: true });
  await sleep(60);
  [host, a, b].forEach((c) => c.clear());

  host.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 9, drawn: true });
  await sleep(60);
  check("a, who never chose, follows the host's subtitle", a.last("variant")?.subtitleStreamId, 9);
  check("on the same stream", a.last("variant")?.hlsSessionId, sid);
  check("b, who did, keeps theirs", b.last("variant")?.subtitleStreamId ?? 8, 8);

  // A joiner starts where the host is.
  const c = new Client("u-c", "c");
  await c.connect("inst-drawn-2");
  check("a joiner starts on the host's subtitle", c.last("state")?.variant?.subtitleStreamId, 9);
  check("drawn over the host's stream", [c.last("state")?.variant?.burnedSubtitleId, c.last("state")?.variant?.hlsSessionId], [0, sid]);
  [host, a, b, c].forEach((x) => x.close());
}

console.log("\n— a subtitle that has to be burned in gets a stream of its own —");
{
  const [host, a, b] = await room("inst-burned", ["host", "a", "b"]);
  const sid = await startPlayback(host);
  [host, a, b].forEach((c) => c.clear());

  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 5, drawn: false });
  await sleep(60);
  const toA = a.last("variant");
  check("a is put on a stream with it burned in", [toA?.variantKey, toA?.burnedSubtitleId, toA?.subtitleStreamId], ["1:5", 5, 5]);
  check("which a has to start", [toA?.hlsSessionId, toA?.isOwner], [null, true]);
  check("the host's stream is untouched", host.last("variant"), undefined);

  // Going back to a drawn subtitle puts a back on the shared stream.
  a.clear();
  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 6, drawn: true });
  await sleep(60);
  check("and a drawn one back on the shared stream", [a.last("variant")?.variantKey, a.last("variant")?.hlsSessionId], ["1:0", sid]);
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— the host taking their audience onto a burned subtitle —");
{
  const [host, a] = await room("inst-burn-move", ["host", "a"]);
  await startPlayback(host);
  [host, a].forEach((c) => c.clear());
  host.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 5, drawn: false });
  await sleep(60);
  const told = a.seen.filter((m) => m.type === "variant");
  check("the viewer goes with them", told.at(-1)?.variantKey, "1:5");
  check("without first being told to drive the stream they both left",
    told.some((m) => m.variantKey === "1:0" && m.isOwner === true), false);
  [host, a].forEach((c) => c.close());
}

console.log("\n— the host announcing a stream with a drawn subtitle —");
{
  const [host, a] = await room("inst-drawn-play", ["host", "a"]);
  const sid = uuid();
  host.send({
    type: "play", ratingKey: "200", title: "A Film", subtitles: true,
    hlsSessionId: sid, position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 4, subtitleDrawn: true,
  });
  await sleep(60);
  const toA = a.last("variant");
  check("the stream carries no subtitle", [toA?.variantKey, toA?.burnedSubtitleId], ["1:0", 0]);
  check("and everyone draws the host's", toA?.subtitleStreamId, 4);
  [host, a].forEach((c) => c.close());
}

console.log("\n— a viewer asking for a lower quality —");
{
  const [host, a, b] = await room("inst-quality", ["host", "a", "b"]);
  await startPlayback(host);
  [host, a, b].forEach((c) => c.clear());
  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 0, drawn: false, quality: 8000 });
  await sleep(60);
  const own = a.last("variant");
  check("gets a stream of their own at it, which they drive",
    [own?.variantKey, own?.quality, own?.isOwner], ["1:0@8000", 8000, true]);
  check("and nobody else hears about it", [host.last("variant"), b.last("variant")], [undefined, undefined]);

  [host, a, b].forEach((c) => c.clear());
  host.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0, drawn: false });
  await sleep(60);
  check("the host changing the audio takes everyone along, each at their own quality",
    [host.last("variant")?.variantKey, a.last("variant")?.variantKey, b.last("variant")?.variantKey],
    ["2:0", "2:0@8000", "2:0"]);

  [host, a, b].forEach((c) => c.clear());
  host.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0, drawn: false, quality: 4000 });
  await sleep(60);
  check("the host lowering their own quality moves only the host",
    [host.last("variant")?.variantKey, a.last("variant"), b.last("variant")?.variantKey],
    ["2:0@4000", undefined, "2:0"]);
  check("and whoever is left on the stream drives it now", b.last("variant")?.isOwner, true);

  [host, a, b].forEach((c) => c.clear());
  a.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0, drawn: false, quality: 1234 });
  await sleep(60);
  check("a quality that isn't one of the levels is no ceiling", a.last("variant")?.variantKey, "2:0");
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— going back to the host's stream keeps your quality —");
{
  const [host, a] = await room("inst-quality-rejoin", ["host", "a"]);
  await startPlayback(host);
  a.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 5, drawn: false, quality: 8000 });
  await sleep(60);
  check("a burned subtitle at a lower quality", a.last("variant")?.variantKey, "1:5@8000");
  a.clear();
  a.send({ type: "rejoin-host" });
  await sleep(60);
  check("back on the host's tracks, still at their own quality", a.last("variant")?.variantKey, "1:0@8000");
  [host, a].forEach((c) => c.close());
}

console.log("\n— the room waits for the host's picture —");
{
  const [host, a] = await room("inst-host-waiting", ["host", "a"]);
  const sid = uuid();
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: sid, position: 600, sessionOffset: 600,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  check("viewers hear the stream is starting, not playing yet",
    [a.last("play")?.playing, a.last("play")?.waiting], [true, true]);
  await sleep(1200);
  check("and the clock stands still while the host has no picture", near(await clockOf("inst-host-waiting"), 600, 0.2), "ok");

  // The host's first frames: its picture is moving from 601.3.
  host.send({ type: "heartbeat", position: 601.3, playing: true, waiting: false, transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  check("everyone hears the host is playing", a.last("heartbeat")?.waiting, false);
  await sleep(1000);
  check("and the clock runs from where the host's picture is", near(await clockOf("inst-host-waiting"), 602.3, 0.5), "ok");

  // A stall: the host's picture stops at 640.
  host.send({ type: "heartbeat", position: 640, playing: true, waiting: true, transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  check("everyone hears the host is waiting", a.last("heartbeat")?.waiting, true);
  await sleep(1200);
  check("the clock stops where the host's picture did", near(await clockOf("inst-host-waiting"), 640, 0.2), "ok");
  const joiner = new Client("u-late", "late");
  await joiner.connect("inst-host-waiting");
  check("someone joining now is told the room is waiting", joiner.last("state")?.waiting, true);
  joiner.close();

  // A co-host's resume says nothing about the host's picture.
  host.send({ type: "set-cohost", userId: "u-a", value: true });
  await sleep(60);
  a.send({ type: "resume", position: 650 });
  await sleep(60);
  check("a co-host's resume leaves the room waiting for the host", host.last("resume")?.waiting, true);

  host.send({ type: "pause", position: 640 });
  await sleep(60);
  check("a pause is not waiting", (await (async () => { await sleep(10); return a.last("pause") !== undefined; })()), true);
  const afterPause = new Client("u-late2", "late2");
  await afterPause.connect("inst-host-waiting");
  check("and the room says so", afterPause.last("state")?.waiting, false);
  afterPause.close();

  host.send({ type: "resume", position: 640, waiting: true });
  await sleep(60);
  check("a host resuming onto a picture it hasn't got yet keeps the room waiting",
    a.last("resume")?.waiting, true);
  await sleep(1000);
  check("with the clock still", near(await clockOf("inst-host-waiting"), 640, 0.2), "ok");

  // Handing the host role on: the new host's picture is its own.
  host.send({ type: "promote-host", userId: "u-a" });
  await sleep(80);
  const afterHandover = new Client("u-late3", "late3");
  await afterHandover.connect("inst-host-waiting");
  check("a new host starts the room unwaited", afterHandover.last("state")?.waiting, false);
  afterHandover.close();
  [host, a].forEach((c) => c.close());
}

console.log("\n— the room waits for the host's picture alone —");
{
  instanceHosts.set("inst-gather", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const host = new Client("u-host", "host");
  await host.connect("inst-gather");
  const a = new Client("u-a", "a");
  const b = new Client("u-b", "b");
  await a.connect("inst-gather");
  await b.connect("inst-gather");
  for (const c of [host, a, b]) c.send({ type: "watching", value: true });
  await sleep(60);
  const rev = () => host.last("transport-state")?.transportRevision;
  const waitingAll = () => [host, a, b].map((c) => c.last("room-waiting")?.waiting);

  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 600, sessionOffset: 600,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  check("a starting stream has everybody wait for the host's picture", waitingAll(), [true, true, true]);
  await sleep(600);
  check("with the clock still meanwhile", near(await clockOf("inst-gather"), 600, 0.2), "ok");

  // The host's picture is ready; the viewers haven't said anything.
  host.send({ type: "heartbeat", position: 600, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("the host's picture ready, the room runs, waiting for nobody else", waitingAll(), [false, false, false]);
  check("from where it waited", near(a.last("room-waiting")?.position, 600, 0.05), "ok");
  await sleep(1000);
  check("and the clock runs from there", near(await clockOf("inst-gather"), 601, 0.5), "ok");

  // A skip the host has to load: everybody holds for the host's picture, and
  // nobody else's.
  host.clear(); a.clear(); b.clear();
  host.send({ type: "seek", position: 900 });
  await sleep(60);
  check("a seek moves everybody to the new place", near(a.last("room-waiting")?.position, 900, 0.05), "ok");
  host.send({ type: "heartbeat", position: 900, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("and the host loading it has everybody wait", a.last("room-waiting")?.waiting, true);
  host.send({ type: "heartbeat", position: 900, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("then runs with the host's picture", waitingAll(), [false, false, false]);
  check("dated now, the host's way unknown", Math.abs(Number(a.last("room-waiting")?.startsAt) - Date.now()) < 200, true);

  // The host's way from here said (its clock's shortest round trip): the
  // room's start is dated for when the host hears it, and the clock runs
  // from then (hostStartsAt).
  host.send({ type: "clock", t0: Date.now(), rttMs: 600 });
  await sleep(30);
  host.clear(); a.clear(); b.clear();
  host.send({ type: "seek", position: 1200 });
  host.send({ type: "heartbeat", position: 1200, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  const toldAt = Date.now();
  host.send({ type: "heartbeat", position: 1200, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  const startsAt = Number(a.last("room-waiting")?.startsAt);
  check("the room's start dated the host's way on, 300 ms", startsAt - toldAt >= 290 && startsAt - toldAt <= 400, true);
  check("…the same for everybody", [host, a, b].map((c) => c.last("room-waiting")?.startsAt), [startsAt, startsAt, startsAt]);
  check("…and in the host's word passed on with it", a.last("heartbeat")?.startsAt, startsAt);
  check("…and the clock stands till then", near(await clockOf("inst-gather"), 1200, 0.02), "ok");
  await sleep(800);
  const askedAt = Date.now();
  // The probe's join is read a moment after it is asked for.
  check("…then runs from it", near(await clockOf("inst-gather"), 1200 + (askedAt - startsAt) / 1000 + 0.04, 0.1), "ok");
  // A seek of the host's own, which it plays from as soon as its picture is
  // in, without the room's word: counted from the word, as before.
  host.clear(); a.clear();
  host.send({ type: "seek", position: 1500 });
  await sleep(60);
  check("the host's own skip isn't dated on", a.last("room-waiting")?.startsAt, undefined);

  // The host's skip into what it holds, its picture there: the start dated
  // in the skip itself, counted from the host's sending it. The room runs
  // from then, with no wait and no second word to wait for (17 December: the
  // word came 3 s late to the host and 4.6 s late to a viewer, queued behind
  // the segments they were fetching).
  host.send({ type: "heartbeat", position: 1500, playing: true, waiting: false, transportRevision: rev() });
  host.send({ type: "clock", t0: Date.now(), rttMs: 200 });
  await sleep(30);
  host.send({ type: "clock", t0: Date.now(), rttMs: 200 });
  await sleep(30);
  check("the host is told how far on to date such a skip, its own way included", Number(host.last("clock")?.skipStartMs) >= 100, true);
  host.clear(); a.clear(); b.clear();
  const sentAt = Date.now();
  host.send({ type: "seek", position: 1600, ready: true, startsInMs: 500 });
  await sleep(60);
  const datedAt = Number(a.last("seek")?.startsAt);
  check("a dated skip reaches everybody with its start", [a, b].map((c) => c.last("seek")?.startsAt), [datedAt, datedAt]);
  check("…its way here taken off: 400 ms on", datedAt - sentAt >= 380 && datedAt - sentAt <= 470, true);
  check("…and nobody waits", [host.count("room-waiting"), a.count("room-waiting"), b.count("room-waiting")], [0, 0, 0]);
  check("…the clock standing till then", near(await clockOf("inst-gather"), 1600, 0.05), "ok");
  await sleep(700);
  const readAt = Date.now();
  check("…then running from it", near(await clockOf("inst-gather"), 1600 + (readAt - datedAt) / 1000 + 0.04, 0.15), "ok");
  host.send({ type: "clock", t0: Date.now(), rttMs: 0 });
  await sleep(30);

  // A viewer's picture stopping, or a skip it hasn't got: the room plays on.
  // Pages from before say so still, and are heard as nothing.
  host.clear(); a.clear(); b.clear();
  const before = await clockOf("inst-gather");
  a.send({ type: "stalled" });
  b.send({ type: "seek-loading" });
  a.send({ type: "ready", gather: 1 });
  b.send({ type: "visible", value: false });
  await sleep(600);
  check("a viewer's picture stopping holds nobody", [host.count("room-waiting"), a.count("room-waiting"), b.count("room-waiting")], [0, 0, 0]);
  check("and the clock runs on", near((await clockOf("inst-gather")) - before, 0.6, 0.3), "ok");

  // The host's own stall: everybody holds, and goes on with it.
  host.send({ type: "heartbeat", position: 1810, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("the host stalling has everybody wait", a.last("room-waiting")?.waiting, true);
  host.send({ type: "heartbeat", position: 1810, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("then they go on with it", a.last("room-waiting")?.waiting, false);

  // Pausing in the middle of a wait: the pause says so, nothing starts first.
  host.send({ type: "seek", position: 2100 });
  host.send({ type: "heartbeat", position: 2100, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  a.clear();
  host.send({ type: "pause", position: 2100 });
  await sleep(60);
  check("a pause mid-wait sends no 'run' ahead of it", [a.count("room-waiting"), a.count("pause")], [0, 1]);

  // A resume onto a picture the host has: everybody goes at once. Onto one it
  // hasn't got yet: everybody waits for it, and nobody else.
  host.clear(); a.clear();
  host.send({ type: "resume", position: 2100, waiting: false });
  await sleep(60);
  check("a resume with the host's picture in runs at once", a.last("room-waiting")?.waiting ?? a.last("resume")?.waiting, false);
  check("dated, as the host starts as it hears it", typeof a.last("resume")?.startsAt, "number");
  check("…the same in both words", a.last("resume")?.startsAt, a.last("room-waiting")?.startsAt);
  host.send({ type: "pause", position: 2110 });
  await sleep(60);
  a.clear();
  host.send({ type: "resume", position: 2110, waiting: true });
  await sleep(60);
  check("a resume onto a picture the host hasn't got waits for it", a.last("resume")?.waiting, true);
  host.send({ type: "heartbeat", position: 2110, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("and goes once the host has it", a.last("room-waiting")?.waiting, false);
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— a pause set a trip ahead, for everybody to stop on —");
{
  // 17 December: the viewer heard of the host's pause 257 ms after it, 0.25 s
  // past the host's frame, and went back to it. Set a trip ahead, everybody
  // hears of it before they get there and stops on it (the client's
  // lib/roomFrame).
  instanceHosts.set("inst-pause", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const host = new Client("u-host", "host");
  await host.connect("inst-pause");
  const a = new Client("u-a", "a");
  await a.connect("inst-pause");
  host.send({ type: "watching", value: true });
  await sleep(60);
  const rev = () => host.last("transport-state")?.transportRevision;
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 600, sessionOffset: 600,
    audioStreamId: 1, subtitleStreamId: 0, waiting: false,
  });
  await sleep(60);
  host.send({ type: "clock", t0: Date.now(), rttMs: 200 });
  await sleep(30);
  check("nobody else watching, the host's pause is set nowhere ahead", host.last("clock")?.pauseLeadMs, 0);
  a.send({ type: "watching", value: true });
  a.send({ type: "clock", t0: Date.now(), rttMs: 300 });
  await sleep(30);
  host.send({ type: "clock", t0: Date.now(), rttMs: 200 });
  await sleep(30);
  check("a viewer watching: the host's way here, the viewer's from here, and 80 ms", host.last("clock")?.pauseLeadMs, 100 + 150 + 80);
  check("a viewer is told none", a.last("clock")?.pauseLeadMs, undefined);
  // Each answer is worked out before the way it carries is taken: twice.
  a.send({ type: "clock", t0: Date.now(), rttMs: 4000 });
  host.send({ type: "clock", t0: Date.now(), rttMs: 2000 });
  await sleep(30);
  host.send({ type: "clock", t0: Date.now(), rttMs: 2000 });
  await sleep(30);
  check("no further ahead than 700 ms", host.last("clock")?.pauseLeadMs, 700);
  a.send({ type: "clock", t0: Date.now(), rttMs: 300 });
  host.send({ type: "clock", t0: Date.now(), rttMs: 200 });
  await sleep(30);

  // The host's pause is where it set it: passed on as it is.
  a.clear(); host.clear();
  host.send({ type: "pause", position: 612.33 });
  await sleep(60);
  check("the host's pause reaches everybody where it set it", a.last("pause")?.position, 612.33);
  check("…and its answer says the same", host.last("transport-state")?.position, 612.33);
  check("…where the room stands", near(await clockOf("inst-pause"), 612.33, 0.001), "ok");

  // A co-host's: a trip ahead of the room's clock, for the host too.
  host.send({ type: "set-cohost", userId: "u-a", value: true });
  host.send({ type: "resume", position: 612.33, waiting: false });
  await sleep(60);
  host.send({ type: "heartbeat", position: 612.6, playing: true, waiting: false, transportRevision: rev() });
  await sleep(400);
  host.clear(); a.clear();
  const running = await clockOf("inst-pause");
  a.send({ type: "pause", position: 500 });
  await sleep(60);
  const at = Number(host.last("pause")?.position);
  // The probe's way out and back is a few tens of ms of clock on top.
  check("a co-host's pause reaches the host set ahead of the room's clock: the furthest way, 150 ms, and 80", at - running >= 0.22 && at - running <= 0.36, true);
  check("…and the co-host is told the same place", a.last("transport-state")?.position, at);
  check("…where the room stands", near(await clockOf("inst-pause"), at, 0.001), "ok");
  // A co-host's pause of a room already waiting for the host: no clock running, nothing set ahead.
  host.send({ type: "resume", position: at, waiting: true });
  await sleep(60);
  host.clear();
  a.send({ type: "pause", position: 500 });
  await sleep(60);
  check("a co-host's pause of a room waiting is where it waits", host.last("pause")?.position, at);
  [host, a].forEach((c) => c.close());
}

console.log("\n— a skip that rebuilds the host's stream —");
{
  // Backrooms: the host skipped from 0:59 to 25:54, past what its copy had
  // measured, and while it rebuilt its stream it reported 0:59 — the place it
  // was leaving. The room went back there, and the rebuilt stream, which
  // starts at 25:54, waited at 0:59 for a picture it was never going to have.
  instanceHosts.set("inst-skip", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const host = new Client("u-host", "host");
  await host.connect("inst-skip", { gather: true });
  const a = new Client("u-a", "a");
  await a.connect("inst-skip", { gather: true });
  for (const c of [host, a]) c.send({ type: "watching", value: true });
  await sleep(60);
  const rev = () => host.last("transport-state")?.transportRevision;
  const ready = () => a.send({ type: "ready", gather: a.last("room-waiting")?.gather });
  const sid = uuid();
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: sid, position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  host.send({ type: "heartbeat", position: 0.08, playing: true, waiting: false, transportRevision: rev() });
  ready();
  await sleep(60);
  host.send({ type: "heartbeat", position: 58.95, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);

  host.send({ type: "seek", position: 1553.78 });
  await sleep(60);
  host.send({ type: "heartbeat", position: 58.95, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("the host's report of where it was, mid-rebuild, doesn't take the room back",
    near(await clockOf("inst-skip"), 1553.78, 0.2), "ok");
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 1553.78, sessionOffset: 1553.78,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  check("and the rebuilt stream starts the room where it skipped to",
    near(a.last("play")?.position ?? a.last("room-waiting")?.position, 1553.78, 0.2), "ok");
  host.send({ type: "heartbeat", position: 1553.8, playing: true, waiting: false, transportRevision: rev() });
  ready();
  await sleep(60);
  check("which runs once the pictures are there", host.last("room-waiting")?.waiting, false);
  host.send({ type: "heartbeat", position: 1560, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("and the host is followed again from then on", near(await clockOf("inst-skip"), 1560, 0.3), "ok");

  // A room clock that has been dragged behind where a rebuilt stream begins
  // — the skip forgotten — is moved to the stream rather than left there.
  host.send({ type: "seek", position: 3000 });
  await sleep(60);
  host.send({ type: "pause", position: 100 });
  await sleep(60);
  host.send({ type: "resume", position: 100, waiting: true, hold: true });
  await sleep(60);
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 3000, sessionOffset: 3000,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  check("a restart's stream that begins past the room's clock moves the room to it",
    near(await clockOf("inst-skip"), 3000, 0.3), "ok");
  [host, a].forEach((c) => c.close());
}

console.log("\n— a rebuild naming the audio track the first stream had as none keeps its followers —");
{
  // 16 December: the host's first stream was announced before its player had
  // the title's tracks (audio 0), its rebuild after a skip with them (421).
  // The viewer, left on the old stream, became its driver and rebuilt it at
  // the room's place: two transcodes, 6.7 s apart.
  const [host, a] = await room("inst-audio-known", ["host", "a"]);
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 0, sessionOffset: 0,
    audioStreamId: 0, subtitleStreamId: 0,
  });
  await sleep(60);
  check("both start on the stream filed under no audio track", [host.stream()?.key, a.stream()?.key], ["0:0", "0:0"]);
  const rebuilt = uuid();
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: rebuilt, position: 67.5, sessionOffset: 67.5,
    audioStreamId: 421, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  check("the host's rebuild is filed under its track", host.stream()?.key, "421:0");
  check("the viewer goes with it", a.stream()?.key, "421:0");
  check("on the host's rebuilt session", a.stream()?.session, rebuilt);
  check("and drives nothing", a.stream()?.owner, false);
  [host, a].forEach((c) => c.close());
  await sleep(30);
}

console.log("\n— a skip inside the buffer —");
{
  // The host skipping somewhere it already has the picture for: the room goes
  // straight on, rather than waiting a second for everybody to say they have
  // it too, with a loading screen over it.
  instanceHosts.set("inst-inbuf", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const host = new Client("u-host", "host");
  await host.connect("inst-inbuf", { gather: true });
  const a = new Client("u-a", "a");
  await a.connect("inst-inbuf", { gather: true });
  const b = new Client("u-b", "b");
  await b.connect("inst-inbuf", { gather: true });
  for (const c of [host, a, b]) c.send({ type: "watching", value: true });
  await sleep(60);
  const rev = () => host.last("transport-state")?.transportRevision;
  const ready = (c: Client) => c.send({ type: "ready", gather: c.last("room-waiting")?.gather });
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  host.send({ type: "heartbeat", position: 0.1, playing: true, waiting: false, transportRevision: rev() });
  ready(a);
  ready(b);
  await sleep(60);
  check("the room runs", host.last("room-waiting")?.waiting, false);

  for (const c of [host, a, b]) c.clear();
  host.send({ type: "seek", position: 200, ready: true });
  await sleep(60);
  check("viewers are told it is a skip the host has the picture for", a.last("seek")?.ready, true);
  check("and that it is the host's", a.last("seek")?.byHost, true);
  check("the room doesn't wait for anybody", a.last("room-waiting"), undefined);
  check("its clock goes on from where the host skipped to", near(await clockOf("inst-inbuf"), 200.1, 0.3), "ok");

  // One of them hasn't got that far: it catches up, and holds nobody — a
  // page from before still says so, and is heard as nothing.
  a.send({ type: "seek-loading" });
  await sleep(60);
  check("a viewer that hasn't got it holds nobody", host.last("room-waiting"), undefined);

  // A host page that holds for its own skips says so with the skip: the
  // room waits for its picture from the skip, its clock stood at the place,
  // a skip somewhere it has as much as any. On 16 December, in Discord, a
  // rewind into what the host's loader held took 1.8 s to show, with the
  // room's clock running from the skip, and the viewer stood 4.2 s.
  for (const c of [host, a, b]) c.clear();
  host.send({ type: "seek", position: 300, ready: true, waiting: true });
  await sleep(60);
  check("held: viewers are told it is a skip the host has, and that the room waits for it",
    [a.last("seek")?.ready, a.last("seek")?.waiting], [true, true]);
  check("the room waits for the host's picture, from where it skipped to",
    [a.last("room-waiting")?.waiting, near(a.last("room-waiting")?.position, 300, 0.05)], [true, "ok"]);
  await sleep(400);
  check("its clock stands there meanwhile", near(await clockOf("inst-inbuf"), 300, 0.05), "ok");
  host.send({ type: "heartbeat", position: 300, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  const ran = a.last("room-waiting");
  check("the host's picture ready: the room runs, for everybody at once", [ran?.waiting, b.last("room-waiting")?.waiting, typeof ran?.startsAt], [false, false, "number"]);
  check("from where it skipped to", near(ran?.position, 300, 0.05), "ok");
  // A co-host's skip saying the same is no hold of the host's.
  host.send({ type: "set-cohost", userId: "u-b", value: true });
  await sleep(60);
  for (const c of [host, a, b]) c.clear();
  b.send({ type: "seek", position: 320, ready: true, waiting: true });
  await sleep(60);
  check("a co-host's skip says nothing of the host holding", [host.last("seek")?.waiting, host.last("seek")?.ready], [undefined, false]);
  host.send({ type: "heartbeat", position: 320, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  host.send({ type: "set-cohost", userId: "u-b", value: false });
  await sleep(60);

  // A skip the host hasn't got waits for the host's picture, and nobody else's.
  for (const c of [host, a, b]) c.clear();
  host.send({ type: "seek", position: 900 });
  await sleep(60);
  check("a skip the host hasn't got isn't one the room goes straight on from", a.last("seek")?.ready, false);
  host.send({ type: "heartbeat", position: 900, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("it waits while the host loads it", a.last("room-waiting")?.waiting, true);
  host.send({ type: "heartbeat", position: 900, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("and runs once the host has it", [a.last("room-waiting")?.waiting, b.last("room-waiting")?.waiting], [false, false]);

  // A co-host's word that it has the picture is no word on the host's.
  host.send({ type: "set-cohost", userId: "u-b", value: true });
  await sleep(60);
  for (const c of [host, a, b]) c.clear();
  b.send({ type: "seek", position: 950, ready: true });
  await sleep(60);
  check("a co-host's skip isn't one the room goes straight on from", host.last("seek")?.ready, false);
  check("and the host is told it was a co-host's", host.last("seek")?.byHost, false);
  // Only the host knows whether it has the place or has to rebuild for it:
  // everybody, the co-host too, waits for its word rather than playing what
  // their own stream has there (11 December, a skip before the host's stream).
  check("the room waits for the host's word on the new place",
    [host, a, b].map((c) => c.last("room-waiting")?.waiting), [true, true, true]);
  check("from where the co-host sent it", near(a.last("room-waiting")?.position, 950, 0.05), "ok");
  host.send({ type: "heartbeat", position: 950, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("the host loading it keeps it waiting", a.last("room-waiting")?.waiting, true);
  host.send({ type: "heartbeat", position: 950, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("and it runs once the host has the picture there",
    [a.last("room-waiting")?.waiting, b.last("room-waiting")?.waiting], [false, false]);
  check("from the place the co-host sent it to", near(await clockOf("inst-inbuf"), 950, 0.3), "ok");
  [host, a, b].forEach((c) => c.close());
}

console.log("\n— a host on its own is answered at once —");
{
  instanceHosts.set("inst-alone", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const host = new Client("u-host", "host");
  await host.connect("inst-alone", { gather: true });
  host.send({ type: "watching", value: true });
  await startPlayback(host);
  host.send({ type: "heartbeat", position: 1, playing: true, waiting: false, transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  host.clear();
  host.send({ type: "seek", position: 300 });
  await sleep(60);
  check("a seek is answered even when nobody has to be waited for", host.last("room-waiting")?.waiting, false);
  host.close();
}

console.log("\n— the room is told what the host restarted for —");
{
  const [host, a] = await room("inst-switching", ["host", "a"]);
  await startPlayback(host);
  a.clear();
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 30, sessionOffset: 30,
    audioStreamId: 1, subtitleStreamId: 0, quality: 8000, switching: "quality",
  });
  await sleep(60);
  check("a restart for the host's own quality says so", a.last("play")?.switching, "quality");
  host.send({
    type: "play", ratingKey: "200", title: "Another", subtitles: false,
    hlsSessionId: uuid(), position: 0, sessionOffset: 0,
    audioStreamId: 1, subtitleStreamId: 0, switching: "audio",
  });
  await sleep(60);
  check("another title is no switch, whatever the host says", a.last("play")?.switching, null);
  host.send({
    type: "play", ratingKey: "200", title: "Another", subtitles: false,
    hlsSessionId: uuid(), position: 10, sessionOffset: 10,
    audioStreamId: 1, subtitleStreamId: 0, switching: "anything",
  });
  await sleep(60);
  check("nor is anything but a switch", a.last("play")?.switching, null);
  [host, a].forEach((c) => c.close());
}

console.log("\n— a host rebuilding its stream mid-film holds the room at its last picture —");
{
  const [host, a] = await room("inst-rebuild-hold", ["host", "a"]);
  await startPlayback(host);
  const rev = () => host.last("transport-state")?.transportRevision;
  host.send({ type: "heartbeat", position: 390, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  // The clock runs on meanwhile, as it does between heartbeats.
  await sleep(500);
  a.clear();
  // Its screen left HDR: the host says so as the rebuild begins, with where
  // its picture was.
  host.send({ type: "heartbeat", position: 390.06, playing: true, waiting: true, switching: "reload", transportRevision: rev() });
  await sleep(60);
  check("the room waits for the host's stream", a.last("room-waiting")?.waiting, true);
  check("where the host's picture was, not where the clock had got to",
    near(a.last("room-waiting")?.position, 390.06, 0.01), "ok");
  check("and says why", a.last("room-waiting")?.switching, "reload");
  await sleep(600);
  check("the clock stands still through the load", near(await clockOf("inst-rebuild-hold"), 390.06, 0.01), "ok");
  // Somebody joining meanwhile is told why too.
  const late = new Client("u-late-rebuild", "late");
  await late.connect("inst-rebuild-hold");
  check("a joiner is told why the room waits", [late.last("state")?.waiting, late.last("state")?.switching], [true, "reload"]);
  late.close();
  await sleep(30);
  // The new stream, announced as its playlist comes in — the host's own page
  // says why again; an older one doesn't, and the reason stays.
  a.clear();
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 390.06, sessionOffset: 388.85,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  await sleep(60);
  check("the new stream goes on from where the room waits", near(a.last("play")?.position, 390.06, 0.01), "ok");
  check("still saying why, though the announcement didn't", a.last("play")?.switching, "reload");
  host.send({ type: "heartbeat", position: 390.06, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("nor the heartbeats that follow",
    a.seen.filter((m) => m.type === "room-waiting").map((m) => [m.waiting, m.switching]), [[true, "reload"]]);
  host.send({ type: "heartbeat", position: 390.06, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("the room runs once the host's picture is in, from there",
    [a.last("room-waiting")?.waiting, near(a.last("room-waiting")?.position, 390.06, 0.01)], [false, "ok"]);
  check("with nothing to say any more", a.last("room-waiting")?.switching, null);

  // A stall first, then the rebuild it ends in: the reason comes after the wait.
  a.clear();
  host.send({ type: "heartbeat", position: 420, playing: true, waiting: true, transportRevision: rev() });
  await sleep(60);
  check("a stall says nothing of a switch", [a.last("room-waiting")?.waiting, a.last("room-waiting")?.switching], [true, null]);
  host.send({ type: "heartbeat", position: 420, playing: true, waiting: true, switching: "audio", transportRevision: rev() });
  await sleep(60);
  check("the rebuild after it is told, still waiting", [a.count("room-waiting"), a.last("room-waiting")?.waiting, a.last("room-waiting")?.switching], [2, true, "audio"]);
  host.send({ type: "heartbeat", position: 420, playing: true, waiting: true, switching: "anything", transportRevision: rev() });
  await sleep(60);
  check("and nothing but a switch is taken for one", [a.count("room-waiting"), a.last("room-waiting")?.switching], [2, "audio"]);
  host.send({ type: "heartbeat", position: 420, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  [host, a].forEach((c) => c.close());
}

console.log("\n— a stream rebuilt while paused is announced paused —");
{
  const [host, a] = await room("inst-paused-rebuild", ["host", "a"]);
  await startPlayback(host);
  host.send({ type: "pause", position: 30 });
  await sleep(60);
  a.clear();
  host.send({
    type: "play", ratingKey: "100", title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position: 90, sessionOffset: 90,
    audioStreamId: 1, subtitleStreamId: 0, playing: false,
  });
  await sleep(60);
  check("viewers are told it is paused, so they don't start without the host", a.last("play")?.playing, false);
  [host, a].forEach((c) => c.close());
}

console.log("\n— a host alone popping out keeps the room —");
{
  // jordan on 12 October: alone, popped out, and came back 3.6s later to
  // nothing playing — the transcode had been killed as the socket closed.
  const [host] = await room("inst-alone", ["host"]);
  const sid = await startPlayback(host);
  host.send({ type: "seek", position: 500 });
  await sleep(60);
  host.send({ type: "heartbeat", position: 500, playing: true });
  await sleep(60);
  host.close();
  await sleep(300);
  const held = adminRooms().find((r) => r.id === "inst-alone");
  check("the dashboard is told the room is held, and who for", [held?.held, held?.heldFor?.hostUserId], [true, "u-host"]);
  const back = new Client("u-host", "host");
  await back.connect("inst-alone");
  // 11 November: "The room is empty and held for its host to return." stayed
  // on the dashboard over The Odyssey with two people watching it.
  const again = adminRooms().find((r) => r.id === "inst-alone");
  check("and that it isn't any more once its host is back", [again?.held, again?.heldFor, again?.clients.length], [false, null, 1]);
  const state = back.last("state");
  check("back within the hold, the film is still on", state?.ratingKey, "100");
  check("on the same stream", state?.hlsSessionId, sid);
  check("held where it was left", near(state?.position ?? -1, 500, 0.5), "ok");
  check("waiting for the host's picture", state?.waiting, true);
  // Its page pings the stream, which keeps a copy measuring ahead: told it
  // didn't drive it, casey's never did, and the room starved three minutes
  // later at the end of what had been measured (12 October).
  check("and it drives its stream again", state?.variant?.isOwner, true);
  back.send({ type: "heartbeat", position: 500, playing: true, waiting: false });
  await sleep(60);
  await sleep(1000);
  check("and running from there once it is ready", near(await clockOf("inst-alone"), 501, 0.6), "ok");
  back.close();
}

console.log("\n— nobody back, the room ends —");
{
  const [host] = await room("inst-alone-2", ["host"]);
  await startPlayback(host);
  host.close();
  await sleep(HOLD_MS + 400);
  const back = new Client("u-host", "host");
  await back.connect("inst-alone-2");
  check("after the hold, nothing is playing", back.last("state")?.ratingKey, null);
  back.close();
}

console.log("\n— somebody else in, and the host not back: theirs —");
{
  const [host] = await room("inst-alone-3", ["host"]);
  await startPlayback(host);
  host.send({ type: "heartbeat", position: 200, playing: true });
  await sleep(60);
  host.close();
  await sleep(100);
  const a = new Client("u-a", "a");
  await a.connect("inst-alone-3");
  check("the newcomer finds the room holding", a.last("state")?.waiting, true);
  check("on a stream that isn't theirs to drive", a.last("state")?.variant?.isOwner, false);
  check("and not theirs yet", a.count("host-promoted"), 0);
  await sleep(HOLD_MS + 300);
  check("then it is", a.count("host-promoted"), 1);
  a.close();
}

console.log("\n— a new title starts with the host's picture of it —");
{
  instanceHosts.set("inst-next", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const host = new Client("u-host", "host");
  await host.connect("inst-next");
  const a = new Client("u-a", "a");
  await a.connect("inst-next");
  for (const c of [host, a]) c.send({ type: "watching", value: true });
  await sleep(60);
  const rev = () => host.last("transport-state")?.transportRevision;
  const play = (ratingKey: string, position: number) => host.send({
    type: "play", ratingKey, title: "A Film", subtitles: false,
    hlsSessionId: uuid(), position, sessionOffset: position,
    audioStreamId: 1, subtitleStreamId: 0, waiting: true,
  });
  play("100", 600);
  await sleep(60);
  host.send({ type: "heartbeat", position: 600, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("the first title runs once the host has it", host.last("room-waiting")?.waiting, false);
  play("200", 180);
  await sleep(60);
  check("the next waits for the host's picture of it", a.last("room-waiting")?.waiting, true);
  check("from where it starts", near(a.last("room-waiting")?.position, 180, 0.05), "ok");
  host.send({ type: "heartbeat", position: 180, playing: true, waiting: false, transportRevision: rev() });
  await sleep(60);
  check("and runs once the host has it, whatever the others have", a.last("room-waiting")?.waiting, false);
  host.close();
  a.close();
}

console.log("\n— somebody short of picture: the others are told, so they ease off the bot —");
{
  const [host, a, b] = await room("inst-short", ["host", "a", "b"]);
  await startPlayback(host);
  for (const c of [host, a, b]) c.clear();
  a.send({ type: "loading", value: true });
  await sleep(60);
  check("everybody else hears somebody is", [host.last("others-loading")?.value, b.last("others-loading")?.value], [true, true]);
  check("not the one that said it, about itself", a.count("others-loading"), 0);
  a.send({ type: "loading", value: true });
  await sleep(60);
  check("and only once, however often it says so", [host.count("others-loading"), b.count("others-loading")], [1, 1]);
  b.send({ type: "loading", value: true });
  await sleep(60);
  check("a second one short: the first hears it", a.last("others-loading")?.value, true);
  check("and the host isn't told again what it knows", host.count("others-loading"), 1);
  a.send({ type: "loading", value: false });
  await sleep(60);
  check("the first has enough: the host still hears somebody is, the second nobody else",
    [host.count("others-loading"), b.last("others-loading")?.value], [1, false]);
  const late = new Client("u-late", "late");
  await late.connect("inst-short");
  check("one joining hears it at once", late.last("others-loading")?.value, true);
  b.close();
  await sleep(100);
  check("the one short leaving: nobody is any more",
    [host.last("others-loading")?.value, a.last("others-loading")?.value, late.last("others-loading")?.value], [false, false, false]);
  host.close();
  a.close();
  late.close();
}

/** A viewer on a stream of their own: audio 2, a subtitle of their own drawn
 *  over it, and a quality of their own. Its session id. */
async function ownStream(a: Client): Promise<string> {
  a.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 7, drawn: true, quality: 8000 });
  await sleep(60);
  const sid = uuid();
  a.send({ type: "variant-session", hlsSessionId: sid, sessionOffset: 120 });
  await sleep(60);
  return sid;
}

console.log("\n— a viewer back from a pop-out is on their own stream again —");
{
  const [host, a, b] = await room("inst-back-popout", ["host", "a", "b"]);
  await startPlayback(host);
  const own = await ownStream(a);
  // Discord's pop-out: the page that comes back joins before the old one has
  // gone. The old connection used to be dropped without its stream being
  // settled — the stream ran on with nobody on it until the room ended — and
  // the page back was put on the host's.
  const back = new Client("u-a", "a");
  await back.connect("inst-back-popout");
  const v = back.last("state")?.variant;
  check("it lands on its own stream", [v?.variantKey, v?.hlsSessionId], ["2:0@8000", own]);
  check("still driving it, with its own subtitle", [v?.isOwner, v?.subtitleStreamId], [true, 7]);
  check("told it is its own coming back", v?.returning, true);
  // Taking it up, the page back announces it again, not knowing where it began.
  back.send({ type: "variant-session", hlsSessionId: own, sessionOffset: 0 });
  await sleep(AWAY_MS + 200);
  b.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0, quality: 8000 });
  await sleep(60);
  check("and the stream is its, running, to anybody choosing the same", [b.stream()?.session, b.stream()?.owner], [own, false]);
  check("still said to begin where it began", b.last("variant")?.sessionOffset, 120);
  [host, back, b].forEach((x) => x.close());
}

console.log("\n— the host back from a pop-out is on their own stream again —");
{
  // Run 29, C: casey, hosting Snowden on an 8 Mbps stream of their own with
  // the viewer on another, popped out on Firefox, the old page going first.
  // Their stream was stopped at the handover, and back 7 s later they were
  // given a new one at the default quality.
  const [host, a] = await room("inst-host-back", ["host", "a"]);
  await startPlayback(host);
  await ownStream(a);
  host.send({ type: "set-tracks", audioStreamId: 1, subtitleStreamId: 0, drawn: false, quality: 8000 });
  await sleep(60);
  const sid = uuid();
  host.send({ type: "variant-session", hlsSessionId: sid, sessionOffset: 0 });
  await sleep(60);
  check("the host is on a stream of its own", host.stream()?.key, "1:0@8000");
  host.close();
  await sleep(100);
  const isHostIn = (c: Client, userId: string) =>
    ((c.last("participants") ?? c.last("state"))?.participants as Array<{ userId: string; isHost: boolean }> | undefined)
      ?.find((p) => p.userId === userId)?.isHost;
  check("the viewer is host while they are away", isHostIn(a, "u-a"), true);
  const back = new Client("u-host", "host");
  await back.connect("inst-host-back");
  await sleep(60);
  const v = back.last("state")?.variant;
  check("back, it lands on its own stream, still running", [v?.variantKey, v?.hlsSessionId], ["1:0@8000", sid]);
  check("driving it, and told it is its own coming back", [v?.isOwner, v?.returning], [true, true]);
  check("at the quality it was made at", v?.quality, 8000);
  check("host again", isHostIn(back, "u-host"), true);
  check("the viewer is still on theirs", a.stream()?.key, "2:0@8000");
  // Discord for Windows: the page back opens before the old one has gone.
  const again = new Client("u-host", "host");
  await again.connect("inst-host-back");
  await sleep(60);
  const v2 = again.last("state")?.variant;
  check("a page opened before the old one went lands on it too", [v2?.variantKey, v2?.hlsSessionId, v2?.returning], ["1:0@8000", sid, true]);
  [again, a].forEach((x) => x.close());
  await sleep(100);
}

console.log("\n— a viewer back from a dropped connection is on their own stream again —");
{
  const [host, a] = await room("inst-back-blip", ["host", "a"]);
  await startPlayback(host);
  const own = await ownStream(a);
  a.close();
  await sleep(150);
  const back = new Client("u-a", "a");
  await back.connect("inst-back-blip");
  const v = back.last("state")?.variant;
  check("back in time, it lands on its own stream", [v?.variantKey, v?.hlsSessionId, v?.isOwner], ["2:0@8000", own, true]);
  check("with its own subtitle, and told it is its own", [v?.subtitleStreamId, v?.returning], [7, true]);
  [host, back].forEach((x) => x.close());
}

console.log("\n— not back in time, their stream goes as it always did —");
{
  const [host, a, b] = await room("inst-back-late", ["host", "a", "b"]);
  await startPlayback(host);
  await ownStream(a);
  a.close();
  await sleep(AWAY_MS + 300);
  b.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0, quality: 8000 });
  await sleep(60);
  check("anybody choosing the same tracks starts a stream of their own", [b.stream()?.session, b.stream()?.owner], [null, true]);
  const back = new Client("u-a", "a");
  await back.connect("inst-back-late");
  const v = back.last("state")?.variant;
  check("and the one back is on the host's, like anybody joining", [v?.variantKey, v?.returning], ["1:0", undefined]);
  [host, back, b].forEach((x) => x.close());
}

console.log("\n— a viewer following the host comes back to what the host is on by then —");
{
  const [host, a] = await room("inst-back-follow", ["host", "a"]);
  await startPlayback(host);
  a.close();
  await sleep(100);
  host.send({ type: "set-tracks", audioStreamId: 5, subtitleStreamId: 0 });
  await sleep(60);
  const back = new Client("u-a", "a");
  await back.connect("inst-back-follow");
  const v = back.last("state")?.variant;
  check("on the host's new stream", [v?.variantKey, v?.returning], ["5:0", undefined]);
  [host, back].forEach((x) => x.close());
}

console.log("\n— a message far bigger than any real one is refused —");
{
  const [host, a] = await room("inst-big", ["host", "a"]);
  await startPlayback(host);
  const closed = new Promise<number>((r) => a.ws.once("close", (code: number) => r(code)));
  // Up to 100 MB was taken in, a few of which at once could run the bot out
  // of memory and end every room.
  a.send({ type: "suggest", item: { ratingKey: "1", title: "x".repeat(2 * 1024 * 1024) } });
  check("the connection sending it is closed", await Promise.race([closed, sleep(2000).then(() => -1)]), 1009);
  const b = new Client("u-b", "b");
  await b.connect("inst-big");
  check("and the room goes on", b.last("state")?.ratingKey, "100");
  [host, b].forEach((x) => x.close());
}

console.log("\n— a host alone who closes the Activity and opens it again carries on —");
{
  // Discord gives the Activity a new instance once the last person in it has
  // closed it (run 29, A8): the room held for them is under the old one.
  const at = (channelId: string) => ({ hostUserId: "u-host", guildId: "g-close", channelId, createdAt: Date.now() });
  instanceHosts.set("inst-close-1", at("c-close"));
  instanceHosts.set("inst-close-2", at("c-close"));
  instanceHosts.set("inst-close-3", at("c-elsewhere"));
  const host = new Client("u-host", "host");
  await host.connect("inst-close-1");
  const sid = await startPlayback(host);
  host.send({ type: "heartbeat", position: 600, playing: true, waiting: false, transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  host.close();
  await sleep(100);
  // Registering the new instance deletes the old one's record first.
  instanceHosts.delete("inst-close-1");
  const back = new Client("u-host", "host");
  await back.connect("inst-close-2");
  const st = back.last("state");
  check("opened again in the same channel, it is on the same film and stream", [st?.ratingKey, st?.hlsSessionId], ["100", sid]);
  check("where it was", near(st?.position, 600, 1), "ok");
  check("driving it", st?.variant?.isOwner, true);
  await sleep(HOLD_MS + 200);
  check("and it isn't ended when the hold runs out", (await clockOf("inst-close-2")) > 0, true);
  back.close();
  await sleep(100);
  const elsewhere = new Client("u-host", "host");
  await elsewhere.connect("inst-close-3");
  check("opened in another channel, it starts afresh", elsewhere.last("state")?.ratingKey ?? null, null);
  elsewhere.close();
  await sleep(HOLD_MS + 200);
}

console.log("\n— a viewer who opens the Activity again after everybody left carries the room on —");
{
  // 18 November: the host out last, the room held for them; a viewer opened the
  // Activity again 20 s later, in a new instance, and the held room was ended
  // at the end of its hold — the film started over.
  const at = (hostUserId: string, channelId: string) => ({ hostUserId, guildId: "g-vback", channelId, createdAt: Date.now() });
  instanceHosts.set("inst-vback-1", at("u-host", "c-vback"));
  const host = new Client("u-host", "host");
  await host.connect("inst-vback-1");
  const a = new Client("u-a", "a");
  await a.connect("inst-vback-1");
  const sid = await startPlayback(host);
  host.send({ type: "heartbeat", position: 700, playing: true, waiting: false, transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  a.close();
  await sleep(100);
  host.close();
  await sleep(100);
  // Registering the new instance deletes the old one's record first.
  instanceHosts.delete("inst-vback-1");
  instanceHosts.set("inst-vback-2", at("u-a", "c-vback"));
  const back = new Client("u-a", "a");
  await back.connect("inst-vback-2");
  const st = back.last("state");
  check("the viewer opening it again in the same channel is on the same film and stream", [st?.ratingKey, st?.hlsSessionId], ["100", sid]);
  check("where it was left", near(st?.position ?? -1, 700, 1), "ok");
  check("as host, driving the stream", [back.last("participants")?.participants?.find((p: Msg) => p.userId === "u-a")?.isHost, st?.variant?.isOwner], [true, true]);
  back.send({ type: "heartbeat", position: 700, playing: true, waiting: false, transportRevision: back.last("transport-state")?.transportRevision });
  await sleep(1000);
  check("and running from there once their picture is ready", near(await clockOf("inst-vback-2"), 701, 0.6), "ok");
  await sleep(HOLD_MS + 200);
  check("and it isn't ended when the hold runs out", (await clockOf("inst-vback-2")) > 0, true);
  back.close();
  await sleep(100);
  // Somebody who was never in it, opening the Activity in that channel: a room of their own.
  instanceHosts.delete("inst-vback-2");
  instanceHosts.set("inst-vback-3", at("u-z", "c-vback"));
  const stranger = new Client("u-z", "z");
  await stranger.connect("inst-vback-3");
  check("somebody who wasn't in it starts afresh", stranger.last("state")?.ratingKey ?? null, null);
  stranger.close();
  await sleep(HOLD_MS + 200);
}

console.log("\n— a viewer back first to a held room takes it on at once —");
{
  // The same instance still open: the viewer back with nobody else there no
  // longer waits out the hold for the host.
  const [host, a] = await room("inst-vfirst", ["host", "a"]);
  const sid = await startPlayback(host);
  host.send({ type: "heartbeat", position: 300, playing: true, waiting: false, transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  a.close();
  await sleep(100);
  host.close();
  await sleep(100);
  const back = new Client("u-a", "a");
  await back.connect("inst-vfirst");
  const st = back.last("state");
  check("back first, on the same film and stream", [st?.ratingKey, st?.hlsSessionId], ["100", sid]);
  check("as host at once, driving it", [back.last("participants")?.participants?.find((p: Msg) => p.userId === "u-a")?.isHost, st?.variant?.isOwner], [true, true]);
  back.send({ type: "heartbeat", position: 300, playing: true, waiting: false, transportRevision: back.last("transport-state")?.transportRevision });
  await sleep(500);
  check("running before the hold would have run out", near(await clockOf("inst-vfirst"), 300.5, 0.4), "ok");
  const later = new Client("u-host", "host");
  await later.connect("inst-vfirst");
  check("the host back later joins it, not a second host", later.last("participants")?.participants?.filter((p: Msg) => p.isHost).map((p: Msg) => p.userId), ["u-a"]);
  [back, later].forEach((x) => x.close());
  await sleep(HOLD_MS + 200);
}

console.log("\n— a host's heartbeat that arrives late is counted on from when it was sent —");
{
  // 18 November: one 7 s in arriving took the room back 7.7 s; a viewer held
  // there for it, then jumped 7 s on again.
  const [host] = await room("inst-late", ["host"]);
  await startPlayback(host);
  const beat = (position: number, extra: Msg) => host.send({ type: "heartbeat", position, playing: true, waiting: false,
    transportRevision: host.last("transport-state")?.transportRevision, ...extra });
  beat(500, {});
  await sleep(60);
  beat(500, { sentAt: Date.now() - 4000 });
  await sleep(60);
  check("sent 4 s before it arrived, the room is where the host is now", near(await clockOf("inst-late"), 504.1, 0.3), "ok");
  beat(600, { sentAt: Date.now() - 200 });
  await sleep(60);
  check("on time, it is taken as it is", near(await clockOf("inst-late"), 600.1, 0.3), "ok");
  beat(700, { sentAt: Date.now() - 120_000 });
  await sleep(60);
  check("a stamp too far back isn't believed", near(await clockOf("inst-late"), 700.1, 0.3), "ok");
  beat(800, {});
  await sleep(60);
  check("without a stamp, as before", near(await clockOf("inst-late"), 800.1, 0.3), "ok");
  host.send({ type: "heartbeat", position: 900, playing: true, waiting: true, sentAt: Date.now() - 4000,
    transportRevision: host.last("transport-state")?.transportRevision });
  await sleep(60);
  check("a host whose picture isn't moving is where it says", near(await clockOf("inst-late"), 900, 0.3), "ok");
  host.close();
  await sleep(HOLD_MS + 200);
}

console.log("\n— a viewer's own stream, kept for them, still goes in time when the room moves —");
{
  // The viewer steps out (their stream kept for AWAY_HOLD_MS), then the host
  // closes the Activity and opens it again, and the room moves to the new
  // instance. The viewer's hold then ran out under the old instance's id, which
  // no longer named the room, and their stream was left running.
  const at = (channelId: string) => ({ hostUserId: "u-host", guildId: "g-carry", channelId, createdAt: Date.now() });
  instanceHosts.set("inst-carry-1", at("c-carry"));
  instanceHosts.set("inst-carry-2", at("c-carry"));
  const host = new Client("u-host", "host");
  await host.connect("inst-carry-1");
  const a = new Client("u-a", "a");
  await a.connect("inst-carry-1");
  await startPlayback(host);
  await ownStream(a);
  a.close();
  await sleep(100);
  host.close();
  await sleep(100);
  instanceHosts.delete("inst-carry-1");
  const back = new Client("u-host", "host");
  await back.connect("inst-carry-2");
  check("the room has moved", back.last("state")?.ratingKey, "100");
  await sleep(AWAY_MS + 300);
  const b = new Client("u-b", "b");
  await b.connect("inst-carry-2");
  b.send({ type: "set-tracks", audioStreamId: 2, subtitleStreamId: 0, quality: 8000 });
  await sleep(60);
  check("the viewer's stream went when their hold ran out", [b.stream()?.session, b.stream()?.owner], [null, true]);
  [back, b].forEach((x) => x.close());
  await sleep(HOLD_MS + 200);
}

console.log("\n— the host closes as a viewer is still coming in: the viewer is host —");
{
  // Run 29, B: nothing playing, the host the last one out, the room ended,
  // and the viewer came into a new one as its only person and not its host.
  const [host] = await room("inst-hostless", ["host"]);
  host.close();
  await sleep(100);
  const b = new Client("u-b", "b");
  await b.connect("inst-hostless");
  const roleOf = (c: Client, userId: string) =>
    ((c.last("participants") ?? c.last("state"))?.participants as Array<{ userId: string; isHost: boolean }> | undefined)
      ?.find((p) => p.userId === userId)?.isHost;
  check("the one who came in is host", roleOf(b, "u-b"), true);
  const back = new Client("u-host", "host");
  await back.connect("inst-hostless");
  await sleep(100);
  check("the host back within the grace is host again", roleOf(back, "u-host"), true);
  check("and the other is not", roleOf(b, "u-b"), false);
  back.close();
  await sleep(100);
  check("the host gone again, the one left is host", roleOf(b, "u-b"), true);
  b.close();
  await sleep(100);
}

console.log("\n— the host changes device: a co-host who stood in is co-host again —");
{
  // 11 December: the host moved to another device, the co-host stood in as
  // host for the seconds that took, and came out of it a plain viewer.
  const [host, co, v] = await room("inst-standin", ["host", "co", "v"]);
  await startPlayback(host);
  host.send({ type: "set-cohost", userId: "u-co", value: true });
  await sleep(80);
  const roleOf = (c: Client, userId: string) => {
    const p = ((c.last("participants") ?? c.last("state"))?.participants as Array<{ userId: string; isHost: boolean; isCoHost: boolean }> | undefined)
      ?.find((x) => x.userId === userId);
    return p ? (p.isHost ? "host" : p.isCoHost ? "co-host" : "viewer") : "gone";
  };
  check("the co-host is a co-host", roleOf(v, "u-co"), "co-host");
  host.close();
  await sleep(150);
  check("with the host gone, the co-host stands in as host", roleOf(v, "u-co"), "host");
  const back = new Client("u-host", "host");
  await back.connect("inst-standin");
  await sleep(150);
  check("the host back on another device is host again", roleOf(v, "u-host"), "host");
  check("the one who stood in is co-host again", roleOf(v, "u-co"), "co-host");
  check("…and told so on its own roster", roleOf(co, "u-co"), "co-host");
  check("the viewer is still a viewer", roleOf(co, "u-v"), "viewer");
  // A viewer who stands in goes back to being a viewer.
  back.send({ type: "set-cohost", userId: "u-co", value: false });
  await sleep(80);
  check("the co-host taken away", roleOf(v, "u-co"), "viewer");
  back.close();
  await sleep(150);
  const standIn = ["u-co", "u-v"].find((id) => roleOf(v, id) === "host" || roleOf(co, id) === "host");
  check("somebody stands in again", !!standIn, true);
  const again = new Client("u-host", "host");
  await again.connect("inst-standin");
  await sleep(150);
  check("the host is host again", roleOf(v, "u-host"), "host");
  check("a viewer who stood in is a viewer again", [roleOf(v, "u-co"), roleOf(co, "u-v")], ["viewer", "viewer"]);
  [again, co, v].forEach((x) => x.close());
  await sleep(150);
}

console.log("\n— a page is handed back the quality its account last had in that browser —");
{
  // Run 29, C again: casey on Firefox chose 8 Mbps, popped out, and the
  // page opened at Original, Firefox keeping nothing between pages.
  instanceHosts.set("inst-sitting", { hostUserId: "u-host", guildId: null, channelId: null, createdAt: Date.now() });
  const firefox = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:159.0) Gecko/20100101 Firefox/159.0";
  const sitting = { kbps: 8000, chosenFor: { ratingKey: "100", show: null }, at: Date.now(), under: 0 };
  const page = new Client("u-sit", "sit");
  await page.connect("inst-sitting", { device: firefox });
  check("nothing kept yet: none handed back", page.last("state")?.sitting, null);
  page.send({ type: "sitting", value: sitting });
  await sleep(40);
  page.close();
  await sleep(40);
  const popOut = new Client("u-sit", "sit");
  await popOut.connect("inst-sitting", { device: firefox });
  check("the next page in that browser is handed it back", popOut.last("state")?.sitting, sitting);
  const phone = new Client("u-sit", "sit");
  await phone.connect("inst-sitting", { device: "Mozilla/5.0 (Linux; Android 14) Discord" });
  check("but not a page in another browser", phone.last("state")?.sitting, null);
  const other = new Client("u-other", "other");
  await other.connect("inst-sitting", { device: firefox });
  check("nor another account in the same one", other.last("state")?.sitting, null);
  for (const c of [popOut, phone, other]) c.close();
  await sleep(40);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
closeWebSocketServer();
server.close();
process.exit(fail === 0 ? 0 : 1);
