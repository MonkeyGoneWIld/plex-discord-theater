# Streaming and Quality

This page explains what each viewer is sent, why a title is transcoded, and how to
choose limits that suit your upload speed.

## Three ways to play a title

| | Video | Sound | Work for your server |
|---|---|---|---|
| **Direct play** | As in the file | As in the file | Almost none |
| **Direct stream** | As in the file | Converted | Almost none |
| **Transcode** | Converted | As in the file, or converted | A GPU, or several processor cores |

Theater sends the original video whenever it can. It transcodes only for the
people who need it, and everyone else keeps the original.

To see which one you are getting, press **I** in the player for **Stats for nerds**.
The **Playback** row says it. Select the row to see the reason for a transcode. The
[Dashboard](Dashboard) shows the same for everybody.

## When a title is transcoded

| Reason | What you can do |
|---|---|
| The file's average bitrate is above your limit | Raise **Maximum direct streaming bitrate**, if your upload allows it |
| The viewer chose a lower quality | Nothing. It affects only them. |
| The device can't play the format, for example HEVC in Firefox | Use the Discord app |
| The device can't play 4K smoothly | Nothing. That viewer gets 1080p. |
| The file is H.264 with 10-bit colour | Nothing. Browsers don't play it. |
| A Blu-ray or DVD subtitle is on, with the Plex engine | Use the [FFmpeg engine](FFmpeg-Engine), which has the player draw it |
| A Blu-ray H.264 file with open GOPs, with the Plex engine | Use the FFmpeg engine |
| Plex takes Theater for a remote player | Add its network under [LAN Networks](Plex-Setup#let-plex-treat-theater-as-local) |
| Sending the title unchanged failed earlier | Restart the container to try again. Sometimes it is tried again by itself after 15 minutes. |
| The file is interlaced H.264, as in TV recordings | Nothing. The transcode removes the lines from the picture. |

Text subtitles don't cause a transcode, because each player draws them itself. The rare
exception is one that can't be read as text. It is burned in.

A transcode is in HEVC for devices that play it, otherwise in H.264. With the
FFmpeg engine, devices that decode AV1 in hardware can get AV1 for SDR titles, if your
server's GPU encodes it. You can turn both off under **Settings**, **Streaming**.

## One room, several streams

People with the same audio track and quality share one stream. Somebody with
another audio track, a lower quality or an older device gets a stream of their own.
Nobody else notices.

| | |
|---|---|
| Subtitles drawn by the player | Don't need a stream of their own |
| Choosing the same as the host again | Puts you back on the host's stream |
| Leaving with a stream of your own | It is kept for 15 seconds, in case you come back |
| Nobody has the player open | The stream stops after 5 to 10 minutes, and starts again when somebody returns |

### Discord's cache

Video travels through Discord's proxy, which keeps each piece for a short while.
When two viewers are served from the same place, the second one can have it from
there and not from you.

Theater finds out which viewers share a cache and has one of them load each piece
first. The dashboard shows how much this saves, as
[cache effectiveness](Dashboard#cache-effectiveness).

## Quality for each viewer

| Quality | What you get |
|---|---|
| **Original** | The file itself where possible, otherwise a transcode at your **Transcode bitrate** |
| **20**, **12**, **10**, **8** or **4 Mbps** | The file itself if it is smaller than that, otherwise a transcode at that bitrate. 4 Mbps is in 720p. |

When somebody's connection can't keep up, their own player suggests a lower quality
(**Buffering a lot?**). It asks after 12 seconds of stalls within three minutes, or
one long stall, and suggests the best quality that fits their connection. The host
and each viewer are asked separately, and only for themselves.

### 10-bit video

10-bit video is sent as it is to every device that plays it. If a device plays it
but keeps dropping frames, the player asks that viewer whether to switch to an
8-bit stream. It never switches by itself. HDR titles are shown in SDR after
switching. Everyone can change their choice on the Activity's home page, under **Settings**, **10-bit video**.

A device that can't decode a stream at all, or can't keep up with 4K, is moved to
one it can play without being asked.

## Choosing your bitrate limits

You find these under **Settings**, **Streaming**. A change applies to streams that
start afterwards.

| Setting | Default | What it does |
|---|---|---|
| **Maximum direct streaming bitrate** | 100 Mbps | A file with a higher average is transcoded |
| **Transcode bitrate** | 20 Mbps | The average bitrate of a transcode |
| **Peak transcode bitrate** | 200 Mbps | The highest a transcode goes in demanding scenes |

The defaults give the best picture and suit a fast connection. Otherwise, start
from the upload you can spare for each stream:

| Upload for each stream | Maximum direct streaming | Transcode | Peak transcode |
|---|---|---|---|
| 100 Mbps or more | 100 Mbps | 20 Mbps | 200 Mbps |
| 25 Mbps | 25 Mbps | 20 Mbps | 33 Mbps |
| 15 Mbps | 15 Mbps | 12 Mbps | 20 Mbps |
| 10 Mbps | 10 Mbps | 8 Mbps | 12 Mbps |
| 5 Mbps | 5 Mbps | 4 Mbps | 6 Mbps |

Only the average counts. A film with an average of 18 Mbps and short peaks of 60
Mbps is still sent unchanged under a limit of 25 Mbps, because players load ahead.

Lower limits mean more transcoding, so make sure your GPU is set up.

## Next

→ [FFmpeg Engine](FFmpeg-Engine)
