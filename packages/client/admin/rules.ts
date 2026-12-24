/**
 * The servers' own lists of users (SERVER_USER_IDS), as the page changes them:
 * "server:user,user;server:". A server in it is limited to its users, and with
 * nobody after it to nobody; one that isn't is open to everybody in it. The
 * same as the server's own reading of it (services/settings-schema.ts
 * serverUserLists, admin/server.ts accessChange).
 */
export type Rules = ReadonlyMap<string, readonly string[]>;
/**
 * The other way round (USER_SERVER_IDS), read and written the same: for a
 * user, the servers they may start it in besides, whatever is limited there.
 * These only add. Whether anybody may in a server beyond its own list, with
 * those who may in every server.
 */
export const beyondIn = (everyServer: readonly string[], userServers: Rules) => (server: string): boolean =>
  everyServer.length > 0 || [...userServers.values()].some((theirs) => theirs.includes(server));
/** For each server: who is added to its list, or taken off it, and whether it has one at all. Adding somebody gives it one. */
export type RuleChanges = Record<string, { add?: string[]; remove?: string[]; limit?: boolean }>;

export function readRules(value: string): Rules {
  return new Map(value.split(";").filter(Boolean).map((part) => {
    const [server, users = ""] = part.split(":");
    return [server, users.split(",").filter(Boolean)] as const;
  }));
}

/** In one order, whichever a server was added in: the same lists are the same text. */
export const rulesText = (rules: Rules): string => [...rules].sort(([a], [b]) => (a < b ? -1 : 1)).map(([server, users]) => `${server}:${users.join(",")}`).join(";");

export function changeRules(rules: Rules, changes: RuleChanges): Rules {
  const all = new Map(rules);
  for (const [server, { add = [], remove = [], limit }] of Object.entries(changes)) {
    if (limit === false) all.delete(server);
    else if (limit || add.length || all.has(server)) all.set(server, [...new Set([...(all.get(server) ?? []), ...add])].filter((u) => !remove.includes(u)));
  }
  return all;
}

/** What takes one list to another. */
export function between(was: readonly string[], now: readonly string[]): { add: string[]; remove: string[] } {
  return { add: now.filter((u) => !was.includes(u)), remove: was.filter((u) => !now.includes(u)) };
}
