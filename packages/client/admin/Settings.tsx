import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, NeedsConfirming, NotSaved, SignedOut } from "./api";
import type { AccessList, ConfigView, HistorySummary, SettingField, TrimCounts, PlexKind } from "./types";
import { bytes, dateTime } from "./format";
import { usePlaceNames } from "./names";
import { Icon } from "./icons";
import { intoStrip } from "./strip";
import { NewPassword } from "./SignIn";
import { applies, whoCanStart, withChoices } from "./who";
import { Ids } from "./ids";
import { PlexItems } from "./plex-items";
import { changeHours, hoursText, readHours, type Hours, beyondIn, changeRules, readRules, rulesText, type RuleChanges } from "./rules";
import { ServerList, UserList } from "./servers";

/** The page's own group, beside the server's: what concerns the dashboard itself. */
const DASHBOARD = { id: "dashboard", title: "Dashboard", about: "Your password, and the history this dashboard keeps." };

/**
 * What has been changed and not yet saved, by setting. Kept outside the page,
 * so looking something up on another one doesn't lose it.
 */
let unsaved: Record<string, string> = {};

const ACCESS_LIST: Record<AccessList, string> = { servers: "ALLOWED_GUILD_IDS", everyServer: "ANY_SERVER_USER_IDS", personal: "PERSONAL_CHAT_USER_IDS" };

/** A user or server allowed, or not any more, from another page: so in a list being changed here and not yet saved. */
export function listChanged(id: string, lists: Partial<Record<AccessList, boolean>>): void {
  for (const [list, allow] of Object.entries(lists)) {
    const name = ACCESS_LIST[list as AccessList];
    if (unsaved[name] === undefined) continue;
    const others = unsaved[name].split(",").filter((x) => x && x !== id);
    unsaved = { ...unsaved, [name]: (allow ? [...others, id] : others).join(",") };
  }
}

/** The same of the servers' own lists of users. `saved`: as they are now, for a server the draft had opened to everyone. */
export function rulesChanged(changes: RuleChanges, saved: Record<string, string[]>): void {
  if (unsaved.SERVER_SESSION_HOURS !== undefined) unsaved = { ...unsaved, SERVER_SESSION_HOURS: hoursText(changeHours(readHours(unsaved.SERVER_SESSION_HOURS), changes)) };
  if (unsaved.SERVER_USER_IDS === undefined) return;
  const draft = new Map(readRules(unsaved.SERVER_USER_IDS));
  for (const server of Object.keys(changes)) if (!draft.has(server) && saved[server]) draft.set(server, saved[server]);
  unsaved = { ...unsaved, SERVER_USER_IDS: rulesText(changeRules(draft, changes)) };
}

/** …and of the servers a user has besides. */
export function userServersChanged(changes: RuleChanges): void {
  if (unsaved.USER_SERVER_IDS !== undefined) unsaved = { ...unsaved, USER_SERVER_IDS: rulesText(changeRules(readRules(unsaved.USER_SERVER_IDS), changes)) };
}

/** The setting shown and changed with this one, in the same place: the allowed servers' own users, and the servers of those with additional access. */
const besideName = (s: SettingField, valueOf: (name: string) => string) =>
  (s.name === "ALLOWED_GUILD_IDS" && valueOf("LIMIT_SERVERS") === "on" ? "SERVER_USER_IDS" : s.name === "ANY_SERVER_USER_IDS" ? "USER_SERVER_IDS" : null);
/** Each server's time limit is with its own users, wherever those are shown. */
const HOURS_BY_SERVER = "SERVER_SESSION_HOURS";
const withHours = (s: SettingField, valueOf: (name: string) => string) => s.name === (valueOf("LIMIT_SERVERS") === "on" ? "ALLOWED_GUILD_IDS" : "SERVER_USER_IDS");
/** Not on a line of its own: the servers' own users are with the allowed servers, where only those are. */
export const shownElsewhere = (s: SettingField, valueOf: (name: string) => string) =>
  s.name === "USER_SERVER_IDS" || s.name === HOURS_BY_SERVER || (s.name === "SERVER_USER_IDS" && valueOf("LIMIT_SERVERS") === "on");
