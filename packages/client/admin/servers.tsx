/**
 * Who can start the activity in each Discord server: everyone in it, or users
 * of its own. The list of servers under Settings, one server from the Discord
 * Servers page, and adding users to several at once from either.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";
import { Ids, useKnown } from "./ids";
import { between, changeRules, hoursWrong, type Hours, type RuleChanges, type Rules } from "./rules";

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** One of a few, side by side. */
export function Segments<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void;
}) {
  return (
    <span className="segments" role="radiogroup" aria-label={label}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const to = (options.findIndex((o) => o.value === value) + step + options.length) % options.length;
        onChange(options[to].value);
        (e.currentTarget.children[to] as HTMLElement).focus();
      }}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} onClick={() => { if (o.value !== value) onChange(o.value); }}>{o.label}</button>
      ))}
    </span>
  );
}
const WHO = [{ value: "everyone" as const, label: "Everyone" }, { value: "users" as const, label: "Selected users" }];

/** What the switch begins with, for the number to be changed. */
const FIRST_HOURS = "72";
/** How long a session may run in a server with users of its own: not limited, until it is switched on. */
function TimeLimit({ name, hours, onChange }: { name: string; hours: string | undefined; onChange: (hours: string | undefined) => void }) {
  const on = hours !== undefined;
  return (
    <div className="server-limit">
      <span><strong>Session time limit</strong><span className="muted small">{on ? "Sessions end after this time and must be restarted." : "Sessions in this server have no time limit."}</span></span>
      {on && (
        <span className="set-number">
          <input inputMode="numeric" value={hours} aria-label={`Session time limit in ${name}, in hours`} aria-invalid={hoursWrong(hours) || undefined} onChange={(e) => onChange(e.target.value.trim())} />
          <span className="muted">hours</span>
        </span>
      )}
      <button type="button" role="switch" aria-checked={on} aria-label={`Session time limit in ${name}`} className={`switch${on ? " on" : ""}`} onClick={() => onChange(on ? undefined : FIRST_HOURS)}>
        <span className="switch-knob" /><span className="switch-word">{on ? "On" : "Off"}</span>
      </button>
    </div>
  );
}

const noUsers = (beyond: boolean) => (beyond ? "No users yet. Only users with additional access can start the activity in this server."
  : "No users yet. No one can start the activity in this server until you add one.");

/** Past this many servers the list has a search, and scrolls. */
const SEARCH_FROM = 8;

/**
 * The servers and their users. `servers`: the ones listed; `limited`: the
 * activity is only available in them, so that each is either everybody's or
 * its users'. Without that the list is of the servers that have users of
 * their own, and every other is everybody's.
 */
