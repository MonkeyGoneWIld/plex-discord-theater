/**
 * Who a request counts against, for the rate limits: the person signed in, or
 * whom Discord's proxy signed for, and an address only for nobody known.
 *
 * Behind Discord every address is one of Cloudflare's (172.71.x, 162.158.x),
 * a few of them for everybody: on 23 December the test bot's 46 pages had come
 * from 16 addresses, 19 of them from one. Counted by it, strangers shared
 * twenty sign-ins and six hundred requests a quarter of an hour, and one
 * person browsing used up somebody else's.
 */
import type { Request, Response } from "express";
import { getSessionUserId } from "./auth.js";
import { payloadUserId, type ProxyPayload } from "./proxy-auth.js";

function tokenOf(req: Request): string | null {
  const said = req.headers.authorization;
  if (said?.startsWith("Bearer ")) return said.slice(7);
  return typeof req.query.token === "string" ? req.query.token : null;
}

export function knownPerson(req: Request, res: Response): string | null {
  const token = tokenOf(req);
  const signedIn = token ? getSessionUserId(token) : null;
  if (signedIn) return signedIn;
  const payload = res.locals.discordProxy as ProxyPayload | null | undefined;
  return payload ? payloadUserId(payload) : null;
}

export function perPerson(req: Request, res: Response): string {
  const person = knownPerson(req, res);
  return person ? `person:${person}` : `address:${req.ip ?? "?"}`;
}
