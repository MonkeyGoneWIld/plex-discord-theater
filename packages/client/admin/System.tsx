import { useEffect, useState } from "react";
import { api, SignedOut } from "./api";
import type { ConfigView, HistorySummary, SettingsView } from "./types";
import { ago, bytes, dayTime } from "./format";
import { Icon } from "./icons";
import { SystemLoadPanel } from "./lazy";

function Fact({ icon, label, value, sub }: { icon: string; label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-head"><span className="stat-icon"><Icon name={icon} /></span><span className="stat-label">{label}</span></div>
      <div className="stat-value small-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

/** The server's status: its version and load, how its container is set up, and its history database. */
export function System({ onError }: { onError: (e: unknown) => void }) {
  const [data, setData] = useState<SettingsView | null>(null);
  const [container, setContainer] = useState<ConfigView["container"]>([]);

  useEffect(() => {
    api.settings().then(setData).catch(onError);
    api.config().then((c) => setContainer(c.container)).catch(onError);
  }, [onError]);
  if (!data) return <p className="empty">Loading…</p>;

  const sys = data.system;
  return (
    <>
      <div className="page-head">
        <h1>System</h1>
      </div>

      <div className="stats">
        <Fact icon="check" label="Version" value={String(sys.version ?? "—")} sub={`Node.js ${String(sys.node ?? "—")}`} />
        <Fact icon="clock" label="Uptime" value={sys.uptimeS === null || sys.uptimeS === undefined ? "—" : ago(Number(sys.uptimeS))}
          sub={sys.startedAt ? `Started ${dayTime(String(sys.startedAt))}` : undefined} />
        <Fact icon="pulse" label="Memory" value={sys.rssMB === null || sys.rssMB === undefined ? "—" : `${sys.rssMB} MB`}
          sub={sys.heapUsedMB !== null && sys.heapUsedMB !== undefined ? `JavaScript heap ${sys.heapUsedMB} MB` : undefined} />
        <Fact icon="caches" label="Platform" value={String(sys.platform ?? "—")} sub={`Process ${String(sys.pid ?? "—")}`} />
      </div>
      <SystemLoadPanel onError={onError} />
      <section className="card">
        <h3>Container</h3>
        <p className="note">Ports and folders belong to the container. Change them in your compose file, then recreate the container. Everything else is under <a href="#settings">Settings</a>.</p>
        <dl className="grid">
          {container.map((c) => (
            <span key={c.name} style={{ display: "contents" }}><dt>{c.label}</dt><dd className={c.value || c.name === "LOG_DIR" ? "mono" : undefined}>
              {c.value ?? (c.name === "LOG_DIR" && sys.logDir ? String(sys.logDir) : c.standard)}
            </dd></span>
          ))}
        </dl>
      </section>
      <HistoryFile onError={onError} />
    </>
  );
}

/** The history file: what it holds, and a copy to download. */
function HistoryFile({ onError }: { onError: (e: unknown) => void }) {
  const [summary, setSummary] = useState<HistorySummary | null>(null);
  const [none, setNone] = useState<string | null>(null);
  useEffect(() => {
    api.historyFile().then((f) => setSummary(f.summary)).catch((e: unknown) => {
      if (e instanceof SignedOut) onError(e);
      else setNone(e instanceof Error ? e.message : String(e));
    });
  }, [onError]);
  if (none) {
    return (
      <section className="card">
        <h3>History database</h3>
        <p className="muted">{none}. Recording the history needs a data folder that can be written to.</p>
      </section>
    );
  }
  if (!summary) return null;
  return (
    <section className="card">
      <h3>History database</h3>
      <dl className="grid">
        <dt>File</dt><dd className="mono">{summary.path}</dd>
        <dt>Size</dt><dd>{bytes(summary.bytes)}</dd>
        <dt>Contents</dt>
        <dd>
          {summary.plays} sessions ({summary.open} in progress), {summary.events} timeline events,
          {" "}{summary.usage} launches and joins, {summary.visits} visits, {summary.requests} requests, {summary.people} users
        </dd>
        <dt>Period covered</dt><dd>{summary.first ? `${dayTime(summary.first)} – ${dayTime(summary.last)}` : "No data yet"}</dd>
      </dl>

      <h4>Backup</h4>
      <p className="history-actions">
        <a className="button ghost" href="/api/export/admin.sqlite" download>Download database (admin.sqlite)</a>
        <span className="muted small">
          A snapshot of the database at the time of download. Individual lists can be exported as CSV or JSON from their pages.
        </span>
      </p>
      <p className="note">Old history can be deleted under <a href="#settings/dashboard">Settings, Dashboard</a>.</p>
    </section>
  );
}
