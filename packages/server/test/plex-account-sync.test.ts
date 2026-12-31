/** Focused harness for per-Discord-user Plex links and two-way history sync. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "plex-account-sync-"));
process.env.THUMB_CACHE_DIR = dataDir;
process.env.PLEX_URL = "http://plex.test";
process.env.PLEX_TOKEN = "shared-server-token";
process.env.DISCORD_CLIENT_SECRET = "test-discord-secret";

// Reproduce an installation upgraded from the original incompatible PIN flow.
const legacyDb = new Database(path.join(dataDir, "plex-accounts.sqlite"));
legacyDb.exec(`
  CREATE TABLE plex_link_pins (
    user_id TEXT PRIMARY KEY,
    pin_id INTEGER NOT NULL,
    code TEXT NOT NULL,
    auth_url TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )
`);
legacyDb.prepare(`
  INSERT INTO plex_link_pins (user_id, pin_id, code, auth_url, expires_at)
  VALUES (?, ?, ?, ?, ?)
`).run("discord-legacy", 1, "old-code", "https://app.plex.tv/auth#?old", Date.now() + 600_000);
legacyDb.close();

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n         expected ${e}\n         actual   ${a}`); }
}

let nextPin = 10;
const pinTokens = new Map<number, string>();
const pinAccountIds = new Map<number, string>();
const invalidPinIds = new Set<number>();
const plexCalls: Array<{ method: string; url: URL; token: string | null }> = [];
interface TestRemoteHistoryItem {
  ratingKey: string;
  duration: number;
  viewedAt: number;
  historyKey?: string;
}
const defaultRemoteHistory: TestRemoteHistoryItem[] = [
  { ratingKey: "101", duration: 100_000, viewedAt: 1_700_000_000 },
];
const remoteHistoryByAccount = new Map<string, TestRemoteHistoryItem[]>();
const viewedPageStarts: Array<{ accountId: string; start: number }> = [];
const deletedRemoteHistory = new Set<string>();
const adminOnlyHistory = new Set<string>();
const rejectedProgressResets = new Map<string, number>();
/** Plex's own watched marks (view count, last viewed, resume offset) by ratingKey. */
const plexViewed = new Map<string, { viewCount: number; lastViewedAt: number; viewOffset?: number }>();
/** What each account's own sign-in told Plex since. */
const toldBy = new Map<string, Map<string, { viewCount?: number; viewOffset?: number; lastViewedAt: number }>>();
const told = (token: string | null) => toldBy.get(token ?? "") ?? toldBy.set(token ?? "", new Map()).get(token ?? "")!;
/** Titles Plex answers 404 for: replaced by a new copy, or removed. */
const goneFromPlex = new Set<string>();

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));

  if (url.hostname === "plex.tv" && url.pathname === "/api/v2/pins" && method === "POST") {
    const id = nextPin++;
    pinTokens.set(id, `personal-token-${id}`);
    return Response.json({ id, code: `code-${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() });
  }
  if (url.hostname === "plex.tv" && url.pathname.startsWith("/api/v2/pins/")) {
    const id = Number(url.pathname.split("/").pop());
    if (invalidPinIds.has(id)) return new Response("gone", { status: 404 });
    return Response.json({ authToken: pinTokens.get(id) ?? null });
  }
  if (url.hostname === "plex.tv" && url.pathname === "/api/v2/user") {
    const token = headers.get("X-Plex-Token") || "";
    const suffix = token.split("-").pop();
    const accountId = pinAccountIds.get(Number(suffix)) ?? suffix;
    return Response.json({ id: accountId, username: `plex-user-${accountId}`, email: `user-${accountId}@example.test` });
  }
  if (url.hostname === "clients.plex.tv" && url.pathname === "/api/v2/resources") {
    const accountToken = headers.get("X-Plex-Token") || "";
    const suffix = accountToken.split("-").pop();
    return Response.json([{
      name: "Test server",
      provides: "server",
      clientIdentifier: "test-machine",
      accessToken: `server-token-${suffix}`,
    }]);
  }
  if (url.hostname === "discover.provider.plex.tv") {
    const token = headers.get("X-Plex-Token");
    plexCalls.push({ method, url, token });
    if (url.pathname === "/library/sections/watchlist/all") {
      return Response.json({
        MediaContainer: {
          totalSize: 1,
          Metadata: [{
            ratingKey: "provider-303",
            guid: "plex://movie/provider-303",
            title: "Title 303",
            type: "movie",
            thumb: "https://metadata-static.plex.tv/poster.jpg",
            Guid: [{ id: "tmdb://303" }],
          }],
        },
      });
    }
    if (url.pathname.startsWith("/actions/")) return new Response("", { status: 200 });
  }

  if (url.hostname === "plex.test") {
    plexCalls.push({ method, url, token: url.searchParams.get("X-Plex-Token") });
    if (url.pathname === "/identity") {
      return Response.json({ MediaContainer: { machineIdentifier: "test-machine" } });
    }
    if (url.pathname === "/library/sections") {
      return Response.json({ MediaContainer: { Directory: [{ key: "1", title: "Movies", type: "movie" }] } });
    }
    if (url.pathname === "/library/sections/1/all") {
      const start = Number(url.searchParams.get("X-Plex-Container-Start") || 0);
      const size = Number(url.searchParams.get("X-Plex-Container-Size") || 100);
      const pin = (url.searchParams.get("X-Plex-Token") || "").split("-").pop()!;
      const accountId = pinAccountIds.get(Number(pin)) ?? pin;
      viewedPageStarts.push({ accountId, start });
      // What it has played is watched, one film is in progress, and what is marked is as marked.
      const viewed = new Map<string, { viewCount?: number; viewOffset?: number; lastViewedAt: number }>();
      for (const h of remoteHistoryByAccount.get(accountId) ?? defaultRemoteHistory) viewed.set(h.ratingKey, { viewCount: 1, lastViewedAt: h.viewedAt });
      viewed.set("202", { viewOffset: 65_000, lastViewedAt: 1_700_000_100 });
      for (const [ratingKey, mark] of [...told(url.searchParams.get("X-Plex-Token")), ...plexViewed]) viewed.set(ratingKey, mark);
      const all = [...viewed.entries()].filter(([ratingKey]) => !goneFromPlex.has(ratingKey))
        .map(([ratingKey, mark]) => ({ ratingKey, type: "movie", title: `Title ${ratingKey}`, duration: 100_000, ...mark }))
        .sort((a, b) => b.lastViewedAt - a.lastViewedAt);
      return Response.json({ MediaContainer: { Metadata: all.slice(start, start + size) } });
    }
    if (url.pathname === "/status/sessions/history/all") {
      const accountId = url.searchParams.get("accountID") || "default";
      const start = Number(url.searchParams.get("X-Plex-Container-Start") || 0);
      const size = Number(url.searchParams.get("X-Plex-Container-Size") || 100);
      const metadataItemId = url.searchParams.get("metadataItemID");
      const remoteHistory = (remoteHistoryByAccount.get(accountId) ?? defaultRemoteHistory)
        .map((item, index) => ({
          ...item,
          historyKey: item.historyKey || `/status/sessions/history/${Number(item.ratingKey) * 1000 + index}`,
        }))
        .filter((item) => !deletedRemoteHistory.has(item.historyKey))
        .filter((item) => !metadataItemId || item.ratingKey === metadataItemId);
      return Response.json({
        MediaContainer: {
          totalSize: remoteHistory.length,
          Metadata: remoteHistory.slice(start, start + size),
        },
      });
    }
    if (/^\/status\/sessions\/history\/\d+$/.test(url.pathname) && method === "DELETE") {
      if (adminOnlyHistory.has(url.pathname) && url.searchParams.get("X-Plex-Token") !== "shared-server-token") {
        return new Response("admin required", { status: 403 });
      }
      deletedRemoteHistory.add(url.pathname);
      return Response.json({ MediaContainer: { size: 0 } });
    }
    if (url.pathname === "/library/all") {
      const guid = url.searchParams.get("guid");
      if (guid === "plex://movie/provider-303") {
        return Response.json({
          MediaContainer: {
            size: 1,
            Metadata: [{
              ratingKey: "303", title: "Title 303", type: "movie", duration: 100_000,
              thumb: "/library/metadata/303/thumb/1", guid,
            }],
          },
        });
      }
      return Response.json({ MediaContainer: { size: 0, Metadata: [] } });
    }
    if (url.pathname === "/library/metadata/700/allLeaves" || url.pathname === "/library/metadata/701/children") {
      return Response.json({
        MediaContainer: {
          Metadata: [
            {
              ratingKey: "702", title: "Episode 1", type: "episode", duration: 100_000,
              parentRatingKey: "701", grandparentRatingKey: "700", grandparentTitle: "Test Show",
              parentIndex: 1, index: 1, ...(told(url.searchParams.get("X-Plex-Token")).get("702") ?? {}),
            },
            {
              ratingKey: "703", title: "Episode 2", type: "episode", duration: 100_000,
              parentRatingKey: "701", grandparentRatingKey: "700", grandparentTitle: "Test Show",
              parentIndex: 1, index: 2, ...(told(url.searchParams.get("X-Plex-Token")).get("703") ?? {}),
            },
          ],
        },
      });
    }
    if (/^\/library\/metadata\/\d+,[\d,]+$/.test(url.pathname)) {
      const keys = url.pathname.split("/").pop()!.split(",").filter((key) => !goneFromPlex.has(key));
      return Response.json({ MediaContainer: { Metadata: keys.map((ratingKey) => ({
        ratingKey, title: `Title ${ratingKey}`, type: "movie", duration: 100_000, ...(plexViewed.get(ratingKey) ?? told(url.searchParams.get("X-Plex-Token")).get(ratingKey) ?? {}),
      })) } });
    }
    if (url.pathname.startsWith("/library/metadata/") && goneFromPlex.has(url.pathname.split("/").pop()!)) {
      return new Response("<html><head><title>Not Found</title></head><body><h1>404 Not Found</h1></body></html>", { status: 404 });
    }
    if (url.pathname.startsWith("/library/metadata/")) {
      const ratingKey = url.pathname.split("/").pop()!;
      const type = ratingKey === "700" ? "show" : ratingKey === "701" ? "season" : "movie";
      return Response.json({
        MediaContainer: {
          Metadata: [{
            ratingKey, title: `Title ${ratingKey}`, type, duration: 100_000,
            thumb: `/library/metadata/${ratingKey}/thumb/1`,
            guid: `plex://movie/provider-${ratingKey}`,
            ...(plexViewed.get(ratingKey) ?? told(url.searchParams.get("X-Plex-Token")).get(ratingKey) ?? {}),
          }],
        },
      });
    }
    if (url.pathname === "/:/progress") {
      const ratingKey = url.searchParams.get("key") || "";
      const rejected = url.searchParams.get("time") === "0"
        ? rejectedProgressResets.get(ratingKey)
        : undefined;
      if (rejected) return new Response("reset rejected", { status: rejected });
      const time = Number(url.searchParams.get("time"));
      if (time >= 60_000) told(url.searchParams.get("X-Plex-Token")).set(ratingKey, { viewOffset: time, lastViewedAt: Math.floor(Date.now() / 1000) });
      else told(url.searchParams.get("X-Plex-Token")).delete(ratingKey);
      return new Response("", { status: 200 });
    }
    if (url.pathname === "/actions/removeFromContinueWatching" && method === "PUT") {
      return new Response("", { status: 200 });
    }
    if (url.pathname === "/:/scrobble" || url.pathname === "/:/unscrobble") {
      const key = url.searchParams.get("key")!;
      for (const k of key === "700" || key === "701" ? ["702", "703"] : [key]) {
        if (url.pathname === "/:/scrobble") told(url.searchParams.get("X-Plex-Token")).set(k, { viewCount: 1, lastViewedAt: Math.floor(Date.now() / 1000) });
        else told(url.searchParams.get("X-Plex-Token")).delete(k);
      }
      return new Response("", { status: 200 });
    }
  }
  return new Response("not mocked", { status: 404 });
};