export interface Beside { field: SettingField; value: string; draft: string | undefined; error: string | undefined; onChange: (value: string) => void }
interface Of {
  field: (name: string) => SettingField | undefined; valueOf: (name: string) => string;
  draft: Record<string, string>; errors: Record<string, string>; change: (s: SettingField, value: string) => void;
}
export const besideOf = (s: SettingField, of: Of) => shownWith(besideName(s, of.valueOf), of);
export const hoursOf = (s: SettingField, of: Of) => shownWith(withHours(s, of.valueOf) ? HOURS_BY_SERVER : null, of);
function shownWith(name: string | null, of: Of): Beside | undefined {
  const field = name ? of.field(name) : undefined;
  return field && { field, value: of.valueOf(field.name), draft: of.draft[field.name], error: of.errors[field.name], onChange: (v) => of.change(field, v) };
}
/** Whether anybody can start it in a server beyond its own list. */
export const beyondOf = (valueOf: (name: string) => string) => beyondIn(valueOf("ANY_SERVER_USER_IDS").split(",").filter(Boolean), readRules(valueOf("USER_SERVER_IDS")));

/** Every setting's explanation shown at once, kept in this browser. */
const HELP = "theater-settings-help";
export function useAllHelp(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => { try { return localStorage.getItem(HELP) === "1"; } catch { return false; } });
  return [on, (next) => {
    setOn(next);
    try { if (next) localStorage.setItem(HELP, "1"); else localStorage.removeItem(HELP); } catch { /* for this visit */ }
  }];
}
export function AllHelp({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className={`ghost help-all${on ? " on" : ""}`} aria-pressed={on} onClick={() => onChange(!on)}>
      <Icon name="help" size={16} />{on ? "Hide descriptions" : "Show descriptions"}
    </button>
  );
}

export type Tried = { busy: true } | { busy: false; ok: boolean; text: string };

/** What a field left empty comes to, in words. */
function standardOf(s: SettingField): string | null {
  if (s.whenEmpty) return s.whenEmpty;
  if (s.standard === undefined || s.standard === "") return null;
  if (s.type === "switch") return s.standard ? "On" : "Off";
  if (s.type === "choice") return s.choices?.find((c) => c.value === s.standard)?.label ?? null;
  return `${s.standard}${s.type === "size" ? " GB" : s.unit ? ` ${s.unit}` : ""}`;
}

