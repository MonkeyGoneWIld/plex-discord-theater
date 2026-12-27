# Plex Setup

**Step 4 of 6.** Here you make a Plex account for the bot, get the two tokens
Theater uses to reach Plex, find the right address for your Plex server, and check a
few Plex settings that matter for watch parties.

## 1. Create a Plex account for the bot

Give Theater a Plex account of its own, and don't use the account that owns the
server:

- **Your watch history stays yours.** Plex records everything the bot plays under the
  account its token belongs to. With your own account, every watch party would end up
  in your history, your Continue Watching and your recommendations.
- **Skip Intro and Skip Credits still work.** Plex gives them to accounts with Plex Pass
  and to the members of that account's Plex Home. An account that you only share your
  libraries with doesn't get them, so add the bot's account to your Plex Home.

How to set it up:

1. In a private browser window, create a new account at
   [plex.tv](https://www.plex.tv/sign-up/). It needs an email address of its own. Give it a
   name you will recognize, such as `Theater Bot`.
2. In your normal window, signed in as the owner, open Plex's **Settings** and select
   **Plex Home**. Create the Home if you don't have one yet.
3. Select **Invite Plex User** and enter the bot's username or email address. It has to be
   a full Plex account, not a managed user: a managed user can't sign in, so you
   couldn't copy a token for it.
4. Share every library with it that should be available in Discord. You can change this
   later under **Settings**, **Manage Library Access**. Theater shows only what this account can
   see.
5. In the private window, accept the invitation. It is in the account's email and in its
   own **Plex Home** settings.
6. Still in the private window, check that your libraries appear at
   [app.plex.tv](https://app.plex.tv).

Inviting an account to a Plex Home needs Plex Pass on your own account. Without Plex
Pass, share your libraries with the bot's account in the usual way. Everything works
except Skip Intro and Skip Credits, which need Plex Pass anyway.

### What is different with a separate account

A few things in Plex are for the owner of the server only. Theater works without them:

| | With the bot's own account |
|---|---|
| Rows on the home page | Plex uses the rows chosen for **Friends' Home**, not **Home**. Open a library's **Manage Recommendations** and tick both. |
| When a title counts as watched | At its credits or, without a credits marker, at 90%. A different **Video played threshold** on your server isn't used. |
| Plex's **Now Playing**, with the Plex engine | A stream that has ended can stay in the list for a few minutes |
| Requests through Overseerr or Jellyseerr | They are made by the bot's account, which has to be able to sign in there. See [Seerr](Optional-Integrations#seerr). |

## 2. Get the Plex token

The Plex token lets Theater browse your library and play from it. Take it from the
bot's account:

1. In the private window, signed in to [app.plex.tv](https://app.plex.tv) with the bot's
   account, open the browser's developer tools (**F12**, or **Cmd+Option+I** on a Mac)
   and select **Network**.
2. Type `plex.direct` in the Network panel's filter.
3. Open any film or episode in your library. If nothing is listed, reload the page.
4. Select one of the requests. Under **Headers**, find `X-Plex-Token` and copy its
   value. In requests for pictures it isn't there, but at the end of the address, after
   `X-Plex-Token=`.

The dashboard shows the same steps beside the field, during the introduction and
later under **Settings**, **Connection**:

![The introduction's Plex step, with the steps for the Plex token](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-setup-plex.png)

If nothing is ever listed, your server has a custom address. Type that address in the
filter, or `32400`.

In Safari, first turn on **Settings**, **Advanced**, **Show features for web
developers**, then use **Develop**, **Show Web Inspector**.

> [!NOTE]
> Plex's own guide uses **Get Info** and **View XML**. Plex shows **View XML** only to the
> owner of the server, so with the bot's account it isn't there.

> [!WARNING]
> Whoever has this token can use your Plex server as that account. Keep it out of
> screenshots and public files.

## 3. Get the Plex account token (recommended)

Search in the Activity also finds titles you don't have. Showing their details, and
[requesting them](Requesting-Titles), needs a second token, the one that signs the
account in to Plex's online service. The Plex token isn't accepted there.

Plex only sends it when you open a title that is **not** in your library. Use the same
account and the same window as before:

1. With **Network** still open, type `provider.plex.tv` in the filter.
2. Search Plex for a film you don't have, and open its page. If nothing is listed, reload
   the page.
3. Select one of the requests. Under **Headers**, find `X-Plex-Token` and copy its value.

You can skip this now and add it later under **Settings**, **Connection**.

### When the tokens stop working

Both tokens end if you sign the bot's account out of all devices, or change its password
and choose to sign out its devices. Close the private window when you are done, but don't
select **Sign out** in it. If Theater can no longer reach your library, or details and requests stop
working, get new tokens the same way.

### Moving from the owner's account

If Theater already runs with your own tokens, create the account as above and enter its
two tokens under **Settings**, **Connection**. The change takes effect when you save. Nothing else
has to be set up again. What was played until then stays in your history, where you can
remove it.

## 4. Find your Plex address

This is the address at which **the container** reaches Plex. It is often not the
one you use in your browser.

| Where Plex runs | Plex address |
|---|---|
| On the same machine as Theater, in Docker or not | `http://host.docker.internal:32400` |
| On another machine in your network | `http://<its local address>:32400`, for example `http://192.168.1.20:32400` |
| In Docker, on a network it shares with Theater | `http://<the container's name>:32400`, for example `http://plex:32400` |

> [!IMPORTANT]
> Don't use `http://localhost:32400`. Inside a container, `localhost` means the
> container itself.

You can test the address in the dashboard when you enter it.

## 5. Check these Plex settings

### Let Plex treat Theater as local

Plex may take Theater for a remote player and apply your remote streaming limits
to it. To prevent that, open **Settings**, **Network** in Plex and add the network
Theater connects from to **LAN Networks**: your home network, such as
`192.168.1.0/24`, and Docker's network, such as `172.16.0.0/12`.

![Settings, Network, LAN Networks](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/plex-lan.png)

If this is missing, titles are transcoded for no visible reason, and Plex's log
shows `(WAN)` beside the requests.

### Transcoder

This matters most with the Plex engine. The [FFmpeg engine](FFmpeg-Engine) uses
Plex's transcoder only for streams it can't make itself. Open **Settings**,
**Transcoder**:

- **Use hardware acceleration when available:** turn it on if you have Plex Pass
  and a supported GPU.
- **Enable HEVC video encoding:** turn it on for a better picture at the same
  bitrate. It needs Plex Pass and a GPU that encodes HEVC. Without it, transcodes
  are H.264.

![Settings, Transcoder, with hardware acceleration and HEVC encoding on](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/plex-transcoder.png)

### Skip Intro and Skip Credits

The buttons appear where Plex has found an intro or credits. This needs Plex Pass on
the account that owns the server, and the bot's account in that account's
[Plex Home](#1-create-a-plex-account-for-the-bot).

1. Under **Settings**, **Library**, let **Generate intro video markers** and
   **Generate credits video markers** run.
2. In each library, under **Edit**, **Advanced**, turn on **Enable intro
   detection** and **Enable credits detection**.

![A library's Advanced settings, with intro and credits detection on](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/plex-library-advanced.png)

Plex does this in the background. A large library can take days.

The credits also decide when a title counts as watched: when they begin or, in a
title without a credits marker, at 90%. With the owner's own token, the server's
**Video played threshold** (**Settings**, **Library**) is used instead of the 90%.

### Preview pictures on the seek bar

The pictures shown while you drag along the seek bar are Plex's video preview
thumbnails. Turn on **Generate video preview thumbnails** under **Settings**,
**Library**. They take time to make and use disk space. The
[FFmpeg engine](FFmpeg-Engine#seek-bar-previews) makes them itself for titles
that have none.

[Cast in this scene](Optional-Integrations#cast-in-this-scene) uses the same pictures
for a first impression, before it has read the video.

## Next

→ Step 5: [Installation](Installation)
