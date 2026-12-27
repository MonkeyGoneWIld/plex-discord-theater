import { useEffect, useMemo, useState } from "react";
import { api, NeedsConfirming, NotSaved, SignedOut } from "./api";
import type { ConfigView, SettingField } from "./types";
import { Icon, Logo } from "./icons";
import { AllHelp, Row, useAllHelp, WhoCanStart, type Tried, besideOf, beyondOf, hoursOf, shownElsewhere } from "./Settings";
import { applies, withChoices } from "./who";

/**
 * The introduction for a server just set up: what the bot needs before the
 * activity opens, then what is worth adding, a few fields at a time. Each
 * step is saved and tried as it is left, so whatever is wrong is found where
 * it was typed. All of it is under Settings as well, before and after.
 */

const LATER = "theater-setup-later";
/** Put off in this browser tab: the settings are where it opens then, with the way back here. */
export function setupPutOff(): boolean {
  try { return sessionStorage.getItem(LATER) === "1"; } catch { return false; }
}
function putOff(): void {
  try { sessionStorage.setItem(LATER, "1"); } catch { /* asked again on the next visit */ }
}

interface Step { id: string; title: string; about: string; fields: string[]; optional?: boolean }
const STEPS: Step[] = [
  { id: "discord", title: "Discord", about: "Connect the bot to your Discord application.", fields: ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "REDIRECT_URI"] },
  { id: "plex", title: "Plex", about: "Connect the bot to your Plex server.", fields: ["PLEX_URL", "PLEX_TOKEN"] },
  { id: "recommended", title: "Recommended", about: "These settings are optional. They add title details, similar titles and requests.", optional: true,
    fields: ["TMDB_API_KEY", "PLEX_ACCOUNT_TOKEN", "SEERR_URL"] },
  { id: "features", title: "Features", about: "Choose which additional features are available to viewers.", optional: true,
    fields: ["CAST_IN_SCENE", "CAST_SCAN", "CAST_LIBRARIES", "LUCKY_BUTTON", "LUCKY_PLAYS", "LUCKY_LIBRARIES", "LUCKY_COLLECTIONS", "LUCKY_TITLES"] },
  { id: "access", title: "Access", about: "Everyone can start the activity until you restrict access. You can change this at any time.", optional: true,
    fields: ["LIMIT_SERVERS", "ALLOWED_GUILD_IDS", "SERVER_USER_IDS", "SERVER_SESSION_HOURS", "ANY_SERVER_USER_IDS", "USER_SERVER_IDS", "ALLOWED_USER_SESSION_HOURS", "PERSONAL_CHATS", "PERSONAL_CHAT_USER_IDS", "PERSONAL_CHAT_SESSION_HOURS"] },
];

