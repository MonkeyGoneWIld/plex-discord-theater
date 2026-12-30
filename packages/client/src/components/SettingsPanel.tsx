import { useEffect, useState } from "react";
import { fetchHistorySettings, updateHistorySettings, type HistorySaveMode } from "../lib/api";
import { BOOST_ACCENT, MAX_LEVEL, boostAvailable } from "../lib/audioBoost";
import { LANGUAGES, languageName, shortLanguageCode } from "../lib/languages";
import { QUALITY_LEVELS_KBPS, defaultQuality, qualityLabel, setDefaultQuality } from "../lib/quality";
import { resetSavedSettings } from "../lib/savedSettings";
import { useSubtitleStyle } from "../lib/subtitleStyle";
import {
  chooseAudioLanguage,
  chooseSubtitleLanguage,
  loadAudioPref,
  loadSubtitlePref,
  setSubtitlesOnlyForForeignAudio,
  subtitlesOnlyForForeignAudio,
} from "../lib/trackPrefs";
import { chooseVolume as rememberVolume, loadVolume } from "../lib/volume";
import { MARKS_CLEARED_EVENT, MARK_NAMES, clearCodecMarks, codecMarks, type CodecMark } from "../lib/codecMarks";
import { setCastShown, useCastForAll, useCastFromHost, useCastOffered, useCastShown } from "../lib/castInScene";
import { TEN_BIT_EVENT, setTenBitTranscoded, tenBitTranscoded } from "../lib/tenBit";
import { SUBTITLE_FONT_SCALE, subtitleBottomPercent, subtitleTextStyle } from "./SubtitleLayer";
import { SubtitleLookControls } from "./SubtitleLook";
import { WithHelp } from "./Help";

/**
 * This viewer's own settings, from the header.
 *
 * Everything here is what a player starts with — the quality, the volume, the
 * subtitle and audio language, how subtitles look — and is saved on this
 * device (watch history is the exception: it is saved to the Discord account,
 * and only changes what gets recorded from now on). Quality changed while
 * watching lasts for that sitting, so this is where its default is kept; the
 * volume is simply the last one used, here or in the player. A language
 * chosen here is kept until it is changed here; "last picked" follows the
 * player. None of it reaches anyone else in the room.
 */
interface SettingsPanelProps {
  onClose: () => void;
}

interface StoredPref {
  off?: boolean;
  original?: boolean;
  pinned?: boolean;
  languageCode?: string | null;
  language?: string | null;
  title?: string | null;
}

/** A select's value for a language chosen in Settings, or "last" for one that
 *  follows whatever is picked while watching. */
function prefValue(pref: StoredPref | null): string {
  if (!pref?.pinned) return "last";
  if (pref.off) return "off";
  if (pref.original) return "original";
  const code = shortLanguageCode(pref.languageCode);
  if (code && LANGUAGES.some((l) => l.code === code)) return `lang:${code}`;
  const byName = LANGUAGES.find((l) => l.name.toLowerCase() === (pref.language ?? "").toLowerCase());
  return byName ? `lang:${byName.code}` : "last";
}

/** The language a stored preference names, by name. */
function prefLanguage(pref: StoredPref | null): string | null {
  if (!pref || pref.off || pref.original) return null;
  if (pref.language) return pref.language;
  const code = shortLanguageCode(pref.languageCode);
  return code ? languageName(code) : null;
}

/**
 * The "last picked" option, saying what that is at the moment: "Last picked —
 * English (Signs & Songs)", for a particular track picked while watching.
 */
