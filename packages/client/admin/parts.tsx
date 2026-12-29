import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { exportUrl, type HistoryFilters, type ListKind } from "./api";
import type { CacheUse, Notes, ViewerData } from "./types";
import { coloPlace } from "./colos";
import { bytes, clock, duration, rate, short } from "./format";
import { ChannelIcon, Icon } from "./icons";
import { usePlaceNames } from "./names";
import { SplitBar } from "./viz";

/** What each property a stream's playlist carries is called (routes/plex.ts, streamNotes). */
export const NOTE_LABELS: Record<string, string> = {
  engine: "Engine",
  encoder: "Encoder",
  fallback: "Plex fallback reason",
  video: "Video",
  reason: "Transcode reason",
  kbps: "Video bitrate (kbps)",
  quality: "Quality",
  allowed: "Bitrate limit (kbps)",
  videoFrom: "Source video",
  range: "Dynamic range",
  perScreen: "Per display",
  audio: "Audio",
  audioFrom: "Source audio",
  audioTo: "Audio output",
  audioKbps: "Audio bitrate (kbps)",
  audioReason: "Audio conversion reason",
};

export function NotesList({ notes }: { notes: Notes }) {
  if (Object.keys(notes).length === 0) return null;
  return (
    <>
      <h4>Stream properties</h4>
      <dl className="grid">
        {Object.entries(notes).map(([k, v]) => (
          <span key={k} style={{ display: "contents" }}>
            <dt>{NOTE_LABELS[k] ?? k}</dt>
            <dd>{String(v)}</dd>
          </span>
        ))}
      </dl>
    </>
  );
}

// ─── A stream, in the words Stats for nerds uses ─────────────────

export type Tone = "good" | "warn" | "bad" | "info" | "muted";

/** Direct play (nothing converted), Direct stream (audio converted) or Transcode (video converted). */
export function decisionOf(s: { decision: string | null; notes: Notes; started?: boolean }): { label: string; tone: Tone } {
  if (s.started === false) return { label: "Not started", tone: "muted" };
  if (s.decision === "transcode") return { label: "Transcode", tone: "warn" };
  if (s.decision === "copy") return s.notes.audio === "transcode" ? { label: "Direct stream", tone: "good" } : { label: "Direct play", tone: "good" };
  return { label: "Starting", tone: "muted" };
}

export function DecisionBadge({ s }: { s: { decision: string | null; notes: Notes; started?: boolean } }) {
  const d = decisionOf(s);
  return <span className={`badge ${d.tone}`}>{d.label}</span>;
}

/** Why a stream is the way it is, in one sentence. */
export function streamWhy(s: { decision: string | null; reason: string | null; notes: Notes; started?: boolean }): string {
  if (s.started === false) return "No viewer has started this stream.";
  if (s.decision === "transcode") return s.reason ? `Video is transcoded: ${reasonText(s.reason)}` : "Video is transcoded. No reason was reported.";
  if (s.decision === "copy") {
    return s.notes.audio === "transcode"
      ? `Video is sent unchanged. Audio is converted${s.notes.audioReason ? `: ${s.notes.audioReason}` : "."}`
      : "Video and audio are sent unchanged from the source file.";
  }
  return "Waiting for the stream's first playlist.";
}

/** A stream's video and audio, source to output. */
export function streamLines(s: { decision: string | null; notes: Notes; kbps?: number | null }): Array<[string, string]> {
  const n = s.notes;
  const out: Array<[string, string]> = [];
  const from = n.videoFrom ? String(n.videoFrom) : null;
  if (from || s.decision) {
    const to = s.decision === "transcode"
      ? [n.encoder ? String(n.encoder).toUpperCase() : "transcoded", n.kbps ? rate(Number(n.kbps)) : null].filter(Boolean).join(" · ")
      : s.decision === "copy" ? "unchanged" : null;
    out.push(["Video", [from, to].filter(Boolean).join(" → ") + (n.range ? ` · ${n.range}` : "")]);
  }
  if (n.audioFrom || n.audio) {
    const to = n.audio === "transcode" ? (n.audioTo ? String(n.audioTo) : "converted") : "unchanged";
    out.push(["Audio", [n.audioFrom ? String(n.audioFrom) : null, to].filter(Boolean).join(" → ")]);
  }
  return out;
}

// ─── A viewer's numbers ───────────────────────────────────────────

/** What a viewer received, and from where: the server, Discord's cache (and other viewers, in an old play). */
export function DataCell({ d, legend = false }: { d: ViewerData; legend?: boolean | "compact" }) {
  const total = d.httpBytes + (d.p2pBytes ?? 0);
  return (
    <div className="data-cell">
      <strong className="nowrap">{bytes(total)}</strong>
      <SplitBar server={d.botBytes} cache={Math.min(d.edgeHitBytes, d.httpBytes)} peers={d.p2pBytes} legend={legend} />
    </div>
  );
}

