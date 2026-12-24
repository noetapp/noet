# noet-notes sync service (optional)

A small Node service (no dependencies, `node:sqlite`, Node 24 or newer) that keeps one library per signed-in
user, using Supabase for sign-in only. Most people do not need it: the Docker image's relay syncs devices
without accounts, and cannot read notes. This service **can** read them.

It needs `NOET_DATA_DIR` (absolute), `ALLOWED_ORIGINS`, `SUPABASE_URL` and the publishable key; the header of
`noet-notes-service.mjs` lists every setting. Point the app at it with `serviceUrl`, `supabaseUrl` and
`supabaseAnonKey` in `sync-config.js`. Keep it on a private network.
