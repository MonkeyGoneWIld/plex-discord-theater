/**
 * Asking an away host for the role (services/hostRequests), through the sync
 * server: one request at a time, seen by everyone; a no shuts requests for a
 * while; no answer passes the role on; a host away has less time; the host it
 * was taken from can take it back; a new activity starts clean; and
 * HOST_REQUESTS=off turns it off.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import type { AddressInfo } from "node:net";

process.env.THUMB_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "host-requests-"));
process.env.PDT_HOST_REQUEST_WAIT_MS = "600";
process.env.PDT_HOST_REQUEST_AWAY_MS = "200";

const { attachWebSocketServer, closeWebSocketServer, adminRooms } = await import("../src/services/sync.js");
const { createSession } = await import("../src/middleware/auth.js");
const { instanceHosts } = await import("../src/routes/discord.js");
const { setAdminHooks } = await import("../src/services/admin-hooks.js");
type Said = import("../src/services/admin-hooks.js").HostRequestEvent;
// What the dashboard's history is told of each request that came to nothing of its own.
const said: Said[] = [];
setAdminHooks({ hostRequest: (e) => { said.push(e); } });
const saidIn = (roomId: string) => said.filter((e) => e.roomId === roomId)
  .map((e) => [e.outcome, e.username, e.hostName, e.away ?? false, e.why ?? null]);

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
    this.send({ type: "join", sessionToken: token, instanceId, userId: this.userId, username: this.name });
    await sleep(60);
  }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
  last(type: string): Msg | undefined {
    for (let i = this.seen.length - 1; i >= 0; i--) if (this.seen[i].type === type) return this.seen[i];
    return undefined;
  }
  /** This player's view: who asked, and why it can't ask (null: it may). */
  view() {
    const v = this.last("host-request");
    return v ? { asker: v.active?.requesterName ?? null, blocked: v.blocked?.why ?? null } : "none";
  }
  close() { this.ws.close(); }
}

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
const isHost = (c: Client) => c.last("participants")?.participants.find((p: Msg) => p.userId === c.userId)?.isHost === true;
/** How the room says its host or a co-host last changed, for the dashboard's history: how, who had it or gave it, who got it, away. */
const roleWhy = (id: string) => {
  const w = adminRooms().find((r) => r.id === id)?.roleWhy;
  return w ? [w.why, w.by, w.to, w.away === true] : null;
};

console.log("\n— one request at a time, and a no —");
{
  const [host, bea, cy] = await room("hr-1", ["host", "bea", "cy"]);
  check("anyone but the host may ask", [host.view(), bea.view(), cy.view()],
    [{ asker: null, blocked: "host" }, { asker: null, blocked: null }, { asker: null, blocked: null }]);
  bea.send({ type: "host-request" });
  await sleep(60);
  check("everyone sees who asked", [host.view(), bea.view(), cy.view()],
    [{ asker: "bea", blocked: "host" }, { asker: "bea", blocked: "asked" }, { asker: "bea", blocked: "asked" }]);
  const ends = cy.last("host-request")!.active.endsAt - cy.last("host-request")!.now;
  check("  and the time left", ends > 500 && ends <= 600, true);
  cy.send({ type: "host-request" });
  await sleep(60);
  check("a second asker waits for the first", cy.view(), { asker: "bea", blocked: "asked" });
  // What a page from before 11 November sent when the host touched anything.
  host.send({ type: "host-request-answer", accept: false, present: true });
  host.send({ type: "host-request-answer" });
  await sleep(60);
  check("the host using the activity answers nothing: only their own Decline does", [bea.view(), cy.view()],
    [{ asker: "bea", blocked: "asked" }, { asker: "bea", blocked: "asked" }]);
  host.send({ type: "host-request-answer", accept: false });
  await sleep(60);
  check("declined: the asker waits longest, everyone else too", [bea.view(), cy.view()],
    [{ asker: null, blocked: "you-declined" }, { asker: null, blocked: "declined" }]);
  const v = bea.last("host-request")!;
  check("  two hours for the asker", Math.round((v.blocked.until - v.now) / 60_000), 120);
  const w = cy.last("host-request")!;
  check("  fifteen minutes for the room", Math.round((w.blocked.until - w.now) / 60_000), 15);
  check("the history is told: asked, by whom of whom; declined; the second asker never asked", saidIn("hr-1"),
    [["asked", "bea", "host", false, null], ["declined", "bea", "host", false, null]]);
  check("  how long the host had to answer", said.find((e) => e.roomId === "hr-1")?.waitS, 1);
  await sleep(700);
  check("the host keeps the role", isHost(host), true);

  console.log("\n— a new activity starts clean —");
  const [host2, bea2] = await room("hr-2", ["host", "bea"]);
  check("the asker may ask there", bea2.view(), { asker: null, blocked: null });
  for (const c of [host, bea, cy, host2, bea2]) c.close();
  await sleep(60);
}