export function ServerList({ id, servers, limited, rules, hours, beyond, empty, onServers, onRules, onHours }: {
  id: string; servers: string[]; limited: boolean; rules: Rules; empty?: string;
  /** How long one may run in each server with users of its own; one that isn't in it has no limit. */
  hours: Hours; onHours: (hours: Hours) => void;
  /** Whether anybody can start it there with a list that has nobody on it: with additional access. */
  beyond: (server: string) => boolean;
  onServers: (servers: string[]) => void; onRules: (rules: Rules) => void;
}) {
  const known = useKnown("server");
  const [find, setFind] = useState("");
  const [several, setSeveral] = useState(false);
  /** Who was on a list before it was opened to everybody: there again if that is taken back. */
  const before = useRef(new Map<string, readonly string[]>());
  const timeBefore = useRef(new Map<string, string>());
  const nameOf = (server: string) => known.find((k) => k.id === server)?.name ?? null;
  // The search stays for as long as there is something in it.
  const search = servers.length >= SEARCH_FROM || !!find;
  const words = find.trim().toLowerCase();
  const shown = servers.filter((s) => !words || s.includes(words) || (nameOf(s) ?? "").toLowerCase().includes(words));
  const time = (server: string, n: string | undefined) => {
    const next = new Map(hours);
    if (n === undefined) next.delete(server); else next.set(server, n);
    onHours(next);
  };
  const put = (server: string, users: readonly string[] | null) => {
    const next = new Map(rules);
    if (users) {
      next.set(server, users);
      if (!rules.has(server) && timeBefore.current.has(server)) time(server, timeBefore.current.get(server));
    } else {
      before.current.set(server, rules.get(server) ?? []);
      next.delete(server);
      // Everybody's, it has no limit: there again with its users if that is taken back.
      const n = hours.get(server);
      if (n !== undefined) { timeBefore.current.set(server, n); time(server, undefined); }
    }
    onRules(next);
  };
  return (
    <div className="server-list">
      {search && (
        <label className="server-find"><Icon name="search" size={15} />
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Search ${servers.length} servers`} aria-label="Search the listed servers" />
        </label>
      )}
      {servers.length === 0 ? <p className="muted small">{empty}</p> : (
        <ul className={`server-rules${servers.length >= SEARCH_FROM ? " long" : ""}`}>
          {shown.map((server) => {
            const name = nameOf(server) ?? "Unknown server";
            const users = rules.get(server);
            return (
              <li key={server}>
                <div className="server-rule">
                  <span className="server-name"><Icon name="places" size={16} /><span><strong>{name}</strong><span className="mono muted">{server}</span></span></span>
                  {limited && (
                    <Segments label={`Who can start the activity in ${name}`} value={users ? "users" : "everyone"} options={WHO}
                      onChange={(v) => put(server, v === "users" ? before.current.get(server) ?? [] : null)} />
                  )}
                  <button type="button" className="server-remove" aria-label={`Remove ${name}`} title="Remove" onClick={() => {
                    if (limited) onServers(servers.filter((s) => s !== server));
                    else put(server, null);
                  }}><Icon name="close" size={14} /></button>
                </div>
                {users && (
                  <div className="server-users">
                    <Ids id={`${id}-${server}`} of="user" value={users.join(",")} empty={noUsers(beyond(server))}
                      onChange={(v) => put(server, v.split(",").filter(Boolean))} />
                    <TimeLimit name={name} hours={hours.get(server)} onChange={(n) => time(server, n)} />
                  </div>
                )}
              </li>
            );
          })}
          {shown.length === 0 && <li className="muted small server-none">No servers match</li>}
        </ul>
      )}
      <div className="server-tools">
        <Ids id={id} of="server" value={servers.join(",")} list={false} onChange={(v) => {
          const next = v.split(",").filter(Boolean);
          if (limited) onServers(next);
          else onRules(changeRules(rules, Object.fromEntries(next.filter((s) => !rules.has(s)).map((s) => [s, { limit: true }]))));
        }} />
        {servers.length > 1 && <button type="button" className="ghost" onClick={() => setSeveral(true)}><Icon name="users" size={15} />Manage users across servers</button>}
      </div>
      {several && (
        <SeveralServers servers={servers} rules={rules} nameOf={nameOf} apply="Apply" onClose={() => setSeveral(false)}
          onApply={(changes) => { onRules(changeRules(rules, changes)); setSeveral(false); }} />
      )}
    </div>
  );
}

const WHERE = [{ value: "every" as const, label: "Every server" }, { value: "some" as const, label: "Selected servers" }];

/**
 * Users with access besides what the servers' own rules give: each in every
 * server, or in the ones chosen for them. One list for both, so that there is
 * one place to look a person up.
 */
export function UserList({ id, every, some, empty, onChange }: {
  id: string; every: readonly string[]; some: Rules; empty?: string;
  onChange: (every: readonly string[], some: Rules) => void;
}) {
  const known = useKnown("user");
  const [find, setFind] = useState("");
  /** The servers chosen for one before they were given every one: there again if that is taken back. */
  const before = useRef(new Map<string, readonly string[]>());
  const nameOf = (user: string) => known.find((k) => k.id === user)?.name ?? null;
  const users = [...new Set([...every, ...some.keys()])].sort((a, b) => (nameOf(a) ?? a).localeCompare(nameOf(b) ?? b));
  const search = users.length >= SEARCH_FROM || !!find;
  const words = find.trim().toLowerCase();
  const shown = users.filter((u) => !words || u.includes(words) || (nameOf(u) ?? "").toLowerCase().includes(words));
  const without = (user: string) => { const next = new Map(some); next.delete(user); return next; };
  const put = (user: string, servers: readonly string[] | "every" | null) => {
    if (servers === "every") before.current.set(user, some.get(user) ?? []);
    const others = every.filter((u) => u !== user);
    onChange(servers === "every" ? [...others, user] : others, Array.isArray(servers) ? new Map(some).set(user, servers) : without(user));
  };
  return (
    <div className="server-list">
      {search && (
        <label className="server-find"><Icon name="search" size={15} />
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Search ${users.length} users`} aria-label="Search the listed users" />
        </label>
      )}
      {users.length === 0 ? <p className="muted small">{empty}</p> : (
        <ul className={`server-rules${users.length >= SEARCH_FROM ? " long" : ""}`}>
          {shown.map((user) => {
            const name = nameOf(user) ?? "Unknown user";
            const all = every.includes(user);
            return (
              <li key={user}>
                <div className="server-rule">
                  <span className="server-name"><Icon name="users" size={16} /><span><strong>{name}</strong><span className="mono muted">{user}</span></span></span>
                  <Segments label={`Where ${name} can start the activity`} value={all ? "every" : "some"} options={WHERE}
                    onChange={(v) => put(user, v === "every" ? "every" : before.current.get(user) ?? [])} />
                  <button type="button" className="server-remove" aria-label={`Remove ${name}`} title="Remove" onClick={() => put(user, null)}><Icon name="close" size={14} /></button>
                </div>
                {!all && (
                  <div className="server-users">
                    <Ids id={`${id}-${user}`} of="server" value={(some.get(user) ?? []).join(",")} empty="No servers selected yet. Add the servers in which this user can start the activity."
                      onChange={(v) => put(user, v.split(",").filter(Boolean))} />
                  </div>
                )}
              </li>
            );
          })}
          {shown.length === 0 && <li className="muted small server-none">No users match</li>}
        </ul>
      )}
      <div className="server-tools">
        <Ids id={id} of="user" value={users.join(",")} list={false} onChange={(v) => {
          const next = new Map(some);
          for (const user of v.split(",").filter(Boolean)) if (!users.includes(user)) next.set(user, []);
          onChange(every, next);
        }} />
      </div>
    </div>
  );
}

