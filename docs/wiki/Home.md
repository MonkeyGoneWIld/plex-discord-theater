# Plex Discord Theater

Plex Discord Theater lets a group watch your Plex library together inside
Discord. One person hosts, playback stays in step for everyone, and each viewer
chooses their own audio track, subtitles and quality.

![A watch party running inside Discord](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/player.jpg)

It runs as one Docker container beside your Plex server. The people who watch
need only Discord. They don't need a Plex account, and there is nothing for them
to install.

## Where to start

| You want to | Start with |
|---|---|
| Set up your own server | [Requirements](Requirements), the first of six steps |
| Join somebody's watch party | [Using the Activity](Using-the-Activity) |
| Look after a server that is already running | [Dashboard](Dashboard) |
| Solve a problem | [Troubleshooting](Troubleshooting) |
| Find a quick answer | [FAQ](FAQ) |

## Set up in six steps

Follow these pages in order. Each one ends with a link to the next.

| Step | Page | What you do there |
|---|---|---|
| 1 | [Requirements](Requirements) | Check your server, your network and your upload speed |
| 2 | [HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy) | Choose the public address Discord will use |
| 3 | [Discord Application Setup](Discord-Application-Setup) | Create the Discord application and add your viewers |
| 4 | [Plex Setup](Plex-Setup) | Make a Plex account for the bot, get its tokens and check a few Plex settings |
| 5 | [Installation](Installation) | Start the container and enter everything in its dashboard |
| 6 | [First Launch](First-Launch) | Open the Activity in Discord and play something |

## How it works

```mermaid
flowchart LR
  V["Viewers in Discord"] <--> P["Discord's proxy and cache"]
  P <--> T["Theater, your container"]
  T <--> X["Your Plex server"]
```

1. Somebody opens the Activity in a Discord channel. Everyone who opens it in the
   same channel joins the same room.
2. The host chooses a title. Theater asks Plex for it and sends the video to
   everyone in the room through Discord.
3. Theater keeps the room in step. When the host pauses, everyone stops on the
   same frame.

Your Plex token stays in the container. It never reaches a viewer.

## Words used in this wiki

| Word | Meaning |
|---|---|
| **Theater** | This project: the container you run |
| **The Activity** | What people open in Discord to browse and watch |
| **The dashboard** | Theater's own web page, for its owner. Every setting is there. |
| **Room** | Everyone who has the Activity open in the same channel |
| **Host** | The person who controls what the room watches |
| **Stream** | One version of the video being sent. People with the same choices share one. |
| **Direct play**, **direct stream** | The video is sent exactly as it is in the file. With direct stream, only the sound is converted. |
| **Transcode** | The video is converted first, because a device can't play the original or needs a lower bitrate |

## All pages

| Set up | Watch |
|---|---|
| [Requirements](Requirements) | [Using the Activity](Using-the-Activity) |
| [HTTPS and Reverse Proxy](HTTPS-and-Reverse-Proxy) | [Roles and Permissions](Roles-and-Permissions) |
| [Discord Application Setup](Discord-Application-Setup) | [Personal Plex Sync](Personal-Plex-Sync) |
| [Plex Setup](Plex-Setup) | [Requesting Titles](Requesting-Titles) |
| [Installation](Installation) | |
| [First Launch](First-Launch) | |

| Manage | Help and reference |
|---|---|
| [Dashboard](Dashboard) | [Troubleshooting](Troubleshooting) |
| [Access Control](Access-Control) | [FAQ](FAQ) |
| [Streaming and Quality](Streaming-and-Quality) | [Configuration Reference](Configuration-Reference) |
| [FFmpeg Engine](FFmpeg-Engine) | [Local Development](Local-Development) |
| [Optional Integrations](Optional-Integrations) | |
| [qBittorrent Manager API](qBittorrent-Manager-API) | |
| [Updating and Backups](Updating-and-Backups) | |

> [!WARNING]
> This project was built primarily with AI assisted tooling and has not had an
> external security review. Run it on hardware you control, for people you know,
> and don't offer it as a public service.
