import { useEffect, useMemo, useRef, useState } from "react";
import { api, type HistoryFilters } from "./api";
import type { Visit, VisitResult } from "./types";
import { dayDate, dayTime, hoursMinutes, shortTime } from "./format";
import { BotAdded, Downloads, PlaceName, useLoad } from "./parts";
import { UserAccess, useAccess, type AccessState } from "./access";
import { ABOUT_ADDED, ADDED, chosenText, FilterChips, FilterRow, PickDates, PickMany, type FilterOption } from "./filters";
import { ANY_DATE, periodQuery, periodText, WHEN } from "./period";
import { usePlaceNames } from "./names";
import { clientName } from "./clients";
import { Icon } from "./icons";
import { Avatar } from "./viz";

const PAGE = 50;
/** The list is asked for again this often while its first page is open: somebody may be coming in. */
const AGAIN_MS = 10_000;
/** A page this old that hasn't signed in isn't on its way any more. */
const OPENING_MS = 60_000;

/** What came of a visit, as its badge has it. */
const RESULTS: Record<VisitResult, { label: string; tone: string; help: string }> = {
  watched: { label: "Watched", tone: "good", help: "Let in, and watched something" },
  idle: { label: "Did not watch", tone: "info", help: "Let in, and left without watching anything" },
  refused: { label: "Refused", tone: "bad", help: "Turned away by your access settings, or because Discord could not confirm them" },
  failed: { label: "Error", tone: "warn", help: "Something went wrong before they were in" },
  unfinished: { label: "Not completed", tone: "muted", help: "Opened the activity, and left before they were signed in" },
  outside: { label: "Outside Discord", tone: "muted", help: "Requested this server's address without coming through Discord" },
};
const IN_DISCORD = ["watched", "idle", "refused", "failed", "unfinished"] as const;
/** Which are shown: everybody who came through Discord, one kind of them, or whoever didn't. */
type View = "discord" | VisitResult;

/** An address on the owner's own network, or this machine's. */
const LOCAL = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd]|fe80:)/i;
const countries = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
function countryName(code: string): string {
  try { return countries?.of(code) ?? code; } catch { return code; }
}
/** The program that asked, where it isn't a browser: "curl/8.17.0". */
const agentName = (agent: string | null) => {
  const name = clientName(agent);
  return agent && name.startsWith("Unknown client") ? agent.split(" ")[0].slice(0, 40) : name;
};

function UserCell({ v }: { v: Visit }) {
  if (!v.userId) return <span className="muted">{v.result === "outside" ? "Not signed in" : "Not signed in yet"}</span>;
  const name = v.username ?? "Unknown user";
  return (
    <span className="visit-user">
      <Avatar id={v.userId} name={v.username} size={26} />
      <span>
        {v.known ? <a href={`#people/${v.userId}`}><strong>{name}</strong></a> : <strong>{name}</strong>}
        <span className="mono muted small" title="Discord user ID">{v.userId}</span>
      </span>
    </span>
  );
}

function PlaceCell({ v }: { v: Visit }) {
  return (
    <>
      {v.personal ? "Personal chat" : v.guildId ? <PlaceName kind="guild" id={v.guildId} /> : <span className="muted">Not confirmed</span>}
      {v.channelId && !v.personal && <div className="muted small"><PlaceName kind="channel" id={v.channelId} /></div>}
      {v.guildId && <div><BotAdded guildId={v.guildId} at={v.at} /></div>}
      {v.direct && v.result !== "outside" && <div className="warn-text small">Not through Discord</div>}
    </>
  );
}

function AddressCell({ v }: { v: Visit }) {
  return (
    <>
      <span className="mono">{v.ip ?? "Unknown"}</span>
      <div className="muted small">{v.ip && LOCAL.test(v.ip) ? "Local network" : v.country ? countryName(v.country) : null}</div>
    </>
  );
}

/** When what they were told was said, where that isn't as they opened it. */
function told(v: Visit): string | null {
  const times = v.tries > 1 ? `${v.tries} times` : null;
  if (v.enteredAt !== null && v.saidAt !== null) {
    const when = shortTime(v.saidAt);
    return v.saidAt < v.enteredAt ? `Turned away at first${times ? `, ${times}` : ""}` : v.code === "access-ended" || v.code === "session-timed-out" ? `Access ended at ${when}` : `Turned away at ${when}${times ? `, ${times}` : ""}`;
  }
  return times ? `Told this ${times}` : null;
}

