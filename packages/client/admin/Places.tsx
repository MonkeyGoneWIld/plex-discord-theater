import { useEffect, useState } from "react";
import { api } from "./api";
import type { InstallPeriod, PlaceGuild, UsageRow } from "./types";
import { dayTime, hoursMinutes } from "./format";
import { BotAdded, Downloads, PlaceName, useLoad, Who } from "./parts";
import { MiniChart } from "./lazy";
import { Avatar } from "./viz";
import { AccessNote, SeveralButton, ServerAccess, TurnedAway, useAccess, type AccessState } from "./access";
import { usePlaceNames } from "./names";

const PAGE = 50;

/** Where the bot is used: each Discord server, its channels, and who launched or joined it. */
export function Places({ onError }: { onError: (e: unknown) => void }) {
  // Added to a server, or removed, while the page is open: its card says so.
  const changes = usePlaceNames().installChanges();
  const { data, busy, reload } = useLoad(() => api.places(), [], onError);
  useEffect(() => { if (changes) reload(); }, [changes, reload]);
  const guilds = data?.guilds ?? [];
  const access = useAccess(onError);
  return (
    <>
      <div className="page-head with-action">
        <div>
          <h1>Discord Servers</h1>
          <AccessNote access={access} kind="server" />
        </div>
        <SeveralButton access={access} />
      </div>
      <TurnedAway access={access} kind="server" />
      {access.dialog}
      <MiniChart kind="servers" onError={onError} />
      {busy && !data ? <p className="empty">Loading…</p> : guilds.length === 0
        ? <section className="card"><p className="empty">No launches have been recorded yet.</p></section>
        : guilds.map((g) => <GuildCard key={g.guildId ?? "none"} g={g} access={access} />)}
      <Launches onError={onError} />
    </>
  );
}