/** Users put on the lists of any number of servers, or taken off them, at once. */
export function SeveralServers({ servers, rules, nameOf, apply, busy, onApply, onClose }: {
  servers: string[]; rules: Rules; nameOf: (server: string) => string | null; apply: string; busy?: boolean;
  onApply: (changes: RuleChanges) => void; onClose: () => void;
}) {
  const [doing, setDoing] = useState<"add" | "remove">("add");
  const [users, setUsers] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [find, setFind] = useState("");
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const listed = users.split(",").filter(Boolean);
  // Off a list there isn't, nobody can be taken.
  const possible = doing === "add" ? servers : servers.filter((s) => rules.has(s));
  const search = possible.length >= SEARCH_FROM || !!find;
  const words = find.trim().toLowerCase();
  const shown = possible.filter((s) => !words || s.includes(words) || (nameOf(s) ?? "").toLowerCase().includes(words));
  const picked = possible.filter((s) => chosen.has(s));
  const open = picked.filter((s) => !rules.has(s));
  const all = shown.length > 0 && shown.every((s) => chosen.has(s));
  const pick = (some: string[], on: boolean) => setChosen((was) => { const next = new Set(was); for (const s of some) if (on) next.add(s); else next.delete(s); return next; });
  return (
    <dialog ref={ref} className="ask wide" aria-labelledby={`${id}-title`} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="ask-head">
        <strong id={`${id}-title`}>Manage users across servers</strong>
        <Segments label="What to do" value={doing} options={[{ value: "add", label: "Add" }, { value: "remove", label: "Remove" }]} onChange={setDoing} />
      </div>
      <p>{doing === "add" ? "The selected users will be able to start the activity in the selected servers." : "The selected users will be removed from the lists of the selected servers."}</p>
      <h5>Users</h5>
      <Ids id={`${id}-users`} of="user" value={users} empty="No users selected" onChange={setUsers} />
      <div className="pick-head">
        <h5>Servers{picked.length > 0 && <span className="muted"> · {picked.length} selected</span>}</h5>
        {possible.length > 1 && <button type="button" className="link" onClick={() => pick(shown, !all)}>{all ? "Clear selection" : words ? "Select all shown" : "Select all"}</button>}
      </div>
      {possible.length === 0 ? <p>No server is restricted to selected users.</p> : (
        <>
          {search && (
            <label className="server-find"><Icon name="search" size={15} />
              <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search servers" aria-label="Search servers" />
            </label>
          )}
          <div className="choose-places scrolls">
            {shown.map((s) => {
              const n = rules.get(s)?.length;
              return (
                <label key={s} className="choose-place">
                  <input type="checkbox" checked={chosen.has(s)} onChange={(e) => pick([s], e.target.checked)} />
                  <span className="pick-server"><strong>{nameOf(s) ?? s}</strong><span className="muted small">{n === undefined ? "Everyone" : n === 0 ? "No users" : many(n, "user")}</span></span>
                </label>
              );
            })}
            {shown.length === 0 && <p className="filter-none">No servers match</p>}
          </div>
        </>
      )}
      {doing === "add" && open.length > 0 && (
        <p className="ask-note"><Icon name="info" size={16} /><span>{open.length === picked.length && picked.length === 1 ? "This server is" : open.length === picked.length ? "These servers are" : `${open.length} of these servers ${open.length === 1 ? "is" : "are"}`} currently open to everyone, and will be restricted to the selected users.</span></p>
      )}
      <div className="set-asks-buttons">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy || !listed.length || !picked.length}
          onClick={() => onApply(Object.fromEntries(picked.map((s) => [s, doing === "add" ? { limit: true, add: listed } : { remove: listed }])))}>{busy ? "Saving…" : apply}</button>
      </div>
    </dialog>
  );
}

