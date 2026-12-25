import { useState } from "react";
import { api } from "./api";
import type { PersonSummary } from "./types";
import { bytes, clock, dayTime, hoursMinutes } from "./format";
import { BotAdded, BufferingCell, DataCell, Downloads, PlaceName, SectionNav, useLoad, Where } from "./parts";
import { MiniChart, PersonTrends } from "./lazy";
import { RequestRows } from "./Requests";
import { PersonVisits } from "./Visits";
import { clientName, formatsText } from "./clients";
import { AccessNote, SeveralButton, TurnedAway, useAccess, UserAccess, type AccessState } from "./access";

const PAGE = 50;

/** Hosting, co-hosting and viewing time, as a bar and in words. */
function RoleSplit({ host, coHost, viewer }: { host: number; coHost: number; viewer: number }) {
  const all = host + coHost + viewer;
  const parts = [["Host", host, "var(--host)"], ["Co-host", coHost, "var(--cohost)"], ["Viewer", viewer, "var(--accent)"]] as const;
  return (
    <>
      <div className="role-split" role="img" aria-label={parts.map(([l, s]) => `${l} ${hoursMinutes(s)}`).join(", ")}>
        {parts.map(([l, s, c]) => s > 0 && <span key={l} style={{ width: `${(s / all) * 100}%`, background: c }} title={`${l}: ${hoursMinutes(s)}`} />)}
      </div>
      <span className="muted small">{parts.filter(([, s]) => s > 0).map(([l, s]) => `${l} ${hoursMinutes(s)}`).join(" · ")}</span>
    </>
  );
}

const roleName = (r: string | null) => (r === "host" ? "Host" : r === "co-host" ? "Co-host" : "Viewer");

/** Everybody the bot has seen, and one person's whole story. */
export function People({ id, onError }: { id: string | null; onError: (e: unknown) => void }) {
  if (id) return <PersonPage id={id} onError={onError} />;
  return <PeopleList onError={onError} />;
}

function PeopleList({ onError }: { onError: (e: unknown) => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, busy } = useLoad(() => api.people({ q: query, offset, limit: PAGE }), [query, offset], onError);
  const people = data?.people ?? [];
  const access = useAccess(onError);
  return (
    <>
      <div className="page-head with-action">
        <div>
          <h1>Users</h1>
          <AccessNote access={access} kind="user" />
        </div>
        <SeveralButton access={access} />
      </div>
      <TurnedAway access={access} kind="user" />
      {access.dialog}
    <MiniChart kind="people" onError={onError} />
    <section className="card">
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setQuery(q); setOffset(0); }}>
        <label className="grow">
          <span>Search by name or Discord user ID</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search users" />
        </label>
        <button type="submit">Search</button>
        {query && <button type="button" className="ghost" onClick={() => { setQ(""); setQuery(""); setOffset(0); }}>Clear</button>}
        <Downloads kind="people" q={query} />
      </form>
      {busy && !data ? <p className="empty">Loading…</p> : people.length === 0 ? (
        <p className="empty">{query ? "No users match this search." : "No users have been recorded yet."}</p>
      ) : (
        <div className="table-wrap">
          <table className="table rows wrap-heads">
            <thead>
              <tr>
                <th>User</th><th>Last seen</th><th>Sessions</th><th>Hosted</th><th>Launches</th>
                <th>Watch time</th><th>Data received</th><th>Buffering</th><th>Requests</th><th>Last watched</th>
              </tr>
            </thead>
            <tbody>{people.map((p) => <PersonRow key={p.userId} p={p} access={access} />)}</tbody>
          </table>
        </div>
      )}
      <div className="pager">
        <button className="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
        <button className="ghost" disabled={people.length < PAGE} onClick={() => setOffset(offset + PAGE)}>Next</button>
      </div>
    </section>
    </>
  );
}

function PersonRow({ p, access }: { p: PersonSummary; access: AccessState }) {
  const open = () => { location.hash = `people/${p.userId}`; };
  return (
    <tr className="link-row" onClick={open} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") open(); }}>
      <td>
        <a href={`#people/${p.userId}`} onClick={(e) => e.stopPropagation()}><strong>{p.username ?? p.userId}</strong></a>
        {p.username && <div className="mono muted small nowrap" title="Discord user ID">{p.userId}</div>}
        <UserAccess access={access} id={p.userId} name={p.username ?? p.userId} />
      </td>
      <td className="nowrap">{dayTime(p.lastSeen)}</td>
      <td>{p.plays}</td>
      <td>{p.hosted || "—"}</td>
      <td>{p.launches || "—"}</td>
      <td className="nowrap">{hoursMinutes(p.watchedS)}</td>
      <td><DataCell d={p} /></td>
      <td><BufferingCell d={p} /></td>
      <td>{p.requests || "—"}</td>
      <td>{p.lastTitle ?? "—"}</td>
    </tr>
  );
}

