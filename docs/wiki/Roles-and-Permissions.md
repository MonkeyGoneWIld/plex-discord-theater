# Roles and Permissions

Every room has one host. It can also have co-hosts, and everyone else is a viewer.
This page lists what each of them can do, and how the host role moves from one
person to another.

## Who can do what

| | Host | Co-host | Viewer |
|---|---|---|---|
| Choose their own audio, subtitles, quality and volume | Yes | Yes | Yes |
| See the statistics | Yes | Yes | Yes |
| Suggest a title to the host | Not needed | Yes | Yes |
| Ask for a pause | Not needed | Not needed | Yes |
| Play, pause and seek | Yes | Yes | No |
| Skip the intro and credits | Yes | Yes | No |
| Go to the next or previous episode | Yes | Yes | No |
| Start a different title | Yes | No | No |
| Name co-hosts, hand over the host role | Yes | No | No |
| End the stream for everyone | Yes | No | No |

A co-host controls what is playing. The host decides what plays.

## The host

Whoever opens the Activity first in a channel is the host. After that, the role
can move in these ways.

### Handing it over

Open **People** and select **Make host** beside somebody. The same list names
co-hosts, up to 50 in a room.

![The people list, with Co-host and Make host beside a viewer](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/people.png)

### Asking for it

If the host has walked away, nobody else can choose a title. Anyone can select
**Request host** at the bottom of the people list. The host sees who asked and a
countdown, and can **Accept** or **Decline**.

| Situation | What happens |
|---|---|
| The host accepts | The role moves. Nobody can ask the new host for 15 minutes. |
| The host doesn't answer within 5 minutes | The role goes to the person who asked |
| The host is away | The countdown is 1 minute. Away means the Activity was hidden for 30 seconds, or nothing was touched for 7 minutes. |
| The host declines | Nobody can ask for 15 minutes, and the same person can't ask again for 2 hours |
| The host lost the role to the countdown | They can take it back with **Reclaim host** for 10 minutes |

Only one request runs at a time, and everyone can see it. The owner of the server
can turn requests off with **Host requests** in the dashboard.

### When the host leaves

Somebody else becomes host at once, and playback goes on. The room chooses in this
order:

1. Somebody watching the same stream as the host
2. A co-host
3. Somebody who is watching
4. Whoever joined first

A host who drops out for less than 15 seconds, for example to pop the Activity
out, gets the role back.

If the host's connection was lost for good, for example during a restart of the
server, the room is given a new host after a minute and a half.

### When everybody leaves

The room is kept for 30 seconds with its title and place. Whoever comes back first
in that time carries it on as host. After that, the room is new.

## Co-hosts

Name a co-host so that:

- somebody else can pause when you need a break, or
- somebody else can go to the next episode on a series night.

A co-host can't start another title or give roles to anybody.

## Asking for a pause

Every viewer has a raised hand in the player bar. It shows the host and the
co-hosts a card that asks them to pause or resume. It never pauses anything by
itself.

![A request to resume, as the host sees it](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/pause-request.png)

## Ending the stream

**End stream** stops playback for everyone and returns them to the library. Only
the host has it. If others are watching and the host selects **Back**, the player
asks first.

![The question a host gets when others are watching](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/end-stream.png)

## Can somebody take over the room?

No. Theater checks each action against the role of the person who sent it, so
changing the page in a browser gives nobody more control.

## Next

→ [Personal Plex Sync](Personal-Plex-Sync)
