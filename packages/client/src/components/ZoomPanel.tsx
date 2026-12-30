import { WithHelp } from "./Help";
import { adjustmentStyles as styles } from "./SubtitleOffset";

/** The shortcut is one only a mouse has. */
const WHEEL = typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;

export function ZoomPanel({ zoom, onChangeZoom, onClose }: {
  zoom: number; onChangeZoom: (zoom: number) => void; onClose: () => void;
}) {
  const change = (value: number) => onChangeZoom(Math.max(50, Math.min(200, value)));
  return (
    <div style={styles.panel} role="group" aria-label="Custom Zoom">
      <button className="btn" style={styles.close} onClick={onClose} aria-label="Close custom zoom">✕</button>
      <div style={styles.headingRow}>
        <WithHelp about="Custom Zoom" help={WHEEL ? "You can also hold Ctrl and scroll." : undefined}>
          <div style={styles.heading}>Custom Zoom: <span style={styles.value}>{zoom}%</span></div>
        </WithHelp>
      </div>
      <div style={styles.row}>
        <button className="btn" style={{ ...styles.step, ...(zoom === 50 ? styles.stepDisabled : {}) }} disabled={zoom === 50} onClick={() => change(zoom - 5)}>−5%</button>
        <button className="btn" style={{ ...styles.step, ...(zoom === 200 ? styles.stepDisabled : {}) }} disabled={zoom === 200} onClick={() => change(zoom + 5)}>+5%</button>
        <button className="btn" style={{ ...styles.step, ...(zoom === 100 ? styles.stepDisabled : {}) }} disabled={zoom === 100} onClick={() => change(100)}>Reset</button>
      </div>
      <input aria-label="Custom Zoom percentage" type="range" min="50" max="200" step="5" value={zoom}
        onChange={(e) => change(Number(e.target.value))}
        style={{ width: "100%", accentColor: "#e5a00d", cursor: "pointer", height: 18 }} />
    </div>
  );
}
