import { useCallback, useEffect, useRef, useState } from "react";
import { personThumbUrl } from "../lib/api";
import { onlyFullCast, sceneAt, type CastPerson, type CastStatus, type Scene } from "../lib/castInScene";

/**
 * "Cast in this scene": an icon in the player's top right corner, and the list
 * it opens. Pointed at, the list shows for as long as the pointer is on either;
 * clicked, it stays, beside the picture with the controls gone, and follows
 * the film. A person opens their page, with the film going on in picture in
 * picture.
 */

const OPEN_MS = 90;
const CLOSE_MS = 260;
/** How often it is looked up who is on screen: a scene is not frame-exact. */
const LOOK_MS = 400;

export interface CastList {
  open: boolean;
  /** Clicked open: it stays until it is clicked away. */
  pinned: boolean;
  toggle: () => void;
  close: () => void;
  /** The pointer isn't on it any more, whatever was last heard of it. */
  leave: () => void;
  over: (pointer: string) => void;
  out: (pointer: string) => void;
}

/** Open while pointed at, or until clicked away. */
export function useCastList(): CastList {
  const [pointed, setPointed] = useState(false);
  const [pinned, setPinned] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = useCallback((on: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPointed(on), ms);
  }, []);
  // A finger has no hover: only its tap counts.
  const over = useCallback((pointer: string) => { if (pointer === "mouse") later(true, OPEN_MS); }, [later]);
  const out = useCallback((pointer: string) => { if (pointer === "mouse") later(false, CLOSE_MS); }, [later]);
  const close = useCallback(() => { clearTimeout(timer.current); setPointed(false); setPinned(false); }, []);
  const leave = useCallback(() => { clearTimeout(timer.current); setPointed(false); }, []);
  const toggle = useCallback(() => {
    clearTimeout(timer.current);
    setPinned((was) => {
      if (was) setPointed(false);
      return !was;
    });
  }, []);
  return { open: pointed || pinned, pinned, toggle, close, leave, over, out };
}

/** The icon, for the top bar. */
export function CastButton({ list }: { list: CastList }) {
  return (
    <button
      type="button"
      className="btn"
      data-cast-button=""
      aria-label="Cast in this scene"
      aria-pressed={list.pinned}
      title={list.open ? undefined : "Cast in this scene"}
      style={{ ...styles.button, ...(list.open ? styles.buttonOpen : {}), ...(list.pinned ? styles.buttonPinned : {}) }}
      onClick={list.toggle}
      onPointerEnter={(e) => list.over(e.pointerType)}
      onPointerLeave={(e) => list.out(e.pointerType)}
    >
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M2.5 6V4.2A1.7 1.7 0 0 1 4.2 2.5H6M14 2.5h1.8a1.7 1.7 0 0 1 1.7 1.7V6M17.5 14v1.8a1.7 1.7 0 0 1-1.7 1.7H14M6 17.5H4.2a1.7 1.7 0 0 1-1.7-1.7V14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="10" cy="7.9" r="2.4" stroke="currentColor" strokeWidth="1.5" />
        <path d="M5.8 14.4c.5-2 2.1-3.1 4.2-3.1s3.7 1.1 4.2 3.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
}

function PersonRow({ person, small, onOpen }: { person: CastPerson; small: boolean; onOpen: (p: CastPerson) => void }) {
  const [broken, setBroken] = useState(false);
  const size = small ? 38 : 46;
  return (
    <li style={styles.item}>
      <button type="button" className="cast-row" style={{ ...styles.row, ...(small ? styles.rowSmall : {}) }} title={`Open ${person.name}'s page`} onClick={() => onOpen(person)}>
        <span style={{ ...styles.photo, width: size, height: size }}>
          {person.thumb && !broken
            ? <img src={personThumbUrl(person.thumb)} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} style={styles.photoImg} onError={() => setBroken(true)} />
            : <span aria-hidden="true">{initials(person.name)}</span>}
        </span>
        <span style={styles.words}>
          <span style={styles.name}>{person.name}</span>
          {person.role && <span style={styles.role}>{person.role}</span>}
        </span>
      </button>
    </li>
  );
}

