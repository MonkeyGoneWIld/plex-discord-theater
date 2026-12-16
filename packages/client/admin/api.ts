import type {
  CachesResult, LogFile, LogResult, Overview, PersonDetail, PersonSummary, PlaceGuild, PlayDetail, PlaySummary,
  SettingsView, TitleInfo, TitleRequest, UsageRow, Graphs, HistorySummary, TrimCounts, PlaceNames, SystemLoad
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

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  if (res.status === 401 && !url.endsWith("/login")) throw new SignedOut("Sign in first");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  session: () => call<{ signedIn: boolean }>("/api/session"),
  login: (password: string) => call<{ ok: true }>("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  }),
  logout: () => call<{ ok: true }>("/api/logout", { method: "POST" }),
  overview: () => call<Overview>("/api/overview"),
  titles: (keys: string[]) => call<{ titles: Record<string, TitleInfo | null> }>(`/api/titles${qs({ keys: keys.join(",") })}`),
  logFiles: () => call<{ files: LogFile[] }>("/api/logs/files"),
  logs: (q: { file?: string; q?: string; level?: string; tag?: string; limit?: number; from?: number; to?: number }) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
    return call<LogResult>(`/api/logs?${p}`);
  },
  settings: () => call<SettingsView>("/api/settings"),
  history: (q: { q?: string; before?: number; limit?: number } & HistoryFilters) =>
    call<{ plays: PlaySummary[]; servers?: Array<{ guildId: string; plays: number }> }>(`/api/history${qs({ ...q })}`),
  play: (id: number) => call<PlayDetail>(`/api/history/${id}`),
  people: (q: { q?: string; offset?: number; limit?: number }) => call<{ people: PersonSummary[] }>(`/api/people${qs(q)}`),
  person: (id: string) => call<PersonDetail>(`/api/people/${encodeURIComponent(id)}`),
  places: () => call<{ guilds: PlaceGuild[] }>("/api/places"),
  usage: (q: { before?: number; limit?: number }) => call<{ usage: UsageRow[] }>(`/api/usage${qs(q)}`),
  requests: (q: { q?: string; before?: number; limit?: number }) => call<{ requests: TitleRequest[] }>(`/api/requests${qs(q)}`),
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

/** The history's filters, as the server takes them: see HistoryQuery there. */
export interface HistoryFilters {
  engagement?: string;
  stream?: string;
  buffering?: string;
  company?: string;
  guild?: string;
  since?: number;
  until?: number;
}

/** A list as a file to download: history, people, usage or requests, as CSV or JSON, honouring a search and the history's filters. */
export function exportUrl(kind: "history" | "people" | "usage" | "requests", format: "csv" | "json", q?: string, filters: HistoryFilters = {}): string {
  return `/api/export/${kind}.${format}${qs({ q, ...filters })}`;
}
