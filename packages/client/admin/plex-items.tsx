import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Icon } from "./icons";
import type { PlexChoice, PlexKind } from "./types";

const WORDS: Record<PlexKind, { one: string; hint: string; none: string }> = {
  library: { one: "library", hint: "Search libraries", none: "No other libraries found" },
  collection: { one: "collection", hint: "Search collections", none: "No collections found" },
  title: { one: "title", hint: "Search movies and TV shows", none: "No titles found" },
};
/** Fewer letters than this find half the library. */
const TITLE_LETTERS = 2;
const TYPING_MS = 250;
/** A server can have hundreds of collections. */
const SHOWN = 50;

/** Libraries, collections or titles, each by its name in Plex, and a search to add more. */
export function PlexItems({ id, of, value, empty, onChange }: {
  id: string; of: PlexKind; value: string; empty?: string; onChange: (value: string) => void;
}) {
  const words = WORDS[of];
  const keys = value.split(",").filter(Boolean);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ q: string; list: PlexChoice[] } | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const names = useNames(of, keys);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const q = text.trim();
  const short = of === "title" && q.length < TITLE_LETTERS;
  useEffect(() => {
    if (!open || short) return;
    let gone = false;
    const timer = setTimeout(() => {
      api.plexChoices({ of, q }).then(({ choices }) => {
        if (gone) return;
        for (const c of choices) known[of].set(c.key, c);
        setFound({ q, list: choices });
        setWrong(null);
      }).catch((e: unknown) => { if (!gone) setWrong(e instanceof Error ? e.message : "Plex could not be reached"); });
    }, found ? TYPING_MS : 0);
    return () => { gone = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, q, of, short]);
  const left = short || !found ? [] : found.list.filter((c) => !keys.includes(c.key));
  const offers = left.slice(0, SHOWN);
  const note = wrong ?? (short ? null : !found || found.q !== q ? "Searching…"
    : left.length > SHOWN ? `Showing ${SHOWN} of ${left.length}. Enter a name to find others.` : offers.length ? null : words.none);
  const showing = open && (offers.length > 0 || !!note);
  useEffect(() => { if (showing) list.current?.scrollIntoView({ block: "nearest" }); }, [showing]);
  const add = (c: PlexChoice) => {
    onChange([...keys, c.key].join(","));
    setText("");
    // The one pressed is gone from the list, and the focus with it: without it nothing closes the list.
    field.current?.focus();
  };
  return (
    <div className="set-ids">
      {keys.length === 0 ? <p className="muted small">{empty ?? "None"}</p> : (
        <ul className="set-chips">
          {keys.map((k) => {
            const c = names.get(k);
            const name = c === undefined ? "Loading…" : c?.name ?? "No longer in Plex";
            return (
              <li key={k}>
                <span className="set-chip-name">{name}</span>
                <span className="muted small set-chip-detail">{c === null ? k : c?.detail}</span>
                <button type="button" aria-label={`Remove ${c ? c.name : k}`} title="Remove" onClick={() => onChange(keys.filter((x) => x !== k).join(","))}><Icon name="close" size={13} /></button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="set-add" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
        <input ref={field} id={id} value={text} spellCheck={false} autoComplete="off" placeholder={words.hint} onFocus={() => setOpen(true)}
          onChange={(e) => { setText(e.target.value); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && showing) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (showing && found?.q === q && offers.length === 1) add(offers[0]);
          }} />
        {showing && (
          <ul ref={list} className="set-offers" aria-label={`Found in Plex, to add a ${words.one}`}>
            {offers.map((c) => (
              <li key={c.key}><button type="button" onClick={() => add(c)}><span>{c.name}</span><span className="muted small">{c.detail}</span></button></li>
            ))}
            {note && <li className={`set-offers-note small ${wrong ? "error" : "muted"}`} role="status">{note}</li>}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The names met so far, by key. Null: Plex has no such thing any more. */
const known: Record<PlexKind, Map<string, PlexChoice | null>> = { library: new Map(), collection: new Map(), title: new Map() };

/** The names of the ones chosen: undefined while they are being asked for. */
function useNames(of: PlexKind, keys: string[]): ReadonlyMap<string, PlexChoice | null> {
  const [, again] = useState(0);
  /** Plex didn't answer for these: shown by their keys alone, and asked for again when the page is next opened. */
  const [failed, setFailed] = useState("");
  const missing = keys.filter((k) => !known[of].get(k)).join(",");
  const asked = useRef("");
  useEffect(() => {
    if (!missing || asked.current === missing) return;
    asked.current = missing;
    let gone = false;
    api.plexChoices({ of, keys: missing }).then(({ choices }) => {
      for (const k of missing.split(",")) known[of].set(k, choices.find((c) => c.key === k) ?? null);
      if (!gone) again((n) => n + 1);
    }).catch(() => { if (!gone) setFailed(missing); });
    return () => { gone = true; };
  }, [of, missing]);
  if (!failed) return known[of];
  return new Map([...failed.split(",").map((k) => [k, { key: k, name: k, detail: "" }] as const), ...known[of]]);
}
