import { useState } from "react";
import { clock, dayTime, duration } from "./format";
import { Icon } from "./icons";
import type { PlayCast } from "./types";
import { Avatar } from "./viz";

/** Not asked after for this long, a scan has stopped: nobody who has the feature on is watching. */
const QUIET_MS = 60_000;

const WHY: Record<NonNullable<PlayCast["why"]>, string> = {
  animated: "Animated titles other than anime are not scanned.",
  "no-pictures": "Plex has no preview thumbnails of this title, and its video could not be read.",
  "no-cast": "No one in the cast could be recognized.",
  failed: "The scan failed. It is tried again the next time the title is played.",
};

/** How the scan stands, in a word, and the colour of it. */
function status(c: PlayCast, ended: boolean): { label: string; tone: string; running: boolean } {
  const share = `${Math.floor(c.share * 100)}%`;
  if (c.state === "unavailable") return { label: c.why === "failed" ? "Failed" : "Not available", tone: c.why === "failed" ? "bad" : "muted", running: false };
  if (c.state === "ready") return c.keptAt ? { label: "Loaded from an earlier scan", tone: "good", running: false } : { label: "Complete", tone: "good", running: false };
  if (ended) return { label: `Stopped at ${share}`, tone: "muted", running: false };
  if (Date.now() - c.at > QUIET_MS) return { label: `Paused at ${share}`, tone: "muted", running: false };
  return c.state === "starting" ? { label: "Starting", tone: "muted", running: true } : { label: `Scanning ${share}`, tone: "info", running: true };
}

/**
 * "Cast in this scene" for the title of a session: how far its scan is, whom
 * it recognized, how long it took, and who has the feature on. In Activity as
 * it goes, in History as it ended.
 */
export function CastCard({ cast: c, ended = false, nameOf }: { cast: PlayCast; ended?: boolean; nameOf: (userId: string) => string | null }) {
  const [open, setOpen] = useState(false);
  const s = status(c, ended);
  const who = c.anime ? "characters" : "actors";
  const row = (label: string, value: React.ReactNode) => <span style={{ display: "contents" }} key={label}><dt>{label}</dt><dd>{value}</dd></span>;
  const people = c.users.map((id) => ({ id, name: nameOf(id) }));
  const scanned = c.state === "ready" || c.state === "scanning";
  return (
    <div className={`stream tone-${s.tone}${open ? " open" : ""}`}>
      <button className="stream-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="stream-main">
          <span className="stream-line">
            <span className="stream-n">Cast scan</span>
            <span className={`badge ${s.tone}`}>{s.label}</span>
            {scanned && <span className="stream-rate">{c.named} of {c.credited} {who} recognized</span>}
          </span>
          {scanned && (
            <span className="cast-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(c.share * 100)} aria-label="Scanned">
              <span className={s.running ? "running" : undefined} style={{ width: `${c.share * 100}%` }} />
            </span>
          )}
          <span className="stream-why muted">
            {c.state === "unavailable" ? WHY[c.why ?? "failed"]
              : c.state === "starting" ? "Reading what the cast looks like."
                : c.keptAt ? `Scanned ${dayTime(c.keptAt)} in ${duration(c.ms)}. Nothing had to be processed in this session.`
                  : c.state === "ready" ? `Took ${duration(c.ms)}, at low priority.`
                    : `${duration(c.ms)} so far, at low priority. ${ended ? "The rest is scanned the next time the title is played." : "The part being watched is scanned first."}`}
          </span>
        </span>
        <span className="stream-viewers">
          {people.map((p) => <Avatar key={p.id} id={p.id} name={p.name} tip />)}
          <span className="muted small">Enabled by {people.length}</span>
          <span className={`chev${open ? " open" : ""}`}><Icon name="chevron" size={16} /></span>
        </span>
      </button>
      {open && (
        <div className="stream-detail">
          <section className="detail-group">
            <h5><Icon name="cast" size={14} />Scan</h5>
            <dl className="grid">
              {row("Source", c.source === "film" ? "Video" : c.source ? "Preview thumbnails" : "—")}
              {row("Scanned", `${Math.floor(c.share * 100)}% of the title${c.from > 0 ? `, ${Math.round(c.from * 100)}% of it in an earlier session` : ""}`)}
              {row("Frames analyzed", c.pictures.toLocaleString("en"))}
              {row(c.anime ? "Characters recognized" : "Actors recognized", `${c.named} of ${c.credited}`)}
            </dl>
          </section>
          <section className="detail-group">
            <h5><Icon name="clock" size={14} />Timing</h5>
            <dl className="grid">
              {row("First names", c.firstMs === null ? (c.keptAt ? "At once" : "Not yet") : `After ${duration(c.firstMs)}`)}
              {row(c.state === "scanning" ? "Scanning for" : "Scan time", c.ms < 60_000 ? duration(c.ms) : clock(c.ms / 1000))}
              {c.workMs !== null && row("Processing time", `${c.workMs < 60_000 ? duration(c.workMs) : clock(c.workMs / 1000)}, without the pauses for playback`)}
              {c.keptAt && row("Scanned on", dayTime(c.keptAt))}
            </dl>
          </section>
          <section className="detail-group">
            <h5><Icon name="users" size={14} />Viewers</h5>
            <dl className="grid">
              {row("Enabled by", people.map((p) => p.name ?? p.id).join(", "))}
              {c.state === "ready" && row("Result", <a href={`#cast/${c.partId}`}>Review and correct names</a>)}
            </dl>
          </section>
        </div>
      )}
    </div>
  );
}