function ResultCell({ v, access }: { v: Visit; access?: AccessState }) {
  const opening = v.result === "unfinished" && Date.now() - v.lastAt < OPENING_MS;
  const r = RESULTS[v.result];
  const more = told(v);
  const wants = v.result === "refused" && v.userId && ["guild-not-permitted", "user-not-permitted", "dm-not-permitted"].includes(v.code ?? "");
  return (
    <div className="visit-result">
      {v.result === "outside"
        ? v.served ? <span className="badge warn" title="The page or another answer was sent">Page sent</span> : <span className="badge muted" title="Every request was turned away">Blocked</span>
        : opening ? <span className="badge info">Opening</span>
          : v.result === "idle" && v.here ? <span className="badge info" title="Let in, with nothing watched yet">Browsing</span> : <span className={`badge ${r.tone}`} title={r.help}>{r.label}</span>}
      {v.result === "unfinished" && !opening && <p className="muted small">{v.signedIn ? "Left after signing in" : "Left before signing in"}</p>}
      {v.message && <p className="visit-message">{v.message}</p>}
      {more && <p className="muted small">{more}</p>}
      {wants && access && <UserAccess access={access} id={v.userId!} name={v.username ?? v.userId!} tried={[v.guildId ?? "personal"]} />}
    </div>
  );
}

function StayCell({ v }: { v: Visit }) {
  if (v.enteredAt === null) return <span className="muted">—</span>;
  const stayed = hoursMinutes((v.lastAt - v.enteredAt) / 1000);
  return v.here ? <><span className="badge good"><span className="dot good" />Here now</span><div className="muted small">{stayed}</div></> : <>{stayed}</>;
}

const TITLES_SHOWN = 3;
function WatchedCell({ v }: { v: Visit }) {
  if (v.enteredAt === null) return <span className="muted">—</span>;
  if (!v.titles.length) return <span className="muted">{v.here ? "Nothing yet" : "Nothing"}</span>;
  return (
    <ul className="visit-titles">
      {v.titles.slice(0, TITLES_SHOWN).map((t) => <li key={t.playId}><a href={`#history/${t.playId}`}>{t.title}</a> <span className="muted small nowrap">{hoursMinutes(t.watchedS)}</span></li>)}
      {v.titles.length > TITLES_SHOWN && <li className="muted small">and {v.titles.length - TITLES_SHOWN} more</li>}
    </ul>
  );
}

function RequestsCell({ v }: { v: Visit }) {
  return (
    <>
      {v.requests.toLocaleString("en")}
      {v.paths.length > 0 && <div className="mono muted small visit-paths" title={v.paths.join("\n")}>{v.paths.slice(0, 4).join(", ")}{v.paths.length > 4 && `, and ${v.paths.length - 4} more`}</div>}
    </>
  );
}

