/**
 * The ports the server had until 21 December, 3000 for the Activity and 3050
 * for the dashboard. The README's compose file mapped them ("3000:3000") and
 * never set PORT, so an update alone would have left every such server
 * listening where nothing was sent. The container's image therefore answers
 * on the old port as well while PORT (or ADMIN_PORT) isn't set. In a
 * container of its own that takes nothing from anybody; where the port is
 * taken, or the server runs outside the image, it is left alone.
 */
import type http from "node:http";
import net from "node:net";
import { logEvent } from "./logger.js";

export const FORMER_PORT = 3000;
export const FORMER_ADMIN_PORT = 3050;

/** Answer on `former` too, as `server`, unless the setting `name` says where to listen. */
export function answerOnFormerPort(server: http.Server, name: "PORT" | "ADMIN_PORT", former: number, taken: Array<string | undefined>, host?: string): net.Server | null {
  if (process.env.FORMER_PORTS !== "1" || process.env[name]?.trim() || taken.includes(String(former))) return null;
  // Its connections are the server's own from here on: requests, sockets, and what counts them.
  // As http.createServer opens its own: small answers go at once, and a
  // connection the other end has finished sending on is still answered.
  const also = net.createServer({ allowHalfOpen: true, noDelay: true }, (socket) => { server.emit("connection", socket); });
  also.on("error", () => { /* taken, or not allowed: the port it is given is the one that counts */ });
  also.listen(former, host, () => logEvent("Config", `also answering on port ${former}, the default before ${name} was changed`, { set: name }));
  server.on("close", () => also.close());
  also.unref();
  return also;
}
