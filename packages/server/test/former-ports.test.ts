/**
 * A compose file from before 21 December maps 3000 and 3050 and sets neither
 * PORT nor ADMIN_PORT: the container answers there still, pages and sockets
 * both, and nowhere it wasn't asked to once a port is given.
 */
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { WebSocketServer, WebSocket } from "ws";

process.env.LOG_TO_FILE = "0";
const { answerOnFormerPort } = await import("../src/services/former-ports.js");
let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         got      ${a}`); }
}
const freePort = async () => {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
};
const get = (port: number) => fetch(`http://127.0.0.1:${port}/`).then((r) => r.text(), () => "no answer");
const socket = (port: number) => new Promise<string>((r) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.once("message", (d) => { r(String(d)); ws.close(); });
  ws.once("error", () => r("no answer"));
});

const server = http.createServer((_req, res) => { res.end("the activity"); });
new WebSocketServer({ server, path: "/ws" }).on("connection", (ws) => ws.send("the room"));
let connections = 0;
server.on("connection", () => connections++);
await new Promise<void>((r) => server.listen(0, r));
const now = (server.address() as AddressInfo).port;
const former = await freePort();

delete process.env.PORT;
check("outside the image: only its own port", answerOnFormerPort(server, "PORT", former, []), null);
process.env.FORMER_PORTS = "1";
process.env.PORT = "8080";
check("PORT given: only that one", answerOnFormerPort(server, "PORT", former, []), null);
delete process.env.PORT;
check("the other server's port: left to it", answerOnFormerPort(server, "PORT", former, [String(former)]), null);
const also = answerOnFormerPort(server, "PORT", former, [undefined])!;
await new Promise<void>((r) => also.once("listening", () => r()));
check("PORT not given: the page on both", [await get(now), await get(former)], ["the activity", "the activity"]);
check("  the room's socket too", [await socket(now), await socket(former)], ["the room", "the room"]);
check("  and its connections are counted with the server's own (upload, limits)", connections, 4);
const second = http.createServer();
const taken = answerOnFormerPort(second, "PORT", former, [])!;
await new Promise<void>((r) => taken.once("error", () => r()));
check("a port already taken is left alone", await get(former), "the activity");
also.close();
server.closeAllConnections();
await new Promise((r) => server.close(r));
check("closed with the server", await get(former), "no answer");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
