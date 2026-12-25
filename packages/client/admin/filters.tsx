/**
 * The filters over a list, as one bar: a field each, its name over what it is
 * set to, opening a menu of its own. Three kinds: one or several of some
 * choices, a range of a figure with the usual ones ready to pick, and dates.
 *
 * Every value is kept as the server takes it: "" for none, "a,b" for several,
 * "300-1800" for a range, either end left out where there is none.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";

export interface FilterOption {
  value: string;
  label: string;
  /** Beside it in the menu, quieter: how many there are. */
  note?: string;
  /** The colour it has in the list. */
  tone?: string;
}

/** Whether the bot was added to the server then: a filter of the sessions and of the visits. */
export const ADDED: FilterOption[] = [{ value: "yes", label: "Added" }, { value: "no", label: "Not added" }, { value: "unknown", label: "Not recorded", tone: "hollow" }];
export const ABOUT_ADDED = "Whether the bot was added to the server at the time, or only used there by members who have the app on their own Discord account. Personal chats are not included.";

/** What a range is of: its unit in words, and how many of what is kept one of it is. */
export interface RangeOf {
  unit: string;
  /** Seconds in a minute, bytes in a gigabyte. */
  scale?: number;
  presets: FilterOption[];
  max?: number;
}

/** One line of the bar, under a name of its own. `more`: only there once the rest are asked for. */
export function FilterRow({ name, more, children }: { name: string; more?: boolean; children: React.ReactNode }) {
  return (
    <div className={`filter-row${more ? " more" : ""}`} role="group" aria-label={`${name} filters`}>
      <span className="filter-row-name">{name}</span>
      <div className="filter-fields">{children}</div>
    </div>
  );
}