console.log("\n— no answer, an away host, and taking it back —");
{
  const [host, bea, cy] = await room("hr-3", ["host", "bea", "cy"]);
  host.send({ type: "activity-away", away: true });
  await sleep(30);
  bea.send({ type: "host-request" });
  await sleep(60);
  const v = bea.last("host-request")!;
  check("an away host has the short wait", v.active.endsAt - v.now <= 200, true);
  check("  the history is told the host was away when asked", saidIn("hr-3"), [["asked", "bea", "host", true, null]]);
  await sleep(300);
  check("no answer: the role passes to the asker", [isHost(bea), isHost(host)], [true, false]);
  check("  the history is told how: unanswered, the host away", roleWhy("hr-3"), ["request not answered", "host", "bea", true]);
  check("  who is told", bea.last("host-promoted") !== undefined, true);
  check("nobody may ask the new host straight away", cy.view(), { asker: null, blocked: "protected" });
  const h = host.last("host-request")!;
  check("the old host may take it back", h.reclaimUntil !== null && h.reclaimUntil > h.now, true);
  cy.send({ type: "host-reclaim" });
  await sleep(60);
  check("  nobody else", isHost(bea), true);
  host.send({ type: "host-reclaim" });
  await sleep(60);
  check("  and it is theirs again", [isHost(host), isHost(bea)], [true, false]);
  check("  the history is told: taken back, from whom", roleWhy("hr-3"), ["taken back", "bea", "host", false]);
  check("  once", host.last("host-request")!.reclaimUntil, null);
  for (const c of [host, bea, cy]) c.close();
  await sleep(60);
}

console.log("\n— a host who goes away mid-countdown, an asker who leaves —");
{
  const [host, bea, cy] = await room("hr-4", ["host", "bea", "cy"]);
  bea.send({ type: "host-request" });
  await sleep(60);
  host.send({ type: "activity-away", away: true });
  await sleep(60);
  const v = cy.last("host-request")!;
  check("the countdown drops to the short wait", v.active.endsAt - v.now <= 200, true);
  bea.close();
  await sleep(100);
  check("who asked left: the request ends", cy.view(), { asker: null, blocked: null });
  check("  the history is told it ended, and why", saidIn("hr-4"), [["asked", "bea", "host", false, null], ["ended", "bea", "host", false, "asker left"]]);
  await sleep(300);
  check("  and the host keeps the role", isHost(host), true);

  console.log("\n— the host there: accepted —");
  cy.send({ type: "host-request" });
  await sleep(60);
  host.send({ type: "host-request-answer", accept: true });
  await sleep(60);
  check("given: the asker is host", [isHost(cy), isHost(host)], [true, false]);
  check("  the history is told: accepted", roleWhy("hr-4"), ["request accepted", "host", "cy", false]);
  check("  and nobody may take it back", host.last("host-request")!.reclaimUntil, null);
  check("  accepted is the role change, not a request that came to nothing", saidIn("hr-4").length, 3);
  for (const c of [host, cy]) c.close();
  await sleep(60);
}

console.log("\n— handing over, co-hosts, and the host leaving, for the history —");
{
  // 18 November: the dashboard's history said who became host, never how.
  const [host, bea, cy] = await room("hr-6", ["host", "bea", "cy"]);
  check("before anyone changes anything, nothing to say", roleWhy("hr-6"), null);
  host.send({ type: "promote-host", userId: "u-bea" });
  await sleep(60);
  check("the host hands it over", [isHost(bea), roleWhy("hr-6")], [true, ["handed over", "host", "bea", false]]);
  bea.send({ type: "set-cohost", userId: "u-cy", value: true });
  await sleep(60);
  check("a co-host given, by whom", roleWhy("hr-6"), ["co-host given", "bea", "cy", false]);
  bea.send({ type: "set-cohost", userId: "u-cy", value: false });
  await sleep(60);
  check("  and taken away", roleWhy("hr-6"), ["co-host removed", "bea", "cy", false]);
  bea.send({ type: "set-cohost", userId: "u-cy", value: false });
  await sleep(60);
  check("  taking away what isn't there says nothing new", roleWhy("hr-6"), ["co-host removed", "bea", "cy", false]);
  bea.close();
  await sleep(150);
  const w = roleWhy("hr-6");
  check("the host leaves: who took over, and that they left", [w?.[0], w?.[1]], ["host left", "bea"]);
  for (const c of [host, cy]) c.close();
  await sleep(60);
}

console.log("\n— \"Cast in this scene\", which the host sets for everybody —");
{
  const [host, bea] = await room("cast-1", ["host", "bea"]);
  check("not set by the host yet", bea.last("state")!.cast, null);
  bea.send({ type: "cast", on: true });
  await sleep(60);
  check("only the host sets it for the room", [host.last("cast"), bea.last("cast")], [undefined, undefined]);
  host.send({ type: "cast", on: true });
  await sleep(60);
  check("everybody hears it", [host.last("cast")!.on, bea.last("cast")!.on], [true, true]);
  const late = new Client("u-dan", "dan");
  await late.connect("cast-1");
  check("and whoever comes later", [late.last("state")!.cast.on, late.last("state")!.cast.at === bea.last("cast")!.at], [true, true]);
  host.send({ type: "cast", on: false });
  host.send({ type: "cast", on: "yes" });
  await sleep(60);
  check("off again for everybody, each time a new one, and nothing that isn't yes or no", [late.last("cast")!.on, bea.last("cast")!.at > late.last("state")!.cast.at, bea.seen.filter((m) => m.type === "cast").length], [false, true, 2]);
  for (const c of [host, bea, late]) c.close();
  await sleep(60);
}

console.log("\n— HOST_REQUESTS=off —");
{
  process.env.HOST_REQUESTS = "off";
  const [host, bea] = await room("hr-5", ["host", "bea"]);
  bea.send({ type: "host-request" });
  await sleep(60);
  check("no requests", [bea.last("host-request")!.on, bea.view()], [false, { asker: null, blocked: "off" }]);
  check("  the host keeps the role", isHost(host), true);
  delete process.env.HOST_REQUESTS;
  for (const c of [host, bea]) c.close();
  await sleep(60);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
closeWebSocketServer();
server.close();
process.exit(fail === 0 ? 0 : 1);
