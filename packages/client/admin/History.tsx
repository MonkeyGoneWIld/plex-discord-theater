import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api, type HistoryFilters } from "./api";
import { usePlaceNames } from "./names";
import type { Engagement, HealthPoint, PlayEvent, PlayStream, PlaySummary, PlayViewer, ProcessingStep, SubtitleUse } from "./types";
import { bytes, clock, dateTime, dayDate, dayTime, duration, seconds, short, shortTime, timeOfDay } from "./format";
import {
  BlockHead, BufferingCell, bufferingTone, DataCell, Downloads, eventText, eventTone, GROUP_LABELS, CacheGroups, CacheKpi, cacheOfPossible, cachePct, cacheShare, groupOf, PlaceName, SectionNav, useEvenColumns, useLoad, Where, Who,
  type EventGroup,
} from "./parts";
import { StreamCard } from "./streams";
import { KeyMoments, SessionTimeline, Watched } from "./timeline";
import { eventDetails, newestFirst, streamLabel, trackName, type EventContext } from "./events";
import { clientName, clientsOf, formatsText, rolesOf } from "./clients";
import { MiniChart } from "./lazy";
import { Icon } from "./icons";
import { Poster, titleLine, useTitles } from "./titles";
import { Avatar, pct, ShareList, SplitBar } from "./viz";
import { awayOf, loadTimes, pausesByPerson, pausesOf, type LoadStats } from "./session";
import { PROCESSING_HELP, processingName, stepDetail } from "./processing";
import { healthSummary, type HealthSummary } from "./lanes";
import { sessionLogsHref } from "./Logs";
import { chosenText, FilterChips, FilterRow, PickDates, PickMany, PickOne, PickRange, rangeText, type FilterOption, type RangeOf } from "./filters";

const PAGE = 50;

/**
 * The subtitles a viewer used, in the order first used: as recorded, with the
 * time watched with each, or, for a session from before that was recorded,
 * what their changes of subtitles name, without times.
 */
function subtitlesOf(v: PlayViewer, mine: PlayEvent[]): { used: Array<SubtitleUse & { known: boolean }>; recorded: boolean } {
  if (v.subtitles) return { used: v.subtitles.map((u) => ({ ...u, known: true })), recorded: true };
  const ids: number[] = [];
  for (const e of mine) {
    if (e.kind !== "subtitles") continue;
    for (const id of [Number(e.detail?.from) || 0, Number(e.detail?.to) || 0]) if (!ids.includes(id)) ids.push(id);
  }
  return { used: ids.map((id) => ({ id, watchedS: 0, known: false })), recorded: false };
}

/** Subtitle names, each once: "English (SRT), Off". */
const subtitleNames = (ids: number[], tracks: Record<string, string> | null) =>
  [...new Set(ids.map((id) => trackName({ tracks }, id, "Off")))].join(", ");

type Ending = { endedAt: number | null; endReason: string | null; endBy: string | null; endCause?: string | null };

/** How a session ended, in a few words. */
function endText(p: Ending): string {
  if (p.endedAt === null) return "In progress";
  const by = p.endBy ? ` by ${p.endBy}` : "";
  if (p.endReason === "stopped") {
    return p.endCause === "finished" ? "Finished" : p.endCause === "closed" ? `Player closed${by}` : `Stopped${by}`;
  }
  if (p.endReason === "another title") {
    return p.endCause === "next episode" ? `Next episode started${by}`
      : p.endCause === "previous episode" ? `Previous episode started${by}`
        : p.endCause === "co-host" ? "Title started at a co-host's request"
          : p.endCause === "queue" ? `Queued title started${by}`
            : p.endCause === "up next" || p.endCause === "end screen" ? `Next title started${by}`
              : `Another title started${by}`;
  }
  return p.endReason === "room closed" ? "All viewers left"
    : p.endReason === "server stopped" ? "Server shut down"
      : p.endReason === "server restarted" ? "Server restarted unexpectedly"
        : p.endReason ?? "Ended";
}

/**
 * How far a session got, in a word, and its badge's tone. The word goes by what
 * the session played of what was left of the title when it started (the
 * server's engagementOf), so two minutes from halfway through are not
 * "Engaged" for what earlier sessions watched.
 */
export const ENGAGEMENT: Record<Engagement, { label: string; tone: string; help: string }> = {
  watching: { label: "Watching", tone: "good", help: "Still playing" },
  watched: { label: "Watched", tone: "good", help: "Played 90% or more of what was left when it started, or 50% or more and got to the end" },
  engaged: { label: "Engaged", tone: "info", help: "Played 50% to 90% of what was left when it started" },
  sampled: { label: "Sampled", tone: "warn", help: "Played 20% to 50% of what was left when it started" },
  abandoned: { label: "Abandoned", tone: "muted", help: "Played under 20% of what was left when it started, or under a minute" },
};

/** The badge, its tooltip saying what this session played: "started at 50%, played 2:05, 3% of what was left". */
export function EngagementBadge({ e, play }: { e: Engagement | null | undefined;
  play?: { playedS: number; share?: number | null; startPosS: number | null; durationS?: number | null } }) {
  if (!e) return null;
  const { label, tone, help } = ENGAGEMENT[e];
  const from = play?.durationS && play.durationS > 0 ? Math.min(1, Math.max(0, (play.startPosS ?? 0) / play.durationS)) : null;
  const said = play && play.share != null && from !== null && e !== "watching"
    ? `${help}. This session: started at ${pct(from, 1)}%, played ${clock(play.playedS)}, ${pct(play.share, 1)}% of what was left.`
    : help;
  return <span className={`badge ${tone} engagement`} title={said}><span className={`dot ${tone}`} />{label}</span>;
}

/** How much of the title the session got through: a bar and its share, as Tracearr shows it. */
export function Progress({ progress }: { progress: number | null | undefined }) {
  if (progress === null || progress === undefined) return <span className="muted">—</span>;
  const shown = Math.round(progress * 100);
  return (
    <span className="progress" title={`${shown}% of the title`}>
      <span className="progress-track"><span className="progress-fill" style={{ width: `${Math.max(shown, 1)}%` }} /></span>
      <span className="progress-pct">{shown}%</span>
    </span>
  );
}

function EndBadge({ p }: { p: Ending }) {
  return p.endedAt === null
    ? <span className="badge good"><span className="dot good" />In progress</span>
    : <span className="badge muted">{endText(p)}</span>;
}

/** Every session, newest first; one opens to everything recorded about it. */
export function History({ id, onError }: { id: string | null; onError: (e: unknown) => void }) {
  if (id) return <PlayPage id={Number(id)} onError={onError} />;
  return <PlayList onError={onError} />;
}

