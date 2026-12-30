# Requirements

**Step 1 of 6.** Check this list before you begin. Everything on it is free,
apart from the hardware you already have.

## Checklist

| You need | Details | Where it is covered |
|---|---|---|
| A Plex Media Server | Any recent version. You need to be its owner. | [Plex Setup](Plex-Setup) |
| A Plex account for the bot | A free account of its own, so that watch parties don't end up in your watch history | [Plex Setup](Plex-Setup#1-create-a-plex-account-for-the-bot) |
| Docker with Compose v2 | The `docker compose` command, or a stack manager such as Portainer, Dockge or Dockhand. The image is built for `linux/amd64`, so an Intel or AMD processor. | [Installation](Installation) |
| A public HTTPS address | Discord loads Activities only over HTTPS. A Cloudflare Tunnel is enough, and needs no open ports. | [HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy) |
| A Discord application | Created in the Discord Developer Portal | [Discord Application Setup](Discord-Application-Setup) |
| Enough upload speed | See [Upload speed](#upload-speed) | This page |

You don't need Plex Pass, and your viewers don't need Plex accounts.

## Upload speed

Upload speed is what usually decides how many people can watch, because each
viewer receives the video from your server.

| How a title is sent | Bitrate for each stream |
|---|---|
| Unchanged | The file's own bitrate. Files averaging up to 100 Mbps are sent unchanged by default. |
| Transcoded | 20 Mbps on average by default, with higher peaks in demanding scenes |

Discord's proxy keeps a copy of the video it delivers for a short while, so part
of a room's video often comes from Discord and not from you. How much depends on
where your viewers are. Plan for the bitrate multiplied by the number of viewers,
and treat Discord's share as a bonus. The [Dashboard](Dashboard) shows the real
figures once you have had a few watch parties.

If your upload is limited, you have two options:

1. **Lower the bitrate limits.** See
   [Choosing your bitrate limits](Streaming-and-Quality#choosing-your-bitrate-limits)
   for values that suit your connection.
2. **Leave it to each viewer.** Everyone can choose 20, 12, 10, 8 or 4 Mbps in the
   player, for themselves only.

## Server hardware

Theater itself is light. The work is in converting video, and most titles need
none.

- **Sending a file unchanged costs almost nothing.** Most H.264 and HEVC files are
  sent this way, 4K included. Only the sound is converted when a device needs it.
- **Transcoding needs a GPU to be comfortable.** It happens for files above your
  bitrate limit, and for devices that can't play a file. On the processor alone,
  one 1080p transcode can occupy several cores, and a 4K source may not keep up.
- **[Cast in this scene](Optional-Integrations#cast-in-this-scene) is CPU intensive.** The
  first time a title is played with it, it uses about two cores for about 25 minutes for a two
  hour film, up to four in the first minutes, at a low priority, and about 1 GB of memory. It is
  optional and off by default: only turn it on if your server has resources to spare.

Where the converting is done depends on the playback engine. You can change it at
any time in the dashboard:

| Engine | Converts in | Needs |
|---|---|---|
| **Plex** (the default) | Plex's own transcoder | Nothing extra. Plex Pass and a supported GPU for hardware transcoding. |
| [**FFmpeg**](FFmpeg-Engine) | The Theater container | Your library mounted into the container, and a GPU for transcoding: Intel Quick Sync, VAAPI or NVIDIA NVENC. Without a GPU, it transcodes on the processor, two at a time. No Plex Pass. |

People with the same audio track and quality share one stream. Four viewers with
the same choices need one stream, not four.

### Memory and disk

The video being played is kept until its stream ends, so that skipping back is
immediate.

| What is kept | Default | Setting |
|---|---|---|
| Video sent unchanged, in memory, all streams together | 6 GB | **Direct streaming memory** |
| The rest of it, on disk while it plays | About 11 GB an hour for a 25 Mbps film, 36 GB for an 80 Mbps one | The folder is `STREAM_CACHE_DIR` |
| Transcoded video, in memory, all streams together | 2 GB | **Transcoding memory** |
| Posters and other artwork, on disk | Up to 10 GB | **Artwork cache size** |

On a server with 8 GB of memory or less, lower both memory settings after you
install. See [Memory and disk for video](Configuration-Reference#memory-and-disk-for-video).

## Where people can watch

| Client | Support |
|---|---|
| Discord on Windows, macOS and Linux | Full |
| Discord in Chrome, Edge or another Chromium browser | Full |
| Discord in Firefox | Full. Firefox doesn't play HEVC, so it receives H.264. |
| Discord on iPhone, iPad and Android | Full, with a layout made for phones |

Each player tells Theater what its device can play, and receives a stream that
suits it.

## Next

→ Step 2: [HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy)
