# Plex Discord Theater

**Watch your Plex library together, inside Discord.**

Plex Discord Theater is a Discord Activity for synchronized watch parties from
your own Plex Media Server. One person hosts, playback stays in step for
everyone in the room, and each viewer picks their own audio, subtitles and
quality.

![A synchronized Plex watch party running inside Discord](docs/screenshots/player.jpg)

**[Documentation](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki)** ·
**[Quick start](#quick-start)** ·
**[Features](#features)** ·
**[For server owners](#for-server-owners)**

Current release: **v2.4.7** · `ghcr.io/monkeygonewild/plex-discord-theater:latest`

> [!WARNING]
> **This project was built with AI.** It was developed primarily with
> AI-assisted tooling and has not had an external security review. Treat it as
> a hobby project: run it on infrastructure you control, for people you know,
> and do not expose it as a public service.

## Why you'll like it

| | |
|---|---|
| **One room, one timeline** | The host plays, pauses and seeks, and everyone stays in step, down to stopping on the same frame. No screen sharing, no countdowns. |
| **Your whole library** | Browse the same home screen, libraries, search and title pages you know from Plex. |
| **Everyone's own choices** | Each viewer picks their audio track, subtitles and quality without changing anyone else's. |
| **The original picture** | Files your viewers can play are sent as they are, 4K and HDR included. Nothing is re-encoded unless it has to be. |
| **Desktop and mobile** | Works in Discord on Windows, macOS, Linux, the web, iOS and Android. |
| **You decide who gets in** | Allow whole Discord servers, selected people in each, or everyone. |
| **Yours to run** | One Docker container beside your Plex server, set up in your browser. Your Plex token never leaves it. |

## Features

### Watch together

Launch the Activity from any voice or text channel and everyone who joins lands
in the same room. The host controls the timeline, can name co-hosts, and can
hand the room to someone else. Viewers can suggest what to watch next, ask for
a pause, or ask to take over when the host has stepped away.

- **Next Episode** is offered when the credits begin. Nothing starts by itself.
- **Skip Intro** and **Skip Credits**, from Plex's own markers.
- **Picture-in-picture** keeps the film playing while you browse.
- **Discord Rich Presence** shows what the room is watching on your profile.

![Picture-in-picture: the film playing in a floating window over a title page](docs/screenshots/pip-title.jpg)

### See who is in the scene

**Cast in this scene** shows which actors are in the current scene and who they play, and in
anime which characters and who voices them. Select one to open their page while the film
plays on. Theater recognizes them on your own server, the first time a title is played. This
is CPU intensive, so it is off until you turn it on in the dashboard. Each viewer then enables
it in the player, for that session, or the host does for everyone.
[More →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Using-the-Activity#cast-in-this-scene)

![The actors in the current scene, listed beside the picture](docs/screenshots/player-cast.jpg)

### A full Plex browser

The home screen shows the hubs Plex generates, including Continue Watching.
Search covers your library and Plex Discover, and title pages carry ratings,
cast, collections, versions and tracks. Your own **History** tab lets you
search, continue and tidy up what you have watched.

![The Plex-style home screen inside the Activity](docs/screenshots/home.jpg)

![A title page with playback details and track choices](docs/screenshots/title.jpg)

Can't decide? The optional **I'm Feeling Lucky** button starts a random title
from the libraries, collections or titles you choose.

![The I'm Feeling Lucky button in the search bar](docs/screenshots/lucky.jpg)

### Audio, subtitles and quality for each viewer

Every viewer chooses their own audio track, subtitles and quality, and those
choices carry into the next episode. A viewer on a slow connection can lower
their quality and gets a stream of their own, so nobody else's picture drops.

Subtitles are drawn by each player. Their size, position, colour and timing
can be adjusted from the player.

![The subtitle panel open in the player, beside a subtitle drawn over the film](docs/screenshots/subtitle-look.jpg)

### Built for phones too

| ![Browsing movies on a phone](docs/screenshots/phone-browse.jpg) | ![A movie detail page on a phone](docs/screenshots/phone-title.jpg) |
| :-- | :-- |
| Compact library rows. | Title pages sized for a phone. |

### Personal Plex sync

Each viewer can link their own Plex account through Plex's sign-in page. Watch
progress, watched titles and Continue Watching then stay the same here and in
Plex, whichever of the two they change, and their Universal Watchlist appears as
a tab.
[More →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Personal-Plex-Sync)

### Requests through Seerr

Connect Overseerr or Jellyseerr and a **Request** button appears on titles that
are not in your library. Movies take one click; for shows, viewers choose the
seasons.
[More →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Requesting-Titles)

![Requesting a movie from its title page](docs/screenshots/request-movie.jpg)

## How it works

```mermaid
flowchart LR
  V1["Viewer in Discord"] <--> P["Discord's proxy and cache"]
  V2["Viewer in Discord"] <--> P
  P <--> T["Plex Discord Theater<br/>your Docker container"]
  T <--> X["Your Plex Media Server"]
```

- **The Activity** is a web app that Discord loads for everyone in the channel.
  It talks only to your Theater container, through Discord's proxy.
- **Theater** keeps the room in sync, asks Plex for the library, and serves the
  video. Your Plex token stays on the server.
- **Video** is sent as it is in the file whenever the viewer's device can play
  it. Otherwise it is transcoded, by Plex or by Theater's own FFmpeg engine,
  only for the viewers who need it.
- **Delivery** is cached. Discord's proxy caches each piece of video, so part
  of a room's video often comes from Discord's cache rather than your upload.

## For server owners

### Set up and managed in your browser

The **Theater Dashboard** is a page on its own port, for you only. An
introduction asks for your Discord application and Plex server and tests both.
After that, every setting can be changed there while people watch, without a
restart.
[More →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Dashboard)

It also shows the sessions in progress, who is watching, whether each stream is
the original or a transcode and why, and how smoothly it plays for each person.

![The Theater Dashboard's Activity page: a session in progress with its figures, streams and viewers](docs/screenshots/dashboard-now-playing.png)

Every session is kept in a history you can search, filter and export, with
statistics on titles, people, servers, upload and playback quality.

![The history with its filters](docs/screenshots/dashboard-history.png)

**Visits** lists everyone who opened the Activity, even if they watched nothing. It
shows who was turned away and the message they got, and requests that did not come
through Discord. Each server shows whether the bot was added to it or is only used
there.

![The Visits page: who opened the Activity, who was turned away and why](docs/screenshots/dashboard-visits.png)

### Access control

Limit the Activity to your own Discord servers, and each server to everyone or
to selected people. Some people can be allowed everywhere, and personal chats
have a setting of their own. Whoever is in the channel can join once somebody
with access has started it. Sessions can also have a time limit.
[More →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Access-Control)

![The access settings: allowed servers, each for everyone or selected users](docs/screenshots/dashboard-access.png)

### Streaming that respects your files and your upload

- **The original first.** H.264 and HEVC files within your bitrate limit
  are sent unchanged, 4K and HDR included.
- **A stream for each device.** A viewer whose device can't play the room's
  stream, or who lowers their quality, gets a stream of their own. Everyone
  else keeps the original.
- **Optional FFmpeg engine.** Theater can make the streams itself on Intel
  Quick Sync, VAAPI or NVIDIA NVENC. It keeps HDR, draws Blu-ray and DVD
  subtitles in the player without burning them in, and makes seek previews
  for files Plex has none for.
  [More →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/FFmpeg-Engine)
- **qBittorrent upload limits.** The optional
  [plex-qbt-manager](https://github.com/MonkeyGoneWIld/plex-qbt-manager) makes
  room in qBittorrent's upload while people watch.
- **Private by design.** Plex tokens never reach a viewer's browser, and the
  Activity can accept only requests that come through Discord.

## Quick start

You need:

- A Plex Media Server
- Docker
- A Discord application with Activities enabled
- A public HTTPS address that forwards to the container's port 3725, such as a
  Cloudflare Tunnel

The [Installation guide](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Installation)
walks through each step in detail.

### 1. Create the Discord application

In the [Discord Developer Portal](https://discord.com/developers/applications),
create an application, enable **Activities**, map `/` to your public HTTPS
host, add the same address as a **Redirect** under OAuth2, and copy the
**Application ID** and **Client Secret**.
[Step by step →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Discord-Application-Setup)

### 2. Get your Plex token

Create a separate Plex account for the bot, add it to your Plex Home, and take the
token from that account. What the bot plays then stays out of your own watch history,
and Skip Intro and Skip Credits still work.
[Step by step →](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Plex-Setup)

### 3. Deploy with Docker Compose

```yaml
services:
  plex-discord-theater:
    image: ghcr.io/monkeygonewild/plex-discord-theater:latest
    container_name: plex-discord-theater
    restart: unless-stopped
    ports:
      - "3725:3725" # The Activity: what your public HTTPS address forwards to.
      - "3730:3730" # The dashboard. Keep it on your local network.
    extra_hosts:
      - "host.docker.internal:host-gateway" # Lets http://host.docker.internal:32400 reach Plex on this machine.
    environment:
      PORT: "3725"
      ADMIN_PORT: "3730"
      # STREAM_CACHE_DIR: "/cache/stream" # Keep the video being played on the SSD mounted below.
    volumes:
      - app-data:/data # Settings, databases, caches and logs. Kept across updates.
      # - /path/to/ssd/theater-stream-cache:/cache/stream # Optional: an SSD for the video being played.
      # - /mnt/media:/data/media:ro # FFmpeg engine: your library, read-only, at the path Plex has it.
    # devices: # FFmpeg engine: the GPU, for Intel Quick Sync or VAAPI. For NVIDIA, see the wiki.
    #   - /dev/dri:/dev/dri

volumes:
  app-data:
```

```bash
docker compose up -d
docker compose logs | grep Admin
```

The log shows a setup code for the dashboard.

### 4. Set it up in the dashboard

Open `http://<your server>:3730`, enter the setup code, and choose a password.
A short introduction then asks for what is needed: the Application ID and
Client Secret, your public HTTPS address, and your Plex address and token. For
Plex on the same machine, the address is `http://host.docker.internal:32400`.
The help icon beside each one explains where to find it, and each is
tested as you continue. The last step asks who can start the Activity.

![The introduction, asking for the Discord application](docs/screenshots/dashboard-setup.png)

Changes take effect as soon as they are saved. Every setting is explained in the
[Configuration Reference](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Configuration-Reference).

> **Updating from v2.4.0 or earlier?** Your compose file keeps working as it is.
> The server saves the settings it gives to the dashboard, and still answers on
> ports 3000 and 3050 while `PORT` and `ADMIN_PORT` aren't set. See
> [Updating](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Updating-and-Backups#updating-from-version-240-or-earlier).

### 5. Launch it in Discord

In a voice or text channel, open the **App Launcher** and pick your
application. **Invite to Activity** brings others into the same room.
[First Launch](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/First-Launch)
covers your first watch party.

> An unverified Discord application works in servers with fewer than 25
> members, and each viewer must be added as an App Tester. See
> [Discord Application Setup](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Discord-Application-Setup).

## Documentation

| | |
|---|---|
| **Set up** | [Requirements](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Requirements) · [HTTPS and Reverse Proxy](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/HTTPS-and-Reverse-Proxy) · [Discord Application Setup](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Discord-Application-Setup) · [Plex Setup](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Plex-Setup) · [Installation](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Installation) · [First Launch](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/First-Launch) |
| **Watch** | [Using the Activity](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Using-the-Activity) · [Roles and Permissions](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Roles-and-Permissions) · [Personal Plex Sync](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Personal-Plex-Sync) · [Requesting Titles](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Requesting-Titles) |
| **Manage** | [Dashboard](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Dashboard) · [Access Control](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Access-Control) · [Streaming and Quality](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Streaming-and-Quality) · [FFmpeg Engine](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/FFmpeg-Engine) · [Optional Integrations](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Optional-Integrations) · [qBittorrent Manager API](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/qBittorrent-Manager-API) · [Updating and Backups](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Updating-and-Backups) |
| **Help** | [Troubleshooting](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Troubleshooting) · [FAQ](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/FAQ) · [Configuration Reference](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Configuration-Reference) · [Local Development](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Local-Development) |

## Data and privacy

Your Plex token stays on the server, which proxies every Plex request and all
video. Viewers who link a Plex account sign in on Plex's own page, and their
tokens are encrypted at rest. Sessions, watch history, visits and cached artwork are
kept in SQLite on the data volume. For requests that did not come through Discord, the
visits include the IP address. Actors are recognized on your server, and no picture is
sent anywhere for it. See
[Updating and Backups](https://github.com/MonkeyGoneWIld/plex-discord-theater/wiki/Updating-and-Backups)
for what is stored and what to back up.

## License

[GPL-3.0](LICENSE)

**Cast in this scene** follows the idea of
[jellyfin-xray](https://github.com/jobinlawrance/jellyfin-xray) (GPL-3.0) by Jobin
Lawrance. It recognizes faces with YuNet (MIT) and SFace (Apache 2.0) from the
[OpenCV Zoo](https://github.com/opencv/opencv_zoo) and with
[GhostFaceNet](https://github.com/HamadYA/GhostFaceNets) (MIT) by HamadYA, heads with
[DEIMv2-Wholebody34](https://github.com/PINTO0309/PINTO_model_zoo/tree/main/472_DEIMv2-Wholebody34)
(Apache 2.0) by Katsuya Hyodo, and places with
[DINOv2](https://github.com/facebookresearch/dinov2) (Apache 2.0), by
[ONNX Runtime](https://github.com/microsoft/onnxruntime) (MIT). Babies are told apart by
weights learned from [FairFace](https://github.com/joojs/fairface) (CC BY 4.0). For anime it
uses [anime_head_detection](https://huggingface.co/deepghs/anime_head_detection) (MIT),
[CCIP](https://huggingface.co/deepghs/ccip_onnx) (OpenRAIL) and
[character_index](https://huggingface.co/datasets/deepghs/character_index) (MIT) by DeepGHS,
[anime-lists](https://github.com/Fribb/anime-lists) (ODbL) by Fribb, and the characters and
voices of [AniList](https://anilist.co).