/**
 * The history's filters: "" is none of it. All but the dates are kept as the
 * server takes them (recorder.ts HistoryQuery).
 */
const NO_FILTERS = {
  /** today, yesterday, 7, 30, 90 or 365 (days back), or between (from and to below). */
  when: "", from: "", to: "",
  guild: "", user: "", role: "", type: "", engagement: "", ended: "",
  length: "", duration: "", stream: "", resolution: "", range: "", subtitles: "",
  viewers: "", buffering: "", errors: "", data: "", bitrate: "", cache: "",
};
type Filters = typeof NO_FILTERS;

const DAY_MS = 86_400_000;

/** A yyyy-mm-dd from a date field as local midnight, or that of so many days after. */
function localDay(value: string, after = 0): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + after).getTime() : undefined;
}
/** The two days the right way round, whichever was typed where. */
const inOrder = (from: string, to: string): [string, string] => (from && to && from > to ? [to, from] : [from, to]);

/** The filters as the server takes them, the period worked out as they were chosen. */
function asQuery({ when, from, to, ...rest }: Filters): HistoryFilters {
  const out: HistoryFilters = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, v || undefined]));
  const day = (back: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime(); };
  if (when === "today") out.since = day(0);
  else if (when === "yesterday") [out.since, out.until] = [day(1), day(0)];
  else if (when === "between") {
    const [first, last] = inOrder(from, to);
    out.since = localDay(first);
    // To the next midnight: a day isn't always 24 hours.
    out.until = localDay(last, 1);
  } else if (when) out.since = Date.now() - Number(when) * DAY_MS;
  return out;
}