/** The field and its menu; what is in the menu is the kind's own. */
function Field({ label, text, set, onClear, menu, search }: {
  label: string; text: string; set: boolean; onClear: () => void;
  menu: (close: () => void) => React.ReactNode;
  /** The menu begins with a search, which takes the focus. */
  search?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = (back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  };
  // The one chosen, or the first.
  const enter = () => {
    const find = (what: string) => box.current?.querySelector<HTMLElement>(what);
    (search ? find("input") : find("[role=option][tabindex='0']") ?? find("[role=option]"))?.focus();
  };
  useEffect(() => {
    if (!open) return;
    enter();
    const outside = (e: PointerEvent) => { if (!field.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", outside);
    return () => removeEventListener("pointerdown", outside);
  }, [open]);
  const keys = (e: React.KeyboardEvent) => {
    const from = e.target as HTMLElement;
    const inSearch = from.matches("input[type=search]");
    // In the other fields the arrows are theirs.
    if (from.getAttribute("role") !== "option" && !(inSearch && e.key === "ArrowDown")) return;
    const all = [...box.current!.querySelectorAll<HTMLElement>("[role=option]")];
    const at = all.indexOf(from);
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to === null || !all.length) return;
    e.preventDefault();
    all[(to + all.length) % all.length].focus();
  };
  return (
    <div ref={field} className={`filter${set ? " set" : ""}${open ? " open" : ""}`}
      onKeyDown={(e) => { if (open && e.key === "Escape") { e.preventDefault(); close(true); } }}
      onBlur={(e) => { if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={button} type="button" className="filter-field" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} onKeyDown={(e) => {
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          if (open) enter();
          else setOpen(true);
        }}>
        <span className="filter-name">{label}</span>
        <span className="filter-value" title={set ? text : undefined}>{text}</span>
        <span className="filter-caret"><Icon name="chevron" size={14} /></span>
      </button>
      {set && (
        <button type="button" className="filter-clear" aria-label={`Clear the ${label.toLowerCase()} filter`} title="Clear" onClick={() => { onClear(); close(true); }}>
          <Icon name="close" size={13} />
        </button>
      )}
      {open && <div ref={box} id={id} className="filter-menu" role="dialog" aria-label={label} onKeyDown={keys}>{menu(() => close(true))}</div>}
    </div>
  );
}

function Option({ o, on, several, first, onPick }: { o: FilterOption; on: boolean; several?: boolean; first: boolean; onPick: () => void }) {
  return (
    <button type="button" role="option" aria-selected={on} tabIndex={first ? 0 : -1} onClick={onPick}>
      {several && <span className="filter-box">{on && <Icon name="check" size={12} />}</span>}
      {o.tone && <span className={`dot ${o.tone}`} />}
      <span className="filter-option">{o.label}</span>
      {o.note && <span className="muted small">{o.note}</span>}
      {!several && <span className="filter-check">{on && <Icon name="check" size={15} />}</span>}
    </button>
  );
}

const listOf = (value: string) => value.split(",").filter(Boolean);

/** Several choices in a few words: "Watched", "Watched, Engaged". */
export function chosenText(value: string, options: FilterOption[]): string {
  return listOf(value).map((v) => options.find((o) => o.value === v)?.label ?? v).join(", ");
}

/** One of some choices; `any` is what none of them is called. */
export function PickOne({ label, any, value, options, about, onChange }: {
  label: string; any: string; value: string; options: FilterOption[]; about?: string; onChange: (value: string) => void;
}) {
  return (
    <Field label={label} text={chosenText(value, options) || any} set={!!value} onClear={() => onChange("")} menu={(close) => (
      <>
        <div role="listbox" aria-label={label}>
          {[{ value: "", label: any }, ...options].map((o) => (
            <Option key={o.value} o={o} on={o.value === value} first={o.value === value} onPick={() => { onChange(o.value); close(); }} />
          ))}
        </div>
        {about && <p className="filter-about">{about}</p>}
      </>
    )} />
  );
}

/** Past this many choices the menu has a search. */
const SEARCH_FROM = 9;

/** Any number of some choices. `children` stands under them, for what else can be said of what was picked. */
export function PickMany({ label, any, value, options, onChange, nothing, about, children }: {
  label: string; any: string; value: string; options: FilterOption[]; onChange: (value: string) => void;
  /** Said where there is nothing to pick. */
  nothing?: string;
  about?: string;
  children?: React.ReactNode;
}) {
  const [q, setQ] = useState("");
  const chosen = listOf(value);
  const words = q.trim().toLowerCase();
  const shown = options.filter((o) => !words || o.label.toLowerCase().includes(words) || o.value.includes(words));
  const search = options.length >= SEARCH_FROM;
  return (
    <Field label={label} text={chosenText(value, options) || any} set={!!value} search={search} onClear={() => onChange("")} menu={() => (
      <>
        {search && (
          <label className="filter-search">
            <Icon name="search" size={14} />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${label.toLowerCase()}`} />
          </label>
        )}
        <div role="listbox" aria-label={label} aria-multiselectable="true">
          {shown.map((o, i) => (
            <Option key={o.value} o={o} several on={chosen.includes(o.value)} first={i === 0}
              onPick={() => onChange((chosen.includes(o.value) ? chosen.filter((v) => v !== o.value) : [...chosen, o.value]).join(","))} />
          ))}
        </div>
        {shown.length === 0 && <p className="filter-none">{words ? "No matches" : nothing ?? "Nothing recorded yet"}</p>}
        {about && <p className="filter-about">{about}</p>}
        {children}
      </>
    )} />
  );
}

const ends = (value: string): [string, string] => { const [a = "", b = ""] = value.split("-"); return [a, b]; };
const tidy = (n: number) => String(Math.round(n * 100) / 100);

/** A range in words: "10 to 45 minutes", "At least 2 GB", "Up to 50%". */
export function rangeText(value: string, of: RangeOf): string {
  const preset = of.presets.find((p) => p.value === value);
  if (preset) return preset.label;
  const shown = (v: string) => tidy(Number(v) / (of.scale ?? 1));
  const unit = of.unit === "%" ? "%" : ` ${of.unit}`;
  const [a, b] = ends(value);
  return a && b ? (a === b ? `${shown(a)}${unit}` : `${shown(a)} to ${shown(b)}${unit}`) : a ? `At least ${shown(a)}${unit}` : b ? `Up to ${shown(b)}${unit}` : "";
}

/** From one figure to another: one of the usual ranges, or any other typed in. */
export function PickRange({ label, any, value, of, about, onChange }: {
  label: string; any: string; value: string; of: RangeOf; about?: string; onChange: (value: string) => void;
}) {
  return (
    <Field label={label} text={value ? rangeText(value, of) : any} set={!!value} onClear={() => onChange("")} menu={(close) => (
      <>
        <div role="listbox" aria-label={label}>
          {[{ value: "", label: any }, ...of.presets].map((o) => (
            <Option key={o.value} o={o} on={o.value === value} first={o.value === value || (o.value === "" && !of.presets.some((p) => p.value === value))}
              onPick={() => { onChange(o.value); close(); }} />
          ))}
        </div>
        <Ends key={value} value={value} of={of} onChange={(v) => { onChange(v); close(); }} />
        {about && <p className="filter-about">{about}</p>}
      </>
    )} />
  );
}

/** The two figures of a range, in force once applied: a list that changed at every digit would be of 1, then of 15. */
function Ends({ value, of, onChange }: { value: string; of: RangeOf; onChange: (value: string) => void }) {
  const [from, to] = ends(value).map((v) => (v ? tidy(Number(v) / (of.scale ?? 1)) : ""));
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const kept = (v: string) => (v.trim() ? String(Math.round(Number(v.replace(",", ".")) * (of.scale ?? 1))) : "");
  const [min, max] = [kept(a), kept(b)];
  const bad = [min, max].some((v) => v && !/^\d+$/.test(v)) || (of.max !== undefined && [a, b].some((v) => Number(v) > of.max!));
  const turned = !bad && !!min && !!max && Number(min) > Number(max);
  const next = turned ? `${max}-${min}` : `${min}-${max}`;
  const ready = !bad && (!!min || !!max) && next !== value;
  return (
    <form className="filter-ends" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (ready) onChange(next); }}>
      <span className="filter-ends-name">Custom range</span>
      <input inputMode="decimal" value={a} placeholder="Min" aria-label={`Lowest, in ${of.unit}`} onChange={(e) => setA(e.target.value)} />
      <span className="muted">to</span>
      <input inputMode="decimal" value={b} placeholder="Max" aria-label={`Highest, in ${of.unit}`} onChange={(e) => setB(e.target.value)} />
      <span className="muted filter-unit">{of.unit}</span>
      <button type="submit" className="small-button" disabled={!ready}>Apply</button>
    </form>
  );
}

/** When: one of the usual periods, or from one day to another. */
export function PickDates({ label, any, value, options, text, from, to, onChange, onDates }: {
  label: string; any: string; value: string; options: FilterOption[]; text: string; from: string; to: string;
  onChange: (value: string) => void; onDates: (from: string, to: string) => void;
}) {
  return (
    <Field label={label} text={value ? text : any} set={!!value} onClear={() => onChange("")} menu={(close) => (
      <>
        <div role="listbox" aria-label={label}>
          {[{ value: "", label: any }, ...options].map((o) => (
            <Option key={o.value} o={o} on={o.value === value} first={o.value === value || (o.value === "" && value === "between")} onPick={() => { onChange(o.value); close(); }} />
          ))}
        </div>
        <div className="filter-dates">
          <span className="filter-ends-name">Custom range</span>
          <label><span>From</span><input type="date" value={from} max={to || undefined} onChange={(e) => onDates(e.target.value, to)} /></label>
          <label><span>To</span><input type="date" value={to} min={from || undefined} onChange={(e) => onDates(from, e.target.value)} /></label>
        </div>
      </>
    )} />
  );
}

/** What is set, one by one, each taken off with a click. */
export function FilterChips({ chips, onClearAll }: { chips: Array<{ key: string; label: string; text: string; onClear: () => void }>; onClearAll: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  /** The place of the one just taken off: the focus goes to what is there now, rather than to the top of the page. */
  const gone = useRef<number | null>(null);
  useEffect(() => {
    if (gone.current === null) return;
    const at = gone.current;
    gone.current = null;
    const left = list.current?.querySelectorAll<HTMLElement>("button");
    if (left?.length) left[Math.min(at, left.length - 1)].focus();
    else document.querySelector<HTMLElement>(".filters-toggle")?.focus();
  }, [chips.length]);
  if (!chips.length) return null;
  return (
    <ul ref={list} className="filter-chips" aria-label="Filters in use">
      {chips.map((c, i) => (
        <li key={c.key}>
          <span className="filter-chip-name">{c.label}</span>
          <span className="filter-chip-text" title={c.text}>{c.text}</span>
          <button type="button" aria-label={`Remove the ${c.label.toLowerCase()} filter`} title="Remove" onClick={() => { gone.current = i; c.onClear(); }}><Icon name="close" size={12} /></button>
        </li>
      ))}
      <li className="filter-chips-all"><button type="button" className="link" onClick={() => { gone.current = 0; onClearAll(); }}>Clear all</button></li>
    </ul>
  );
}
