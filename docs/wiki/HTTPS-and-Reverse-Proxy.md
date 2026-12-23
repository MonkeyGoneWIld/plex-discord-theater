# HTTPS and Reverse Proxy

**Step 2 of 6.** Discord loads an Activity only from a public HTTPS address. Here
you choose that address and send it to Theater.

You will use the address in two places later: in the Discord Developer Portal,
and as **Public address** in the dashboard. This wiki uses `watch.example.com` as
the example.

## Choose an option

| Option | Suits you if |
|---|---|
| [Cloudflare Tunnel](#cloudflare-tunnel) | You are starting from nothing. There are no ports to open, no fixed IP address is needed, and the certificate is included. |
| [Reverse proxy](#reverse-proxy) | You already run nginx, Caddy or Traefik with a certificate |

Whichever you choose, the address must:

- **Stay the same.** If it changes, you have to update it in both places.
- **Forward to port 3725** of the container.
- **Allow WebSockets.** They keep the room in step. Without them, everyone sees
  **Reconnecting**.
- **Not buffer responses.** Video passes through as it is made.
- **Not ask for a login of its own**, such as Cloudflare Access or a password
  prompt. Discord can't answer one.

> [!IMPORTANT]
> Forward only port 3725. The dashboard, on port 3730, belongs on your local
> network. Never publish it to the internet.

## Cloudflare Tunnel

A tunnel connects from your network to Cloudflare, so nothing has to be opened on
your router. WebSockets work without extra settings.

### Named tunnel

A named tunnel keeps its address. It needs a domain on Cloudflare; the free plan
is enough.

1. In the Cloudflare dashboard, open **Zero Trust**, then **Networks**, then
   **Tunnels**, and create a tunnel.
2. Install the connector (`cloudflared`) on a machine that can reach the
   container. Cloudflare shows the command.
3. Add a public hostname, for example `watch.example.com`, with the service
   `http://<your server>:3725`.

Cloudflare's own guide:
[Create a
tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/).

### Quick tunnel, for trying it out

```bash
cloudflared tunnel --url http://localhost:3725
```

This prints a temporary `https://….trycloudflare.com` address. It needs no domain
and no account, but it changes every time `cloudflared` starts, so use it for
testing only.

## Reverse proxy

Send your host name to `http://<your server>:3725`.

### nginx

```nginx
server {
    listen 443 ssl;
    server_name watch.example.com;
    # ssl_certificate and ssl_certificate_key as for your other sites

    location / {
        proxy_pass http://127.0.0.1:3725;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }
}
```

In Nginx Proxy Manager, turn on **Websockets Support** for the proxy host.

### Caddy

Caddy gets the certificate, allows WebSockets and streams responses by itself:

```caddyfile
watch.example.com {
    reverse_proxy 127.0.0.1:3725
}
```

### Traefik

Route the host name to the container's port 3725. WebSockets work by default.

## Use one proxy, not two

Theater expects exactly one proxy in front of it, which tells it the address each
request came from. A tunnel counts as one, and so does a reverse proxy. Don't put
a second one in front of the first, and don't open port 3725 to the internet as
well.

## Check the address

You can do this once the container runs, at the end of
[Installation](Installation#5-check-the-public-address). Opening
`https://watch.example.com/api/health` in a browser should show
`"status":"ok"`.

## Next

→ Step 3: [Discord Application Setup](Discord-Application-Setup)
