import type { RuleChanges } from "./rules";
import type {
  AccessList, AccessLists, CachesResult, CastOfTitle, CastTitles, ConfigView, Graphs, HistorySummary, LogFile, LogResult, Overview, PersonDetail, PersonSummary, AddedServers, PlaceGuild, PlaceNames, PlayDetail, PlaySummary, PlexChoice, PlexKind, SettingsView, SystemLoad, TitleInfo, TitleRequest, TrimCounts, UsageRow, VisitPage,
} from "./types";
import { timeZone } from "./format";

/** A query string of the values given. */
function qs(q: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** A period of the statistics: the last so many days (0: all time) or hours, or from one instant to another. */
export type GraphPeriod = { days: number } | { hours: number } | { from: number; to: number };

/** Signed out: the page goes back to its sign-in. */
export class SignedOut extends Error {}
/** Settings that weren't taken, with what is wrong with each. */
export class NotSaved extends Error {
  constructor(message: string, readonly errors: Record<string, string>) { super(message); }
}

/** Not saved yet: what it would do to people, for whoever is saving it to say yes to. */
export class NeedsConfirming extends Error {
  constructor(message: string, readonly effects: string[]) { super(message); }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init }).catch((e: unknown) => {
    // The browser's own words for it are "Failed to fetch".
    throw e instanceof TypeError ? new Error("The server is not responding. It may be restarting.") : e;
  });
  if (res.status === 401 && !url.endsWith("/login")) throw new SignedOut("Sign in first");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error = `HTTP ${res.status}`, errors, confirm } = body as { error?: string; errors?: Record<string, string>; confirm?: string[] };
    if (confirm) throw new NeedsConfirming(error, confirm);
    throw errors ? new NotSaved(error, errors) : new Error(error);
  }
  return body as T;
}
const post = <T,>(url: string, body: unknown) => call<T>(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  /** `setup`: no password has been set yet. `unfinished`: the settings need a look before the activity opens; `missing`: because some it needs are empty; `lost`: because the saved ones couldn't be read. */
  session: () => call<{ signedIn: boolean; setup: boolean; minPassword: number; unfinished: boolean; missing: boolean; lost: boolean; cast?: boolean }>("/api/session"),
  login: (password: string) => post<{ ok: true }>("/api/login", { password }),
  /** A code to replace a forgotten password, written to the server's log. */
  recoverPassword: () => post<{ ok: true; minutes: number }>("/api/password/recover", {}),
  setPassword: (code: string, password: string) => post<{ ok: true }>("/api/password/set", { code, password }),
  changePassword: (current: string, password: string) => post<{ ok: true }>("/api/password/change", { current, password }),
  config: () => call<ConfigView>("/api/config"),
  /** `confirmed`: whoever is saving has seen what it does to the people watching. */
  /** `checked`: the owner has looked at them all since the saved ones were lost. */
  saveConfig: (settings: Record<string, string>, confirmed = false, checked = false) =>
    post<{ changed: string[]; config: ConfigView }>("/api/config", { settings, confirmed, checked }),
  access: () => call<AccessLists>("/api/access"),
  setAccess: (change: { id?: string; lists?: Partial<Record<AccessList, boolean>>; serverUsers?: RuleChanges; userServers?: RuleChanges }, confirmed = false) => post<AccessLists>("/api/access", { ...change, confirmed }),
  checkConfig: (check: string) => post<{ ok: boolean; text: string }>("/api/config/check", { check }),
  logout: () => call<{ ok: true }>("/api/logout", { method: "POST" }),
  overview: () => call<Overview>("/api/overview"),
  titles: (keys: string[]) => call<{ titles: Record<string, TitleInfo | null> }>(`/api/titles${qs({ keys: keys.join(",") })}`),
  /** For a setting that names them: libraries, collections or titles by name (`q`), or the names of the ones chosen (`keys`). */
  plexChoices: (what: { of: PlexKind; q?: string; keys?: string }) => call<{ choices: PlexChoice[] }>(`/api/plex-choices${qs(what)}`),
  logFiles: () => call<{ files: LogFile[] }>("/api/logs/files"),
  logs: (q: { file?: string; q?: string; level?: string; tag?: string; limit?: number; from?: number; to?: number }) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
    return call<LogResult>(`/api/logs?${p}`);
  },
  settings: () => call<SettingsView>("/api/settings"),
  history: (q: { q?: string; before?: number; limit?: number } & HistoryFilters) =>
    call<{ plays: PlaySummary[]; total: number; older: number; servers: Array<{ guildId: string; plays: number }>; users: Array<{ userId: string; username: string | null; plays: number }> }>(`/api/history${qs({ ...q })}`),
  play: (id: number) => call<PlayDetail>(`/api/history/${id}`),
  people: (q: { q?: string; offset?: number; limit?: number }) => call<{ people: PersonSummary[] }>(`/api/people${qs(q)}`),
  person: (id: string) => call<PersonDetail>(`/api/people/${encodeURIComponent(id)}`),
  places: () => call<{ guilds: PlaceGuild[]; added: AddedServers }>("/api/places"),
  usage: (q: { before?: number; limit?: number }) => call<{ usage: UsageRow[] }>(`/api/usage${qs(q)}`),
  visits: (q: { q?: string; before?: number; limit?: number } & HistoryFilters) => call<VisitPage>(`/api/visits${qs({ ...q })}`),
  requests: (q: { q?: string; before?: number; limit?: number }) => call<{ requests: TitleRequest[] }>(`/api/requests${qs(q)}`),
  cast: (q: { q?: string; offset?: number }) => call<CastTitles>(`/api/cast${qs(q)}`),
  castOf: (part: string) => call<CastOfTitle>(`/api/cast/${encodeURIComponent(part)}`),
  /** `name` null: nobody in the cast. */
  fixCast: (part: number, index: number, name: string | null) => post<{ ok: true }>(`/api/cast/${part}/fix`, { index, name }),
  castAgain: (part: number) => post<{ ok: true }>(`/api/cast/${part}/again`, {}),
  caches: () => call<CachesResult>("/api/caches"),
  /** By the day, hour and weekday of this browser's time zone. */
  graphs: (p: GraphPeriod) => call<Graphs>(`/api/graphs${qs({ ...p, tz: timeZone() })}`),
  names: () => call<PlaceNames>("/api/names"),
  systemLoad: (p: GraphPeriod) => call<SystemLoad>(`/api/system-load${qs(p)}`),
  historyFile: (days?: number) => call<{ summary: HistorySummary; trim: TrimCounts | null }>(`/api/history-file${qs({ days })}`),
  trim: (days: number) => call<TrimCounts & { bytesBefore: number; bytesAfter: number }>("/api/history-file/trim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ days }),
  }),
  /** When every device's codec marks were last cleared, and clearing them now. */
  codecMarks: () => call<{ resetAt: number | null }>("/api/codec-marks"),
  resetCodecMarks: () => call<{ resetAt: number; told: number }>("/api/codec-marks/reset", { method: "POST" }),
};

/** The history's filters, by name, as the server takes them: see HistoryQuery there. */
export type HistoryFilters = Record<string, string | number | undefined>;

/** The lists that can be downloaded. */
export type ListKind = "history" | "people" | "usage" | "visits" | "requests";
/** A list as a file to download, as CSV or JSON, honouring a search and the list's filters. */
export function exportUrl(kind: ListKind, format: "csv" | "json", q?: string, filters: HistoryFilters = {}): string {
  return `/api/export/${kind}.${format}${qs({ q, ...filters })}`;
}
