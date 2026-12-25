import { useState, useEffect, useRef, useCallback } from "react";
import { DiscordSDK, Common } from "@discord/embedded-app-sdk";
import { ApiError, apiPost, setSessionToken } from "../lib/api";
import { initClientLogging, logEvent } from "../lib/log";
import { checkCacheStorage } from "../lib/storageCheck";
import { reportVisitProblem, visitQuery } from "../lib/visit";
import { createPresenceSender } from "../lib/presence";
import type { PresenceInput, PresenceSender } from "../lib/presence";

interface DiscordState {
  isReady: boolean;
  isHost: boolean;
  userId: string | null;
  username: string | null;
  instanceId: string | null;
  error: string | null;
  /** Why the server refused, when it said ("guild-not-permitted", "dm-not-permitted",
   *  "not-through-discord"): the error screen explains these rather than
   *  suggesting a connection problem. */
  errorCode: string | null;
  /** Ask to be let in once more, on the sign-in already made: somebody may have started it since. */
  retry: () => void;
  retrying: boolean;
  /** Whether this launch context has a channel to invite into — false in a DM
   *  call, where there is no channel invite to create. */
  canInvite: boolean;
  /** Whether Discord shows the Activity small: in its own picture-in-picture,
   *  or as a tile in a call's grid. The Player copies its picture onto a
   *  canvas then (see its <video>). */
  smallInDiscord: boolean;
  /**
   * Open Discord's invite dialog for the channel this activity is running in.
   *
   * `openInviteDialog`, deliberately, and NOT `shareLink`. That distinction is
   * the whole behaviour of this button:
   *
   *   openInviteDialog creates an invite **to this voice channel**. Whoever
   *   accepts is taken to the channel, and joins *this* activity instance —
   *   the same room, the same film, in sync.
   *
   *   shareLink shares a URL to the activity. Opening it launches the activity
   *   wherever the recipient happens to be, which is a *different* instance:
   *   they end up alone in their own watch party wondering where everyone is.
   *
   * This was briefly changed to shareLink to get a nicer-looking picker, and
   * that broke the only thing the button is for. Discord's dialog lists what
   * Discord chooses to list; we don't control it, and it isn't worth the
   * feature.
   */
  openInvite: () => Promise<InviteResult>;
  /** Open a URL outside Discord's embedded Activity webview. */
  openExternalLink: (url: string) => Promise<boolean>;
  /** Update this user's optional, room-centric rich presence. */
  setPresence: (input: PresenceInput) => void;
}

/**
 * What came of asking Discord to open the invite dialog.
 *
 * Two cases, not three: `openInviteDialog` tells us whether the dialog *opened*
 * and nothing about what the user then did with it, so there is no "they sent
 * it" to report and nothing to say on the happy path.
 */
export type InviteResult =
  /** The dialog opened. Whether they actually invited anyone is Discord's business. */
  | "opened"
  /** No channel, or no permission to create an invite — worth a quiet note. */
  | "unavailable";

/**
 * The Discord application id.
 *
 * Injected into the page by the server (see its index.html handler), so one
 * built image serves every deployment. Falls back to the build-time value,
 * which is how `npm run dev` works — there Vite serves the page and nothing
 * injects anything.
 */
const CLIENT_ID =
  (globalThis as { __DISCORD_CLIENT_ID__?: string }).__DISCORD_CLIENT_ID__ ||
  (import.meta.env.VITE_DISCORD_CLIENT_ID as string);

const BROWSING_PRESENCE: PresenceInput = {
  ratingKey: null,
  title: null,
  playing: false,
  position: 0,
  durationMs: null,
  timelineVersion: 0,
  participantCount: 0,
  connected: true,
  shareDetails: false,
  artworkUrl: null,
};

/** What Discord's client says of a command it refuses: a plain `{ code, message }`, not an Error, which the log had only "refused" of. */
function refusalInWords(err: unknown): string {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  return [typeof code === "number" || typeof code === "string" ? `code ${code}` : "", typeof message === "string" ? message.slice(0, 120) : ""].filter(Boolean).join(": ") || "refused";
}

