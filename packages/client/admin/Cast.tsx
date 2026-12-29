import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import type { CastFace, CastOfTitle, CastTitles } from "./types";
import { clock, dayTime } from "./format";
import { Icon } from "./icons";
import { useLoad } from "./parts";
import { Poster } from "./titles";

const PAGE = 40;
/** While something is being scanned the page follows it. */
const FOLLOW_MS = 3_000;
/** Under this the bot was less certain, and it is worth a look. */
const LESS_CERTAIN = 0.8;
/** Faces without a name shown before "Show all". */
const UNNAMED_FIRST = 24;
/** Of one person, before "Show all": in anime somebody has a card for every way they are drawn. */
const EACH_FIRST = 3;
const NOBODY = "\u0000nobody";

const who = (t: { anime?: boolean }) => (t.anime ? "characters" : "actors");

/** "Cast in this scene": the titles looked at, and in each, who was recognized and who wasn't, with a name to choose for either. */
export function Cast({ id, onError }: { id: string | null; onError: (e: unknown) => void }) {
  return id ? <OneTitle part={id} onError={onError} /> : <Titles onError={onError} />;
}

function Titles({ onError }: { onError: (e: unknown) => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, busy, reload } = useLoad(() => api.cast({ q: query, offset }), [query, offset], onError);
  const scanning = !!data?.now.length;
  useEffect(() => {
    if (!scanning) return;
    const timer = setInterval(reload, FOLLOW_MS);
    return () => clearInterval(timer);
  }, [scanning, reload]);
  const titles = data?.titles ?? [];
  return (
    <>
      <div className="page-head">
        <h1>Cast</h1>
        <p className="muted">Actors recognized for "Cast in this scene", and the characters of anime. A title is scanned the first time it is played. Select a title to review them and correct a name.</p>
      </div>
      {data && !data.on && <p className="note">Cast in this scene is turned off, so new titles are not scanned. Turn it on under <a href="#settings/features">Settings, Features</a>.</p>}
      {scanning && <Now now={data!.now} />}
      <section className="card">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setOffset(0); }}>
          <label className="grow">
            <span>Search by title</span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles" />
          </label>
          <button type="submit">Search</button>
          {query && <button type="button" className="ghost" onClick={() => { setQ(""); setQuery(""); setOffset(0); }}>Clear</button>}
        </form>
        {busy && !data ? <p className="empty">Loading…</p> : titles.length === 0 ? (
          <p className="empty">{query ? "No titles match this search." : "No titles have been scanned yet."}</p>
        ) : (
          <ul className="cast-titles">
            {titles.map((t) => (
              <li key={t.partId}>
                <a href={`#cast/${t.partId}`}>
                  <Poster ratingKey={t.showKey ?? t.ratingKey} title={t.title} size="sm" />
                  <span className="cast-title-words">
                    <strong>{t.title}</strong>
                    <span className="muted small">{t.named ? `${t.named} of ${t.credited} ${who(t)} recognized` : `No ${who(t)} recognized`}{t.unnamed ? ` · ${t.unnamed} unnamed ${t.unnamed === 1 ? "face" : "faces"}` : ""}</span>
                    <span className="muted small">Scanned {dayTime(t.at)}</span>
                  </span>
                  <Icon name="chevron" size={16} />
                </a>
              </li>
            ))}
          </ul>
        )}
        {(data?.total ?? 0) > PAGE && (
          <div className="pager">
            <span className="muted small cast-count">{offset + 1} to {Math.min(offset + PAGE, data!.total)} of {data!.total.toLocaleString("en")}</span>
            <button className="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
            <button className="ghost" disabled={offset + PAGE >= data!.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
          </div>
        )}
      </section>
    </>
  );
}

