import { useCallback, useEffect, useRef, useState } from "react";
import { api, NeedsConfirming, SignedOut } from "./api";
import type { AccessList, AccessLists } from "./types";
import { dayTime } from "./format";
import { Icon } from "./icons";
import { listChanged } from "./Settings";

/**
 * Who may start the activity, changed from beside a user or a server: the
 * Users and Discord Servers pages. The limits and their lists are under
 * Settings, Access; nothing here shows for a limit that is off.
 */
type Lists = Partial<Record<AccessList, boolean>>;
export interface AccessState {
  lists: AccessLists | null;
  /** Put somebody on a list, or take them off. What it would do to people watching is asked about first. */
  set: (id: string, name: string, lists: Lists) => void;
  /** Where a user may start it, chosen place by place. `tried` is where they were turned away. */
  choose: (id: string, name: string, tried?: AccessList[]) => void;
  busy: string | null;
  /** The question, while there is one, for the page to show. */
  dialog: React.ReactNode;
}

/** The lists a user can be put on as the limits are now, with what each lets them do. `id`: with those they are on already. */
function placesFor(a: AccessLists, id: string): Array<{ list: AccessList; label: string; about: string; badge: string }> {
  return [
    ...(a.users ? [{ list: "users" as const, badge: a.servers ? "Allowed servers" : "Servers",
      label: a.servers ? "In the allowed servers" : "In Discord servers",
      about: a.servers ? "Start the activity in the servers on your list." : "Start the activity in any Discord server." }] : []),
    // With only users limited, the list of them is for every server already.
    ...(a.everyServer && (a.servers || a.everyServer.includes(id)) ? [{ list: "everyServer" as const, badge: "Every server", label: "In every server", about: a.servers ? "Start the activity in every server, including servers that are not on your list." : "Start the activity in every server, whatever is limited." }] : []),
    ...(a.personal ? [{ list: "personal" as const, badge: "Personal chats", label: "In personal chats", about: "Start the activity in direct messages and group calls." }] : []),
  ];
}

export function useAccess(onError: (e: unknown) => void): AccessState {
  const [lists, setLists] = useState<AccessLists | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ id: string; name: string; lists: Lists; effects: string[] } | null>(null);
  const [choosing, setChoosing] = useState<{ id: string; name: string; tried: AccessList[] } | null>(null);
  useEffect(() => { api.access().then(setLists).catch(onError); }, [onError]);
  const put = useCallback((id: string, name: string, change: Lists, confirmed = false) => {
    setBusy(id);
    api.setAccess(id, change, confirmed).then((next) => {
      setLists(next);
      setAsk(null);
      listChanged(id, change);
    }).catch((e: unknown) => {
      if (e instanceof NeedsConfirming) setAsk({ id, name, lists: change, effects: e.effects });
      else {
        setAsk(null);
        onError(e);
        // Changed elsewhere since the page was opened: as it is now.
        if (!(e instanceof SignedOut)) api.access().then(setLists).catch(() => {});
      }
    }).finally(() => { setBusy(null); setChoosing(null); });
  }, [onError]);
  const adds = ask ? Object.values(ask.lists).some(Boolean) : false;
  const dialog = ask ? (
    <Ask title={adds ? `Change access for ${ask.name}?` : `Remove access for ${ask.name}?`} effects={ask.effects} busy={busy !== null}
      yes={adds ? "Change access" : "Remove access"} onYes={() => put(ask.id, ask.name, ask.lists, true)} onNo={() => setAsk(null)} />
  ) : choosing && lists ? (
    <Choose {...choosing} lists={lists} busy={busy !== null} onSave={(change) => put(choosing.id, choosing.name, change)} onClose={() => setChoosing(null)} />
  ) : null;
  return { lists, set: put, choose: (id, name, tried = []) => setChoosing({ id, name, tried }), busy, dialog };
}

/** Where one user can start the activity, a box for each place that is limited. */
function Choose({ id, name, tried, lists, busy, onSave, onClose }: {
  id: string; name: string; tried: AccessList[]; lists: AccessLists; busy: boolean; onSave: (change: Lists) => void; onClose: () => void;
}) {
  const places = placesFor(lists, id);
  const now = (list: AccessList) => lists[list]?.includes(id) ?? false;
  const [on, setOn] = useState<Lists>(() => Object.fromEntries(places.map((p) => [p.list, now(p.list) || tried.includes(p.list)])));
  const change = Object.fromEntries(places.filter((p) => on[p.list] !== now(p.list)).map((p) => [p.list, on[p.list]!])) as Lists;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="ask" aria-labelledby="choose-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <strong id="choose-title">Access for {name}</strong>
      <p>Choose where this user can start the activity. They can join it anywhere once someone else has started it.</p>
      <div className="choose-places">
        {places.map((p) => {
          // Allowed in every server, they are in the allowed ones too.
          const implied = p.list === "users" && !!on.everyServer;
          return (
            <label key={p.list} className="choose-place">
              <input type="checkbox" checked={implied || !!on[p.list]} disabled={busy || implied} onChange={(e) => setOn({ ...on, [p.list]: e.target.checked })} />
              <span><strong>{p.label}</strong><span className="muted small">{p.about}</span></span>
            </label>
          );
        })}
      </div>
      <div className="set-asks-buttons">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy || !Object.keys(change).length} onClick={() => onSave(change)}>{busy ? "Saving…" : "Save"}</button>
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

