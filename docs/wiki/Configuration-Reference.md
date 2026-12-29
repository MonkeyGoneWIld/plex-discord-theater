# Configuration Reference

Every setting, in the order of the dashboard, with its default. You don't have to read
this page to get started. Only the first group is required.

**Groups:** [Connection](#connection) · [Access](#access) · [Features](#features) ·
[Titles and requests](#titles-and-requests) · [Streaming](#streaming) ·
[FFmpeg engine](#ffmpeg-engine) · [Caches](#caches) · [Logs](#logs) ·
[Advanced](#advanced)

## How settings work

Open the [dashboard](Dashboard), select **Settings**, change what you like and select
**Save changes**. It takes effect at once. Nothing restarts, and people can go on
watching.

Settings are saved in `settings.json` in the data folder, with a copy beside it. If the
file is ever damaged, the copy is used. If neither can be read, the Activity stays closed
until you have checked the settings and selected **Confirm settings**.

### Settings in the compose file

Each setting also has a name for the compose file, in the **Variable** column. You don't
need it, but it works, for example to set up several servers in the same way:

- Values in the compose file are saved to the dashboard each time the server starts.
- As soon as you change a setting in the dashboard, that value is used, whatever the
  compose file says.

Variables use the unit in their name. `VIDEO_BITRATE_KBPS=20000` is 20 Mbps in the
dashboard. A switch that is on by default is turned off with `0` or `off`.

### Settings that stay in the compose file

These belong to the container. The dashboard shows them under **System**.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3725` | The Activity's port in the container |
| `ADMIN_PORT` | `3730` | The dashboard's port. `off` turns the dashboard and its history off. |
| `ADMIN_HOST` | `0.0.0.0` | The address the dashboard listens on in the container |
| `THUMB_CACHE_DIR` | `/data` | The data folder. Leave it where the volume is mounted. |
| `STREAM_CACHE_DIR` | `/data/stream-cache` | Where the video being played is kept |
| `LOG_DIR` | `/data/logs` | Where the logs are written |
| `FFMPEG_PATH`, `FFPROBE_PATH` | The ones in the image | Another FFmpeg, when you run from source |

To use another port on your server, change only the left side of the mapping, for example
`"8080:3725"`.

> [!NOTE]
> Up to version 2.4.0, the ports were 3000 and 3050. While `PORT` or `ADMIN_PORT` isn't
> set, the container also answers on the old one.

---

## Connection

| Setting | Variable | Description |
|---|---|---|
| **Discord application ID** | `DISCORD_CLIENT_ID` | Required. From the Developer Portal, **General Information**. |
| **Discord client secret** | `DISCORD_CLIENT_SECRET` | Required. From the Developer Portal, **OAuth2**. |
| **Public address** | `REDIRECT_URI` | Required. Your public address with `https://`. The same as the URL mapping and the redirect in the Developer Portal. |
| **Additional allowed addresses** | `ALLOWED_ORIGINS` | Other addresses that may call the server, separated by commas. Rarely needed. |
| **Plex address** | `PLEX_URL` | Required. Plex's address as the container reaches it. Never `localhost`. See [Plex Setup](Plex-Setup#4-find-your-plex-address). |
| **Plex token** | `PLEX_TOKEN` | Required. For your library. Use an account made for the bot, not the owner's. See [Plex Setup](Plex-Setup#1-create-a-plex-account-for-the-bot). |
| **Plex account token** | `PLEX_ACCOUNT_TOKEN` | From the same account. For titles outside your library and for Seerr. See [Plex Setup](Plex-Setup#3-get-the-plex-account-token-recommended). |

## Access

[Access Control](Access-Control) explains these with examples.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Restrict by server** | `LIMIT_SERVERS` | Off | On: the Activity can be started only in allowed servers. It is on by default if your compose file has a list of servers. |
| **Allowed servers** | `ALLOWED_GUILD_IDS` | None | The servers, each for everyone or for selected users |
| **User restrictions by server** | `SERVER_USER_IDS` | None | The users who can start it in each server that has a list. Only shown by itself while **Restrict by server** is off. |
| **Session time limit** of a server | `SERVER_SESSION_HOURS` | None | How long a session can run in a server with a list of users, each with its own, as `server:hours;server:hours` |
| **Additional access for users** | `ANY_SERVER_USER_IDS` | None | People who can start it in every server |
| **Additional access for users**, set to **Selected servers** | `USER_SERVER_IDS` | None | People who can also start it in the servers chosen for them, as `user:server,server;user:server` |
| **Session time limit for these users** | `ALLOWED_USER_SESSION_HOURS` | 72 hours | How long a session that they start can run in a server that isn't allowed. `off` for no limit. See [How long a session can run](Access-Control#how-long-a-session-can-run). |
| **Personal chat access** | `PERSONAL_CHATS` | `everyone` | `everyone`, `members`, `users` or `off`. It is `off` by default if your compose file has a list of servers. |
| **Allowed users in personal chats** | `PERSONAL_CHAT_USER_IDS` | None | People who can start it in personal chats |
| **Session time limit in personal chats** | `PERSONAL_CHAT_SESSION_HOURS` | 24 hours | How long a session can run in a personal chat with somebody who can't start it there. `off` for no limit. |
| **Host requests** | `HOST_REQUESTS` | On | Lets anyone ask an absent host for the role |
| **Require Discord proxy authentication** | `DISCORD_PROXY_AUTH` | Off | Accepts only requests signed by Discord. Turn on **Proxy Authentication** in the Developer Portal first. |
| **Discord public key** | `DISCORD_PUBLIC_KEY` | Fetched from Discord | Needed only if the server can't reach Discord |
| **Discord bot token** | `DISCORD_BOT_TOKEN` | None | Lets the server check each launch with Discord, and shows when the bot was added to each server |

In a compose file, servers and people are lists of IDs separated by commas. Users for each
server are written as the server's ID, a colon and the users, with a semicolon between
servers:

```yaml
SERVER_USER_IDS: "111111111111111111:222222222222222222,333333333333333333;444444444444444444:555555555555555555"
```

## Features

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Cast in this scene** | `CAST_IN_SCENE` | Off | The player can show which actors are in the current scene, and in anime which characters. Each viewer enables it for themselves, for one session at a time. **CPU intensive:** only turn it on if your server has resources to spare. See [Cast in this scene](Optional-Integrations#cast-in-this-scene). |
| **Scan** | `CAST_SCAN` | `video` | `video` reads the video while it is watched and is the most accurate. `previews` uses only the preview pictures from Plex, which is quicker and recognizes fewer actors. |
| **Libraries** | `CAST_LIBRARIES` | All | Only in these libraries. IDs, separated by commas. |
| **I'm Feeling Lucky button** | `LUCKY_BUTTON` | Off | A button in the search bar that starts a title at once. Only the host sees it. |
| **Titles to play** | `LUCKY_PLAYS` | `all` | `all`, `movies`, `shows`, or one of the lists below: `libraries`, `collections`, `titles` |
| **Selected libraries** | `LUCKY_LIBRARIES` | None | Any title in these libraries |
| **Selected collections** | `LUCKY_COLLECTIONS` | None | Any title in these collections. What you add to one in Plex is included. |
| **Selected titles** | `LUCKY_TITLES` | None | These films and shows. With one title, the button always starts that one. |

A show continues with the host's next episode, or begins at the first one. A film
continues where the host stopped. The button is hidden while the list in use is empty.

In a compose file, these are Plex's numbers for each title or collection, or the numbers
of the libraries.

## Titles and requests

| Setting | Variable | Description |
|---|---|---|
| **TMDB API key** | `TMDB_API_KEY` | Collections, similar titles and pages for actors. See [TMDB](Optional-Integrations#tmdb). |
| **TheTVDB API key** | `TVDB_API_KEY` | Missing episodes numbered as in Sonarr. See [TheTVDB](Optional-Integrations#thetvdb). |
| **TheTVDB PIN** | `TVDB_PIN` | Only for a subscriber key |
| **Seerr address** | `SEERR_URL` | Overseerr or Jellyseerr, for requests. See [Seerr](Optional-Integrations#seerr). |

## Streaming

These apply to streams that start after you save. See
[Streaming and Quality](Streaming-and-Quality) for how to choose them.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Direct streaming** | `DIRECT_STREAM` | On | Sends the original video where possible. Off transcodes everything. |
| **Maximum direct streaming bitrate** | `DIRECT_STREAM_MAX_KBPS` | 100 Mbps | A file with a higher average is transcoded |
| **Transcode bitrate** | `VIDEO_BITRATE_KBPS` | 20 Mbps | Average bitrate of a transcode |
| **Peak transcode bitrate** | `VIDEO_PEAK_BITRATE_KBPS` | 200 Mbps | Highest bitrate of a transcode |
| **Transcode to HEVC** | `HEVC_TRANSCODE` | On | For devices that play it. With the Plex engine, it needs Plex Pass and a GPU that encodes HEVC. |
| **Transcode to AV1** | `AV1_TRANSCODE` | On | FFmpeg engine, for devices that decode AV1 in hardware. The server's GPU has to encode AV1. |
| **Styled subtitles** | `STYLED_SUBTITLES` | On | Shows ASS subtitles with their own fonts and positions. Off shows them as plain text. |
| **Subtitle preloading** | `SUBTITLE_PREFETCH` | On | Reads up to three subtitles of a title ahead. Turn it off if your disks are slow. |
| **Direct streaming memory** | `DIRECT_STREAM_MEMORY_MB` | 6144 MB | For all streams together. The rest goes to disk. |
| **Transcoding memory** | `TRANSCODE_CACHE_MB` | 2048 MB | For all streams together |

### Memory and disk for video

The video being played is kept, so that going back plays at once. With the defaults, that
can be 8 GB of memory. On a smaller server, lower both memory settings, for example to
1024 and 512 MB.

What doesn't fit in memory goes to `STREAM_CACHE_DIR`: about 11 GB an hour for a 25 Mbps
film, and 36 GB for an 80 Mbps one. It is deleted when the stream ends, and the folder is
emptied at every start. To use an SSD for it:

```yaml
    volumes:
      - app-data:/data
      - /path/to/ssd/theater-stream-cache:/cache/stream
    environment:
      STREAM_CACHE_DIR: "/cache/stream"
```

Give it a folder of its own. Everything in it is deleted.

## FFmpeg engine

See [FFmpeg Engine](FFmpeg-Engine) for setting it up.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Playback engine** | `PLAYBACK_ENGINE` | `plex` | `plex` or `ffmpeg` |
| **Library paths** | `MEDIA_PATH_MAP` | As in Plex | Pairs of the path in Plex and here. As a variable: `path in Plex=>path here`, separated by commas. |
| **Hardware encoding** | `FFMPEG_HWACCEL` | `auto` | `auto`, `qsv`, `vaapi`, `nvenc` or `none`. `auto` tries Intel Quick Sync, then VAAPI. For NVIDIA, choose `nvenc`. |
| **GPU device** | `FFMPEG_HWACCEL_DEVICE` | `/dev/dri/renderD128` | For a server with several GPUs. A number for NVENC. |
| **GPU decoding** | `FFMPEG_HW_DECODE` | On | Off decodes on the processor, for a GPU that fails on some files |
| **Maximum concurrent transcodes** | `FFMPEG_MAX_ENCODES` | 6 on a GPU, 2 without | Beyond it, Plex makes the stream |
| **Encoder preset** | `FFMPEG_PRESET` | Automatic | `ultrafast` to `veryslow`. Slower looks better and needs more power. |
| **Stream preparation** | `FFMPEG_LOOKAHEAD` | The whole title | How many seconds to make ahead |
| **Audio conversion** | `FFMPEG_AUDIO_CHANNELS` | `6` | `6` for 5.1, `2` for stereo |
| **HDR in transcoded streams** | `FFMPEG_HDR_REENCODE` | `keep` | `keep`, or `tonemap` for SDR |
| **HDR on SDR displays** | `FFMPEG_HDR_ON_SDR` | `browser` | Converted by the player, or by the `server` |
| **HDR brightness on SDR displays** | `FFMPEG_HDR_ON_SDR_NITS` | 200 nits | 200 is the brightest. Higher values, up to 1000, give a darker picture. |
| **Tone mapping** | `FFMPEG_TONEMAP` | `mobius` | `mobius`, `reinhard`, `hable`, `bt2390`, `linear`, `gamma` or `clip` |
| **Direct subtitle extraction** | `FFMPEG_SUBTITLES` | On | Off: Plex reads text subtitles |
| **Render image subtitles in the player** | `FFMPEG_PGS` | On | Off: they are burned in |
| **Image subtitle storage** | `FFMPEG_PGS_MAX_GB` | 2 GB | |
| **Generate seek bar previews** | `FFMPEG_PREVIEWS` | On | For titles that have none in Plex |
| **Preview storage** | `FFMPEG_PREVIEWS_MAX_GB` | 20 GB | |
| **Segment memory** | `FFMPEG_SEGMENT_MEMORY_MB` | 512 MB | Memory for the video being sent now |
| **Report streams to Plex** | `FFMPEG_REPORT_TO_PLEX` | On | Shows them in Plex, Tautulli and Tracearr |
| **Fall back to Plex** | `FFMPEG_FALLBACK_TO_PLEX` | On | Off is for testing only |

## Caches

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Artwork cache size** | `THUMB_CACHE_MAX_SIZE` | 10 GB (`10G`) | The oldest images go first |
| **Artwork retention** | `THUMB_CACHE_TTL_MS` | 90 days | After that, images are fetched from Plex again |
| **Preload title pages** | `WARM_CACHE` | On | Prepares title pages in the background, so that they open at once |
| **Titles to preload** | `WARM_CACHE_MAX_ITEMS` | 600 | The newest first, or `all` |
| **Preload artwork** | `WARM_CACHE_ARTWORK` | On | |
| **Preload seasons and episodes** | `WARM_CACHE_EPISODES` | On | |
| **Refresh interval** | `WARM_CACHE_INTERVAL_MIN` | 4 hours (`240`) | How often it looks for changes |
| **Delay between requests** | `WARM_CACHE_DELAY_MS` | 250 ms | Longer is lighter on Plex |

Preloading asks Plex for one thing at a time and stops while a room is playing. The first
pass over a large library can take hours. On a small server, turning it off is reasonable.

## Logs

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Write log files** | `LOG_TO_FILE` | On | Needed for the dashboard's **Logs** page |
| **Log retention** | `LOG_RETENTION_DAYS` | 7 days | Older files are deleted |
| **Maximum log file size** | `LOG_MAX_FILE_MB` | 64 MB | A larger log goes on in a new file |
| **Detailed logging** | `DEBUG` | Off | About five times as much. Only while you look into a problem. |

All log files together are limited to 20 times the maximum size, and to at least 1.25 GB.
Beyond that, the oldest are deleted before their time.

## Advanced

| Setting | Variable | Description |
|---|---|---|
| **qBittorrent manager key** | `QBT_MANAGER_API_KEY` | For [plex-qbt-manager](qBittorrent-Manager-API) |
| **Maintenance password** | `ADMIN_SECRET` | For a command that stops every stream in Plex: `DELETE /api/plex/hls/sessions` with an `X-Admin-Secret` header. Without this password, the command works only from inside the container. In both cases, the request also needs the session token of somebody signed in to the Activity. This isn't the dashboard's password. |
| **Account link key** | `PLEX_LINK_SECRET` | Encrypts linked Plex accounts. While it is empty, the Discord client secret is used. |

## What people notice when you change a setting

| Change | While they watch |
|---|---|
| Streaming, FFmpeg engine, caches, logs, keys | Nothing. It applies from the next title. |
| The address or token of the same Plex server | Nothing |
| Another Plex server | Playback stops, and everybody is back in the library with a message |
| The Discord application, its secret or public key | Nothing until they open the Activity again |
| Requiring proxy authentication | Nothing until they open the Activity again |
| Taking a server or a person off a list | Sessions that aren't allowed any more end, with the reason |
| Turning host requests off | A request that is running ends |

## Next

→ [Local Development](Local-Development)
