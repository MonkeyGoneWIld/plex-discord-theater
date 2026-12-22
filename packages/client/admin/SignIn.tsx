import { useState } from "react";
import { api } from "./api";
import { Logo } from "./icons";

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A new password, twice, after whatever shows that it may be set: the current
 * one, or a code from the server's log.
 */
export function NewPassword({ label, first, min = 12, onSubmit, onCancel }: {
  label: string;
  first: { label: string; type: "text" | "password"; autoComplete: string; placeholder?: string };
  min?: number;
  onSubmit: (first: string, password: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [given, setGiven] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wrong = password && password.length < min ? `Use at least ${min} characters` : again && again !== password ? "The passwords do not match" : null;
  return (
    // What the server said is about what was sent: gone with the first change to it.
    <form className="new-password" onChange={() => setError(null)} onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        await onSubmit(given, password);
      } catch (err) {
        setError(words(err));
      } finally {
        setBusy(false);
      }
    }}>
      <label className="stack">
        <span>{first.label}</span>
        <input type={first.type} autoFocus autoComplete={first.autoComplete} spellCheck={false} placeholder={first.placeholder}
          className={first.type === "text" ? "mono code" : undefined} value={given} onChange={(e) => setGiven(e.target.value)} />
      </label>
      <label className="stack">
        <span>New password</span>
        <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <label className="stack">
        <span>Confirm the new password</span>
        <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
      </label>
      {(error ?? wrong) && <p className={error ? "error" : "muted small"} role={error ? "alert" : undefined}>{error ?? wrong}</p>}
      <div className="form-actions">
        <button type="submit" disabled={busy || !given || password.length < min || again !== password}>{busy ? "Saving…" : label}</button>
        {onCancel && <button type="button" className="ghost" disabled={busy} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

/** Signing in; the first password on a new server; and a new one when it was forgotten. */
export function SignIn({ setup, minPassword, onDone }: { setup: boolean; minPassword: number; onDone: () => void }) {
  const [step, setStep] = useState<"sign-in" | "forgot" | "code">("sign-in");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [minutes, setMinutes] = useState(15);
  const askCode = async () => {
    setBusy(true);
    setError(null);
    try {
      setMinutes((await api.recoverPassword()).minutes);
      setStep("code");
    } catch (err) {
      setError(words(err));
    } finally {
      setBusy(false);
    }
  };
  const withCode = async (code: string, next: string) => {
    await api.setPassword(code, next);
    onDone();
  };
  return (
    <main className="signin">
      <div className="card signin-card">
        <div className="signin-brand"><Logo size={40} /><h1>Theater Dashboard</h1></div>
        {setup ? (
          <>
            <p className="muted">Create a password for this dashboard. The setup code is in the container log, on the line that starts with <span className="mono">[Admin]</span>.</p>
            <NewPassword label="Create password" min={minPassword} onSubmit={withCode}
              first={{ label: "Setup code", type: "text", autoComplete: "one-time-code", placeholder: "XXXX-XXXX-XXXX" }} />
          </>
        ) : step === "sign-in" ? (
          <form className="new-password" onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await api.login(password);
              onDone();
            } catch (err) {
              setError(words(err));
            } finally {
              setBusy(false);
            }
          }}>
            <label className="stack">
              <span>Password</span>
              <input type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button type="submit" disabled={busy || !password}>{busy ? "Signing in…" : "Sign in"}</button>
            <button type="button" className="link" onClick={() => { setError(null); setStep("forgot"); }}>Forgot your password?</button>
          </form>
        ) : step === "forgot" ? (
          <div className="new-password">
            <p className="muted">
              A recovery code will be written to the container log and to <span className="mono">dashboard-recovery-code.txt</span> in
              the data folder. With it, you can choose a new password.
            </p>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="form-actions">
              <button type="button" disabled={busy} onClick={askCode}>{busy ? "Creating…" : "Create a recovery code"}</button>
              <button type="button" className="ghost" onClick={() => { setError(null); setStep("sign-in"); }}>Back</button>
            </div>
          </div>
        ) : (
          <>
            <p className="muted">The recovery code is in the container log and the data folder. It is valid for {minutes} minutes.</p>
            <NewPassword label="Save password" min={minPassword} onSubmit={withCode} onCancel={() => setStep("sign-in")}
              first={{ label: "Recovery code", type: "text", autoComplete: "one-time-code", placeholder: "XXXX-XXXX-XXXX" }} />
          </>
        )}
      </div>
    </main>
  );
}