interface PanelProps {
  status: CastStatus;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  list: CastList;
  /** The rest of the controls are up: with them gone, a list that was clicked open keeps to its names. */
  controlsUp: boolean;
  phone: boolean;
  /** Where a skip under way is going: who is there, rather than where the picture still stands. */
  headingToS: number | null;
  onOpenPerson: (person: CastPerson) => void;
}

const sameScene = (a: Scene, b: Scene) => a.known === b.known && a.unknown === b.unknown && a.people.length === b.people.length && a.people.every((p, i) => p === b.people[i]);

export function CastPanel({ status, videoRef, list, controlsUp, phone, headingToS, onOpenPerson }: PanelProps) {
  const [tab, setTab] = useState<"scene" | "all">("scene");
  const heading = useRef(headingToS);
  heading.current = headingToS;
  const data = status.data;
  const look = useCallback(() => sceneAt(data, heading.current ?? videoRef.current?.currentTime ?? 0), [data, videoRef]);
  const [scene, setScene] = useState<Scene>(look);
  useEffect(() => {
    const read = () => setScene((was) => { const now = look(); return sameScene(was, now) ? was : now; });
    read();
    const timer = setInterval(read, LOOK_MS);
    return () => clearInterval(timer);
  }, [look]);

  const full = onlyFullCast(status);
  const all = data?.people ?? [];
  const showing = full ? "all" : tab;
  // Left open on its own over the film: the names, and nothing to press but them.
  const quiet = list.pinned && !controlsUp;
  const people = showing === "all" ? all : scene.people.flatMap((i) => (all[i] ? [all[i]!] : []));

  return (
    <aside
      aria-label="Cast in this scene"
      data-cast-panel=""
      style={{ ...styles.panel, ...(phone ? styles.panelPhone : {}), ...(quiet ? styles.panelQuiet : {}) }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={(e) => list.over(e.pointerType)}
      onPointerLeave={(e) => list.out(e.pointerType)}
    >
      <style>{CSS}</style>
      <div style={{ ...styles.head, ...(quiet ? styles.headQuiet : {}) }}>
        {full ? <span style={styles.tabOn}>Cast</span> : (
          <div role="tablist" aria-label="Cast" style={styles.tabs}>
            <button type="button" role="tab" aria-selected={tab === "scene"} className="cast-tab" style={{ ...styles.tab, ...(tab === "scene" ? styles.tabOn : {}) }} onClick={() => setTab("scene")}>In this scene</button>
            {(!quiet || tab === "all") && <button type="button" role="tab" aria-selected={tab === "all"} className="cast-tab" style={{ ...styles.tab, ...(tab === "all" ? styles.tabOn : {}) }} onClick={() => setTab("all")}>Full cast</button>}
          </div>
        )}
        {list.pinned && !quiet && (
          <button type="button" className="btn" aria-label="Close" title="Close" style={styles.close} onClick={list.close}>
            <svg width="14" height="14" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        )}
      </div>

      {full && data && status.state === "unavailable" && status.why !== "no-cast" && <p style={styles.note}>Actors in each scene are not available for this title.</p>}
      {people.length > 0 && (
        <ul className="cast-scroll" style={styles.people}>
          {people.map((p) => <PersonRow key={p.name} person={p} small={phone || quiet} onOpen={onOpenPerson} />)}
        </ul>
      )}
      {showing === "scene" && !people.length && (
        scene.known
          ? <p style={styles.note}>No actors recognized in this scene.</p>
          : <p style={styles.finding} role="status"><span style={styles.spinner} aria-hidden="true" />Identifying the actors…</p>
      )}
      {showing === "all" && !people.length && <p style={styles.note}>{data ? "No cast is listed for this title." : "Loading the cast…"}</p>}
    </aside>
  );
}

const CSS = `
@keyframes castIn { from { opacity: 0; transform: translateY(4px) } to { opacity: 1; transform: none } }
.cast-row { transition: background-color .15s ease }
.cast-row:hover, .cast-row:focus-visible { background-color: rgba(255,255,255,.1) !important }
.cast-row:focus-visible, .cast-tab:focus-visible { outline: 2px solid #e5a00d; outline-offset: 1px }
.cast-tab:hover { color: #f0f0f0 !important }
.cast-scroll { scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent }
`;

const styles: Record<string, React.CSSProperties> = {
  button: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "38px",
    height: "34px",
    marginLeft: "auto",
    padding: 0,
    flexShrink: 0,
    borderRadius: "8px",
    // As Back opposite it: no blur over the picture (test/over-picture).
    background: "rgba(255,255,255,0.06)",
    border: "1px solid rgba(255,255,255,0.14)",
    color: "#f0f0f0",
    cursor: "pointer",
    fontFamily: "inherit",
    transition: "none",
    filter: "none",
    translate: "none",
  },
  buttonOpen: { background: "rgba(255,255,255,0.16)" },
  buttonPinned: { background: "rgba(229,160,13,0.18)", border: "1px solid rgba(229,160,13,0.7)", color: "#e5a00d" },
  panel: {
    position: "absolute",
    // Under the icon, and clear of the bar at the bottom.
    top: "calc(60px + var(--sait, 0px))",
    right: "calc(20px + var(--sair, 0px))",
    zIndex: 14,
    display: "flex",
    flexDirection: "column",
    width: "286px",
    maxWidth: "calc(100% - 40px)",
    maxHeight: "calc(100% - 190px - var(--sait, 0px) - var(--saib, 0px))",
    boxSizing: "border-box",
    padding: "10px 8px 8px",
    borderRadius: "12px",
    background: "rgba(14,14,15,0.86)",
    border: "1px solid rgba(255,255,255,0.12)",
    boxShadow: "0 10px 34px rgba(0,0,0,0.5)",
    color: "#f0f0f0",
    fontFamily: "inherit",
    animation: "castIn .16s ease-out",
    transition: "background-color .3s ease, border-color .3s ease, box-shadow .3s ease",
  },
  panelPhone: { width: "232px", top: "calc(56px + var(--sait, 0px))", maxHeight: "calc(100% - 130px - var(--sait, 0px) - var(--saib, 0px))", padding: "8px 6px 6px" },
  panelQuiet: { background: "rgba(0,0,0,0.42)", border: "1px solid transparent", boxShadow: "none" },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", minHeight: "26px", padding: "0 6px 6px" },
  headQuiet: { paddingBottom: "2px" },
  tabs: { display: "flex", gap: "14px" },
  tab: { padding: "2px 0", border: "none", background: "none", color: "#9a9a9a", fontSize: "13px", fontWeight: 600, fontFamily: "inherit", cursor: "pointer", whiteSpace: "nowrap" },
  tabOn: { color: "#f0f0f0", fontSize: "13px", fontWeight: 600 },
  close: { display: "flex", alignItems: "center", justifyContent: "center", width: "24px", height: "24px", padding: 0, borderRadius: "50%", border: "none", background: "rgba(255,255,255,0.08)", color: "#bbb", cursor: "pointer" },
  people: { listStyle: "none", margin: 0, padding: 0, overflowY: "auto", overscrollBehavior: "contain", minHeight: 0 },
  item: { margin: 0, animation: "castIn .25s ease-out" },
  row: { display: "flex", alignItems: "center", gap: "11px", width: "100%", boxSizing: "border-box", padding: "5px 6px", border: "none", borderRadius: "9px", background: "transparent", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" },
  rowSmall: { gap: "9px", padding: "4px 5px" },
  photo: { display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, borderRadius: "50%", overflow: "hidden", background: "#2a2a2d", color: "#a5a5a5", fontSize: "14px", fontWeight: 600 },
  photoImg: { width: "100%", height: "100%", objectFit: "cover", objectPosition: "center 25%", display: "block" },
  words: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 },
  name: { fontSize: "13.5px", fontWeight: 600, lineHeight: 1.3, color: "#f5f5f5", overflowWrap: "anywhere" },
  role: { fontSize: "12px", lineHeight: 1.3, color: "#b4b4b4", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" },
  note: { margin: 0, padding: "2px 6px 8px", color: "#a8a8a8", fontSize: "12.5px", lineHeight: 1.45 },
  finding: { display: "flex", alignItems: "center", gap: "9px", margin: 0, padding: "4px 6px 8px", color: "#c4c4c4", fontSize: "12.5px" },
  spinner: { width: "13px", height: "13px", flexShrink: 0, boxSizing: "border-box", border: "2px solid rgba(229,160,13,0.3)", borderTopColor: "#e5a00d", borderRadius: "50%", animation: "spin .8s linear infinite" },
};