function PersonPage({ id, onError }: { id: string; onError: (e: unknown) => void }) {
  const { data, busy } = useLoad(() => api.person(id), [id], onError);
  const access = useAccess(onError);
  if (!data) return <p className="empty">{busy ? "Loading…" : "This user was not found."}</p>;
  const { person: p, plays, requests, places } = data;
  return (
    <>
      <div className="crumbs"><a href="#people">← Users</a></div>
      <section className="card">
        <header className="room-head">
          <div>
            <h3>{p.username ?? p.userId}</h3>
            <div className="room-meta">
              <span>{p.plays} {p.plays === 1 ? "session" : "sessions"}</span>
              <span>Watch time: {hoursMinutes(p.watchedS)}</span>
              {p.hosted > 0 && <span>Hosted: {p.hosted}</span>}
              {p.launches > 0 && <span>Activity launches: {p.launches}</span>}
            </div>
            <UserAccess access={access} id={p.userId} name={p.username ?? p.userId} />
            {access.dialog}
          </div>
          <dl className="room-ids">
            <dt>Discord user ID</dt><dd className="mono">{p.userId}</dd>
            <dt>First seen</dt><dd>{dayTime(p.firstSeen)}</dd>
            <dt>Last seen</dt><dd>{dayTime(p.lastSeen)}</dd>
          </dl>
        </header>
        <div className="tiles person-tiles">
          <div className="tile"><div className="tile-label">Data received</div><DataCell d={p} legend /></div>
          <div className="tile"><div className="tile-label">Buffering</div><BufferingCell d={p} />
            {p.watchedS > 0 && p.stalls > 0 && <div className="muted small">{(p.stalls / (p.watchedS / 3600)).toFixed(1)} per hour watched</div>}</div>
          <div className="tile"><div className="tile-label">Requests</div><strong>{p.requests}</strong></div>
          {data.roleS && (data.roleS.host + data.roleS.coHost + data.roleS.viewer) > 0 && (
            <div className="tile"><div className="tile-label">Time by role</div>
              <RoleSplit host={data.roleS.host} coHost={data.roleS.coHost} viewer={data.roleS.viewer} /></div>
          )}
        </div>
      </section>

      <SectionNav sections={[["trends", "Trends"], ["sessions", "Sessions"], ["visits", "Visits"], ["clients", "Clients"], ["places", "Servers and channels"],
        ["requests", "Requests"]]} />

      {plays.length > 0 && <div id="sec-trends"><PersonTrends plays={plays} /></div>}

      <section className="card" id="sec-sessions">
        <h3>Sessions ({plays.length})</h3>
        {plays.length === 0 ? <p className="muted">No sessions have been recorded.</p> : (
          <div className="table-wrap">
            <table className="table rows">
              <thead>
                <tr><th>Started</th><th>Title</th><th>Server · channel</th><th>Role</th><th>Watch time</th><th>Data received</th><th>Buffering</th></tr>
              </thead>
              <tbody>
                {plays.map((pl) => {
                  const open = () => { location.hash = `history/${pl.id}`; };
                  return (
                    <tr key={pl.id} className="link-row" onClick={open} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") open(); }}>
                      <td className="nowrap">{dayTime(pl.startedAt)}</td>
                      <td className="title-cell"><a href={`#history/${pl.id}`} onClick={(e) => e.stopPropagation()}><strong>{pl.title ?? pl.ratingKey}</strong></a></td>
                      <td><Where guildId={pl.guildId} channelId={pl.channelId} at={pl.startedAt} /></td>
                      <td>{roleName(pl.role)}</td>
                      <td className="nowrap">{clock(pl.watchedS)}</td>
                      <td><DataCell d={pl} /></td>
                      <td><BufferingCell d={pl} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <PersonVisits id={id} onError={onError} />

      <section className="card" id="sec-clients">
        <h3>Clients ({data.clients?.length ?? 0})</h3>
        {(data.clients?.length ?? 0) === 0 ? <p className="muted">No client has been recorded.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Client</th><th>Plays</th><th className="num">Sessions</th><th>First seen</th><th>Last seen</th></tr></thead>
              <tbody>
                {data.clients!.map((c) => (
                  <tr key={c.device}>
                    <td><span title={c.device}>{clientName(c.device)}</span></td>
                    <td className="small">{c.caps ? formatsText(c.caps, c.av1Encode) : "Not recorded"}</td>
                    <td className="num">{c.sessions}</td>
                    <td className="nowrap">{dayTime(c.first)}</td>
                    <td className="nowrap">{dayTime(c.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" id="sec-places">
        <h3>Servers and channels ({places.length})</h3>
        {places.length === 0 ? <p className="muted">No server activity has been recorded.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Server</th><th>Channel</th><th>Launches</th><th>Joins</th><th>First active</th><th>Last active</th></tr></thead>
              <tbody>
                {places.map((pl) => (
                  <tr key={`${pl.guildId}/${pl.channelId}`}>
                    <td><PlaceName kind="guild" id={pl.guildId} /> <BotAdded guildId={pl.guildId} /></td>
                    <td><PlaceName kind="channel" id={pl.channelId} /></td>
                    <td>{pl.launches || "—"}</td>
                    <td>{pl.joins || "—"}</td>
                    <td className="nowrap">{dayTime(pl.first)}</td>
                    <td className="nowrap">{dayTime(pl.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" id="sec-requests">
        <h3>Requests ({requests.length})</h3>
        {requests.length === 0 ? <p className="muted">No requests have been recorded.</p> : <RequestRows requests={requests} showWho={false} />}
      </section>
    </>
  );
}