const accounts = await import("../src/services/plex-accounts.js");
const history = await import("../src/services/watch-history.js");

check("upgrade clears pending PINs from the incompatible flow", accounts.getPlexAccountStatus("discord-legacy").pending, undefined);
console.log("\n— Plex links are isolated by Discord identity —");
const startedA = await accounts.startPlexAccountLink("discord-a");
check("a receives only a temporary authorization URL", !!startedA.pending?.authUrl, true);
const linkedA = await accounts.pollPlexAccountLink("discord-a");
check("a is linked", linkedA.linked, true);
check("a sees their Plex identity", linkedA.account?.username, "plex-user-10");

await accounts.startPlexAccountLink("discord-b");
const linkedB = await accounts.pollPlexAccountLink("discord-b");
check("b has a different Plex identity", linkedB.account?.username, "plex-user-11");
check("a is still linked independently", accounts.getPlexAccountStatus("discord-a").account?.username, "plex-user-10");

console.log("\n— invalid PINs recover without trapping the user —");
const stale = await accounts.startPlexAccountLink("discord-stale");
check("stale user initially has a pending link", !!stale.pending, true);
invalidPinIds.add(12);
let staleMessage = "";
try {
  await accounts.pollPlexAccountLink("discord-stale");
} catch (err) {
  staleMessage = err instanceof Error ? err.message : String(err);
}
check("invalid PIN gets an actionable error", staleMessage, "That Plex sign-in is no longer valid. Start again.");
check("invalid PIN is removed", accounts.getPlexAccountStatus("discord-stale").pending, undefined);