/** Every setting of the bot, by group, changed while it runs. */
export function Settings({ onError, route }: { onError: (e: unknown) => void; route: string | null }) {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [draft, setDraftState] = useState<Record<string, string>>(unsaved);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tried, setTried] = useState<Record<string, Tried>>({});
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  /** What saving it would do to people, until that is answered. */
  const [effects, setEffects] = useState<string[] | null>(null);
  const [help, setHelp] = useAllHelp();

  const setDraft = useCallback((next: Record<string, string>) => {
    unsaved = next;
    setDraftState(next);
    setEffects(null);
  }, []);
  useEffect(() => {
    api.config().then((c) => {
      setConfig(c);
      // Changed here and since then saved the same from another page: nothing is left to save.
      const saved = new Map(c.groups.flatMap((g) => g.settings).map((s) => [s.name, s.value]));
      const left = Object.entries(unsaved).filter(([name, value]) => saved.get(name) !== value);
      if (left.length !== Object.keys(unsaved).length) setDraft(Object.fromEntries(left));
    }).catch(onError);
  }, [onError, setDraft]);
  const all = useMemo(() => config?.groups.flatMap((g) => g.settings) ?? [], [config]);
  const valueOf = (name: string) => draft[name] ?? all.find((s) => s.name === name)?.value ?? "";
  const field = (name: string) => all.find((s) => s.name === name);
  const inUse = (s: SettingField) => applies(s, field, valueOf);
  // What was typed into a field its switch has put away since isn't saved
  // with the rest, nor counted: nothing on the page would say what it was.
  const toSave = Object.fromEntries(Object.entries(draft).filter(([n]) => { const s = field(n); return !s || inUse(s); }));
  const changes = Object.keys(toSave).length;
  /** What was wrong with one its switch has put away since is no longer in the way. */
  const inTheWay = (name: string) => { const s = field(name); return !!errors[name] && (!s || inUse(s)); };
  useEffect(() => {
    if (!changes) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", ask);
    return () => removeEventListener("beforeunload", ask);
  }, [changes]);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 6000);
    return () => clearTimeout(t);
  }, [done]);

  /** The last field of each check: where its button and its answer go. */
  const checkAt = useMemo(() => new Map(all.filter((s) => s.check).map((s) => [s.check!, s.name])), [all]);
  if (!config) return <p className="empty">Loading…</p>;

  const change = (s: SettingField, value: string) => {
    // From what is kept rather than what was drawn: two changes can come before the page is drawn again.
    const next = { ...unsaved };
    // Back to what is saved: nothing to save.
    if (value === s.value) delete next[s.name];
    else next[s.name] = value;
    setDraft(next);
    if (errors[s.name]) setErrors(({ [s.name]: _gone, ...rest }) => rest);
  };
  const undo = (name: string) => {
    const { [name]: _gone, ...rest } = unsaved;
    setDraft(rest);
    setErrors(({ [name]: _wrong, ...others }) => others);
  };
  const tryOut = (check: string) => {
    setTried((t) => ({ ...t, [check]: { busy: true } }));
    api.checkConfig(check)
      .then((r) => setTried((t) => ({ ...t, [check]: { busy: false, ...r } })))
      .catch((e: unknown) => {
        if (e instanceof SignedOut) onError(e);
        setTried((t) => ({ ...t, [check]: { busy: false, ok: false, text: e instanceof Error ? e.message : String(e) } }));
      });
  };
  const save = (confirmed = false) => {
    setBusy(true);
    setDone(null);
    const [sent, before] = [toSave, unsaved];
    api.saveConfig(sent, confirmed).then((r) => {
      setConfig(r.config);
      // What was changed while it was being saved is still to be saved: set
      // to something else, or put back to what it had been.
      const left = Object.fromEntries(Object.entries(unsaved).filter(([name, value]) => before[name] !== value));
      for (const name of Object.keys(sent)) if (!(name in unsaved)) left[name] = field(name)?.value ?? "";
      setDraft(left);
      setErrors({});
      setDone(Object.keys(left).length ? "Saved. What you changed since is still to be saved." : "Saved. The changes are in effect.");
      // Whatever can be tried is, with its new value.
      const now = r.config.groups.flatMap((g) => g.settings);
      for (const check of new Set(now.filter((s) => r.changed.includes(s.name) && s.check && s.set).map((s) => s.check!))) tryOut(check);
    }).catch((e: unknown) => {
      if (e instanceof NeedsConfirming) setEffects(e.effects);
      else if (e instanceof NotSaved) {
        setErrors(e.errors);
        // To the first field that needs a look.
        const at = config.groups.find((g) => g.settings.some((s) => e.errors[s.name]));
        if (at && !find && at.id !== group) location.hash = `#settings/${at.id}`;
      } else onError(e);
    }).finally(() => setBusy(false));
  };

  /** After the saved ones were lost: these are right, and the activity may go by them. */
  const confirmAll = () => {
    setBusy(true);
    api.saveConfig({}, false, true).then((r) => {
      setConfig(r.config);
      setDone("Confirmed. The activity is open again.");
    }).catch(onError).finally(() => setBusy(false));
  };

  const groups = [...config.groups.map(({ id, title, about }) => ({ id, title, about })), DASHBOARD];
  const group = groups.find((g) => g.id === route)?.id ?? groups[0].id;
  const words = find.trim().toLowerCase();
  const of = { field, valueOf, draft, errors, change };
  const visible = (s: SettingField) => inUse(s) && !shownElsewhere(s, valueOf);
  // One shown with another is found by its name too.
  const matches = (s: SettingField) => [s, besideOf(s, of)?.field ?? [], hoursOf(s, of)?.field ?? []].flat().some((x) => `${x.label} ${x.name} ${x.help} ${x.steps?.join(" ") ?? ""}`.toLowerCase().includes(words));
  const row = (s: SettingField) => (
    <Row key={s.name} s={withChoices(s, valueOf)} help={help} under={!words && !!s.nested} beside={besideOf(s, of)} hours={hoursOf(s, of)} beyond={beyondOf(valueOf)} draft={draft[s.name]} error={errors[s.name]} onChange={(v) => change(s, v)} onUndo={() => undo(s.name)}
      onEnter={() => { if (changes && !busy) save(); }}
      test={s.check && checkAt.get(s.check) === s.name && all.some((o) => o.check === s.check && o.set)
        ? { result: tried[s.check], waiting: all.some((o) => o.check === s.check && draft[o.name] !== undefined), run: () => tryOut(s.check!) } : undefined} />
  );
  const shown = words ? config.groups.map((g) => ({ ...g, settings: g.settings.filter((s) => visible(s) && matches(s)) })).filter((g) => g.settings.length)
    : config.groups.filter((g) => g.id === group).map((g) => ({ ...g, settings: g.settings.filter(visible) }));
  const pending = (id: string) => config.groups.find((g) => g.id === id)?.settings.filter((s) => toSave[s.name] !== undefined).length ?? 0;
  const wrong = (id: string) => config.groups.find((g) => g.id === id)?.settings.some((s) => inTheWay(s.name)) ?? false;

  return (
    <>
      <div className="page-head with-action">
        <div>
          <h1>Settings</h1>
          <p className="muted">Changes take effect as soon as they are saved. No restart is needed.</p>
        </div>
        <div className="set-tools">
          <AllHelp on={help} onChange={setHelp} />
          <label className="set-find">
            <Icon name="search" size={16} />
            <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a setting" aria-label="Find a setting" />
          </label>
        </div>
      </div>

      {config.missing.length > 0 && (
        <div className="set-setup" role="status">
          <Icon name="alert" size={18} />
          <div>
            <strong>Setup is not complete</strong>
            <p>The activity opens once these settings are filled in: {config.missing.map((n) => all.find((s) => s.name === n)?.label ?? n).join(", ")}.</p>
          </div>
          <a className="button" href="#setup">Continue setup</a>
        </div>
      )}

      {config.lost && (
        <div className="set-setup" role="status">
          <Icon name="alert" size={18} />
          <div>
            <strong>The saved settings could not be read</strong>
            <p>The activity is paused. Check that every setting is correct, including who is allowed under Access, then confirm to open it again.</p>
          </div>
          <button type="button" disabled={busy || changes > 0 || config.missing.length > 0} onClick={confirmAll}
            title={changes > 0 ? "Save the changes first" : undefined}>Confirm settings</button>
        </div>
      )}

      <div className="set-layout">
        <nav className="set-nav" aria-label="Setting groups">
          {groups.map((g) => (
            <a key={g.id} ref={!words && g.id === group ? intoStrip : undefined} href={`#settings/${g.id}`} aria-current={!words && g.id === group ? "page" : undefined}
              className={!words && g.id === group ? "on" : undefined} onClick={() => setFind("")}>
              {g.title}
              {wrong(g.id) ? <span className="set-mark bad" title="Needs attention" /> : pending(g.id) > 0 ? <span className="set-mark" title="Unsaved changes" /> : null}
            </a>
          ))}
        </nav>
        <div className="set-groups">
          {words && shown.length === 0 && <section className="card"><p className="muted">No settings match.</p></section>}
          {shown.map((g) => (
            <section key={g.id} className="card set-card">
              <h3>{g.title}</h3>
              <p className="muted small set-about">{g.about}</p>
              {g.id === "access" && !words && <WhoCanStart valueOf={valueOf} />}
              {g.settings.map((s) => (
                <Fragment key={s.name}>
                  {s.section && !words && <h4 className="set-section">{s.section}</h4>}
                  {row(s)}
                </Fragment>
              ))}
            </section>
          ))}
          {!words && group === "streaming" && <CodecMarks onError={onError} />}
          {!words && group === "dashboard" && (
            <>
              <Password setAt={config.passwordSetAt} onError={onError} />
              <DeleteHistory onError={onError} />
            </>
          )}
        </div>
      </div>

      {changes > 0 && effects ? (
        <div className="set-save asks" role="alertdialog" aria-labelledby="set-asks">
          <div>
            <strong id="set-asks">Before you save</strong>
            {effects.map((e) => <p key={e}>{e}</p>)}
          </div>
          <div className="set-asks-buttons">
            <button className="ghost" type="button" disabled={busy} onClick={() => setEffects(null)}>Cancel</button>
            <button type="button" disabled={busy} onClick={() => save(true)}>{busy ? "Saving…" : "Save anyway"}</button>
          </div>
        </div>
      ) : (changes > 0 || done) && (
        <div className="set-save" role="status">
          {changes > 0 ? (
            <>
              <span>{Object.keys(errors).some(inTheWay) ? <span className="error">Some settings need attention</span> : `${changes} unsaved ${changes === 1 ? "change" : "changes"}`}</span>
              <button className="ghost" type="button" disabled={busy} onClick={() => { setDraft({}); setErrors({}); }}>Discard</button>
              <button type="button" disabled={busy} onClick={() => save()}>{busy ? "Saving…" : "Save changes"}</button>
            </>
          ) : <span className="set-ok"><Icon name="check" size={16} /> {done}</span>}
        </div>
      )}
    </>
  );
}

