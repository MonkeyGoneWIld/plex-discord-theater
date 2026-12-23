# Plex Setup

**Step 4 of 6.** Here you get the tokens Theater uses to reach Plex, find the
right address for your Plex server, and check a few Plex settings that matter for
watch parties.

## 1. Get the server token

The token lets Theater browse your library and play from it. Use the token of the
account that **owns** the Plex server.

1. Open [app.plex.tv](https://app.plex.tv) and open any film or episode in your
   library.
2. Select **⋯**, then **Get Info**, then **View XML**.
3. A new page opens. At the very end of its address, copy what follows
   `X-Plex-Token=`.

Plex describes the same in
[Finding an authentication
token](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/).

> [!WARNING]
> This token gives full access to your Plex server. Keep it out of screenshots
> and public files.

## 2. Get the account token (recommended)

Search in the Activity also finds titles you don't have. Showing their details,
and [requesting them](Requesting-Titles), needs a second token, the one for your
plex.tv account. The server token isn't accepted there.

Plex Web only sends it when you open a title that is **not** in your library:

1. Sign in at [app.plex.tv](https://app.plex.tv).
2. Open the browser's developer tools (**F12**, or **Cmd+Option+I** on a Mac) and
   select **Network**.
3. Search Plex for a film you don't have, and open its page.
4. Type `provider.plex.tv` in the Network panel's filter. If nothing is listed,
   reload the page.
5. Select one of the requests. Under **Headers**, find `X-Plex-Token` and copy
   its value.

In Safari, first turn on **Settings**, **Advanced**, **Show features for web
developers**, then use **Develop**, **Show Web Inspector**.

You can skip this now and add it later under **Settings**, **Connection**.

The token stops working if you sign out of all devices, or if you change your Plex
password and choose to sign out your devices. If details or requests stop working, get a new one the same way.

## 3. Find your Plex address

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

## 4. Check these Plex settings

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

The buttons appear where Plex has found an intro or credits. Plex Pass is needed
for this.

1. Under **Settings**, **Library**, let **Generate intro video markers** and
   **Generate credits video markers** run.
2. In each library, under **Edit**, **Advanced**, turn on **Enable intro
   detection** and **Enable credits detection**.

![A library's Advanced settings, with intro and credits detection on](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/plex-library-advanced.png)

Plex does this in the background. A large library can take days.

The credits also decide when a title counts as watched: when they begin or, in a
title without a credits marker, at the server's **Video played threshold**
(**Settings**, **Library**, 90% by default).

### Preview pictures on the seek bar

The pictures shown while you drag along the seek bar are Plex's video preview
thumbnails. Turn on **Generate video preview thumbnails** under **Settings**,
**Library**. They take time to make and use disk space. The
[FFmpeg engine](FFmpeg-Engine#seek-bar-previews) makes them itself for titles
that have none.

## Next

→ Step 5: [Installation](Installation)
