import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { personThumbUrl } from "../lib/api";
import { listedAt, nothingKept, voiceOf, type CastPerson, type CastStatus, type Listed } from "../lib/castInScene";
import { QUIET_SURFACE } from "../lib/surface";

/**
 * "Cast in this scene": an icon in the player's top right corner, and the list
 * it opens. Pointed at, the list shows for as long as the pointer is on either;
 * clicked, it stays, beside the picture with the controls gone, and follows
 * the film. A person opens their page, with the film going on in picture in
 * picture; an anime character that of their voice.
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
      style={{ ...styles.button, ...(list.pinned ? styles.buttonPinned : {}) }}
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

const PHOTO = 38;

function PersonRow({ person, language, onOpen }: { person: CastPerson; language: string | null; onOpen: (p: CastPerson) => void }) {
  const [broken, setBroken] = useState(false);
  const voice = person.voices ? voiceOf(person, language) : null;
  // Whose page there is: an actor's own, or a character's voice.
  const actor: CastPerson | null = !person.voices ? person : voice ? { name: voice, role: null, thumb: null } : null;
  const role = person.voices ? voice && `Voiced by ${voice}` : person.role;
  return (
    <li style={styles.item}>
      <button type="button" className="cast-row" style={{ ...styles.row, ...(actor ? {} : styles.rowStill) }} title={actor ? `Open ${actor.name}'s page` : undefined} disabled={!actor} onClick={() => { if (actor) onOpen(actor); }}>
        <span style={styles.photo}>
          {person.thumb && !broken
            ? <img src={personThumbUrl(person.thumb)} alt="" width={PHOTO} height={PHOTO} loading="lazy" decoding="async" draggable={false} style={styles.photoImg} onError={() => setBroken(true)} />
            : <span aria-hidden="true">{initials(person.name)}</span>}
        </span>
        <span style={styles.words}>
          <span style={styles.name}>{person.name}</span>
          {role && <span style={styles.role}>{role}</span>}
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
  /** Of the audio that is playing, as Plex has it ("jpn"): whose voices are named. */
  language: string | null;
  onOpenPerson: (person: CastPerson) => void;
}

const sameList = (a: Listed, b: Listed) => a.known === b.known && a.people.length === b.people.length && a.people.every((p, i) => p.name === b.people[i]!.name);

export function CastPanel({ status, videoRef, list, controlsUp, phone, headingToS, language, onOpenPerson }: PanelProps) {
  const heading = useRef(headingToS);
  heading.current = headingToS;
  const kept = useRef(nothingKept());
  // Looked up as it is drawn, never kept from the answer before: one with somebody new in it numbers
  // everybody after them anew, and for a moment the list had others in it (Dune, 27 December).
  const look = () => listedAt(status, heading.current ?? videoRef.current?.currentTime ?? 0, performance.now(), kept.current);
  const scene = look();
  const drawn = useRef({ scene, look });
  drawn.current = { scene, look };
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(() => { if (!sameList(drawn.current.scene, drawn.current.look())) redraw(); }, LOOK_MS);
    return () => clearInterval(timer);
  }, []);

  // Left open on its own over the film: the names, and nothing to press but them. It looks the same
  // with the controls and without, and its height changes only with the number of people (27 December).
  const quiet = list.pinned && !controlsUp;
  const { people } = scene;
  // With nobody to name it leaves the picture alone, and is back with the first name.
  if (quiet && !people.length) return null;

  return (
    <aside
      aria-label="Cast in this scene"
      data-cast-panel=""
      style={{ ...styles.panel, ...(phone ? styles.panelPhone : {}) }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={(e) => list.over(e.pointerType)}
      onPointerLeave={(e) => list.out(e.pointerType)}
    >
      <style>{CSS}</style>
      <div style={styles.head}>
        <span style={styles.title}>In this scene</span>
        {list.pinned && !quiet && (
          <button type="button" className="btn" aria-label="Close" title="Close" style={styles.close} onClick={list.close}>
            <svg width="14" height="14" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        )}
      </div>

      {people.length > 0 && (
        <ul className="cast-scroll" style={styles.people}>
          {people.map((p) => <PersonRow key={p.name} person={p} language={language} onOpen={onOpenPerson} />)}
        </ul>
      )}
      {!people.length && (
        scene.known
          ? <p style={styles.note}>{`No ${status.anime ? "characters" : "actors"} recognized in this scene.`}</p>
          : <p style={styles.finding} role="status"><span style={styles.spinner} aria-hidden="true" />{`Identifying the ${status.anime ? "characters" : "actors"}…`}</p>
      )}
    </aside>
  );
}