const WHEN: FilterOption[] = [
  { value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" }, { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }, { value: "365", label: "Last 12 months" },
];
/** A range of dates in a few words: "1 Dec to 15 Dec", "From 1 Dec", "Until 15 Dec". */
function whenText({ when, from, to }: Filters): string {
  if (when !== "between") return WHEN.find((o) => o.value === when)?.label ?? "";
  const [a, b] = inOrder(from, to).map((d) => localDay(d)).map((d) => (d === undefined ? null : dayDate(d)));
  return a && b ? (a === b ? a : `${a} to ${b}`) : a ? `From ${a}` : b ? `Until ${b}` : "";
}

const TYPES: FilterOption[] = [{ value: "movie", label: "Movies" }, { value: "episode", label: "Episodes" }];
const PROGRESS: FilterOption[] = [
  ...Object.entries(ENGAGEMENT).map(([value, e]) => ({ value, label: value === "watching" ? "Watching now" : e.label, tone: e.tone })),
  { value: "unknown", label: "Length unknown", tone: "hollow" },
];
/** In the words the list has for them (endText). */
const ENDED: FilterOption[] = [
  { value: "playing", label: "In progress" }, { value: "finished", label: "Finished" }, { value: "stopped", label: "Stopped or closed" },
  { value: "next", label: "Another title started" }, { value: "left", label: "All viewers left" }, { value: "server", label: "Server restarted" },
];
const STREAMS: FilterOption[] = [{ value: "direct", label: "Direct", tone: "good" }, { value: "transcode", label: "Transcoded", tone: "warn" }, { value: "none", label: "No stream", tone: "hollow" }];
const RESOLUTIONS: FilterOption[] = [
  { value: "4k", label: "4K" }, { value: "1440", label: "1440p" }, { value: "1080", label: "1080p" }, { value: "720", label: "720p" }, { value: "sd", label: "SD" },
];
const DYNAMIC: FilterOption[] = [{ value: "hdr", label: "HDR" }, { value: "sdr", label: "SDR" }];
const SUBTITLES: FilterOption[] = [{ value: "some", label: "Used" }, { value: "none", label: "Not used" }];
const ERRORS: FilterOption[] = [{ value: "some", label: "With errors", tone: "bad" }, { value: "none", label: "No errors", tone: "good" }];
const GB = 1024 ** 3;
const RANGES: Record<"length" | "duration" | "viewers" | "buffering" | "data" | "bitrate" | "cache", RangeOf> = {
  length: { unit: "minutes", scale: 60, presets: [
    { value: "-300", label: "Up to 5 minutes" }, { value: "300-1800", label: "5 to 30 minutes" }, { value: "1800-3600", label: "30 to 60 minutes" }, { value: "3600-", label: "1 hour or more" }] },
  duration: { unit: "minutes", scale: 60, presets: [
    { value: "-1800", label: "Up to 30 minutes" }, { value: "1800-3600", label: "30 to 60 minutes" }, { value: "3600-7200", label: "1 to 2 hours" }, { value: "7200-", label: "2 hours or more" }] },
  viewers: { unit: "viewers", presets: [{ value: "1-1", label: "1 viewer" }, { value: "2-2", label: "2 viewers" }, { value: "3-5", label: "3 to 5 viewers" }, { value: "6-", label: "6 or more" }] },
  buffering: { unit: "events", presets: [{ value: "-0", label: "None", tone: "good" }, { value: "1-5", label: "1 to 5 events", tone: "warn" }, { value: "6-", label: "6 or more", tone: "bad" }] },
  data: { unit: "GB", scale: GB, presets: [
    { value: `-${GB}`, label: "Up to 1 GB" }, { value: `${GB}-${5 * GB}`, label: "1 to 5 GB" }, { value: `${5 * GB}-${20 * GB}`, label: "5 to 20 GB" }, { value: `${20 * GB}-`, label: "20 GB or more" }] },
  bitrate: { unit: "Mbps", scale: 1000, presets: [
    { value: "-5000", label: "Up to 5 Mbps" }, { value: "5000-15000", label: "5 to 15 Mbps" }, { value: "15000-40000", label: "15 to 40 Mbps" }, { value: "40000-", label: "40 Mbps or more" }] },
  cache: { unit: "%", max: 100, presets: [
    { value: "90-", label: "90% or more", tone: "good" }, { value: "50-89", label: "50% to 89%", tone: "warn" }, { value: "-49", label: "Below 50%", tone: "bad" }] },
};
const NAMES: Partial<Record<keyof Filters, string>> = {
  when: "Date", guild: "Server", user: "User", type: "Title type", engagement: "Progress", ended: "Ended",
  length: "Time played", duration: "Title length", stream: "Stream", resolution: "Source resolution", range: "Source dynamic range", subtitles: "Subtitles",
  viewers: "Viewers", buffering: "Buffering", errors: "Playback errors", data: "Data received", bitrate: "Bitrate", cache: "Cache effectiveness",
};
/** Those of the lines that fold away. */
const MORE: Array<keyof Filters> = ["length", "duration", "stream", "resolution", "range", "subtitles", "viewers", "buffering", "errors", "data", "bitrate", "cache"];

/** The list as it was left, for coming back to it from one of its sessions. */
let left: { q: string; filters: Filters; pages: Array<number | undefined> } = { q: "", filters: NO_FILTERS, pages: [undefined] };
/** Whether every line of the filters shows, kept in this browser. */
const ALL_FILTERS = "theater-history-filters";

const sessions = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "session" : "sessions"}`;

function PlayList({ onError }: { onError: (e: unknown) => void }) {
  const [q, setQ] = useState(left.q);
  const [query, setQuery] = useState(left.q);
  const [filters, setFilters] = useState<Filters>(left.filters);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(ALL_FILTERS) === "1"; } catch { return false; } });
  // Pages before this one, by the id each started before: to come back.
  const [pages, setPages] = useState<Array<number | undefined>>(left.pages);
  useEffect(() => { left = { q: query, filters, pages }; }, [query, filters, pages]);
  const before = pages[pages.length - 1];
  const asked = useMemo(() => asQuery(filters), [filters]);
  // The search runs as it's typed, a moment after the last key.
  useEffect(() => {
    const text = q.trim();
    if (text === query) return;
    const t = setTimeout(() => { setQuery(text); setPages([undefined]); }, 300);
    return () => clearTimeout(t);
  }, [q, query]);
  const { data, busy } = useLoad(() => api.history({ q: query, before, limit: PAGE, ...asked }), [query, before, asked], onError);
  const names = usePlaceNames();
  const plays = data?.plays ?? [];
  const info = useTitles(plays.map((p) => p.ratingKey));
  const change = (some: Partial<Filters>) => { setFilters((f) => ({ ...f, ...some })); setPages([undefined]); };
  const set = (k: keyof Filters) => (v: string) => change({ [k]: v });
  const toggle = () => {
    try { if (open) localStorage.removeItem(ALL_FILTERS); else localStorage.setItem(ALL_FILTERS, "1"); } catch { /* for this visit */ }
    setOpen(!open);
  };
  // Pressed again before the page has come, the last row is still the same: that is one page on, not two.
  const next = (last: number) => setPages((p) => (p[p.length - 1] === last ? p : [...p, last]));
  // Kept from the last answer: the menus are not to empty while the next one is on its way.
  const known = useRef<{ servers: FilterOption[]; users: FilterOption[] }>({ servers: [], users: [] });
  if (data) known.current = {
    servers: [...data.servers.map((g) => ({ value: g.guildId, label: names.guild(g.guildId) ?? g.guildId, note: String(g.plays) })), { value: "personal", label: "Personal chats" }],
    users: data.users.map((u) => ({ value: u.userId, label: u.username ?? u.userId, note: String(u.plays) })),
  };
  const { servers, users } = known.current;
  const inWords: Record<string, (v: string) => string> = {
    when: () => whenText(filters), guild: (v) => chosenText(v, servers),
    user: (v) => `${chosenText(v, users)}${filters.role ? ` as ${filters.role === "host" ? "host" : "viewer"}` : ""}`,
    type: (v) => chosenText(v, TYPES), engagement: (v) => chosenText(v, PROGRESS), ended: (v) => chosenText(v, ENDED), stream: (v) => chosenText(v, STREAMS),
    resolution: (v) => chosenText(v, RESOLUTIONS), range: (v) => chosenText(v, DYNAMIC), subtitles: (v) => chosenText(v, SUBTITLES), errors: (v) => chosenText(v, ERRORS),
    ...Object.fromEntries(Object.entries(RANGES).map(([k, of]) => [k, (v: string) => rangeText(v, of)])),
  };
  const clear = (k: keyof Filters) => change(k === "when" ? { when: "", from: "", to: "" } : k === "user" ? { user: "", role: "" } : { [k]: "" });
  const chips = (Object.keys(NAMES) as Array<keyof Filters>).filter((k) => filters[k])
    .map((k) => ({ key: k, label: NAMES[k]!, text: inWords[k](filters[k]), onClear: () => clear(k) }));
  const active = chips.length;
  const folded = MORE.filter((k) => filters[k]).length;
  const total = data?.total ?? 0;
  // By what came with these rows: another page may be on its way, and sessions start in the meantime.
  const older = data?.older ?? 0;
  const first = total - older - plays.length + 1;
  return (
    <>
      <div className="page-head">
        <h1>History</h1>
      </div>
      <MiniChart kind="plays" onError={onError} />
      <section className="card">
        <div className="history-tools">
          <form className="history-search" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPages([undefined]); }}>
            <label className="search-field">
              <Icon name="search" size={16} />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search sessions"
                placeholder="Search by title, viewer, Discord user ID, server or channel" />
              {busy && data && <span className="search-busy" aria-hidden="true" />}
              {q && (
                <button type="button" className="search-clear" aria-label="Clear the search"
                  onClick={() => { setQ(""); setQuery(""); setPages([undefined]); }}>
                  <Icon name="close" size={14} />
                </button>
              )}
            </label>
            <button type="button" className={`ghost filters-toggle${open ? " on" : ""}`} aria-expanded={open} onClick={toggle}>
              <Icon name="filter" size={15} />
              <span className="on-wide">{open ? "Fewer filters" : "More filters"}</span><span className="on-phone">Filters</span>
              {!open && folded > 0 && <span className="filters-count on-wide">{folded}</span>}
              {active > 0 && <span className="filters-count on-phone">{active}</span>}
            </button>
            <Downloads kind="history" q={query} filters={asked} />
          </form>
          <div className={`filter-bar${open ? " open" : ""}`}>
            <FilterRow name="Session">
              <PickDates label="Date" any="Any date" value={filters.when} text={whenText(filters)} options={WHEN} from={filters.from} to={filters.to}
                onChange={(when) => change({ when, from: "", to: "" })} onDates={(from, to) => change({ when: from || to ? "between" : "", from, to })} />
              <PickMany label="Server" any="All servers" value={filters.guild} options={servers} onChange={set("guild")} />
              <PickMany label="User" any="All users" value={filters.user} options={users} onChange={(user) => change({ user, ...(user ? {} : { role: "" }) })}>
                <div className="filter-role" role="group" aria-label="Role of the selected users">
                  {[["", "Any role"], ["host", "Host"], ["viewer", "Viewer"]].map(([value, label]) => (
                    <button key={value} type="button" aria-pressed={filters.role === value} disabled={!filters.user} title={filters.user ? undefined : "Select a user first"}
                      onClick={() => change({ role: value })}>{label}</button>
                  ))}
                </div>
              </PickMany>
              <PickOne label="Title type" any="Any type" value={filters.type} options={TYPES} onChange={set("type")} />
              <PickMany label="Progress" any="Any progress" value={filters.engagement} options={PROGRESS} onChange={set("engagement")} />
              <PickMany label="Ended" any="Any reason" value={filters.ended} options={ENDED} onChange={set("ended")} />
            </FilterRow>
            <FilterRow name="Playback" more>
              <PickRange label="Time played" any="Any time" value={filters.length} of={RANGES.length} onChange={set("length")} />
              <PickRange label="Title length" any="Any length" value={filters.duration} of={RANGES.duration} onChange={set("duration")} />
              <PickMany label="Stream" any="Any stream" value={filters.stream} options={STREAMS} onChange={set("stream")} />
              <PickMany label="Source resolution" any="Any resolution" value={filters.resolution} options={RESOLUTIONS} onChange={set("resolution")} about="Of the original file, before any transcoding." />
              <PickOne label="Source range" any="HDR or SDR" value={filters.range} options={DYNAMIC} onChange={set("range")} about="Of the original file, before any transcoding." />
              <PickOne label="Subtitles" any="Any" value={filters.subtitles} options={SUBTITLES} onChange={set("subtitles")} about="Older sessions with nothing recorded are not included." />
            </FilterRow>
            <FilterRow name="Delivery" more>
              <PickRange label="Viewers" any="Any number" value={filters.viewers} of={RANGES.viewers} onChange={set("viewers")} />
              <PickRange label="Buffering" any="Any amount" value={filters.buffering} of={RANGES.buffering} onChange={set("buffering")} />
              <PickOne label="Playback errors" any="Any" value={filters.errors} options={ERRORS} onChange={set("errors")} />
              <PickRange label="Data received" any="Any amount" value={filters.data} of={RANGES.data} about="The total for all viewers." onChange={set("data")} />
              <PickRange label="Bitrate" any="Any bitrate" value={filters.bitrate} of={RANGES.bitrate} about="The highest of the session's streams." onChange={set("bitrate")} />
              <PickRange label="Cache effectiveness" any="Any" value={filters.cache} of={RANGES.cache} onChange={set("cache")}
                about="Sessions in which no viewers could share the cache have no figure, and are not included." />
            </FilterRow>
          </div>
        </div>
        {data && (
          <div className="history-count">
            <span role="status">{total === 0 ? "No sessions" : query || active ? `${sessions(total)} found` : sessions(total)}</span>
            <FilterChips chips={chips} onClearAll={() => change(NO_FILTERS)} />
          </div>
        )}
        {busy && !data ? <p className="empty">Loading…</p> : plays.length === 0 ? (
          <p className="empty">{query || active ? "No sessions match this search and these filters." : total > 0 ? "There are no more sessions." : "No sessions have been recorded yet."}</p>
        ) : (
          <ol className={`plays${busy ? " updating" : ""}`}>
            <PlaysHead />
            {plays.map((p) => <PlayRow key={p.id} p={p} sub={titleLine(info(p.ratingKey))} />)}
          </ol>
        )}
        <div className="pager">
          {total > PAGE && plays.length > 0 && <span className="muted small pager-where">{first} to {first + plays.length - 1} of {total.toLocaleString("en")}</span>}
          <button className="ghost" disabled={pages.length < 2} onClick={() => setPages(pages.slice(0, -1))}>Previous</button>
          <button className="ghost" disabled={older === 0} onClick={() => next(plays[plays.length - 1].id)}>Next</button>
        </div>
      </section>
    </>
  );
}

/** The columns' names, over the rows and on the same grid; the phone's card has none. */
function PlaysHead() {
  return (
    <li className="plays-head" aria-hidden="true">
      <span className="play-row">
        <span className="play-date">Started</span>
        <span className="head-title">Title</span>
        <span className="play-col viewers-col">Viewers</span>
        <span className="play-col played-col">Played</span>
        <span className="play-col progress-col">Progress</span>
        <span className="play-col stream-col">Stream</span>
        <span className="play-col data-col">Data</span>
        <span className="play-col health-col">Buffering</span>
        <span />
      </span>
    </li>
  );
}

function PlayRow({ p, sub }: { p: PlaySummary; sub: string | null }) {
  const stallTone = p.stalls === 0 ? "good" : p.stalls > 5 ? "bad" : "warn";
  const viewers = `${p.viewers} ${p.viewers === 1 ? "viewer" : "viewers"}`;
  const buffering = p.stalls === 0 ? "No buffering" : `${p.stalls} buffering ${p.stalls === 1 ? "event" : "events"}`;
  return (
    <li>
      <a className="play-row" href={`#history/${p.id}`}>
        <span className="play-date">
          <strong>{dayDate(p.startedAt)}</strong>
          <span className="play-label">{shortTime(p.startedAt)}</span>
        </span>
        <Poster ratingKey={p.ratingKey} title={p.title} size="sm" />
        <span className="play-main">
          <span className="play-title">{p.title ?? `Plex item ${p.ratingKey}`}</span>
          <span className="play-meta">
            <span>{dayDate(p.startedAt)}, {shortTime(p.startedAt)}</span>
            <span className="with-icon"><Icon name="users" size={13} />{viewers}</span>
            <span className="with-icon"><Icon name="clock" size={13} />{clock(p.playedS)}<span className="played-word">&nbsp;played</span></span>
          </span>
          <span className="play-sub wraps">
            {sub ? `${sub} · ` : ""}<span className="nowrap">Host: {p.hostName ?? p.hostUserId ?? "unknown"}</span>
          </span>
          <span className="play-sub"><Where guildId={p.guildId} channelId={p.channelId} /></span>
        </span>
        <span className="play-col viewers-col">
          <span className="avatars">
            {p.names.slice(0, 5).map((n) => <Avatar key={n} id={n} name={n} />)}
            {p.names.length > 5 && <span className="avatar more">+{p.names.length - 5}</span>}
          </span>
          <span className="play-label">{viewers}</span>
        </span>
        <span className="play-col played-col">
          <strong>{clock(p.playedS)}</strong>
          <span className="play-label">{p.durationS ? `of ${clock(p.durationS)}` : "Length unknown"}</span>
        </span>
        <span className="play-col progress-col">
          <Progress progress={p.progress} />
          {p.engagement ? <EngagementBadge e={p.engagement} play={p} /> : <span className="play-label">Length unknown</span>}
        </span>
        <span className="play-col stream-col">
          {p.streams === 0 ? <span className="badge muted">No stream</span>
            : p.reencoded > 0 ? <span className="badge warn">{p.reencoded === p.streams ? "Transcode" : `${p.reencoded} of ${p.streams} transcoded`}</span>
              : <span className="badge good">Direct play / stream</span>}
          <span className="play-label">{p.streams} {p.streams === 1 ? "stream" : "streams"}</span>
        </span>
        <span className="play-col data-col">
          <strong>{bytes(p.bytes)}</strong>
          <SplitBar server={p.botBytes} cache={p.cacheBytes} peers={p.p2pBytes} legend={false} />
          {cacheShare(p) !== null && (
            <span className="play-label" title={cacheOfPossible({ ...p, gotBytes: p.receivedBytes }) ?? undefined}>Cache {cachePct(cacheShare(p)!)} effective</span>
          )}
        </span>
        <span className="play-col health-col">
          <span className={`health ${stallTone}`}><span className={`dot ${stallTone}`} />{buffering}</span>
          <span className="play-label wraps">{endText(p)}</span>
        </span>
        <span className="play-foot">
          <Progress progress={p.progress} />
          <EngagementBadge e={p.engagement} play={p} />
        </span>
        <span className="chev"><Icon name="chevron" size={16} /></span>
      </a>
    </li>
  );
}

