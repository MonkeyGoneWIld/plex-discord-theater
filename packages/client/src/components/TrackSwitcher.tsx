import { useState, useEffect } from "react";
import { fetchMeta, versionOf, type StreamTrack } from "../lib/api";
import { rememberTitleTracks, saveAudioPref, saveSubtitlePref, type TitleRef } from "../lib/trackPrefs";
import { QUALITY_LEVELS_KBPS, qualityLabel } from "../lib/quality";
import { setCastShown, useCastForAll, useCastFromHost, useCastOffered, useCastShown } from "../lib/castInScene";

import type { ZoomMode } from "../lib/videoZoom";

interface TrackSwitcherProps {
  ratingKey: string;
  /** Which of the title's files is playing, for the few Plex holds more than one
   *  of. Stream ids belong to a file, so listing the default copy's tracks while
   *  a different one plays offers choices that quietly do nothing. Undefined
   *  resolves to the default, which is what a single-file title has. */
  mediaIndex?: number;
  onClose: () => void;
  onTrackChange: (partId: number, audioStreamID?: number, subtitleStreamID?: number) => void;
  /**
   * Who a change here affects.
   *
   * "room" for the host, whose choice carries to everyone watching their stream;
   * "self" for everybody else, who forks onto a stream of their own. Both get
   * the full choice of tracks — the difference is only in the reach, and saying
   * so is the point: a host changing the audio for six people should know that
   * is what they are doing.
   */
  scope?: "room" | "self";
  /**
   * The tracks this client is actually watching.
   *
   * Not read from the metadata's `selected` flags any more. Those describe the
   * *item*, which is now pointed at whichever stream started most recently — so
   * a viewer who turned subtitles off saw English still ticked the moment
   * anybody else started an English stream. The room has several answers to
   * "which track is playing" and only one of them is yours.
   */
  currentAudioId?: number | null;
  currentSubtitleId?: number | null;
  zoomMode: ZoomMode;
  onZoomModeChange: (mode: ZoomMode) => void;
  /** This viewer's quality ceiling, kbps, 0 for none — see lib/quality.ts. */
  quality: number;
  onQualityChange: (kbps: number) => void;
  /** What the stream is now, for the Quality tab to say, e.g. "the original
   *  video, 30 Mbps". Null before it is known. */
  streamNow?: string | null;
  /** How "Cast in this scene" stands with this title, once it is enabled (castNow). */
  castNow?: string;
}

