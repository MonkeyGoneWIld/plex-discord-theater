# Local Development

For people who want to run Theater from source or change its code. To simply use it, see
[Installation](Installation).

## Run it

You need Node.js 24 or newer.

```bash
git clone https://github.com/MonkeyGoneWIld/plex-discord-theater.git
cd plex-discord-theater
npm install
```

In development, the client gets the Discord application ID from a file. Create `.env` in the
project folder, beside `package.json`:

```bash
VITE_DISCORD_CLIENT_ID=your_application_id
```

Then start the server and the client:

```bash
npm run dev
```

| Part | Address |
|---|---|
| Client, reloading as you change it | `http://localhost:5173` |
| Server, reloading as you change it | `http://localhost:3725` |
| Dashboard | `http://localhost:3730` |

The dashboard has to be built once: run `npm run build -w packages/client`, then start `npm run dev`
again. Open the dashboard, enter the setup code from the server's output, and follow the introduction.
Its data is kept in `packages/server/data`.

The scripts use POSIX shell syntax. On Windows, run them in WSL.

### An address for Discord

Discord needs HTTPS. The easiest way is a quick tunnel to the client:

```bash
cloudflared tunnel --url http://localhost:5173
```

Enter its address in the Developer Portal (URL mapping and redirect) and as **Public address** in the
dashboard. It changes each time the tunnel starts.

### Without Docker, for good

```bash
npm run build
npm start
```

The FFmpeg engine then uses the `ffmpeg` on your `PATH`, or the one in `FFMPEG_PATH`. Jellyfin's build is
the one that is tested.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Server and client, reloading |
| `npm run build` | Builds the client, the dashboard and the server |
| `npm start` | Runs what was built |
| `npm test` | Runs all tests |
| `npm run dev:admin` | A dashboard on 3730 with made up sessions, to work on its look. The password is `admin-fixture`. Build first. |
| `npm run dev:admin -w packages/client` | The dashboard's page on 5174, reloading, against the server on 3730 |
| `npx tsc --noEmit -p packages/server` | Checks the server's types |
| `npx tsc --noEmit -p packages/client` | Checks the client's types |

## Where things are

```text
packages/
  client/
    src/components/  Player, controls, library and title pages
    src/hooks/       Signing in with Discord (useDiscord), the room (useSync)
    src/lib/         Quality, subtitles, previews, loading segments, settings
    admin/           The dashboard
    test/            Tests, and pages to open in a browser
  server/
    src/routes/      Plex, Discord, history, linked accounts, Seerr, logs
    src/services/    Rooms, streams, subtitles, caches, settings, access
    src/services/ffmpeg/  The FFmpeg engine
    src/admin/       The dashboard's server
    src/middleware/  Signing in, limits, Discord's signatures
    test/            Tests
scripts/             Checks to run inside the container
docs/                Pictures, and the source of this wiki
```

## How it works

| Part | File | In short |
|---|---|---|
| Rooms | `services/sync.ts` | One WebSocket for each viewer. Every action is checked against the sender's role. |
| Streams | `services/sync.ts` | A room has a stream for each combination of audio track, burned in subtitle and quality in use. One of the people on it drives it. |
| Plex engine | `routes/plex.ts` | Plex's HLS transcoder, passed through the server |
| Direct stream | `services/direct-stream.ts` | Plex copies the video, and the server builds the playlist and keeps the segments |
| FFmpeg engine | `services/ffmpeg/` | The server's own FFmpeg reads the files |
| Loading | `client/src/lib/segmentLoader.ts` | Loads up to 150 seconds ahead, several segments at once, and tries again when one fails |
| Cast in this scene | `services/cast/` | Finds the faces in Plex's preview pictures and in the video, follows them through a shot, tells them apart and names them. `presence.ts` decides who is in a scene while their face can't be seen, with weights learned from scenes marked by hand, and `same-head.ts` whose head it is from behind. Anime is `anime.ts` (who is in it, from AniList) and `drawn.ts` (which drawing is whom). `scanner.ts` decides what is looked at next, and `worker.ts` does it in a process of its own. |
| Settings | `services/settings-schema.ts` | One list of every setting. The dashboard is drawn from it. |

The largest files are `packages/server/src/routes/plex.ts` and
`packages/client/src/components/Player.tsx`.

**Built with:** React 19, hls.js and Discord's Embedded App SDK in the client. Express, ws and
better-sqlite3 in the server. Vite and TypeScript. The image is Node.js 24 on Debian with Jellyfin's
FFmpeg, and runs as an ordinary user.

## Tests

Each test is a script that runs by itself and prints what it checked:

```bash
npx tsx packages/server/test/variant-sync.test.ts
```

`npm test` runs all of them. They keep their data in temporary folders. The tests of the FFmpeg engine
need `ffmpeg` with `libsvtav1` on the `PATH`.

### In a browser

Some checks use the real components in a browser. Start the client with
`npm run dev -w packages/client` and open one:

| Page | Checks |
|---|---|
| `/test/sync-room.html` | A room of players against the real server. Also needs `npx tsx packages/client/test/sync-room-server.ts`, and once before that `node packages/client/test/media-errors-server.mjs`. |
| `/test/media-errors.html` | How the player handles broken video. Needs the media errors server. |
| `/test/failed-pages.html` | What pages say when Plex or Seerr doesn't answer |
| `/test/cast-in-scene.html`, `/test/lucky-search.html`, `/test/library-loading.html`, `/test/season-detail.html`, `/test/settings-panel.html` and others in `packages/client/test` | The part in their name |

## Releases

A tag such as `v2.4.6` starts `.github/workflows/release.yml`. It runs the tests, builds the image and
publishes it as `2.4.6`, `2.4`, `2` and `latest`. It can also be started by hand with a tag.

## Contributing

This is a fork of
[ZubyWasTaken/plex-discord-theater](https://github.com/ZubyWasTaken/plex-discord-theater). Changes that
suit the original project are best sent there.

The licence is GPL-3.0. Whatever you distribute that is built on it has to use the same licence.
