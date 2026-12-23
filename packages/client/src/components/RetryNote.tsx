/** What couldn't be loaded, and a button to try it again: one look on every page that isn't the library's own empty state. */
export function RetryNote({ text, onRetry, style }: { text: string; onRetry: () => void; style?: React.CSSProperties }) {
  return (
    <div role="alert" style={{ ...styles.note, ...style }}>
      <span>{text}</span>
      <button className="btn" type="button" onClick={onRetry} style={styles.button}>Retry</button>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  note: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px", margin: "12px 0", color: "#aaa", fontSize: "14px" },
  button: {
    background: "rgba(229,160,13,0.15)", border: "1px solid rgba(229,160,13,0.3)", borderRadius: "8px", color: "#e5a00d",
    padding: "8px 24px", fontSize: "13px", fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
  },
};