function GuildCard({ g, access }: { g: PlaceGuild; access: AccessState }) {
  const names = usePlaceNames();
  return (
    <section className="card">
      <header className="room-head">
        <div>
          <h3>{g.guildId ? <PlaceName kind="guild" id={g.guildId} /> : "Direct message or group chat"} <BotAdded guildId={g.guildId} /></h3>
          {g.guildId && <div className="muted small mono">Server ID {g.guildId}</div>}
          <div className="room-meta">
            <span>{g.channels.length} {g.channels.length === 1 ? "channel" : "channels"}</span>
            <span>{g.launches} {g.launches === 1 ? "launch" : "launches"}</span>
            <span>{g.people} {g.people === 1 ? "user" : "users"}</span>
            <span>{g.plays} {g.plays === 1 ? "session" : "sessions"} · {hoursMinutes(g.playedS)} played</span>
          </div>
          <Installs periods={g.installs} />
          {g.guildId && <ServerAccess access={access} id={g.guildId} name={names.guild(g.guildId) ?? g.guildId} />}
        </div>
        <dl className="room-ids">
          <dt>First active</dt><dd>{dayTime(g.first)}</dd>
          <dt>Last active</dt><dd>{dayTime(g.last)}</dd>
        </dl>
      </header>
      <div className="table-wrap channel-table">
        <table className="table wrap-heads">
          <thead>
            <tr><th>Channel</th><th>Launches</th><th>Joins</th><th>Users</th><th>Sessions</th><th>Time played</th><th>First active</th><th>Last active</th></tr>
          </thead>
          <tbody>
            {g.channels.map((c) => (
              <tr key={c.channelId ?? "none"}>
                <td><PlaceName kind="channel" id={c.channelId} /></td>
                <td>{c.launches || "—"}</td>
                <td>{c.joins || "—"}</td>
                <td className="users-cell"><UserList names={c.names} total={c.people} /></td>
                <td>{c.plays || "—"}</td>
                <td className="nowrap">{hoursMinutes(c.playedS)}</td>
                <td className="when-cell">{dayTime(c.first)}</td>
                <td className="when-cell">{dayTime(c.last)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* A phone: each channel as a card, its users across the full width rather than in a column scrolled sideways. */}
      <ul className="channel-cards">
        {g.channels.map((c) => (
          <li key={c.channelId ?? "none"}>
            <div className="channel-name"><PlaceName kind="channel" id={c.channelId} /></div>
            <div className="muted small">
              {[`${c.launches} ${c.launches === 1 ? "launch" : "launches"}`, `${c.joins} ${c.joins === 1 ? "join" : "joins"}`,
                `${c.plays} ${c.plays === 1 ? "session" : "sessions"}`, `${hoursMinutes(c.playedS)} played`].join(" · ")}
            </div>
            <div className="muted small">First active {dayTime(c.first)} · Last active {dayTime(c.last)}</div>
            <UserList names={c.names} total={c.people} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** When the bot was added to the server, and what was opened in it before and since. */
function Installs({ periods }: { periods: InstallPeriod[] }) {
  if (periods.length === 0) return null;
  const now = periods[0]!;
  const exact = (p: InstallPeriod) => p.since !== null && p.from !== null && p.from - p.since < 60_000;
  /** When it changed: Discord said, or between the last look and the one that found it. */
  const changed = (p: InstallPeriod) => (exact(p) ? `on ${dayTime(p.from)}` : `between ${dayTime(p.since)} and ${dayTime(p.from)}`);
  const known = periods.filter((p) => p.added !== null);
  const text = now.added
    ? now.since === null ? `The bot was already added when this was first recorded, on ${dayTime(now.from)}.` : `The bot was added ${changed(now)}.`
    : now.since === null ? "The bot is not added to this server. Members who have the app on their own Discord account can use it here."
      : `The bot was removed ${changed(now)}. Members who have the app on their own Discord account can still use it here.`;
  const n = (count: number, one: string) => `${count.toLocaleString("en")} ${count === 1 ? one : `${one}s`}`;
  return (
    <div className="installs small">
      <p className="muted">{text}</p>
      {periods.length > 1 && (
        <ul>
          {periods.map((p) => (
            <li key={p.from ?? "first"}>
              <span className={p.added === null ? "muted" : undefined}><strong>{p.added === null ? "Not recorded" : p.added ? "Added" : "Not added"}</strong></span>
              <span>{p.from === null ? `Until ${dayTime(p.to)}` : p.to === null ? `Since ${dayTime(p.from)}` : `${dayTime(p.from)} to ${dayTime(p.to)}`}</span>
              <span className="muted">{n(p.visits, "visit")}, {n(p.sessions, "session")}{p.since !== null && !exact(p) && p !== now && known.length > 1 ? ` · changed ${changed(p)}` : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A channel's users up to this many all show; past it, the first eight, the rest on request. */
const USERS_ALL_UP_TO = 10;
const USERS_SHOWN = 8;

/** A channel's users as chips that wrap, most recent first; a long list shortened to its first eight. */
function UserList({ names, total }: { names: Array<{ userId: string; username: string | null }>; total: number }) {
  const [all, setAll] = useState(false);
  if (total === 0) return <>—</>;
  const shown = all || names.length <= USERS_ALL_UP_TO ? names : names.slice(0, USERS_SHOWN);
  const hidden = names.length - shown.length;
  const unlisted = total - names.length;
  return (
    <div className="user-list">
      {shown.map((n) => (
        <a key={n.userId} className="user-chip" href={`#people/${n.userId}`} title={n.username ?? n.userId}>
          <Avatar id={n.userId} name={n.username} size={16} /><span>{n.username ?? n.userId}</span>
        </a>
      ))}
      {unlisted > 0 && hidden === 0 && <span className="muted small">and {unlisted} more</span>}
      {hidden > 0 && <button type="button" className="link" onClick={() => setAll(true)}>Show all {names.length}</button>}
      {all && names.length > USERS_ALL_UP_TO && <button type="button" className="link" onClick={() => setAll(false)}>Show fewer</button>}
    </div>
  );
}

const kindName = (k: string) => (k === "launch" ? "Launched the Activity" : k === "join" ? "Joined a room" : k);

/** Every launch and join, newest first. */
function Launches({ onError }: { onError: (e: unknown) => void }) {
  const [pages, setPages] = useState<Array<number | undefined>>([undefined]);
  const before = pages[pages.length - 1];
  const { data, busy } = useLoad(() => api.usage({ before, limit: PAGE }), [before], onError);
  const rows: UsageRow[] = data?.usage ?? [];
  return (
    <section className="card">
      <div className="room-head">
        <h3>Launches and joins</h3>
        <Downloads kind="usage" />
      </div>
      {busy && !data ? <p className="empty">Loading…</p> : rows.length === 0 ? <p className="empty">No launches or joins have been recorded.</p> : (
        <div className="table-wrap">
          <table className="table wrap-heads">
            <thead><tr><th>Time</th><th>Event</th><th>User</th><th>Discord user ID</th><th>Server</th><th>Channel</th><th>Room</th></tr></thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id}>
                  <td className="when-cell">{dayTime(u.at)}</td>
                  <td>{kindName(u.kind)}</td>
                  <td><Who id={u.userId} name={u.username} /></td>
                  <td className="mono">{u.userId ?? "—"}</td>
                  <td><PlaceName kind="guild" id={u.guildId} /> <BotAdded guildId={u.guildId} at={u.at} /></td>
                  <td><PlaceName kind="channel" id={u.channelId} /></td>
                  <td className="mono">{u.roomId ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="pager">
        <button className="ghost" disabled={pages.length < 2} onClick={() => setPages(pages.slice(0, -1))}>Previous</button>
        <button className="ghost" disabled={rows.length < PAGE} onClick={() => setPages([...pages, rows[rows.length - 1].id])}>Next</button>
      </div>
    </section>
  );
}
