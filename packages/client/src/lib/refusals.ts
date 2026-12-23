/**
 * Being kept out on purpose, by the server's `code` for it, and the heading
 * each has on the page that says so. The words under it are the server's own
 * for where this person is and what is limited there (services/guild-access.ts).
 * Anything else is a connection that failed, and is said as one.
 *
 * Some of them can come while watching (21 December): the session timed out,
 * or the server, or whoever started it, may no longer use the activity.
 */
const HEADINGS: Record<string, string> = {
  "guild-not-permitted": "Server not authorized",
  "user-not-permitted": "Access required",
  "dm-not-permitted": "Not available in personal chats",
  "session-timed-out": "Session timed out",
  "session-ended": "Session ended",
  "access-ended": "Access ended",
  "membership-unverified": "Membership not confirmed",
  "not-through-discord": "Discord required",
  "not-verified": "Connection not verified",
  "unavailable": "Temporarily unavailable",
  "too-many-attempts": "Too many attempts",
  "not-set-up": "Setup required",
  "opened-elsewhere": "Open on another device",
};
/** Where trying again can go another way: somebody may have started it since, or Discord may answer now. */
const AGAIN = ["guild-not-permitted", "user-not-permitted", "session-timed-out", "session-ended", "access-ended", "membership-unverified", "not-verified", "unavailable", "too-many-attempts", "not-set-up", "opened-elsewhere"];

export interface Refused {
  code: string;
  message: string;
}

export function refusalHeading(code: string | null | undefined): string | null {
  return code && Object.hasOwn(HEADINGS, code) ? HEADINGS[code]! : null;
}

/** The same over somebody who was in it as it ended. */
export function endedHeading(code: string): string {
  return ["guild-not-permitted", "user-not-permitted", "dm-not-permitted"].includes(code) ? "Access ended" : refusalHeading(code) ?? "Session ended";
}

export function canTryAgain(code: string): boolean {
  return AGAIN.includes(code);
}

/** What an error says, when it is the server keeping this viewer out of the activity they were in. */
export function endedBy(err: unknown): Refused | null {
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  return e?.status === 403 && typeof e.code === "string" && refusalHeading(e.code)
    ? { code: e.code, message: String(e.message ?? "") }
    : null;
}