function PlayPage({ id, onError }: { id: number; onError: (e: unknown) => void }) {
  const { data, busy, reload } = useLoad(() => api.play(id), [id], onError);
  const info = useTitles([data?.play.ratingKey]);
  if (!data) return <p className="empty">{busy ? "Loading…" : "This session was not found."}</p>;
  const { play, viewers, streams, events } = data;
  const i = info(play.ratingKey);
  const nameOf = (userId: string | null) => viewers.find((v) => v.userId === userId)?.username ?? userId;
  const server = viewers.reduce((s, v) => s + v.botBytes, 0);
  const cache = viewers.reduce((s, v) => s + Math.min(v.edgeHitBytes, v.httpBytes), 0);
  // From other viewers: a play from before December 2026 only, when players still shared video.
  const peers = viewers.reduce((s, v) => s + (v.p2pBytes ?? 0), 0);
  const stalls = viewers.reduce((s, v) => s + v.stalls, 0);
  const stalledMs = viewers.reduce((s, v) => s + v.stalledMs, 0);
  const errors = viewers.reduce((s, v) => s + v.errors, 0);
  const health = bufferingTone({ stalls, stalledMs, errors });
  const transcoded = streams.filter((s) => s.decision === "transcode").length;
  // Tracks and streams by name in what the page says of them.
  const ctx: EventContext = { tracks: i?.tracks ?? null, streams };
  const pauses = pausesOf(events, play.endedAt ?? Date.now());
  return (
    <>
      <div className="crumbs"><a href="#history"><Icon name="back" size={14} /> History</a></div>
      <section className="card session">
        <div className="session-top">
          <Poster ratingKey={play.ratingKey} title={play.title} size="lg" />
          <div className="session-main">
            <div className="session-title">
              <div>
                <h3>{play.title ?? `Plex item ${play.ratingKey}`}</h3>
                {titleLine(i) && <div className="session-sub">{titleLine(i)}</div>}
              </div>
              <span className="badges">
                {play.engagement && play.engagement !== "watching" && <EngagementBadge e={play.engagement} play={{ ...play, durationS: play.durationS ?? i?.durationS ?? null }} />}
                <EndBadge p={play} />
              </span>
            </div>
            <div className="facts">
              <span className="fact"><Icon name="users" size={14} />Host <strong><Who id={play.hostUserId} name={play.hostName} /></strong></span>
              <span className="fact"><Icon name="clock" size={14} />{dayTime(play.startedAt)}{play.endedAt ? ` – ${new Date(play.endedAt).toDateString() === new Date(play.startedAt).toDateString() ? shortTime(play.endedAt) : dayTime(play.endedAt)}` : " – now"}</span>
              <span className="fact"><Icon name="places" size={14} />Server <strong><PlaceName kind="guild" id={play.guildId} /></strong></span>
              <span className="fact">Channel <strong><PlaceName kind="channel" id={play.channelId} /></strong></span>
              <span className="fact">Room <span className="mono">{short(play.roomId, 14)}</span></span>
              <span className="fact">Plex item <span className="mono">{play.ratingKey}</span></span>
              {sessionLogsHref(play.startedAt, play.endedAt).map((href, n, all) => (
                <a key={href} className="fact" href={href}>{all.length > 1 ? `Logs, ${n === 0 ? "first" : "second"} UTC day →` : "Logs for this session →"}</a>
              ))}
              {play.endedAt === null && <button className="link" onClick={reload}>Refresh</button>}
            </div>
            <div className="session-kpis">
              <div className="kpi"><span className="kpi-label">Time played</span><span className="kpi-value">{clock(play.playedS)}</span>
                <span className="kpi-sub">{clock(play.startPosS ?? 0)} → {clock(play.lastPosS ?? 0)}{i?.durationS ? ` of ${clock(i.durationS)}` : ""}</span>
                {play.progress != null && <Progress progress={play.progress} />}</div>
              <div className="kpi"><span className="kpi-label">Viewers</span><span className="kpi-value">{viewers.length}</span>
                <span className="kpi-sub">Peak of {play.peakViewers} at once</span></div>
              <div className="kpi"><span className="kpi-label">Streams</span><span className="kpi-value">{streams.length}</span>
                <span className="kpi-sub">{transcoded ? `${transcoded} transcoded` : "Direct play / stream"}</span></div>
              <div className="kpi"><span className="kpi-label">Data delivered</span><span className="kpi-value">{bytes(server + cache + peers)}</span>
                <SplitBar server={server} cache={cache} peers={peers} legend="compact" /></div>
              <CacheKpi use={data.cache} />
              <div className={`kpi ${health}`}><span className="kpi-label">Buffering</span>
                <span className="kpi-value">{stalls === 0 ? "None" : `${stalls} ${stalls === 1 ? "event" : "events"}`}</span>
                <span className="kpi-sub">{stalls ? `${duration(stalledMs)} in total` : "No interruptions"}{errors ? ` · ${errors} errors` : ""}</span></div>
              <div className="kpi"><span className="kpi-label">Pauses</span>
                <span className="kpi-value">{pauses.length === 0 ? "None" : pauses.length}</span>
                <span className="kpi-sub">{pauses.length ? `${duration(pauses.reduce((s, p) => s + p.ms, 0))} paused in total` : "Played without pausing"}</span></div>
            </div>
          </div>
        </div>

      </section>

      <SectionNav sections={[
        ["timeline", "Timeline"], ["viewers", "Viewers"], ["moments", "Key moments"], ["coverage", "Viewing coverage"],
        ["streams", "Streams"], ...(data.cache ? [["cache", "Discord cache"] as [string, string]] : []), ["processing", "Media processing"], ...((data.shares?.length ?? 0) > 0 ? [["sharing", "Sharing between viewers"] as [string, string]] : []),
        ["events", "Event log"],
      ]} />

      <section className="card" id="sec-timeline">
        <BlockHead title="Session timeline" />
        <SessionTimeline data={data} durationS={i?.durationS ?? null} ctx={ctx} />
      </section>

      <section className="card" id="sec-viewers">
        <BlockHead title={`Viewers (${viewers.length})`} />
        <SessionViewers viewers={viewers} events={events} lead={data.lead ?? []} streams={streams} ctx={ctx} end={play.endedAt ?? Date.now()}
          health={data.health ?? {}} />
      </section>

      <section className="card" id="sec-moments">
        <BlockHead title="Key moments" />
        <KeyMoments data={data} ctx={ctx} />
      </section>

      <section className="card" id="sec-coverage">
        <BlockHead title="Viewing coverage" />
        <Watched data={data} durationS={i?.durationS ?? null} />
      </section>

      {data.cache && (
        <section className="card" id="sec-cache">
          <BlockHead title="Discord cache, by viewers who share it" />
          <p className="muted">
            Viewers who share a cache need each part of a stream from the server only once, and the cache can serve the rest. With two
            viewers that is half of what they receive, with three it is two thirds. Who shares is measured from what the cache answers.
          </p>
          <CacheGroups use={data.cache} streamOf={(key) => streamLabel(ctx, key)} nameOf={(id) => nameOf(id) ?? id} />
        </section>
      )}

      <section className="card" id="sec-streams">
        <BlockHead title={`Streams (${streams.length})`} />
        {streams.length === 0 ? <p className="muted">No stream was started.</p>
          : streams.map((s, n) => (
            <StreamCard key={s.id} s={{
              n: n + 1, started: true, decision: s.decision, reason: s.reason, notes: s.notes, kbps: s.kbps, engine: s.engine,
              quality: s.quality, variantKey: s.variantKey, hlsSessionId: s.hlsSessionId, audioStreamId: s.audioStreamId,
              subtitleStreamId: s.subtitleStreamId, ownerName: nameOf(s.ownerUserId), ownerUserId: s.ownerUserId, offsetS: s.offsetS,
              startedAt: s.startedAt, endedAt: s.endedAt, peakViewers: s.peakViewers, tracks: i?.tracks ?? null,
            }} />
          ))}
      </section>

      <section className="card" id="sec-processing">
        <BlockHead title="Media processing" />
        <ProcessingTable steps={data.processing ?? []} streams={streams} />
      </section>

      {(data.shares?.length ?? 0) > 0 && (
        <section className="card" id="sec-sharing">
          <BlockHead title="Sharing between viewers" />
          <p className="muted small">Recorded before December 2026, when players still shared video with each other.</p>
          <ShareList shares={data.shares ?? []} nameOf={(id) => nameOf(id) ?? id} />
        </section>
      )}

      <Timeline events={events} ctx={ctx} />
    </>
  );
}

