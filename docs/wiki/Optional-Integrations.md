# Optional Integrations

These services add information and buttons to the Activity. None of them is
required. What you don't connect simply isn't shown.

Enter them in the dashboard under **Settings**. They take effect when you save, and
**Test** checks each one except the qBittorrent manager key.

| Service | Adds | Setting | Under |
|---|---|---|---|
| [Plex Discover](#plex-discover) | Details of titles you don't have | **Plex account token** | Connection |
| [TMDB](#tmdb) | Collections, similar titles, pages for actors | **TMDB API key** | Titles and requests |
| [TheTVDB](#thetvdb) | Missing episodes numbered as in Sonarr | **TheTVDB API key** | Titles and requests |
| [Overseerr or Jellyseerr](#seerr) | **Request** buttons | **Seerr address** | Titles and requests |
| [plex-qbt-manager](qBittorrent-Manager-API) | A lower qBittorrent upload while people watch | **qBittorrent manager key** | Advanced |

Plex Discover and TMDB are worth setting up for everybody. Both are free.

## Plex Discover

Search finds titles outside your library. Opening one needs the Plex account
token, because Plex's online service doesn't accept the Plex token. Without it,
those pages have no description or cast.

To get it, see [Plex Setup](Plex-Setup#3-get-the-plex-account-token-recommended).

## TMDB

**Get a key:** create a free account at
[themoviedb.org](https://www.themoviedb.org/settings/api), open **Settings**,
**API**, and request a v3 API key.

- **Collections:** a film's page has a row with the name of its collection. It lists the
  whole collection and not only what you have.
- **More Like This** appears on title pages.
- Actors and directors get a page with their other work.
- [Cast in this scene](#cast-in-this-scene) recognizes more actors.

## TheTVDB

**Get a key:** [thetvdb.com](https://thetvdb.com/api-information), free.

Season pages show missing and upcoming episodes. TMDB and TheTVDB sometimes number
the same episode differently, and Sonarr goes by TheTVDB. With a key, a request is
for the episode Sonarr would download.

Leave **TheTVDB PIN** empty unless you have a subscriber key.

[Cast in this scene](#cast-in-this-scene) also uses its pictures of characters in
costume.

## Cast in this scene

> **This feature is CPU intensive.** The first time a title is played with it, the scan uses about
> two processor cores for about 25 minutes for a two hour film, up to four cores in the first
> minutes, and about 1 GB of memory, while people are watching. Only turn it on if your server
> has the resources to spare.

**Needs:** a processor with cores to spare. It is off until you turn it on under **Settings**,
**Features** in the dashboard. Each viewer then enables it for themselves in
[the player's menu](Using-the-Activity#cast-in-this-scene), for one session at a time. Nothing is scanned until somebody does.

The player shows which actors are in the current scene, and in anime which characters.
Nothing is scanned on a schedule: the server works it out the first time somebody plays a title, in two steps.

1. **Preview pictures.** The small [pictures](Plex-Setup#preview-pictures-on-the-seek-bar) Plex
   made for the seek bar give a first impression within seconds.
2. **The video.** While somebody is watching, the server reads the video itself a little ahead
   of them, two pictures of every second. This finds people in the dark, far away or on
   screen for a moment, and replaces the first impression. Somebody whose face was seen is
   recognized with their back to the camera as well, by their hair, hat or beard. If the video
   has subtitles for the hard of hearing in English, the names in them count too. When the
   film cuts back and forth between two places, the list changes with it.

The dashboard shows each scan while it runs and what it took, under
[Activity](Dashboard#activity) and [History](Dashboard#history).

The result is kept. If everyone leaves before the end, the scan stops there and goes on the
next time somebody plays the title.

A two hour film in 1080p takes about 25 minutes and two cores of a current desktop
processor, at a low priority, always with the part being watched first. It is done once
for each title. A 4K film takes longer, unless Plex also has the title in 1080p: then that
version is read. To spare a small server, choose **Preview thumbnails only** under **Scan**.
The scan then ends after the first step, in under a minute, and recognizes fewer actors.

### Anime

For anime, the list has the characters in the scene, and who voices each of them in the
language you are listening to. This needs no key.

- **Which title it is** comes from [anime-lists](https://github.com/Fribb/anime-lists), by the
  numbers Plex has of it. The characters, their pictures and their voices come from
  [AniList](https://anilist.co). Only titles somebody opens are asked for.
- **What the characters look like** from other sides comes from DeepGHS's
  [character_index](https://huggingface.co/datasets/deepghs/character_index), for the seven
  thousand best known ones. Only numbers are fetched, no pictures.
- **Subtitles** with a name beside each line, as many anime have, tell who is speaking.
- The first anime played fetches 195 MB of models into the data folder.

Leading characters are recognized best. Characters who look alike, for instance in the same
uniform, can be confused, and most minor characters are left out. Other animated titles are
not scanned: there is no list of what their characters look like.

The video is read from the [media folder](FFmpeg-Engine) if the container has it, and
otherwise from Plex over the network.

Actors are recognized by comparing faces with their photos. The server also recognizes
the place a scene plays in, so somebody stays on the list while the camera only shows their
back. All of this happens on your server, and no picture is sent anywhere. What helps:

| With | More actors are recognized because |
|---|---|
| Plex alone | There is one photo of each actor |
| A [TMDB key](#tmdb) | There are several photos, from different years |
| A [TheTVDB key](#thetvdb) | There are pictures of the characters, with costume and make-up |
| Every title you watch | How an actor looked in one title helps in the next |

No recognition is perfect. A name the server is not sure of is not shown, and somebody whose
face can't be seen anywhere in a scene, under a helmet for example, is usually missing from
it. If a name is wrong or missing, correct it once on the dashboard's [Cast](Dashboard#cast) page. The
correction also applies to the other episodes of the show.

## Seerr

**Needs:** [Overseerr](https://overseerr.dev/) or
[Jellyseerr](https://github.com/fallenbagel/jellyseerr), and the Plex account token.

1. Enter the **Plex account token** under **Connection**, if you haven't yet.
2. Enter the address of Overseerr or Jellyseerr under **Seerr address**, as the
   container reaches it, for example `http://192.168.1.20:5055`.
3. Save, and select **Test**.

Theater signs in to it with the account of the **Plex account token**, so no API key is
needed. If that is the [bot's own account](Plex-Setup#1-create-a-plex-account-for-the-bot),
add it in Overseerr or Jellyseerr first: under **Users**, select **Import Plex Users**, then
give it the **Request** permission, and **Auto-Approve** if requests shouldn't wait for you.

Every request is made from that account. Limits for each person don't apply, but the
dashboard's **Requests** page shows who asked.

See [Requesting Titles](Requesting-Titles) for what your viewers see.

## Ratings

IMDb, Rotten Tomatoes and TMDB ratings come from Plex. No key is needed. Titles
outside your library show them once the Plex account token is set.

## Next

→ [qBittorrent Manager API](qBittorrent-Manager-API)
