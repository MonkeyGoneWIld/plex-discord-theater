# Optional Integrations

These services add information and features to the Activity. All of them are
optional: anything you don't configure hides its row, tab or button, and
nothing else is affected. They are set in the [dashboard](Dashboard#settings)
under **Settings → Titles and requests**, except the Plex account token, which
is under **Connection**, and the qBittorrent manager's key, under **Advanced**.
Each takes effect as soon as it is saved.

| Integration | Setting | Adds | Set it up when |
|---|---|---|---|
| [Plex Discover](#plex-discover) | **Plex account token** | Pages for titles outside your library | Always |
| [TMDB](#tmdb) | **TMDB API key** | Collections, **More Like This**, and cast and crew pages | Always; the key is free |
| [TVDB](#tvdb) | **TheTVDB API key** | Missing-episode lists numbered as Sonarr numbers them | You use Sonarr |
| [Seerr](#seerr) | **Seerr address** | **Request** buttons | You run Overseerr or Jellyseerr |
| [qBittorrent manager](qBittorrent-Manager-API) | **qBittorrent manager key** | Upload limits that follow the room | You run plex-qbt-manager |

## Check what is on

```bash
docker compose logs plex-discord-theater | grep Config
```

```text
[Config] ✓ TMDB   ✓ TVDB   ✓ Requests   ✓ Discover   …
```

`✓` means configured; `·` means not configured. The line is written again when
one of them changes. **Test** beside a setting tries the service itself.

## Plex Discover

**Setting:** Plex account token (`PLEX_ACCOUNT_TOKEN`)

Search covers both your library and Plex Discover. Opening a title that isn't
in your library needs the owner's plex.tv account token, because Plex's online
services reject the server token. Without it, those pages have
no description or cast.

See [Plex Setup](Plex-Setup#get-the-account-token) to get the token.

## TMDB

**Setting:** TMDB API key (`TMDB_API_KEY`) ·
**Get a key:** [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api), free

- **Also in this collection** lists a film's whole collection. Titles you
  don't have are marked **Not in library**, and can be requested when Seerr is
  set up. Without a key, the row lists only titles you have.
- **More Like This** lists TMDB's recommendations, titles you have first.
  Without a key, the row is hidden.
- **Cast and crew pages** list each person's titles in your library first,
  followed by the rest of their filmography.

To get a key, create a free TMDB account, open **Settings → API**, and
request a v3 API key. Approval for personal use is usually immediate.

## TVDB

**Settings:** TheTVDB API key (`TVDB_API_KEY`), and TheTVDB PIN (`TVDB_PIN`) for a subscriber key ·
**Get a key:** [thetvdb.com/api-information](https://thetvdb.com/api-information), free

Season pages list the episodes you're missing and the ones not yet aired. TVDB
provides that list in the same numbering Sonarr uses. Without TVDB, the list
comes from TMDB, whose season numbering differs from Sonarr's for some shows,
so a missing episode can appear in the wrong season and a request for it can
fail.

A free project key needs no PIN. A subscriber key also needs **TheTVDB PIN**.

## Ratings

IMDb, TMDB and Rotten Tomatoes critic and audience ratings come from Plex's own
metadata, for films and for episodes. No key is needed. For titles outside
your library, set the Plex account token.

## Seerr

**Setting:** Seerr address (`SEERR_URL`) ·
**Needs:** [Overseerr](https://overseerr.dev/) or
[Jellyseerr](https://github.com/fallenbagel/jellyseerr), and the Plex account token

Adds **Request** buttons to titles that aren't in your library. The server
signs in to Seerr as you, with the Plex account token, so no Seerr API key is
needed. Without the account token it tries the server token, which plex.tv
normally rejects, so set both.

Every request is made from your Seerr account, so Seerr can't tell which
Discord user asked, and per-user request limits don't apply.

See [Requesting Titles](Requesting-Titles) for how viewers use it.

## Next

→ [qBittorrent Manager API](qBittorrent-Manager-API)