/** How long the sign-in waits for Discord's proxy ticket before going on without one. */
const PROXY_TICKET_WAIT_MS = 3_000;

/**
 * A ticket from Discord for the sign-in request (Proxy Authentication's
 * REQUEST_PROXY_TICKET_REFRESH), or null: a Discord without the command, an
 * answer that doesn't come, or none at all. Only whether it came is logged.
 */
async function proxyTicket(sdk: DiscordSDK): Promise<string | null> {
  const ask = (sdk.commands as { requestProxyTicketRefresh?: () => Promise<{ ticket?: unknown }> }).requestProxyTicketRefresh;
  if (typeof ask !== "function") {
    logEvent("Discord", "no proxy ticket for the sign-in", { why: "this Discord has no such command" });
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      ask.call(sdk.commands),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PROXY_TICKET_WAIT_MS); }),
    ]);
    const ticket = answer && typeof answer.ticket === "string" && answer.ticket ? answer.ticket : null;
    logEvent("Discord", ticket ? "a proxy ticket for the sign-in" : "no proxy ticket for the sign-in", ticket ? {} : { why: answer ? "an empty answer" : "no answer in time" });
    return ticket;
  } catch (err) {
    logEvent("Discord", "no proxy ticket for the sign-in", { why: refusalInWords(err) });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function useDiscord(): DiscordState {
  const [state, setState] = useState<
    Omit<DiscordState, "openInvite" | "openExternalLink" | "setPresence" | "canInvite" | "retry"> & { canInvite: boolean }
  >({
    isReady: false,
    isHost: false,
    userId: null,
    username: null,
    instanceId: null,
    error: null,
    errorCode: null,
    retrying: false,
    canInvite: false,
    smallInDiscord: false,
  });
  const initRef = useRef(false);
  /** Signed in, and asking to be let in; null until then. */
  const enterRef = useRef<(() => Promise<void>) | null>(null);
  // Held so the invite command can be issued long after init — the SDK is
  // otherwise scoped to the effect below.
  const sdkRef = useRef<DiscordSDK | null>(null);

  const presenceInputRef = useRef<PresenceInput | null>(null);
  const presenceSenderRef = useRef<PresenceSender | null>(null);
  const presenceReadyRef = useRef(false);
  const mountedRef = useRef(false);
  /** Whether the authorize call that ran actually included the presence scope. */
  const presenceAllowedRef = useRef(false);

  const setPresence = useCallback((input: PresenceInput): void => {
    // App input can arrive while authorization is pending. Never overwrite it
    // with the generic startup presence once the SDK becomes ready.
    presenceInputRef.current = input;
    presenceSenderRef.current?.update(input);
  }, []);

  const openInvite = useCallback(async (): Promise<InviteResult> => {
    const sdk = sdkRef.current;
    if (!sdk) return "unavailable";
    try {
      await sdk.commands.openInviteDialog();
      logEvent("Discord", "invite dialog opened", {});
      return "opened";
    } catch (err) {
      // Thrown for a context with nothing to invite to (a DM call) and when the
      // user lacks Create Invite in the channel. Neither is our failure, and
      // neither is worth an error banner — the caller shows a quiet note.
      logEvent("Discord", "invite dialog unavailable", {
        reason: err instanceof Error ? err.message : String(err),
      });
      return "unavailable";
    }
  }, []);

  const openExternalLink = useCallback(async (url: string): Promise<boolean> => {
    const sdk = sdkRef.current;
    if (!sdk) return false;
    try {
      const result = await sdk.commands.openExternalLink({ url });
      const opened = result?.opened !== false;
      logEvent("Discord", "external link requested", { opened, host: new URL(url).host });
      return opened;
    } catch (err) {
      logEvent("Discord", "external link unavailable", {
        reason: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }, []);

  const failed = useCallback((err: unknown): void => {
    if (!mountedRef.current) return;
    console.error("Discord SDK init failed:", JSON.stringify(err, null, 2), err);
    const message = err instanceof Error ? err.message : JSON.stringify(err);
    // What the server answered itself, it knows. The rest as App shows it.
    if (!(err instanceof ApiError)) reportVisitProblem(`Unable to connect: ${message}`);
    setState((prev) => ({ ...prev, error: message, errorCode: err instanceof ApiError ? err.code : null, retrying: false }));
  }, []);
  // The page isn't loaded again for it: that signs in anew each time, which
  // the server allows only so often. Except where Discord didn't say which
  // servers this is somebody of: that is asked at the sign-in, and only there.
  const errorCodeRef = useRef<string | null>(null);
  errorCodeRef.current = state.errorCode;
  const retry = useCallback((): void => {
    const enter = enterRef.current;
    if (!enter || errorCodeRef.current === "membership-unverified") {
      window.location.reload();
      return;
    }
    setState((prev) => ({ ...prev, retrying: true }));
    enter().catch(failed);
  }, [failed]);

  useEffect(() => {
    mountedRef.current = true;
    const startPresence = () => {
      const sdk = sdkRef.current;
      if (!mountedRef.current || !sdk || !presenceReadyRef.current ||
          !presenceAllowedRef.current || presenceSenderRef.current) return;
      presenceSenderRef.current = createPresenceSender(
        (payload) => sdk.commands.setActivity(payload),
        (failure) => {
          // Discord error messages may echo a rejected payload. Log only the
          // classified error code, never titles, artwork URLs, or timestamps.
          logEvent("Discord", "presence delivery stopped", { ...failure });
        },
      );
      presenceSenderRef.current.update(presenceInputRef.current ?? BROWSING_PRESENCE);
    };
    const cleanup = () => {
      mountedRef.current = false;
      presenceSenderRef.current?.dispose();
      presenceSenderRef.current = null;
    };
    if (initRef.current) {
      // Strict Mode replays effects without replaying authorization. Recreate
      // only the disposable sender if initialization has already finished.
      startPresence();
      return cleanup;
    }
    initRef.current = true;

    const init = async () => {
      try {
        const sdk = new DiscordSDK(CLIENT_ID);
        sdkRef.current = sdk;

        await sdk.ready();

        // identify — who the user is, bound to their session server-side.
        // guilds  — which servers they are in, checked against
        //           ALLOWED_GUILD_IDS at /register (see routes/discord.ts).
        // rpc.activities.write — required by setActivity. RPC error 4006 is
        // INVALID_PERMISSIONS (also returned before authentication).
        //
        // Requested as an extra rather than assumed, because an app that hasn't
        // been granted it would fail `authorize` outright — and a broken launch
        // is a far worse outcome than a stale presence line. The fallback below
        // is what makes asking safe.
        const FULL_SCOPES = ["identify", "guilds", "rpc.activities.write"] as const;
        const MINIMAL_SCOPES = ["identify", "guilds"] as const;
        let code: string;
        try {
          ({ code } = await sdk.commands.authorize({
            client_id: CLIENT_ID,
            response_type: "code",
            state: "",
            prompt: "none",
            scope: [...FULL_SCOPES],
          }));
          presenceAllowedRef.current = true;
        } catch (err) {
          logEvent("Discord", "authorize without presence scope", {
            reason: err instanceof Error ? err.message : String(err),
          });
          ({ code } = await sdk.commands.authorize({
            client_id: CLIENT_ID,
            response_type: "code",
            state: "",
            prompt: "none",
            scope: [...MINIMAL_SCOPES],
          }));
          presenceAllowedRef.current = false;
        }

        // A ticket for the sign-in, which Discord's proxy turns into its
        // signature on that one request, cookie or not: a browser that keeps
        // no cookie in Discord's frame (Firefox with its stricter privacy
        // settings) has the rest of its requests unsigned, and the server
        // takes the session made here for the proxy's word on them (17
        // December). Never said in the log: it is a credential. A Discord
        // without the command signs in as before.
        const ticket = await proxyTicket(sdk);
        const { access_token, session_token } = await apiPost<{
          access_token: string;
          session_token: string;
        }>("/api/token", { code, instanceId: sdk.instanceId, guildId: sdk.guildId ?? null }, { ...visitQuery(), ...(ticket ? { discord_proxy_ticket: ticket } : {}) });
        if (session_token) {
          setSessionToken(session_token);
          // Only now can shipped logs authenticate, so this is the earliest
          // point worth starting the uploader.
          initClientLogging();
          // Whether an activity may keep the film in Cache Storage across a
          // pop-out — said in the log, nothing waits on it (lib/storageCheck).
          void checkCacheStorage();
        } else {
          console.warn("No session token received from server");
        }

        const auth = await sdk.commands.authenticate({ access_token });
        const user = auth.user;

        const enter = async () => {
          const { isHost } = await apiPost<{ isHost: boolean; hostId: string }>(
            "/api/register",
            {
              instanceId: sdk.instanceId,
              userId: user.id,
              // null in a DM/group-DM voice call — there's no guild there.
              guildId: sdk.guildId ?? null,
              // Scopes "one active party" to this specific voice/DM channel
              // instead of the whole server, so multiple voice channels in
              // the same server can run independent watch parties.
              channelId: sdk.channelId ?? null,
            },
            visitQuery(),
          );

          // Identity for every later log line — one file holds the whole room, so
          // without this there's no way to tell whose client made a call.
          logEvent("Discord", "joined", {
            userId: user.id,
            username: user.username,
            isHost,
            instanceId: sdk.instanceId,
            channelId: sdk.channelId ?? "none",
          });
          // The voice channel's name, for the Theater Dashboard: Discord tells the
          // bot only its id. Nothing waits on it, and it may not be given.
          const channelId = sdk.channelId;
          if (channelId) {
            sdk.commands.getChannel({ channel_id: channelId }).then((ch) => {
              // Its type too (0 text, 2 voice, 13 stage): the dashboard shows Discord's icon for it.
              if (ch?.name) logEvent("Discord", "channel", { channelId, guildId: sdk.guildId ?? null, name: ch.name, type: ch.type });
            }).catch(() => {});
          }

          // Presence remains optional; a missing scope cannot prevent joining.
          presenceReadyRef.current = true;
          startPresence();
          if (!mountedRef.current) return;

          setState({
            isReady: true,
            isHost,
            userId: user.id,
            username: user.username,
            instanceId: sdk.instanceId,
            error: null,
            errorCode: null,
            retrying: false,
            // guildId, not channelId. A (G)DM call *has* a channel id, so that
            // test passed there and offered a button that could only fail — the
            // SDK documents openInviteDialog as throwing INVALID_CHANNEL without
            // a guild. Hidden is better than present and broken.
            canInvite: sdk.guildId != null,
            smallInDiscord: false,
          });

          // Where Discord shows the Activity: whole, in its own picture-in-picture,
          // or as a tile in a call's grid. Nothing waits on it, and a client that
          // doesn't say leaves the Activity taken as shown whole.
          const layouts: Record<number, string> = { [-1]: "unhandled", 0: "focused", 1: "pip", 2: "grid" };
          sdk.subscribe("ACTIVITY_LAYOUT_MODE_UPDATE", ({ layout_mode }) => {
            logEvent("Discord", "layout", { mode: layouts[layout_mode] ?? String(layout_mode) });
            if (!mountedRef.current) return;
            const small = layout_mode === Common.LayoutModeTypeObject.PIP || layout_mode === Common.LayoutModeTypeObject.GRID;
            setState((prev) => (prev.smallInDiscord === small ? prev : { ...prev, smallInDiscord: small }));
          }).catch((err) => {
            logEvent("Discord", "layout unknown", { reason: err instanceof Error ? err.message : String(err) });
          });
        };
        enterRef.current = enter;
        await enter();
      } catch (err) {
        failed(err);
      }
    };

    init();
    return cleanup;
  }, []);

  return { ...state, openInvite, openExternalLink, setPresence, retry };
}
