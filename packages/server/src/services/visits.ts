/**
 * Who opens the activity, and what comes of it, told to the dashboard
 * (admin/visits.ts keeps it, its Visits page shows it).
 *
 * The history has only who was in a room. Somebody who opened the activity
 * and watched nothing, or was turned away, or saw an error, was nowhere but in
 * the log, and somebody who opened the server's own address in a browser was a
 * line there with no more than a count (25 December).
 *
 * A page is given an id as it loads, which it sends with signing in and
 * joining, so that all of one opening is one visit. What it was told when it
 * wasn't let in is read off the answer itself, whichever part of the server
 * gave it. Nothing here decides anything: with the dashboard off it does
 * nothing at all, and what it notes never changes an answer.
 */
import crypto from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { requestUserId } from "../middleware/auth.js";
import { fromThisMachine } from "../middleware/local-request.js";
import { NOT_FOR_VIEWERS, payloadUserId, type ProxyPayload } from "../middleware/proxy-auth.js";
import { adminHooks, type VisitEvent, type VisitStep } from "./admin-hooks.js";

/** What a route knows of who it is answering, for the visit (noteVisitor). */
export type Visitor = Partial<Pick<VisitEvent, "userId" | "username" | "guildId" | "guildName" | "channelId" | "roomId">>;

const STEPS: Record<string, VisitStep> = { "/api/token": "sign-in", "/api/register": "join", "/api/access": "access" };
const MAX_MESSAGE = 300;

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const digits = (v: unknown): string | null => (typeof v === "string" && /^\d{5,25}$/.test(v) ? v : null);
const text = (v: unknown, max = MAX_MESSAGE): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/**
 * Whether a request came by way of Discord, as far as it says so itself:
 * Discord's proxy is a Cloudflare worker, which its requests name, and the
 * page they come from is at the application's discordsays.com address. Anybody
 * could write either, so this only ever decides how a visit is shown. With
 * Proxy Authentication, Discord's signature says it for certain.
 */
export function saysDiscord(headers: IncomingHttpHeaders): boolean {
  if (/discord/i.test(one(headers["cf-worker"]) ?? "")) return true;
  return [headers.origin, headers.referer].some((from) => {
    try { return /(^|\.)discordsays\.com$/i.test(new URL(from ?? "").hostname); } catch { return false; }
  });
}

/** Where a request that wasn't Discord's came from: a visitor's own address behind Cloudflare or another proxy. */
function origin(headers: IncomingHttpHeaders, ip: string | undefined): Pick<VisitEvent, "ip" | "country" | "agent"> {
  const country = one(headers["cf-ipcountry"]);
  return {
    ip: (one(headers["cf-connecting-ip"]) ?? ip ?? "").replace(/^::ffff:/, "").slice(0, 60) || null,
    // "XX" and "T1" are Cloudflare's for not known, and for Tor.
    country: country && /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : null,
    agent: text(headers["user-agent"], 200),
  };
}

/** What a route has found out of who is asking. */
export function noteVisitor(res: Response, about: Visitor): void {
  res.locals.visitor = { ...(res.locals.visitor as Visitor | undefined), ...about };
}

/** Page loads given an id: what they were, for what the page itself reports (visitReport). */
const pages = new Map<string, { at: number; reports: number; from: Pick<VisitEvent, "via" | "ip" | "country" | "agent"> }>();
const MAX_PAGES = 5_000;
const PAGE_MS = 24 * 3_600_000;
const MAX_REPORTS = 5;

/** The id of the page load a request belongs to, as the page says it: one this server gave out. */
const visitIdOf = (req: Request): string | null => (typeof req.query.visit === "string" && pages.has(req.query.visit) ? req.query.visit : null);

/**
 * First on the bot's port: it hears what everything after it answers. Asked of
 * every request, it looks at two headers and is done, but for the few that make
 * a visit: the page, signing in, joining, and anything that isn't Discord's.
 */
