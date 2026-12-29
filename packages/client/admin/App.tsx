import { useCallback, useEffect, useRef, useState } from "react";
import { api, SignedOut } from "./api";
import type { Overview } from "./types";
import { NowPlaying } from "./NowPlaying";
import { Logs } from "./Logs";
import { Settings } from "./Settings";
import { System } from "./System";
import { Setup, setupPutOff } from "./Setup";
import { SignIn } from "./SignIn";
import { History } from "./History";
import { People } from "./People";
import { Places } from "./Places";
import { Requests } from "./Requests";
import { Visits } from "./Visits";
import { Caches } from "./Caches";
import { Cast } from "./Cast";
import { GraphsTab } from "./lazy";
import { timeOfDay } from "./format";
import { Tips } from "./parts";
import { liveFeed } from "./live";
import { Icon, Logo } from "./icons";

type Tab = "activity" | "history" | "visits" | "graphs" | "people" | "places" | "requests" | "cast" | "caches" | "logs" | "system" | "settings";
const TABS: Array<{ id: Tab; label: string; group: "Monitor" | "Library" | "System" }> = [
  { id: "activity", label: "Activity", group: "Monitor" },
  { id: "history", label: "History", group: "Monitor" },
  { id: "visits", label: "Visits", group: "Monitor" },
  { id: "graphs", label: "Statistics", group: "Monitor" },
  { id: "people", label: "Users", group: "Library" },
  { id: "places", label: "Discord Servers", group: "Library" },
  { id: "requests", label: "Requests", group: "Library" },
  { id: "cast", label: "Cast", group: "Library" },
  { id: "caches", label: "Caches", group: "System" },
  { id: "logs", label: "Logs", group: "System" },
  { id: "system", label: "System", group: "System" },
  { id: "settings", label: "Settings", group: "System" },
];
const GROUPS = ["Monitor", "Library", "System"] as const;

/** `#history/12`: the History page, session 12. `#setup`: the introduction for a new server, over everything else. */
interface Route { tab: Tab; id: string | null; setup: boolean }