export function Setup({ onSignedOut }: { onSignedOut: () => void }) {
  const [config, setConfig] = useState<ConfigView | null>(null);
  /** 0 is the welcome; the steps from 1; the last is the end. */
  const [at, setAt] = useState(0);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tried, setTried] = useState<Record<string, Tried>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Saved, and something didn't answer: on to the next step all the same, if they say so. */
  const [anyway, setAnyway] = useState(false);
  const [effects, setEffects] = useState<string[] | null>(null);
  const [help, setHelp] = useAllHelp();

  const failed = (e: unknown) => {
    if (e instanceof SignedOut) onSignedOut();
    else setProblem(e instanceof Error ? e.message : String(e));
  };
  useEffect(() => { api.config().then(setConfig).catch(failed); }, []);
  useEffect(() => { scrollTo(0, 0); }, [at]);
  const all = useMemo(() => new Map(config?.groups.flatMap((g) => g.settings).map((s) => [s.name, s]) ?? []), [config]);
  if (!config) return <main className="setup"><p className="empty">{problem ?? "Loading…"}</p></main>;

  const step = STEPS[at - 1];
  const valueOf = (name: string) => draft[name] ?? all.get(name)?.value ?? "";
  const fields = step ? step.fields.map((n) => all.get(n)).filter((s): s is SettingField => !!s && applies(s, (n) => all.get(n), valueOf)) : [];
  const empty = fields.filter((s) => s.required && !valueOf(s.name).trim());
  const last = at > STEPS.length;
  /** What was saved and then didn't work, in its own words: nobody can watch until the required ones do. */
  const wrong = Object.entries(tried).flatMap(([check, t]) => (!t.busy && !t.ok ? [{ check, text: t.text }] : []));
  const notReady = config.missing.length > 0 || config.lost || wrong.some((w) => w.check === "discord" || w.check === "plex");

  const change = (s: SettingField, value: string) => {
    setDraft((d) => {
      const { [s.name]: _was, ...rest } = d;
      return value === s.value ? rest : { ...rest, [s.name]: value };
    });
    setErrors(({ [s.name]: _gone, ...rest }) => rest);
    if (s.check) setTried(({ [s.check!]: _old, ...rest }) => rest);
    setAnyway(false);
    setEffects(null);
    setProblem(null);
  };
  const of = { field: (name: string) => all.get(name), valueOf, draft, errors, change };
  const next = async (confirmed = false) => {
    if (anyway) { setAnyway(false); setAt(at + 1); return; }
    setBusy(true);
    setProblem(null);
    try {
      const given = Object.fromEntries(Object.entries(draft).filter(([n]) => fields.some((s) => s.name === n)));
      let now = config;
      if (Object.keys(given).length) {
        // While something required is still empty nobody can be using it: what
        // is wrong is shown by the test below, beside the field, and not asked
        // about first as well.
        now = (await api.saveConfig(given, confirmed || config.missing.length > 0)).config;
        setConfig(now);
        setDraft((d) => Object.fromEntries(Object.entries(d).filter(([n]) => !(n in given))));
      }
      setEffects(null);
      // Whatever here can be tried is, all at once, before going on.
      const set = now.groups.flatMap((g) => g.settings).filter((s) => fields.some((f) => f.name === s.name) && s.set);
      const checks = [...new Set(set.map((s) => s.check).filter((c): c is string => !!c))];
      setTried((t) => ({ ...t, ...Object.fromEntries(checks.map((c) => [c, { busy: true } as Tried])) }));
      const results = await Promise.all(checks.map(async (c) => {
        const r = await api.checkConfig(c).catch((e: unknown) => {
          if (e instanceof SignedOut) throw e;
          return { ok: false, text: e instanceof Error ? e.message : String(e) };
        });
        setTried((t) => ({ ...t, [c]: { busy: false, ...r } }));
        return r.ok;
      }));
      if (confirmed || results.every(Boolean)) setAt(at + 1);
      else setAnyway(true);
    } catch (e) {
      if (e instanceof NeedsConfirming) setEffects(e.effects);
      else if (e instanceof NotSaved) setErrors(e.errors);
      else failed(e);
    } finally {
      setBusy(false);
    }
  };
  const later = () => { putOff(); location.hash = config.missing.length ? "#settings/connection" : "#activity"; };
  /** The last field shown of each check carries its answer. */
  const answers = new Map(fields.filter((s) => s.check).map((s) => [s.check!, s.name]));
  const host = (() => { try { return new URL(valueOf("REDIRECT_URI")).host; } catch { return null; } })();

  return (
    <main className="setup">
      <div className="card setup-card">
        <div className="signin-brand"><Logo size={36} /><h1>{at === 0 ? "Welcome" : last ? (notReady ? "Almost done" : "Setup is complete") : step!.title}</h1></div>
        {at > 0 && !last && (
          <ol className="setup-steps" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s.id} className={i + 1 === at ? "on" : i + 1 < at ? "done" : undefined} aria-current={i + 1 === at ? "step" : undefined}>
                <span className="setup-dot">{i + 1 < at ? <Icon name="check" size={13} /> : i + 1}</span>{s.title}
              </li>
            ))}
          </ol>
        )}

        {at === 0 && (
          <>
            <p>This bot plays your Plex library as a Discord activity, in sync for everyone in the room. {config.missing.length ? "Two connections are needed before the activity can open:" : "Its two connections are already set, and can be reviewed here:"}</p>
            <ul className="setup-list">
              <li><span className="setup-dot">1</span><span><strong>Discord.</strong> The ID and client secret of your Discord application, and the public HTTPS address of this server.</span></li>
              <li><span className="setup-dot">2</span><span><strong>Plex.</strong> The address of your Plex server and its token.</span></li>
            </ul>
            <p className="muted">After that, you can add a few recommended settings and choose who can start the activity. Select the help icon beside a field for a description and where to obtain its value. Everything can be changed later under Settings.</p>
          </>
        )}

        {step && (
          <>
            <div className="setup-about"><p className="muted">{step.about}</p><AllHelp on={help} onChange={setHelp} /></div>
            {step.id === "access" && <WhoCanStart valueOf={valueOf} />}
            <div className="setup-fields">
              {fields.filter((s) => !shownElsewhere(s, valueOf)).map((s) => (
                <Row key={s.name} s={withChoices(s, valueOf)} help={help} under={!!s.nested} beside={besideOf(s, of)} hours={hoursOf(s, of)} beyond={beyondOf(valueOf)} draft={draft[s.name]} error={errors[s.name]} onChange={(v) => change(s, v)}
                  onUndo={() => change(s, s.value)} onEnter={() => { if (!busy && !empty.length) void next(); }}
                  test={s.check && answers.get(s.check) === s.name && tried[s.check] ? { result: tried[s.check], waiting: false } : undefined} />
              ))}
            </div>
            {step.id === "discord" && (
              <div className="note setup-portal">
                <strong>In the Discord Developer Portal</strong>
                <ul>
                  <li>Under Activities, Settings, turn on Enable Activities and select the platforms your viewers use.</li>
                  <li>Under Activities, URL Mappings, set the root mapping to {host ? <span className="mono">{host}</span> : "your public address, without https://"}.</li>
                  <li>Under OAuth2, add {host ? <span className="mono">https://{host}</span> : "your public address"} as a redirect.</li>
                  <li>Under App Testers, add the people who will watch. This is needed until Discord has verified the application.</li>
                </ul>
              </div>
            )}
          </>
        )}

        {last && wrong.length > 0 && (
          <div className="note setup-portal">
            <strong>To be corrected under Settings</strong>
            <ul>{wrong.map((w) => <li key={w.check}>{w.text}.</li>)}</ul>
          </div>
        )}
        {last && (config.missing.length ? (
          <p>The activity opens once these settings are filled in: {config.missing.map((n) => all.get(n)?.label ?? n).join(", ")}.</p>
        ) : config.lost ? (
          <p>The saved settings could not be read earlier. Review them under Settings and select Confirm settings to open the activity.</p>
        ) : notReady ? (
          <p>Nobody can watch until this is corrected. The settings under Connection can be tested there at any time.</p>
        ) : (
          <>
            <p>The activity is open. To start it, open a channel in your Discord server, select the rocket icon and choose your application.</p>
            <p className="muted">Streaming quality, the FFmpeg engine and every other option are under Settings. Changes take effect without a restart.</p>
          </>
        ))}

        {effects?.map((e) => <p key={e} className="note" role="alert">{e}</p>)}
        {anyway && <p className="note" role="status">Your entries are saved, but one of them could not be confirmed. Correct it above, or continue and return to it later.</p>}
        {problem && <p className="error" role="alert">{problem}</p>}

        <div className="setup-actions">
          {at > 0 && <button type="button" className="ghost" disabled={busy} onClick={() => { setAnyway(false); setEffects(null); setAt(at - 1); }}>Back</button>}
          <span className="setup-space" />
          {!last && <button type="button" className="link" disabled={busy} onClick={step?.optional ? () => { setAnyway(false); setEffects(null); setProblem(null); setAt(at + 1); } : later}>{step?.optional ? "Skip" : "Set up later"}</button>}
          {last ? (
            <>
              <a className={notReady ? "button" : "button ghost"} href="#settings/connection">Settings</a>
              <a className={notReady ? "button ghost" : "button"} href="#activity">Dashboard</a>
            </>
          ) : at === 0 ? <button type="button" onClick={() => setAt(1)}>Start</button> : (
            <button type="button" disabled={busy || empty.length > 0} title={empty.length ? `Fill in ${empty.map((s) => s.label).join(", ")}` : undefined} onClick={() => void next(effects !== null)}>
              {busy ? "Checking…" : anyway || effects ? "Continue anyway" : "Continue"}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
