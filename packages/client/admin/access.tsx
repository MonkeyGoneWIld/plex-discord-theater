import { useCallback, useEffect, useRef, useState } from "react";
import { api, NeedsConfirming, SignedOut } from "./api";
import type { AccessList, AccessLists } from "./types";
import { dayTime } from "./format";
import { Icon } from "./icons";
import { BotAdded } from "./parts";
import { usePlaceNames } from "./names";
import { beyondIn, type RuleChanges, type Rules } from "./rules";
import { OneServer, SeveralServers } from "./servers";
import { listChanged, rulesChanged, userServersChanged } from "./Settings";

/**
 * Who may start the activity, changed from beside a user or a server: the
 * Users and Discord Servers pages. The limits and their lists are under
 * Settings, Access; nothing here shows for a limit that is off.
 */
interface Change { id?: string; lists?: Partial<Record<AccessList, boolean>>; serverUsers?: RuleChanges; userServers?: RuleChanges }
export interface AccessState {
  lists: AccessLists | null;
  /** Save a change. What it would do to people watching is asked about first. */
  put: (change: Change, name: string) => void;
  /** Where a user may start it, chosen place by place. `tried` is where they were turned away: a server, or "personal". */
  choose: (id: string, name: string, tried?: string[]) => void;
  /** Who may start it in one server. */
  manage: (server: string, name: string) => void;
  /** Users on the lists of several servers at once. */
  several: () => void;
  busy: string | null;
  /** The question, while there is one, for the page to show. */
  dialog: React.ReactNode;
}
const rulesOf = (a: AccessLists): Rules => new Map(Object.entries(a.serverUsers));
/** The servers limited to users of their own where the activity is available. */
const usersOf = (a: AccessLists): Rules => new Map(Object.entries(a.userServers));
const limitedServers = (a: AccessLists) => Object.keys(a.serverUsers).filter((s) => !a.servers || a.servers.includes(s));

type Open = { what: "user"; id: string; name: string; tried: string[] } | { what: "server"; id: string; name: string } | { what: "several" };

export function useAccess(onError: (e: unknown) => void): AccessState {
  const [lists, setLists] = useState<AccessLists | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ change: Change; name: string; effects: string[] } | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const names = usePlaceNames();
  useEffect(() => { api.access().then(setLists).catch(onError); }, [onError]);
  const put = useCallback((change: Change, name: string, confirmed = false) => {
    setBusy(change.id ?? Object.keys({ ...change.serverUsers, ...change.userServers })[0] ?? "");
    api.setAccess(change, confirmed).then((next) => {
      setLists(next);
      setAsk(null);
      setOpen(null);
      if (change.id && change.lists) listChanged(change.id, change.lists);
      if (change.serverUsers) rulesChanged(change.serverUsers, next.serverUsers);
      if (change.userServers) userServersChanged(change.userServers);
    }).catch((e: unknown) => {
      if (e instanceof NeedsConfirming) setAsk({ change, name, effects: e.effects });
      else {
        setAsk(null);
        setOpen(null);
        onError(e);
        // Changed elsewhere since the page was opened: as it is now.
        if (!(e instanceof SignedOut)) api.access().then(setLists).catch(() => {});
      }
    }).finally(() => setBusy(null));
  }, [onError]);
  const close = () => setOpen(null);
  // The question stands over what was being changed, which is there again if the answer is no.
  const dialog = (
    <>
      {!open || !lists ? null
        : open.what === "user" ? <Choose {...open} lists={lists} busy={busy !== null} onSave={(change) => put(change, open.name)} onClose={close} />
          : open.what === "server" ? <OneServer server={open.id} name={open.name} rules={rulesOf(lists)} hours={lists.serverHours[open.id]} beyond={beyondIn(lists.everyServer ?? [], usersOf(lists))(open.id)} busy={busy !== null} onSave={(serverUsers) => put({ serverUsers }, open.name)} onClose={close} />
            : <SeveralServers servers={lists.servers ?? [...new Set([...names.guilds(), ...Object.keys(lists.serverUsers)])]} rules={rulesOf(lists)} nameOf={names.guild} apply="Save" busy={busy !== null}
                onApply={(serverUsers) => put({ serverUsers }, "these servers")} onClose={close} />}
      {ask && (
        <Ask title={`Change access for ${ask.name}?`} effects={ask.effects} busy={busy !== null}
          yes="Change access" onYes={() => put(ask.change, ask.name, true)} onNo={() => setAsk(null)} />
      )}
    </>
  );
  return { lists, put, choose: (id, name, tried = []) => setOpen({ what: "user", id, name, tried }), manage: (id, name) => setOpen({ what: "server", id, name }),
    several: () => setOpen({ what: "several" }), busy, dialog };
}