const dbBytes = fs.readdirSync(dataDir)
  .filter((name) => name.startsWith("plex-accounts.sqlite"))
  .map((name) => fs.readFileSync(path.join(dataDir, name)))
  .reduce((all, part) => Buffer.concat([all, part]), Buffer.alloc(0));
check("personal tokens are not stored as plaintext", dbBytes.includes(Buffer.from("personal-token-10")), false);
check("server tokens are not stored as plaintext", dbBytes.includes(Buffer.from("server-token-10")), false);

console.log("\n— explicit watched actions also work without a linked account —");
const callsBeforeLocalWatched = plexCalls.length;
await accounts.setPlexItemWatched("discord-local", "304", true);
check("unlinked mark watched updates local Activity", history.getProgress("discord-local", "304")?.watched, true);
check("unlinked watched state reads from local Activity", (await accounts.getPlexItemWatchedState("discord-local", "304")).watched, true);
check("unlinked mark watched does not scrobble the shared Plex account", plexCalls.slice(callsBeforeLocalWatched).some((call) =>
  call.url.pathname === "/:/scrobble"
), false);
await accounts.setPlexItemWatched("discord-local", "304", false);
check("unlinked mark unwatched clears local Activity", history.getProgress("discord-local", "304"), null);
check("unlinked mark unwatched does not unscrobble the shared Plex account", plexCalls.slice(callsBeforeLocalWatched).some((call) =>
  call.url.pathname === "/:/unscrobble"
), false);
const localSeason = await accounts.setPlexItemWatched("discord-local", "701", true);
check("unlinked season action updates every episode", localSeason.affected, 2);
check("unlinked season episode one is watched locally", history.getProgress("discord-local", "702")?.watched, true);
check("unlinked season episode two is watched locally", history.getProgress("discord-local", "703")?.watched, true);
check("unlinked season action still does not scrobble the shared Plex account", plexCalls.slice(callsBeforeLocalWatched).some((call) =>
  call.url.pathname === "/:/scrobble"
), false);

