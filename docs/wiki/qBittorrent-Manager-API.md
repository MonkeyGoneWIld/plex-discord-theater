# qBittorrent Manager API

If you run qBittorrent on the same connection,
[plex-qbt-manager](https://github.com/MonkeyGoneWIld/plex-qbt-manager) can lower its
upload while people watch, and raise it again afterwards. Theater tells it how many
people watch each stream, what the stream needs, and whether the room is playing.

You need this page only if you use plex-qbt-manager.

## Connect them

1. Make up a long random key, for example with `openssl rand -hex 32`.
2. In Theater's dashboard, enter it under **Settings**, **Advanced**, **qBittorrent
   manager key**, and save.
3. Give the manager the same key and Theater's address:

   ```yaml
   services:
     plex-qbt-manager:
       image: ghcr.io/monkeygonewild/plex-qbt-manager:1.3.0
       environment:
         DYNAMIC_UPLOAD_ENABLED: "true"
         THEATER_URL: "http://plex-discord-theater:3725"
         THEATER_API_KEY: "the same key"
         THEATER_EXTRA_VIEWER_FACTOR: "0.1"
         THEATER_POLL_INTERVAL_SECONDS: "5"
         THEATER_TIMEOUT_SECONDS: "3"
         THEATER_STALE_SECONDS: "30"
   ```

4. Put both containers on the same Docker network, and start the manager again.

| Manager setting | Meaning |
|---|---|
| `THEATER_POLL_INTERVAL_SECONDS` | The shortest time between two questions |
| `THEATER_TIMEOUT_SECONDS` | How long to wait for an answer |
| `THEATER_STALE_SECONDS` | How long the last answer is trusted if Theater doesn't answer |
| `THEATER_SHARED_BASE` | What a stream with two or more viewers needs, as a multiple of its bitrate, before extra viewers are added. Default 1. |
| `THEATER_EXTRA_VIEWER_FACTOR` | What each viewer after the first adds. `0.1` is 10%. Default 0.1. |
| `THEATER_MAX_WEIGHT` | The most a stream can reserve, as a multiple of its bitrate. No limit by default. |
| `THEATER_BANDWIDTH_FACTOR` | An older way: the share of each viewer's bitrate to reserve. Used only while neither of the two settings above is set. |

The shared settings need plex-qbt-manager 1.3.0 or newer.

## How much is reserved

| Viewers on a stream | Upload reserved |
|---|---|
| None | What it was, for the manager's grace period, then nothing |
| One | The stream's bitrate |
| Two or more | The bitrate × `THEATER_SHARED_BASE` × (1 + `THEATER_EXTRA_VIEWER_FACTOR` × the viewers after the first) |

Later viewers cost less, because Discord's cache delivers part of the video to them.
Three streams of 20 Mbps with 3, 2 and 1 viewers reserve 24 + 22 + 20 = 66 Mbps with
the settings above. This way of counting is used once `THEATER_SHARED_BASE` or
`THEATER_EXTRA_VIEWER_FACTOR` is set. With neither, every viewer counts in full.

Only people with the player open count. Somebody who browses the library doesn't.

### Choose the values from your own figures

The dashboard's **Statistics** page shows under **Server upload** what was really
sent.

- **Relative to bitrate**, by number of viewers, is what the formula above should come
  to. If it says 1.2 for two viewers and 1.3 for three, set
  `THEATER_SHARED_BASE` to 1.1 and `THEATER_EXTRA_VIEWER_FACTOR` to 0.1.
- The **95th percentile** and the **busiest minute**, in MiB/s, help you choose the
  manager's `MIN_UPLOAD_MIB` and `MAX_UPLOAD_MIB`.

Watch for a few evenings first.

## Pauses and failures

- A pause in Discord starts the manager's grace period, although Plex keeps the stream
  running.
- If Theater doesn't answer for longer than `THEATER_STALE_SECONDS`, its streams count
  as needing nothing until it does.
- If Plex doesn't answer, the manager leaves qBittorrent as it is. After `PLEX_STALE_SECONDS`
  (120 by default) it turns qBittorrent's alternative speeds off, until Plex answers again.

Streams aren't counted twice. The manager matches each one to its row in Plex, and
uses Theater's figure where Plex has none or a misleading one.

## Reference

```text
GET /api/integrations/qbt-manager/state
Authorization: Bearer <the key>
```

| Answer | Meaning |
|---|---|
| 200 | The state, below |
| 401 | The key is wrong |
| 503 | No key is set in Theater, or Plex can't be reached |

At most 120 requests a minute are answered.

```json
{
  "schema_version": 1,
  "instance_id": "process-boot-uuid",
  "sequence": 1,
  "plex_server_id": "plex-machine-identifier",
  "delivery_mode": "direct_p2p",
  "streams": [{
    "room_id": "discord-activity-instance",
    "variant_id": "1:0",
    "hls_session_id": "hls-session-uuid",
    "plex_transcode_key": null,
    "rating_key": "42",
    "state": "playing",
    "state_revision": 1,
    "state_age_seconds": 12.5,
    "viewer_count": 3,
    "host_heartbeat_age_seconds": 2.5
  }]
}
```

- Every answer is complete. Streams of rooms that have closed are gone from it.
- `sequence` goes up with each answer, and starts again when `instance_id` changes,
  which is when Theater restarts.
- `bandwidth_kbps` is added where Theater knows better than Plex: for video sent
  unchanged, and for the [FFmpeg engine](FFmpeg-Engine).
- `delivery_mode` is always `direct_p2p`, for older managers that expect it.
- It contains no names, tokens or keys.

The [integration
document](https://github.com/MonkeyGoneWIld/plex-discord-theater/blob/main/docs/qbt-manager-integration.md)
has every detail. To see what the manager makes of it, set its `LOG_LEVEL` to `DEBUG`
and open its `/status` page.

## Next

→ [Updating and Backups](Updating-and-Backups)
