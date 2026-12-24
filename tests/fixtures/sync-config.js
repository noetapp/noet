/* Sample sync config the browser checks start from. They rewrite the service, relay and sign-in
   addresses to local test servers; every address here is a placeholder. */
window.__NOET_SYNC_CONFIG = {
  supabaseUrl: 'https://exampleprojectref000.supabase.co',
  supabaseAnonKey: 'sb_publishable_example',
  serviceUrl: 'https://notes.example.com:5552',
  appUrl: 'https://notes.example.com:5553',
  workCopyHost: 'work.example.com',
  authBridge: 'https://notes.example.com/app/auth-bridge.html',
  relayUrl: 'https://notes.example.com/app/clipboard.php',
  aiRelayUrl: 'https://notes.example.com/app/ai-proxy.php'
};
