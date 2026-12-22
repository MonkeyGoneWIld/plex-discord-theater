/**
 * Plex API client. All requests are authenticated server-side.
 */
import { logEvent } from "./logger.js";
import { LruMap } from "./lru.js";

const PLEX_HEADERS = {
  Accept: "application/json",
  "X-Plex-Client-Identifier": "plex-discord-theater",
  "X-Plex-Product": "Plex Discord Theater",
  "X-Plex-Version": "1.0.0",
};

/** A Plex server, and the token it takes. */
interface Connection {
  base: string;
  token: string;
}
/** The one in the settings. */
const connection = (): Connection => ({ base: (process.env.PLEX_URL ?? "").replace(/\/$/, ""), token: process.env.PLEX_TOKEN ?? "" });

/**
 * The Plex each of its streams was started on. The address or the token can
 * be changed while people watch, and a stream is only known where it began:
 * its segments, its pings and its stop go there until it ends. Once that one
 * is gone, or takes the token no more, the stream is asked for at the new
 * one, which is the same server under another address more often than not.
 */
const startedOn = new LruMap<string, Connection & { slow: number }>(1_000);

/** Which of Plex's streams a request is about, if it is about one. */
function streamOf(path: string, params?: Record<string, string>): string | null {
  if (!path.includes("/transcode/universal/")) return null;
  return /\/session\/([^/?]+)\//.exec(path)?.[1] ?? params?.session ?? /[?&]session=([^&]+)/.exec(path)?.[1] ?? null;
}

function connectionFor(stream: string | null): Connection {
  const now = connection();
  if (!stream) return now;
  const begun = startedOn.get(stream);
  if (begun) return begun;
  startedOn.set(stream, { ...now, slow: 0 });
  return now;
}

function urlOn(on: Connection, path: string, params?: Record<string, string>, token?: string): string {
  // Use string concatenation to avoid URL constructor mishandling colon-containing Plex paths
  const url = new URL(`${on.base}${path.startsWith("/") ? "" : "/"}${path}`);
  url.searchParams.set("X-Plex-Token", token || on.token);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/**
 * @param token Overrides the server token. A few endpoints — notably
 *   /status/sessions/terminate — reject the server token with 403 and need the
 *   plex.tv *account* token instead.
 */
export function plexUrl(
  path: string,
  params?: Record<string, string>,
  token?: string,
): string {
  return urlOn(connectionFor(streamOf(path, params)), path, params, token);
}

/** fetch, from the Plex a stream began on, or from the one set now when that one no longer answers for it. */
async function fetchPlex(path: string, params: Record<string, string> | undefined, token: string | undefined, init: RequestInit): Promise<Response> {
  const stream = streamOf(path, params);
  const on = connectionFor(stream);
  const now = connection();
  const url = urlOn(on, path, params, token);
  if (!stream || (on.base === now.base && on.token === now.token)) return fetch(url, init);
  const begun = startedOn.get(stream);
  const move = (why: string) => {
    startedOn.set(stream, { ...now, slow: 0 });
    logEvent("Plex", "a stream goes on at the Plex address set now", { stream: stream.slice(0, 8), why });
  };
  try {
    const res = await fetch(url, init);
    if (begun) begun.slow = 0;
    if (res.status !== 401 && res.status !== 403) return res;
    res.body?.cancel().catch(() => {});
    move(`the one it began on answered ${res.status}`);
  } catch (err) {
    // No answer in time once is a busy Plex; twice in a row, one that has gone.
    if (init.signal?.aborted) {
      if (begun && ++begun.slow >= 2) move("the one it began on doesn't answer");
      throw err;
    }
    move("the one it began on can't be reached");
  }
  return fetch(urlOn(now, path, params, token), init);
}

const PLEX_TIMEOUT_MS = 15_000;

export async function plexFetch(
  path: string,
  params?: Record<string, string>,
  extraHeaders?: Record<string, string>,
  method?: string,
  /** See plexUrl — for endpoints the server token can't reach. */
  token?: string,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PLEX_TIMEOUT_MS);
  try {
    return await fetchPlex(path, params, token, {
      method,
      headers: extraHeaders ? { ...PLEX_HEADERS, ...extraHeaders } : PLEX_HEADERS,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What to log for a failed call to Plex: a timeout in a line, as Plex not
 * answering in time, rather than an abort's stack. 18 thumbnails at once on
 * 5 December were each an "[ERROR] … AbortError" for a busy Plex.
 */
export function plexFailure(err: unknown): string | unknown {
  return (err as { name?: string } | null)?.name === "AbortError"
    ? `Plex didn't answer within ${PLEX_TIMEOUT_MS / 1000} s`
    : err;
}

const PLEX_SEGMENT_TIMEOUT_MS = 8_000;

/**
 * A segment or playlist from Plex. The timer covers only Plex's answer, so a
 * proxied segment can stream for as long as its viewer takes; `signal`, when
 * given, also covers the body.
 */
export async function plexFetchSegment(
  path: string,
  params?: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PLEX_SEGMENT_TIMEOUT_MS);
  try {
    return await fetchPlex(path, params, undefined, {
      headers: PLEX_HEADERS,
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

const PLEX_SEGMENT_READ_MS = 30_000;
let segmentReadMs = PLEX_SEGMENT_READ_MS;
/** Tests only: a shorter deadline for segmentFromPlex; none given, the usual one. */
export function segmentReadMsForTests(ms = PLEX_SEGMENT_READ_MS): void {
  segmentReadMs = ms;
}

/**
 * A segment or playlist read whole, answer and body within 30 seconds; body is
 * null when Plex answers anything but 2xx. Throws when the read fails, times
 * out or `signal` aborts it.
 *
 * plexFetchSegment's own timer stops once Plex answers. A caller reading the
 * body into memory had no deadline after that: a body that stopped partway
 * held it until undici gave up, five minutes later.
 */
export async function segmentFromPlex(
  path: string,
  signal?: AbortSignal,
): Promise<{ status: number; body: Buffer | null }> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), segmentReadMs);
  try {
    const res = await plexFetchSegment(path, undefined,
      signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal);
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      return { status: res.status, body: null };
    }
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Race a body read against a deadline.
 *
 * plexFetch clears its abort timer as soon as the *headers* land, which is
 * deliberate — it also serves plexFetchSegment, where killing the timer is what
 * lets a body stream for as long as it needs. The cost is that reading a JSON
 * body had no deadline at all: a Plex that accepts the connection and then stops
 * sending left the request hanging forever, holding a socket and whichever
 * route awaited it. Callers see the same rejection they would from a timeout on
 * the request itself.
 */
async function withBodyTimeout<T>(work: Promise<T>, path: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Plex body read timed out after ${PLEX_TIMEOUT_MS}ms: ${path}`)),
          PLEX_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function plexJSON<T = unknown>(
  path: string,
  params?: Record<string, string>,
  /** See plexUrl — for endpoints the server token can't reach. */
  token?: string,
): Promise<T> {
  const res = await plexFetch(path, params, undefined, undefined, token);
  if (!res.ok) {
    // Include Plex's error body — its 403s carry a code/message (e.g. an XML
    // <Response code="1080" status="A valid server token is required."/>) that
    // distinguishes a permission problem from a degraded server-claim state.
    let detail = "";
    try {
      detail = (await withBodyTimeout(res.text(), path)).replace(/\s+/g, " ").trim().slice(0, 300);
    } catch { /* body unreadable — status alone */ }
    throw new Error(`Plex API error: ${res.status}${detail ? ` — ${detail}` : ""}`);
  }
  return withBodyTimeout(res.json() as Promise<T>, path);
}