/** Links to each section of a session's page; the address keeps the session, so each scrolls rather than navigates. */
/** Each step of preparing the title and its streams, oldest first, with how long it took. */
function ProcessingTable({ steps, streams }: { steps: ProcessingStep[]; streams: PlayStream[] }) {
  if (steps.length === 0) {
    return <p className="muted">No processing steps were recorded for this session. Sessions recorded before this version have none.</p>;
  }
  const streamOf = (id: string | null) => {
    const n = id ? streams.findIndex((s) => s.hlsSessionId === id) : -1;
    return n >= 0 ? `Stream ${n + 1}` : "Title";
  };
  // From reading the file to the first stream's first segment: what the first viewer waited for.
  const first = streams[0]?.hlsSessionId ?? null;
  const startup = ["probe", "stream setup", "first segment"].map((k) => steps.find((s) => s.kind === k && s.ok && (k === "probe" || s.hlsSessionId === first)));
  const startupMs = startup.every(Boolean) ? startup.reduce((sum, s) => sum + s!.ms, 0) : null;
  const sorted = [...steps].sort((a, b) => a.at - b.at || a.id - b.id);
  return (
    <>
      {startupMs !== null && (
        <div className="tiles processing-tiles">
          <div className="kpi"><span className="kpi-label">Startup</span><span className="kpi-value">{duration(startupMs)}</span>
            <span className="kpi-sub">File analysis, stream setup and first segment</span></div>
          {startup.map((s) => (
            <div key={s!.id} className="kpi"><span className="kpi-label">{processingName(s!.kind)}</span><span className="kpi-value">{duration(s!.ms)}</span>
              <span className="kpi-sub">{PROCESSING_HELP[s!.kind]}</span></div>
          ))}
        </div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Time</th><th>Step</th><th>Applies to</th><th className="num">Duration</th><th>Result</th><th>Details</th></tr></thead>
          <tbody>
            {sorted.map((s) => (
              <tr key={s.id}>
                <td className="nowrap mono">{timeOfDay(s.at)}</td>
                <td className="nowrap">{processingName(s.kind, typeof s.detail?.encode === "boolean" ? s.detail.encode : null)}</td>
                <td className="nowrap">{streamOf(s.hlsSessionId)}</td>
                <td className="num nowrap">{duration(s.ms)}</td>
                <td>{s.ok ? <span className="badge good">Completed</span> : <span className="badge bad">Failed</span>}</td>
                <td className="small">{stepDetail(s) || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const ROLE: Record<string, string> = { host: "Host", "co-host": "Co-host", viewer: "Viewer" };

/**
 * A session's viewers as Activity shows them: who, on which client, on
 * which streams, what they watched, received and sent, and how it went; each
 * opens for the rest — their roles over it, the clients they moved between,
 * when, and what each played. `lead` is what each did in the room before the
 * session opened, where a host's joining is.
 */
function SessionViewers({ viewers, events, lead, streams: all, ctx, end, health }: {
  viewers: PlayViewer[]; events: PlayEvent[]; lead: PlayEvent[]; streams: PlayStream[]; ctx: EventContext; end: number;
  health: Record<string, HealthPoint[]>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const even = useEvenColumns();
  const whole = [...lead, ...events];
  const pausers = new Map(pausesByPerson(pausesOf(events, end)).map((p) => [p.userId ?? "", p]));
  // What each sent other viewers: a play from before December 2026 only.
  const shared = viewers.some((v) => (v.upBytes ?? 0) > 0);
  return (
    <div className="table-wrap">
      <table className="table viewers even" ref={even}>
        <thead>
          <tr>
            <th>Viewer</th><th>Streams</th><th>Subtitles</th><th>Watched</th><th>Data received</th>{shared && <th className="num">Sent to viewers</th>}<th>Buffering</th>
            <th>Pauses</th><th>Loading</th><th className="num">Away</th>
            <th aria-label="Details" />
          </tr>
        </thead>
        <tbody>
          {viewers.map((v) => {
            const mine = events.filter((e) => e.userId === v.userId);
            const clients = clientsOf(whole, v.userId, v.firstSeen, v.lastSeen);
            const roles = rolesOf(whole, v.userId, v.firstSeen, v.lastSeen);
            const loads = loadTimes(events, v.userId);
            const awayMs = awayOf(events, v.userId, v.lastSeen).reduce((s, a) => s + (a.to - a.from), 0);
            // The streams they moved onto; else their own, or the one everyone shared.
            const onto = mine.filter((e) => e.kind === "stream changed" && e.detail?.to).map((e) => e.detail?.to);
            const own = all.filter((s) => s.ownerUserId === v.userId).map((s) => s.variantKey);
            const keys = onto.length ? onto : own.length ? own : all.filter((s) => !s.ownerUserId).slice(0, 1).map((s) => s.variantKey);
            const streams = [...new Set(keys.map((k) => streamLabel(ctx, k)))];
            const shown = open === v.userId;
            const paused = pausers.get(v.userId);
            const subs = subtitlesOf(v, mine);
            const subChanges = mine.filter((e) => e.kind === "subtitles");
            return (
              <Fragment key={v.userId}>
                <tr className={`link-row${shown ? " open" : ""}`} onClick={() => setOpen(shown ? null : v.userId)}>
                  <td>
                    <span className="person">
                      <Avatar id={v.userId} name={v.username} size={28} />
                      <span>
                        <span onClick={(e) => e.stopPropagation()}><Who id={v.userId} name={v.username} /></span>
                        <span className={`role ${v.role ?? "viewer"}`}>{ROLE[v.role ?? "viewer"] ?? "Viewer"}</span>
                        {clients.length > 0 && <span className="viewer-client">{clientName(clients.at(-1)!.device)}
                          {clients.length > 1 ? ` (${clients.length} clients)` : ""}</span>}
                      </span>
                    </span>
                  </td>
                  <td className="nowrap">{streams.length ? streams.join(", ") : "—"}</td>
                  <td>{subs.used.length
                    ? subtitleNames(subs.used.map((u) => u.id), ctx.tracks ?? null)
                    : <span className="muted">{subs.recorded ? "—" : "Not recorded"}</span>}</td>
                  <td className="nowrap">{clock(v.watchedS)}</td>
                  <td><DataCell d={v} /></td>
                  {shared && <td className="num">{(v.upBytes ?? 0) > 0 ? bytes(v.upBytes ?? 0) : "—"}</td>}
                  <td><BufferingCell d={v} /></td>
                  <td className="nowrap">{paused ? <>{paused.count}<span className="muted"> · {duration(paused.totalMs)}</span></> : <span className="muted">None</span>}</td>
                  <td className="nowrap small">{loads.start || loads.seek ? <>
                    {loads.start && <span className="pause-at">Start {duration(loads.start.avgMs)}</span>}
                    {loads.seek && <span className="pause-at">Seeks {duration(loads.seek.avgMs)} avg · {loads.seek.count}×</span>}
                  </> : <span className="muted">—</span>}</td>
                  <td className="num nowrap">{awayMs > 0 ? duration(awayMs) : <span className="muted">—</span>}</td>
                  <td className="chev-cell"><span className={`chev${shown ? " open" : ""}`}><Icon name="chevron" size={16} /></span></td>
                </tr>
                {shown && (
                  <tr className="detail-row">
                    <td colSpan={shared ? 11 : 10}>
                      <div className="detail-groups quad">
                      <section className="detail-group">
                      <h5>User and client</h5>
                      <dl className="grid">
                        <dt>Discord user ID</dt><dd className="mono">{v.userId}</dd>
                        <dt>First seen</dt><dd>{dayTime(v.firstSeen)}</dd>
                        <dt>Last seen</dt><dd>{dayTime(v.lastSeen)}</dd>
                        {roles.length > 0 && <>
                          <dt>{roles.length > 1 ? "Roles" : "Role"}</dt>
                          <dd>{roles.length === 1 ? `${ROLE[roles[0].role]} throughout`
                            : roles.map((r, n) => (
                              <span key={n} className="client-span">{ROLE[r.role]}
                                <span className="muted"> · {timeOfDay(r.from)} – {timeOfDay(r.to)}</span></span>
                            ))}</dd>
                        </>}
                        <dt>{clients.length > 1 ? "Clients" : "Client"}</dt>
                        <dd>{clients.length === 0 ? "Not recorded"
                          : clients.map((c, n) => (
                            <span key={n} className="client-span">{clientName(c.device)}
                              {clients.length > 1 && <span className="muted"> · {timeOfDay(c.from)} – {timeOfDay(c.to)}</span>}
                              <span className="client-formats">Plays {c.caps ? formatsText(c.caps, c.av1Encode) : "formats not recorded"}</span></span>
                          ))}</dd>
                      </dl>
                      </section>
                      <section className="detail-group">
                      <h5>Playback</h5>
                      <dl className="grid">
                        <dt>Subtitles</dt>
                        <dd>{subs.used.length === 0 ? (subs.recorded ? "None used" : "Not recorded for this session")
                          : subs.used.map((u) => (
                            <span key={u.id} className="client-span">{trackName(ctx, u.id, "Off")}
                              {u.id > 0 && <span className="mono muted"> {u.id}</span>}
                              <span className="muted"> · {u.known ? `${clock(u.watchedS)} watched` : "time not recorded"}</span></span>
                          ))}</dd>
                        {subChanges.length > 0 && <>
                          <dt>Subtitle changes</dt>
                          <dd>{subChanges.map((e) => (
                            <span key={e.id} className="client-span">{trackName(ctx, e.detail?.from, "Off")} to {trackName(ctx, e.detail?.to, "Off")}
                              <span className="muted"> · {timeOfDay(e.at)}{e.posS !== null ? ` · at ${clock(e.posS)}` : ""}
                                {e.detail?.host ? ` · following ${String(e.detail.host)}` : ""}</span></span>
                          ))}</dd>
                        </>}
                        <dt>Loading at the start</dt><dd>{loadText(loads.start)}</dd>
                        <dt>Loading after seeks</dt><dd>{loadText(loads.seek)}</dd>
                        <dt>Away from Discord</dt><dd>{awayMs > 0 ? duration(awayMs) : "Never"}</dd>
                        <dt>Pauses</dt>
                        <dd>{!paused ? "None" : paused.pauses.map((x, n) => (
                          <span key={n} className="client-span">{timeOfDay(x.at)}{x.posS !== null ? <span className="muted"> · at {clock(x.posS)}</span> : null}
                            <span className="muted"> · {duration(x.ms)}{x.open ? " (until the end)" : ""}</span></span>
                        ))}</dd>
                      </dl>
                      </section>
                      <section className="detail-group">
                      <h5>Player health</h5>
                      <dl className="grid">
                        <PlayerHealth h={healthSummary(health[v.userId] ?? [])} />
                      </dl>
                      </section>
                      <section className="detail-group">
                      <h5>Data</h5>
                      <dl className="grid">
                        <dt>Received from the server</dt><dd>{bytes(v.botBytes)}</dd>
                        <dt>Received from Discord's cache</dt><dd>{bytes(Math.min(v.edgeHitBytes, v.httpBytes))}</dd>
                        {(v.p2pBytes ?? 0) > 0 && <><dt>Received from other viewers</dt><dd>{bytes(v.p2pBytes ?? 0)}</dd></>}
                        {(v.upBytes ?? 0) > 0 && <><dt>Sent to other viewers</dt><dd>{bytes(v.upBytes ?? 0)}</dd></>}
                      </dl>
                      </section>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** "3 times, 2.1 s on average, 4 s at most". */
function loadText(s: LoadStats | null): string {
  if (!s) return "None recorded";
  return s.count === 1 ? `Once, ${duration(s.avgMs)}` : `${s.count} times, ${duration(s.avgMs)} on average, ${duration(s.longestMs)} at most`;
}

/** A viewer's player over the session, from its samples every 10 seconds: sync, buffers, frames, rate, memory (and peers, in an old play). */
function PlayerHealth({ h }: { h: HealthSummary }) {
  if (h.samples === 0) return <><dt>Player health</dt><dd className="muted">Not recorded for this session</dd></>;
  const secs = (s: number) => duration(s * 1000);
  // Buffers in whole seconds, as the session timeline shows them.
  const range = (avg: number | null, low: number | null) => (avg === null || low === null ? "Not reported" : `${seconds(avg)} on average, ${seconds(low)} at lowest`);
  const frames = h.framesShown === null && h.framesDropped === null ? null : (h.framesShown ?? 0) + (h.framesDropped ?? 0);
  const rate = (x: number) => `${Number(x.toFixed(2))}×`;
  return (
    <>
      <dt>Sync offset</dt>
      <dd>{h.syncAvgS === null || h.syncMaxS === null ? "None: the session's position follows this player (host)"
        : `${h.syncAvgS.toFixed(2)} s on average, ${h.syncMaxS.toFixed(2)} s at most`}</dd>
      <dt>Buffer</dt><dd>{range(h.aheadAvgS, h.aheadMinS)}</dd>
      <dt>Media element buffer</dt><dd>{range(h.bufferAvgS, h.bufferMinS)}</dd>
      <dt>Frames dropped</dt>
      <dd>{frames === null ? "Not reported by this client"
        : `${(h.framesDropped ?? 0).toLocaleString("en")} of ${frames.toLocaleString("en")}${frames > 0 ? ` (${(((h.framesDropped ?? 0) / frames) * 100).toFixed(1)}%)` : ""}`}</dd>
      <dt>Playback rate</dt>
      <dd>{h.rateMin === null || h.rateMax === null ? "Not reported"
        : h.rateMin === 1 && h.rateMax === 1 ? "1× throughout" : `${rate(h.rateMin)} – ${rate(h.rateMax)} while correcting sync`}</dd>
      {(h.peersMax ?? 0) > 0 && <><dt>Peer connections</dt><dd>Up to {h.peersMax}</dd></>}
      <dt>Player memory</dt><dd>{h.memoryMaxMb === null ? "Not reported" : `${Math.round(h.memoryMaxMb)} MB at most (JavaScript heap)`}</dd>
    </>
  );
}

const ALL_GROUPS: EventGroup[] = ["playback", "people", "streams", "problems", "other"];

function Timeline({ events, ctx }: { events: PlayEvent[]; ctx: EventContext }) {
  const [shown, setShown] = useState<Set<EventGroup>>(() => new Set());
  const [open, setOpen] = useState<number | null>(null);
  const counts = new Map<EventGroup, number>();
  for (const e of events) counts.set(groupOf(e), (counts.get(groupOf(e)) ?? 0) + 1);
  const list = newestFirst(shown.size === 0 ? events : events.filter((e) => shown.has(groupOf(e))));
  const toggle = (g: EventGroup) => {
    const next = new Set(shown);
    if (next.has(g)) next.delete(g); else next.add(g);
    setShown(next);
  };
  return (
    <section className="card" id="sec-events">
      <BlockHead title={`Event log (${shown.size ? `${list.length} of ${events.length}` : events.length})`} />
      <div className="panel-head">
        <div className="chips" role="group" aria-label="Show only these event types">
          {ALL_GROUPS.filter((g) => counts.get(g)).map((g) => (
            <button key={g} className={`chip g-${g} ${shown.has(g) ? "on" : ""}`} aria-pressed={shown.has(g)} onClick={() => toggle(g)}>
              <span className={`marker g-${g}`} />{GROUP_LABELS[g]} <span className="muted">{counts.get(g)}</span>
            </button>
          ))}
          {shown.size > 0 && <button type="button" className="link" onClick={() => setShown(new Set())}>Show all</button>}
        </div>
      </div>
      {list.length === 0 ? <p className="empty">No events match the selected types.</p> : (
        <ol className="timeline">
          {list.map((e) => (
            <li key={e.id} className={`event ${eventTone(e)}`}>
              <button className="event-head" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
                <span className={`marker g-${groupOf(e)} ${eventTone(e)}`} />
                <span className="event-time mono">{timeOfDay(e.at)}</span>
                <span className="event-pos mono">{e.posS === null ? "" : clock(e.posS)}</span>
                <span className="event-text">{eventText(e, ctx)}</span>
              </button>
              {open === e.id && (
                <dl className="grid event-detail">
                  <dt>Type</dt><dd>{GROUP_LABELS[groupOf(e)]}</dd>
                  <dt>Time</dt><dd>{dateTime(e.at)}</dd>
                  <dt>Position</dt><dd>{e.posS === null ? "—" : clock(e.posS)}</dd>
                  {e.userId && <><dt>Viewer</dt><dd><Who id={e.userId} name={e.username} /></dd></>}
                  {eventDetails(e, ctx).map(([k, v]) => (
                    <span key={k} style={{ display: "contents" }}>
                      <dt>{k}</dt><dd>{v}</dd>
                    </span>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