console.log("\n— history moves in both directions —");
const imported = await accounts.syncPlexAccount("discord-a");
check("completed and partial Plex state are imported", imported.imported, 2);
check("completed state lands in a's history", history.getProgress("discord-a", "101")?.watched, true);
check("resume position lands in a's history", history.getProgress("discord-a", "202")?.positionMs, 65_000);
check("b does not inherit a's imported history before syncing", history.getProgress("discord-b", "101"), null);

await history.recordProgress("discord-b", "303", 70, { force: true });
const exported = await accounts.syncPlexAccount("discord-b");
check("new local progress is exported", exported.exported, 1);
check(
  "the export uses b's server-specific token",
  plexCalls.some((call) => call.url.pathname === "/:/progress" && call.token === "server-token-11"),
  true,
);
check(
  "linked-account progress never creates a Plex playback timeline",
  plexCalls.some((call) => call.url.pathname === "/:/timeline"),
  false,
);

console.log("\n— Watchlist and explicit watched actions stay personal —");
const watchlist = await accounts.getPlexWatchlist("discord-b");
check("Plex Watchlist titles resolve to the playable local copy", watchlist[0]?.ratingKey, "303");
check("Watchlist reads use the linked account token", plexCalls.some((call) =>
  call.url.hostname === "discover.provider.plex.tv" && call.token === "personal-token-11"
), true);
const watchlistReads = () => plexCalls.filter((call) => call.url.pathname === "/library/sections/watchlist/all").length;
const lookUps = () => plexCalls.filter((call) => call.url.pathname === "/library/all").length;
check("a title reports its current Plex Watchlist state", await accounts.getPlexWatchlistState("discord-b", { ratingKey: "303" }), true);
{
  const before = [watchlistReads(), lookUps()];
  check("  one that isn't in the library, by Plex's own id for it", [
    await accounts.getPlexWatchlistState("discord-b", { guid: "plex://movie/provider-303" }),
    await accounts.getPlexWatchlistState("discord-b", { guid: "plex://movie/provider-999" }),
  ], [true, false]);
  check("  without reading the list again, or looking any of it up in the library", [watchlistReads(), lookUps()], before);
}
const readsBefore = watchlistReads();
await accounts.setPlexWatchlistState("discord-b", { ratingKey: "303" }, false);
await accounts.getPlexWatchlistState("discord-b", { ratingKey: "303" });
check("  a change made here is read again", watchlistReads(), readsBefore + 1);
check("Watchlist updates use the linked account token", plexCalls.some((call) =>
  call.url.pathname === "/actions/removeFromWatchlist" && call.token === "personal-token-11"
), true);

