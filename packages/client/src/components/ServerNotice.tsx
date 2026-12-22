import { useEffect, useState, type CSSProperties } from "react";

/** Long enough to read two lines, once. */
export const NOTICE_MS = 12_000;

/**
 * Something the server has to tell everybody: the library it plays from was
 * changed while they watched. Where the app's other passing lines are ("You
 * are now the host"), over whatever is open.
 */
export function ServerNotice({ notice }: { notice: { text: string; at: number } | null }) {
  const [shown, setShown] = useState(notice);
  useEffect(() => {
    setShown(notice);
    if (!notice) return;
    const t = setTimeout(() => setShown(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);
  return shown ? <div role="status" style={style}>{shown.text}</div> : null;
}

// The grey of the app's other news (HostRequestOverlay's note), over two lines where it needs them.
const style: CSSProperties = {
  position: "fixed", top: "16px", left: "50%", transform: "translateX(-50%)", padding: "10px 24px",
  borderRadius: "8px", background: "rgba(60,60,60,0.95)", color: "#fff", fontSize: "14px", fontWeight: 600, lineHeight: 1.4,
  zIndex: 1000, pointerEvents: "none", width: "max-content", maxWidth: "min(620px, calc(100vw - 32px))", boxSizing: "border-box",
  textAlign: "center", textWrap: "balance", overflowWrap: "anywhere",
};