export function noteVisits(req: Request, res: Response, next: NextFunction): void {
  if (!adminHooks.on || req.path === "/api/visit" || fromThisMachine(req)) return next();
  const page = req.path === "/" && req.method === "GET";
  const step = page ? "page" : STEPS[req.path];
  const discord = saysDiscord(req.headers);
  if (!step && (discord || NOT_FOR_VIEWERS.some((re) => re.test(req.path)))) return next();

  if (page) res.locals.visitId = crypto.randomUUID();
  let said: { code: string | null; message: string | null } | null = null;
  const json = res.json.bind(res);
  res.json = (body?: unknown) => {
    if (res.statusCode >= 400) said ??= { code: text((body as { code?: unknown } | null)?.code, 60), message: text((body as { error?: unknown } | null)?.error) };
    return json(body);
  };
  const send = res.send.bind(res);
  res.send = (body?: unknown) => {
    if (res.statusCode >= 400 && typeof body === "string") said ??= { code: null, message: text(body) };
    return send(body);
  };
  res.on("finish", () => {
    const signed = (res.locals.discordProxy ?? res.locals.discordSaid) as ProxyPayload | null | undefined;
    const via = signed ? "signed" : discord ? "discord" : "direct";
    // Discord's after all, by its signature: only what makes a visit counts.
    if (!step && via !== "direct") return;
    const visitor = (res.locals.visitor ?? {}) as Visitor;
    const from = { via, ...origin(req.headers, req.ip) } as const;
    const id = (res.locals.visitId as string | undefined) ?? visitIdOf(req);
    if (page) {
      pages.set(id!, { at: Date.now(), reports: 0, from });
      for (const [k, p] of pages) {
        if (pages.size <= MAX_PAGES && Date.now() - p.at < PAGE_MS) break;
        pages.delete(k);
      }
    }
    // Signed, a server's id is Discord's word; none is a personal chat.
    const signedPlace = signed ? { guildId: digits(signed.guild_id), channelId: digits(signed.channel_id) } : null;
    const asked = page && !signed ? { guildId: digits(req.query.guild_id) ?? undefined, channelId: digits(req.query.channel_id) } : null;
    adminHooks.visit({
      at: Date.now(), step: step ?? "request", visitId: id, ...from,
      userId: visitor.userId ?? (signed ? payloadUserId(signed) : requestUserId(req)),
      username: visitor.username ?? null,
      guildId: visitor.guildId ?? signedPlace?.guildId ?? (visitor.guildId === null || signedPlace ? null : asked?.guildId),
      guildName: visitor.guildName ?? null,
      channelId: visitor.channelId ?? signedPlace?.channelId ?? asked?.channelId ?? null,
      roomId: visitor.roomId ?? null,
      status: res.statusCode, code: said?.code ?? (res.locals.refusedAs as string | undefined) ?? null, message: said?.message ?? null,
      path: req.path.slice(0, 100),
    });
  });
  next();
}

/** The page's address for its own id, put into it as it is sent: a meta tag, which the page's content policy has nothing against. */
export function withVisitId(html: string, res: Response): string {
  const id = res.locals.visitId as string | undefined;
  return id ? html.replace("</head>", `  <meta name="theater-visit" content="${id}">\n  </head>`) : html;
}

/**
 * POST /api/visit: what a page couldn't do that the server knows nothing of,
 * such as Discord refusing the sign-in, or not being in Discord at all. Before
 * the check for Discord's signature, since a page with no way in may have
 * none. Taken only from a page this server sent, and only a few times.
 */
export const visitReport: RequestHandler[] = [express.json({ limit: "2kb" }), (req, res) => {
  const { visit, message } = (req.body ?? {}) as { visit?: unknown; message?: unknown };
  const page = typeof visit === "string" ? pages.get(visit) : undefined;
  const words = text(message);
  if (page && words && page.reports < MAX_REPORTS) {
    page.reports++;
    adminHooks.visit({
      at: Date.now(), step: "problem", visitId: visit as string, ...page.from,
      userId: null, username: null, guildId: undefined, channelId: null, roomId: null,
      status: 0, code: null, message: words, path: null,
    });
  }
  res.status(204).end();
}];

/** A socket turned away that wasn't Discord's: it has no answer to read, only its end. */
export function noteSocket(req: IncomingMessage): void {
  if (!adminHooks.on || saysDiscord(req.headers) || fromThisMachine(req)) return;
  const forwarded = one(req.headers["x-forwarded-for"])?.split(",").pop()?.trim();
  adminHooks.visit({
    at: Date.now(), step: "request", visitId: null, via: "direct", ...origin(req.headers, forwarded || req.socket.remoteAddress),
    userId: null, username: null, guildId: undefined, channelId: null, roomId: null,
    status: 403, code: null, message: null, path: (req.url ?? "/").split("?")[0]!.slice(0, 100),
  });
}
