# Troubleshooting

Find the section for where the problem appears. Two commands answer most
questions:

```bash
docker compose ps
docker compose logs | grep '\[Config\]'
```

The first shows whether the container is running and healthy. The second shows
the startup summary: which features are on, and why any are off.

| Section | Covers |
|---|---|
| [Setup and startup](#setup-and-startup) | The container, its health check and Plex connection |
| [Discord](#discord) | The App Launcher, blank pages, presence |
| [Library and title pages](#library-and-title-pages) | Empty library, missing descriptions, ratings, requests |
| [Playback](#playback) | Titles that don't play, buffering, direct play and transcodes, subtitles |
| [Rooms and connection](#rooms-and-connection) | Reconnecting, expired sessions, sync |
| [FFmpeg engine](#ffmpeg-engine) | The GPU, library paths, previews, Plex's dashboard |
| [Dashboard](#dashboard) | Signing in, and reaching the page |
| [Logs](#logs) | Collecting logs, and reporting a problem |

## Setup and startup

### The container does not start

Read its last log lines:

```bash
docker compose logs --tail 50
```

| The log or Docker says | Fix |
|---|---|
| Port 3725 (or 3730) is already allocated | Another program uses that port. Change the left side of the port mapping, for example `8080:3725`, and point your proxy or tunnel at the new port. |
| A build error in `better-sqlite3` (building from source) | Give Docker more memory, and build again. |

### The container is unhealthy or keeps restarting

The health check asks the server whether it can reach Plex. `unhealthy` almost
always means the Plex address is wrong from inside the container, or hasn't
been entered yet. In the dashboard, under **Settings → Connection**, select
**Test** beside **Plex server token**. The result says whether Plex answered,
and why not if it didn't.

Inside a container, `localhost` is the container itself, not your server. See
[Choose the Plex address](Plex-Setup#choose-the-plex-address).

A container that keeps restarting is stopping at startup: see
[The container does not start](#the-container-does-not-start).

## Discord

### The Activity does not appear in the App Launcher

Check these in order, in the
[Discord Developer Portal](https://discord.com/developers/applications):

1. **Activities are enabled** under **Activities → Settings**. See
   [Enable Activities](Discord-Application-Setup#3-enable-activities).
2. **The URL mapping is set**, from `/` to your address. See
   [Map the URL](Discord-Application-Setup#4-map-the-url).
3. **You are on the team or an app tester.** While the application is
   unverified, only they can launch it, and a tester has to accept the
   invitation first. See
   [Add your viewers as app testers](Discord-Application-Setup#6-add-your-viewers-as-app-testers).
4. **The server has fewer than 25 members.** An unverified application can't
   be launched in larger servers. See
   [Limits of an unverified application](Discord-Application-Setup#limits-of-an-unverified-application).

### The Activity says it is not available here

| Message | Cause |
|---|---|
| **Setup required** | The required settings haven't been entered yet. Open the [dashboard](Dashboard#open-it-the-first-time) and fill in **Settings → Connection**. |
| **Server not authorized** | **Restrict by server** is on, and this Discord server isn't under **Allowed servers**. If somebody has access to every server, the message says that others can join once they have started it. |
| **Access required** | In a server: it is set to **Selected users**, and this person isn't on its list. In a personal chat: **Personal chat access** is limited to certain people, and this person isn't one of them. The message says which, and whether anybody is authorized yet. |
| **Not available in personal chats** | **Personal chat access** is set to **No one**. |
| **Session ended** | Everyone had left for more than 10 minutes, and this person can't start it again. Someone with access can. |
| **Access ended** | Access was withdrawn while it was in use: the server is no longer allowed, the person who started it was taken off a list, or a restriction was added. The message says which. |
| **Session timed out** | Someone with access to every server started it in a server that isn't allowed, and the time limit has passed. They can start it again at once. |
| **Membership not confirmed** | Discord didn't confirm which servers this person is in, or that they are where the Activity was opened. Close the Activity and open it again. |
| **Discord required** | **Require Discord proxy authentication** is on, and the page was opened outside Discord, or **Proxy Authentication** is off in the Developer Portal |

Who can start it where is explained under
[Access](Configuration-Reference#access).

### Failed to connect

**Failed to connect:** followed by an error means the Activity couldn't sign
in with Discord.

| Error | Cause |
|---|---|
| Any other error, when the address was opened in a web browser | The Activity only works when it is launched from Discord |

### The Activity shows a blank page

**Public address** in the dashboard and the URL mapping in the Developer Portal
must be the same host.

To see the error, open Discord in a web browser, launch the Activity, and open
the browser's developer tools (`F12`). Look for errors that mention CORS or
Content Security Policy.

### It worked before and has stopped working

If you use a Cloudflare quick tunnel, its address changes every time it
starts. Update the URL mapping and **Public address** in the dashboard, or use a
[named tunnel](HTTPS-and-Reverse-Proxy#named-tunnel), whose address stays the
same.

### Discord profiles show no artwork or progress

| What you see | Cause |
|---|---|
| No artwork | Discord fetches the poster from your public address, at `/api/presence/artwork/…`, through its own image proxy. That path must be reachable without signing in: exempt it from Cloudflare Access or a password prompt in front of the site. The link serves only that one poster, and expires within 24 hours. |
| No progress bar | Discord shows one only while the room is playing and the title's length is known. Pausing removes it, and resuming brings it back. |
| A watching status without the title | That viewer turned off **Show media details on Discord** in **People**. The setting is saved on their device. |
| Nothing from the Activity | That viewer didn't allow the Activity to set their status, or Discord refused it. The server log has `authorize without presence scope` or `presence delivery stopped`. Playback is unaffected. |

Discord decides how each card is laid out; the Activity can't change it.

## Library and title pages

### The library is empty

1. In the dashboard, under **Settings → Connection**, select **Test** beside
   **Plex server token**.
2. Check that it is the server owner's token. See
   [Get the server token](Plex-Setup#get-the-server-token).

### Discover pages have no description

Pages for titles that aren't in your library come from Plex Discover, which
refuses the server token. Enter the Plex account token; see
[Get the account token](Plex-Setup#get-the-account-token). Without it, the
startup summary says `online search detail may 401`.

### Other missing information

| Missing | Fix |
|---|---|
| Ratings | Ratings come from Plex's metadata. For titles not in your library, set the Plex account token. Not every title has every rating. |
| Titles you don't have in **Also in this collection** | Set the TMDB API key. See [TMDB](Optional-Integrations#tmdb). |
| The **More Like This** row | Set the TMDB API key |
| Sonarr's numbering for missing episodes | Set the TheTVDB API key. See [TVDB](Optional-Integrations#tvdb). |
| The **Request** button | Set the Seerr address. See [Requesting Titles](Requesting-Titles#when-requests-do-not-work). |

## Playback

### A title does not play

1. **Look at the message in the player.** [Messages you may
   see](Using-the-Activity#messages-you-may-see) explains each one.
2. **Try the title in Plex.** Play it in Plex Web at a lower quality, which
   makes Plex transcode it. If Plex can't play it, the Activity can't either
   with the Plex engine.
3. **Check the server's load.** A CPU at 100% during a transcode means the
   hardware can't keep up. See [Requirements](Requirements#server-hardware).
4. **Read the log** from around that time. The players' own log lines are in
   the same file:

   ```bash
   docker compose logs --since 10m | grep -iE "error|warn"
   ```

5. With the FFmpeg engine, see [FFmpeg engine](#ffmpeg-engine).

### Playback stutters or buffers often

Usually the cause is bandwidth: the viewer's download, or your upload. A
stream needs the file's own bitrate when its video is sent unchanged, or up to
the transcode bitrate for a transcode. In **Stats for nerds** (press `I`), the
**Connection** row turns amber, then red, as a viewer's connection falls
behind. The [Dashboard](Dashboard) shows each viewer's buffering, and how much
of the room's data your server is sending.

![Stats for nerds, with the buffer and connection graphs](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/stats.png)

- **One viewer struggles:** they choose a lower **Quality**, which gives them a
  stream of their own. After repeated buffering the player suggests one.
- **Everyone struggles:** your upload is the limit. Lower the bitrate limits
  as described in
  [Choosing your bitrate limits](Streaming-and-Quality#choosing-your-bitrate-limits).

### 10-bit titles stutter on one device

Some devices decode 10-bit video too slowly. When the player is certain that
this is why frames are missing, it asks whether to switch to a transcoded
stream. Nothing changes unless the viewer selects **Switch**, and after **Not
now** it doesn't ask again for a week. The choice can be changed at any time
under **Settings → 10-bit video** on the Activity's home page. See
[10-bit video](Streaming-and-Quality#10-bit-video).

### The loading screen never goes away, though the video has loaded

The video has downloaded (**Stats for nerds** shows a full buffer), but the
device's video decoder has stopped giving pictures. Once it stops, nothing
plays in that Discord until Discord restarts, even films that played before.
After 10 seconds the player moves the viewer off AV1 or HEVC. If the picture
is still stuck, it shows **The picture has stopped on this device**. Quit
Discord fully (right-click its icon by the clock, then **Quit Discord**) and
open it again. Closing and reopening the Activity isn't enough.

### A stream is transcoded when it could be sent unchanged

The **Playback** row in **Stats for nerds** says why. Every reason is listed in
[When video is transcoded](Streaming-and-Quality#when-video-is-transcoded).

![Stats for nerds on a transcoded stream, with the reason under Playback](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/stats-reencoded.png)

Two reasons are easy to miss:

- **Plex treats the server as remote**, and applies your remote streaming
  limits. Plex's log shows `(WAN)` beside the server's requests. See
  [LAN Networks](Plex-Setup#lan-networks).
- **The device can't play HEVC.** Discord in Firefox can't, so that viewer
  receives H.264 of their own. The Discord app can.
- **The file is 10-bit H.264.** Discord's player doesn't play it, so it is
  always transcoded.

### Buffering when the host changes

A change of host doesn't restart anybody's stream: someone else on the same
stream takes it over. A player that had little buffered may pause briefly.
If a player stays stuck, it notices and restarts its loading by itself. If
it keeps happening, report it with the logs.

### Coming back from a pop-out takes several seconds

Discord reloads the Activity when it is popped out or back in. The player
normally resumes within a second or two, from what it had already downloaded.
It takes longer:

- In Discord in Firefox, which doesn't let the Activity keep anything
- The first time the Activity opens on a device
- When the stream started just before, and nothing had been downloaded yet

The rest of the room keeps playing meanwhile. See
[Pop-out windows](Using-the-Activity#pop-out-windows).

### The server uses more memory while a film plays

This is expected, up to a limit. Recent parts of each stream are kept in
memory so that skipping back plays at once: up to 6 GB for video sent
unchanged and 2 GB for transcodes, for all streams together. On a small server,
lower both under **Settings → Streaming**; see
[Memory and disk for video](Configuration-Reference#memory-and-disk-for-video).

### An episode ends before its timeline does

In some files the picture stops shortly before the length Plex reports,
usually by about a minute, during the end credits. When the player reaches the
end of the picture, it shortens the timeline to match and ends the episode
there, offering the next one. Only a better copy of the file restores the
missing seconds.

### No Skip Intro, Skip Credits or seek-bar previews

Plex hasn't created the data yet. See
[Intro and credits markers](Plex-Setup#intro-and-credits-markers) and
[Preview thumbnails](Plex-Setup#preview-thumbnails). With the FFmpeg engine,
see also [No seek-bar previews](#no-seek-bar-previews).

### Seek-bar previews fill in slowly on a very long film

This is expected. A few preview pictures load at once, so the seek bar shows
pictures straight away; the rest load while the video plays, and pause when
the video's buffer runs low. Until they arrive, a preview may show a nearby
frame.

### Subtitles are out of sync

Open the subtitle button in the player bar. **Earlier** and **later** move the
subtitles by 50 ms at a time, and the reset button restores their timing.

![Subtitle timing](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/subtitle-timing.png)

## Rooms and connection

### Stuck on Reconnecting

**Reconnecting to the watch party…** means the connection to the room dropped.
The video keeps playing while it reconnects.

If it never reconnects, your reverse proxy probably doesn't pass WebSocket
connections. It must for `/ws`. See
[HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy#nginx).

### Session expired

**Session expired — close and reopen the activity to continue** means your
sign-in is older than 24 hours. Close the Activity and open it again. A server
restart doesn't cause this: sign-ins are stored.

### Unknown instance

The server no longer has this Activity window's registration. This happens
when a new Activity was started in the same channel, or when the window went
unused for 24 hours. Close the Activity and open it again.

### People see different positions

Small differences correct themselves. A large one usually means one viewer's
connection can't keep up: see
[Playback stutters or buffers often](#playback-stutters-or-buffers-often).

## FFmpeg engine

The startup summary says what the [FFmpeg engine](FFmpeg-Engine) found:

```bash
docker compose logs | grep 'playback engine'
```

### Every stream is still made by Plex

| The startup line or player says | Cause |
|---|---|
| `playback engine: Plex` | **Playback engine** isn't set to FFmpeg under **Settings → FFmpeg engine** |
| `ffmpeg wanted (PLAYBACK_ENGINE=ffmpeg) but not found` | The image has no ffmpeg at `FFMPEG_PATH`. Pull the current image, and remove `FFMPEG_PATH`. |
| **Stats for nerds** shows **Engine: Plex (ffmpeg fallback)** for one stream | The engine left that stream to Plex. The log has an `[FFmpeg] … left to Plex` line with the reason; see [When a stream goes to Plex](FFmpeg-Engine#when-a-stream-goes-to-plex). |

### Transcodes run on the CPU

The startup line says `re-encodes on CPU (…)`, with the reason in brackets:

| Reason | Fix |
|---|---|
| `no /dev/dri/renderD128; /dev/dri has: …` | The GPU isn't mapped into the container. Add `/dev/dri:/dev/dri` under `devices:`. If Docker runs in a Proxmox LXC or a virtual machine, pass the GPU through to it first. The server looks for the GPU again before each transcode, so no restart is needed. |
| `Intel QSV didn't encode: …`, `VAAPI didn't encode: …` or `NVENC didn't encode: …` | The GPU is there, but a test encode failed. Run the GPU check below, which tests each step separately. |
| An NVIDIA GPU that isn't found | Install the NVIDIA Container Toolkit on the host, and start the container with `runtime: nvidia` and `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`. See [Set it up](FFmpeg-Engine#1-mount-the-library-and-the-gpu). |

```bash
docker exec -it plex-discord-theater node scripts/diagnose-ffmpeg.mjs gpu
```

### Some files fail to transcode on the GPU

A GPU's decoder can fail on files its encoder handles. Turn
**GPU decoding** off under **Settings → FFmpeg engine** to decode on the CPU
and keep encoding on the GPU.

### The stream cache disk fills up

The engine writes each stream to `STREAM_CACHE_DIR` as it makes it, and
deletes it when the stream ends. Give that folder room for the streams that
play at once, or set **Stream preparation** under **Settings → FFmpeg engine** to
keep each stream only a few minutes ahead of its room.

### No seek-bar previews

Plex's previews are used when Plex has them. For other files, the engine makes
previews the first time the title is opened, which takes a minute or two for a
film. The log has a `[Preview] previews made by ffmpeg` line when they are
ready. None are made when the file can't be read from the library mount, or
with **Generate seek bar previews** off.

### intel_gpu_top shows nothing during a transcode

`intel_gpu_top` can show the GPU idle while it encodes. Read the `gpu=` field
on the transcode's `[FFmpeg] run stopped` line instead, which comes from the
kernel's record of the process's GPU time: for example
`gpu=video 34%, render 12% over 95.2 s (…)`, or
`gpu=none: ffmpeg had no GPU open, so the CPU did the work`.

### Seeks are slow, or the log says source=plex

The engine couldn't read the file from the library mount, and read it from
Plex over the network instead. The `[Config] library on the mount:` line at
startup says which libraries it can read. Mount the library, or correct
[**Library paths**](FFmpeg-Engine#2-map-the-library-paths). To check every
library:

```bash
docker exec -it plex-discord-theater node scripts/diagnose-ffmpeg.mjs paths
```

### The stream is not in the Plex dashboard or Tautulli

Streams are reported to Plex unless **Report streams to Plex** is off. They appear
under the account of the Plex server token, as the player **Plex Discord Theater**, and
Plex lists them as Direct Play. Plex can't stop them: stop them from the
Activity. See
[Plex dashboard, Tautulli and Tracearr](FFmpeg-Engine#plex-dashboard-tautulli-and-tracearr).

## Dashboard

### The dashboard refuses the password

After 10 wrong attempts from one address, sign-in is refused for 15 minutes.
If you have forgotten the password, choose a new one with a recovery code: see
[Forgotten password](Dashboard#forgotten-password).

### I can't find the setup code

It is in the container's log, on a line that starts with `[Admin]`:

```bash
docker compose logs plex-discord-theater | grep Admin
```

A code is written each time the server starts without a password. If the log
no longer has it, restart the container.

### The dashboard does not open

- Its port must be published in the compose file. The dashboard listens on
  3730 inside the container: `"3730:3730"` publishes it on the same port of
  the server.
- With `ADMIN_PORT=off` it is turned off, and the log says `dashboard off`.
- Open it with `http://`, not `https://`, at the port on the left of the
  mapping.

### A value in the compose file has no effect

Once a setting has been changed in the dashboard, the dashboard's value is
used. Change it there. See
[Settings in the compose file](Configuration-Reference#settings-in-the-compose-file).

### Posters or running times are missing

They come from Plex. A title that has since been removed from Plex shows a
plain tile and no running time.

## Logs

The server writes its logs to `/data/logs`, with Plex and session tokens
removed. Events from the players are written to the same files, so a problem
can be traced after the container's own output has rolled over.

```bash
docker cp plex-discord-theater:/data/logs ./logs
```

For a playback problem, set `DEBUG=1`, reproduce the problem, and then remove
the setting again. It logs about five times as much.

### Report a problem

Open an issue on
[GitHub](https://github.com/MonkeyGoneWIld/plex-discord-theater/issues) with:

- What you expected, and what happened instead
- The relevant log lines, and the `[Config]` lines from startup
- Where you watched: the Discord app, Discord in which browser, or a phone

Remove anything that looks like a token or key before posting, even though the
logs remove the ones the server knows about.
