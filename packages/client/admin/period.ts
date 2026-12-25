import { dayDate } from "./format";
import type { FilterOption } from "./filters";

/** The date filter of a list, as chosen: today, yesterday, 7, 30, 90 or 365 (days back), or between (`from` and `to`). "" is any date. */
export interface Period { when: string; from: string; to: string }
export const ANY_DATE: Period = { when: "", from: "", to: "" };

const DAY_MS = 86_400_000;

/** A yyyy-mm-dd from a date field as local midnight, or that of so many days after. */
function localDay(value: string, after = 0): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + after).getTime() : undefined;
}
/** The two days the right way round, whichever was typed where. */
const inOrder = (from: string, to: string): [string, string] => (from && to && from > to ? [to, from] : [from, to]);

/** As the server takes it, worked out as it was chosen. */
export function periodQuery({ when, from, to }: Period): { since?: number; until?: number } {
  const day = (back: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime(); };
  if (when === "today") return { since: day(0) };
  if (when === "yesterday") return { since: day(1), until: day(0) };
  if (when === "between") {
    const [first, last] = inOrder(from, to);
    // To the next midnight: a day isn't always 24 hours.
    return { since: localDay(first), until: localDay(last, 1) };
  }
  return when ? { since: Date.now() - Number(when) * DAY_MS } : {};
}

export const WHEN: FilterOption[] = [
  { value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" }, { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }, { value: "365", label: "Last 12 months" },
];
/** A range of dates in a few words: "1 Dec to 15 Dec", "From 1 Dec", "Until 15 Dec". */
export function periodText({ when, from, to }: Period): string {
  if (when !== "between") return WHEN.find((o) => o.value === when)?.label ?? "";
  const [a, b] = inOrder(from, to).map((d) => localDay(d)).map((d) => (d === undefined ? null : dayDate(d)));
  return a && b ? (a === b ? a : `${a} to ${b}`) : a ? `From ${a}` : b ? `Until ${b}` : "";
}
