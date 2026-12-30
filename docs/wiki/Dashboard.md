# Dashboard

The dashboard is a web page for you, the owner. It shows who is watching what, and
why each stream is sent the way it is. It keeps a history of every session, and it
is where all settings are.

![The Activity page: a session in progress](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-now-playing.png)

Open it at `http://<your server>:3730`. It works on a phone as well:

<img src="https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-phone.png" alt="The Activity page on a phone" width="260">

| Page | Answers |
|---|---|
| [Activity](#activity) | What is playing now? Is everyone watching smoothly? |
| [History](#history) | What happened in a session, and why? |
| [Visits](#visits) | Who opened it, who was turned away and why, and who tried without Discord? |
| [Statistics](#statistics) | How much is watched, by whom, and what does it cost my upload? |
| [Users and Discord Servers](#users-and-discord-servers) | Who uses it, where, and who may start it? |
| [Requests](#requests) | What did people ask for? |
| [Cast](#cast) | Which actors were recognized in a title, and is a name wrong? |
| [Caches, Logs and System](#caches-logs-and-system) | How is the server doing? |
| [Settings](#settings) | Everything you can change |

## The first time

1. The dashboard asks for a setup code. It is in the container's log:

   ```bash
   docker compose logs | grep Admin
   ```

2. Enter it and choose a password of at least 12 characters.
3. Follow the introduction. It asks for your Discord application, your Plex server
   and a few recommended settings, and tests each of them.

[Installation](Installation#3-open-the-dashboard) describes this step by step.

## Keep it private

- Don't publish port 3730 to the internet. Use it on your home network or through
  a VPN. The page uses plain HTTP.
- The Settings page shows your API keys and tokens in full, so that you can check
  them. Anyone who signs in can read them.
- After 10 wrong passwords, an address has to wait 15 minutes.
- Discord never reaches the dashboard. It isn't served on the Activity's port.

To turn it off altogether, set `ADMIN_PORT=off` in the compose file. Nothing is
recorded then. Settings that are already saved stay in use. A setting you once changed
in the dashboard can only be changed there, so turn it on again for that.

## Activity

What is happening now, updated every two seconds.

**At the top** you see the number of sessions, viewers and streams, what your
server is sending, how much comes from Discord's cache, and whether anybody's
picture has stopped.

**Each session** shows:

1. **The title**, with its progress, the host, and the Discord server and channel. Where a
   [session time limit](Access-Control#how-long-a-session-can-run) applies, it also shows how long is left.
2. **The figures:** streams, the bitrate everybody needs together, data delivered,
   cache effectiveness and buffering.
3. **The viewers.** Select one for their device, the formats it plays, and more.

   | Column | Meaning |
   |---|---|
   | Status | Watching, loading, buffering, away from Discord, or disconnected |
   | Sync offset | How far from the room they are. Everyone is kept within 0.15 seconds. A larger figure is shown in amber while it is being corrected. |
   | Buffer | Seconds of video they have ready. Amber under 10 seconds. |
   | Data received | From your server, and from Discord's cache |
4. **The streams.** Green means unchanged, amber means converted. A transcode says
   why in one sentence.
5. **The timeline** of the session so far. See [below](#the-session-timeline).
6. **The cast scan**, if somebody has [Cast in this scene](Optional-Integrations#cast-in-this-scene)
   enabled: how far it has come, how many actors were recognized, and how long it has taken.

### Cache effectiveness

Discord keeps each piece of video for a while where it delivered it, and other
viewers served from the same place can have it from there. At least one viewer has
to load each piece from your server.

Effectiveness is what the cache delivered, compared with what it could have
delivered. With two viewers who share a cache, half of the data is the most it can
save, so 50% from the cache is an effectiveness of 100%. A dash means that no two
viewers share one.

A session in the history lists this for each group of viewers who share a cache. Beside each
name is the code of the location that served them. Point at it to see the city.

## History

Every session, newest first, with its viewers, how far it got, how it was sent and
whether anybody had to wait.

![The session history with its filters](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-history.png)

The search finds a title, a person, a server or a channel. The filters under it narrow the
list, and any number of them work together. **More filters** shows the second and third group.
On a phone, **Filters** shows them all.

| Group | Filters |
|---|---|
| Session | Date, server or personal chats, whether the bot was added to the server, user, title type, progress, how it ended |
| Playback | Time played, title length, stream, resolution and dynamic range, subtitles |
| Delivery | Viewers, buffering, errors, data, bitrate, cache effectiveness |

**CSV** and **JSON** save everything the search and filters find. You can go on
using the dashboard, and people can go on watching, while a large file is made.

The word under **Progress** compares what was played with what was left of the title
when the session began:

| Word | Played |
|---|---|
| Watched | 90% or more, or more than half and up to the end |
| Engaged | 50% to 90% |
| Sampled | 20% to 50% |
| Abandoned | Less than 20%, or under a minute |

### A single session

Select a session to see everything about it.

![A session in the history: its figures and timeline](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-session.png)

| Section | Use it to find out |
|---|---|
| **Session timeline** | What happened when. See below. |
| **Viewers** | How well it played for each person, and on which device |
| **Key moments** | Why something changed: a second stream, a new host, a long stall |
| **Viewing coverage** | Which parts of the title each person saw |
| **Streams** | What was sent, in which quality, and why |
| **Discord cache** | Who shared a cache, and what it saved |
| **Media processing** | How long the server took to start the title |
| **Event log** | Every play, pause and seek, with who did it |

**Logs for this session** opens the server's log at that time.

### The session timeline

Every row uses the same clock, so a change in one lines up with its cause in
another: playback, the position in the title, each stream, each viewer, the data
delivered, and each player's sync, buffer and dropped frames.

- Move the pointer over the chart to read every value at that moment.
- Drag across it to zoom in. **Zoom out** goes back one step.
- Hatched parts of a viewer's row mean that they were away from Discord, with the Activity
  hidden. Blue stripes mean loading. The key under the rows names each colour.

## Visits

Everyone who opened the Activity, newest first, whether or not they watched something.
History lists sessions, so somebody who only looked around, or was never let in, is found
here.

![The Visits page](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-visits.png)

Each visit shows who it was, the Discord server and channel, whether the bot was
[added to that server](#added-to-a-server-or-only-used-there), how long they stayed, what
they watched and on which device. The buttons over the list show one kind at a time:

| Result | Meaning |
|---|---|
| **Watched** | They came in and watched something |
| **Did not watch** | They came in and left without watching anything |
| **Refused** | They were turned away, for example because their server isn't allowed. The message they saw is shown. If your access settings kept them out, **Allow** lets them in from here. |
| **Error** | Something went wrong before they were in. The message they saw is shown. |
| **Not completed** | They opened the Activity and left before they were signed in |
| **Outside Discord** | Somebody requested your server's address without coming through Discord |

- Opening the Activity again within ten minutes counts as the same visit, and so does
  **Try again**.
- **Outside Discord** lists addresses instead of users: the IP address, the country if your proxy
  passes it on, what was requested and with which program. Most of these are automatic scanners, which
  visit every address on the internet. **Blocked** means that nothing was sent. **Page sent** means
  that the page was, although it can't start without Discord. To have the server refuse these
  as well, turn on
  [Require Discord proxy authentication](Access-Control#accept-only-requests-that-come-through-discord).
- With that setting on, Discord vouches for every visit. Without it, Theater goes by what the
  request says about itself, and a name is known only once somebody has signed in.
- A person's own visits are on their page under **Users** as well.
- People who joined before this page existed are listed. Those who were turned away before then
  aren't, because it wasn't recorded.

## Statistics

Trends for the last day, week, month, year, or a period you choose.

![The Statistics page](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-statistics.png)

| Group | Shows |
|---|---|
| Usage | Sessions and watch time, by day, hour and weekday |
| Users, titles and servers | The most active, and the most watched |
| Data delivery | Data by source, cache effectiveness, and your upload |
| Streams and processing | How often titles are transcoded, why, and how long that takes |
| Playback quality | Buffering and errors, and by which kind of device |
| Launches and requests | How often the Activity was opened, and what was requested |

**Server upload** helps with choosing bitrates, and with the settings of the
[qBittorrent manager](qBittorrent-Manager-API#choose-the-values-from-your-own-figures).
**Show table** turns a chart into a table.

## Users and Discord Servers

**Users** lists everyone who has used the Activity: when they were last here, how
much they watched, and how well it played. Select somebody for their sessions,
devices and requests.

**Discord Servers** first lists every server the bot has been added to, with the most recently
used at the top. Select one to go to its details. Below are the servers and channels it was
used in. Servers where nobody has opened the Activity yet are only listed with a **Discord bot
token** under **Settings**, **Access**.

![The Discord Servers page](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-servers.png)

Both pages also decide who can start the Activity. **Manage access** is beside each
server. While access is restricted, **Allow** and **Change** are beside each person too, and
**Allow** or **Remove** beside each server, and **Waiting for access** shows who
tried in the last 30 days and couldn't. [Access Control](Access-Control) explains
the choices.

### Added to a server, or only used there

There are two ways to have the bot in Discord. Somebody who manages a server can add it to that
server. Or people add it to their own account, and can then use it in every server they are in,
even if the bot was never added there.

**Bot added** and **Bot not added** say which it was. They are beside the server in the live
Activity page, the history, the visits, the launches and on each person's page. On what is past, they
say how it was at the time, and not how it is now: if the bot was added to a server in
December, sessions from November stay **Bot not added**.

On **Discord Servers**, each server also says when the bot was added or removed, and how many
visits and sessions there were before and after. **Bot in server** filters the history and the
visits by it.

- The dashboard asks Discord whenever somebody opens the Activity in a server, and every ten minutes. This
  needs no setting.
- Discord doesn't tell when the bot was added. The dashboard gives the time it found out, or the
  two times between which it happened. With a **Discord bot token** under **Settings**, **Access**, it
  shows the exact time, also for servers it was added to earlier. If the bot was removed and added
  again before the dashboard kept track of it, only the last time is known.
- What is older than the first check has no label. The filter calls it **Not recorded**.

## Requests

Everything that was requested through Overseerr or Jellyseerr, by whom, and what
became of it. A request that failed says why.

## Cast

The titles scanned for [Cast in this scene](Optional-Integrations#cast-in-this-scene). The page
is only in the menu while the feature is on, or while there are scans from when it was.
Select one to see every face the server told apart, with the name it chose.

- **Correct a name:** choose the right one below the face, or **Not in the cast**. It
  applies to the whole title and to the other episodes of a show.
- **Not recognized** lists the faces without a name. Most are extras. Choose a name for
  anyone you know.
- **Less certain** marks names that are worth a look.
- **Scan again** has the title scanned again the next time it is played. Your corrections
  are kept.

While a title is being scanned, the page shows how far it has come.

![The actors recognized in an episode](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-cast.png)

## Caches, Logs and System

- **Caches** shows what is stored, how large it is and what its limit is.
- **Logs** shows the server's log. Filter by level or text. **Follow** keeps it up
  to date.
- **System** shows the processor, memory and upload over time, the size of the
  history, and the ports and folders from your compose file. **Download database**
  saves a copy of the history.

## Settings

![The Settings page](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-settings.png)

- The help icon beside a setting explains it. **Show descriptions** opens every
  explanation at once.
- **Test** checks a connection: Discord, Plex, TMDB, TheTVDB or Seerr.
- **Save changes** saves everything you changed. It takes effect at once, without a
  restart, and people can go on watching.
- If a change would end somebody's session, the page says so first.

Every setting is described in the
[Configuration Reference](Configuration-Reference).

Two things are found only here:

| Where | What |
|---|---|
| **Streaming**, **Playback checks on devices** | A device that can't play a format smoothly remembers it for two weeks and gets another one. **Reset for every device** has all of them try again. |
| **Dashboard**, **Delete old history** | Deletes everything older than the number of days you enter. It first shows what would be deleted. |

## The password

### Change it

Under **Settings**, **Dashboard**, enter the current password and a new one. Every
other browser is signed out.

### Forgotten password

1. On the sign in page, select **Forgot your password?**, then **Create a recovery
   code**.
2. Find the code in the container's log (`docker compose logs | grep Admin`) or in
   `dashboard-recovery-code.txt` in the data folder.
3. Enter it with a new password within 15 minutes.

## What is recorded

While the dashboard is on, Theater records each session into `admin.sqlite` in the
data folder:

- what was played, where in Discord, who hosted it and how it ended,
- who watched, for how long, on what kind of device, and how well it played,
- every play, pause, seek and change, with who made it,
- each launch and each request,
- when the bot was added to a Discord server or removed from it,
- everyone who opened the Activity, with the message they saw if they were turned away,
- the IP address and browser of whoever requested the server's address outside Discord, and
- the server's load and upload.

Discord user IDs and names are part of it. IP addresses of people who come through Discord
aren't, because Discord doesn't pass them on. It stays on your server, and nothing is
sent anywhere. Delete what you no longer need with **Delete old history**.

## Next

→ [Access Control](Access-Control)
