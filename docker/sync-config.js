/* noet sync config for the Docker image. The web copy served by this container syncs, when the
   user turns sync on, with the relay in the same container: nothing is sent anywhere else.
   Sync stays off until then. Keys: see the header of source-app/sync-config.js. */
window.__NOET_SYNC_CONFIG = {
  devsync: { relayUrl: location.origin }
};