export function TrackSwitcher({
  ratingKey,
  mediaIndex,
  onClose,
  onTrackChange,
  scope = "self",
  currentAudioId,
  currentSubtitleId,
  zoomMode,
  onZoomModeChange,
  quality,
  onQualityChange,
  streamNow,
  castNow,
}: TrackSwitcherProps) {
  const [chosenTab, setTab] = useState<"audio" | "subtitles" | "quality" | "zoom" | "cast">("audio");
  const castOffered = useCastOffered();
  const castOn = useCastShown();
  const castForAll = useCastForAll();
  const castFromHost = useCastFromHost();
  const tab = chosenTab === "cast" && !castOffered ? "audio" : chosenTab;
  const [audioTracks, setAudioTracks] = useState<StreamTrack[]>([]);
  const [subtitleTracks, setSubtitleTracks] = useState<StreamTrack[]>([]);
  const [partId, setPartId] = useState<number | null>(null);
  // The film or show a pick here is remembered for.
  const [title, setTitle] = useState<TitleRef | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // The title can change while its details are on their way: the next
    // episode starts with this open. An answer for the one before is let go,
    // and the old tracks aren't offered meanwhile.
    let current = true;
    setLoading(true);
    fetchMeta(ratingKey)
      .then((meta) => {
        if (!current) return;
        const version = versionOf(meta, mediaIndex);
        setAudioTracks(version.audioTracks);
        setSubtitleTracks(version.subtitleTracks);
        setPartId(version.partId);
        setTitle({ ratingKey: meta.ratingKey, type: meta.type, grandparentRatingKey: meta.grandparentRatingKey });
      })
      .catch(console.error)
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [ratingKey, mediaIndex]);

  // What this client is on. Falls back to the item's own flags only when the
  // player didn't say — an older caller, or before the first assignment lands.
  const activeAudio = currentAudioId ?? audioTracks.find((t) => t.selected)?.id ?? null;
  const activeSubtitle =
    currentSubtitleId ?? subtitleTracks.find((t) => t.selected)?.id ?? 0;

  const handleSelect = (type: "audio" | "subtitle", streamId: number) => {
    if (partId == null) return;
    if (type === "audio") {
      // Remembered by language, like the subtitle below, so the next episode
      // starts on the same one rather than the file's default.
      const audio = audioTracks.find((t) => t.id === streamId) ?? null;
      saveAudioPref(audio);
      // And for this title in particular, whatever Settings say.
      if (title) rememberTitleTracks(title, { audio });
      onTrackChange(partId, streamId, undefined);
    } else {
      // Remember the choice (streamId 0 is the "None" row) so the next episode
      // comes up with the same kind of subtitle already on.
      const subtitle = subtitleTracks.find((t) => t.id === streamId) ?? null;
      saveSubtitlePref(subtitle, audioTracks.find((t) => t.id === activeAudio));
      if (title) rememberTitleTracks(title, { subtitle });
      onTrackChange(partId, undefined, streamId);
    }
    onClose();
  };

  return (
    <div style={styles.backdrop} onClick={onClose}>
      <div className="settings-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.header}>
          <span style={styles.headerTitle}>Settings</span>
          <button className="btn" onClick={onClose} style={styles.closeBtn}>{"\u2715"}</button>
        </div>

        <div style={styles.tabs}>
            <button className="btn"
              onClick={() => setTab("audio")}
              style={{ ...styles.tab, ...(tab === "audio" ? styles.tabActive : {}) }}
            >Audio</button>
            <button className="btn"
              onClick={() => setTab("subtitles")}
              style={{ ...styles.tab, ...(tab === "subtitles" ? styles.tabActive : {}) }}
            >Subtitles</button>
            <button className="btn"
              onClick={() => setTab("quality")}
              style={{ ...styles.tab, ...(tab === "quality" ? styles.tabActive : {}) }}
            >Quality</button>
            <button className="btn"
              onClick={() => setTab("zoom")}
              style={{ ...styles.tab, ...(tab === "zoom" ? styles.tabActive : {}) }}
            >Zoom</button>
            {castOffered && <button className="btn"
              onClick={() => setTab("cast")}
              style={{ ...styles.tab, ...(tab === "cast" ? styles.tabActive : {}) }}
            >Cast</button>}
        </div>

        {/* What a change here reaches. The host's carries; everyone else's
            forks onto a stream of their own, which nobody else sees. Quality
            is always the viewer's own, the host's included; Cast as the host
            sets it is for everybody (lib/castInScene). */}
        {tab !== "zoom" && <p style={styles.scopeNote}>
          {scope === "room" && tab !== "quality" && tab !== "cast"
            ? "Changes apply to everyone watching your stream."
            : tab === "cast" && castForAll
              ? "Changes apply to everyone in the activity."
              : "Changes apply to you only."}
        </p>}

        {tab === "quality" ? (
          <div className="settings-scroll" style={styles.trackList}>
            {[0, ...QUALITY_LEVELS_KBPS].map((kbps) => {
              const on = kbps === quality;
              return (
                <button className="btn"
                  key={kbps}
                  onClick={() => { onQualityChange(kbps); onClose(); }}
                  style={on ? styles.trackSelected : styles.track}
                >
                  <div style={{ color: on ? "#f0f0f0" : "#ccc", fontSize: 13 }}>
                    {kbps ? `Up to ${qualityLabel(kbps)}` : qualityLabel(0)}
                  </div>
                  {on && <span style={styles.checkmark}>{"\u2713"}</span>}
                </button>
              );
            })}
          </div>
        ) : tab === "cast" ? (
          // Stays open, as Zoom does: what comes of it is said here.
          <div className="settings-scroll" style={styles.trackList} role="radiogroup" aria-label="Cast in this scene">
            {([[false, "Off"], [true, "Enable for this session"]] as const).map(([value, label]) => {
              const on = castOn === value;
              // Whose doing it is, and how it stands with this title.
              const about = value && on ? [castFromHost ? "Enabled by the host" : "", castNow ?? ""].filter(Boolean).join(" · ") : "";
              return (
                <button className="btn"
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => { if (!on) setCastShown(value); }}
                  style={on ? styles.trackSelected : styles.track}
                >
                  <div>
                    <div style={{ color: on ? "#f0f0f0" : "#ccc", fontSize: 13 }}>{label}</div>
                    {about && <div role="status" style={{ color: "#888", fontSize: 11 }}>{about}</div>}
                  </div>
                  {on && <span style={styles.checkmark}>{"\u2713"}</span>}
                </button>
              );
            })}
          </div>
        ) : loading && tab !== "zoom" ? (
          <div style={styles.loading}>Loading tracks...</div>
        ) : tab === "audio" ? (
          <div className="settings-scroll" style={styles.trackList}>
            {audioTracks.map((t) => {
              const on = t.id === activeAudio;
              return (
                <button className="btn"
                  key={t.id}
                  onClick={() => handleSelect("audio", t.id)}
                  style={on ? styles.trackSelected : styles.track}
                >
                  <div>
                    <div style={{ color: on ? "#f0f0f0" : "#ccc", fontSize: 13 }}>{t.title}</div>
                    {t.codec && (
                      <div style={{ color: on ? "#888" : "#666", fontSize: 11 }}>
                        {t.codec}{t.channels ? ` ${t.channels}ch` : ""}
                      </div>
                    )}
                  </div>
                  {on && <span style={styles.checkmark}>{"\u2713"}</span>}
                </button>
              );
            })}
          </div>
        ) : tab === "subtitles" ? (
          <div className="settings-scroll" style={styles.trackList}>
            <button className="btn"
              onClick={() => handleSelect("subtitle", 0)}
              style={!activeSubtitle ? styles.trackSelected : styles.track}
            >
              <div style={{ color: !activeSubtitle ? "#f0f0f0" : "#ccc", fontSize: 13 }}>None</div>
              {!activeSubtitle && <span style={styles.checkmark}>{"\u2713"}</span>}
            </button>
            {subtitleTracks.map((t) => {
              const on = t.id === activeSubtitle;
              return (
                <button className="btn"
                  key={t.id}
                  onClick={() => handleSelect("subtitle", t.id)}
                  style={on ? styles.trackSelected : styles.track}
                >
                  <div>
                    <div style={{ color: on ? "#f0f0f0" : "#ccc", fontSize: 13 }}>{t.title}</div>
                    {/* A picture subtitle can only be burned in, which means
                        re-encoding the video for whoever picks it. Said here so
                        a text one, where there is one, is the obvious choice. */}
                    {!t.external && (
                      <div style={{ color: on ? "#888" : "#666", fontSize: 11 }}>
                        Picture subtitle · burned in, re-encodes the video
                      </div>
                    )}
                  </div>
                  {on && <span style={styles.checkmark}>{"\u2713"}</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="settings-scroll" style={styles.zoomList}>
            {([["normal", "Original"], ["fill", "Fill Screen"], ["width", "Match Width"], ["height", "Match Height"], ["16:9", "Widescreen (16:9)"], ["21:9", "Ultrawide (21:9)"], ["manual", "Custom Zoom"]] as const).map(([mode, label]) => (
              <button className="btn" key={mode} onClick={() => onZoomModeChange(mode)}
                style={zoomMode === mode ? styles.trackSelected : styles.track}>
                <div style={{ color: zoomMode === mode ? "#f0f0f0" : "#ccc", fontSize: 13 }}>{label}</div>
                {zoomMode === mode && <span style={styles.checkmark}>✓</span>}
              </button>
            ))}
          </div>
        )}

        <div style={styles.disclaimer}>
          {tab === "zoom"
            ? "Saved for this movie or show. Only affects your view."
            : tab === "cast"
              ? "Shows which actors are in the current scene and who they play, or in anime which characters and who voices them. It turns off again by itself when everyone has left the activity."
            : tab === "quality"
              ? `If the video keeps stopping to buffer, a lower quality gives you a stream your connection can keep up with. Kept for this title and the next episodes, through a pop-out or a short break; after half an hour away it is back to your default — set that in Settings on the home page.${streamNow ? ` Now: ${streamNow}.` : ""}`
            : tab === "subtitles"
              // The host's pick carries like their audio does (the note above
              // says so), so "only your view" would be wrong for them.
              ? `${scope === "room" ? "" : "Only affects your view. "}Text subtitles switch instantly; a picture subtitle that has to be burned into the video restarts the stream.`
              : "Changing tracks briefly restarts the stream at your current position."}
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: "absolute",
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 20,
  },
  modal: {
    width: "min(320px, calc(100% - 24px))",
    maxWidth: "calc(100% - 24px)",
    maxHeight: "calc(100% - 24px - var(--sait, 0px) - var(--saib, 0px))",
    minHeight: 0,
    boxSizing: "border-box",
    background: "rgba(13,13,13,0.95)",
    border: "1px solid rgba(255,255,255,0.1)",
    borderRadius: 12,
    padding: "clamp(14px, 3vw, 20px)",
    display: "flex",
    flexDirection: "column",
    gap: "clamp(12px, 2.5vw, 18px)",
    overflowY: "auto",
    overflowX: "hidden",
    overscrollBehavior: "contain",
    scrollbarWidth: "auto",
    scrollbarColor: "rgba(229,160,13,0.55) transparent",
    marginTop: "var(--sait, 0px)",
    marginBottom: "var(--saib, 0px)",
  },
  header: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerTitle: { color: "#f0f0f0", fontSize: 15, fontWeight: 600 },
  closeBtn: {
    width: 28, height: 28, borderRadius: "50%",
    background: "rgba(255,255,255,0.08)", border: "none",
    color: "#aaa", fontSize: 14, cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "inherit",
  },
  tabs: {
    flexShrink: 0,
    display: "flex", borderRadius: 8, overflow: "hidden",
    border: "1px solid rgba(255,255,255,0.08)",
  },
  tab: {
    // The width left over is shared out evenly: five equal tabs would be tight around "Subtitles".
    flex: "1 1 auto", padding: "8px 4px", textAlign: "center",
    background: "rgba(255,255,255,0.03)", color: "#888",
    fontSize: 12, fontWeight: 500, border: "none", cursor: "pointer", fontFamily: "inherit",
  },
  tabActive: {
    background: "rgba(229,160,13,0.15)", color: "#e5a00d", fontWeight: 600,
  },
  trackList: {
    display: "flex", flexDirection: "column", gap: 4, maxHeight: 240, overflowY: "auto",
  },
  zoomList: {
    display: "flex", flexDirection: "column", gap: 4,
    maxHeight: "calc(100dvh - 220px)", minHeight: 0, flexShrink: 1,
    overflowY: "auto", paddingRight: 4,
    scrollbarWidth: "auto", scrollbarColor: "rgba(229,160,13,0.7) transparent",
  },
  track: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    padding: "clamp(6px, 1.6vh, 8px) 10px", borderRadius: 6,
    background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)",
    cursor: "pointer", textAlign: "left", fontFamily: "inherit", color: "inherit",
  },
  trackSelected: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    padding: "clamp(6px, 1.6vh, 8px) 10px", borderRadius: 6,
    background: "rgba(229,160,13,0.12)", border: "1px solid rgba(229,160,13,0.3)",
    cursor: "pointer", textAlign: "left", fontFamily: "inherit", color: "inherit",
  },
  checkmark: { color: "#e5a00d", fontSize: 12 },
  scopeNote: {
    margin: 0,
    padding: "0 16px 10px",
    color: "#7d7d7d",
    fontSize: "12px",
    lineHeight: 1.4,
  },
  loading: { color: "#888", fontSize: 13, textAlign: "center", padding: 20 },
  disclaimer: {
    color: "#666", fontSize: 11, lineHeight: "1.4",
    borderTop: "1px solid rgba(255,255,255,0.06)", paddingTop: 12,
  },
};
