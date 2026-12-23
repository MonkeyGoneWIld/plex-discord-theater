# Discord Application Setup

**Step 3 of 6.** The Activity runs as your own Discord application. Here you
create it, connect it to your address, and add the people who will watch.

You need the public address from [step 2](HTTPS-and-Reverse-Proxy). Keep a note
of the two values you copy on this page: the **Application ID** and the **Client
Secret**.

## 1. Create the application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications)
   and select **New Application**.
2. Enter a name. This is what people see in Discord's list of Activities, for
   example "Movie Night".
3. On **General Information**, copy the **Application ID**.

You can add an icon and a description on the same page. Discord shows both.

## 2. Copy the client secret and add a redirect

1. Open **OAuth2**.
2. Under **Client Secret**, select **Reset Secret**, confirm, and copy the value.
   Discord shows it only once. If you lose it, reset it again.
3. Under **Redirects**, select **Add Redirect** and enter your public address,
   for example `https://watch.example.com`. Then select **Save Changes**.

![The OAuth2 page, with the client secret and the redirects](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/portal-oauth2.png)

Discord doesn't sign anybody in for an application that has no redirect. Enter
exactly the address you will enter as **Public address** in the dashboard,
without a slash at the end.

> [!WARNING]
> Keep the client secret private. Anyone who has it can act as your application,
> so leave it out of screenshots, messages and public files.

## 3. Turn on Activities

1. Open **Activities**, then **Settings**, and turn on **Enable Activities**.
2. Under **Supported Platforms**, select every platform your viewers use: Web
   (which includes the desktop app), iOS and Android. The Activity isn't shown on
   a platform that isn't selected.
3. Leave **Maximum Participants** empty, or set it to at least the number of people
   you expect. Discord lets nobody else in beyond it.

![Activity Settings, with Enable Activities on](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/portal-activities.png)

## 4. Map your address

Discord loads the Activity through its own proxy, which sends each request to the
host you enter here.

1. Open **Activities**, then **URL Mappings**.
2. Set the **Root Mapping**:

   | Prefix | Target |
   |---|---|
   | `/` | `watch.example.com` |

Enter the host name without `https://`.

![Activity URL Mappings, with the root mapping set](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/portal-url-mappings.png)

## 5. Keep the application to yourself

By default, anyone who has the install link can add your application to their own
Discord server. For a personal Plex server, turn that off, in this order:

1. Open **Installation** and set **Install Link** to **None**.
2. Open **Bot** and turn **Public Bot** off.

Only you can install the application after that.

## 6. Add the people who will watch

Until Discord has verified an application, only its team and its app testers can
open it. Add everyone who will watch:

1. Open **App Testers**.
2. Enter each person's Discord user name and send the invitation.

![App Testers in the Developer Portal](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/portal-testers.png)

Each person has to accept the invitation. The Activity doesn't appear for them
until they have. If it is still missing, they can turn on **Developer Mode** in
Discord's own settings, under **Advanced**, which shows Activities that Discord
hasn't verified.

## What you enter in the dashboard later

| From the Developer Portal | In the dashboard |
|---|---|
| Application ID | **Discord application ID** |
| Client Secret | **Discord client secret** |
| The host you mapped, with `https://` in front | **Public address** |

## Good to know

### Limits of an unverified application

Every new application is unverified. Discord then applies two limits:

- It works in Discord servers with **fewer than 25 members**, and in direct
  messages and group chats.
- Only your team and your app testers can open it.

For a group of friends, a private Discord server with fewer than 25 members is
the simplest solution.

### Verifying the application

Verification removes both limits. Anyone in a Discord server where the
application is installed can then open it.

1. Open the application and select **App Verification**.
2. Complete the checklist, then select **Verify App**.

Discord asks the owner for a government issued ID through Stripe, and for a
description of what the application does with people's data.

| | Unverified | Verified |
|---|---|---|
| Who can install it | Only you, with **Public Bot** off | Anyone. It can't be made private. |
| Size of the Discord server | Fewer than 25 members | Any |
| Who can open it | Your team and app testers | Anyone where it is installed |

If you verify it, restrict who can start it. See
[Access Control](Access-Control).

### What people are asked to allow

The first time somebody opens the Activity, Discord asks them to allow three
things:

| Permission | Used for |
|---|---|
| `identify` | Their Discord name and user ID, to show who is in the room |
| `guilds` | The list of servers they are in, to apply your access settings |
| `rpc.activities.write` | Showing what they are watching on their profile. The Activity works without it. |

The application can't read or send messages.

### Discord's own guides

- [What are Verified and Unverified
  Activities?](https://support-dev.discord.com/hc/en-us/articles/26576097154199-What-are-Verified-and-Unverified-Activities)
- [How Can Users Discover and Play My
  Activity?](https://support-dev.discord.com/hc/en-us/articles/21204493235991-How-Can-Users-Discover-and-Play-My-Activity)
- [How Do I Get My App
  Verified?](https://support-dev.discord.com/hc/en-us/articles/23926564536471-How-Do-I-Get-My-App-Verified)

## Next

→ Step 4: [Plex Setup](Plex-Setup)
