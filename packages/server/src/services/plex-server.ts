/**
 * Which Plex server is in the settings, by the identity it gives itself, for
 * telling a server moved to another address from another server altogether.
 *
 * The first changes nothing for anyone: the library is the same. The second
 * has other titles under the same numbers, so what was kept of the last one's
 * goes, and whoever is watching is told and returned to the library
 * (routes/plex.ts, sync.ts).
 */
import { onSettings } from "./live-settings.js";
import { plexFetch } from "./plex.js";

let known: string | null = null;
let asking = 0;
let again: ReturnType<typeof setTimeout> | null = null;
const listeners: Array<() => void> = [];
const AGAIN_MS = 30_000;

export function onOtherPlexServer(fn: () => void): void {
  listeners.push(fn);
}

/** The identity a Plex server answers with, or null when it doesn't. */
export async function identityOf(res: Promise<Response>): Promise<string | null> {
  try {
    const answer = await res;
    if (!answer.ok) {
      await answer.body?.cancel();
      return null;
    }
    const body = (await answer.json()) as { MediaContainer?: { machineIdentifier?: unknown } };
    const id = body.MediaContainer?.machineIdentifier;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/** The one last heard from. */
export function plexServerId(): string | null {
  return known;
}

/** Ask which it is, until it says: at the start, and after its address or token is changed. */
export async function lookAtPlexServer(): Promise<void> {
  const mine = ++asking;
  if (again) clearTimeout(again);
  again = null;
  if (!process.env.PLEX_URL || !process.env.PLEX_TOKEN) return;
  const id = await identityOf(plexFetch("/identity"));
  if (mine !== asking) return;
  if (!id) {
    again = setTimeout(() => void lookAtPlexServer(), AGAIN_MS);
    again.unref();
    return;
  }
  const was = known;
  known = id;
  if (!was || was === id) return;
  console.log("[Plex] the settings name another Plex server now: what was kept of the last one's library is cleared");
  for (const fn of listeners) {
    try {
      fn();
    } catch (err) {
      console.error("[Plex] couldn't clear up after the last Plex server:", err);
    }
  }
}

onSettings(["PLEX_URL", "PLEX_TOKEN"], () => void lookAtPlexServer());