await accounts.setPlexItemWatched("discord-b", "303", true);
check("mark watched updates local Activity", history.getProgress("discord-b", "303")?.watched, true);
check("mark watched uses b's server-specific token", plexCalls.some((call) =>
  call.url.pathname === "/:/scrobble" && call.token === "server-token-11"
), true);
await accounts.setPlexItemWatched("discord-b", "303", false);
check("mark unwatched clears the local Activity row", history.getProgress("discord-b", "303"), null);
check("mark unwatched uses b's server-specific token", plexCalls.some((call) =>
  call.url.pathname === "/:/unscrobble" && call.token === "server-token-11"
), true);
check("personal actions still never create a playback timeline", plexCalls.some((call) =>
  call.url.pathname === "/:/timeline"
), false);

remoteHistoryByAccount.set("11", [{
  ratingKey: "303", duration: 100_000, viewedAt: 1_700_000_200,
  historyKey: "/status/sessions/history/9303",
}]);
await history.recordProgress("discord-b", "303", 70, { force: true });
const removed = await accounts.removePlexHistoryEntry("discord-b", "303");
check("History removal clears the local Activity row", history.getProgress("discord-b", "303"), null);
check("History removal reports linked Plex sync", removed.syncedToPlex, true);
check("History removal deletes the linked user's Plex history event", plexCalls.some((call) =>
  call.method === "DELETE"
  && call.url.pathname === "/status/sessions/history/9303"
  && call.token === "server-token-11"
), true);
check("History removal clears linked Plex resume position", plexCalls.some((call) =>
  call.url.pathname === "/:/progress"
  && call.url.searchParams.get("key") === "303"
  && call.url.searchParams.get("time") === "0"
  && call.token === "server-token-11"
), true);

console.log("\n— clearing Activity history clears the matching Plex history —");
remoteHistoryByAccount.set("88", [
  { ratingKey: "306", duration: 100_000, viewedAt: 1_700_000_300, historyKey: "/status/sessions/history/9306" },
  { ratingKey: "306", duration: 100_000, viewedAt: 1_700_000_200, historyKey: "/status/sessions/history/8306" },
  { ratingKey: "307", duration: 100_000, viewedAt: 1_700_000_100, historyKey: "/status/sessions/history/9307" },
]);
adminOnlyHistory.add("/status/sessions/history/9307");
await accounts.startPlexAccountLink("discord-clear");
const clearPin = nextPin - 1;
pinAccountIds.set(clearPin, "88");
await accounts.pollPlexAccountLink("discord-clear");
await history.recordProgress("discord-clear", "306", 70, { force: true });
await history.recordProgress("discord-clear", "307", 80, { force: true });
const bulkRemoved = await accounts.clearPlexHistory("discord-clear");
check("bulk clear removes every local row", history.getHistory("discord-clear").total, 0);
check("bulk clear reports its local rows", bulkRemoved.removed, 2);
check("bulk clear deletes every matching playback event", bulkRemoved.deletedRemoteEvents, 3);
check("bulk clear deletes repeated plays of one title", deletedRemoteHistory.has("/status/sessions/history/8306"), true);
check("bulk clear deletes the second title's event", deletedRemoteHistory.has("/status/sessions/history/9307"), true);
check("admin-only history deletion falls back to the configured server token", plexCalls.some((call) =>
  call.method === "DELETE"
  && call.url.pathname === "/status/sessions/history/9307"
  && call.token === "shared-server-token"
), true);
check("bulk clear resets every linked Plex resume position", ["306", "307"].every((ratingKey) =>
  plexCalls.some((call) =>
    call.url.pathname === "/:/progress"
    && call.url.searchParams.get("key") === ratingKey
    && call.url.searchParams.get("time") === "0"
    && call.token === `server-token-${clearPin}`
  )
), true);