/** The visits, a line each; on a phone a card each. `outside`: of those not through Discord, by address. */
export function VisitRows({ visits, access, outside = false, showWho = true }: { visits: Visit[]; access?: AccessState; outside?: boolean; showWho?: boolean }) {
  const when = (v: Visit) => (
    <>
      <span className="nowrap">{dayDate(v.at)}</span>
      <div className="muted small nowrap">{shortTime(v.at)}{outside && v.lastAt - v.at >= 60_000 && ` to ${dayDate(v.at) === dayDate(v.lastAt) ? shortTime(v.lastAt) : dayTime(v.lastAt)}`}</div>
    </>
  );
  const columns: Array<[string, (v: Visit) => React.ReactNode, boolean?]> = outside
    ? [["Time", when], ["Address", (v) => <AddressCell v={v} />], ["Result", (v) => <ResultCell v={v} />], ["Requests", (v) => <RequestsCell v={v} />],
      ["Client", (v) => <span title={v.agent ?? undefined}>{agentName(v.agent)}</span>],
      ...(visits.some((v) => v.userId) ? [["User", (v) => <UserCell v={v} />] as [string, (v: Visit) => React.ReactNode]] : [])]
    : [["Opened", when], ...(showWho ? [["User", (v) => <UserCell v={v} />] as [string, (v: Visit) => React.ReactNode]] : []), ["Server and channel", (v) => <PlaceCell v={v} />],
      ["Result", (v) => <ResultCell v={v} access={access} />], ["Stayed", (v) => <StayCell v={v} />], ["Watched", (v) => <WatchedCell v={v} />],
      ["Client", (v) => (v.agent ? <span title={v.agent}>{agentName(v.agent)}</span> : <span className="muted">—</span>)]];
  return (
    <div className="table-wrap">
      <table className="table visits">
        <thead><tr>{columns.map(([name]) => <th key={name}>{name}</th>)}</tr></thead>
        <tbody>
          {visits.map((v) => <tr key={v.id}>{columns.map(([name, cell]) => <td key={name} data-name={name}>{cell(v)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

const NO_FILTERS = { ...ANY_DATE, guild: "", added: "", user: "" };
type Filters = typeof NO_FILTERS;
/** The list as it was left, for coming back to it from one of its users or sessions. */
let left: { q: string; view: View; filters: Filters; pages: Array<number | undefined> } = { q: "", view: "discord", filters: NO_FILTERS, pages: [undefined] };

/** Everybody who opened the activity, let in or not; and whoever came to this server's address by any other way. */
export function Visits({ onError }: { onError: (e: unknown) => void }) {
  const [q, setQ] = useState(left.q);
  const [query, setQuery] = useState(left.q);
  const [view, setView] = useState<View>(left.view);
  const [filters, setFilters] = useState<Filters>(left.filters);
  const [pages, setPages] = useState(left.pages);
  useEffect(() => { left = { q: query, view, filters, pages }; }, [query, view, filters, pages]);
  useEffect(() => {
    const text = q.trim();
    if (text === query) return;
    const t = setTimeout(() => { setQuery(text); setPages([undefined]); }, 300);
    return () => clearTimeout(t);
  }, [q, query]);
  const before = pages[pages.length - 1];
  const asked: HistoryFilters = useMemo(() => ({ guild: filters.guild || undefined, added: filters.added || undefined, user: filters.user || undefined, ...periodQuery(filters), result: view === "discord" ? IN_DISCORD.join(",") : view }), [filters, view]);
  const { data, busy, reload } = useLoad(() => api.visits({ q: query, before, limit: PAGE, ...asked }), [query, before, asked], onError);
  useEffect(() => {
    if (before !== undefined) return;
    const t = setInterval(() => { if (!document.hidden) reload(); }, AGAIN_MS);
    return () => clearInterval(t);
  }, [before, reload]);
  const access = useAccess(onError);
  const names = usePlaceNames();
  const visits = data?.visits ?? [];
  const outside = view === "outside";
  const change = (some: Partial<Filters>) => { setFilters((f) => ({ ...f, ...some })); setPages([undefined]); };
  const show = (v: View) => { setView(v); setPages([undefined]); };
  // Kept from the last answer: the menus and figures are not to empty while the next one is on its way.
  const known = useRef<{ servers: FilterOption[]; users: FilterOption[] }>({ servers: [], users: [] });
  if (data) known.current = {
    servers: [...data.servers.map((g) => ({ value: g.guildId, label: names.guild(g.guildId) ?? g.guildId, note: String(g.visits) })), { value: "personal", label: "Personal chats" }],
    users: data.users.map((u) => ({ value: u.userId, label: u.username ?? u.userId, note: String(u.visits) })),
  };
  const { servers, users } = known.current;
  const count = (v: View) => (data ? (v === "discord" ? IN_DISCORD.reduce((n, r) => n + data.results[r], 0) : data.results[v]) : null);
  const total = count(view) ?? 0;
  const chips = [
    ...(filters.when ? [{ key: "when", label: "Date", text: periodText(filters), onClear: () => change(ANY_DATE) }] : []),
    ...(filters.guild ? [{ key: "guild", label: "Server", text: chosenText(filters.guild, servers), onClear: () => change({ guild: "" }) }] : []),
    ...(filters.added ? [{ key: "added", label: "Bot in server", text: chosenText(filters.added, ADDED), onClear: () => change({ added: "" }) }] : []),
    ...(filters.user ? [{ key: "user", label: "User", text: chosenText(filters.user, users), onClear: () => change({ user: "" }) }] : []),
  ];
  const narrowed = !!query || chips.length > 0;
  return (
    <>
      <div className="page-head">
        <h1>Visits</h1>
        <p className="muted small page-note">Everyone who opened the activity, whether they watched something, only looked, or were turned away. Requests that did not come through Discord are listed separately.</p>
      </div>
      {access.dialog}
      <section className="card">
        <div className="history-tools">
          <form className="history-search" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPages([undefined]); }}>
            <label className="search-field">
              <Icon name="search" size={16} />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search visits" placeholder="Search by user, Discord user ID, server, message or address" />
              {q && (
                <button type="button" className="search-clear" aria-label="Clear the search" onClick={() => { setQ(""); setQuery(""); setPages([undefined]); }}>
                  <Icon name="close" size={14} />
                </button>
              )}
            </label>
            <Downloads kind="visits" q={query} filters={asked} />
          </form>
          <div className="filter-bar open visit-filters">
            <FilterRow name="Filters">
              <PickDates label="Date" any="Any date" value={filters.when} text={periodText(filters)} options={WHEN} from={filters.from} to={filters.to}
                onChange={(when) => change({ when, from: "", to: "" })} onDates={(from, to) => change({ when: from || to ? "between" : "", from, to })} />
              <PickMany label="Server" any="All servers" value={filters.guild} options={servers} onChange={(guild) => change({ guild })} />
              <PickMany label="Bot in server" any="Added or not" value={filters.added} options={ADDED} onChange={(added) => change({ added })} about={ABOUT_ADDED} />
              <PickMany label="User" any="All users" value={filters.user} options={users} onChange={(user) => change({ user })} />
            </FilterRow>
          </div>
          <div className="visit-views" role="group" aria-label="Which visits to show">
            {(["discord", ...IN_DISCORD, "outside"] as View[]).map((v) => (
              <button key={v} type="button" className={`chip${view === v ? " on" : ""}`} aria-pressed={view === v} title={v === "discord" ? "Everyone who came through Discord" : RESULTS[v].help} onClick={() => show(v)}>
                {v === "discord" ? "All visits" : RESULTS[v].label}{count(v) !== null && <span className="visit-count">{count(v)!.toLocaleString("en")}</span>}
              </button>
            ))}
          </div>
          {chips.length > 0 && <FilterChips chips={chips} onClearAll={() => change(NO_FILTERS)} />}
        </div>
        {busy && !data ? <p className="empty">Loading…</p> : visits.length === 0 ? (
          <p className="empty">{narrowed ? "No visits match this search and these filters." : view === "discord" ? "No visits have been recorded yet." : `Nothing has been recorded under ${RESULTS[view].label}.`}</p>
        ) : <VisitRows visits={visits} access={access} outside={outside} />}
        <div className="pager">
          {total > PAGE && <span className="muted small pager-where">{total.toLocaleString("en")} visits</span>}
          <button className="ghost" disabled={pages.length < 2} onClick={() => setPages(pages.slice(0, -1))}>Previous</button>
          <button className="ghost" disabled={visits.length < PAGE} onClick={() => setPages((p) => (p[p.length - 1] === visits[visits.length - 1].id ? p : [...p, visits[visits.length - 1].id]))}>Next</button>
        </div>
      </section>
    </>
  );
}

/** One user's visits, on their page. */
export function PersonVisits({ id, onError }: { id: string; onError: (e: unknown) => void }) {
  const { data } = useLoad(() => api.visits({ user: id, limit: PAGE }), [id], onError);
  const visits = data?.visits ?? [];
  const total = data ? Object.values(data.results).reduce((n, r) => n + r, 0) : 0;
  return (
    <section className="card" id="sec-visits">
      <h3>Visits ({total})</h3>
      {!data ? <p className="muted">Loading…</p> : visits.length === 0 ? <p className="muted">No visits have been recorded.</p> : <VisitRows visits={visits} showWho={false} />}
      {total > visits.length && <p className="muted small">The most recent {visits.length} are shown. The Visits page lists all of them.</p>}
    </section>
  );
}
