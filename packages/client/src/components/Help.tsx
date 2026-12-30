import { useId, useState } from "react";

/**
 * A label with a short description behind a "?", as the dashboard's settings
 * have it: shown under the label once it is pressed. For what a label cannot
 * say itself and somebody watching would want to know; most need none, and
 * without `help` this is the label alone.
 */
export function WithHelp({ about, help, children, end, textStyle, fill }: {
  /** What it describes, for a screen reader: "Description of Default quality". */
  about: string;
  help?: React.ReactNode;
  children: React.ReactNode;
  /** What stands at the far end of the row: a panel's close button. */
  end?: React.ReactNode;
  textStyle?: React.CSSProperties;
  /** The label is a control as wide as the row: the "?" stands at its end. */
  fill?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!help && !end) return <>{children}</>;
  return (
    <>
      <div style={styles.row}>
        {fill ? <div style={styles.fill}>{children}</div> : children}
        {help && <button
          type="button"
          className="help-btn"
          style={{ ...styles.button, ...(open ? styles.buttonOpen : {}) }}
          aria-expanded={open}
          aria-controls={id}
          aria-label={`Description of ${about}`}
          onClick={() => setOpen(!open)}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z" />
            <path d="M9.6 9.6a2.5 2.5 0 0 1 4.9.7c0 1.7-2.5 2.1-2.5 3.6" />
            <path d="M12 16.6v.3" />
          </svg>
        </button>}
        {end && <div style={styles.end}>{end}</div>}
      </div>
      {help && open && <p id={id} style={{ ...styles.text, ...textStyle }}>{help}</p>}
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  row: { display: "flex", alignItems: "center", gap: "2px", minWidth: 0 },
  fill: { flex: 1, minWidth: 0 },
  end: { marginLeft: "auto", display: "flex" },
  // 16px to look at, 30px to press, and no taller than the label beside it.
  button: {
    flexShrink: 0, display: "grid", placeItems: "center", width: "30px", height: "30px", margin: "-7px 0", padding: 0,
    border: "none", borderRadius: "50%", background: "none", color: "#777", cursor: "pointer",
  },
  buttonOpen: { color: "#e5a00d" },
  text: { margin: 0, color: "#a0a0a0", fontSize: "12px", lineHeight: 1.5, textWrap: "pretty" },
};