/** Where one user can start the activity, a box for each place that is limited. */
function Choose({ id, name, tried, lists, busy, onSave, onClose }: {
  id: string; name: string; tried: string[]; lists: AccessLists; busy: boolean; onSave: (change: Change) => void; onClose: () => void;
}) {
  const names = usePlaceNames();
  const restricted = limitedServers(lists);
  const besides = lists.userServers[id] ?? [];
  // The ones that aren't allowed, by name where they have been heard of: in these it is this user's alone.
  const other = lists.servers ? [...new Set([...tried.filter((p) => p !== "personal"), ...besides, ...names.guilds()])].filter((s) => !lists.servers!.includes(s)) : [];
  const servers = [...restricted, ...other];
  const has = (place: string) => (place === "everyServer" || place === "personal" ? lists[place]?.includes(id) : lists.serverUsers[place]?.includes(id) && restricted.includes(place) || besides.includes(place)) ?? false;
  const places = [...(lists.everyServer ? ["everyServer"] : []), ...servers, ...(lists.personal ? ["personal"] : [])];
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(places.map((p) => [p, has(p) || tried.includes(p)])));
  const changed = places.filter((p) => on[p] !== has(p));
  const [find, setFind] = useState("");
  const words = find.trim().toLowerCase();
  const search = servers.length >= 8 || !!find;
  const shown = servers.filter((s) => !words || s.includes(words) || (names.guild(s) ?? "").toLowerCase().includes(words));
  const open = lists.servers ? lists.servers.length - restricted.length : 0;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const save = () => {
    const lines = changed.filter((p) => !servers.includes(p));
    // In a restricted server they go on its own list, where they are looked for; in another they are given it besides.
    const inRestricted = changed.filter((p) => restricted.includes(p) && (on[p] || lists.serverUsers[p]?.includes(id)));
    const add = changed.filter((p) => other.includes(p) && on[p]);
    const remove = changed.filter((p) => servers.includes(p) && !on[p] && besides.includes(p));
    onSave({
      ...(lines.length ? { id, lists: Object.fromEntries(lines.map((p) => [p, on[p]])) } : {}),
      ...(inRestricted.length ? { serverUsers: Object.fromEntries(inRestricted.map((s) => [s, on[s] ? { add: [id] } : { remove: [id] }])) } : {}),
      ...(add.length || remove.length ? { userServers: { [id]: { add, remove } } } : {}),
    });
  };
  const box = (place: string, label: string, about: string | null, implied = false) => (
    <label key={place} className="choose-place">
      <input type="checkbox" checked={implied || on[place]} disabled={busy || implied} onChange={(e) => setOn({ ...on, [place]: e.target.checked })} />
      <span><strong>{label}</strong>{about && <span className="muted small">{about}</span>}</span>
    </label>
  );
  /** Allowed in every server, they are in these too. */
  const group = (title: string, about: string | null, all: string[]) => {
    const some = all.filter((s) => shown.includes(s));
    const every = some.length > 0 && some.every((s) => on[s]);
    return all.length > 0 && (
      <>
        <div className="pick-head">
          <h5>{title}</h5>
          {all.length > 1 && !on.everyServer && (
            <button type="button" className="link" onClick={() => setOn({ ...on, ...Object.fromEntries(some.map((s) => [s, !every])) })}>{every ? "Clear selection" : words ? "Select all shown" : "Select all"}</button>
          )}
        </div>
        {about && <p className="small muted">{about}</p>}
        <div className="choose-places scrolls">{some.map((s) => box(s, names.guild(s) ?? s, null, !!on.everyServer))}{some.length === 0 && <p className="filter-none">No servers match</p>}</div>
      </>
    );
  };
  return (
    <dialog ref={ref} className="ask" aria-labelledby="choose-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <strong id="choose-title">Access for {name}</strong>
      <p>Choose where this user can start the activity. They can join it anywhere once an authorized user has started it.</p>
      {lists.everyServer && <div className="choose-places">{box("everyServer", "Every server", lists.servers ? "Including servers that are not allowed" : "Including restricted servers")}</div>}
      {search && (
        <label className="server-find"><Icon name="search" size={15} />
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search servers" aria-label="Search servers" />
        </label>
      )}
      {group("Restricted servers", null, restricted)}
      {group("Other servers", "These servers are not allowed. Selecting one gives access to this user only.", other)}
      {open > 0 && <p className="small">{open === 1 ? "1 allowed server is" : `${open} allowed servers are`} open to everyone.</p>}
      {lists.personal && <><h5>Personal chats</h5><div className="choose-places">{box("personal", "Personal chats", "Direct messages and group calls")}</div></>}
      <div className="set-asks-buttons">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy || !changed.length} onClick={save}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </dialog>
  );
}

