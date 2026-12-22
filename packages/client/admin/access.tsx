import { useCallback, useEffect, useRef, useState } from "react";
import { api, NeedsConfirming, SignedOut } from "./api";
import type { AccessLists } from "./types";
import { dayTime } from "./format";
import { Icon } from "./icons";
import { listChanged } from "./Settings";

/**
 * Who may use the activity, changed from beside a user or a server: the Users
 * and Discord Servers pages. The lists themselves are under Settings, Access;
 * nothing here shows while access isn't limited to them.
 */
export interface AccessState {
  lists: AccessLists | null;
  /** Allow them, or take it back. What it would do to people watching is asked about first. */
  set: (kind: "user" | "server", id: string, name: string, allow: boolean) => void;
  busy: string | null;
  /** The question, while there is one, for the page to show. */
  dialog: React.ReactNode;
}

export function useAccess(onError: (e: unknown) => void): AccessState {
  const [lists, setLists] = useState<AccessLists | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ kind: "user" | "server"; id: string; name: string; allow: boolean; effects: string[] } | null>(null);
  useEffect(() => { api.access().then(setLists).catch(onError); }, [onError]);
  const put = useCallback((kind: "user" | "server", id: string, name: string, allow: boolean, confirmed = false) => {
    setBusy(id);
    api.setAccess(kind, id, allow, confirmed).then((next) => {
      setLists(next);
      setAsk(null);
      listChanged(kind, id, allow);
    }).catch((e: unknown) => {
      if (e instanceof NeedsConfirming) setAsk({ kind, id, name, allow, effects: e.effects });
      else {
        setAsk(null);
        onError(e);
        // Changed elsewhere since the page was opened: as it is now.
        if (!(e instanceof SignedOut)) api.access().then(setLists).catch(() => {});
      }
    }).finally(() => setBusy(null));
  }, [onError]);
  const dialog = ask && (
    <Ask title={ask.allow ? `Allow ${ask.name}?` : `Remove access for ${ask.name}?`} effects={ask.effects} busy={busy !== null}
      yes={ask.allow ? "Allow" : "Remove access"} onYes={() => put(ask.kind, ask.id, ask.name, ask.allow, true)} onNo={() => setAsk(null)} />
  );
  return { lists, set: put, busy, dialog };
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

/** Allowed or not, and the button that changes it. Nothing while access isn't limited. */
export function AccessControl({ access, kind, id, name }: { access: AccessState; kind: "user" | "server"; id: string; name: string }) {
  if (!access.lists?.on) return null;
  const on = (kind === "user" ? access.lists.users : access.lists.servers).includes(id);
  const waiting = access.busy === id;
  return (
    <span className="access-control" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {on && <span className="badge good"><Icon name="check" size={13} /> Allowed</span>}
      <button type="button" className={on ? "link access-remove" : "ghost small-button"} disabled={waiting}
        aria-label={`${on ? "Remove access for" : "Allow"} ${name}`} onClick={() => access.set(kind, id, name, !on)}>
        {waiting ? "Saving…" : on ? "Remove" : "Allow"}
      </button>
    </span>
  );
}

/** Those who tried to use the activity and weren't allowed, newest first, for allowing from here. */
export function TurnedAway({ access, kind }: { access: AccessState; kind: "user" | "server" }) {
  const tried = access.lists?.on ? access.lists.turnedAway : [];
  const rows = new Map<string, { id: string; name: string | null; lastAt: number; about: Set<string> }>();
  for (const t of tried) {
    const id = kind === "user" ? t.userId : t.guildId;
    if (!id) continue;
    const row = rows.get(id) ?? { id, name: null, lastAt: 0, about: new Set<string>() };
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
        {kind === "user" ? "These users tried to open the activity in the last 30 days and do not have access." : "The activity was opened in these servers in the last 30 days, and they do not have access."}
      </p>
      <ul className="waiting-list">
        {[...rows.values()].slice(0, 20).map((r) => (
          <li key={r.id}>
            <div>
              <strong>{r.name ?? (kind === "user" ? "Unknown user" : "Unknown server")}</strong> <span className="mono muted small">{r.id}</span>
              <div className="muted small">{kind === "server" ? `Opened by ${several(r.about)}` : r.about.size ? `Tried in ${several(r.about)}` : "Last tried"} · {dayTime(r.lastAt)}</div>
            </div>
            <AccessControl access={access} kind={kind} id={r.id} name={r.name ?? r.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The page's line on who may use the activity, with the way to where that is decided. */
export function AccessNote({ access, kind }: { access: AccessState; kind: "user" | "server" }) {
  if (!access.lists) return null;
  if (!access.lists.on) {
    return <p className="muted small page-note">Everyone can use the activity. To choose which {kind === "user" ? "users" : "servers"} can use it, <a href="#settings/access">limit access in Settings</a>.</p>;
  }
  const n = (kind === "user" ? access.lists.users : access.lists.servers).length;
  const word = kind === "user" ? (n === 1 ? "user" : "users") : n === 1 ? "server" : "servers";
  return (
    <p className="muted small page-note">
      {n} allowed {word}. {kind === "user" ? "They can start the activity anywhere. Members of allowed servers do not need to be added." : "Every member of an allowed server can start the activity there."}{" "}
      <a href="#settings/access">Access settings</a>
    </p>
  );
}
