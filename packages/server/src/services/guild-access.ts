/**
 * Which Discord servers may use the activity (ALLOWED_GUILD_IDS), in one place.
 *
 * Until 11 December the allowlist was checked only at /register, and nothing
 * else asked whether a session had passed it: /api/token gave a working session
 * to any Discord account, so the library, streams, history and the sync socket
 * were all open to a server that wasn't on the list, or to someone who never
 * opened the activity at all. Now a session is usable only once /register has
 * tied it to an allowed server (see grantSession in middleware/auth.ts), and
 * every route, socket and tracker connection asks sessionPermitted.
 */

export const ALLOWED_GUILD_IDS: ReadonlySet<string> = new Set(
  (process.env.ALLOWED_GUILD_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
);

export function guildAllowlistOn(): boolean {
  return ALLOWED_GUILD_IDS.size > 0;
}

export function guildAllowed(guildId: string | null | undefined): boolean {
  if (!guildAllowlistOn()) return true;
  return !!guildId && ALLOWED_GUILD_IDS.has(guildId);
}

/** What the player shows: the error's `code`, and words for a person. */
export const GUILD_NOT_PERMITTED = {
  code: "guild-not-permitted",
  error: "This activity is not available in this Discord server. Access is limited to servers approved by the activity's owner. Please contact the owner to request access, or launch the activity from an approved server.",
} as const;

export const DM_NOT_PERMITTED = {
  code: "dm-not-permitted",
  error: "This activity cannot be used in direct messages or group calls. Please launch it from a channel in an approved Discord server.",
} as const;

/**
 * Where Discord says an instance is, read from its id:
 * "i-<launch>-gc-<guild>-<channel>" in a server's channel. Anything else (a
 * DM or group call) has no guild. The id is the client's word, so this only
 * catches a claim that contradicts itself: a guild or channel that isn't the
 * one the id names.
 */
export function instanceLocation(instanceId: string): { guildId: string; channelId: string } | null {
  const m = /-gc-(\d{5,25})-(\d{5,25})$/.exec(instanceId);
  return m ? { guildId: m[1]!, channelId: m[2]! } : null;
}