/** A question over the page, in the browser's own dialog: focus stays in it, and Escape is no. */
function Ask({ title, effects, yes, busy, onYes, onNo }: { title: string; effects: string[]; yes: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="ask" aria-labelledby="ask-title" onCancel={(e) => { e.preventDefault(); onNo(); }}>
      <strong id="ask-title">{title}</strong>
      {effects.map((e) => <p key={e}>{e}</p>)}
      <div className="set-asks-buttons">
        <button type="button" className="ghost" disabled={busy} onClick={onNo}>Cancel</button>
        <button type="button" disabled={busy} onClick={onYes}>{busy ? "Saving…" : yes}</button>
      </div>
    </dialog>
  );
}

/** Whether a server is allowed, and who may start the activity in it, with the ways to change both. */
export function ServerAccess({ access, id, name }: { access: AccessState; id: string; name: string }) {
  const a = access.lists;
  if (!a) return null;
  const on = a.servers?.includes(id) ?? null;
  const waiting = access.busy === id;
  const users = a.serverUsers[id];
  // Those with additional access can, on its own list or not.
  const besides = [...(a.everyServer ?? []), ...Object.keys(a.userServers).filter((u) => a.userServers[u].includes(id))];
  const hours = users && on !== false ? a.serverHours[id] : undefined;
  const n = users || on === false ? new Set([...(on === false ? [] : users), ...besides]).size : null;
  return (
    <span className="access-control" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {on !== null && (on ? <span className="badge good"><Icon name="check" size={13} /> Allowed</span> : <span className="badge muted">Not allowed</span>)}
      {(on !== false || !!n) && (
        <span className={`with-icon small ${n === 0 ? "warn-text" : "muted"}`}><Icon name="users" size={14} />{n === null ? "Everyone can start the activity" : n === 0 ? "No one can start the activity" : `${n} ${n === 1 ? "user" : "users"} can start the activity${hours ? `, for up to ${hours} ${hours === 1 ? "hour" : "hours"} at a time` : ""}`}</span>
      )}
      {on !== false && <button type="button" className="ghost small-button" disabled={waiting} onClick={() => access.manage(id, name)}>Manage access</button>}
      {on !== null && (
        <button type="button" className={on ? "link access-remove" : "ghost small-button"} disabled={waiting}
          aria-label={`${on ? "Remove access for" : "Allow"} ${name}`} onClick={() => access.put({ id, lists: { servers: !on } }, name)}>
          {waiting ? "Saving…" : on ? "Remove" : "Allow"}
        </button>
      )}
    </span>
  );
}

/** Where a user may start the activity beyond where everyone may, and the way to change it. */
export function UserAccess({ access, id, name, tried }: { access: AccessState; id: string; name: string; tried?: string[] }) {
  const names = usePlaceNames();
  const a = access.lists;
  if (!a || (!a.everyServer && !a.personal)) return null;
  const servers = [...new Set([...limitedServers(a).filter((s) => a.serverUsers[s].includes(id)), ...(a.userServers[id] ?? [])])];
  const every = a.everyServer?.includes(id);
  const badges = [
    ...(every ? [{ key: "every", text: "Every server", title: undefined }] : servers.length ? [{ key: "servers", text: servers.length === 1 ? names.guild(servers[0]) ?? "1 server" : `${servers.length} servers`,
      title: servers.map((s) => names.guild(s) ?? s).join(", ") }] : []),
    ...(a.personal?.includes(id) ? [{ key: "personal", text: "Personal chats", title: undefined }] : []),
  ];
  const waiting = access.busy === id;
  return (
    <span className="access-control" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {badges.map((b) => <span key={b.key} className="badge good" title={b.title}><Icon name="check" size={13} /> {b.text}</span>)}
      <button type="button" className={badges.length ? "link access-remove" : "ghost small-button"} disabled={waiting}
        aria-label={`${badges.length ? "Change access for" : "Allow"} ${name}`} onClick={() => access.choose(id, name, tried)}>
        {waiting ? "Saving…" : badges.length ? "Change" : "Allow"}
      </button>
    </span>
  );
}

