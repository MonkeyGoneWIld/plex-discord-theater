import { useState, useCallback, useRef, useEffect } from "react";
import { useMediaQuery, NARROW_QUERY } from "../lib/useMediaQuery";

interface SearchProps {
  onSearch: (query: string) => void;
  onClear: () => void;
  placeholder?: string;
  // Bumped by the parent (e.g. its Back button) to clear the field from outside.
  clearSignal?: number;
  /**
   * Whether the parent's search request is still in flight.
   *
   * Combined with this component's own debounce window, which is the other half
   * of the wait — and the half the parent can't see. Between them they cover
   * the whole gap between the last keystroke and results appearing, which is
   * otherwise a second or more of the screen doing nothing.
   */
  busy?: boolean;
  /**
   * "I'm Feeling Lucky": shown while the empty field is in use, and until the
   * title it was pressed for has started. Omit to have no such button.
   */
  lucky?: {
    /** A title is being chosen, or is on its way. */
    busy: boolean;
    onPress: () => void;
    /** Something was typed instead: nothing is to start any more. */
    onCancel: () => void;
  };
  /** The field was gone to. */
  onFocused?: () => void;
}

export function Search({ onSearch, onClear, placeholder = "Search your library...", clearSignal = 0, busy = false, lucky, onFocused }: SearchProps) {
  const [value, setValue] = useState("");
  // A keystroke has landed and the debounce hasn't fired yet. Tracked here
  // because the timer lives here — the parent has no way to know about it.
  const [pending, setPending] = useState(false);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const narrow = useMediaQuery(NARROW_QUERY);
  const showLucky = !!lucky && value.length === 0 && (focused || lucky.busy);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSearchRef = useRef(onSearch);
  const onClearRef = useRef(onClear);

  useEffect(() => { onSearchRef.current = onSearch; }, [onSearch]);
  useEffect(() => { onClearRef.current = onClear; }, [onClear]);
  const luckyRef = useRef(lucky);
  luckyRef.current = lucky;

  useEffect(() => {
    return () => clearTimeout(debounceRef.current);
  }, []);

  // External clear (parent bumped clearSignal). Skip the initial value so we
  // don't blow away a query on first mount.
  const firstSignal = useRef(clearSignal);
  useEffect(() => {
    if (clearSignal === firstSignal.current) return;
    clearTimeout(debounceRef.current);
    setPending(false);
    setValue("");
    // A parent reset is the same logical operation as clicking the clear
    // button. Notify it so an in-flight request is invalidated and its busy
    // state cannot leave the spinner visible after the field was cleared.
    onClearRef.current();
  }, [clearSignal]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const q = e.target.value;
      setValue(q);
      if (luckyRef.current?.busy) luckyRef.current.onCancel();

      clearTimeout(debounceRef.current);
      if (q.trim().length === 0) {
        setPending(false);
        onClearRef.current();
        return;
      }
      // One character is not a search: each one costs a Plex /hubs/search, a
      // Discover cloud search and up to 15 parallel ownership lookups, so
      // typing "the" fired three of those before this floor.
      if (q.trim().length < 2) {
        setPending(false);
        return;
      }
      setPending(true);
      debounceRef.current = setTimeout(() => {
        setPending(false);
        onSearchRef.current(q.trim());
      }, 400);
    },
    [],
  );

  // Clear the box and keep the cursor in the field, so the user can keep typing.
  const clearInput = useCallback(() => {
    clearTimeout(debounceRef.current);
    setPending(false);
    setValue("");
    onClearRef.current();
    inputRef.current?.focus();
  }, []);

  return (
    <div style={styles.container}>
      <div
        style={{
          ...styles.inputWrap,
          ...(focused ? styles.inputWrapFocused : {}),
        }}
        // The field and the button in it count as one: going from one to the
        // other with Tab is not leaving.
        onFocus={() => { if (!focused) onFocused?.(); setFocused(true); }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      >
        {/* The magnifier becomes a spinner while a search is on its way. Same
            place, same size, so nothing shifts — and it is in the one part of
            the screen the user is already looking at, which matters because the
            results area behind it may still be showing the previous view. */}
        {pending || busy ? (
          // Wrapped in a box with the icon's exact footprint and margin rather
          // than styled to match it: the spinner is smaller than the magnifier,
          // so sharing the layout box is what keeps the two centred on the same
          // point instead of one sitting flush against the edge.
          <span style={styles.searchIconSlot} role="status" aria-label="Searching">
            <span style={styles.searchSpinner} />
          </span>
        ) : (
          <span style={styles.searchIconSlot}>
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
              <circle cx="7.5" cy="7.5" r="5.5" stroke="#666" strokeWidth="1.5"/>
              <path d="M12 12L16 16" stroke="#666" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </span>
        )}
        <input
          ref={inputRef}
          type="text"
          // Beside the button there is room for one word of it on a phone.
          placeholder={showLucky && narrow ? "Search..." : placeholder}
          value={value}
          onChange={handleChange}
          style={styles.input}
        />
        {lucky && showLucky && (
          <button
            className="btn"
            type="button"
            title="Starts playing a title right away"
            aria-busy={lucky.busy}
            // The press would take the focus from the field, and the button with it.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              // The second click of a double click in the field, which the button has just appeared under, is no press.
              if (lucky.busy || e.detail > 1) return;
              // Away goes the phone's keyboard.
              inputRef.current?.blur();
              lucky.onPress();
            }}
            style={{ ...styles.luckyBtn, ...(lucky.busy ? styles.luckyBtnBusy : {}) }}
          >
            {lucky.busy ? <span style={styles.luckySpinner} /> : (
              // Two arrows crossing, as for shuffle: a die this small was a box with a line through it.
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 5.5h2.6c1.5 0 2.5.7 3.3 1.9l3.2 5.2c.8 1.2 1.8 1.9 3.3 1.9h2.4" />
                <path d="M2.5 14.5h2.6c1.5 0 2.5-.7 3.3-1.9M11.6 7.4c.8-1.2 1.8-1.9 3.3-1.9h2.4" />
                <path d="M15 3l2.5 2.5L15 8M15 12l2.5 2.5L15 17" />
              </svg>
            )}
            {lucky.busy ? "Choosing a title…" : "I'm Feeling Lucky"}
          </button>
        )}
        {value.length > 0 && (
          <button className="btn"
            type="button"
            onClick={clearInput}
            style={styles.clearBtn}
            aria-label="Clear search"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  // The one slot both the magnifier and the spinner sit in, so swapping them
  // moves nothing. Carries the margin the icon used to hold itself.
  searchIconSlot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    marginLeft: "14px",
    flexShrink: 0,
  },
  searchSpinner: {
    width: "15px",
    height: "15px",
    border: "2px solid rgba(229,160,13,0.25)",
    borderTopColor: "#e5a00d",
    borderRadius: "50%",
    animation: "spin 0.7s linear infinite",
  },
  container: {
    padding: "16px 24px",
    width: "100%",
    minWidth: 0,
  },
  inputWrap: {
    display: "flex",
    alignItems: "center",
    borderRadius: "10px",
    border: "1px solid rgba(255,255,255,0.08)",
    background: "rgba(255,255,255,0.04)",
    transition: "all 0.2s ease",
    overflow: "hidden",
  },
  inputWrapFocused: {
    // Full shorthand — see the note in SeasonDetail's episodeCard. A
    // borderColor-only override leaves the box white-bordered after blur.
    border: "1px solid rgba(229,160,13,0.3)",
    boxShadow: "0 0 0 3px rgba(229,160,13,0.08), inset 0 1px 4px rgba(0,0,0,0.2)",
  },
  input: {
    flex: 1,
    minWidth: 0,
    padding: "12px 14px",
    fontSize: "15px",
    border: "none",
    background: "transparent",
    color: "#f0f0f0",
    outline: "none",
    fontFamily: "inherit",
  },
  luckyBtn: {
    display: "flex",
    alignItems: "center",
    gap: "7px",
    flexShrink: 0,
    height: "30px",
    marginRight: "8px",
    padding: "0 12px",
    borderRadius: "8px",
    border: "1px solid rgba(229,160,13,0.28)",
    background: "rgba(229,160,13,0.12)",
    color: "#f0b429",
    fontSize: "13px",
    fontWeight: 600,
    fontFamily: "inherit",
    whiteSpace: "nowrap",
    cursor: "pointer",
    animation: "lucky-in 0.16s ease-out",
  },
  luckyBtnBusy: { cursor: "default" },
  luckySpinner: {
    width: "11px",
    height: "11px",
    margin: "0 2px",
    boxSizing: "border-box",
    border: "2px solid rgba(240,180,41,0.3)",
    borderTopColor: "#f0b429",
    borderRadius: "50%",
    animation: "spin 0.7s linear infinite",
  },
  clearBtn: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "28px",
    height: "28px",
    marginRight: "10px",
    padding: 0,
    borderRadius: "50%",
    border: "none",
    background: "rgba(255,255,255,0.08)",
    color: "#bbb",
    cursor: "pointer",
  },
};