/** One server's own: everyone, or which users. */
export function OneServer({ server, name, rules, hours, beyond, busy, onSave, onClose }: {
  server: string; name: string; rules: Rules; hours: number | undefined; beyond: boolean; busy: boolean; onSave: (changes: RuleChanges) => void; onClose: () => void;
}) {
  const was = rules.get(server);
  const [who, setWho] = useState<"everyone" | "users">(was ? "users" : "everyone");
  const [users, setUsers] = useState(was?.join(",") ?? "");
  const [time, setTime] = useState(hours === undefined ? undefined : String(hours));
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const now = users.split(",").filter(Boolean);
  const { add, remove } = between(was ?? [], now);
  const wrong = who === "users" && time !== undefined && hoursWrong(time);
  const timed = time !== (hours === undefined ? undefined : String(hours));
  const changed = who === "everyone" ? !!was : !was || add.length > 0 || remove.length > 0 || timed;
  return (
    <dialog ref={ref} className="ask wide" aria-labelledby={`${id}-title`} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <strong id={`${id}-title`}>Access in {name}</strong>
      <p>Choose who can start the activity in this server. Once started, it is open to everyone in the same channel.</p>
      <div className="ask-who"><Segments label="Who can start the activity" value={who} options={WHO} onChange={setWho} /></div>
      {who === "users" && <Ids id={`${id}-users`} of="user" value={users} empty={noUsers(beyond)} onChange={setUsers} />}
      {who === "users" && <TimeLimit name={name} hours={time} onChange={setTime} />}
      {wrong && <p className="error small" role="alert">Enter a time limit from 1 to 720 hours</p>}
      <div className="set-asks-buttons">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy || !changed || wrong}
          onClick={() => onSave({ [server]: who === "everyone" ? { limit: false } : { limit: true, add, remove, ...(timed ? { hours: time === undefined ? null : Number(time) } : {}) } })}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </dialog>
  );
}
