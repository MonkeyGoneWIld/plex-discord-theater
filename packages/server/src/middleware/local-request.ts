/**
 * Whether a request came from this machine itself, and not through something
 * on it.
 *
 * The socket's peer address is the kernel's answer, which no header changes
 * (`req.ip` follows X-Forwarded-For, which anybody can write). It isn't enough
 * alone: with the server run outside a container and nginx, Caddy or
 * cloudflared beside it, everybody's requests come from 127.0.0.1. Those say
 * so in a header, and one that does is never taken for local.
 */
import type { IncomingHttpHeaders } from "node:http";

const PASSED_ON = ["x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "forwarded", "via", "cf-connecting-ip", "cf-ray", "x-discord-proxy-payload"];

export function isLoopback(req: { socket: { remoteAddress?: string | null } }): boolean {
  const peer = req.socket.remoteAddress ?? "";
  return peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
}

export function fromThisMachine(req: { socket: { remoteAddress?: string | null }; headers: IncomingHttpHeaders }): boolean {
  return isLoopback(req) && !PASSED_ON.some((name) => req.headers[name] !== undefined);
}