/** Those who tried to use the activity and weren't allowed, newest first, for allowing from here. */
export function TurnedAway({ access, kind }: { access: AccessState; kind: "user" | "server" }) {
  const lists = access.lists;
  const rows = new Map<string, { id: string; name: string | null; lastAt: number; about: Set<string>; tried: Set<string> }>();
  for (const t of lists?.turnedAway ?? []) {
    const id = kind === "user" ? t.userId : t.guildId;
    if (!id) continue;
    const listed = !!t.guildId && (lists!.servers?.includes(t.guildId) ?? true);
    // On the servers' page, the servers that aren't allowed: in one that is, it is the user who has no access.
    if (kind === "server" && listed) continue;
    const row = rows.get(id) ?? { id, name: null, lastAt: 0, about: new Set<string>(), tried: new Set<string>() };
    if (t.personal) row.tried.add("personal");
    else if (t.guildId) row.tried.add(t.guildId);
    row.name ??= kind === "user" ? t.username : t.guildName;
    row.lastAt = Math.max(row.lastAt, t.lastAt);
    if (kind === "server") row.about.add(t.username ?? t.userId);
    else if (t.guildId || t.personal) row.about.add(t.guildId ? t.guildName ?? `server ${t.guildId}` : "a personal chat");
    rows.set(id, row);
  }
  if (rows.size === 0) return null;
  const several = (about: Set<string>) => {
    const all = [...about];
    return all.length > 3 ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more` : all.join(", ");
  };
  return (
    <section className="card">
      <h3>Waiting for access</h3>
      <p className="muted small set-about">
        {kind === "user" ? "These users tried to start the activity in the last 30 days and are not authorized there." : "The activity was opened in these servers in the last 30 days, and they are not authorized."}
      </p>
      <ul className="waiting-list">
        {[...rows.values()].slice(0, 20).map((r) => (
          <li key={r.id}>
            <div>
              <strong>{r.name ?? (kind === "user" ? "Unknown user" : "Unknown server")}</strong> <span className="mono muted small">{r.id}</span>{kind === "server" && <> <BotAdded guildId={r.id} /></>}
              <div className="muted small">{kind === "server" ? `Opened by ${several(r.about)}` : r.about.size ? `Tried in ${several(r.about)}` : "Last tried"} · {dayTime(r.lastAt)}</div>
            </div>
            {kind === "user" ? <UserAccess access={access} id={r.id} name={r.name ?? r.id} tried={[...r.tried]} /> : <ServerAccess access={access} id={r.id} name={r.name ?? r.id} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Users put on several servers' lists at once, from the head of either page. */
export function SeveralButton({ access }: { access: AccessState }) {
  if (!access.lists || access.lists.servers?.length === 0) return null;
  return <button type="button" className="ghost with-icon" onClick={access.several}><Icon name="users" size={15} />Manage users across servers</button>;
}

/** The page's line on who may start the activity, with the way to where that is decided. */
export function AccessNote({ access, kind }: { access: AccessState; kind: "user" | "server" }) {
  const a = access.lists;
  if (!a) return null;
  const settings = <a href="#settings/access">Access settings</a>;
  const limited = limitedServers(a).length;
  const every = a.everyServer?.length ?? 0;
  const besides = a.everyServer ? Object.keys(a.userServers).filter((u) => a.userServers[u].length > 0 && !a.everyServer!.includes(u)).length : 0;
  const people = (n: number) => `${n} ${n === 1 ? "user" : "users"}`;
  const some = limited ? `${limited} ${limited === 1 ? "server is" : "servers are"} restricted to selected users. ` : "";
  if (kind === "server") {
    const n = a.servers?.length ?? 0;
    return (
      <p className="muted small page-note">
        {!a.servers ? `The activity is available in every server. ${some}`
          : n === 0 ? "No servers are allowed. "
            : `The activity is available in ${n} allowed ${n === 1 ? "server" : "servers"}. ${some}`}
        {every > 0 && `${people(every)} can start it in any server. `}{besides > 0 && `${people(besides)} ${besides === 1 ? "has" : "have"} additional access to selected servers. `}
        {settings}
      </p>
    );
  }
  return (
    <p className="muted small page-note">
      {a.servers?.length === 0 ? "No servers are allowed. " : `Members can start the activity in ${a.servers ? "allowed" : "all"} servers${limited ? ", except where access is restricted" : ""}. ${some}`}
      {every > 0 && `${people(every)} can start it in any server. `}{besides > 0 && `${people(besides)} ${besides === 1 ? "has" : "have"} additional access to selected servers. `}
      {settings}
    </p>
  );
}
