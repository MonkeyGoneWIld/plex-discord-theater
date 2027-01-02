# FFmpeg Engine

By default, Plex converts video when something has to be converted. With the FFmpeg
engine, the Theater container does this itself, straight from your files. Plex still
provides the library, and steps in for the few streams the engine can't make.

It is optional, and one setting switches between the two at any time. The image is the
same for both.

## Is it for you?

| | Plex engine (default) | FFmpeg engine |
|---|---|---|
| Setting it up | Nothing to do | Your library and a GPU have to be mounted into the container |
| Hardware transcoding | Needs Plex Pass | Doesn't need Plex Pass |
| Sent unchanged | H.264, HEVC | H.264, HEVC, AV1, VP9 |
| Blu-ray and DVD subtitles | Have to be burned in, which transcodes the video | Drawn by the player. The video stays as it is. |
| HDR in a transcode | Becomes SDR | Stays HDR |
| Skipping ahead | Can start the stream again | Usually at once, because the film is made ahead |
| Preview pictures on the seek bar | Where Plex has made them | Also made for titles that have none, when you open them |
| Surround sound a device can't play | Stereo | 5.1 |

If your viewers mostly watch files that are sent unchanged, the Plex engine is enough.

## What you need

- **Your library, mounted read only.** At the same path as in Plex, or at another one
  that you [map](#2-tell-it-where-the-files-are). Without the mount, FFmpeg reads files
  from Plex over the network. That works, but skipping is slower.
- **A GPU for transcodes:** Intel Quick Sync, VAAPI (AMD and Intel) or NVIDIA NVENC.
  Without one, transcodes run on the processor, in H.264, two at a time. Video sent
  unchanged needs no GPU.
- **Disk space for what is playing:** about 11 GB an hour for a 25 Mbps film, and 36 GB
  for an 80 Mbps one. It is deleted when the stream ends.

FFmpeg, Intel's drivers and subtitle fonts are part of the image. Intel Quick Sync is
the best tested. VAAPI on AMD, and NVENC, are supported and less tested.

## Set it up

### 1. Mount the library and the GPU

Add both to the compose file:

```yaml
services:
  plex-discord-theater:
    image: ghcr.io/monkeygonewild/plex-discord-theater:latest
    devices:
      - /dev/dri:/dev/dri
    volumes:
      - app-data:/data
      - /mnt/media:/data/media:ro
```

Then run `docker compose up -d`. If Docker runs inside a virtual machine or a Proxmox
container, pass the GPU through to it first.

**For NVIDIA**, install the NVIDIA Container Toolkit on the host, and use this in place
of `devices`:

```yaml
    runtime: nvidia
    environment:
      NVIDIA_VISIBLE_DEVICES: "all"
      NVIDIA_DRIVER_CAPABILITIES: "compute,video,utility"
```

### 2. Tell it where the files are

Theater opens each file at the path Plex has for it. If the library is mounted at
another path here, add a pair under **Settings**, **FFmpeg engine**, **Library paths**:

| Path in Plex | Path in this container |
|---|---|
| `/media/movies` | `/data/media/movies` |
| `/media/tv` | `/data/media/tv` |

If both containers use the same paths, leave it empty. To check every library:

```bash
docker exec -it plex-discord-theater node scripts/diagnose-ffmpeg.mjs paths
```

It says which libraries it can read, and suggests a pair for those it can't.

### 3. Turn it on

Under **Settings**, **FFmpeg engine**, set **Playback engine** to **FFmpeg, in this
container** and save. For NVIDIA, also set **Hardware encoding** to **NVIDIA NVENC**.

The GPU is tested at once. See what it found:

```bash
docker compose logs | grep 'playback engine'
```

| The line says | Meaning |
|---|---|
| `re-encodes on Intel QSV …`, `VAAPI …` or `NVIDIA NVENC …` | The GPU works |
| `… Dolby Vision 5 goes to Plex` | The GPU works, but films in Dolby Vision profile 5 are left to Plex. This is always so with NVIDIA. |
| `CPU (no /dev/dri/renderD128 …)` | The GPU isn't mounted into the container |
| `CPU (… didn't encode …)` | The GPU is there, but its test failed. See [Troubleshooting](Troubleshooting#transcodes-run-on-the-processor). |
| `ffmpeg wanted … but not found` | Pull the current image, and remove `FFMPEG_PATH` if you set it |

Titles that are already playing keep the engine they started with.

## See it at work

- **In the player,** press **I** and select **Playback** to open it. **Engine** says
  `ffmpeg` or `Plex`. If a stream was left to Plex, **Fallback** gives the reason.
- **On the dashboard,** each stream shows its engine, how fast it is made, and what it
  uses of the GPU.
- **In the log,** each transcode ends with a line such as
  `gpu=video 34%, render 12% … cpu=0.4 cores`. `gpu=none` means the processor did it.
  Go by this line. `intel_gpu_top` can show an idle GPU while it encodes.

## How it treats your files

### Sound

Opus, FLAC, AC3 and EAC3 are sent unchanged to devices that play them. Other surround
sound becomes 5.1 AAC, and 7.1 becomes 7.1 in Opus where the device plays it. Set
**Audio conversion** to **Stereo** if you prefer stereo.

### Subtitles

| Subtitle | What happens |
|---|---|
| Text (SRT, ASS, WebVTT) | Read from the file and drawn by each player |
| Pictures in the file (PGS, VobSub, DVB) | Taken out of the film once, and drawn by each player |
| VobSub beside the file | Burned in, which transcodes the video for that viewer |

### Seek bar previews

When somebody opens a title that has no preview pictures in Plex, the engine makes them:
one small picture for every 2 seconds, at the lowest priority. They are kept, so each
file is done once. The first viewer of a long film may wait a minute or two for them.
**Preview storage** limits their size to 20 GB. They are made only for files that
Theater can read from the mounted library, not for files it reads through Plex.

### HDR

| The viewer | Sees |
|---|---|
| Has an HDR screen | HDR, also in a transcode |
| Has an SDR screen | The same stream. The player converts it, and nothing is transcoded. HLG is the exception: the server converts it to SDR. |
| Has a device that can't play HEVC | SDR |
| Has a picture subtitle burned in | SDR |

If HDR looks too dark or too bright on ordinary screens, change **HDR brightness on SDR
displays**. The default, 200, is the brightest. A higher value gives a darker picture.
If it is too dark at 200, set **HDR on SDR displays** to **Converted by this server**.
That gives those viewers a transcode of their own, with the curve under **Tone
mapping**.

Dolby Vision plays with the right colours. Profile 5 needs an Intel or AMD GPU with
OpenCL. Otherwise, Plex makes the stream, and its colours are wrong. Players show Dolby
Vision as HDR10 or SDR.

### Devices that can't keep up

A player that keeps dropping frames moves by itself to a lighter version: from AV1 to
HEVC, or from 8-bit HEVC to H.264. It remembers this for two weeks, or longer if it
happens again. To undo it sooner, open **Settings** on the Activity's home page and
select **Use the original** under **Playback on this device**. For 10-bit video, it [asks
the viewer](Streaming-and-Quality#10-bit-video) first.

## When Plex makes a stream after all

The engine leaves single streams to Plex, while others in the room stay on it. The reason
is in the player's statistics and in the log.

| Reason | Explanation |
|---|---|
| All transcodes are in use | **Maximum concurrent transcodes** is reached. Video sent unchanged doesn't count. |
| The file was replaced | Its size isn't what Plex has. It is used again once Plex has scanned it. |
| The tracks don't match | The file has other tracks than Plex lists |
| The file can't be read | Neither from the mount nor from Plex. Plex may still manage. |
| Dolby Vision profile 5 without OpenCL, and always with NVIDIA | The engine can't convert its colours there |
| A subtitle that must be burned in isn't ready | It is being read, and is used the next time |
| It failed twice in 15 minutes | Plex takes the title for the next 15 minutes |

## Plex's own dashboard, Tautulli and Tracearr

Theater tells Plex about the streams it makes, so they appear there under the account of
the Plex token.

- Plex calls them **Direct Play**, even if they are transcoded. It doesn't know better.
- They can't be stopped there. Stop them in the Activity.
- A room is one entry, also with several streams.
- A title with more than one version, such as 1080p and 4K, shows the one that is playing.

**Report streams to Plex** turns this off.

## Diagnosis

```bash
docker exec -it plex-discord-theater node scripts/diagnose-ffmpeg.mjs <command>
```

| Command | Checks |
|---|---|
| `gpu` | FFmpeg, the GPU and its permissions, with test encodes |
| `paths` | Whether each library can be read |
| `file --rating-key <id>` | What would happen with one title |
| `rate --rating-key <id>` | Quality settings compared on one title |
| `plex-visibility --rating-key <id>` | Whether the streams appear in Plex |
| `all` | `gpu` and `paths`, one after the other |

Reports are saved to `/data/diagnose`. The ID is the number after `metadata%2F` in the
address of the title in Plex Web.

## Settings

All of them are under **Settings**, **FFmpeg engine**, and none needs changing to begin
with. The [Configuration Reference](Configuration-Reference#ffmpeg-engine) lists every
one with its default. These are the most useful:

| Setting | Change it when |
|---|---|
| **Stream preparation** | Disk space is short. Enter how many seconds to make ahead, for example 600. Skipping further takes longer then. |
| **Maximum concurrent transcodes** | Your GPU can do more than 6, or fewer |
| **GPU decoding** | Some files fail on the GPU. Turn it off to decode on the processor. |
| **Audio conversion** | You prefer stereo |

## Going back

Set **Playback engine** to **Plex** and save.

## Next

→ [Optional Integrations](Optional-Integrations)