const CSS = `
@keyframes castFade { from { opacity: 0 } to { opacity: 1 } }
.cast-row { transition: background-color .15s ease }
.cast-row:enabled:hover, .cast-row:focus-visible { background-color: rgba(255,255,255,.1) !important }
.cast-row:focus-visible { outline: 2px solid #e5a00d; outline-offset: 1px }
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
    // As Back opposite it, pointed at and clicked too: no blur over the picture (test/over-picture).
    ...QUIET_SURFACE,
    color: "#f0f0f0",
    cursor: "pointer",
    fontFamily: "inherit",
    transition: "none",
    filter: "none",
    translate: "none",
  },
  // Only the symbol, as Stats for nerds at the bottom has it.
  buttonPinned: { color: "#e5a00d" },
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
    animation: "castFade .16s ease-out",
  },
  panelPhone: { width: "232px", top: "calc(56px + var(--sait, 0px))", maxHeight: "calc(100% - 130px - var(--sait, 0px) - var(--saib, 0px))", padding: "8px 6px 6px" },
  // As high with the button in it as without.
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", height: "26px", padding: "0 6px 4px" },
  title: { color: "#f0f0f0", fontSize: "13px", fontWeight: 600 },
  close: { display: "flex", alignItems: "center", justifyContent: "center", width: "24px", height: "24px", padding: 0, borderRadius: "50%", border: "none", background: "rgba(255,255,255,0.08)", color: "#bbb", cursor: "pointer" },
  people: { listStyle: "none", margin: 0, padding: 0, overflowY: "auto", overscrollBehavior: "contain", minHeight: 0 },
  // Fades in where it is: sliding there would make the list scroll for a moment.
  item: { margin: 0, animation: "castFade .25s ease-out" },
  row: { display: "flex", alignItems: "center", gap: "9px", width: "100%", boxSizing: "border-box", padding: "4px 5px", border: "none", borderRadius: "9px", background: "transparent", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" },
  rowStill: { cursor: "default" },
  photo: { display: "flex", alignItems: "center", justifyContent: "center", width: PHOTO, height: PHOTO, flexShrink: 0, borderRadius: "50%", overflow: "hidden", background: "#2a2a2d", color: "#a5a5a5", fontSize: "14px", fontWeight: 600 },
  photoImg: { width: "100%", height: "100%", objectFit: "cover", objectPosition: "center 25%", display: "block" },
  words: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 },
  name: { fontSize: "13.5px", fontWeight: 600, lineHeight: 1.3, color: "#f5f5f5", overflowWrap: "anywhere" },
  role: { fontSize: "12px", lineHeight: 1.3, color: "#b4b4b4", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" },
  note: { margin: 0, padding: "2px 6px 8px", color: "#a8a8a8", fontSize: "12.5px", lineHeight: 1.45 },
  finding: { display: "flex", alignItems: "center", gap: "9px", margin: 0, padding: "4px 6px 8px", color: "#c4c4c4", fontSize: "12.5px" },
  spinner: { width: "13px", height: "13px", flexShrink: 0, boxSizing: "border-box", border: "2px solid rgba(229,160,13,0.3)", borderTopColor: "#e5a00d", borderRadius: "50%", animation: "spin .8s linear infinite" },
};
