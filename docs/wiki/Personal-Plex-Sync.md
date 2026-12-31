# Personal Plex Sync

Everyone who watches can link their own Plex account. What you watch in Discord
then counts in your account, as if you had watched it in a Plex app. It is
optional: you can watch everything without it.

## What it does

| | With your account linked |
|---|---|
| Watched titles | Marked as watched in Plex when you finish them here, and the other way round. Removed from watched in one, they are removed in the other. |
| Resume points | Stop here and continue in any Plex app, or the reverse |
| Continue Watching | The same list as in Plex. A title you take off it is off it in both. |
| Watchlist | A **Watchlist** tab, and a **Watchlist** button on films and shows |

Without it, the Activity keeps your watched titles and history itself, for you
only.

The video always comes from the server you are a guest on. Linking your account
doesn't give you access to anything new, and doesn't show your own libraries.

## Link your account

1. Select **Link Plex** at the top of the page.
2. Select **Continue with Plex**.
3. Sign in on Plex's own page, which opens in your browser.

![Account sync, before linking](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/plex-link.png)

Your password goes to Plex only. The Activity receives a token, which the server
keeps encrypted. Your Plex watch history is then brought in, and what you watched
here before is added to Plex. They stay in step from there on.

![Account sync, once linked](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/plex-linked.png)

## How it stays in step

| When | What happens |
|---|---|
| You watch, or mark a title here | Plex is told right away |
| You open the Activity, or leave the player | What you watched, marked or removed in Plex is taken over here. Nothing is sent to Plex. |
| You open a title's page | It shows what Plex has for it now |
| Plex couldn't be reached while you watched | It is told when it is back, unless you have gone further in Plex since |

If the two differ, Plex is right. A title that is no longer in Plex keeps its place in
the history here.

**Sync now**, in the same panel, does it at once.

## What changes

- The **History** tab gives way to a **Watchlist** tab.
- **Mark watched** and **Mark unwatched** apply to your Plex account too.
- Your progress is saved to Plex about every 15 seconds while you watch.
- In a watch party, everyone who has linked an account gets the progress in their
  own.
- A title you have watched stays watched until you are a minute into it again.
- A title is marked as watched when its credits begin. If Plex hasn't marked the credits,
  that happens at 90% of the title. With the owner's own Plex token, it is Plex's **Video
  played threshold**.

![The Watchlist tab](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/watchlist.jpg)

The **Watchlist** button is missing on some titles outside the library. Plex keeps
the list by its own number for each title, and those have none.

To keep watch parties you only joined out of your account, choose **Only when I
host** under **Settings**, **Watch history**.

## Use a different account

Linking another Plex account clears the history the Activity kept for you, so that
nothing from the old account ends up in the new one. Linking the same account
again keeps it.

## Unlink it

1. Select **Plex linked** at the top of the page.
2. Select **Disconnect**, then **Yes, disconnect**.

The server deletes the token. What was saved in Plex stays there.

If you change your Plex password or sign out of all devices, the link ends by
itself, and the page asks you to link again.

## For the owner of the server

Tokens are encrypted with the **Account link key**, or with the Discord client
secret while that is empty. You can change either in the dashboard without losing
the links. After moving to another server, the tokens can be read only with the
same key, so include `settings.json` in your backup. See
[Updating and Backups](Updating-and-Backups#back-up).

## Next

→ [Requesting Titles](Requesting-Titles)
