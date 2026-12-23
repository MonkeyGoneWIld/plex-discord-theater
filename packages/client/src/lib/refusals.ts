/**
 * Being kept out on purpose, by the server's `code` for it, and the heading
 * each has on the page that says so. Anything else is a connection that
 * failed, and is said as one.
 *
 * Three of them can come while watching (21 December): the session timed
 * out, in a server that isn't on the bot's list; or whoever started it there,
 * or the server itself, was taken off the lists.
 */
const HEADINGS: Record<string, string> = {
  "guild-not-permitted": "Server not authorized",
  "user-not-permitted": "Access required",
  "dm-not-permitted": "Not available in this chat",
  "session-timed-out": "Session timed out",
  "membership-unverified": "Membership not confirmed",
  "not-through-discord": "Discord required",
  "not-set-up": "Setup required",
};

export interface Refused {
  code: string;
  message: string;
}

export function refusalHeading(code: string | null | undefined): string | null {
  return code && Object.hasOwn(HEADINGS, code) ? HEADINGS[code]! : null;
}

/** The same over somebody who was in it: for the lists, that their access ended, not that they need some to start it. */
export function endedHeading(code: string): string {
  return ["guild-not-permitted", "user-not-permitted", "dm-not-permitted"].includes(code) ? "Access ended" : refusalHeading(code) ?? "Session ended";
}

/** What an error says, when it is the server keeping this viewer out of the activity they were in. */
export function endedBy(err: unknown): Refused | null {
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  return e?.status === 403 && typeof e.code === "string" && refusalHeading(e.code)
    ? { code: e.code, message: String(e.message ?? "") }
    : null;
}