function lastPickedLabel(pref: StoredPref | null): string {
  if (!pref || pref.pinned) return "Last picked while watching";
  if (pref.off) return "Last picked — off";
  const language = prefLanguage(pref);
  if (!language) return "Last picked while watching";
  const title = (pref.title ?? "").replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const detail = title && title.toLowerCase() !== language.toLowerCase() ? ` (${title})` : "";
  return `Last picked — ${language}${detail}`;
}

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const look = useSubtitleStyle();
  // Re-read from storage after anything that changes it underneath — a reset.
  const [epoch, setEpoch] = useState(0);
  // As far as the player's own slider goes: 200%, where the boost can be had.
  const maxVolume = Math.round((boostAvailable() ? MAX_LEVEL : 1) * 100);
  const readVolume = () => Math.round(Math.min(maxVolume / 100, loadVolume()) * 100);
  const [quality, setQuality] = useState(defaultQuality);
  const [volume, setVolume] = useState(readVolume);
  const [subtitle, setSubtitle] = useState(() => loadSubtitlePref());
  const [foreignOnly, setForeignOnly] = useState(subtitlesOnlyForForeignAudio);
  const [audio, setAudio] = useState(() => loadAudioPref());
  const [historyMode, setHistoryMode] = useState<HistorySaveMode | null>(null);
  const [historyNote, setHistoryNote] = useState<string | null>(null);
  const [reset, setReset] = useState<"idle" | "confirm" | number>("idle");

  useEffect(() => {
    setQuality(defaultQuality());
    setVolume(readVolume());
    setSubtitle(loadSubtitlePref());
    setForeignOnly(subtitlesOnlyForForeignAudio());
    setAudio(loadAudioPref());
    // readVolume reads storage, and maxVolume doesn't change while this is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);

  useEffect(() => {
    let cancelled = false;
    fetchHistorySettings()
      .then((s) => { if (!cancelled) setHistoryMode(s.saveMode); })
      .catch(() => { if (!cancelled) setHistoryNote("Couldn't load your history setting."); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const chooseQuality = (kbps: number) => {
    setDefaultQuality(kbps);
    setQuality(kbps);
  };
  const chooseVolume = (percent: number) => {
    setVolume(percent);
    rememberVolume(percent / 100);
  };
  const language = (value: string) => ({ code: value.slice(5), name: languageName(value.slice(5)) });
  const chooseSubtitle = (value: string) => {
    chooseSubtitleLanguage(value === "last" || value === "off" ? value : language(value));
    setSubtitle(loadSubtitlePref());
  };
  const chooseWhen = (value: string) => {
    setSubtitlesOnlyForForeignAudio(value === "foreign");
    setForeignOnly(subtitlesOnlyForForeignAudio());
  };
  const chooseAudio = (value: string) => {
    chooseAudioLanguage(value === "last" || value === "original" ? value : language(value));
    setAudio(loadAudioPref());
  };
  const chooseHistory = (mode: HistorySaveMode) => {
    const before = historyMode;
    setHistoryMode(mode);
    setHistoryNote(null);
    updateHistorySettings(mode)
      .catch(() => {
        setHistoryMode(before);
        setHistoryNote("Couldn't save your history setting.");
      });
  };

  const subtitleLanguage = prefLanguage(subtitle);
  // Subtitles turned off here: there is no "when" to them. (Off as the last
  // pick is different — the next pick while watching turns them back on.)
  const offHere = !!(subtitle?.off && subtitle.pinned);
  const boosted = volume > 100;

  // Sized and placed as on a picture this size, so Size and Position show
  // here as they will over a film. (cqh: a hundredth of the preview's height.)
  const sample = subtitleTextStyle(look, `max(11px, ${(SUBTITLE_FONT_SCALE * 100).toFixed(1)}cqh)`);

  return (
    <div style={styles.backdrop} onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="settings-scroll"
        style={styles.dialog}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div style={styles.titleRow}>
          <h2 id="settings-title" style={styles.title}>Settings</h2>
          <button className="btn" type="button" aria-label="Close settings" onClick={onClose} style={styles.closeBtn}>
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <section style={styles.section}>
          <SectionTitle title="Default quality" help="Choose a lower quality if videos buffer." />
          <div style={styles.chips} role="radiogroup" aria-label="Default quality">
            {[0, ...QUALITY_LEVELS_KBPS].map((kbps) => (
              <button key={kbps} className="btn" type="button" role="radio" aria-checked={quality === kbps}
                onClick={() => chooseQuality(kbps)}
                style={{ ...styles.chip, ...(quality === kbps ? styles.chipOn : {}) }}>
                {kbps ? `Up to ${qualityLabel(kbps)}` : qualityLabel(0)}
              </button>
            ))}
          </div>
        </section>

        <section style={styles.section}>
          <SectionTitle title="Volume" />
          <div style={styles.volumeRow}>
            <input type="range" min={5} max={maxVolume} step={5} value={volume} aria-label="Volume"
              onChange={(e) => chooseVolume(Number(e.target.value))}
              style={{ ...styles.range, accentColor: boosted ? BOOST_ACCENT : "#e5a00d" }} />
            <span style={{ ...styles.reading, ...(boosted ? { color: BOOST_ACCENT } : {}) }}>{volume}%</span>
          </div>
        </section>

        <section style={styles.section}>
          <SectionTitle title="Subtitles and audio" />
          <label style={styles.field}>
            <span style={styles.fieldLabel}>Subtitles</span>
            <select value={prefValue(subtitle)} onChange={(e) => chooseSubtitle(e.target.value)} style={styles.select}>
              <option value="last">{lastPickedLabel(subtitle)}</option>
              <option value="off">Off</option>
              {LANGUAGES.map((l) => <option key={l.code} value={`lang:${l.code}`}>{l.name}</option>)}
            </select>
          </label>
          <label style={styles.field}>
            <span style={styles.fieldLabel}>Show them</span>
            <select value={foreignOnly ? "foreign" : "always"} onChange={(e) => chooseWhen(e.target.value)}
              disabled={offHere} style={{ ...styles.select, ...(offHere ? styles.selectOff : {}) }}>
              <option value="always">Always</option>
              <option value="foreign">
                {subtitleLanguage
                  ? `Only when the audio isn't ${subtitleLanguage}`
                  : "Only when the audio is in another language"}
              </option>
            </select>
          </label>
          <label style={{ ...styles.field, marginBottom: 0 }}>
            <span style={styles.fieldLabel}>Audio</span>
            <select value={prefValue(audio)} onChange={(e) => chooseAudio(e.target.value)} style={styles.select}>
              <option value="original">Original language</option>
              <option value="last">{lastPickedLabel(audio)}</option>
              {LANGUAGES.map((l) => <option key={l.code} value={`lang:${l.code}`}>{l.name}</option>)}
            </select>
          </label>
        </section>

        <section style={styles.section}>
          <SectionTitle title="Subtitle look" />
          {/* A line in the chosen look over something like a picture, since
              there is no film here to judge it against. */}
          <div style={styles.preview} aria-hidden="true">
            <div style={{ ...styles.sampleLine, ...sample, bottom: `${subtitleBottomPercent(look.raise)}%` }}>
              {look.background === "box"
                ? <span style={styles.sampleBox}>This is how subtitles will look.</span>
                : "This is how subtitles will look."}
            </div>
          </div>
          <div style={styles.lookControls}>
            <SubtitleLookControls />
          </div>
        </section>

        <section style={styles.section}>
          <SectionTitle title="Watch history" />
          <div style={styles.chips} role="radiogroup" aria-label="Save watch history" aria-busy={historyMode === null}>
            {([
              ["all", "All watch parties"],
              ["host_only", "Only when I host"],
            ] as Array<[HistorySaveMode, string]>).map(([mode, label]) => (
              <button key={mode} className="btn" type="button" role="radio" aria-checked={historyMode === mode}
                disabled={historyMode === null}
                onClick={() => chooseHistory(mode)}
                style={{ ...styles.chip, ...(historyMode === mode ? styles.chipOn : {}) }}>
                {label}
              </button>
            ))}
          </div>
          {historyNote && <p style={styles.note} role="status">{historyNote}</p>}
        </section>

        <CastChoice />
        <TenBitChoice />
        <DeviceChecks />

        <section style={{ ...styles.section, ...styles.lastSection }}>
          {reset === "idle" ? (
            <button className="btn" type="button" style={styles.quietBtn} onClick={() => setReset("confirm")}>
              Reset all settings
            </button>
          ) : reset === "confirm" ? (
            <div style={styles.confirmRow} role="group" aria-label="Confirm reset">
              <span style={styles.confirmAsk}>Reset all settings on this device?</span>
              <button className="btn" type="button" style={styles.quietBtn} onClick={() => setReset("idle")}>Cancel</button>
              <button className="btn" type="button" style={styles.primaryBtn}
                onClick={() => { setReset(resetSavedSettings()); setEpoch((n) => n + 1); }}>
                Reset
              </button>
            </div>
          ) : (
            <div role="status" style={styles.done}>
              {reset > 0 ? "All settings have been reset." : "All settings are already at their defaults."}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** A section's name, with a description behind a "?" where one is needed. */
function SectionTitle({ title, help }: { title: string; help?: string }) {
  return (
    <div style={styles.sectionHead}>
      <WithHelp about={title} help={help} textStyle={styles.helpText}>
        <h3 style={styles.sectionTitle}>{title}</h3>
      </WithHelp>
    </div>
  );
}

/** Whether this viewer's player offers "Cast in this scene" (lib/castInScene). Not here where the server has it off. */
function CastChoice() {
  const on = useCastShown();
  const offered = useCastOffered();
  const forAll = useCastForAll();
  const fromHost = useCastFromHost();
  if (!offered) return null;
  return (
    <section style={styles.section}>
      <SectionTitle title="Cast in this scene"
        help={`Shows who is on screen while you watch.${forAll ? " Applies to everyone in the activity." : fromHost ? " Enabled by the host." : ""}`} />
      <div style={styles.chips} role="radiogroup" aria-label="Cast in this scene">
        {([[false, "Off"], [true, "Enable for this session"]] as Array<[boolean, string]>).map(([value, label]) => (
          <button key={label} className="btn" type="button" role="radio" aria-checked={on === value}
            onClick={() => { if (on !== value) setCastShown(value); }}
            style={{ ...styles.chip, ...(on === value ? styles.chipOn : {}) }}>
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

/** 10-bit video as it is, or made 8-bit for this viewer (lib/tenBit). The room is told at once. */
function TenBitChoice() {
  const [on, setOn] = useState(tenBitTranscoded);
  useEffect(() => {
    const read = () => setOn(tenBitTranscoded());
    window.addEventListener(TEN_BIT_EVENT, read);
    return () => window.removeEventListener(TEN_BIT_EVENT, read);
  }, []);
  return (
    <section style={styles.section}>
      <SectionTitle title="10-bit video" help="Transcode if 10-bit titles stutter on this device. HDR titles are then shown in SDR." />
      <div style={styles.chips} role="radiogroup" aria-label="10-bit video">
        {([[false, "Original"], [true, "Transcode to 8-bit"]] as Array<[boolean, string]>).map(([value, label]) => (
          <button key={label} className="btn" type="button" role="radio" aria-checked={on === value}
            onClick={() => { if (on !== value) setTenBitTranscoded(value); }}
            style={{ ...styles.chip, ...(on === value ? styles.chipOn : {}) }}>
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

const DAY = (at: number) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * What this device found it couldn't play, and is given re-encoded instead
 * (lib/codecMarks), with a button to try it again before its day. The room is
 * told at once, and a player in a watch party goes back to the stream the
 * others are on. Not here at all while there is nothing of the kind.
 */
function DeviceChecks() {
  const [marks, setMarks] = useState<CodecMark[]>(() => codecMarks());
  const [cleared, setCleared] = useState(false);
  if (!marks.length && !cleared) return null;
  return (
    <section style={styles.section}>
      <SectionTitle title="Playback on this device" help={marks.length ? "These formats did not play smoothly on this device, so they are transcoded for you." : undefined} />
      {marks.length === 0 ? (
        <p style={{ ...styles.note, marginTop: 0 }} role="status">The original format will be used from now on.</p>
      ) : (
        <>
          <ul style={styles.markList}>
            {marks.map((m) => (
              <li key={m.cap} style={styles.markItem}>
                <strong>{MARK_NAMES[m.cap]}</strong>: transcoded until {DAY(m.until)}
              </li>
            ))}
          </ul>
          <button className="btn" type="button" style={styles.quietBtn} onClick={() => {
            const caps = clearCodecMarks();
            window.dispatchEvent(new CustomEvent(MARKS_CLEARED_EVENT, { detail: caps }));
            setMarks(codecMarks());
            setCleared(true);
          }}>
            Use the original
          </button>
        </>
      )}
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  markList: { margin: "0 0 12px", padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "6px", color: "#ccc", fontSize: "13px", lineHeight: 1.5 },
  markItem: { margin: 0 },
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "calc(16px + var(--sait, 0px)) 16px calc(16px + var(--saib, 0px))",
    background: "rgba(0,0,0,0.62)",
  },
  dialog: {
    width: "min(520px, 100%)",
    maxHeight: "100%",
    overflowY: "auto",
    overscrollBehavior: "contain",
    boxSizing: "border-box",
    padding: "22px 22px 18px",
    borderRadius: "14px",
    border: "1px solid rgba(255,255,255,0.1)",
    background: "rgba(16,16,17,0.97)",
    boxShadow: "0 20px 64px rgba(0,0,0,0.55)",
    color: "#f0f0f0",
  },
  titleRow: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" },
  title: { margin: 0, fontSize: "22px", fontWeight: 700 },
  closeBtn: {
    width: "32px", height: "32px", borderRadius: "50%", border: "none",
    background: "rgba(255,255,255,0.08)", color: "#bbb", cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center",
  },
  section: { padding: "16px 0", borderBottom: "1px solid rgba(255,255,255,0.07)" },
  lastSection: { borderBottom: "none", paddingBottom: "4px" },
  sectionHead: { marginBottom: "10px" },
  sectionTitle: { margin: 0, fontSize: "15px", fontWeight: 700, lineHeight: 1.35 },
  helpText: { marginTop: "4px" },
  chips: { display: "flex", flexWrap: "wrap", gap: "8px" },
  chip: {
    padding: "7px 12px",
    borderRadius: "999px",
    background: "rgba(255,255,255,0.06)",
    border: "1px solid rgba(255,255,255,0.14)",
    color: "#ddd",
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  chipOn: { background: "rgba(229,160,13,0.16)", border: "1px solid rgba(229,160,13,0.65)", color: "#e5a00d" },
  note: { margin: "10px 0 0", color: "#8a8a8a", fontSize: "12px", lineHeight: 1.5 },
  volumeRow: { display: "flex", alignItems: "center", gap: "12px" },
  range: { flex: 1, accentColor: "#e5a00d", cursor: "pointer" },
  reading: { minWidth: "44px", textAlign: "right", fontWeight: 700, fontVariantNumeric: "tabular-nums" },
  field: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "8px" },
  fieldLabel: { width: "78px", flexShrink: 0, color: "#aaa", fontSize: "13px" },
  select: {
    flex: 1,
    minWidth: 0,
    padding: "8px 10px",
    borderRadius: "8px",
    background: "#1d1d1f",
    border: "1px solid rgba(255,255,255,0.14)",
    color: "#eee",
    fontSize: "13px",
    fontFamily: "inherit",
  },
  selectOff: { opacity: 0.45, cursor: "not-allowed" },
  // A widescreen picture in miniature, for the sample line to sit on.
  preview: {
    position: "relative",
    width: "min(100%, 420px)",
    aspectRatio: "16 / 9",
    containerType: "size",
    margin: "0 auto 14px",
    borderRadius: "10px",
    // Bright in places and dark in others, as a picture is: an outline has to
    // read against both.
    background: "linear-gradient(120deg, #2b4a5a 0%, #8a9a6a 45%, #e8dcc0 62%, #3a3226 100%)",
    overflow: "hidden",
  },
  sampleLine: { position: "absolute", left: "5%", right: "5%", textAlign: "center", lineHeight: 1.22 },
  sampleBox: {
    background: "rgba(0,0,0,0.72)",
    padding: "0.05em 0.35em",
    borderRadius: "0.15em",
  },
  lookControls: { display: "flex", flexDirection: "column", alignItems: "stretch", gap: "12px" },
  quietBtn: {
    padding: "8px 14px",
    borderRadius: "8px",
    background: "rgba(255,255,255,0.06)",
    border: "1px solid rgba(255,255,255,0.14)",
    color: "#ddd",
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  primaryBtn: {
    padding: "8px 14px",
    borderRadius: "8px",
    border: "none",
    background: "#e5a00d",
    color: "#211700",
    fontSize: "13px",
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  confirmRow: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", marginTop: "12px" },
  confirmAsk: { color: "#ddd", fontSize: "13px", marginRight: "auto" },
  done: { color: "#9fd49f", fontSize: "13px" },
};
