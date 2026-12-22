/**
 * The saved settings lost, and not yet confirmed by the owner: the pages and
 * the API are closed, and so is the room's own connection, which an activity
 * left open would otherwise carry on over (22 December).
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-lost-"));
fs.writeFileSync(path.join(dir, "settings.json"), "");
process.env.THUMB_CACHE_DIR = dir;
process.env.LOG_TO_FILE = "0";

const { saveSettings, settingsLost } = await import("../src/services/settings-store.js");
const { createSession } = await import("../src/middleware/auth.js");
const { attachWebSocketServer, closeWebSocketServer } = await import("../src/services/sync.js");
const { WebSocket } = await import("ws");

let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) console.log(`  ok   ${name}`);
  else { fail++; console.log(`  FAIL ${name}\n         expected ${JSON.stringify(expected)}\n         got      ${JSON.stringify(actual)}`); }
}
const server = http.createServer();
attachWebSocketServer(server);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws?token=${createSession("500000000000000001", [])}`;
const opens = () => new Promise<boolean>((done) => {
  const ws = new WebSocket(url);
  ws.once("open", () => { ws.close(); done(true); });
  ws.once("error", () => done(false));
});
check("the settings lost: no connection to a room", [settingsLost(), await opens()], [true, false]);
saveSettings({}, true);
check("  confirmed in the dashboard: as ever", [settingsLost(), await opens()], [false, true]);
closeWebSocketServer();
server.close();
console.log(fail ? `\n${fail} failed` : "\nall passed");
process.exit(fail ? 1 : 0);
