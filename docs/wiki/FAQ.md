# FAQ

Short answers. For something that doesn't work, see [Troubleshooting](Troubleshooting).

**Jump to:** [Before you start](#before-you-start) · [Setting it up](#setting-it-up) ·
[Access](#access) · [Watching](#watching) · [Quality and bandwidth](#quality-and-bandwidth) ·
[Running the server](#running-the-server) · [Privacy](#privacy) · [The project](#the-project)

## Before you start

### What do I need?

A Plex server, Docker, a public HTTPS address (a free Cloudflare Tunnel is enough) and a
free Discord application. See [Requirements](Requirements).

### Do my viewers need a Plex account?

No. They need only Discord. Linking a Plex account is optional, and keeps their watch history
in Plex. See [Personal Plex Sync](Personal-Plex-Sync).

### I removed a title from watched in Plex. Does it go here too?

Yes, if your Plex account is linked. It is gone here the next time you open the Activity, leave
the player or select **Sync now**. See
[How it stays in step](Personal-Plex-Sync#how-it-stays-in-step).

### Do I need Plex Pass?

No. Without it, Plex converts video on the processor and doesn't offer Skip Intro and Skip
Credits. The [FFmpeg engine](FFmpeg-Engine) uses your GPU without Plex Pass.

### Does it work with Jellyfin or Emby?

No. It is made for Plex.

### Does it cost anything?

No. It is free software. You may want to buy a domain for a permanent address.

### How is this different from sharing my screen?

Everyone receives the video itself and not a recording of your screen. The picture is the
original, up to 4K and HDR. Everyone has their own subtitles, sound and volume, and your
computer doesn't have to be on.

### Does it work on phones?

Yes, in the Discord app for iPhone, iPad and Android.

## Setting it up

### Do I need a domain?

For regular use, yes. A Cloudflare quick tunnel works without one, but its address changes each
time it starts, so it is good only for trying things out.

### Do I have to open ports on my router?

Not with a Cloudflare Tunnel.

### Can Plex run on another machine?

Yes. Enter its address in your network, for example `http://192.168.1.20:32400`.

### Can I run it on a Raspberry Pi or another ARM device?

Not with the published image, which is for Intel and AMD processors.

### Can I run it without Docker?

Yes, with Node.js 24 or newer. See [Local Development](Local-Development). Docker is easier,
because FFmpeg, GPU drivers and fonts are included.

### Can I use my existing Discord bot's application?

Yes. Any application of yours can have an Activity. A separate one keeps things tidy.

### Why does Discord limit it to servers with fewer than 25 members?

That is Discord's rule for applications it hasn't verified. It counts the members of the server,
not the people watching. See
[Verifying the application](Discord-Application-Setup#verifying-the-application).

## Access

### Who can use it at first?

Everyone who can open your Discord application. Until it is verified, that is you and your app
testers.

### Can I limit it to my own Discord server?

Yes. Turn on **Restrict by server** and add your server. See
[Access Control](Access-Control).

### Can I limit it to certain people?

Yes, for each server separately, and separately for personal chats.

### Can a friend use it in a server I haven't allowed?

Yes. Add them under **Additional access for users** and choose the server, or **Every
server**. Others there can join them. In a server that isn't on your list, it ends after 72 hours and has to be started
again. You can change that, and set limits for personal chats and for single servers too. See
[How long a session can run](Access-Control#how-long-a-session-can-run).

### Can it be used in a server I haven't added it to?

Yes. Discord lets people add an application to their own account, and use it from there in any server
and chat. The dashboard shows for each server, session and visit whether the bot was added there at the
time. See [Added to a server, or only used there](Dashboard#added-to-a-server-or-only-used-there). To
decide where it can be started, use [Access Control](Access-Control).

### Do people need permission to join?

No. Your settings decide who can start it. Everyone in the same channel can then join.

### Can I remove somebody from a room?

There is no button for a single person. Taking away somebody's access ends the sessions that are
open through them. In Discord, you can remove a person from the channel.

## Watching

### Who controls playback?

The host, and co-hosts the host has named. Everyone else can ask for a pause. See
[Roles and Permissions](Roles-and-Permissions).

### What if the host leaves or falls asleep?

If the host leaves, somebody else becomes host at once and playback goes on. If the host is only
away, anyone can select **Request host**, and gets the role after a minute without an answer.

### Can everyone choose their own language?

Yes. Audio, subtitles and their look are everybody's own.

### Can I see who that actor is?

Yes. In the player's menu, open **Cast** and choose **Enable for this session**. An icon in the
top right corner then [shows who is there](Using-the-Activity#cast-in-this-scene), until
everyone has left the activity.

### Does everybody really see the same moment?

Yes. Players are kept within 0.15 seconds of each other, and a pause stops everyone on the same
frame.

### Does one slow viewer hold up the others?

No. The room waits only for the host's picture. A viewer who has to load catches up by themselves.

### Can I browse while the film plays?

Yes. Select **Back** for [picture in picture](Using-the-Activity#picture-in-picture).

### Can two groups watch different things at the same time?

Yes. Each channel has a room of its own.

### Can I continue on another device?

Yes. Open the Activity there. It takes over from the first device.

### Why isn't the next episode started for me?

So that nobody misses something because the others fell asleep. The host or a co-host
selects **Play Next** on the **Next Episode** card.

### Can we watch something that isn't in the library?

Not at once. If the owner has connected Overseerr or Jellyseerr, you can
[request it](Requesting-Titles).

### Is there a queue?

No. The host starts each title. Everyone else can suggest one with **Suggest to Host**
on its page. For a series, the player offers the next episode by itself.

## Quality and bandwidth

### How many people can watch?

As many as your upload allows. Multiply the bitrate of the film by the number of viewers. Discord's
cache takes over part of it. See [Upload speed](Requirements#upload-speed).

### Does it play 4K and HDR?

Yes, unchanged, on devices that can show it. Others get a version they can play.

### Why is my video transcoded?

Press `I` in the player. The **Playback** row says why. The reasons are explained under
[When a title is transcoded](Streaming-and-Quality#when-a-title-is-transcoded).

### Does one person's slow connection lower the quality for all?

No. That person gets a stream of their own.

### Is the sound converted?

Only where a device can't play the original. The video isn't touched for that.

### Should I use the FFmpeg engine?

If you have no Plex Pass, want to keep HDR in transcodes, or watch with Blu-ray subtitles, yes.
Otherwise you don't need it. See [Is it for you?](FFmpeg-Engine#is-it-for-you).

## Running the server

### Do I have to restart it to change a setting?

No. Settings are changed in the dashboard and take effect when you save, also while people watch.

### Can I update during a watch party?

Yes. Players go on with what they have loaded and reconnect by themselves.

### How do I see what is playing?

On the [dashboard](Dashboard), with the reason for each stream and a history of all sessions.

### I forgot the dashboard's password

Select **Forgot your password?** on its sign in page. See
[Forgotten password](Dashboard#forgotten-password).

### How much memory and disk does it need?

Up to 8 GB of memory while films play, with the defaults, and up to 30 GB of disk for artwork and
preview pictures. You can lower both. See
[Memory and disk for video](Configuration-Reference#memory-and-disk-for-video).

### Does it change anything in Plex?

It marks titles as watched for people who have linked their account, and chooses audio and subtitle
tracks for playback. It never changes or deletes files.

### Why does Plex show the streams under my name?

Because its token is from your own account. Give Theater a Plex account of its own, and everything it
plays is recorded there instead. See
[Create a Plex account for the bot](Plex-Setup#1-create-a-plex-account-for-the-bot). Your viewers don't
appear in Plex either way. The dashboard shows who is really watching.

### Why is there no Skip Intro button?

Plex has to have found the intro, and the bot's Plex account has to be in the Plex Home of an owner with
Plex Pass. See [Skip Intro and Skip Credits](Plex-Setup#skip-intro-and-skip-credits).

### Can I run two of them?

Yes, with different ports, volumes and Discord applications.

## Privacy

### Can viewers see my Plex token?

No. It stays on the server.

### What is stored about my viewers?

Discord name and ID, when they opened the Activity, what they watched, and how well it played. It
stays on your server. See
[What is recorded](Dashboard#what-is-recorded).

### Can somebody open my address in a browser and watch?

No. Signing in works only through Discord. You can also have the server refuse every request that
doesn't come through Discord. See
[Accept only requests that come through Discord](Access-Control#accept-only-requests-that-come-through-discord).
The dashboard's [Visits](Dashboard#visits) page lists those who tried.

### Can I see who opened the Activity without watching?

Yes, on the dashboard's [Visits](Dashboard#visits) page. It also shows who was turned away, from which
Discord server, and the message they saw.

### Is it secure?

It is a hobby project, built mostly with AI assistance, and nobody outside has reviewed its security.
Run it for people you know, on hardware you control.

## The project

### Is it connected with Plex or Discord?

No. It is independent and uses their public interfaces.

### How do I report a problem or suggest something?

On [GitHub](https://github.com/MonkeyGoneWIld/plex-discord-theater/issues). See
[Report a problem](Troubleshooting#report-a-problem) for what to include.
