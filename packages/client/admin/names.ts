import { useEffect, useState } from "react";
import { api } from "./api";
import type { PlaceNames } from "./types";

/**
 * Discord servers' and channels' names, by id. Discord gives the bot only
 * ids; the names come from the people who open the Activity — a server's as
 * they sign in, a channel's from the Activity in it — and are kept with the
 * history.
 *
 * Asked for again every 15 seconds while a page shows them, and within 5 of
 * one being shown without a name. They used to be asked for only as a page
 * opened, so Activity, which stays open, showed a new channel's ID until
 * the page was left and opened again.
 */
let known: PlaceNames = { guilds: {}, channels: {}, channelTypes: {} };
let askedAt = 0;
let asking = false;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
const FRESH_MS = 15_000;
const UNKNOWN_MS = 5_000;

function ask(within = FRESH_MS): void {
  if (asking || Date.now() - askedAt < within) return;
  asking = true;
  askedAt = Date.now();
  api.names().then((n) => {
    known = n;
    for (const fn of listeners) fn();
  }).catch(() => {
    // Without the history recorded there are none; asked again shortly.
  }).finally(() => { asking = false; });
}

export interface Names {
  guild(id: string | null | undefined): string | null;
  /** Every server there is a name for. */
  guilds(): string[];
  channel(id: string | null | undefined): string | null;
  /** A channel's kind, as Discord marks it with an icon; null until an Activity in it has said. */
  channelKind(id: string | null | undefined): ChannelKind | null;
  /** Whether the bot was added to a server, now or at a time; null where that isn't known. */
  added(id: string | null | undefined, at?: number): boolean | null;
  /** Another number once it was added to a server, or removed from one. */
  installChanges(): number;
}

export type ChannelKind = "voice" | "stage" | "text" | "announcement" | "thread" | "forum";

/** Discord's channel types (ChannelTypes) to the icon it shows beside each. */
export function channelKindOf(type: number | undefined): ChannelKind | null {
  switch (type) {
    case 2: return "voice";
    case 13: return "stage";
    case 0: return "text";
    case 5: return "announcement";
    case 10: case 11: case 12: return "thread";
    case 15: case 16: return "forum";
    default: return null;
  }
}

export function usePlaceNames(): Names {
  const [, tick] = useState(0);
  useEffect(() => {
    const fn = () => tick((n) => n + 1);
    listeners.add(fn);
    ask();
    timer ??= setInterval(() => ask(), FRESH_MS);
    return () => {
      listeners.delete(fn);
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  const name = (list: Record<string, string>, id: string | null | undefined) => {
    if (!id) return null;
    const n = list[id];
    if (!n) ask(UNKNOWN_MS);
    return n ?? null;
  };
  return {
    guild: (id) => name(known.guilds, id),
    guilds: () => Object.keys(known.guilds),
    channel: (id) => name(known.channels, id),
    channelKind: (id) => (id ? channelKindOf(known.channelTypes?.[id]) : null),
    added: (id, at = Date.now()) => {
      const last = (id ? known.installs?.[id] ?? [] : []).filter(([from]) => from <= at).at(-1);
      return last ? last[1] === 1 : null;
    },
    installChanges: () => Object.values(known.installs ?? {}).reduce((n, changes) => n + changes.length, 0),
  };
}
