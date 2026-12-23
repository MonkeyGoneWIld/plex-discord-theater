# Installation

On this page you deploy the server with Docker Compose, set it up in its
dashboard, and check that it works. Have these ready first:

| Value | From |
|---|---|
| Application ID and Client Secret | [Discord Application Setup](Discord-Application-Setup) |
| Plex address and server token, and ideally the account token | [Plex Setup](Plex-Setup) |
| Your public HTTPS address | [HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy) |

Most people should [install the published image](#install-the-published-image).
[Build from source](#build-from-source) if you want to change the code.

## Install the published image

### 1. Create the compose file

Create a folder for the stack and a `docker-compose.yml` in it, or paste this
into Portainer, Dockge or Dockhand as a new stack.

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

Everything else is set in the dashboard. Only ports, folders and the GPU
belong to the container, and stay in this file.

### 2. Start it

```bash
docker compose up -d
```

In a stack manager, deploy the stack.

### 3. Open the dashboard

The log has a setup code, on a line that starts with `[Admin]`:

```bash
docker compose logs plex-discord-theater | grep Admin
```

Open `http://<your server>:3730`, enter the code, and choose a password of 12
characters or more. See [Dashboard](Dashboard#open-it-the-first-time).

### 4. Follow the introduction

The dashboard then asks for what the Activity needs, and for a few recommended
settings. Each step is saved and tested as you continue:

| Setting | Value |
|---|---|
| **Discord application ID** | The Application ID from the Developer Portal |
| **Discord client secret** | The Client Secret from the Developer Portal |
| **Public address** | Your public address, with `https://`. It must match the host you mapped in the Developer Portal exactly. |
| **Plex address** | Plex's address as the container reaches it. `http://host.docker.internal:32400` reaches Plex on the same machine. If Plex runs elsewhere, use its local network address. Never `localhost`, which is the container itself. See [Plex Setup](Plex-Setup#choose-the-plex-address). |
| **Plex server token** | The server owner's Plex token |
| **Plex account token** | Recommended: pages for titles you don't own, and Seerr sign-in |

The changes are in effect at once; nothing needs restarting. All of it can be
changed later under **Settings**, where **Test** checks a connection again. To
leave the introduction and return to it, select **Set up later**, then
**Continue setup** under **Settings**.

Anyone who can launch your application can use the Activity, until you limit it
to the servers and people you choose. The introduction's last step asks about
it. See [Access](Configuration-Reference#access).

### Image tags

| Tag | Follows |
|---|---|
| `latest` | The newest release |
| A version, such as `2.4.0` | That release only |

## Build from source

```bash
git clone https://github.com/MonkeyGoneWIld/plex-discord-theater.git
cd plex-discord-theater
docker compose up -d --build
```

The first build takes several minutes. Then continue with
[Open the dashboard](#3-open-the-dashboard). To use other ports, copy
`.env.example` to `.env` and set `PORT` and `ADMIN_PORT`.

## Check that it works

### 1. The container is healthy

```bash
docker compose ps
```

The status should become `healthy` within a minute. The health check asks Plex
for its identity, so `unhealthy` usually means the Plex address is wrong or
hasn't been entered yet. See
[Troubleshooting](Troubleshooting#the-container-is-unhealthy-or-keeps-restarting).

### 2. The startup summary

```bash
docker compose logs plex-discord-theater | grep Config
```

```text
[Config] ✓ TMDB   ✓ TVDB   ✓ Requests   ✓ Discover   ✓ HEVC   ✓ Direct Stream for files averaging up to 100000 kbps   · Guild allowlist (open to any Discord server)
[Config] films being played: copied ones kept until the stream ends, 6144 MB in memory (DIRECT_STREAM_MEMORY_MB) and the rest on disk at /data/stream-cache (STREAM_CACHE_DIR); re-encoded ones 2048 MB in memory (TRANSCODE_CACHE_MB), the rest on Plex's disk
[Config] playback engine: Plex
```

| Line | What it tells you |
|---|---|
| First | Which features are on (`✓`) or off (`·`). The optional ones are in [Optional Integrations](Optional-Integrations). |
| Second | How much memory and disk the films being played may use. See [Memory and disk for video](Configuration-Reference#memory-and-disk-for-video). |
| Third | Which engine makes the streams: Plex, or the [FFmpeg engine](FFmpeg-Engine) |

### 3. The public address

Open `https://watch.example.com/api/health` in a browser, with your own
address. This reply means the address reaches the server and the server
reaches Plex:

```json
{"status":"ok","plex":"reachable","uptimeS":42}
```

If the page doesn't load, check the tunnel or proxy in
[HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy).

## Where your data is kept

Everything the server stores is in the `app-data` volume, mounted at `/data`:
settings, sign-in sessions, watch history, linked Plex accounts, cached artwork and
details, logs, and the films being played. Keep the volume when you update.
See [Updating and Backups](Updating-and-Backups).

## Optional extras

| Extra | What it adds | Page |
|---|---|---|
| The FFmpeg engine | Streams made in the container, on your GPU | [FFmpeg Engine](FFmpeg-Engine) |
| Seerr, TMDB and TVDB | Requests and richer title pages | [Optional Integrations](Optional-Integrations) |
| plex-qbt-manager | Lower qBittorrent upload while people watch | [qBittorrent Manager API](qBittorrent-Manager-API) |

## Next

→ [First Launch](First-Launch)
