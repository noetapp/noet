/* noet native auth (plan §9) — Supabase PKCE + ASWebAuthenticationSession + Keychain.
   UMD + DOM-free core so Node tests `require` it (tests/auth/).

   WEB: inert. `NoetAuth.isNative()` is false and Cloud keeps today's redirect/bridge
   flow byte-for-byte; nothing in here runs.
   iOS: Cloud.init() calls NoetAuth.attachCloud(Cloud), which creates the Supabase
   client with flowType 'pkce' + KeychainStorage, and owns the session rules:

   - refresh before an API call when the access token has < 60 s left
   - a service 401 → refresh once → retry once
   - network errors NEVER sign out: the (possibly stale) session is kept and retried
   - only invalid_grant / refresh-token-not-found / already-used → state 'auth-needed'
   - NO auth event clears the local store, the outbox or the mirror (this file never
     touches them — it only holds tokens)
   - kv.user_id is pinned on first sign-in; a different GitHub user blocks sync
   - the #link= refresh-token handoff is never used on native: the phone has its own
     refresh-token lineage (single-consumer rotation, AGENTS.md) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NoetAuth = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const REFRESH_MARGIN_MS = 60 * 1000;
  const CALLBACK_URL = 'noet://auth-callback';

  /* ---- Keychain adapter: the Supabase `storage` contract (async get/set/remove) ---- */
  function KeychainStorage(plugin) {
    return {
      isKeychain: true,
      async getItem(key) {
        const r = await plugin.secureGet({ key });
        return r && typeof r.value === 'string' ? r.value : null;
      },
      async setItem(key, value) { await plugin.secureSet({ key, value: String(value) }); },
      async removeItem(key) { await plugin.secureRemove({ key }); }
    };
  }

  /* ---- error classification ---- */
  // The refresh token itself is dead: only a new sign-in helps.
  function isDeadGrant(err) {
    if (!err) return false;
    const code = String(err.code || err.error_code || '');
    if (/^(refresh_token_not_found|refresh_token_already_used|invalid_grant|session_not_found)$/.test(code)) return true;
    const msg = String(err.message || err.error_description || err.error || '');
    return /invalid_grant|refresh token not found|invalid refresh token|refresh token.*already used/i.test(msg);
  }
  // Anything that is not a definitive "dead grant" is treated as transient (network,
  // 5xx, timeouts, retryable fetch errors) — the session is kept.
  function isTransient(err) { return !!err && !isDeadGrant(err); }

  function parseCallback(url) {
    let u;
    try { u = new URL(url); } catch (e) { return { error: 'bad callback url' }; }
    const q = new URLSearchParams(u.search);
    // Supabase puts errors in the query (PKCE) and occasionally in the fragment
    const h = new URLSearchParams((u.hash || '').replace(/^#/, ''));
    const err = q.get('error_description') || q.get('error') || h.get('error_description') || h.get('error');
    if (err) return { error: err };
    const code = q.get('code');
    return code ? { code } : { error: 'no code in callback' };
  }

  /* ---- the core: pure over injected client / storage / kv / clock ----
     opts: { client (supabase-like), kv {get(k),set(k,v)} async, now() ms,
             storage + storageKey (to read a stale session when getSession fails offline),
             onChange(core) } */
  function createCore(opts) {
    const client = opts.client;
    const now = opts.now || (() => Date.now());
    const kv = opts.kv;
    const onChange = opts.onChange || (() => {});
    const core = {
      session: null,
      state: 'signed-out',     // signed-out | ok | offline | auth-needed | blocked
      message: '',
      refreshing: null
    };
    const set = (state, message) => { core.state = state; core.message = message || ''; onChange(core); };

    // Adopt a session: user pin check, then publish. Never throws.
    core.adopt = async function adopt(session, stale) {
      if (!session) return false;
      const uid = session.user && session.user.id;
      if (kv && uid) {
        // QA D2: an unreadable pin is NOT "no pin". Reading it before the SQLite store
        // opened threw, the catch left pinned = null, the pin was overwritten with the new
        // uid and a different GitHub user got in. Fail closed: block, never write.
        let pinned = null;
        try { pinned = await kv.get('user_id'); }
        catch (e) {
          core.session = null;
          set('blocked', 'Sync is paused: this device could not confirm which account its library belongs to (' + String((e && e.message) || e) + '). Your notes are untouched — close and reopen the app to retry.');
          return false;
        }
        if (!pinned) { try { await kv.set('user_id', uid); } catch (e) {} }
        else if (pinned !== uid) {
          const who = (session.user.user_metadata && (session.user.user_metadata.user_name || session.user.user_metadata.preferred_username)) || uid;
          core.session = null;
          set('blocked', 'Signed in as ' + who + ', but this device\'s library belongs to a different account — sync is blocked. Sign out and sign in with the original GitHub account.');
          return false;
        }
      }
      core.session = session;
      set(stale ? 'offline' : 'ok');
      return true;
    };

    function expiresAtMs(s) {
      if (!s) return 0;
      if (s.expires_at) return s.expires_at * 1000;
      return 0;
    }
    core.needsRefresh = function (s) {
      const e = expiresAtMs(s || core.session);
      return !e || e - now() < REFRESH_MARGIN_MS;
    };

    // One refresh at a time. Returns true iff we now hold a fresh session.
    core.refresh = function refresh() {
      if (core.refreshing) return core.refreshing;
      const s = core.session;
      if (!s || !s.refresh_token) return Promise.resolve(false);
      core.refreshing = (async () => {
        try {
          const res = await client.auth.refreshSession({ refresh_token: s.refresh_token });
          const err = res && res.error;
          const fresh = res && res.data && res.data.session;
          if (err || !fresh) {
            if (err && isDeadGrant(err)) {
              core.session = null;
              set('auth-needed', 'Sign-in expired — sign in again. Your notes on this device are untouched.');
            } else {
              set('offline', 'Offline — will retry.');   // keep core.session
            }
            return false;
          }
          return core.adopt(fresh, false);
        } catch (e) {
          if (isDeadGrant(e)) {
            core.session = null;
            set('auth-needed', 'Sign-in expired — sign in again. Your notes on this device are untouched.');
          } else set('offline', 'Offline — will retry.');
          return false;
        } finally { core.refreshing = null; }
      })();
      return core.refreshing;
    };

    core.ensureFresh = async function ensureFresh() {
      if (core.session && core.needsRefresh()) await core.refresh();
      return core.session;
    };

    // Wrap an engine transport (method, path, body) → {status, json}.
    core.wrapTransport = function (transport) {
      return async function (method, path, body) {
        if (core.state === 'blocked') throw new Error(core.message);
        await core.ensureFresh();
        if (!core.session) throw new Error(core.message || 'not signed in');
        let r = await transport(method, path, body);
        if (r && r.status === 401) {
          const ok = await core.refresh();
          if (ok) r = await transport(method, path, body);
        }
        return r;
      };
    };

    // Startup: load the persisted session. Offline with an expired access token must
    // stay signed in, so a failed getSession falls back to the raw stored session.
    // The raw stored session is adopted FIRST (no network), so an offline launch is
    // signed in immediately instead of after supabase-js's retry backoff (~25 s).
    core.load = async function load() {
      let provisional = false;
      if (opts.storage && opts.storageKey) {
        try {
          const raw = await opts.storage.getItem(opts.storageKey);
          const stored = raw ? JSON.parse(raw) : null;
          const st = stored && (stored.currentSession || stored);
          if (st && st.access_token && st.refresh_token) provisional = await core.adopt(st, core.needsRefresh(st));
        } catch (e) {}
      }
      if (core.state === 'blocked') return false;
      let s = null, err = null;
      try {
        const r = await client.auth.getSession();
        s = r && r.data && r.data.session;
        err = r && r.error;
      } catch (e) { err = e; }
      if (s) return core.adopt(s, false);
      if (err && isDeadGrant(err)) {
        core.session = null;
        set('auth-needed', 'Sign-in expired — sign in again. Your notes on this device are untouched.');
        return false;
      }
      if (provisional) { set('offline', 'Offline — will retry.'); return true; }
      set('signed-out');
      return false;
    };

    // Supabase auth events. SIGNED_OUT from a dead refresh → auth-needed; a null
    // session on any other event (e.g. INITIAL_SESSION while offline) is ignored.
    core.onAuthEvent = function (ev, s) {
      if (s) { if (!core.session || s.access_token !== core.session.access_token) core.adopt(s, false); return; }
      if (ev === 'SIGNED_OUT' && !core.userSignedOut && core.session) {
        core.session = null;
        set('auth-needed', 'Sign-in expired — sign in again. Your notes on this device are untouched.');
      }
    };

    // Sign-in: PKCE authorize URL → system auth sheet → code exchange.
    core.signIn = async function signIn(oauth) {
      const r = await client.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo: CALLBACK_URL, skipBrowserRedirect: true }
      });
      if (r && r.error) throw r.error;
      const url = r && r.data && r.data.url;
      if (!url) throw new Error('no authorize url');
      const res = await oauth({ url, callbackScheme: 'noet' });
      return core.complete(res && res.url);
    };

    core.complete = async function complete(callbackUrl) {
      const p = parseCallback(callbackUrl);
      if (p.error) throw new Error(p.error);
      const r = await client.auth.exchangeCodeForSession(p.code);
      if (r && r.error) throw r.error;
      const s = r && r.data && r.data.session;
      if (!s) throw new Error('code exchange returned no session');
      core.userSignedOut = false;
      return core.adopt(s, false);
    };

    core.signOut = async function signOut() {
      core.userSignedOut = true;
      try { await client.auth.signOut({ scope: 'local' }); } catch (e) {}
      core.session = null;
      set('signed-out');
    };

    return core;
  }

  /* ---- browser glue (iOS only) ---- */
  function cap() { return typeof window !== 'undefined' && window.Capacitor; }
  function isNative() {
    const C = cap();
    return !!(C && typeof C.isNativePlatform === 'function' && C.isNativePlatform());
  }
  function plugin() {
    const C = cap();
    if (!C) return null;
    if (C.Plugins && C.Plugins.NoetNative) return C.Plugins.NoetNative;
    return C.registerPlugin ? C.registerPlugin('NoetNative') : null;
  }
  // kv.user_id lives in the native SQLite kv table (plan §7). Through the platform
  // store, never the plugin directly: store.query awaits the connection being OPEN (QA D2 —
  // the old direct plugin read ran before it on cold launch: "Database noet not opened"),
  // and store.execSet is serialised with saves/commits on the plugin's one connection.
  // A broken or absent store throws, which createCore treats as "pin unreadable": blocked.
  function storeKv() {
    const st = () => {
      const P = window.__noetPlatform, s = P && P.store;
      if (!s || s.broken || typeof s.query !== 'function' || typeof s.execSet !== 'function') throw new Error('local store not ready');
      return s;
    };
    return {
      async get(k) { const rows = await st().query('SELECT v FROM kv WHERE k=?', [k]); return rows && rows[0] ? rows[0].v : null; },
      async set(k, v) { await st().execSet([{ statement: 'INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)', values: [k, v] }]); }
    };
  }

  // Wire Cloud (noet-extras.js) to the native flow. Cloud keeps its public surface.
  function attachCloud(Cloud, deps) {
    const d = deps || {};
    const cfg = window.__NOET_SYNC_CONFIG;
    const P = plugin();
    if (!cfg || !window.supabase || !P) return null;
    const storage = KeychainStorage(P);
    const ref = /https:\/\/([^.]+)\./.exec(cfg.supabaseUrl);
    const storageKey = 'sb-' + (ref ? ref[1] : 'noet') + '-auth-token';
    const client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: true, persistSession: true, storage, storageKey },
      // late-bound so the test build can stub the network (the private iOS test probe).
      // No-progress timeout (QA D1): a stalled token refresh would hold core.refreshing
      // forever and with it every wrapped sync request.
      global: { fetch: (u, i) => window.NoetSyncEngine && window.NoetSyncEngine.timedFetch
        ? window.NoetSyncEngine.timedFetch(u, i, { fetch: (x, y) => window.fetch(x, y) })
        : window.fetch(u, i) }
    });
    Cloud.client = client;
    const core = createCore({
      client, storage, storageKey, now: () => Date.now(),
      kv: storeKv(),
      onChange: (c) => {
        Cloud.authState = c.state;
        Cloud.authMsg = (c.state === 'ok') ? '' : c.message;
        const had = !!Cloud.session;
        Cloud.session = c.session;
        if (c.session && (c.state === 'ok' || c.state === 'offline')) {
          if (!had) Cloud.applyEnabled();
        } else if (had) Cloud.applyEnabled();
        if (c.state === 'blocked' || c.state === 'auth-needed') {
          Cloud.state = 'err'; Cloud.err = c.message;
          if (d.toast) d.toast(c.message, true, 12000);
        }
        if (d.render) d.render();
      }
    });
    client.auth.onAuthStateChange((ev, s) => core.onAuthEvent(ev, s));
    /* until the stored session has been read, the account is neither in nor out (device sync asks) */
    core.load().finally(() => { Cloud.authSettled = true; });
    const oauth = (o) => P.oauth(o);
    return {
      core, client, storage, storageKey,
      wrapTransport: (t) => core.wrapTransport(t),
      async signIn() {
        const ok = await core.signIn(oauth);
        if (ok) { try { localStorage.setItem('noet.cloud.on', '1'); } catch (e) {} Cloud.applyEnabled(); }
        return ok;
      },
      async complete(url) {
        const ok = await core.complete(url);
        if (ok) { try { localStorage.setItem('noet.cloud.on', '1'); } catch (e) {} Cloud.applyEnabled(); }
        return ok;
      },
      signOut: () => core.signOut()
    };
  }

  return { KeychainStorage, createCore, parseCallback, isDeadGrant, isTransient, isNative, attachCloud, plugin, REFRESH_MARGIN_MS, CALLBACK_URL };
});
