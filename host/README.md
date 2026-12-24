# PHP relays (optional)

For a plain PHP web host. Neither is needed for the Docker image's device sync.

- `clipboard.php` shares the encrypted clipboard note between machines. Replace `{{TOKEN}}` with a long random
  token (empty or unreplaced refuses everything), and set the allowed origins near the top of the file.
- `ai-proxy.php` (with `ai-url-guard.php`) relays AI cleanup calls, sealed with a shared key, for providers
  that block browser calls. It reads the key from `noet-ai-key.php` **outside** the web root
  (`<?php return '<32 random bytes, base64url>';`). Set the allowed origins near the top.

Point the app at them with `relayUrl` and `aiRelayUrl` in `sync-config.js`.