/** Whether a server is allowed, and the button that changes it. Nothing while servers aren't limited. */
export function ServerAccess({ access, id, name }: { access: AccessState; id: string; name: string }) {
  if (!access.lists?.servers) return null;
  const on = access.lists.servers.includes(id);
  const waiting = access.busy === id;
  return (
    <span className="access-control" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {on && <span className="badge good"><Icon name="check" size={13} /> Allowed</span>}
      <button type="button" className={on ? "link access-remove" : "ghost small-button"} disabled={waiting}
        aria-label={`${on ? "Remove access for" : "Allow"} ${name}`} onClick={() => access.set(id, name, { servers: !on })}>
        {waiting ? "Saving…" : on ? "Remove" : "Allow"}
      </button>
    </span>
  );
}

/** Where a user may start the activity, and the way to change it: at once where only users in servers are limited, which is what Allow says; a choice that names the places otherwise. */
export function UserAccess({ access, id, name, tried }: { access: AccessState; id: string; name: string; tried?: AccessList[] }) {
  const places = access.lists ? placesFor(access.lists, id) : [];
  if (!places.length) return null;
  const has = places.filter((p) => access.lists![p.list]!.includes(id));
  const waiting = access.busy === id;
  const only = places.length === 1 && places[0].list === "users" ? places[0].list : null;
  return (
    <span className="access-control" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {has.map((p) => <span key={p.list} className="badge good" title={p.about}><Icon name="check" size={13} /> {only ? "Allowed" : p.badge}</span>)}
      <button type="button" className={has.length ? "link access-remove" : "ghost small-button"} disabled={waiting}
        aria-label={`${has.length ? (only ? "Remove access for" : "Change access for") : "Allow"} ${name}`}
        onClick={() => (only ? access.set(id, name, { [only]: !has.length }) : access.choose(id, name, tried))}>
        {waiting ? "Saving…" : has.length ? (only ? "Remove" : "Change") : "Allow"}
      </button>
    </span>
  );
}

/** Those who tried to use the activity and weren't allowed, newest first, for allowing from here. */
export function TurnedAway({ access, kind }: { access: AccessState; kind: "user" | "server" }) {
  const lists = access.lists;
  const rows = new Map<string, { id: string; name: string | null; lastAt: number; about: Set<string>; tried: Set<AccessList> }>();
  for (const t of lists?.turnedAway ?? []) {
    const id = kind === "user" ? t.userId : t.guildId;
    if (!id) continue;
    const listed = !!t.guildId && (lists!.servers?.includes(t.guildId) ?? true);
    // On the servers' page, the servers that aren't allowed: in one that is, it is the user who has no access.
    if (kind === "server" && listed) continue;
    const row = rows.get(id) ?? { id, name: null, lastAt: 0, about: new Set<string>(), tried: new Set<AccessList>() };
    if (t.personal) row.tried.add("personal");
    else if (t.guildId) row.tried.add(listed ? "users" : "everyServer");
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
        {kind === "user" ? "These users tried to start the activity in the last 30 days and do not have access there." : "The activity was opened in these servers in the last 30 days, and they do not have access."}
      </p>
      <ul className="waiting-list">
        {[...rows.values()].slice(0, 20).map((r) => (
          <li key={r.id}>
            <div>
              <strong>{r.name ?? (kind === "user" ? "Unknown user" : "Unknown server")}</strong> <span className="mono muted small">{r.id}</span>
              <div className="muted small">{kind === "server" ? `Opened by ${several(r.about)}` : r.about.size ? `Tried in ${several(r.about)}` : "Last tried"} · {dayTime(r.lastAt)}</div>
            </div>
            {kind === "user" ? <UserAccess access={access} id={r.id} name={r.name ?? r.id} tried={[...r.tried]} /> : <ServerAccess access={access} id={r.id} name={r.name ?? r.id} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The page's line on who may start the activity, with the way to where that is decided. */
export function AccessNote({ access, kind }: { access: AccessState; kind: "user" | "server" }) {
  const a = access.lists;
  if (!a) return null;
  const settings = <a href="#settings/access">Access settings</a>;
  if (kind === "server") {
    const n = a.servers?.length ?? 0;
    const chats = { off: "", everyone: "In personal chats, everyone can start it.", members: "In personal chats, members of the allowed servers can start it.",
      users: a.personal?.length ? "In personal chats, selected users can start it." : "" }[a.personalChats];
    return (
      <p className="muted small page-note">
        {!a.servers ? "The activity can be used in every server. "
          : <>
            {n === 0 ? "No servers are allowed yet. " : `${n} allowed ${n === 1 ? "server" : "servers"}. `}
            {n === 0 && !a.everyServer?.length ? "The activity cannot be started in a server. "
              : `In Discord servers, the activity can only be started ${n === 0 ? "by users allowed in every server" : n === 1 ? "in this one" : "in these"}${n > 0 && a.everyServer?.length ? ", or anywhere by users allowed in every server" : ""}. `}
            {chats && `${chats} `}
          </>}
        {settings}
      </p>
    );
  }
  const n = (list: string[]) => `${list.length} ${list.length === 1 ? "user" : "users"}`;
  return (
    <p className="muted small page-note">
      {a.users ? `${n(a.users)} can start the activity in ${a.servers ? "the allowed servers" : "Discord servers"}. ` : `Everyone in ${a.servers ? "an allowed" : "a"} server can start the activity there. `}
      {a.everyServer?.length ? `${n(a.everyServer)} can start it in every server. ` : ""}
      {settings}
    </p>
  );
}
