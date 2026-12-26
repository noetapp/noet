# Run your own server (advanced)

The Docker image serves the web app and a **sync relay**. The relay holds an encrypted copy of your
library so your devices can catch up with each other. **It cannot read your notes.**

## 1. Start it

```sh
docker compose -f docker/compose.yaml up -d --build
```

It listens on `http://localhost:8080`, on that computer only.

## 2. Give it a private HTTPS address

Browsers need HTTPS for offline use and encryption on any address other than `localhost`.
The simplest way is [Tailscale Serve](https://tailscale.com/kb/1312/serve), which keeps the server
private to your own devices. With Tailscale installed on the server:

```sh
tailscale serve --bg 8080
tailscale serve status     # shows your https://... address
```

A domain with a reverse proxy (Caddy, nginx, Traefik) also works: forward everything to port 8080.

**There is no password.** The web app itself holds no notes, and a library can be read or changed only
with its pairing code. Still, keep the server on a private network if you can.

## 3. Pair your devices

1. On the first device open noet, go to **Settings** and choose **Sync…** (Sync with my other
   devices). In the web app from your server, **Turn on sync** already uses your server. In the desktop
   app, first open **Advanced: use my own server** and enter your HTTPS address, then choose **Turn on
   sync**.
2. noet shows a QR code and the same code as text, with a **Copy code** button.
3. On each other device choose **I already use noet**, then **Scan with camera**, or paste the code and
   choose **Connect**. Check the server shown and choose **Share and connect**.

To add a device later, open **Sync…** and choose **Add a device**.

The pairing code is the key to your notes. Do not post it or send it as a link. **Remove** only frees a
device's place in the list: the device still has the key and can join again. If one is lost or stolen,
choose **Remove**, then **Remove and change the key**, and pair the others again.

If you run the relay some other way than this image, it must allow calls from web pages on other
origins (the desktop app's is `tauri://localhost`, on Windows `http://tauri.localhost`).

## Your data

The server's copy lives in the `noet_noet-data` volume. It is a way to sync, not your only backup:
keep backups on a device too (see [Install](install.md#backups-and-restore)). To copy the volume:

```sh
docker compose -f docker/compose.yaml stop
docker run --rm -v noet_noet-data:/data -v "$PWD":/out alpine tar czf /out/noet-data.tgz -C /data .
docker compose -f docker/compose.yaml start
```

## Settings

Set these in the environment, or in a `.env` file in the `docker/` folder.

| Variable | Default | What it does |
|---|---|---|
| `NOET_PORT` | 8080 | Port on the host |
| `NOET_BIND` | 127.0.0.1 | Address to listen on. `0.0.0.0` exposes plain HTTP to your network |
| `NOET_RELAY_MAX_LIBRARIES` | 8 | How many libraries may be created |
| `NOET_RELAY_LIBRARY_MAX_MB` | 2048 | Storage per library |
| `NOET_RELAY_FILE_MAX_MB` | 25 | Largest attachment (keep it under 120) |
| `NOET_RELAY_RETENTION_DAYS` | 30 | A library no device has contacted for this long is removed; devices keep their own notes |

## Check it

```sh
curl https://your-address/v1/info      # "delivery":"retain"
```
