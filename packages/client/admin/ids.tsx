import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Icon } from "./icons";

const DISCORD_ID = /^\d{17,20}$/;

/** Discord servers or users, each shown by the name the history knows it by. */
export function Ids({ id, of, value, empty, list = true, onChange }: {
  id: string; of: "server" | "user"; value: string; empty?: string;
  /** Without it only what is added with: the ones there are shown by whoever asks. */
  list?: boolean;
  onChange: (v: string) => void;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const known = useKnown(of);
  const shownOffers = useRef<HTMLUListElement>(null);
  const ids = value.split(",").filter(Boolean);
  const nameOf = (v: string) => known.find((k) => k.id === v)?.name ?? null;
  const given = text.split(/[\s,]+/).filter(Boolean);
  const ready = given.length > 0 && given.every((g) => DISCORD_ID.test(g));
  const add = (more: string[]) => {
    onChange([...new Set([...ids, ...more])].join(","));
    setText("");
  };
  const q = text.trim().toLowerCase();
  const offers = known.filter((k) => !ids.includes(k.id) && (!q || k.name.toLowerCase().includes(q) || k.id.startsWith(q))).slice(0, 8);
  const offering = open && offers.length > 0;
  // In a dialog, or a list that scrolls, they can open under its edge.
  useEffect(() => { if (offering) shownOffers.current?.scrollIntoView({ block: "nearest" }); }, [offering]);
  return (
    <div className="set-ids">
      {!list ? null : ids.length === 0 ? <p className="muted small">{empty ?? "None"}</p> : (
        <ul className="set-chips">
          {ids.map((v) => (
            <li key={v}>
              <span className="set-chip-name">{nameOf(v) ?? (of === "server" ? "Unknown server" : "Unknown user")}</span>
              <span className="mono muted">{v}</span>
              <button type="button" aria-label={`Remove ${nameOf(v) ?? v}`} title="Remove" onClick={() => onChange(ids.filter((x) => x !== v).join(","))}><Icon name="close" size={13} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="set-add" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
        <input id={id} value={text} spellCheck={false} autoComplete="off" placeholder={of === "server" ? "Server ID, or a name to search" : "User ID, or a name to search"}
          onFocus={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && offering) {
              // Only these: not the dialog the field is in as well.
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (ready) add(given);
          }} />
        <button type="button" className="ghost" disabled={!ready} onClick={() => add(given)}>Add</button>
        {offering && (
          <ul ref={shownOffers} className="set-offers" aria-label={of === "server" ? "Servers seen before" : "Users seen before"}>
            {offers.map((k) => (
              <li key={k.id}><button type="button" onClick={() => { add([k.id]); setOpen(false); }}><span>{k.name}</span><span className="mono muted">{k.id}</span></button></li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The servers or users the history has met, by name; asked for once for everything on the page that shows them. */
const asked = new Map<"server" | "user", { at: number; list: Promise<Named[]> }>();
type Named = { id: string; name: string };
export function useKnown(of: "server" | "user"): Named[] {
  const [list, setList] = useState<Named[]>([]);
  useEffect(() => {
    let gone = false;
    let known = asked.get(of);
    if (!known || Date.now() - known.at > 30_000) {
      // Without a history there are no names; IDs work all the same.
      known = { at: Date.now(), list: (of === "server"
        ? api.names().then((n) => Object.entries(n.guilds).map(([id, name]) => ({ id, name })))
        : api.people({ limit: 200 }).then((p) => p.people.map((x) => ({ id: x.userId, name: x.username ?? x.userId }))))
        .then((l) => l.filter((x) => DISCORD_ID.test(x.id))).catch(() => { asked.delete(of); return []; }) };
      asked.set(of, known);
    }
    known.list.then((l) => { if (!gone) setList(l); });
    return () => { gone = true; };
  }, [of]);
  return list;
}