function routeFromHash(): Route {
  const [h, id] = location.hash.replace("#", "").split("/");
  // "#now" is the page's address from before it was called Activity: bookmarks to it still open it.
  const tab = TABS.find((t) => t.id === (h === "now" ? "activity" : h))?.id ?? "activity";
  return { tab, id: id ? decodeURIComponent(id) : null, setup: h === "setup" };
}

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [password, setPassword] = useState({ setup: false, min: 12 });
  const [route, setRoute] = useState<Route>(routeFromHash);
  const { tab, id } = route;
  const [data, setData] = useState<Overview | null>(null);
  /** The Cast page is there while the feature is on, or while something is kept from when it was: from the sign-in's answer, then as each update says. */
  const [castThere, setCastThere] = useState(false);
  const cast = data?.cast ?? castThere;
  const [live, setLive] = useState<"connecting" | "live" | "lost">("connecting");
  const [problem, setProblem] = useState<string | null>(null);
  /** On a phone or tablet the pages are a menu under the bar at the top: closed by choosing one, going back, Escape, or a tap elsewhere. */
  const [menu, setMenu] = useState(false);

  const onError = useCallback((e: unknown) => {
    if (e instanceof SignedOut) setSignedIn(false);
    else setProblem(e instanceof Error ? e.message : String(e));
  }, []);

  /**
   * Signed in or not, and where to start: the introduction on a server just
   * set up (`first`: its password has only now been chosen), or whose
   * activity still waits for a setting; the settings, once that was put off,
   * or where they were lost and have to be looked through and confirmed.
   */
  const openWith = useCallback((first = false) => api.session().then((s) => {
    setPassword({ setup: s.setup, min: s.minPassword });
    setCastThere(!!s.cast);
    if (s.signedIn && !s.lost && (first || (s.missing && !setupPutOff()))) location.hash = "#setup";
    else if (s.unfinished && !/^#(settings|setup)/.test(location.hash)) location.hash = "#settings/connection";
    setSignedIn(s.signedIn);
  }).catch(() => setSignedIn(false)), []);

  useEffect(() => {
    // Opened with nothing after the address: Activity, and the address says so.
    if (!location.hash.replace("#", "") || location.hash === "#now") history.replaceState(null, "", "#activity");
    void openWith();
    const onHash = () => {
      setRoute(routeFromHash());
      setMenu(false);
      scrollTo(0, 0);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, [openWith]);

  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!bar.current?.contains(e.target as Node)) setMenu(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    addEventListener("pointerdown", away);
    addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", key); };
  }, [menu]);

  // The live feed, while signed in: opened again after a restart of the bot or a quiet spell
  // (live.ts); a session that ended says so, and the page goes back to its sign-in.
  useEffect(() => {
    if (!signedIn) return;
    return liveFeed<Overview>({
      url: "/api/live",
      onData: setData,
      onState: setLive,
      onSignedOut: () => setSignedIn(false),
      signedIn: () => api.session().then((s) => s.signedIn),
    });
  }, [signedIn]);

  // The browser tab says what is playing, so it can be told at a glance.
  const sessions = data?.rooms.filter((r) => r.ratingKey).length ?? 0;
  useEffect(() => {
    document.title = sessions > 0 ? `(${sessions}) Theater Dashboard` : "Theater Dashboard";
  }, [sessions]);

  if (signedIn === null) return <p className="empty">Loading…</p>;
  if (!signedIn) return <SignIn setup={password.setup} minPassword={password.min} onDone={() => void openWith(password.setup)} />;
  if (route.setup) return <Setup onSignedOut={() => setSignedIn(false)} />;

  const here = TABS.find((t) => t.id === tab)!;
  return (
    <div className="shell">
      <Tips />
      <aside ref={bar} className={`sidebar${menu ? " open" : ""}`}>
        <a className="brand" href="#activity" aria-label="Theater Dashboard" onClick={() => setMenu(false)}><Logo /><span>Theater<br /><small>Dashboard</small></span></a>
        <button type="button" className="nav-toggle" aria-expanded={menu} aria-controls="pages" onClick={() => setMenu(!menu)}>
          <Icon name={here.id} /><span>{here.label}</span>
          {here.id === "activity" && sessions > 0 && <span className="nav-count">{sessions}</span>}
          <Icon name="chevron" size={15} />
        </button>
        <nav id="pages" aria-label="Pages">
          {GROUPS.map((g) => (
            <div key={g} className="nav-group">
              <div className="nav-label">{g}</div>
              {TABS.filter((t) => t.group === g && (t.id !== "cast" || cast)).map((t) => (
                <a key={t.id} href={`#${t.id}`} title={t.label} aria-label={t.label} aria-current={tab === t.id ? "page" : undefined}
                  className={tab === t.id ? "nav-item active" : "nav-item"} onClick={() => setMenu(false)}>
                  <Icon name={t.id} />
                  <span>{t.label}</span>
                  {t.id === "activity" && sessions > 0 && <span className="nav-count">{sessions}</span>}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={`live ${live}`}>
            <span className="dot" />{live === "live" ? "Live" : live === "lost" ? "Reconnecting…" : "Connecting…"}
            {data && <span className="muted"> · {timeOfDay(data.at)}</span>}
          </span>
          <button className="ghost signout" title="Sign out" onClick={async () => {
            await api.logout().catch(() => {});
            setSignedIn(false);
            setData(null);
          }}><Icon name="signout" size={16} /><span>Sign out</span></button>
        </div>
      </aside>
      <div className="main">
        {problem && (
          <div className="banner" role="alert">
            <Icon name="alert" size={16} /> {problem} <button className="link" onClick={() => setProblem(null)}>Dismiss</button>
          </div>
        )}
        <main className={`content${(tab === "history" && !id) || tab === "visits" ? " wide" : ""}`}>
          {tab === "activity" && <NowPlaying data={data} />}
          {tab === "history" && <History key={id ?? ""} id={id} onError={onError} />}
          {tab === "visits" && <Visits onError={onError} />}
          {tab === "graphs" && <GraphsTab onError={onError} />}
          {tab === "people" && <People key={id ?? ""} id={id} onError={onError} />}
          {tab === "places" && <Places onError={onError} />}
          {tab === "requests" && <Requests onError={onError} />}
          {tab === "cast" && <Cast key={id ?? ""} id={id} onError={onError} />}
          {tab === "caches" && <Caches onError={onError} />}
          {tab === "logs" && <Logs onError={onError} route={id} />}
          {tab === "system" && <System onError={onError} />}
          {tab === "settings" && <Settings onError={onError} route={id} />}
        </main>
      </div>
    </div>
  );
}
