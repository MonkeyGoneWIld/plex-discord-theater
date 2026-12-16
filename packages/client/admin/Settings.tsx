import { useCallback, useEffect, useState } from "react";
import { api, SignedOut } from "./api";
import type { HistorySummary, SettingsView, TrimCounts } from "./types";
import { ago, bytes, dateTime, dayTime } from "./format";
import { Icon } from "./icons";
import { SystemLoadPanel } from "./lazy";

/** Each setting's group, by its name: the first that matches. */
const GROUPS: Array<[string, RegExp, string]> = [
  ["Plex", /^PLEX_/, "The Plex server and account the Activity plays from."],
  ["Discord", /^(DISCORD_|REDIRECT_URI|ALLOWED_ORIGINS|HOST_REQUESTS|PRESENCE)/, "The Discord application, its sign-in, and room behaviour."],
  ["FFmpeg engine", /^(FFMPEG_|PLAYBACK_ENGINE)/, "FFmpeg on this server: hardware acceleration, presets, subtitles and seek previews."],
  ["Playback and quality", /^(DIRECT_STREAM|VIDEO_|AUDIO_|QUALITY|.*BITRATE)/, "Direct play and direct stream rules, and transcoding bitrates."],
  ["Caches and storage", /^(THUMB_|WARM_|.*CACHE|DATA_|PREVIEW)/, "Storage locations, size limits and retention."],
  ["Integrations", /^(SEERR_|TMDB_|TVDB_|QBT_|TRAKT_)/, "Seerr requests, TMDB and TVDB metadata, and the qBittorrent manager."],
  ["Dashboard", /^ADMIN_/, "The Theater Dashboard, its port and password."],
  ["Logging", /^(LOG_|DEBUG)/, "Log files and their detail."],
  ["Server", /^(PORT|NODE_ENV|SESSION_|HOST|TRUST_|TZ)/, "The web server that hosts the Activity."],
];
const groupOf = (name: string) => GROUPS.find(([, re]) => re.test(name))?.[0] ?? "Other";

