# Requesting Titles

If the owner of the server has connected Overseerr or Jellyseerr, you can ask for
films and shows that aren't in the library, without leaving Discord.

## Find a title that isn't in the library

Search looks through the library and Plex Discover together. Titles the server
doesn't have are marked **Not in library**. You also find them:

- in the row of a film's collection, and in **More Like This**, on a title's page,
- on the pages of actors and directors, and
- on a show's page, as missing seasons and episodes.

## Request a film

Open the film and select **Request**. The button then shows how it is going:
**Requested**, **Processing** or **Available**.

![Requesting a film from its page](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/request-movie.jpg)

## Request seasons of a show

1. Open the show. Missing seasons are dimmed and have a checkbox.
2. Choose the seasons, or **Select all missing**.
3. Select the request button. It shows how many you chose, for example **Request 2 seasons**.

![Choosing missing seasons to request](https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/docs/screenshots/request-seasons.jpg)

| Mark on a season | Meaning |
|---|---|
| **Requested** | Waiting to be approved or found |
| **Processing** | Approved, and being downloaded |
| **Partial** | Some episodes are in the library |
| **In library** | Ready to play |

A season that was announced but has no episodes yet can't be requested.

## What happens next

The request goes to the owner's Overseerr or Jellyseerr and follows the rules set
there. It may be approved at once or wait for the owner. When the title arrives in
Plex, it plays like any other.

Every request is made from the owner's account, so quotas for each person don't
apply. The owner can see who asked for what on the dashboard's **Requests** page.

## If it doesn't work

| Problem | What to do |
|---|---|
| **Couldn't check requests for this title** | Select **Retry**. Overseerr or Jellyseerr didn't answer. |
| There is no **Request** button anywhere | The owner hasn't connected Overseerr or Jellyseerr |
| **Request failed** | Tell the owner. The dashboard's **Requests** page shows the reason. |
| **Couldn't sign in to Seerr** | The owner has to check that the account of the **Plex account token** can sign in to Overseerr or Jellyseerr. |
| **The request service could not be reached** | Overseerr or Jellyseerr is off, or its address in the dashboard is wrong. |

For setting it up, see [Optional Integrations](Optional-Integrations#seerr).

## Next

→ You know the Activity now. Owners go on with the [Dashboard](Dashboard).