/** How a viewer's playback held up: green with no buffering, amber with some, red with a lot or with errors. */
export function bufferingTone(d: { stalls: number; stalledMs: number; errors: number }): Tone {
  if (d.errors > 0 || d.stalls > 5 || d.stalledMs > 30_000) return "bad";
  return d.stalls > 0 ? "warn" : "good";
}

export function BufferingCell({ d }: { d: ViewerData }) {
  const tone = bufferingTone(d);
  if (d.stalls === 0 && d.errors === 0) return <span className="health good"><span className="dot good" />None</span>;
  return (
    <span className={`health ${tone}`}>
      <span className={`dot ${tone}`} />
      <span>
        {d.stalls > 0 && <span className="nowrap">{d.stalls} {d.stalls === 1 ? "event" : "events"} · {duration(d.stalledMs)}</span>}
        {d.errors > 0 && <span className="small nowrap"> {d.stalls > 0 ? "· " : ""}{d.errors} player {d.errors === 1 ? "error" : "errors"}</span>}
      </span>
    </span>
  );
}

/** A person, by name, linking to their page. */
export function Who({ id, name }: { id: string | null; name?: string | null }) {
  if (!id) return <>{name ?? "—"}</>;
  return <a href={`#people/${id}`}>{name ?? id}</a>;
}

/**
 * A Discord server or channel by its name, its ID on hover; by ID where its
 * name isn't known yet — it is once somebody opens the Activity there.
 */
export function PlaceName({ kind, id }: { kind: "guild" | "channel"; id: string | null | undefined }) {
  const names = usePlaceNames();
  if (!id) return <span className="muted">{kind === "guild" ? "Direct message" : "—"}</span>;
  const name = kind === "guild" ? names.guild(id) : names.channel(id);
  const what = kind === "guild" ? "Discord server" : "Discord channel";
  // A channel with Discord's icon for its kind beside it: voice or text, as Discord shows it.
  const channelKind = kind === "channel" ? names.channelKind(id) : null;
  const icon = channelKind ? <ChannelIcon kind={channelKind} /> : null;
  return name
    ? <span className={`place-name${icon ? " with-icon" : ""}`} title={`${what} ID ${id}`}>{icon}{name}</span>
    : <span className={`mono${icon ? " with-icon" : ""}`} title={`${what} ID ${id}`}>{icon}{short(id, 10)}</span>;
}

/**
 * Whether the bot was added to a server, at the time of what is shown or now:
 * the activity can be used in one it was never added to, by somebody who has
 * the app on their own account. Nothing where it isn't known.
 */
export function BotAdded({ guildId, at }: { guildId: string | null | undefined; at?: number }) {
  const added = usePlaceNames().added(guildId, at);
  if (added === null) return null;
  const then = at === undefined ? "is" : "was";
  return added
    ? <span className="badge outline bot-added" title={`The bot ${then} added to this server${at === undefined ? "" : " at the time"}`}><Icon name="check" size={12} />Bot added</span>
    : <span className="badge outline bot-added not" title={`The bot ${then} not added to this server${at === undefined ? "" : " at the time"}. Members who have the app on their own Discord account can use it there.`}>Bot not added</span>;
}

/** Where a session or a launch was: "Movie Night · Film Club", by name where known; and with `at`, whether the bot was added there then. */
export function Where({ guildId, channelId, at }: { guildId: string | null; channelId: string | null; at?: number }) {
  if (!guildId && !channelId) return <span className="muted">Unknown</span>;
  return (
    <span className="where">
      <PlaceName kind="channel" id={channelId} /> · <PlaceName kind="guild" id={guildId} />{at !== undefined && <BotAdded guildId={guildId} at={at} />}
    </span>
  );
}

/** A list as a file: CSV for a spreadsheet, JSON for a script; the search's results, or everything. */
export function Downloads({ kind, q, filters }: { kind: ListKind; q?: string; filters?: HistoryFilters }) {
  const narrowed = Boolean(q) || Object.values(filters ?? {}).some((v) => v !== undefined && v !== "");
  return (
    <span className="downloads">
      <span className="muted small"><Icon name="download" size={14} /> {narrowed ? "Export results" : "Export"}</span>
      <a className="button ghost small" href={exportUrl(kind, "csv", q, filters)} download>CSV</a>
      <a className="button ghost small" href={exportUrl(kind, "json", q, filters)} download>JSON</a>
    </span>
  );
}

