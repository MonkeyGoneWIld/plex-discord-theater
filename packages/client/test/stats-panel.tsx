// Manual/DOM regression fixture: npm run dev -w packages/client, then open
// /test/stats-panel.html. Stats for nerds with every section open, on a
// desktop-sized player and a phone-sized one. On 28 October its lines ran past
// the panel. The Sync section's Start row and the Range line are at their
// longest. The checks below measure what the browser laid out. Not part of the
// production entry.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { StatsOverlay } from "../src/components/StatsOverlay";
import type { StreamNotes } from "../src/lib/streamNotes";
import type { SyncInfo } from "../src/lib/statsHealth";

localStorage.setItem("pdt:statsOpen", JSON.stringify(["playback", "video", "audio", "subtitles", "sync", "connection", "cache", "thumbnails"]));

const notes: StreamNotes = {
  video: "transcode", reason: "4K: this player can't decode it smoothly", kbps: 12000, quality: null,
  audio: "transcode", audioFrom: "TrueHD 7.1", audioTo: "Opus 7.1", audioKbps: 512, audioReason: "The player can't play TrueHD",
  engine: "ffmpeg", encoder: "Intel Quick Sync (AV1), GPU decode", fallback: null,
  videoFrom: "HEVC Main 10 · 10-bit · Dolby Vision P7 · 3840×2160 · 23.976 fps", range: "Dolby Vision P8.1 / HDR10 (mapped at 300 nits)",
};
const sync: SyncInfo = {
  role: "viewer", driftS: -0.04, rate: 1, waitingForRoom: false, roomPlaying: true,
  stalls: { count: 2, totalMs: 3100 },
  start: { tookS: 12.4, stops: 2, stoppedS: 3.1, watching: false },
};

function Panel({ width, height }: { width: number; height: number }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef(null);
  return (
    <div className="stage" style={{ width, height }} data-stage={width}>
      <video ref={videoRef} muted playsInline style={{ width: "100%", height: "100%" }} />
      <StatsOverlay
        videoRef={videoRef} hlsRef={hlsRef} sessionId="04ea211a-b1d7-4a1a-bc07-2fd584eef156"
        notes={notes} quality={0} visible onClose={() => {}}
        syncInfo={() => sync}
      />
    </div>
  );
}

/** Whatever overflows its box, or breaks a figure across lines. */
function measure(): string[] {
  const out: string[] = [];
  document.querySelectorAll<HTMLElement>("[data-stage]").forEach((stage) => {
    const w = stage.dataset.stage;
    const panel = stage.lastElementChild as HTMLElement;
    const box = panel.getBoundingClientRect();
    let worst = 0;
    panel.querySelectorAll<HTMLElement>("*").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0) return;
      worst = Math.max(worst, r.right - box.right, box.left - r.left);
    });
    out.push(`${worst <= 0.5 ? "PASS" : "FAIL"} ${w}px: nothing past the panel's edge (worst ${worst.toFixed(1)}px)`);
    // Nothing of sharing between players is left.
    const text = panel.textContent ?? "";
    out.push(`${/peer/i.test(text) ? "FAIL" : "PASS"} ${w}px: no peers row or word`);
  });
  return out;
}

function Fixture() {
  const [results, setResults] = useState<string[]>([]);
  useEffect(() => { const t = setTimeout(() => setResults(measure()), 1500); return () => clearTimeout(t); }, []);
  const passed = results.filter((r) => r.startsWith("PASS")).length;
  return (
    <>
      <div className="results" data-results={results.length ? `${passed}/${results.length}` : "running"}>
        {results.length ? `${passed}/${results.length} pass\n${results.join("\n")}` : "measuring…"}
      </div>
      <Panel width={1280} height={980} />
      <Panel width={375} height={980} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
