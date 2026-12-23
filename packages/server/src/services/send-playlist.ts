import { gzip } from "node:zlib";
import { promisify } from "node:util";
import type { Request, Response } from "express";

const gzipAsync = promisify(gzip);

/** Below this a playlist goes as it is: gzip saves less than it costs. */
const GZIP_FROM_BYTES = 1024;

/** A segment number to start from: a whole number from 1 to a billion, or null. */
export function sequenceOf(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 1e9 ? n : null;
}

/**
 * A playlist whose segments are numbered from `seq` on, for a stream that
 * carries on from another in a player that keeps the first's picture: a
 * player that loses the bot to a restart goes on into a new stream of the
 * same film without being rebuilt (the client's Player, carrying on). hls.js
 * knows a segment by its number, and one numbered as one of the old stream's
 * was taken for that one, already loaded, and never fetched. Numbered by the
 * server, every player of the stream counts its segments alike, whoever
 * joined it fresh: the players behind one Cloudflare location say how far
 * they have fetched by these numbers.
 *
 * A master's own streams carry it on in their URLs; a stream's playlist has
 * its EXT-X-MEDIA-SEQUENCE moved on by it.
 */
export function withSequence(playlist: string, seq: number): string {
  if (/#EXT-X-STREAM-INF/.test(playlist)) {
    return playlist
      .split("\n")
      .map((line) => {
        const uri = line.trim();
        if (!uri || uri.startsWith("#") || !uri.startsWith("/api/") || /[?&]seq=/.test(uri)) return line;
        return `${uri}${uri.includes("?") ? "&" : "?"}seq=${seq}`;
      })
      .join("\n");
  }
  if (/^#EXT-X-MEDIA-SEQUENCE:\d+/m.test(playlist)) {
    return playlist.replace(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m, (_, n: string) => `#EXT-X-MEDIA-SEQUENCE:${Number(n) + seq}`);
  }
  // None said is 0.
  return playlist.replace(/^#EXTM3U[^\n]*\n/, (head) => `${head}#EXT-X-MEDIA-SEQUENCE:${seq}\n`);
}

/**
 * A playlist with the token of whoever asked for it on each of its addresses,
 * for a player that can only say who it is there (Safari's own). Put on as it
 * is sent: the master is kept for everyone on a stream, and kept with its
 * starter's token it handed that to all of them, and one started without gave
 * such a player addresses it was refused at.
 */
export function withToken(playlist: string, token: string): string {
  // Wherever one stands: on a line of its own, or in a tag (EXT-X-MAP's init segment).
  return playlist.replace(/\/api\/plex\/hls\/seg(?:\.mp4)?\?([^\s"]+)/g, (uri, query: string) =>
    /(?:^|&)token=/.test(query) ? uri : `/api/plex/hls/seg?${query}&token=${encodeURIComponent(token)}`);
}

/**
 * Send an HLS playlist, gzipped for a player that takes it.
 *
 * A growing playlist lists every segment since the start or the last seek, each
 * with a long proxied URL: two hours into a re-encode cut every 3 s it is about
 * 2,400 entries and half a megabyte, and hls.js reloads it every 3 to 6 s for
 * as long as it grows — about 1 Mbps a viewer of nothing but playlist, which a
 * viewer far away pays for in the picture. Nothing compressed it: the app has
 * no compression middleware. The same lines over and over gzip some twenty
 * times smaller.
 */
export async function sendPlaylist(req: Request, res: Response, playlist: string | Buffer): Promise<void> {
  res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
  res.vary("Accept-Encoding");
  // Numbered on from another stream's segments — see withSequence: the
  // master's from what its route remembers for the session, a stream's own
  // from its URL, which that master put there.
  const seq = sequenceOf(res.locals?.pdtSeq ?? req.query.seq);
  const token = typeof req.query.token === "string" && req.query.token ? req.query.token : null;
  let text = playlist;
  if (seq) text = withSequence(text.toString(), seq);
  if (token) text = withToken(text.toString(), token);
  const body = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  if (body.length < GZIP_FROM_BYTES || !/\bgzip\b/i.test(String(req.headers["accept-encoding"] ?? ""))) {
    res.send(body);
    return;
  }
  const zipped = await gzipAsync(body, { level: 6 });
  if (res.headersSent || res.destroyed) return;
  res.setHeader("Content-Encoding", "gzip");
  res.send(zipped);
}
