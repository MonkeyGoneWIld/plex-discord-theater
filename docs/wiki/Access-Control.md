# Access Control

You decide who can start the Activity, and where. At first, everyone who can open
your Discord application can start it anywhere.

Two things to know before you begin:

- **Starting and joining are different.** Your settings decide who can *start* the
  Activity. Once it has started, everyone in that channel or chat can join, and it
  goes on until the last person has left.
- **Changes apply at once.** Before a change that would end a session or keep
  somebody out, the dashboard says so and asks.

You can set all of this in two places: under **Settings**, **Access**, or beside
each server and person on the **Discord Servers** and **Users** pages.

![Access in the dashboard's settings](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/dashboard-access.png)

## Choose what you need

| You want | Set |
|---|---|
| Everyone in my Discord server, and nobody else | **Restrict by server** on, with your server under **Allowed servers**. **Personal chat access**: **No one**. |
| The same, and a few friends in any server | Add your friends under **Additional access for users** and choose **Every server**. For personal chats as well, set **Personal chat access** to **Selected users only** and add them there too. |
| Everyone in one server, but only some people in another | **Restrict by server** on, with both servers. Set the second to **Selected users** and add them. |
| Only certain people, wherever they are | **Restrict by server** on with no servers. Add the people under **Additional access for users** and choose **Every server**. **Personal chat access**: **Selected users only**, with the same people. |
| No restrictions | Leave everything as it is |

The top of the page says in words who can start the Activity where, and follows
your changes before you save them.

## In Discord servers

### Restrict by server

While this is off, the Activity can be started in any Discord server. Turn it on
to allow only the servers on your list. To leave it off and limit only some servers to
certain people, add those servers under **User restrictions by server**.

Add a server by name, if the Activity was ever opened there, or by its ID. On the
**Discord Servers** page, **Allow** does the same with one click, and **Waiting for
access** lists the servers where somebody tried in the last 30 days.

### Who can start it in each server

Each allowed server is set to **Everyone** or to **Selected users**. The list
belongs to that server only. A person on the list of one server isn't on the list
of another.

A server set to **Selected users** with an empty list lets nobody start it there. It can also
have a [time limit](#how-long-a-session-can-run) of its own.

With many servers, **Manage users across servers** adds people to several lists at
once, or removes them.

### Additional access for users

These people are the exception to everything above. For each of them, choose:

- **Every server**: they can start the Activity in any server.
- **Selected servers**: they can also start it in the servers you pick for them.

Both work in servers that aren't on your list, and in servers set to **Selected
users**. Others there can join. This only adds access: nobody loses any, and no
server becomes restricted by it.

You can also do this from the **Users** page, with **Allow** or **Change** beside a
person.

In a server that isn't on your list, such a session has a
[time limit](#how-long-a-session-can-run).

## In personal chats

**Personal chat access** covers direct messages and group chats:

| Choice | Who can start it there |
|---|---|
| **Everyone** | Anybody |
| **Members of allowed servers** | Offered while **Restrict by server** is on. Whoever can start it in one of your allowed servers. If a server is set to **Selected users**, only those users count. You can add more people to a list below. |
| **Selected users only** | Only the people on the list below. It is separate from the lists for servers. |
| **No one** | Nobody |

Whoever starts it can be joined by everyone in the chat. If those people couldn't have
started it themselves, the session has a time limit.

## How long a session can run

There are three time limits, each set on its own:

| Limit | Default | Applies to |
|---|---|---|
| **Session time limit** of a server | Off | A server set to **Selected users**. Each has its own limit, under its list of users. |
| **Session time limit for these users** | 72 hours | A server that isn't on your list, opened by somebody with additional access |
| **Session time limit in personal chats** | 24 hours | A personal chat with somebody in it who can't start it there |

When the time is up, everyone in it is told that the session has timed out. Somebody with
access can start it again right away, and the others can join again.

- **In a server**, the time counts from when the session was started. The server decides which
  limit it is: in an allowed server, only the server's own limit counts, whoever started it.
- **In a personal chat**, the time counts from when the first person joined who can't start it
  there. With only people who can, there is no limit. It begins anew once all the others have
  been gone for ten minutes.
- **There is no limit** in allowed servers that are open to everyone, and in personal chats if
  **Personal chat access** is **Everyone**.
- If you turn a limit on while people are watching, their time starts at that moment.

To set a server's limit, turn on **Session time limit** under its users, in **Settings**, **Access**, or
with **Manage access** on the **Discord Servers** page. For the other two, **No limit** turns
them off.

## Find an ID

The dashboard suggests the servers and people it has already seen, so you rarely
need one. To find an ID, turn on **Developer Mode** in Discord under **Settings**,
**Advanced**. Then right click the server or person and select **Copy Server ID** or
**Copy User ID**.

## What people see when they can't start it

Somebody without access is told why, for the place they are in, and whether they
can join once somebody else has started it. **Try again** asks again without
reopening the Activity. The messages are listed under
[Troubleshooting](Troubleshooting#the-activity-says-it-isnt-available).

## Good to know

- Discord tells Theater which servers a person is in. If Discord doesn't answer,
  nobody new gets in on the strength of a server. They are asked to open the
  Activity again. What is already open goes on.
- After everybody has left, a session that needed permission can be rejoined for 10
  minutes. After that, somebody with access has to start it again.
- Removing a server or a person ends the sessions that were open through them, unless
  somebody else in the session can start it there.
- If the saved settings can't be read, for example after a power cut damaged the
  disk, the Activity stays closed and not open to everyone. The dashboard says so
  and has a **Confirm settings** button.

## Accept only requests that come through Discord

Your public address can be opened in any browser. The page does nothing there
without signing in through Discord, but you can refuse such requests altogether:

1. In the Discord Developer Portal, open **Activities**, then **Settings**, and turn
   on **Proxy Authentication**.
2. In the dashboard, open **Settings**, **Access**, and turn on **Require Discord
   proxy authentication**.

Do it in this order. The other way round, nobody can connect until step 1 is done.

For one more check, enter a **Discord bot token**. While access is restricted, Theater then
asks Discord whether each launch is real, and whether the person is taking part in it.

## Next

→ [Streaming and Quality](Streaming-and-Quality)
