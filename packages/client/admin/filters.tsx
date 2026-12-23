/**
 * The filters over a list, as one bar: a field each, its name over what it is
 * set to, opening a menu of its own. The browser's own lists looked different
 * in every browser, and couldn't say how many each choice has.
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

export function FilterBar({ open, children }: { open: boolean; children: React.ReactNode }) {
  return <div className={`filter-bar${open ? " open" : ""}`} role="group" aria-label="Filters">{children}</div>;
}

/**
 * One filter. `value` "" is none, which the first option is. `text` is what
 * the field shows when the option's own words don't say it (the dates of a
 * range), and `children` what the menu has under the options.
 */
export function Filter({ label, value, options, onChange, text, staysOpen, children }: {
  label: string; value: string; options: FilterOption[]; onChange: (value: string) => void; text?: string;
  /** Choosing this one leaves the menu open, for what is under it. */
  staysOpen?: string;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const chosen = options.find((o) => o.value === value) ?? options[0];
  const close = (back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
    const outside = (e: PointerEvent) => { if (!field.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", outside);
    return () => removeEventListener("pointerdown", outside);
  }, [open]);
  const keys = (e: React.KeyboardEvent) => {
    // In the date fields the arrows are theirs.
    if ((e.target as HTMLElement).getAttribute("role") !== "option") return;
    const all = [...menu.current!.querySelectorAll<HTMLElement>("[role=option]")];
    const at = all.indexOf(e.target as HTMLElement);
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    all[(to + all.length) % all.length].focus();
  };
  return (
    <div ref={field} className={`filter${value ? " set" : ""}${open ? " open" : ""}`}
      onKeyDown={(e) => { if (open && e.key === "Escape") { e.preventDefault(); close(true); } }}
      onBlur={(e) => { if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={button} type="button" className="filter-field" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} onKeyDown={(e) => {
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          if (open) menu.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
          else setOpen(true);
        }}>
        <span className="filter-name">{label}</span>
        <span className="filter-value">{text ?? chosen.label}</span>
        <span className="filter-caret"><Icon name="chevron" size={14} /></span>
      </button>
      {value && (
        <button type="button" className="filter-clear" aria-label={`Clear the ${label.toLowerCase()} filter`} title="Clear" onClick={() => { onChange(""); close(true); }}>
          <Icon name="close" size={13} />
        </button>
      )}
      {open && (
        <div ref={menu} className="filter-menu" onKeyDown={keys}>
          <div id={id} role="listbox" aria-label={label}>
            {options.map((o) => (
              <button key={o.value} type="button" role="option" aria-selected={o.value === chosen.value} tabIndex={o.value === chosen.value ? 0 : -1}
                onClick={() => { onChange(o.value); if (o.value !== staysOpen) close(true); }}>
                {o.tone && <span className={`dot ${o.tone}`} />}
                <span className="filter-option">{o.label}</span>
                {o.note && <span className="muted small">{o.note}</span>}
                <span className="filter-check">{o.value === chosen.value && <Icon name="check" size={15} />}</span>
              </button>
            ))}
          </div>
          {children}
        </div>
      )}
    </div>
  );
}