function Fact({ icon, label, value, sub }: { icon: string; label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-head"><span className="stat-icon"><Icon name={icon} /></span><span className="stat-label">{label}</span></div>
      <div className="stat-value small-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

/** The server's status, its history database, and its configuration, read-only. */
export function Settings({ onError }: { onError: (e: unknown) => void }) {
  const [data, setData] = useState<SettingsView | null>(null);
  const [filter, setFilter] = useState("");
  const [unset, setUnset] = useState(false);

  useEffect(() => { api.settings().then(setData).catch(onError); }, [onError]);
  if (!data) return <p className="empty">Loading…</p>;

  const sys = data.system;
  const f = filter.trim().toUpperCase();
  const rows = data.settings.filter((s) => (unset || s.set) && (!f || s.name.includes(f)));
  const names = [...GROUPS.map(([g]) => g), "Other"];
  const total = data.settings.filter((s) => s.set).length;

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
        <h3>Paths</h3>
        <dl className="grid">
          <dt>Log directory</dt><dd className="mono">{String(sys.logDir ?? "—")}</dd>
          {Object.entries(sys).filter(([k]) => !["version", "node", "uptimeS", "startedAt", "rssMB", "heapUsedMB", "platform", "pid", "logDir"].includes(k))
            .map(([k, v]) => <span key={k} style={{ display: "contents" }}><dt>{k}</dt><dd className="mono">{v === null ? "—" : String(v)}</dd></span>)}
        </dl>
      </section>

      <HistoryFile onError={onError} />
      <CodecMarks onError={onError} />

      <section className="card">
        <div className="panel-head">
          <h3>Configuration</h3>
          <span className="muted small">{total} of {data.settings.length} settings are set</span>
        </div>
        <p className="note">
          Read-only. To change a setting, edit your Docker Compose file or <span className="mono">.env</span> and restart the container.
          Secret values are not shown.
        </p>
        <div className="toolbar config-tools">
          <label className="grow">
            <span>Filter by name</span>
            <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="For example FFMPEG" />
          </label>
          <label className="check">
            <input type="checkbox" checked={unset} onChange={(e) => setUnset(e.target.checked)} /> Include settings left at their default
          </label>
        </div>
        {rows.length === 0 && <p className="empty">No settings match.</p>}
        {names.map((g) => {
          const mine = rows.filter((s) => groupOf(s.name) === g);
          if (mine.length === 0) return null;
          const about = GROUPS.find(([name]) => name === g)?.[2];
          return (
            <details key={g} className="config-group" open={!!f || mine.some((s) => s.set)}>
              <summary>
                <span className="config-name">{g}</span>
                <span className="muted small">{about}</span>
                <span className="badge muted">{mine.filter((s) => s.set).length} set{unset ? ` of ${mine.length}` : ""}</span>
              </summary>
              <table className="table config">
                <tbody>
                  {mine.map((s) => (
                    <tr key={s.name}>
                      <td className="mono">{s.name}</td>
                      <td className={s.set ? (s.secret ? "muted" : "mono") : "muted"}>
                        {s.set ? (s.secret ? <span className="badge good">Set</span> : s.value) : "Default"}
                        {s.set && s.secret && s.value ? <span className="muted small"> {String(s.value).replace(/^set · /, "")}</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          );
        })}
      </section>
    </>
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
        When a device fails to decode a stream, drops frames on it or its picture sticks, it remembers that and is given a
        lighter stream of its own, transcoded for it (shown on Activity as, for example, "10-bit video: frames dropped by the
        client"). A device tries again by itself after two weeks, longer if it fails again soon after, and each viewer can
        reset their own device under Settings in the Activity.
      </p>
      <dl className="grid">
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

/** The history file: what it holds, a copy to download, and removing what is old. */
function HistoryFile({ onError }: { onError: (e: unknown) => void }) {
  const [summary, setSummary] = useState<HistorySummary | null>(null);
  const [none, setNone] = useState<string | null>(null);
  const [days, setDays] = useState("365");
  const [preview, setPreview] = useState<TrimCounts | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOut) onError(e);
    else setNone(e instanceof Error ? e.message : String(e));
  }, [onError]);
  const load = useCallback(() => api.historyFile().then((f) => setSummary(f.summary)).catch(fail), [fail]);
  useEffect(() => { load(); }, [load]);

  if (none) {
    return (
      <section className="card">
        <h3>History database</h3>
        <p className="muted">{none}. History recording needs ADMIN_PASSWORD set and a writable data folder.</p>
      </section>
    );
  }
  if (!summary) return null;
  const n = Number(days);
  const valid = Number.isInteger(n) && n >= 1 && n <= MAX_DAYS;
  const nothing = preview && preview.plays + preview.events + preview.usage + preview.requests + preview.people === 0;
  return (
    <section className="card">
      <h3>History database</h3>
      <dl className="grid">
        <dt>File</dt><dd className="mono">{summary.path}</dd>
        <dt>Size</dt><dd>{bytes(summary.bytes)}</dd>
        <dt>Contents</dt>
        <dd>
          {summary.plays} sessions ({summary.open} in progress), {summary.events} timeline events,
          {" "}{summary.usage} launches and joins, {summary.requests} requests, {summary.people} users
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

      <h4>Delete old history</h4>
      <form className="toolbar" onSubmit={(e) => {
        e.preventDefault();
        setDone(null);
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
      {preview && (
        <div className="confirm" role="alert">
          {nothing ? <p>No history is older than {n} {n === 1 ? "day" : "days"} ({dateTime(preview.before)}). Nothing would be deleted.</p> : (
            <>
              <p>
                This deletes everything older than {n} {n === 1 ? "day" : "days"}, recorded before {dateTime(preview.before)}: <strong>{preview.plays} sessions</strong> with
                their viewers, streams and {preview.events} timeline events; {preview.usage} launches and joins;
                {" "}{preview.requests} requests; and {preview.people} users not seen since. Sessions in progress are kept.
              </p>
              <p><strong>This cannot be undone.</strong> Download the database first if you want to keep a copy.</p>
              <div className="confirm-actions">
                <button className="danger" disabled={busy} onClick={() => {
                  setBusy(true);
                  api.trim(n).then((r) => {
                    setPreview(null);
                    setDone(`Deleted ${r.plays} sessions, ${r.events} timeline events, ${r.usage} launches and joins, ${r.requests} requests `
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

function Pair({ label, value }: { label: string; value: string }) {
  return <><dt>{label}</dt><dd className="mono">{value}</dd></>;
}
