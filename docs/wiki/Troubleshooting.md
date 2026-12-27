# Troubleshooting

Find where the problem shows up, then the message or the symptom.

| Where | Sections |
|---|---|
| [Starting the container](#starting-the-container) | It doesn't start, or is unhealthy |
| [The dashboard](#the-dashboard) | It doesn't open, setup code, password |
| [Opening the Activity](#opening-the-activity) | It isn't listed, a blank page, no access |
| [Library and title pages](#library-and-title-pages) | Nothing listed, missing details |
| [Playing a title](#playing-a-title) | It doesn't play, buffering, transcodes, black picture |
| [Subtitles and sound](#subtitles-and-sound) | Out of step, missing, too quiet |
| [In a room](#in-a-room) | Reconnecting, out of sync, no controls |
| [FFmpeg engine](#ffmpeg-engine) | The GPU, library paths, previews |
| [Get help](#get-help) | Logs, and reporting a problem |

## Start here

Three checks find most problems:

1. **Is the container healthy?** `docker compose ps` should say `healthy`.
2. **Does the address work?** Open `https://<your address>/api/health`. It should show
   `"status":"ok"` and `"plex":"reachable"`. If it shows `"status":"setup"`, the address works,
   but the setup in the dashboard isn't complete.
3. **Do the connections work?** In the dashboard, open **Settings**, **Connection**, and
   select **Test** for Discord and Plex.

---

## Starting the container

### The container doesn't start

```bash
docker compose logs --tail 50
```

| What you see | What to do |
|---|---|
| `port is already allocated` | Another program uses the port. Change the left side of the mapping, for example `"8080:3725"`, and send your tunnel or proxy there. |
| `no matching manifest for linux/arm64` | The image is for Intel and AMD processors only |
| `gathering device information … /dev/dri: no such file` | There is no GPU to mount. Remove the `devices` lines. |
| `extra_hosts` or `env_file` is invalid | Docker Compose is too old. You need version 2.24 or newer. |

### The container is unhealthy

The health check asks whether Theater reaches Plex. A new container is
`healthy` while it waits to be set up. If it is `unhealthy` after that, the Plex address is wrong or Plex is off.

Select **Test** beside **Plex token** in the dashboard. It says what went wrong.
Remember that `localhost` is the container itself. See
[Find your Plex address](Plex-Setup#4-find-your-plex-address).

### `host.docker.internal` can't be reached

- The compose file needs the `extra_hosts` line from [Installation](Installation#1-create-the-compose-file).
- A firewall on the server may block Docker's network. Allow port 32400 from
  `172.16.0.0/12`, or use the server's address in your home network.

---

## The dashboard

### The dashboard doesn't open

- Use `http://`, not `https://`, and the port on the left of the mapping:
  `http://<your server>:3730`.
- The compose file must publish it: `"3730:3730"`.
- With `ADMIN_PORT=off` there is no dashboard. The log then says `dashboard off`.
- It isn't available at your public address. That is on purpose.

### I can't find the setup code

```bash
docker compose logs | grep Admin
```

It is written each time the container starts without a password. If it isn't there any
more, restart the container.

### The password is refused

After 10 wrong attempts, wait 15 minutes. If you have forgotten it, see
[Forgotten password](Dashboard#forgotten-password).

### A value in the compose file has no effect

You have changed that setting in the dashboard, and the dashboard's value counts. Change
it there.

### It says that the saved settings couldn't be read

The settings file was damaged, for example by a power cut. The Activity stays closed so
that nobody gets in who shouldn't. Check the settings, then select **Confirm settings**.

### It says Reconnecting

The server is restarting or can't be reached. The page connects again by itself.

---

## Opening the Activity

### The Activity isn't in the App Launcher

Check these in the [Discord Developer Portal](https://discord.com/developers/applications),
in this order:

1. **Activities**, **Settings**: **Enable Activities** is on, and your platform is
   selected under **Supported Platforms**.
2. **Activities**, **URL Mappings**: `/` leads to your host name.
3. **App Testers**: the person is listed and has accepted the invitation. You, as the
   owner, don't need one.
4. The Discord server has **fewer than 25 members**, unless the application is verified.
5. In Discord's own settings under **Advanced**, turn on **Developer Mode**. Some clients
   show an unverified Activity only then.

Search for its name in the App Launcher if the list is long.

### The Activity says it isn't available

| Heading | Why, and what to do |
|---|---|
| **Setup required** | The owner hasn't entered the Discord application and Plex server yet. See [Installation](Installation#4-follow-the-introduction). If it worked before, the settings file may be damaged: open the dashboard, check the settings and select **Confirm settings**. |
| **Server not authorized** | The Activity is limited to certain Discord servers, and this isn't one of them. The owner can allow it. |
| **Access required** | Only selected people can start it here, and you aren't on the list. You can join once one of them has started it. |
| **Not available in personal chats** | The owner has turned it off in direct messages and group chats |
| **Session ended** | Everybody had left. Somebody with access has to start it again. |
| **Session timed out** | The [time limit](Access-Control#how-long-a-session-can-run) of that server or of personal chats has passed. Somebody who can start it there can start it again. |
| **Access ended** | The owner changed who has access while you were watching |
| **Membership not confirmed** | Discord didn't say which servers you are in. Close the Activity and open it again. |
| **Discord required** | The page was opened outside Discord. If it happens in Discord too, **Require Discord proxy authentication** is on in the dashboard, but **Proxy Authentication** is off in the Developer Portal. |
| **Connection not verified** | Discord's signature didn't match. Open the Activity again. If it stays, check the clock of your server, and the **Discord public key**. |
| **Temporarily unavailable** | Discord can't be asked at the moment. Try again in a minute. |
| **Too many attempts** | Wait a few minutes |
| **Open on another device** | You opened it somewhere else. **Try again** continues here. |

The owner's side of this is explained in [Access Control](Access-Control). The dashboard's
[Visits](Dashboard#visits) page shows who saw which of these messages, and when.

### Unable to connect

The reason follows the message. **Token exchange failed** means that Discord didn't accept the sign in.

Discord didn't complete the sign in. Check in the Developer Portal:

- **OAuth2**, **Redirects**: your public address is there, exactly as under **Public
  address** in the dashboard, with `https://` and without a slash at the end.
- **OAuth2**, **Client Secret**: if it was reset, enter the new one in the dashboard.
- In the dashboard, **Test** beside the client secret.

If you opened the address in a browser, that is normal. The Activity works only from
within Discord.

### A blank page

- The URL mapping in the Developer Portal and **Public address** in the dashboard have to
  be the same host.
- Open `https://<your address>/api/health`. If that doesn't work, the tunnel or proxy is
  the problem.
- A login page in front of the address, such as Cloudflare Access, keeps Discord out.
- To see the exact error, open Discord in a browser, start the Activity, press `F12` and
  look at the **Console**.

### It worked yesterday

A Cloudflare quick tunnel gets a new address each time it starts. Use a
[named tunnel](HTTPS-and-Reverse-Proxy#named-tunnel).

### Session expired

You haven't used the Activity for 24 hours, have been signed in for a week, or a new
Activity was started in the same channel. Close it and open it again.

### You're sending requests too quickly

A page asked for too much in a short time. Wait a few minutes, then select **Retry**. If
it happens to everybody at once, your proxy may hide who is who. See
[Use one proxy, not two](HTTPS-and-Reverse-Proxy#use-one-proxy-not-two).

---

## Library and title pages

### The library is empty

1. In the dashboard, select **Test** beside **Plex token**.
2. Theater shows the libraries that the token's account can see. If it is an account made for
   the bot, share your libraries with it. See
   [Create a Plex account for the bot](Plex-Setup#1-create-a-plex-account-for-the-bot).

### The home page is empty

It shows the rows Plex promotes to Home. In Plex, open a library's **Manage
Recommendations** and turn rows on for **Home** and, if the bot has a Plex account of its own,
for **Friends' Home**.

### Couldn't load…, with Retry

Plex didn't answer in time. It may be scanning the library or busy with something else.
Select **Retry**. If it happens often, look at the load of your Plex server.

### Something is missing on a page

| Missing | What to do |
|---|---|
| Description and cast of a title you don't have | Enter the [Plex account token](Plex-Setup#3-get-the-plex-account-token-recommended) |
| **More Like This**, pages for actors | Enter a [TMDB key](Optional-Integrations#tmdb) |
| The **Request** button | Connect [Seerr](Optional-Integrations#seerr) |
| The **Watchlist** button | Link your Plex account. Some titles outside the library can't be on a watchlist. |
| Episodes are numbered differently than in Sonarr | Enter a [TheTVDB key](Optional-Integrations#thetvdb) |
| Ratings | Plex has none for this title |
| **Cast in this scene**, or actors in it | See [Cast in this scene shows nobody](#cast-in-this-scene-shows-nobody) |
| The **I'm Feeling Lucky** button | It is for the host, appears when you select the search bar, and has to be turned on under **Settings**, **Features** |

### A Discord profile shows no picture or no progress

| Missing | Why |
|---|---|
| The poster | Discord fetches it from your public address, under `/api/presence/artwork/`. A login in front of the address blocks it. |
| The progress | Discord shows it only while something plays |
| The title | That person turned off **Show media details on Discord** |
| Everything | They didn't allow the Activity to set their status. They can remove it under **Settings**, **Authorized Apps** in Discord and open it again. |

---

## Playing a title

### A title doesn't play

1. Read the message in the player. They are explained under
   [Messages you may see](Using-the-Activity#messages-you-may-see).
2. Try another title. If that one plays, the file is the problem.
3. Play the same title in Plex Web, at a lower quality so that Plex has to convert it. If
   Plex can't, the Activity can't either with the Plex engine.
4. Look at the processor. At 100% it can't convert fast enough. See
   [Server hardware](Requirements#server-hardware).
5. Open the session in the dashboard's **History**. **Key moments** and **Logs for this
   session** show what went wrong.

### It stops to load

| Who has it | Why | What helps |
|---|---|---|
| One person | Their connection is slower than the video | They choose a lower **Quality** in the player |
| Everybody | Your upload is full | Lower the [bitrate limits](Streaming-and-Quality#choosing-your-bitrate-limits), or use [plex-qbt-manager](qBittorrent-Manager-API) if qBittorrent shares the line |
| Everybody, with transcodes only | The server can't convert fast enough | Set up a GPU, or raise the limit so that more is sent unchanged |

The dashboard's **Activity** page shows who is short of video. In the player, press `I`
and look at **Connection**.

![Stats for nerds, with the buffer and connection graphs](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/stats.png)

### It is transcoded, but shouldn't be

Press `I` in the player and select **Playback**. It opens and gives the reason. The common ones are explained under
[When a title is transcoded](Streaming-and-Quality#when-a-title-is-transcoded).

![Stats for nerds on a transcode, with the reason](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/stats-reencoded.png)

The one that is easily missed is Plex taking Theater for a remote player. See
[LAN Networks](Plex-Setup#let-plex-treat-theater-as-local).

### The picture stutters on one device

The device drops frames, although the video arrives.

- With 10-bit video, the player asks whether to convert it. Select **Switch**.
- Close other programs that use the graphics card, and turn on **Hardware Acceleration**
  in Discord under **Settings**, **Advanced**.
- Choose a lower quality.

### The picture is stuck, but the sound goes on, or the loading screen stays

The video decoder of that device has stopped, and nothing plays in Discord until Discord
itself is restarted. Quit it completely: right click its icon beside the clock and select
**Quit Discord**. Closing the Activity isn't enough.

### Colours look washed out or too dark

HDR is shown on an ordinary screen. With the FFmpeg engine, raise **HDR brightness on SDR
displays** if the picture is too bright. The default, 200, is already the brightest. If
it is too dark, set **HDR on SDR displays** to **Converted by this server**. See
[HDR](FFmpeg-Engine#hdr). With the Plex engine, choose a version of the film without
HDR.

### The next episode doesn't start by itself

That is how it is meant. The host or a co-host selects **Play Next** on the **Next Episode** card.

### An episode ends a little early

In some files, the picture is shorter than Plex says, usually during the credits. The
player ends there and offers the next episode.

### No Skip Intro, Skip Credits or preview pictures

With the FFmpeg engine, preview pictures that Plex lacks are made when you open the
title, which can take a minute or two. They need the [library
mounted](FFmpeg-Engine#1-mount-the-library-and-the-gpu) and **Generate seek bar
previews** on. Otherwise, Plex hasn't made them yet, or isn't set to. See [Skip Intro
and Skip Credits](Plex-Setup#skip-intro-and-skip-credits) and [Preview
pictures](Plex-Setup#preview-pictures-on-the-seek-bar).

In a very long film, preview pictures load little by little so that they don't slow down
the video.

### Cast in this scene shows nobody

| What you see | Why, and what to do |
|---|---|
| No icon | It is off until you enable it on the **Cast** tab of the player's menu, and off again in the next session. The tab also says why a title has no icon. If it is enabled there, it may be off under **Settings**, **Features** in the dashboard, or limited to other libraries. |
| No icon for one title | Nobody has been recognized in it yet, or it is animated. **Stats for nerds**, **Cast** shows which. |
| **Identifying the actors** for a long time | The server is busy or slow. **Stats for nerds**, **Cast** shows how far it has come. |
| Many actors are missing | **Stats for nerds**, **Cast** shows the **Source**. If it is not **Video file**, the server could not read the video: see the log. Under **Settings**, **Features**, **Scan** has to be **Video**. |
| Somebody is missing or has the wrong name | Correct it on the dashboard's [Cast](Dashboard#cast) page. A [TMDB](Optional-Integrations#tmdb) and a [TheTVDB](Optional-Integrations#thetvdb) key help as well. |

---

## Subtitles and sound

### Subtitles are early or late

Open the subtitle button in the player bar and move them in steps of 50 ms. The button
is missing while subtitles are off, or burned into the picture. In that case, choose a
text subtitle.

![Subtitle timing and look](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/subtitle-timing.png)

### Subtitles don't appear at once

The first time, they are read out of the film. The player says so. This takes longest for
large files on slow disks. The [FFmpeg engine](FFmpeg-Engine) is faster at it.

### Choosing a subtitle starts the video again

It is a Blu-ray or DVD subtitle, which Plex has to burn into the picture. The FFmpeg engine
lets the player draw it, except for DVD subtitles in separate `.idx` and `.sub` files.

### There is no sound

- Check the volume in the player, and the volume of Discord in your system's mixer.
- A browser may start without sound until you click the picture.
- On a phone, check the volume while the film plays, and turn silent mode off.

### The sound is too quiet

The player's volume goes up to 200% on most devices. If yours stops at 100%, turn up the
volume of Discord or of the device.

---

## In a room

### I can't pause or skip

Only the host and co-hosts can. Use the raised hand to ask for a pause, or **Request host**
in the people list if the host is away. See
[Roles and Permissions](Roles-and-Permissions).

### Stuck on Reconnecting

If it never connects again, your proxy doesn't allow WebSockets. See
[HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy#nginx). In Nginx Proxy Manager, the
option is called **Websockets Support**.

### Somebody is behind the others

Players correct this by themselves within seconds. If somebody stays behind, they are short
of video. See [It stops to load](#it-stops-to-load).

### Two people are in the same channel but in different rooms

One of them has an older window open. Both close the Activity, and open it again from the
channel.

### Coming back from a pop-out takes long

It should take two seconds. It takes longer in Firefox, and the first time on a device.

---

## FFmpeg engine

```bash
docker compose logs | grep 'playback engine'
```

### Plex still makes every stream

| What you see | What to do |
|---|---|
| `playback engine: Plex` | Set **Playback engine** to **FFmpeg, in this container** |
| `ffmpeg wanted … but not found` | Pull the current image, and remove `FFMPEG_PATH` |
| Only some streams | See [When Plex makes a stream after all](FFmpeg-Engine#when-plex-makes-a-stream-after-all) |

### Transcodes run on the processor

The line gives the reason in brackets:

| Reason | What to do |
|---|---|
| `no /dev/dri/renderD128` | Mount the GPU: `/dev/dri:/dev/dri` under `devices`. In a virtual machine or a Proxmox container, pass it through first. Then run `docker compose up -d`. |
| `Intel QSV didn't encode`, `VAAPI didn't encode` | Run the check below |
| `NVENC didn't encode`, or an NVIDIA GPU isn't found | Install the NVIDIA Container Toolkit, use the [lines for NVIDIA](FFmpeg-Engine#1-mount-the-library-and-the-gpu), and set **Hardware encoding** to **NVIDIA NVENC**. **Automatic** doesn't look for NVIDIA. |

```bash
docker exec -it plex-discord-theater node scripts/diagnose-ffmpeg.mjs gpu
```

### Some files fail on the GPU

Turn **GPU decoding** off. The processor then decodes, and the GPU still encodes.

### Skipping is slow, or the log says `source=plex`

Theater can't read the files directly and gets them through Plex. Mount the library, or
correct **Library paths**. To check:

```bash
docker exec -it plex-discord-theater node scripts/diagnose-ffmpeg.mjs paths
```

### The disk fills up

Films are kept while they play. Move `STREAM_CACHE_DIR` to a larger disk, or enter a number
of seconds under **Stream preparation**.

### A stream isn't in Plex's dashboard or in Tautulli

**Report streams to Plex** has to be on. Look for the player **Plex Discord Theater** under
the account the **Plex token** belongs to.

---

## Get help

### Collect the logs

The dashboard's **Logs** page shows them, and **Logs for this session** in the history opens
the right moment. To copy the files:

```bash
docker cp plex-discord-theater:/data/logs ./logs
```

What each viewer's player reported is in the same files. If a problem can be repeated, turn on
**Detailed logging** under **Settings**, **Logs** before you do, and turn it off afterwards.

### Report a problem

Open an issue on
[GitHub](https://github.com/MonkeyGoneWIld/plex-discord-theater/issues) with:

- what you did, what you expected and what happened,
- the version, from the dashboard's **System** page,
- where it happened: the Discord app, which browser, or which phone, and
- the lines of the log from that time, with the `[Config]` lines from the start.

Theater removes tokens from its logs. Still, look through them before you post, and take out
anything private.
