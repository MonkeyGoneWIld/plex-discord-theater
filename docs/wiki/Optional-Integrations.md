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

**Needs:** Plex's [preview pictures](Plex-Setup#preview-pictures-on-the-seek-bar), which
are also shown on the seek bar. On from the start, under **Settings**, **Features**.

The player shows which actors are on screen. Nothing is scanned on a schedule: the first
time somebody plays a title, the server looks at its preview pictures, beginning with the
scene the viewers are at. A two hour film takes about half a minute on a current desktop
processor and longer on a small server. The result is kept.

Actors are recognized by comparing faces with their photos. This happens on your
server, and no picture is sent anywhere. What helps:

| With | More actors are recognized because |
|---|---|
| Plex alone | There is one photo of each actor |
| A [TMDB key](#tmdb) | There are several photos, from different years |
| A [TheTVDB key](#thetvdb) | There are pictures of the characters, with costume and make-up |
| Every title you watch | How an actor looked in one title helps in the next |

No recognition is perfect. A name the server is not sure of is not shown. If one is
wrong or missing, correct it once on the dashboard's [Cast](Dashboard#cast) page. The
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
