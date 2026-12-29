import { useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "./api";
import { logEvent } from "./log";
import type { Health } from "./statsHealth";
import type { CoveredSpan } from "./subtitleCues";
import { coverageText } from "./subtitleStatus";

/**
 * "Cast in this scene": which actors are on screen, or of anime which
 * characters, as the server works it out from the title's previews and the
 * video itself (server services/cast). The
 * first time a title is played it is worked out while it plays, from where the
 * player is, so the player asks again and again and says which stretches are
 * known; after that it is all there at the first answer.
 */

// ─── The viewer's own setting ─────────────────────────────────────

export const CAST_KEY = "pdt:cast-in-scene";
/** Dispatched on the window when it changes: a player may be up, in its picture in picture. */
export const CAST_EVENT = "pdt:cast-in-scene-changed";

/** What the host has set for everybody in the room, and when by the server's clock; `at` 0 is not yet told to it. */
export interface RoomCast { on: boolean; at: number }
/**
 * `own`: chosen by this viewer for themselves, since the host last set it for
 * everybody (`room`); null while they haven't.
 */
interface Choice { own: boolean | null; room: RoomCast | null }
let choice: Choice | null = null;

/**
 * For those who asked for it, and only for as long as this session goes on:
 * the server has to read the film for it, which isn't worth it for somebody
 * who turned it on once and never looks (27 December). Kept under the id
 * Discord gives the activity, which is a new one once everybody has left, so
 * that it survives a pop-out or a reload and nothing else.
 */
let session: string | null = null;
function kept(): Choice | null {
  try {
    const { s, own = null, room = null } = JSON.parse(localStorage.getItem(CAST_KEY) ?? "{}") as Partial<Choice> & { s?: string };
    return s !== undefined && s === session ? { own, room } : null;
  } catch { return null; }
}
const chosen = (): Choice => (choice ??= kept() ?? { own: null, room: null });
function choose(next: Choice): void {
  choice = next;
  try {
    if (session && (next.own || next.room)) localStorage.setItem(CAST_KEY, JSON.stringify({ s: session, ...next }));
    else localStorage.removeItem(CAST_KEY);
  } catch {
    // No storage in this frame: kept until it is reloaded, above.
  }
  said();
}
export function castSession(id: string): void {
  if (session === id) return;
  session = id;
  choice = null;
  if (!kept()) try { localStorage.removeItem(CAST_KEY); } catch { /* nothing kept, then */ }
  said();
}
export function castShown(): boolean {
  const { own, room } = chosen();
  return own ?? room?.on ?? false;
}
/** The host sets it for everybody, and everybody else for themselves. */
export function setCastShown(on: boolean): void {
  const { room } = chosen();
  choose(tell ? { own: null, room: { on, at: 0 } } : { own: on, room });
  tell?.(on);
}

/** Says it to the room: only while this viewer is the host. */
let tell: ((on: boolean) => void) | null = null;
/** What the room last said; undefined until it has said anything. */
let heard: RoomCast | null | undefined;
/** A room that doesn't know what its host has set: the host was offline just then, or the server has started again since. */
function sayAgain(): void {
  const { room } = chosen();
  if (tell && room && heard !== undefined && (heard === null || room.at === 0)) tell(room.on);
}
export function castHost(say: ((on: boolean) => void) | null): void {
  const was = !!tell;
  tell = say;
  sayAgain();
  if (was !== !!tell) said();
}
/**
 * From the room: what its host has set. `joined` with everything else on
 * joining it, where what this viewer has chosen since still stands; or else
 * just now, which is for everybody (27 December).
 */
export function castFromRoom(room: RoomCast | null, joined: boolean): void {
  heard = room;
  const had = chosen();
  if (joined && (!room || (tell && had.room?.at === 0))) { sayAgain(); return; }
  if (room && room.at !== had.room?.at) choose({ own: null, room });
}

function said(): void {
  try { window.dispatchEvent(new Event(CAST_EVENT)); } catch { /* no window: a test */ }
}
function useSaid<T>(read: () => T): T {
  const [value, setValue] = useState(read);
  const now = useRef(read);
  now.current = read;
  useEffect(() => {
    const again = () => setValue(() => now.current());
    again();
    window.addEventListener(CAST_EVENT, again);
    return () => window.removeEventListener(CAST_EVENT, again);
  }, []);
  return value;
}
/** Whether what is chosen here is for everybody. */
export const useCastForAll = (): boolean => useSaid(() => !!tell);
/** It is on because the host turned it on. */
export const useCastFromHost = (): boolean => useSaid(() => { const { own, room } = chosen(); return !tell && own === null && !!room?.on; });
export const useCastShown = (): boolean => useSaid(castShown);

/** Whether the server has it on at all. */
const fetchCastOn = (): Promise<{ on: boolean }> => apiGet("/api/cast");
let offered = false;
/** Ask before anybody opens the settings, so that what is there is there at once. */
export function askCastOffered(): void {
  fetchCastOn().then((r) => { offered = r.on; }).catch(() => { /* asked again with the settings */ });
}
/** Whether to offer the setting: as last heard, and not before anything was. */
export function useCastOffered(): boolean {
  const [on, setOn] = useState(offered);
  useEffect(() => {
    let gone = false;
    fetchCastOn().then((r) => { offered = r.on; if (!gone) setOn(r.on); }).catch(() => { /* as it was */ });
    return () => { gone = true; };
  }, []);
  return on;
}

/** Somebody is on a title's page: the server reads what its cast look like, so that they are known from the start. */
export function prepareCast(ratingKey: string): void {
  if (castShown()) void apiPost(`/api/cast/${ratingKey}/prepare`, {}).catch(() => {});
}

// ─── What the server answers ──────────────────────────────────────

/** An actor and who they play; of anime a character, with who gives them their voice in Japanese and in English. */
export interface CastPerson { name: string; role: string | null; thumb: string | null; voices?: { ja: string | null; en: string | null } }
type Span = [from: number, to: number];
export interface CastData {
  people: CastPerson[];
  /** Of so many in the credits. */
  credited: number;
  /** Each person by their place in `people`, and when they are listed. */
  cast: Array<[person: number, spans: Span[]]>;
  /** Where it is known at all, and where from the film itself rather than its previews. */
  covered: Span[];
  film: Span[];
}
export type CastState = "starting" | "scanning" | "ready" | "unavailable";
export interface CastProgress {
  /** `share`: how much of the title has been gone through, 0 to 1. */
  pictures: number; share: number; ms: number; firstMs: number | null; completeMs: number | null; kept: boolean; source: "film" | "plex" | "ffmpeg" | null;
}
interface CastAnswer { on: boolean; state: CastState; why?: "animated" | "no-pictures" | "no-cast" | "failed"; sig: string; anime?: boolean; progress: CastProgress; data?: CastData }

/** What the player has of it, for the list and for Stats for nerds. */
export interface CastStatus {
  ratingKey: string;
  state: CastState;
  why: CastAnswer["why"] | null;
  /** Its characters are what is recognized, and not actors. */
  anime?: boolean;
  progress: CastProgress;
  data: CastData | null;
  /** Date.now() of the answer the progress is from. */
  at: number;
}

const within = (spans: readonly Span[], at: number) => spans.some(([from, to]) => at >= from && at < to);

export interface Scene {
  /** Is this moment one that has been looked at? */
  known: boolean;
  people: number[];
}
/** Who is listed at a moment of the film, in the order of the credits. */
export function sceneAt(data: CastData | null, at: number): Scene {
  if (!data) return { known: false, people: [] };
  return {
    known: within(data.covered, at),
    people: data.cast.filter(([, spans]) => within(spans, at)).map(([person]) => person),
  };
}

/** Until this much of the film ahead has been read, seconds, somebody taken off the list stays on it for a moment. */
const READ_AHEAD_S = 60;
const STAYS_MS = 4_000;
/** The film moved by this much more than the clock: somebody skipped, and whoever was there before isn't. */
const SKIPPED_S = 3;

/** The list as it was last drawn, and who was on it when. */
export interface Listed { known: boolean; people: CastPerson[] }
export interface ListKept { at: number; now: number; drawn: CastPerson[]; seen: Map<string, number> }
export const nothingKept = (): ListKept => ({ at: 0, now: 0, drawn: [], seen: new Map() });

/**
 * Who the list names. In the first seconds of a scan, and after a skip to
 * somewhere it hasn't been, the film is read barely ahead of the viewer: over
 * fifteen starts of four titles, five people were taken off, because nothing
 * was known of the seconds to come, and were back once it was. So there, and
 * only there, whoever goes stays a moment longer. With the scan ahead they go
 * with their scene (27 December).
 */
export function listedAt(status: CastStatus, at: number, now: number, kept: ListKept): Listed {
  const { data } = status;
  const scene = sceneAt(data, at);
  const here = scene.people.flatMap((i) => (data?.people[i] ? [data.people[i]!] : []));
  const moved = at - kept.at;
  if (moved < -SKIPPED_S || moved > (now - kept.now) / 1000 + SKIPPED_S) { kept.seen.clear(); kept.drawn = []; }
  for (const p of here) kept.seen.set(p.name, now);
  const read = (status.progress.source === "film" ? data?.film : data?.covered)?.find(([from, to]) => at >= from && at < to)?.[1] ?? at;
  const people = [...here];
  if (status.state === "scanning" && read - at < READ_AHEAD_S) {
    // In the order of the credits, where they are anywhere else in the film; or else where they were, after whoever was above them.
    const credits = new Map(data?.people.map((p, i) => [p.name, i]));
    let above = 0;
    for (const p of kept.drawn) {
      const place = people.findIndex((x) => x.name === p.name);
      if (place >= 0) { above = place + 1; continue; }
      if (now - (kept.seen.get(p.name) ?? -Infinity) > STAYS_MS) continue;
      const billed = credits.get(p.name);
      const next = billed === undefined ? above : people.findIndex((x) => (credits.get(x.name) ?? -1) > billed);
      above = next < 0 ? people.length : next;
      people.splice(above, 0, p);
      above += 1;
    }
  }
  Object.assign(kept, { at, now, drawn: people });
  return { known: scene.known, people };
}

/** A character's voice in the language that is playing, or in the other one where that isn't known; for anything but Japanese and English the original one. */
export const voiceOf = ({ voices }: CastPerson, language: string | null): string | null => (/^en/i.test(language ?? "") ? voices?.en ?? voices?.ja : voices?.ja ?? voices?.en) ?? null;

/** Somebody was recognized: until then, and where nobody ever is (a cartoon, no previews), the player has no icon for it. */
export const castFound = (status: CastStatus | null): status is CastStatus => !!status?.data?.cast.length;

/** How it stands with this title, for the player's settings: somebody who has just enabled it sees nothing change until the icon is there. */
export function castNow(status: CastStatus | null, left: boolean): string {
  if (left) return "Not enabled for this library";
  if (status?.data?.cast.length) return "Icon in the top right corner";
  if (status?.why === "animated") return "Available for anime, not for other animation";
  if (status?.why === "no-pictures") return "Plex has no preview thumbnails for this title";
  if (status?.why === "failed") return "This title could not be scanned";
  const who = status?.anime ? "characters" : "actors";
  return status?.state === "ready" || status?.state === "unavailable" ? `No ${who} recognized in this title` : `Identifying the ${who}…`;
}

// ─── Asking ───────────────────────────────────────────────────────

/** Between answers while it is being worked out: the first seconds, later, and with nobody looking (picture in picture). */
const ASK_FIRST_MS = 1_000;
const ASK_LATER_MS = 2_000;
const ASK_AWAY_MS = 5_000;
const FIRST_MS = 12_000;
/** Once all of it is in, or there is none: whether that has changed (turned off, put right by hand). */
const ASK_DONE_MS = 60_000;
const ASK_FAILED_MS = 6_000;

interface Asking {
  ratingKey: string;
  /** The file being played, once the player knows it. */
  partId: number | null;
  /** Not until the player knows which file that is, nor for somebody who turned it off. */
  enabled: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Where a skip under way is going. */
  headingToS: number | null;
  away: boolean;
  /** The episode after this one, looked at once this one is done with. */
  nextKey: string | null;
}

/** Null while there is nothing to show: turned off, by the owner or the viewer, or not asked yet. `left`: the owner has left this title's library out. */
export function useCastInScene({ ratingKey, partId, enabled, videoRef, headingToS, away, nextKey }: Asking): {
  status: CastStatus | null;
  statusRef: React.RefObject<CastStatus | null>;
  left: boolean;
} {
  const [status, setStatus] = useState<CastStatus | null>(null);
  const [left, setLeft] = useState(false);
  const statusRef = useRef<CastStatus | null>(null);
  const heading = useRef(headingToS);
  heading.current = headingToS;
  const awayRef = useRef(away);
  awayRef.current = away;
  const nextRef = useRef(nextKey);
  nextRef.current = nextKey;

  useEffect(() => {
    statusRef.current = null;
    setStatus(null);
    setLeft(false);
    if (!enabled) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sig = "";
    let aheadFor = "";
    const from = Date.now();
    const again = (ms: number) => { if (!over) timer = setTimeout(ask, ms); };
    const ask = async () => {
      const at = Math.max(0, heading.current ?? videoRef.current?.currentTime ?? 0);
      try {
        const q = new URLSearchParams({ at: at.toFixed(1), ...(partId !== null ? { part: String(partId) } : {}), ...(sig ? { since: sig } : {}) });
        const a = await apiGet<CastAnswer>(`/api/cast/${ratingKey}?${q}`);
        if (over) return;
        setLeft(!a.on);
        if (!a.on) {
          sig = "";
          if (statusRef.current) { statusRef.current = null; setStatus(null); }
          again(ASK_DONE_MS);
          return;
        }
        const was = statusRef.current;
        const now: CastStatus = { ratingKey, state: a.state, why: a.why ?? null, anime: !!a.anime, progress: a.progress, data: a.data ?? was?.data ?? null, at: Date.now() };
        statusRef.current = now;
        // The progress alone is for Stats for nerds, which reads it as it redraws.
        if (a.data || !was || was.state !== now.state) setStatus(now);
        sig = a.sig;
        if (was?.state !== now.state) logEvent("Cast", `cast in this scene: ${now.state}`, { ratingKey, ...(now.why ? { why: now.why } : {}), pictures: now.progress.pictures, listed: now.data?.cast.length ?? 0, ms: now.progress.ms, kept: now.progress.kept });
        const done = now.state === "ready" || now.state === "unavailable";
        if (done && nextRef.current && nextRef.current !== aheadFor) {
          aheadFor = nextRef.current;
          void apiGet(`/api/cast/${aheadFor}?ahead=1`).catch(() => {});
        }
        again(done ? ASK_DONE_MS : awayRef.current ? ASK_AWAY_MS : Date.now() - from < FIRST_MS ? ASK_FIRST_MS : ASK_LATER_MS);
      } catch {
        again(ASK_FAILED_MS);
      }
    };
    void ask();
    return () => { over = true; clearTimeout(timer); };
  }, [ratingKey, partId, enabled, videoRef]);

  return { status, statusRef, left };
}

// ─── Stats for nerds ──────────────────────────────────────────────

const seconds = (ms: number) => (ms < 120_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);
const SOURCES = { film: "Video file", plex: "Plex preview thumbnails", ffmpeg: "FFmpeg preview thumbnails" } as const;
const count = (n: number) => n.toLocaleString("en-US");
const STATES: Record<CastState, string> = { starting: "starting", scanning: "scanning", ready: "complete", unavailable: "not available" };
const WHY = { animated: "Animated title that is not anime", "no-pictures": "Plex has no preview thumbnails for this title", "no-cast": "Nobody recognized", failed: "Scan failed" } as const;

export function castSummary(status: CastStatus, atS: number): string {
  if (status.state === "unavailable") return "Not available";
  const { known, people } = sceneAt(status.data, atS);
  return `${known ? `${people.length || "None"} in this scene` : "Current scene pending"} · ${STATES[status.state]}`;
}

/** What the scan has been through: of the film itself, where that is what it reads. */
export const castCovered = (status: CastStatus): Span[] => (status.progress.source === "film" ? status.data?.film : status.data?.covered) ?? [];

/** Blue while it comes, green once all of it is in. */
export const castHealth = (status: CastStatus): Health => (status.why === "failed" ? "bad" : status.state === "unavailable" ? "none" : status.state === "ready" ? "ok" : "info");

export function castDetails(status: CastStatus, atS: number, runtimeS: number | null, now = Date.now()): Array<[string, string]> {
  const p = status.progress;
  if (status.state === "unavailable") return [["Reason", WHY[status.why ?? "failed"]]];
  const scene = sceneAt(status.data, atS);
  const rows: Array<[string, string]> = [];
  if (status.state === "ready") {
    rows.push(["Status", `${p.kept ? "Loaded from an earlier session" : "Complete"} · ${count(p.pictures)} frames${p.completeMs !== null ? ` · ${seconds(p.completeMs)}` : ""}`]);
  } else {
    rows.push(["Status", status.state === "starting" ? `Starting · ${seconds(p.ms + now - status.at)}` : `Scanning · ${Math.floor(p.share * 100)}% · ${count(p.pictures)} frames`]);
    rows.push(["Coverage", coverageText(castCovered(status) as CoveredSpan[], atS, runtimeS)]);
  }
  if (p.firstMs !== null) rows.push(["First names", seconds(p.firstMs)]);
  if (scene.known) rows.push(["This scene", `${scene.people.length} recognized`]);
  if (status.data) rows.push(["Recognized", `${status.data.cast.length} of ${status.data.credited} ${status.anime ? "characters" : "credited"}`]);
  if (p.source) rows.push(["Source", SOURCES[p.source]]);
  return rows;
}
