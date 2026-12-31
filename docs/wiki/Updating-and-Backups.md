# Updating and Backups

How to update Theater, go back to an earlier version, and keep your data safe.

## Update

```bash
docker compose pull
docker compose up -d
```

In a stack manager, pull the image and deploy the stack again. If your compose file
names a version, such as `:2.4.0`, change it first.

From source:

```bash
git pull
docker compose up -d --build
```

**While people watch:** you can update during a watch party. Every player goes on
with what it has loaded, reconnects, and continues on a new stream.

**Afterwards:** `docker compose ps` should show `healthy` within a minute. Anybody
who has the Activity open gets the new version when they close it and open it again.

### Updating from version 2.4.5 or earlier

Nothing has to be changed. Your settings, tokens and linked accounts stay as they are.

| What | What happens |
|---|---|
| **Linked Plex accounts** | The first time somebody opens the Activity, their history here is made the same as in their Plex account. Titles that are no longer watched in Plex are removed from it. See [How it stays in step](Personal-Plex-Sync#how-it-stays-in-step). |
| **Everybody else** | Their history isn't changed. |
| **Going back** | An earlier version works with the same data. |

### Updating from version 2.4.3 or earlier

Nothing has to be changed. Your settings and tokens stay as they are.

| What | What happens |
|---|---|
| **Cast in this scene** | New, and off. It is CPU intensive, so only turn it on if your server has resources to spare, under **Settings**, **Features**. The player's menu then has a **Cast** tab, where each viewer can enable it for a session. See [Cast in this scene](Optional-Integrations#cast-in-this-scene). |
| **Processor and memory** | Nothing is scanned until you turn it on and a viewer enables it. A title that is played for the first time then takes about two processor cores and 1 GB of memory until it has been scanned. |
| **Going back** | An earlier version ignores what was scanned. `cast.sqlite` and `models` in the data folder can be deleted. |

### Updating from version 2.4.2 or earlier

Nothing has to be changed. Your settings and tokens stay as they are.

| What | What happens |
|---|---|
| **Personal chats** | If they are limited to certain users or members, a session there now ends after 24 hours once somebody has joined who can't start it there. Change it, or turn it off, with **Session time limit in personal chats** under **Settings**, **Access**. See [How long a session can run](Access-Control#how-long-a-session-can-run). |
| **Servers with selected users** | Each can now have a time limit of its own. It is off until you turn it on. |
| **The two Plex tokens** | They are now called **Plex token** and **Plex account token**. If they are from your own account, [move to an account for the bot](Plex-Setup#moving-from-the-owners-account) to keep watch parties out of your watch history. |
| **Visits** | The new [Visits](Dashboard#visits) page also shows who opened the Activity before the update. Refusals, and whether the bot was added to a server, are recorded from the update on. |

### Updating from version 2.4.0 or earlier

Version 2.4.1 moves the settings into the dashboard. Your compose file and `.env`
keep working as they are, and nothing has to be done at once.

| What | What happens |
|---|---|
| **Settings** | The values in your compose file are saved to the dashboard when the new version first starts. You can then remove them from the file, except [those that belong to the container](Configuration-Reference#settings-that-stay-in-the-compose-file). |
| **The dashboard's password** | Taken over from `ADMIN_PASSWORD`. If you had none, the dashboard is now on, and the log has a setup code. Publish its port in the compose file if you haven't: `"3730:3730"`, or the port set as `ADMIN_PORT`. |
| **Ports** | The new defaults are 3725 and 3730. A compose file of your own goes on working: while `PORT` and `ADMIN_PORT` aren't set, the container also answers on 3000 and 3050. The compose file in the repository now uses the new ports. If you update with `git pull`, put `PORT=3000` in `.env` to keep the old one, or point your tunnel or proxy at 3725. |
| **Allowed servers** | If you had a list, **Restrict by server** is on, and personal chats stay off as before. See [Access Control](Access-Control). |

To move to the new ports, change the mapping to `"3725:3725"` and `"3730:3730"`. If the file
or `.env` sets `PORT` or `ADMIN_PORT`, remove those lines or change them to 3725 and 3730. Then
point your tunnel or proxy at 3725, and `THEATER_URL` of plex-qbt-manager too, if you
use it.

## Go back to an earlier version

Name the version in your compose file, for example
`ghcr.io/monkeygonewild/plex-discord-theater:2.4.0`, and run `docker compose up -d`.
Your data isn't changed. Settings you made only in the dashboard aren't known to
2.4.0 and earlier, so keep the values in your compose file until you are sure. Those
versions use the ports 3000 and 3050 unless `PORT` and `ADMIN_PORT` are set, and their
dashboard needs `ADMIN_PASSWORD`.

## Change a setting

Open the dashboard and select **Settings**. Changes take effect when you save.

Only ports, folders and the GPU are set in the compose file. After changing one of
those, run `docker compose up -d`. `docker compose restart` doesn't read the file
again.

## Back up

Three things can't be made again: your settings, linked Plex accounts and watch
history. Everything else is a cache.

1. Find the full name of the volume. It usually begins with the name of the folder
   your compose file is in:

   ```bash
   docker volume ls | grep app-data
   ```

2. Stop the container, save the volume, and start it again. Replace
   `theater_app-data` with the name from step 1:

   ```bash
   docker compose stop
   docker run --rm -v theater_app-data:/data -v "$PWD:/backup" alpine \
     tar -czf /backup/theater-data.tar.gz \
     --exclude=stream-cache --exclude=previews --exclude=subtitles-pgs \
     --exclude='thumb-cache.sqlite*' -C /data .
   docker compose start
   ```

This writes `theater-data.tar.gz` to the current folder, without the large caches.

> [!IMPORTANT]
> The file contains your Discord secret and Plex tokens. Keep it somewhere private,
> together with your compose file.

## Restore

```bash
docker compose stop
docker run --rm -v theater_app-data:/data -v "$PWD:/backup" alpine \
  sh -c "rm -rf /data/* && tar -xzf /backup/theater-data.tar.gz -C /data"
docker compose start
```

The caches fill again by themselves.

Restore `settings.json` and `plex-accounts.sqlite` together. The first holds the key
the second is encrypted with. Without it, everybody has to link their Plex account
again.

## Move to another machine

1. Back up on the old machine, and copy the backup and the compose file over.
2. On the new machine, run `docker compose up -d` once to create the volume, then
   restore into it.
3. With the [FFmpeg engine](FFmpeg-Engine), mount the library and the GPU there too.
4. Point your tunnel or domain at the new machine.

If the public address changes, update it in the Discord Developer Portal (the URL
mapping and the redirect) and in the dashboard.

## What is stored

Everything is in the data folder, `/data` in the container.

| File or folder | Holds | Back it up |
|---|---|---|
| `settings.json` | Every setting, with keys and tokens | **Yes** |
| `admin-auth.json` | The dashboard's password, in a form that can't be read back | **Yes** |
| `plex-accounts.sqlite` | Linked Plex accounts, encrypted | **Yes** |
| `watch-history.sqlite` | Watch history | **Yes** |
| `admin.sqlite` | The dashboard's history and visits | If you want to keep it |
| `cast.sqlite`, `models/` | Which actors are in which scene, with small pictures of the faces, and your corrections | If you corrected names |
| `sessions.sqlite`, `instances.sqlite`, `open-instances.sqlite` | Who is signed in, and what is open | No |
| `settings.copy.json` | A copy of the settings, used if the original is damaged | No |
| `detail-cache.sqlite`, `thumb-cache.sqlite` | Title details, posters and other artwork | No |
| `subtitles.sqlite`, `subtitles-pgs/`, `subtitle-fonts/` | Subtitles read from your files | No |
| `previews/` | Preview pictures made by the FFmpeg engine | No |
| `stream-cache/` | The video being played. Emptied at every start. | No |
| `cache-locations.json` | Which viewers share Discord's cache | No |
| `logs/` | The server's log | No |

### How much space it needs

| What | Up to | Setting |
|---|---|---|
| Artwork | 10 GB | **Artwork cache size** |
| Preview pictures (FFmpeg engine) | 20 GB | **Preview storage** |
| Picture subtitles (FFmpeg engine) | 2 GB | **Image subtitle storage** |
| Actors in scenes | 1 to 2 MB for each title. Up to 12 titles that were only partly scanned take 20 to 60 MB each | |
| Logs | 7 days, and 1.25 GB at the default file size | **Log retention**, **Maximum log file size** |
| The video being played | Depends on the films. See [Memory and disk for video](Configuration-Reference#memory-and-disk-for-video). | `STREAM_CACHE_DIR` |

The dashboard's **Caches** page shows what is used now.

## Next

→ [Troubleshooting](Troubleshooting)
