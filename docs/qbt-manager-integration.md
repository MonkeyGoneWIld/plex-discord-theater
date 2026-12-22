# qBittorrent upload budgeting

Use this branch with `plex-qbt-manager` branch `feature/ffmpeg-bandwidth`, which
budgets the streams the ffmpeg engine makes and the Direct Stream copies
Theater measures (see below). An older manager ignores the keys those streams
carry: it takes Plex's figure for every Plex stream, Direct Stream copies
included, and has nothing to budget an ffmpeg stream by.
Both services should share the internet connection whose upload is being budgeted.

Set **qBittorrent manager key** in Theater's dashboard (Settings, Advanced; `QBT_MANAGER_API_KEY` in the environment) to a long random secret. Set the manager's
`THEATER_API_KEY` to the same value and `THEATER_URL` to Theater's server URL,
for example `http://plex-discord-theater:3725` on a shared Docker network.
Use HTTPS if the connection crosses an untrusted network. Restart the manager
after changing its environment settings. An empty Theater key disables the endpoint.

The manager also accepts:

```dotenv
DYNAMIC_UPLOAD_ENABLED=true
THEATER_EXTRA_VIEWER_FACTOR=0.1
THEATER_POLL_INTERVAL_SECONDS=5
THEATER_TIMEOUT_SECONDS=3
THEATER_STALE_SECONDS=30
```

The weighting applies **only to variants with at least two viewers**. A
single-viewer variant always reserves one stream's bandwidth. Discord's proxy
caches each segment for the other viewers it serves, so later viewers of a
variant often cost less. With
`THEATER_SHARED_BASE` or `THEATER_EXTRA_VIEWER_FACTOR` set (a manager newer
than v1.2.5), a shared variant reserves
`bandwidth × base × (1 + factor × (viewers − 1))`, at most
`bandwidth × THEATER_MAX_WEIGHT`. For three 12 Mbps variants with 3, 2 and 1
viewers, base 1 and factor 0.1 give `12×1.2 + 12×1.1 + 12 = 39.6 Mbps`. With
neither set, `THEATER_BANDWIDTH_FACTOR` is used as before: factor 0.8 gives
`12×3×0.8 + 12×2×0.8 + 12 = 60 Mbps`. The manager adds ordinary remote Plex
bandwidth, applies its global `BANDWIDTH_MULTIPLIER`, and converts Mbps to MiB/s
for the upload budget. Viewer counts measure connected users with the player
open, including host and buffering viewers; browsing/voice-only users do not
count. Counts are per audio/subtitle variant, not per room total.

The weighting is an estimate, not measured traffic; it can be tuned
independently of the global bandwidth multiplier.

The manager obtains account identity and bandwidth from Plex with its existing
token. It matches the real Plex server ID and exact HLS session ID or transcode
key before filtering LAN sessions. It replaces the matched Plex reservation,
so the bot is not counted twice; ordinary streams by the same Plex account are
still counted. No manual account mapping is required.

Pauses are taken from Theater's room transport state. Plex's intentional
keep-playing timeline behavior is unchanged. Transport revisions and monotonic
state age survive repeated pause/resume cycles between manager polls. Host
heartbeats acknowledge the last transport revision applied to the video element;
stale heartbeats cannot undo a newer cohost pause. Older clients remain supported
by a matching-state acknowledgment fence after cohost commands.

The manager holds paused bandwidth for its pause grace, and zero-viewer bandwidth
for its stop grace. A stale Theater connection selects the minimum upload budget
while Plex remains reachable. A Plex outage instead freezes qBittorrent settings
until `PLEX_STALE_SECONDS` (default 120), then disables alternative mode without
changing its saved upload preference. Both recover automatically.

## Private protocol

`GET /api/integrations/qbt-manager/state` requires `Authorization: Bearer <key>`.
It is read-only, has its own 120-requests/minute rate limit, uses no browser
session, and sends `Cache-Control: no-store`. An unset key or unavailable initial
Plex server identity returns 503; a wrong key returns 401. The real authenticated
Plex server identity is cached for this process's lifetime; restart Theater if
you change its Plex server. No Plex token, integration key or viewer user list
is included in snapshots.

Schema version 1:

```json
{
  "schema_version": 1,
  "instance_id": "process-boot-uuid",
  "sequence": 1,
  "plex_server_id": "real-plex-machine-identifier",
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

Live paused and zero-viewer variants remain in the full snapshot. Removed rooms
disappear. Sequence increases on every response and resets with a new boot UUID.
State age changes only on actual playing/paused transitions; heartbeat age has
its own clock. A transcode key can be null until Plex's manifest resolves it.

### Streams made by the ffmpeg engine

With `PLAYBACK_ENGINE=ffmpeg`, a stream the ffmpeg engine makes, copy or
re-encode alike, carries four more keys. They are optional and additive: the
schema stays version 1, Plex re-encodes carry none of them, and a manager
that predates them ignores them. Plex can't budget these streams itself: it
lists one, when told of it, as Direct Play at the file's bitrate, with no
Session id and no bandwidth.

```json
{
  "room_id": "discord-activity-instance",
  "variant_id": "0:0",
  "hls_session_id": "hls-session-uuid",
  "plex_transcode_key": null,
  "rating_key": "42",
  "state": "playing",
  "state_revision": 1,
  "state_age_seconds": 12.5,
  "viewer_count": 3,
  "host_heartbeat_age_seconds": 2.5,
  "engine": "ffmpeg",
  "bandwidth_kbps": 8450,
  "bandwidth_source": "measured",
  "plex_client_id": "plex-discord-theater-first-hls-session-uuid"
}
```

- `engine` is `"ffmpeg"`, present only on these streams.
- `bandwidth_kbps` is what one viewer of the variant downloads, in kbps
  (1 kbps = 1000 bit/s), one figure for the whole stream, as Plex gives one for
  each of its own: a copy's file average, or a re-encode's video target plus
  its audio. An integer from 1 to 10000000. It doesn't follow the film's
  bitrate as it plays, so the manager has no reason to keep changing
  qBittorrent's limit.
- `bandwidth_source` is `"target"` for that. When Plex doesn't know a copy's
  file bitrate, it is `"measured"`: the average of the first 30 s the run
  makes, kept for the rest of the run. Both keys are left out until then.
- `plex_client_id` is the `X-Plex-Client-Identifier` the stream is reported
  to Plex under (`FFMPEG_REPORT_TO_PLEX`, on by default):
  `plex-discord-theater-<the stream's first session id>`, unchanged across
  seeks. Plex's `/status/sessions` row for the stream has it as
  `Player@machineIdentifier`. `null` with reporting off, or before the stream's
  first report.

The manager reserves `bandwidth_kbps` times the variant's viewer weight for
such a stream, with the usual delivery mode, pause, zero-viewer and stop-grace
handling, without a Plex session match and without marking the Theater
uncertain for lacking one. It claims every Plex row whose player is
`plex_client_id`, so that row is not counted again, and takes the account
from it when there is one. An ffmpeg stream without `bandwidth_kbps` is matched
against Plex as before, and counts as nothing while nothing matches it.

A stream whose session has stopped before its next one is announced carries
`engine` and `plex_client_id` but no `bandwidth_kbps` or `bandwidth_source`. A
host alone on its variant stops the old session first when it seeks or its
player recovers, and the room stays on the stopped session until the new one
plays, typically half a second to three. Plex goes on listing the stream's row
until it is reported stopped, 15 s on, and the two keys stay until then; after
that, or with reporting off, the stream carries none of the four. The manager
keeps the bandwidth it already had for that session, or matches it against
Plex as before, and still claims the row. The next poll has the new session.
The same two keys are sent, for those 15 s at most, when a seek's new run
fails to start and Plex makes that session instead: the stream is then Plex's,
labelled `ffmpeg`, and matched against Plex by its session as any other, so
only the label is off.

A Direct Stream copy (Plex's video copied, measured by Theater) also carries,
additively and still schema version 1:

```json
{ "engine": "plex", "bandwidth_kbps": 2400, "bandwidth_source": "measured" }
```

`bandwidth_kbps` is what one viewer downloads, one figure for the whole
stream, as Plex gives one for each of its own: the file's average
(`bandwidth_source: "target"`). When Plex doesn't know the file's bitrate, it
is the average of the first 30 s Theater measures (`"measured"`), kept for
the rest of the stream; until then the keys are left out. The figure doesn't
follow the film's bitrate as it plays, so the manager has no reason to keep
changing qBittorrent's limit. Plex's own
figure for a copy is how fast it hands Theater the segments over the LAN (121
Mbps for a 1 to 5 Mbps film on 18 October), so the manager reserves Theater's
figure for the stream and still claims Plex's session for it. Plex re-encodes
carry none of these keys; Plex's figure for them is the stream's.

Use manager `LOG_LEVEL=DEBUG` and `/status` to see matching Plex account IDs,
viewer counts, base bandwidth, applied weight, reservations and integration
freshness; and, for each ffmpeg stream, its engine, bandwidth source, Plex
player ID and the bandwidth used. Theater logs transport revisions and
rejected stale host heartbeats.
Publishing this branch does not update running containers or the `latest` image;
build the checked-out source when you are ready to deploy it.