/** Load once, and again on `deps`; signed-out and other errors go to onError. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], onError: (e: unknown) => void) {
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(() => {
    setBusy(true);
    run().then(setData).catch(onError).finally(() => setBusy(false));
  }, [run, onError]);
  useEffect(() => { reload(); }, [reload]);
  return { data, busy, reload, setData };
}

// ─── A session's timeline, event by event: events.ts ─────────────

export { eventText, eventTone, GROUP_LABELS, groupOf, type EventContext, type EventGroup } from "./events";

/** A section's heading, with anything that acts on it beside it. */
export function BlockHead({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="block-head">
      <div className="block-title">
        <h4>{title}</h4>
      </div>
      {children}
    </div>
  );
}

/**
 * Links to a page's sections, in a bar that stays at the top while the page
 * scrolls. On a phone they are a menu: a row of them that scrolled sideways
 * went blank as the page moved (see styles.css, the bar at the top).
 */
export function SectionNav({ sections }: { sections: Array<[string, string]> }) {
  const go = (id: string) => document.getElementById(`sec-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <nav className="section-nav" aria-label="Sections">
      {sections.map(([id, label]) => <button key={id} type="button" className="link" onClick={() => go(id)}>{label}</button>)}
      <select aria-label="Go to a section" value="" onChange={(e) => go(e.target.value)}>
        <option value="" disabled>Go to a section</option>
        {sections.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </nav>
  );
}

/** A transcode reason as the server recorded it (services/ffmpeg/plan.ts), in the dashboard's terms; older sessions' reasons too. */
const REASON_WORDS: Array<[RegExp, string]> = [
  [/(\d+)-bit picture: transcoded at this viewer's request/, "$1-bit video: transcoded at the viewer's request"],
  [/(\d+)-bit picture: frames dropped on this player/, "$1-bit video: frames dropped by the client"],
  [/: not decoded by this player/, ": not supported by the client"],
  [/: not decoded by Discord's player/, ": not supported by Discord's player"],
  [/^Above 1080p: this player can't decode it smoothly$/, "Above 1080p: not decoded smoothly by the client"],
  [/ for a screen in SDR$/, " on an SDR display"],
  [/^video is (.+)$/, "Video codec $1 not supported"],
  [/^no video stream$/, "No video stream"],
  [/^picture size unknown$/, "Video resolution unknown"],
  [/^no audio track (\d+)$/, "Audio track $1 not found"],
  [/^Over the room's bandwidth: /, "Exceeds the session bandwidth limit: "],
];
export function reasonText(reason: string): string {
  let out = reason;
  for (const [re, to] of REASON_WORDS) out = out.replace(re, to);
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/** The least room after a column of an evenly spaced table, as the tables had before (10 px each side). */
const EVEN_MIN_PAD = 10;

/**
 * A table whose columns sit evenly apart: each as wide as what it holds, and
 * the room the page has left over shared out equally after every column but
 * the last. Spread by the browser, as a table filling its width is, that room
 * goes in proportion to what each column holds: Activity's Stream column, with
 * its badge, had twice the gap after it of the others (17 December). Narrower
 * than what it holds, the table is as before: its headings wrap, then it
 * scrolls.
 */
export function useEvenColumns() {
  const ref = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    const wrap = table?.parentElement;
    if (!table || !wrap) return;
    let frame = 0;
    const fit = () => {
      const gaps = (table.tHead?.rows[0]?.cells.length ?? 0) - 1;
      const room = wrap.clientWidth;
      if (gaps < 1 || room <= 0) return;
      const pad = parseFloat(table.style.getPropertyValue("--pad-r")) || EVEN_MIN_PAD;
      // As wide as what it holds, at the room it has after each column now.
      table.style.width = "max-content";
      const natural = table.getBoundingClientRect().width;
      table.style.width = "";
      // A pixel short of the page, so that rounding never wraps a heading.
      const next = Math.max(EVEN_MIN_PAD, Math.floor((pad + (room - 1 - natural) / gaps) * 10) / 10);
      if (Math.abs(next - pad) >= 0.5) table.style.setProperty("--pad-r", `${next}px`);
    };
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
    fit();
    const watch = new ResizeObserver(later);
    watch.observe(wrap);
    watch.observe(table);
    return () => { watch.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  return ref;
}

/** Of what Discord's cache could have answered, the share it did; null when nothing could have come from it. */
export function cacheShare(u: { cacheableBytes?: number | null; cachedBytes?: number | null } | null | undefined): number | null {
  return u && u.cacheableBytes && u.cacheableBytes > 0 ? Math.min(1, (u.cachedBytes ?? 0) / u.cacheableBytes) : null;
}

/** What Discord's cache did of what it could have, as a percentage: "82%". */
export const cachePct = (share: number) => `${Math.round(share * 100)}%`;
/** The two figures an effectiveness comes from, as shares of everything received: "46% of 50% possible". */
export function cacheOfPossible(u: { gotBytes?: number | null; cacheableBytes?: number | null; cachedBytes?: number | null }): string | null {
  return u.gotBytes && u.cacheableBytes ? `${cachePct((u.cachedBytes ?? 0) / u.gotBytes)} from the cache, ${cachePct(u.cacheableBytes / u.gotBytes)} possible` : null;
}

/**
 * How well Discord's cache served a session: of what it could have answered
 * viewers who share it, the share it did. Two who share everything have half
 * of what they receive from it, and that is 100%.
 */
export function CacheKpi({ use }: { use: CacheUse | null | undefined }) {
  const share = cacheShare(use);
  const viewers = new Set(use?.groups.flatMap((g) => g.viewers.map((v) => v.userId))).size;
  return (
    <div className="kpi" title="Viewers who share Discord's cache need each segment from the server only once. This is how much of the repeated traffic the cache served.">
      <span className="kpi-label">Cache effectiveness</span>
      <span className="kpi-value">{share === null ? "—" : cachePct(share)}</span>
      <span className="kpi-sub">
        {!use ? "Not recorded" : share !== null ? cacheOfPossible(use) : viewers < 2 ? "Only one viewer" : "No viewers share a cache"}
      </span>
    </div>
  );
}

/**
 * What stands beside whatever the pointer is over, or has been tapped or
 * tabbed to: any element with `data-tip`. One for the page, over everything,
 * so that a table that scrolls doesn't cut it off.
 */
export function Tips() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; under: boolean } | null>(null);
  useEffect(() => {
    let on: Element | null = null;
    const show = (e: Event) => {
      const of = e.target instanceof Element ? e.target.closest("[data-tip]") : null;
      if (of === on) return;
      on = of;
      const text = of?.getAttribute("data-tip");
      if (!of || !text) { setTip(null); return; }
      const at = of.getBoundingClientRect();
      const under = at.top < 48;
      // Whole on the screen: about as wide as its words are.
      const half = Math.min(160, text.length * 3.6 + 12) + 8;
      setTip({ text, x: Math.max(half, Math.min(at.left + at.width / 2, innerWidth - half)), y: under ? at.bottom + 8 : at.top - 8, under });
    };
    const hide = () => { on = null; setTip(null); };
    for (const type of ["pointerover", "focusin"]) document.addEventListener(type, show);
    for (const type of ["focusout", "hashchange", "blur"]) addEventListener(type, hide);
    addEventListener("scroll", hide, true);
    return () => {
      for (const type of ["pointerover", "focusin"]) document.removeEventListener(type, show);
      for (const type of ["focusout", "hashchange", "blur"]) removeEventListener(type, hide);
      removeEventListener("scroll", hide, true);
    };
  }, []);
  return tip && <div className={`hover-tip${tip.under ? " under" : ""}`} role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>;
}

/** A Cloudflare location by its code; where that is on hovering over it, or on tapping it. */
function Colo({ code }: { code: string }) {
  const place = coloPlace(code);
  return <span className="mono muted colo" tabIndex={0} aria-label={`${code}, ${place ?? "unknown location"}`} data-tip={place ?? "Unknown location"}>{code}</span>;
}

/**
 * Who shared Discord's cache on each stream, through which Cloudflare
 * locations, what they received, what the cache could have answered and what
 * it did.
 */
export function CacheGroups({ use, streamOf, nameOf }: {
  use: CacheUse;
  streamOf: (variantKey: string) => string;
  nameOf: (userId: string) => string;
}) {
  const even = useEvenColumns();
  return (
    <div className="table-wrap">
      <table className="table viewers even" ref={even}>
        <thead>
          <tr>
            <th>Viewers sharing a cache</th><th>Stream</th><th className="num">Received</th>
            <th className="num">From cache</th><th className="num">Possible</th><th className="num">Effectiveness</th>
          </tr>
        </thead>
        <tbody>
          {use.groups.map((g) => {
            const share = cacheShare(g);
            const of = (n: number) => <>{bytes(n)} <span className="muted">({cachePct(g.gotBytes > 0 ? n / g.gotBytes : 0)})</span></>;
            return (
              <tr key={`${g.variantKey} ${g.viewers.map((v) => v.userId).join()}`}>
                <td>
                  {g.viewers.map((v, i) => (
                    <span key={v.userId}>{i > 0 && ", "}{nameOf(v.userId)} {v.colos.map((c) => <Colo key={c} code={c} />)}</span>
                  ))}
                </td>
                <td className="nowrap">{streamOf(g.variantKey)}</td>
                <td className="num">{bytes(g.gotBytes)}</td>
                <td className="num">{of(g.hitBytes)}</td>
                <td className="num">{g.cacheableBytes > 0 ? of(g.cacheableBytes) : <span className="muted">None</span>}</td>
                <td className="num">{share === null ? <span className="muted">Not shared</span> : cachePct(share)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
