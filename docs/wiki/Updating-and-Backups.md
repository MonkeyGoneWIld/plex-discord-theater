# Updating and Backups

How to update the server, change its settings, roll back, and back up its
data.

## Update

### With the published image

```bash
docker compose pull
docker compose up -d
```

The `latest` tag always points to the newest release. If your compose file
pins a version, such as `2.0.0`, change it to the new version first.

### From source

```bash
cd plex-discord-theater
git pull
docker compose up -d --build
```

`--build` rebuilds the image, including the player that Discord loads.

### Updating from v2.4 or earlier

Your compose file and `.env` keep working as they are.

- **Settings** in them are saved to the dashboard's settings when the new
  version first starts. After that you can remove them from the compose file
  and change them in the dashboard. Only the
  [settings that belong to the container](Configuration-Reference#settings-that-stay-in-the-compose-file)
  stay.
- **The dashboard's password** is taken over from `ADMIN_PASSWORD`, which can
  then be removed as well. Without one, the dashboard is now on, and the log has
  a setup code for its first password. You sign in once more after the update.
- **The ports** are now 3725 and 3730 by default. While `PORT` and `ADMIN_PORT`
  aren't set, the container also answers on 3000 and 3050, so a file that maps
  those keeps working. To move, change the mapping to `"3725:3725"` and
  `"3730:3730"`, and point your proxy or tunnel, and plex-qbt-manager's
  `THEATER_URL`, at the new port.
- **Restricting access** to certain servers has a switch, **Restrict by server**.
  It is on after the update where there is a list of allowed servers already.
  Turning it off opens the Activity to every server; emptying the list doesn't.
  Each server can now also be restricted to users of its own.
- **Personal chats** stay off for a server that has a list of allowed servers,
  as before. Choose who can start it there under **Settings → Access**.

### After updating

1. Run `docker compose ps`. After about 30 seconds the container should show
   `healthy`. If it doesn't, see
   [Troubleshooting](Troubleshooting#the-container-is-unhealthy-or-keeps-restarting).
2. Ask anyone who had the Activity open to close it and open it again, which
   loads the new version.

Watch parties in progress carry on through a restart. Every player keeps
playing what it already holds, reconnects as soon as the server answers, and
moves onto a new stream without stopping. A player with little held, or a
restart that takes longer than what it holds, waits for the server and then
goes on where the room is. Sign-ins are stored for 24 hours and survive a
restart, so nobody has to authorize the Activity again.

## Change a setting

Open the [dashboard](Dashboard#settings) and select **Settings**. Changes take
effect as soon as they are saved, and rooms that are open carry on. Every
setting is described in the
[Configuration Reference](Configuration-Reference).

Ports, folders and the GPU are set in the compose file. After changing one,
recreate the container:

```bash
docker compose up -d
```

`docker compose restart` doesn't do this: it restarts the container as it was.

## Roll back

With the published image, set the previous version in your compose file, for
example `ghcr.io/monkeygonewild/plex-discord-theater:2.0.0`, then run
`docker compose up -d`.

From source:

```bash
git checkout v2.0.0
docker compose up -d --build
```

The data volume isn't changed by either. Back it up before updating if you
may want to roll back.

## What the server stores

Everything is in the data folder, `/data` in the container. The compose file
keeps it in the `app-data` volume.

| File or folder | Holds | Back it up |
|---|---|---|
| `settings.json` | Every setting, API keys and tokens included. Only the server's own user can read it. | Yes |
| `settings.copy.json` | The same again, used if `settings.json` can't be read | No: written with it |
| `admin-auth.json` | The dashboard's password, as a hash | Yes |
| `plex-accounts.sqlite` | Linked Plex accounts, with their tokens encrypted | Yes |
| `watch-history.sqlite` | The Activity's watch history and history settings | Yes |
| `instances.sqlite` | Each Activity window's channel and host | Optional |
| `open-instances.sqlite` | What allowed users have started in other servers and chats, and when | Optional |
| `cache-locations.json` | Which Cloudflare locations share Discord's cache | No: found out again |
| `sessions.sqlite` | Sign-ins, each valid for 24 hours | Optional |
| `admin.sqlite` | The dashboard's history: plays, viewers, streams, launches, requests | Optional |
| `detail-cache.sqlite` | Title details from Plex Discover, TMDB and TVDB | No: cache warming rebuilds it |
| `thumb-cache.sqlite` | Artwork, up to 10 GB unless you change it | No: fetched again when needed |
| `subtitles.sqlite` | Text subtitles read out of media files | No |
| `previews/` | Seek-bar previews made by the FFmpeg engine, up to 20 GB unless you change it | No |
| `subtitles-pgs/` | Picture subtitles read out of media files by the FFmpeg engine, up to 2 GB unless you change it | No |
| `subtitle-fonts/` | Fonts read out of media files for styled subtitles | No |
| `stream-cache/` | The video being played, while it plays | No: emptied at every start |
| `diagnose/` | Reports from the FFmpeg diagnosis script | No |
| `logs/` | The server's logs | No |

Rooms are kept in memory and aren't stored.

The server tidies the folder a minute after it starts and then once a day. It
deletes diagnosis reports older than 14 days, picture subtitles nobody has
played for 60 days, and empty folders left in the stream cache.

### Logs

The server writes a log file per day. A file that reaches 64 MB continues in a
new one, and logs are kept for 7 days. Both can be changed under **Settings →
Logs**. To copy the logs out of the container:

```bash
docker cp plex-discord-theater:/data/logs ./logs
```

### Disk space

Streams are the largest use of disk. Video sent unchanged is kept in memory up to
6 GB for all streams together, and on disk after that, at about 11 GB an
hour for a 25 Mbps film and 36 GB for an 80 Mbps one. The FFmpeg engine writes its streams to the same
folder. Each stream's files are removed when it ends. If the data volume is on
a small or slow disk, move them to an SSD with `STREAM_CACHE_DIR`; see
[Memory and disk for video](Configuration-Reference#memory-and-disk-for-video).

To see how much the volume uses:

```bash
docker system df -v | grep app-data
```

## Back up

The data that can't be rebuilt is your settings, linked Plex accounts and
watch history. The rest is cache. This backup leaves out the largest caches.

1. Find the volume's full name. Compose adds the project name, which is usually
   the name of the folder that holds the compose file:

   ```bash
   docker volume ls | grep app-data
   ```

2. Stop the server, archive the volume, and start the server again. Replace
   `theater_app-data` with the name from step 1:

   ```bash
   docker compose stop
   docker run --rm -v theater_app-data:/data -v "$PWD:/backup" alpine \
     tar -czf /backup/theater-data.tar.gz \
     --exclude=stream-cache --exclude=previews --exclude=subtitles-pgs \
     --exclude='thumb-cache.sqlite*' -C /data .
   docker compose start
   ```

This writes `theater-data.tar.gz` to the current folder.

Keep the backup somewhere private: it holds your Discord secret and Plex tokens.
Keep a copy of your compose file with it.

> [!IMPORTANT]
> Linked Plex tokens are encrypted with the
> [**Account link key**](Configuration-Reference#advanced), or, when that isn't
> set, with the Discord client secret. Both are in `settings.json`, so restore it
> together with `plex-accounts.sqlite`. With a different value the tokens can't be
> read, and everyone has to link their Plex account again.

## Restore

```bash
docker compose stop
docker run --rm -v theater_app-data:/data -v "$PWD:/backup" alpine \
  sh -c "rm -rf /data/* && tar -xzf /backup/theater-data.tar.gz -C /data"
docker compose start
```

The caches left out of the backup fill again as they are used.

## Move to another machine

1. Back up the data volume on the old machine.
2. Copy the backup and your compose file to the new machine.
3. On the new machine, run `docker compose up -d` once to create the volume,
   then restore the backup into it.
4. For the [FFmpeg engine](FFmpeg-Engine#set-it-up), mount the library and GPU
   again on the new machine.
5. Point your domain or tunnel at the new machine.

If the public address changes, update the URL mapping in the Discord Developer
Portal, and **Public address** in the dashboard.

## Next

→ [Dashboard](Dashboard)