console.log("\n— clearing tolerates Plex servers that reject zero-position resets —");
remoteHistoryByAccount.set("88", [
  { ratingKey: "308", duration: 100_000, viewedAt: 1_700_000_400, historyKey: "/status/sessions/history/9308" },
]);
rejectedProgressResets.set("308", 400);
await history.recordProgress("discord-clear", "308", 70, { force: true });
const fallbackRemoved = await accounts.clearPlexHistory("discord-clear");
check("fallback clear still removes the local row", history.getProgress("discord-clear", "308"), null);
check("fallback clear reports the removed row", fallbackRemoved.removed, 1);
check("rejected progress reset falls back to removing Continue Watching", plexCalls.some((call) =>
  call.method === "PUT"
  && call.url.pathname === "/actions/removeFromContinueWatching"
  && call.url.searchParams.get("ratingKey") === "308"
  && call.token === `server-token-${clearPin}`
), true);

console.log("\n— replaying a watched title makes it unwatched —");
await accounts.setPlexItemWatched("discord-b", "305", true);
const replayed = await history.recordProgress("discord-b", "305", 70, { force: true });
check("scrubbing into the middle clears local watched state", replayed?.watched, false);
await accounts.pushProgressToPlex("discord-b", replayed!, true);
check("scrubbing into the middle explicitly unscrobbles Plex", plexCalls.some((call) =>
  call.url.pathname === "/:/unscrobble"
  && call.url.searchParams.get("key") === "305"
  && call.token === "server-token-11"
), true);
check("the middle position is sent after clearing watched state", plexCalls.some((call) =>
  call.url.pathname === "/:/progress"
  && call.url.searchParams.get("key") === "305"
  && call.url.searchParams.get("time") === "70000"
  && call.token === "server-token-11"
), true);

console.log("\n— seasons and shows update every episode —");
const showUpdate = await accounts.setPlexItemWatched("discord-b", "700", true);
check("mark show watched reports every affected episode", showUpdate.affected, 2);
check("show episode one is watched locally", history.getProgress("discord-b", "702")?.watched, true);
check("show episode two is watched locally", history.getProgress("discord-b", "703")?.watched, true);
check("show watched state is complete", (await accounts.getPlexItemWatchedState("discord-b", "700")).watched, true);
check("the recursive Plex action targets the show once", plexCalls.filter((call) =>
  call.url.pathname === "/:/scrobble" && call.url.searchParams.get("key") === "700"
).length, 1);
const seasonUpdate = await accounts.setPlexItemWatched("discord-b", "701", false);
check("mark season unwatched reports every affected episode", seasonUpdate.affected, 2);
check("season episode one is cleared locally", history.getProgress("discord-b", "702"), null);
check("season episode two is cleared locally", history.getProgress("discord-b", "703"), null);
check("season watched state is now incomplete", (await accounts.getPlexItemWatchedState("discord-b", "701")).watched, false);
check("the recursive Plex action targets the season once", plexCalls.filter((call) =>
  call.url.pathname === "/:/unscrobble" && call.url.searchParams.get("key") === "701"
).length, 1);

console.log("\n— changing Plex accounts starts with clean history —");
await history.recordProgress("discord-a", "303", 70, { force: true });
accounts.unlinkPlexAccount("discord-a");
await accounts.startPlexAccountLink("discord-a");
const replacementPin = nextPin - 1;
pinAccountIds.set(replacementPin, "99");
const replacement = await accounts.pollPlexAccountLink("discord-a");
check("the different Plex identity is linked", replacement.account?.username, "plex-user-99");
check("old Activity history is cleared before syncing", history.getHistory("discord-a").total, 0);
const callsBeforeReplacementSync = plexCalls.length;
await accounts.syncPlexAccount("discord-a");
check("new account history becomes the new local history", history.getHistory("discord-a").total, 2);
check(
  "old local history is never exported to the replacement account",
  plexCalls.slice(callsBeforeReplacementSync).some((call) =>
    call.token === `server-token-${replacementPin}`
    && call.url.searchParams.get("ratingKey") === "303"
  ),
  false,
);

