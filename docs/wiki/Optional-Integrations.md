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

## TheTVDB

**Get a key:** [thetvdb.com](https://thetvdb.com/api-information), free.

Season pages show missing and upcoming episodes. TMDB and TheTVDB sometimes number
the same episode differently, and Sonarr goes by TheTVDB. With a key, a request is
for the episode Sonarr would download.

Leave **TheTVDB PIN** empty unless you have a subscriber key.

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
