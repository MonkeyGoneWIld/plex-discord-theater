# Installation

**Step 5 of 6.** Here you start the container, open its dashboard, and enter the
values you collected.

Have these at hand:

| Value | From |
|---|---|
| Your public address | [Step 2](HTTPS-and-Reverse-Proxy) |
| Application ID and client secret | [Step 3](Discord-Application-Setup) |
| Plex address and Plex token, and ideally the Plex account token | [Step 4](Plex-Setup) |

## 1. Create the compose file

Create a folder with a file named `docker-compose.yml`, or paste this into
Portainer, Dockge or Dockhand as a new stack:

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
      # - /mnt/media:/data/media:ro # FFmpeg engine: your library, read only, at the path Plex has it.
    # devices: # FFmpeg engine: the GPU, for Intel Quick Sync or VAAPI. For NVIDIA, see the wiki.
    #   - /dev/dri:/dev/dri

volumes:
  app-data:
```

You can use it as it is. The lines that begin with `#` are optional and can wait.
Discord, Plex and everything else is entered in the dashboard, not here.

## 2. Start it

```bash
docker compose up -d
```

In a stack manager, deploy the stack.

## 3. Open the dashboard

Open `http://<your server>:3730` in a browser. The first time, it asks for a setup
code, which is in the container's log:

```bash
docker compose logs | grep Admin
```

```text
[Admin] the dashboard has no password yet. Open http://<this server's address>:3730 and enter this setup code: XXXX-XXXX-XXXX
```

Enter the code and choose a password of at least 12 characters. If the log shows more
than one code, use the last one. Each restart makes a new code until a password is set.
The code proves that it is your server, so nobody else on your network can claim the
page first.

![The dashboard's introduction](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-setup.png)

## 4. Follow the introduction

The dashboard then asks for everything it needs, one step at a time. The help icon
beside each field explains where its value comes from.

| Step | You enter | Notes |
|---|---|---|
| **Discord** | Application ID, client secret and public address | Enter the address with `https://`, exactly as in the Developer Portal |
| **Plex** | Plex address and Plex token | For Plex on the same machine: `http://host.docker.internal:32400` |
| **Recommended** | TMDB key, Plex account token, Seerr address | Optional. See [Optional Integrations](Optional-Integrations). |
| **Features** | Cast in this scene, I'm Feeling Lucky button | Optional. **Cast in this scene** is CPU intensive: only turn it on if your server has [resources to spare](Requirements). See the [Configuration Reference](Configuration-Reference#features). |
| **Access** | Who can start the Activity | Open to everybody at first. See [Access Control](Access-Control). |

Each step is saved and tested when you select **Continue**, and tells you what is
wrong if a test fails. Nothing has to be restarted. To leave and come back later,
select **Set up later**, then **Continue setup** under **Settings**.

## 5. Check the public address

Open `https://watch.example.com/api/health` in a browser, with your own address:

```json
{"status":"ok","plex":"reachable","uptimeS":42}
```

| What you see | Meaning |
|---|---|
| `"plex":"reachable"` | Everything is connected |
| `"plex":"unreachable"` | The address works, but Theater can't reach Plex. Check the [Plex address](Plex-Setup#4-find-your-plex-address). |
| `"status":"setup"` | The address works, but the setup isn't complete. Open the dashboard and select **Continue setup** under **Settings**. |
| An error page, or nothing | The tunnel or proxy doesn't reach the container. See [HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy). |

That's it. You can go on to the last step.

---

## Other ways to install

### A certain version

`latest` is always the newest release. To decide yourself when to update, name a
version instead:

| Tag | Follows |
|---|---|
| `latest` | The newest release |
| `2.4` | The newest 2.4 release |
| `2.4.4` | That release only |

### From source

```bash
git clone https://github.com/MonkeyGoneWIld/plex-discord-theater.git
cd plex-discord-theater
docker compose up -d --build
```

This needs Docker Compose 2.24 or newer. The first build takes several minutes. To use
other ports, copy `.env.example` to `.env` and set `PORT` and `ADMIN_PORT`.

To run it without Docker, see [Local Development](Local-Development).

## What the log says at startup

```bash
docker compose logs | grep Config
```

```text
[Config] ✓ TMDB   ✓ TVDB   ✓ Requests   ✓ Discover   ✓ HEVC   ✓ Direct Stream for files averaging up to 100000 kbps   Access: any server; everyone in it; personal chats: everyone   · Proxy authentication (reachable outside Discord; turn it on once it is on in the Developer Portal)
[Config] films being played: copied ones kept until the stream ends, 6144 MB in memory …
[Config] playback engine: Plex
```

The first line lists what is on (`✓`) and off (`·`), and who can start the
Activity. The second says how much memory and disk the video may use. The third
names the [playback engine](FFmpeg-Engine).

## Where your data is

Everything Theater stores is in the `app-data` volume: settings, watch history,
linked accounts, artwork and logs. Keep the volume when you update. See
[Updating and Backups](Updating-and-Backups).

## Next

→ Step 6: [First Launch](First-Launch)