await history.recordProgress("discord-a", "404", 70, { force: true });
accounts.unlinkPlexAccount("discord-a");
await accounts.startPlexAccountLink("discord-a");
const sameAccountPin = nextPin - 1;
pinAccountIds.set(sameAccountPin, "99");
await accounts.pollPlexAccountLink("discord-a");
check("re-linking the same account preserves local history", !!history.getProgress("discord-a", "404"), true);

console.log("\n— everything an account has seen, then only what changed —");
const fullHistory = Array.from({ length: 650 }, (_, index) => ({
  ratingKey: String(1_000 + index),
  duration: 100_000,
  viewedAt: 1_700_000_000 - index,
}));
remoteHistoryByAccount.set("5000", fullHistory);
await accounts.startPlexAccountLink("discord-full");
const fullPin = nextPin - 1;
pinAccountIds.set(fullPin, "5000");
await accounts.pollPlexAccountLink("discord-full");
const firstFullPage = viewedPageStarts.length;
const fullResult = await accounts.syncPlexAccount("discord-full");
check("initial sync imports every unique Plex title", fullResult.imported, 651);
check("Activity storage keeps more than 500 rows", history.getHistory("discord-full", 1, 0).total, 651);
check(
  "initial sync reads pages until it has every title the account has seen",
  viewedPageStarts.slice(firstFullPage).filter((page) => page.accountId === "5000").map((page) => page.start),
  [0, 500],
);

remoteHistoryByAccount.set("5000", [{
  ratingKey: "9999",
  duration: 100_000,
  viewedAt: Math.ceil(Date.now() / 1000),
}, ...fullHistory]);
const callsBeforeIncremental = plexCalls.length;
const incremental = await accounts.syncPlexAccount("discord-full");
check("later sync imports newly watched Plex titles", incremental.imported, 1);
check("later sync removes nothing that is still watched there", [incremental.removed, incremental.exported], [0, 0]);
check(
  "later sync does not re-export old local history",
  plexCalls.slice(callsBeforeIncremental).some((call) =>
    call.token === `server-token-${fullPin}`
    && (call.url.pathname === "/:/progress" || call.url.pathname === "/:/scrobble")
  ),
  false,
);

console.log("\n— a title marked watched in Plex's own app (no play-history event) —");
const markedAt = Math.floor(Date.now() / 1000);
plexViewed.set("62008", { viewCount: 1, lastViewedAt: markedAt });
check("opening it shows it watched", (await accounts.getPlexItemWatchedState("discord-b", "62008")).watched, true);
check("and the Activity's history has it watched", history.getProgress("discord-b", "62008")?.watched, true);
plexViewed.set("62009", { viewCount: 1, lastViewedAt: markedAt, viewOffset: 30_000 });
check("one being played again in Plex is not shown watched", (await accounts.getPlexItemWatchedState("discord-b", "62009")).watched, false);
await history.recordProgress("discord-b", "62011", 70, { force: true });
plexViewed.set("62011", { viewCount: 1, lastViewedAt: markedAt - 3600 });
check("a newer Activity change still wins over an older mark", (await accounts.getPlexItemWatchedState("discord-b", "62011")).watched, false);
plexViewed.set("62010", { viewCount: 1, lastViewedAt: markedAt });
// Played since the last sync, and since replaced in Plex by a new copy.
goneFromPlex.add("62012");
// discord-a was linked again to Plex account 99 above.
remoteHistoryByAccount.set("99", [{ ratingKey: "62012", duration: 100_000, viewedAt: markedAt }, ...defaultRemoteHistory]);
const syncPastGone = await accounts.syncPlexAccount("discord-a").then(() => "ok", (err: Error) => err.message);
check("a title no longer in Plex doesn't fail the sync", syncPastGone, "ok");
check("Sync brings a newly marked title in", history.getProgress("discord-a", "62010")?.watched, true);
remoteHistoryByAccount.delete("99");
goneFromPlex.clear();
check("unlinked users do not take the server account's marks", (await accounts.getPlexItemWatchedState("discord-local", "62010")).watched, false);
for (const key of ["62008", "62009", "62010", "62011"]) plexViewed.delete(key);

accounts.unlinkPlexAccount("discord-a");
check("disconnect removes only a", accounts.getPlexAccountStatus("discord-a").linked, false);
check("b remains linked", accounts.getPlexAccountStatus("discord-b").linked, true);

accounts.closePlexAccountsDb();
history.closeHistoryDb();
fs.rmSync(dataDir, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
