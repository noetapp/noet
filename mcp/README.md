# noet MCP server

Gives AI agents your notes over MCP (stdio): list folders, search, read, create, update, archive, attach files.

## Pair it like another device

No account and no service: the program is one more device of your synced library. It keeps a **readable copy** of
every note and attachment in `~/.noet/mcp` (`NOET_MCP_DATA`), and agents using it can read and change all of them.

```sh
cd mcp && npm install
node index.js pair        # paste a code from noet: Settings > Sync with my other devices > Add a device
node index.js status
```

Keep noet open on another device while pairing, so it can send the library. Then register it with your agent:

```json
{ "command": "node", "args": ["/path/to/noet/mcp/index.js"], "env": { "NOET_AUTH": "device" } }
```

| Setting | Meaning |
|---|---|
| `NOET_AUTH=device` | paired-device mode |
| `NOET_MCP_DATA` | where the copy and key live (default `~/.noet/mcp`) |
| `NOET_RELAY_URL` | reach the sync server here instead of at the address in the code |
| `NOET_DEVICE_NAME` | the name shown in noet's device list |
| `NOET_PAIR_CODE` | the code for `pair`, instead of typing it (the code is the key to your notes) |

`node index.js daemon` keeps the copy current while no agent is running. `node index.js unpair` deletes the key and
the copy. After **Change key** in noet, pair again with the new code. Pairing with a different key never sends the
old copy anywhere: it is moved to `previous/` in the data folder, and the new library is fetched from your devices.

If the same note text is edited here and elsewhere while apart, both versions are kept, one marked as a conflict.
There is no delete tool: agents archive.

## With the Docker image

Off unless asked for. It runs beside your own server:

```sh
docker compose -f docker/compose.yaml --profile mcp up -d --build
docker compose -f docker/compose.yaml exec mcp node index.js pair
```

Agent command: `docker compose -f /path/to/noet/docker/compose.yaml exec -T mcp node index.js`.
Syncing through another server instead of the one in this compose file: set `NOET_MCP_RELAY_URL=` (empty) to use the
address in the pairing code.

## Against the noet-notes sync service

Without `NOET_AUTH`, the program talks to a sync service (`NOET_SERVICE`) with a Supabase session in `token.json`.
The Supabase project is configuration: `NOET_SUPABASE_URL` and `NOET_SUPABASE_ANON_KEY`, or a `supabase.json`
(`{"url": "...", "anonKey": "..."}`) beside `index.js` (`NOET_SUPABASE_FILE` to put it elsewhere). 

`NOET_AUTH=local-token` talks only to a local service on loopback; see the header of `index.js`.

## Tests

`node mcp/test-device.js` (real app in a browser, real `relay.php`; needs PHP and Playwright), and
`test-supabase-config.js`, `test-local-mode.js`, `test-add-attachment.js`, `test-create-with-attachments.js`.