function Now({ now }: { now: CastTitles["now"] }) {
  return (
    <section className="card">
      <h3>Scanning now</h3>
      <ul className="cast-now">
        {now.map((n) => (
          <li key={n.partId}>
            <span className="cast-now-head">
              <strong>{n.title || "Preparing"}</strong>
              <span className="muted small nowrap">{n.state === "starting" ? "Starting" : `${Math.floor(n.share * 100)}%`}{n.watched ? "" : " · in the background"}</span>
            </span>
            <span className="meter"><span style={{ width: `${n.share * 100}%` }} /></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const lasting = (s: number) => (s < 60 ? `${Math.max(1, s)} s` : `${Math.floor(s / 60)} min${s % 60 >= 5 ? ` ${s % 60} s` : ""}`);

function OneTitle({ part, onError }: { part: string; onError: (e: unknown) => void }) {
  const { data, busy, reload } = useLoad(() => api.castOf(part), [part], onError);
  const [again, setAgain] = useState(false);
  const [all, setAll] = useState(false);
  const [allNamed, setAllNamed] = useState(false);
  const names = useMemo(() => [...(data?.members ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [data]);
  if (!data) {
    return (
      <>
        <a className="crumbs" href="#cast"><Icon name="back" size={14} /> All titles</a>
        <p className="empty">{busy ? "Loading…" : "This title has not been scanned."}</p>
      </>
    );
  }
  const fix = async (face: CastFace, name: string | null) => {
    try {
      await api.fixCast(data.partId, face.index, name);
      reload();
    } catch (e) {
      onError(e);
    }
  };
  // A face with no picture kept (too small or dark for one) can't be judged: it is left out, unless it is all there is of somebody.
  const seen = new Set(data.found.filter((f) => f.shown && f.samples > 0).map((f) => f.person));
  const named = data.found.filter((f) => f.shown && f.person !== null && (f.samples > 0 || !seen.has(f.person)))
    .sort((a, b) => a.person! - b.person! || b.seconds - a.seconds);
  const firstNamed = named.filter((f, i) => named.slice(0, i).filter((o) => o.person === f.person).length < EACH_FIRST);
  const unnamed = data.found.filter((f) => !f.shown && !f.byHand && f.samples > 0);
  const nobody = data.found.filter((f) => !f.shown && f.byHand);
  const missing = data.members.filter((_, i) => !named.some((f) => f.person === i));
  const cards = (faces: CastFace[]) => (
    <ul className="cast-faces">
      {faces.map((f) => <Face key={f.index} f={f} title={data} names={names} onFix={(name) => fix(f, name)} />)}
    </ul>
  );
  return (
    <>
      <a className="crumbs" href="#cast"><Icon name="back" size={14} /> All titles</a>
      <div className="page-head with-action">
        <div className="cast-head">
          <Poster ratingKey={data.showKey ?? data.ratingKey} title={data.title} />
          <div>
            <h1>{data.title}</h1>
            <p className="muted">{data.named} of {data.credited} {who(data)} recognized in {data.pictures.toLocaleString("en")} frames of the {data.source === "film" ? "video" : "preview thumbnails"}. Scanned {dayTime(data.at)}.</p>
            <p className="muted small">A correction applies to every scene of this title{data.showKey ? " and to the other episodes of this show" : ""}.{data.anime ? "" : " Other titles with the same actor also benefit from it."}</p>
          </div>
        </div>
        <button className="ghost" disabled={again} title="Scan this title again the next time it is played" onClick={() => api.castAgain(data.partId).then(() => setAgain(true)).catch(onError)}>{again ? "Will be scanned again" : "Scan again"}</button>
      </div>
      {again && <p className="note">This title will be scanned again the next time it is played. Your corrections are kept.</p>}
      <section className="card">
        <h3>Recognized</h3>
        {named.length ? cards(allNamed ? named : firstNamed) : <p className="empty">No {who(data)} were recognized in this title.</p>}
        {named.length > firstNamed.length && <button className="link cast-more" onClick={() => setAllNamed(!allNamed)}>{allNamed ? "Show fewer" : `Show all ${named.length}`}</button>}
      </section>
      {unnamed.length > 0 && (
        <section className="card">
          <h3>Not recognized</h3>
          <p className="muted small cast-about">Most of these are extras or faces that are small, dark or turned away. Choose a name for anyone you recognize.</p>
          {cards(all ? unnamed : unnamed.slice(0, UNNAMED_FIRST))}
          {unnamed.length > UNNAMED_FIRST && <button className="link cast-more" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${unnamed.length}`}</button>}
        </section>
      )}
      {nobody.length > 0 && (
        <section className="card">
          <h3>Marked as not in the cast</h3>
          {cards(nobody)}
        </section>
      )}
      {missing.length > 0 && (
        <section className="card">
          <h3>{data.anime ? "In the series but not recognized" : "Credited but not recognized"}</h3>
          <p className="small cast-missing">{missing.map((m) => (m.role ? `${m.name} (${m.role})` : m.name)).join(", ")}</p>
        </section>
      )}
    </>
  );
}

/** One face, as it looks in the title: who the bot takes it for, and who it is. */
function Face({ f, title, names, onFix }: { f: CastFace; title: CastOfTitle; names: CastOfTitle["members"]; onFix: (name: string | null) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const member = f.person === null ? null : title.members[f.person] ?? null;
  const known = f.shown && member;
  return (
    <li className="cast-face">
      <div className="cast-shots">
        {f.samples === 0 && <span className="muted small">{f.heard ? "Known from the names in the subtitles." : "No picture was kept of this face."}</span>}
        {Array.from({ length: Math.min(3, f.samples) }, (_, n) => (
          <img key={n} src={`/api/cast/${title.partId}/face/${f.index}/${n}?v=${title.at}`} alt="" width={72} height={72} loading="lazy" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
        ))}
      </div>
      <div className="cast-who">
        <strong>{known ? member.name : f.byHand ? "Not in the cast" : "Unnamed"}</strong>
        <span className="muted small">{known && member.role ? member.role : `On screen for ${lasting(f.seconds)}${f.from !== null ? `, first at ${clock(Math.round(f.from))}` : ""}`}</span>
        <span className="cast-badges">
          {f.byHand && <span className="badge info">Corrected</span>}
          {known && !f.byHand && f.sure < LESS_CERTAIN && <span className="badge warn" title="The bot was less certain about this face">Less certain</span>}
        </span>
      </div>
      {!f.heard && <select value="" disabled={saving} aria-label={known ? `Correct ${member.name}` : "Choose a name"} onChange={(e) => {
        const v = e.target.value;
        if (!v) return;
        setSaving(true);
        void onFix(v === NOBODY ? null : v).finally(() => setSaving(false));
      }}>
        <option value="">{saving ? "Saving…" : known ? "Correct the name…" : "Choose a name…"}</option>
        {!(f.byHand && !f.shown) && <option value={NOBODY}>Not in the cast</option>}
        {names.filter((n) => !known || n.name !== member.name).map((n) => <option key={n.name} value={n.name}>{n.role ? `${n.name} (${n.role})` : n.name}</option>)}
      </select>}
    </li>
  );
}