/** Who can start the activity with the settings as they stand on the page, saved or not. */
export function WhoCanStart({ valueOf }: { valueOf: (name: string) => string }) {
  const names = usePlaceNames();
  return (
    <div className="who" role="status">
      <h4>Access summary</h4>
      <dl>
        {whoCanStart(valueOf, names.guild).map((r) => (
          <div key={r.place} className={r.fix ? "who-row nobody" : "who-row"}>
            <dt><Icon name={r.place === "chat" ? "chat" : r.place === "other" ? "globe" : "places"} size={16} />{r.where}</dt>
            <dd>{r.who}{r.fix && <span className="who-fix"> · {r.fix}</span>}</dd>
          </div>
        ))}
      </dl>
      <p className="muted small">Once the activity has started, everyone else in the same place can join.</p>
    </div>
  );
}

export function Row({ s, help, under, beside, hours, beyond, draft, error, onChange, onUndo, onEnter, test }: {
  s: SettingField;
  /** Every explanation is shown; this one's own button still closes it. */
  help: boolean;
  /** Belongs to the switch over it, and stands in under it. */
  under?: boolean;
  beside?: Beside;
  /** The servers' own time limits, for the setting they are shown with. */
  hours?: Beside;
  /** Whether anybody can start it in a server beyond its own list. */
  beyond: (server: string) => boolean;
  draft: string | undefined;
  error: string | undefined;
  onChange: (value: string) => void;
  onUndo: () => void;
  onEnter: () => void;
  /** `run`: a button that tries it; without one, only how it went. */
  test?: { result: Tried | undefined; waiting: boolean; run?: () => void };
}) {
  /** Opened or closed on its own, until all of them are shown or hidden again. */
  const [own, setOwn] = useState<boolean | null>(null);
  const [all, setAll] = useState(help);
  if (all !== help) {
    setAll(help);
    setOwn(null);
  }
  const info = own ?? help;
  const id = `set-${s.name}`;
  const standard = standardOf(s);
  const wide = s.type === "ids" || s.type === "plex" || s.type === "paths" || s.type === "serverUsers";
  const wrong = error ?? beside?.error ?? hours?.error;
  const result = test?.result;
  return (
    <div className={`set-row${wide ? " wide" : s.type === "switch" ? " short" : ""}${under ? " under" : ""}${[draft, beside?.draft, hours?.draft].some((d) => d !== undefined) ? " changed" : ""}`}>
      <div className="set-label">
        <label htmlFor={id}>{s.label}{s.required && !s.set && draft === undefined && <span className="badge warn">Required</span>}</label>
        <button type="button" className="set-info" aria-expanded={info} aria-controls={`${id}-info`} aria-label={`Description of ${s.label}`}
          title={info ? "Hide description" : "Show description"} onClick={() => setOwn(!info)}>
          <Icon name="help" size={16} />
        </button>
      </div>
      <div className="set-control">
        <Control id={id} s={s} beside={beside} hours={hours} beyond={beyond} value={draft ?? s.value} draft={draft} onChange={onChange} onUndo={onUndo} onEnter={onEnter} />
        {test?.run && (
          <button type="button" className="ghost small-button" disabled={test.waiting || (result?.busy ?? false)} onClick={test.run}
            title={test.waiting ? "Save the changes first" : undefined}>{result?.busy ? "Testing…" : "Test"}</button>
        )}
      </div>
      {info && (
        <div className={`set-help${own ? " opened" : ""}`} id={`${id}-info`}>
          <p>{s.help}{s.link && !s.steps && <> <SettingLink link={s.link} /></>}</p>
          {s.steps && <ol className="set-help-steps">{s.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
          {s.steps && s.link && <p><SettingLink link={s.link} /></p>}
          <p className="set-help-more">
            {standard && !s.required && s.type !== "ids" && s.type !== "plex" && s.type !== "serverUsers" && <>{s.type === "switch" || s.type === "choice" ? "Default" : "When empty"}: {standard}. </>}
            Compose variable: <span className="mono">{s.name}</span>{beside && <>, with <span className="mono">{beside.field.name}</span> for the {s.of === "user" ? "servers of each user" : "users of each server"}</>}{hours && <>{beside ? " and " : ", with "}<span className="mono">{hours.field.name}</span> for the time limit of each server</>}.
            {s.compose === "used" && " Your compose file also sets this. Once it is changed here, the value saved here is used, and the line can be removed."}
            {s.compose === "overridden" && " Your compose file sets a different value, which is no longer used. The line can be removed."}
          </p>
        </div>
      )}
      {s.caution && <p className="set-caution"><Icon name="alert" size={16} /><span>{s.caution}</span></p>}
      {wrong && <p className="error small set-below" role="alert">{wrong}</p>}
      {!wrong && result && !result.busy && !test?.waiting && (
        <p className={`small set-below ${result.ok ? "set-ok" : "error"}`} role="status">
          <Icon name={result.ok ? "check" : "alert"} size={15} /> {result.text}
        </p>
      )}
    </div>
  );
}

function SettingLink({ link }: { link: NonNullable<SettingField["link"]> }) {
  return <a href={link.url} target="_blank" rel="noreferrer noopener">{link.text}</a>;
}

function Control({ id, s, beside, hours, beyond, value, draft, onChange, onUndo, onEnter }: {
  id: string; s: SettingField; beside?: Beside; hours?: Beside; beyond: (server: string) => boolean; value: string; draft: string | undefined;
  onChange: (value: string) => void; onUndo: () => void; onEnter: () => void;
}) {
  const enter = (e: React.KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); onEnter(); } };
  const standard = standardOf(s);
  const times = { hours: readHours(hours?.value ?? ""), onHours: (h: Hours) => hours?.onChange(hoursText(h)) };
  switch (s.type) {
    case "switch":
      return <Switch id={id} on={value === "on"} onChange={(on) => onChange(on ? "on" : "off")} />;
    case "choice":
      return (
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          {s.choices?.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      );
    case "secret":
      return (
        <input id={id} className="set-text mono" value={value} placeholder={s.whenEmpty ?? "Not set"} spellCheck={false} autoComplete="off"
          autoCapitalize="off" onChange={(e) => onChange(e.target.value)} onKeyDown={enter} />
      );
    case "serverUsers": {
      const rules = readRules(value);
      return <ServerList id={id} servers={[...rules.keys()]} limited={false} rules={rules} {...times} beyond={beyond} empty={s.whenEmpty} onServers={() => {}} onRules={(r) => onChange(rulesText(r))} />;
    }
    case "ids":
      if (beside && s.of === "user") {
        return <UserList id={id} every={value.split(",").filter(Boolean)} some={readRules(beside.value)} empty={s.whenEmpty}
          onChange={(every, some) => {
            if (every.join(",") !== value) onChange(every.join(","));
            if (rulesText(some) !== beside.value) beside.onChange(rulesText(some));
          }} />;
      }
      if (beside) {
        const [servers, rules, saved] = [value.split(",").filter(Boolean), readRules(beside.value), readRules(beside.field.value)];
        return <ServerList id={id} servers={servers} limited rules={rules} {...times} beyond={beyond} empty={s.whenEmpty} onRules={(r) => beside.onChange(rulesText(r))}
          onServers={(ids) => {
            onChange(ids.join(","));
            // Taken off, what was changed of its own users goes with it: nothing the page doesn't show is left to be saved.
            const [next, time, savedTime] = [new Map(rules), new Map(times.hours), readHours(hours?.field.value ?? "")];
            for (const gone of servers.filter((x) => !ids.includes(x))) {
              const [was, n] = [saved.get(gone), savedTime.get(gone)];
              if (was) next.set(gone, was); else next.delete(gone);
              if (n) time.set(gone, n); else time.delete(gone);
            }
            if (rulesText(next) !== rulesText(rules)) beside.onChange(rulesText(next));
            if (hoursText(time) !== hoursText(times.hours)) times.onHours(time);
          }} />;
      }
      return <Ids id={id} of={s.of === "user" ? "user" : "server"} value={value} empty={s.whenEmpty} onChange={onChange} />;
    case "plex":
      return <PlexItems id={id} of={s.of as PlexKind} value={value} empty={s.whenEmpty} onChange={onChange} />;
    case "paths":
      return <Paths id={id} value={value} empty={s.whenEmpty} onChange={onChange} />;
    case "number":
    case "size": {
      const unit = s.type === "size" ? "GB" : s.unit;
      const word = Object.entries(s.words ?? {})[0];
      const isWord = !!word && value.toLowerCase() === word[0];
      return (
        <span className="set-number">
          <input id={id} inputMode="decimal" value={isWord ? word[1] : value} readOnly={isWord} placeholder={String(s.standard ?? s.whenEmpty ?? "")}
            className={!s.standard && s.whenEmpty ? "long" : undefined} onChange={(e) => onChange(e.target.value)} onKeyDown={enter} />
          {unit && !isWord && <span className="muted">{unit}</span>}
          {word && <button type="button" className="ghost small-button" onClick={() => onChange(isWord ? String(s.standard ?? "") : word[0])}>{isWord ? "Set a number" : word[1]}</button>}
        </span>
      );
    }
    default:
      return (
        <input id={id} className="set-text" value={value} placeholder={s.placeholder ?? standard ?? ""} spellCheck={false} autoComplete="off"
          onChange={(e) => onChange(e.target.value)} onKeyDown={enter} />
      );
  }
}

export function Switch({ id, on, onChange }: { id?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button id={id} type="button" role="switch" aria-checked={on} className={`switch${on ? " on" : ""}`} onClick={() => onChange(!on)}>
      <span className="switch-knob" /><span className="switch-word">{on ? "On" : "Off"}</span>
    </button>
  );
}

/** Where Plex has the library, and where this container has it, folder by folder. */
function Paths({ id, value, empty, onChange }: { id: string; value: string; empty?: string; onChange: (v: string) => void }) {
  const pairs = value ? value.split(",").map((p) => { const [from = "", to = ""] = p.split("=>"); return { from, to }; }) : [];
  const put = (next: Array<{ from: string; to: string }>) => onChange(next.map((p) => `${p.from}=>${p.to}`).join(","));
  const edit = (i: number, part: Partial<{ from: string; to: string }>) => put(pairs.map((p, at) => (at === i ? { ...p, ...part } : p)));
  return (
    <div className="set-paths">
      {pairs.length === 0 && <p className="muted small">{empty}</p>}
      {pairs.length > 0 && <div className="set-pair-heads" aria-hidden="true"><span>Path in Plex</span><span>Path in this container</span></div>}
      {pairs.map((p, i) => (
        <div key={i} className="set-pair">
          <span className="set-pair-name" aria-hidden="true">Path in Plex</span>
          <input id={i === 0 ? id : undefined} value={p.from} spellCheck={false} placeholder="Path in Plex" aria-label="Path in Plex" onChange={(e) => edit(i, { from: e.target.value.replace(/,/g, "") })} />
          <Icon name="chevron" size={14} />
          <span className="set-pair-name" aria-hidden="true">Path in this container</span>
          <input value={p.to} spellCheck={false} placeholder="Path in this container" aria-label="Path in this container" onChange={(e) => edit(i, { to: e.target.value.replace(/,/g, "") })} />
          <button type="button" className="ghost small-button" onClick={() => put(pairs.filter((_, at) => at !== i))}>Remove</button>
        </div>
      ))}
      <button id={pairs.length ? undefined : id} type="button" className="ghost small-button" onClick={() => put([...pairs, { from: "", to: "" }])}>Add a folder</button>
    </div>
  );
}

// ─── The dashboard's own ─────────────────────────────────────────

function Password({ setAt, onError }: { setAt: number | null; onError: (e: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [changedAt, setChangedAt] = useState(setAt);
  const [done, setDone] = useState(false);
  return (
    <section className="card">
      <h3>Password</h3>
      <dl className="grid set-facts"><dt>Last changed</dt><dd>{changedAt ? dateTime(changedAt) : "Unknown"}</dd></dl>
      {!open ? (
        <p className="history-actions">
          <button className="ghost" type="button" onClick={() => { setOpen(true); setDone(false); }}>Change password</button>
          <span className="muted small">Every other browser is signed out.</span>
        </p>
      ) : (
        <NewPassword label="Change password" first={{ label: "Current password", type: "password", autoComplete: "current-password" }}
          onCancel={() => setOpen(false)} onSubmit={async (current, password) => {
            try {
              await api.changePassword(current, password);
            } catch (e) {
              if (e instanceof SignedOut) onError(e);
              throw e;
            }
            setOpen(false);
            setDone(true);
            setChangedAt(Date.now());
          }} />
      )}
      {done && <p className="note" role="status">The password was changed.</p>}
    </section>
  );
}

/**
 * Each device's record of what it couldn't play — a codec that failed to
 * decode, a picture it dropped frames on or that stuck — which keeps it on a
 * lighter stream of its own, re-encoded for it, until the record lapses (two
 * weeks at first). Cleared here for every device at once.
 */
function CodecMarks({ onError }: { onError: (e: unknown) => void }) {
  const [resetAt, setResetAt] = useState<number | null | undefined>(undefined);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { api.codecMarks().then((r) => setResetAt(r.resetAt)).catch(onError); }, [onError]);
  if (resetAt === undefined) return null;
  return (
    <section className="card">
      <h3>Playback checks on devices</h3>
      <p className="note">
        A device that cannot play a stream remembers it and receives a transcoded stream of its own. It tries again after two
        weeks, and each viewer can reset their own device under Settings in the activity.
      </p>
      <dl className="grid set-facts">
        <dt>Last reset for every device</dt><dd>{resetAt ? dateTime(resetAt) : "Never"}</dd>
      </dl>
      {!confirm ? (
        <p className="history-actions">
          <button className="ghost" type="button" onClick={() => { setDone(null); setConfirm(true); }}>Reset for every device</button>
          <span className="muted small">Every device tries everything again: those in a watch party now at once, the rest when they next join.</span>
        </p>
      ) : (
        <div className="confirm" role="alert">
          <p>
            Every device goes back to the streams everyone else gets. One that still can't play them is marked again after a
            few seconds of it, and is moved back to a re-encode of its own.
          </p>
          <div className="confirm-actions">
            <button className="danger" disabled={busy} onClick={() => {
              setBusy(true);
              api.resetCodecMarks().then((r) => {
                setResetAt(r.resetAt);
                setConfirm(false);
                setDone(r.told === 0 ? "Reset. Nobody is watching now: each device hears of it when it next joins."
                  : `Reset. The ${r.told === 1 ? "player" : `${r.told} players`} watching now ${r.told === 1 ? "was" : "were"} told at once.`);
              }).catch(onError).finally(() => setBusy(false));
            }}>{busy ? "Resetting…" : "Reset for every device"}</button>
            <button className="ghost" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
          </div>
        </div>
      )}
      {done && <p className="note" role="status">{done}</p>}
    </section>
  );
}

const MAX_DAYS = 3650;

/** Removing history that is old: looked at first, then done. */
function DeleteHistory({ onError }: { onError: (e: unknown) => void }) {
  const [summary, setSummary] = useState<HistorySummary | null>(null);
  /** No history is kept here (503), so there is none to delete. */
  const [none, setNone] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [days, setDays] = useState("365");
  const [preview, setPreview] = useState<TrimCounts | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOut) onError(e);
    else setWrong(e instanceof Error ? e.message : String(e));
  }, [onError]);
  const load = useCallback(() => api.historyFile().then((f) => setSummary(f.summary))
    .catch((e: unknown) => (e instanceof SignedOut ? onError(e) : setNone(true))), [onError]);
  useEffect(() => { load(); }, [load]);

  if (none) return null;
  if (!summary) return null;
  const n = Number(days);
  const valid = Number.isInteger(n) && n >= 1 && n <= MAX_DAYS;
  const nothing = preview && preview.plays + preview.events + preview.usage + preview.visits + preview.requests + preview.people === 0;
  return (
    <section className="card">
      <h3>Delete old history</h3>
      <p className="muted small set-about">
        The history holds {summary.plays} sessions in {bytes(summary.bytes)}. A copy can be downloaded under <a href="#system">System</a>.
      </p>
      <form className="toolbar set-facts" onSubmit={(e) => {
        e.preventDefault();
        setDone(null);
        setWrong(null);
        setBusy(true);
        api.historyFile(n).then((f) => { setSummary(f.summary); setPreview(f.trim); }).catch(fail).finally(() => setBusy(false));
      }}>
        <label>
          <span>Delete history older than (days)</span>
          <input type="number" min={1} max={MAX_DAYS} step={1} value={days} onChange={(e) => { setDays(e.target.value); setPreview(null); }} />
        </label>
        <button type="submit" className="ghost" disabled={!valid || busy}>Preview deletion</button>
      </form>
      {!valid && <p className="error small">A whole number of days, 1 to {MAX_DAYS}.</p>}
      {wrong && <p className="error small" role="alert">{wrong}</p>}
      {preview && (
        <div className="confirm" role="alert">
          {nothing ? <p>No history is older than {n} {n === 1 ? "day" : "days"} ({dateTime(preview.before)}). Nothing would be deleted.</p> : (
            <>
              <p>
                This deletes everything older than {n} {n === 1 ? "day" : "days"}, recorded before {dateTime(preview.before)}: <strong>{preview.plays} sessions</strong> with
                their viewers, streams and {preview.events} timeline events; {preview.usage} launches and joins;
                {" "}{preview.visits} visits; {preview.requests} requests; and {preview.people} users not seen since. Sessions in progress are kept.
              </p>
              <p><strong>This cannot be undone.</strong> Download the database first if you want to keep a copy.</p>
              <div className="confirm-actions">
                <button className="danger" disabled={busy} onClick={() => {
                  setBusy(true);
                  setWrong(null);
                  api.trim(n).then((r) => {
                    setPreview(null);
                    setDone(`Deleted ${r.plays} sessions, ${r.events} timeline events, ${r.usage} launches and joins, ${r.visits} visits, ${r.requests} requests `
                      + `and ${r.people} users. The database file was reduced from ${bytes(r.bytesBefore)} to ${bytes(r.bytesAfter)}.`);
                    return load();
                  }).catch(fail).finally(() => setBusy(false));
                }}>{busy ? "Deleting…" : "Delete permanently"}</button>
                <button className="ghost" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
      {done && <p className="note" role="status">{done}</p>}
    </section>
  );
}
