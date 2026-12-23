# Configuration Reference

Every setting, grouped as it is in the dashboard, with its default. Seven
settings under **Connection** decide whether the Activity works at all, and
five of them are required. Everything else has a working default or turns an
optional feature on.

## How to change a setting

Open the [Dashboard](Dashboard) and select **Settings**. The help icon
beside a setting explains what it does and where to find its value, and **Show
descriptions** opens every explanation at once. The connections have a **Test**
button. **Save changes** puts them into effect at
once: nothing restarts, and rooms that are open carry on. See
[Changing settings while people watch](#changing-settings-while-people-watch).

Settings are saved in `settings.json` in the data folder. The Settings page
shows every value in full, API keys and tokens included, to whoever is signed
in to the dashboard.

A copy is kept beside it, in `settings.copy.json`, and is used if the file is
damaged, by a power cut for example. If neither can be read, the Activity stays
closed rather than open to everyone: the dashboard says so, and it opens again
once you have checked the settings and selected **Confirm settings**.

### Settings in the compose file

Every setting also has the name in the **Variable** column below, and can be
given to the container under `environment:` or in `.env`. It isn't needed, but
it still works, so a server set up with an earlier version carries on:

- A value given to the container is saved to the dashboard's settings each
  time the server starts. After that, its line can be removed.
- Once you change a setting in the dashboard, the dashboard's value is used,
  whatever the compose file says.

Variables use the units in their name (`VIDEO_BITRATE_KBPS=20000` is 20 Mbps
in the dashboard). A switch that is on by default turns off with `0` or `off`.

### Settings that stay in the compose file

These describe the container itself, so the dashboard only shows them:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3725` | The port the Activity listens on inside the container |
| `ADMIN_PORT` | `3730` | The dashboard's port. It can't be `PORT`. `off` runs the server without a dashboard, and without its history. |
| `ADMIN_HOST` | `0.0.0.0` | The address the dashboard listens on inside the container |
| `THUMB_CACHE_DIR` | `/data` | The data folder: settings, databases, caches, logs and the stream cache. Keep it at the volume's mount point. |
| `STREAM_CACHE_DIR` | `/data/stream-cache` | Where the video being played is written. See [Memory and disk for video](#memory-and-disk-for-video). |
| `LOG_DIR` | `/data/logs` | Where log files are written |
| `FFMPEG_PATH`, `FFPROBE_PATH` | The image's own | Another FFmpeg, when running from source |

To use other ports on the host, change the left side of the `ports:` mapping,
for example `"8080:3725"`.

> [!NOTE]
> The default ports were 3000 and 3050 up to v2.4. While `PORT` or
> `ADMIN_PORT` isn't set, the container also answers on the old one, so a
> compose file that maps `3000:3000` and `3050:3050` keeps working.

---

## Connection

| Setting | Variable | Description |
|---|---|---|
| **Discord application ID** | `DISCORD_CLIENT_ID` | Required. The Application ID from the Discord Developer Portal. Not secret: it is sent to every viewer's browser. |
| **Discord client secret** | `DISCORD_CLIENT_SECRET` | Required. The Client Secret from **OAuth2** in the Developer Portal. |
| **Public address** | `REDIRECT_URI` | Required. Your public HTTPS address, for example `https://watch.example.com`. It must match the URL mapping in the Developer Portal. |
| **Additional allowed addresses** | `ALLOWED_ORIGINS` | Addresses allowed to call the server besides the public address. Most servers leave it empty. Separate several with commas. |
| **Plex address** | `PLEX_URL` | Required. Plex's address as the container reaches it, for example `http://host.docker.internal:32400` for Plex on the same machine. Never `localhost`. See [Plex Setup](Plex-Setup#choose-the-plex-address). |
| **Plex server token** | `PLEX_TOKEN` | Required. The Plex server owner's token. See [Plex Setup](Plex-Setup#get-the-server-token). |
| **Plex account token** | `PLEX_ACCOUNT_TOKEN` | The owner's plex.tv token, for pages of titles outside your library (Plex Discover) and for Seerr. The server token doesn't work for either. See [Plex Setup](Plex-Setup#get-the-account-token). |

Until the required ones are filled in, anyone who opens the Activity is told
that it has not been set up yet.

## Access

Who can start the Activity, and where. You can restrict it to certain servers,
restrict each server to certain users, and decide about personal chats
separately. Nothing is restricted at first, so anyone who can launch your
application can use it anywhere. The top of the page says who can start it
where with the settings as they stand, before you save them.

You can add servers and users here, by ID or by name, or change them beside
each one on the dashboard's **Discord Servers** and **Users** pages. Those
pages also show who tried to start the Activity in the last 30 days and
couldn't.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Restrict by server** | `LIMIT_SERVERS` | Off, or on when your compose file gives a list | Off: any Discord server. On: only the servers on the list, and none while it is empty. |
| **Allowed servers** | `ALLOWED_GUILD_IDS` | None | The servers where the Activity can be used, each with who can start it there |
| **User restrictions by server** | `SERVER_USER_IDS` | None | The servers with a list of users of their own, and who is on it. Only they can start it there, and nobody while the list is empty. While **Restrict by server** is on, this is shown with each allowed server, as **Everyone** or **Selected users**. |
| **Users with access to every server** | `ANY_SERVER_USER_IDS` | None | The exception to both: these people can start it in every server. Shown while anything is restricted. |
| **Session limit in other servers** | `ALLOWED_USER_SESSION_HOURS` | 72 hours | How long an Activity one of them started can run in a server that isn't on the list |
| **Personal chat access** | `PERSONAL_CHATS` | `everyone`, or `off` when your compose file gives a list | Direct messages and group calls. `everyone`; `members`, members of the allowed servers who can start it in the server itself, so only the selected users of a server that has a list; `users`, only the people on the list below; or `off`, nobody. |
| **Allowed users in personal chats** | `PERSONAL_CHAT_USER_IDS` | None | The people who can start it in a personal chat, for `users`, and beside the members for `members` |
| **Host requests** | `HOST_REQUESTS` | On | Lets anyone ask an away host for the host role. See [Roles and Permissions](Roles-and-Permissions). |
| **Require Discord proxy authentication** | `DISCORD_PROXY_AUTH` | Off | Accepts only requests signed by Discord, so the server can't be used from a browser outside Discord. Turn on **Proxy Authentication** under **Activities → Settings** in the Developer Portal first. |
| **Discord public key** | `DISCORD_PUBLIC_KEY` | Read from Discord | Checks those signatures. Enter it only if the server can't reach Discord. |
| **Discord bot token** | `DISCORD_BOT_TOKEN` | None | Lets the server confirm with Discord that each launch is real, and in the server and channel it claims |

To find a server's or a person's ID, turn on **Developer Mode** in Discord
under **Settings → Advanced**, then right-click the server or the person and
select **Copy Server ID** or **Copy User ID**. The dashboard also offers the
servers and people it has already seen.

### Who can start it where

In a Discord server:

| The server | Who can start it |
|---|---|
| Allowed, set to **Everyone** | Everyone in it |
| Allowed, set to **Selected users** | The users on that server's own list |
| Not allowed, while **Restrict by server** is on | Nobody |

**Users with access to every server** can start it in all of them as well,
whatever is restricted. A restriction with an empty list lets nobody in. Each
server's list is its own: being on one says nothing about another.

Every server is allowed while **Restrict by server** is off. To restrict one of
them to certain users, add it under **User restrictions by server**; all others
stay open to everyone.

With many servers, **Manage users across servers** adds any number of users to
the lists of any number of servers at once, or removes them. A server that was
open to everyone is restricted to its list from then on, and the page says so
before you apply it.

Some examples:

| You want | Set |
|---|---|
| Everyone in my server, and nobody else | **Restrict by server** on, with your server. Personal chats: **No one**. |
| Everyone in my server, and a few friends anywhere | The same, with your friends under **Users with access to every server**. For personal chats too, choose **Selected users only** there and add them. |
| Everyone in one server, only certain people in another | **Restrict by server** on, with both. Set the second to **Selected users** and add them. |
| Only certain people, wherever they are | **Restrict by server** on with no servers, and those people under **Users with access to every server**. Personal chats: **Selected users only**, with the same people. |

In a compose file, `SERVER_USER_IDS` gives each server as its ID, a colon and
its users' IDs separated by commas, with a semicolon between servers:

```yaml
SERVER_USER_IDS: "111111111111111111:222222222222222222,333333333333333333;444444444444444444:555555555555555555"
```

- Once it has started, everyone else in the same server or chat can join. It
  goes on after the person who started it leaves, for as long as anyone is
  still in it, and ends 10 minutes after the last person has left.
- In a server that isn't on the list, it also ends after the time limit, 72
  hours unless you change it. Everyone is told that the session has timed out
  and that the Activity must be restarted. Somebody allowed in every server can
  start it again at once. Allowed servers and personal chats have no limit.
- Someone without access who opens it is told why, for the place they are in:
  the server isn't allowed, they aren't on its list, or personal chats are
  restricted. The message also says whether they can join once somebody else has
  started it. See [Troubleshooting](Troubleshooting#the-activity-says-it-is-not-available-here).
- Discord says which servers a person is in. If it doesn't answer, people who
  need to be in an allowed server are asked to open the Activity again. People
  allowed in every server still get in, and what is already open goes on.
- Removing a server or a user ends what is open through them. The dashboard
  says how many sessions and people that is before you save.

## Features

Optional features of the Activity, off until you turn them on.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **I'm Feeling Lucky button** | `LUCKY_BUTTON` | Off | Adds a button to the search bar that starts a title immediately, without opening its page. Only the host sees it. |
| **Titles to play** | `LUCKY_PLAYS` | `all` | What the button can start, one title at random each time: `all`, any movie or TV show; `movies`; `shows`; or only what is in the lists below: `libraries`, `collections` or `titles` |
| **Selected libraries** | `LUCKY_LIBRARIES` | None | For `libraries`: any title in these Plex libraries |
| **Selected collections** | `LUCKY_COLLECTIONS` | None | For `collections`: any title in these Plex collections. Titles you add to one in Plex are included automatically. |
| **Selected titles** | `LUCKY_TITLES` | None | For `titles`: these movies and TV shows. With only one, the button always starts that title. |

Choose libraries, collections and titles by name in the dashboard. In a compose
file they are Plex rating keys, or section numbers for libraries, separated by
commas. While the list in use is empty, the button is hidden.

A TV show continues from the host's current episode, and from the point they
reached in it. If the host has not watched the show, or has finished it, it
starts at the first episode of season 1. A movie resumes from the host's last
position. The same title is not started twice in a row unless it is the only one.

## Titles and requests

| Setting | Variable | Description |
|---|---|---|
| **TMDB API key** | `TMDB_API_KEY` | Collections, **More Like This** and cast pages. See [Optional Integrations](Optional-Integrations#tmdb). |
| **TheTVDB API key** | `TVDB_API_KEY` | Missing-episode lists numbered as Sonarr numbers them. See [Optional Integrations](Optional-Integrations#tvdb). |
| **TheTVDB PIN** | `TVDB_PIN` | Only for a TVDB subscriber key |
| **Seerr address** | `SEERR_URL` | The address of Overseerr or Jellyseerr, for the **Request** button. See [Requesting Titles](Requesting-Titles). |

## Streaming

How streams are made and how much each viewer downloads. Changes apply to
streams started afterwards. See
[Streaming and Quality](Streaming-and-Quality) for how these work together.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Direct streaming** | `DIRECT_STREAM` | On | Sends the video unchanged when the device can play it. Off transcodes every title. |
| **Maximum direct streaming bitrate** | `DIRECT_STREAM_MAX_KBPS` | 100 Mbps, or the transcode bitrate if higher | The highest average bitrate a file may have and still be sent unchanged. Larger files are transcoded. |
| **Transcode bitrate** | `VIDEO_BITRATE_KBPS` | 20 Mbps | Average bitrate of a transcode. Each viewer of a transcoded stream downloads about this much. |
| **Peak transcode bitrate** | `VIDEO_PEAK_BITRATE_KBPS` | 200 Mbps, or the transcode bitrate if higher | Peak bitrate of a transcode. It is never below the average. |
| **Transcode to HEVC** | `HEVC_TRANSCODE` | On | For players that decode HEVC. With the Plex engine this needs Plex Pass and hardware HEVC encoding. Off keeps every transcode H.264. |
| **Transcode to AV1** | `AV1_TRANSCODE` | On | FFmpeg engine only: for players that decode AV1 in hardware, when the GPU encodes it |
| **Styled subtitles** | `STYLED_SUBTITLES` | On | Draws ASS subtitles with their own styling. Off draws them as plain lines in each viewer's chosen look. |
| **Subtitle preloading** | `SUBTITLE_PREFETCH` | On | Reads up to three of a title's text subtitles ahead, so switching to one is immediate. Each read of a subtitle inside a file makes Plex read the whole file, so turn it off on slow disks. |
| **Direct streaming memory** | `DIRECT_STREAM_MEMORY_MB` | 6144 MB | All streams together. Beyond it, a stream continues on disk. |
| **Transcoding memory** | `TRANSCODE_CACHE_MB` | 2048 MB | All streams together. Plex keeps the rest of a transcode on its own disk. |

### Memory and disk for video

The server keeps the films being played, so seeking back plays at once.
Together, the two memory settings can use 8 GB while films play. On a server
with less memory, lower both.

Video sent unchanged is kept until its stream ends, so its disk use grows to
the size of the part watched: about 11 GB per hour for a 25 Mbps film, and
36 GB for an 80 Mbps one. Each stream's folder is deleted when the stream ends,
and the whole folder is emptied when the server starts, so give it a folder of
its own. Seeking back reads from it, so an SSD helps. To use one, mount it and
point `STREAM_CACHE_DIR` at it in the compose file:

```yaml
    volumes:
      - app-data:/data
      - /path/to/ssd/theater-stream-cache:/cache/stream
    environment:
      STREAM_CACHE_DIR: "/cache/stream"
```

## FFmpeg engine

Has the container make the streams itself. Changes apply to streams started
afterwards. Each setting is explained in [FFmpeg Engine](FFmpeg-Engine#settings).

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Playback engine** | `PLAYBACK_ENGINE` | Plex | `ffmpeg` makes streams in this container |
| **Library paths** | `MEDIA_PATH_MAP` | The same as Plex's | Pairs of Plex's path and the path here, when the library is mounted at other paths. As a variable: `Plex's path=>path here`, separated by commas. |
| **Hardware encoding** | `FFMPEG_HWACCEL` | Automatic | `auto`, `qsv`, `vaapi`, `nvenc`, or `none` for the CPU |
| **GPU device** | `FFMPEG_HWACCEL_DEVICE` | `/dev/dri/renderD128` | The render node for Quick Sync and VAAPI, or the GPU number for NVENC |
| **GPU decoding** | `FFMPEG_HW_DECODE` | On | Off: the GPU encodes and the CPU decodes |
| **Maximum concurrent transcodes** | `FFMPEG_MAX_ENCODES` | 6 on a GPU, 2 on the CPU | Beyond it, Plex makes the stream. Video sent unchanged doesn't count. |
| **Encoder preset** | `FFMPEG_PRESET` | Automatic | `ultrafast` to `veryslow`: speed against quality |
| **Stream preparation** | `FFMPEG_LOOKAHEAD` | The whole title | Seconds each stream is made ahead of the room |
| **Audio conversion** | `FFMPEG_AUDIO_CHANNELS` | 5.1 surround (`6`) | Stereo (`2`): surround sound the player can't play becomes stereo |
| **HDR in transcoded streams** | `FFMPEG_HDR_REENCODE` | Keep HDR (`keep`) | `tonemap` always converts to SDR |
| **HDR on SDR displays** | `FFMPEG_HDR_ON_SDR` | Converted by the player (`browser`) | `server` converts it in the container |
| **HDR brightness on SDR displays** | `FFMPEG_HDR_ON_SDR_NITS` | 200 nits | The peak brightness HDR is labelled with for a screen in SDR, 100 to 1000 |
| **Tone mapping** | `FFMPEG_TONEMAP` | Mobius | The curve used to map HDR to SDR: `mobius`, `reinhard`, `hable`, `bt2390`, `linear`, `gamma` or `clip` |
| **Direct subtitle extraction** | `FFMPEG_SUBTITLES` | On | Off: Plex reads text subtitles instead of the engine |
| **Render image subtitles in the player** | `FFMPEG_PGS` | On | Off: they are burned into a transcode |
| **Image subtitle storage** | `FFMPEG_PGS_MAX_GB` | 2 GB | The least recently used go first |
| **Generate seek bar previews** | `FFMPEG_PREVIEWS` | On | For files Plex has none for |
| **Preview storage** | `FFMPEG_PREVIEWS_MAX_GB` | 20 GB | The least recently used go first |
| **Segment memory** | `FFMPEG_SEGMENT_MEMORY_MB` | 512 MB | The video rooms are fetching now. Zero reads each piece from disk. |
| **Report streams to Plex** | `FFMPEG_REPORT_TO_PLEX` | On | The engine's streams appear in Plex's dashboard, Tautulli and Tracearr |
| **Fall back to Plex** | `FFMPEG_FALLBACK_TO_PLEX` | On | Off: a stream the engine can't make fails. For testing. |

**Direct streaming**, the bitrates and the memory settings under
[Streaming](#streaming) apply to both engines.

## Caches

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Artwork cache size** | `THUMB_CACHE_MAX_SIZE` | 10 GB (`10G`) | Disk for posters and other artwork. The oldest images go first. |
| **Artwork retention** | `THUMB_CACHE_TTL_MS` | 90 days | Older images are fetched from Plex again |
| **Preload title pages** | `WARM_CACHE` | On | See [below](#the-background-warm-up) |
| **Titles to preload** | `WARM_CACHE_MAX_ITEMS` | 600 | Newest first, or `all` |
| **Preload artwork** | `WARM_CACHE_ARTWORK` | On | Off leaves artwork to load when a page first shows it |
| **Preload seasons and episodes** | `WARM_CACHE_EPISODES` | On | Off skips them |
| **Refresh interval** | `WARM_CACHE_INTERVAL_MIN` | 4 hours (`240`) | Time between passes |
| **Delay between requests** | `WARM_CACHE_DELAY_MS` | 250 ms | A longer pause is lighter on Plex |

### The background warm-up

A short while after the server starts, it prepares what title pages need for
your newest titles, so opening one is immediate: details and related rows,
posters, backgrounds and cast photos, and for shows, every season's episodes
and missing-episode list. Later passes refresh only what changed in Plex and
anything older than a week.

It sends one request at a time with a pause after each, and it pauses while a
room is playing. It stops adding artwork when the artwork cache is 90% full,
so it never pushes out artwork people opened. The first pass on a large library
can take several hours. With **Titles to preload** set to all on a large
library, raise **Artwork cache size** as well. On a small server, turning the
warm-up off is a reasonable choice.

## Logs

The server writes its log, and the player events of every viewer, to
`/data/logs/theater-YYYY-MM-DD.log`. Tokens and keys are removed from the file.

| Setting | Variable | Default | Description |
|---|---|---|---|
| **Write log files** | `LOG_TO_FILE` | On | Off logs to the console only |
| **Log retention** | `LOG_RETENTION_DAYS` | 7 days | Older files are deleted |
| **Maximum log file size** | `LOG_MAX_FILE_MB` | 64 MB | Size at which a day's log continues in a new file |
| **Detailed logging** | `DEBUG` | Off | Logs every request, about five times the volume. Use it while investigating a problem, then turn it off. |

To copy the logs out of the container:

```bash
docker cp plex-discord-theater:/data/logs ./logs
```

## Advanced

| Setting | Variable | Description |
|---|---|---|
| **qBittorrent manager key** | `QBT_MANAGER_API_KEY` | Turns on the read-only API for plex-qbt-manager. Use the same value as its `THEATER_API_KEY`. See [qBittorrent Manager API](qBittorrent-Manager-API). |
| **Maintenance password** | `ADMIN_SECRET` | For the maintenance command `DELETE /api/plex/hls/sessions`, which stops every stream the server has running in Plex. The request needs a signed-in session. Without this setting it is accepted only from inside the container; with it, also from requests carrying an `X-Admin-Secret` header. Most installations leave it empty. It is not the dashboard's password. |
| **Account link key** | `PLEX_LINK_SECRET` | Encrypts viewers' linked Plex accounts. Unset, the Discord client secret is used. Changing either in the dashboard keeps the links. Keep a copy of it with your backups. |

## Dashboard password

Set in the dashboard the first time you open it, and changed under **Settings →
Dashboard**. See [Dashboard](Dashboard#open-it-the-first-time), and
[Forgotten password](Dashboard#forgotten-password).

## Changing settings while people watch

Every setting can be changed while rooms are open. Before saving a change that
would end a session or keep people out, the dashboard says what will happen,
for example how many people are using the sessions that would end, and asks
whether to save it.

| Change | What people who are watching notice |
|---|---|
| Streaming, FFmpeg engine, caches, logs, API keys | Nothing. The title they are watching keeps the stream and subtitles it started with, and the change applies from the next one. |
| **Plex address** or **Plex server token**, the same Plex server | Nothing. Streams under way continue at the old address, and move to the new one if the old one stops answering. |
| **Plex address**, another Plex server | Playback stops, and everyone returns to the library with a message that it has changed. |
| **Discord application ID**, secret or public key | Nothing while they stay. After leaving, they open the Activity through the new application. |
| **Require Discord proxy authentication**, turned on | Nothing while they stay. New launches must come through Discord. |
| A server or user removed from the lists, or a shorter time limit | Sessions that are no longer permitted end, with a message that says why. The others continue. |
| **Host requests**, turned off | A request in progress ends, and both people are told. |
