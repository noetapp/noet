/* noet sync config: the CLEAN-INSTALL default. A fresh clone runs with this file: no sync service,
   no sign-in, no clipboard relay, no AI proxy relay, no work-copy rules. Deployments replace it at
   stage time with one of config/sync/*.js (scripts/stage-bundle.sh --sync-config <file>).
   Keys, all optional (absent = off):
     supabaseUrl, supabaseAnonKey  cloud sign-in (Supabase, auth only); absent = sync off
     serviceUrl                    sync service base URL
     appUrl                        origin of the personal web copy (the "open tailnet app" handoff)
     authBridge                    OAuth landing page that hands the token back to the copy that started it
     relayUrl                      clipboard relay
     aiRelayUrl                    AI proxy relay (host/ai-proxy.php); absent = the proxy route is unavailable
     workCopy                      true = this copy is a work copy: no personal sign-in, no work sign-in code,
                                   no direct AI route
     workCopyHost                  host name of the work copy, for prose only
     devsync                       device sync, optional: { relayUrl, gateUrl }. Only our own relay
                                   shows plan limits: relay.noet.online, or relayUrl with hosted: true.
                                   checkoutUrl turns on Upgrade (default: CHECKOUT_URL in noet-devsync.js)
   Public-by-design values (Supabase's anon key is a publishable client key) live in config/sync/. */
window.__NOET_SYNC_CONFIG = {};
