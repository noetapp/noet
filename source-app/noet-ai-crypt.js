/* noet-ai-crypt — end-to-end encryption for the AI proxy (host/ai-proxy.php).

   Why: a network HTTPS-inspection proxy (some networks) sees every request in
   the clear — the API key, the Brave key and the note text. Each AI call is therefore
   sealed with a dedicated 32-byte key (NOET_AI_KEY, base64url; NOT the clipboard
   passphrase, NOT NOET_SYNC_TOKEN) that only this browser and the island proxy hold.

   Wire (both directions): POST body = JSON {"v":1,"iv":<b64url 12 bytes>,"ct":<b64url
   ciphertext||16-byte GCM tag>}, Content-Type application/json. Printable on purpose:
   the LiteSpeed WAF in front of noet.online 403s raw binary bodies (AGENTS.md).
   No Authorization / X-noet-Upstream / X-Subscription-Token headers, nothing about
   the mode or upstream endpoint in the URL.

   Request plaintext  {v:1, ts:<ms epoch>, nonce, mode:'chat'|'chat-url'|'models-url'|'search', key:<upstream key>, payload}
     chat-url and models-url also carry url:<upstream chat endpoint> INSIDE this sealed plaintext
     (models-url: the island GETs that endpoint's sibling …/models).
     AAD 'noet-ai/v1/req'
   Response plaintext {status:<upstream HTTP status>, body:<upstream text>} | {status, error}
     AAD 'noet-ai/v1/resp/' + nonce   (binds the answer to THIS request)

   No DOM, no storage: runs in the web app, the iOS shell and the Node tests alike. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NoetAiCrypt = api;
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const V = 1;
const AAD_REQ = 'noet-ai/v1/req';
const AAD_RESP = 'noet-ai/v1/resp/';
/* the protocol strings this client speaks, preferred first; a proxy answers in the one it opened */
const WIRES = [
  { req: AAD_REQ, resp: AAD_RESP },
];
const wireOf = new Map();   // proxy url -> the wire it last answered
const MODES = ['chat', 'chat-url', 'models-url', 'search'];
const URL_MODES = ['chat-url', 'models-url'];   // the sealed envelope carries the upstream url
const subtle = () => {
  const c = (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
  if (!c || !c.subtle) throw new Error('WebCrypto unavailable (needs a secure context)');
  return c;
};

function b64u(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(str) {
  const s = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(s) || s.length % 4 === 1) throw new Error('bad base64');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const enc = (s) => new TextEncoder().encode(s);

/* the pasted NOET_AI_KEY → AES-GCM-256 CryptoKey. Accepts base64url or standard base64. */
async function importKey(keyStr) {
  let raw;
  try { raw = unb64u(keyStr); } catch (e) { throw new Error('AI proxy key is not valid base64'); }
  if (raw.length !== 32) throw new Error('AI proxy key must be 32 bytes (got ' + raw.length + ')');
  return subtle().subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function seal(key, obj, aad) {
  const iv = subtle().getRandomValues(new Uint8Array(12));   // fresh 96-bit IV per message
  const ct = new Uint8Array(await subtle().subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc(aad), tagLength: 128 }, key, enc(JSON.stringify(obj))));
  return { v: V, iv: b64u(iv), ct: b64u(ct) };
}

async function open(key, env, aad) {
  if (!env || env.v !== V || typeof env.iv !== 'string' || typeof env.ct !== 'string') throw new Error('not an encrypted envelope');
  const iv = unb64u(env.iv), ct = unb64u(env.ct);
  if (iv.length !== 12 || ct.length < 16) throw new Error('malformed envelope');
  let pt;
  try {
    pt = await subtle().subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc(aad), tagLength: 128 }, key, ct);
  } catch (e) { throw new Error('could not decrypt (wrong AI proxy key or tampered data)'); }
  return JSON.parse(new TextDecoder().decode(pt));
}

function newNonce() { return b64u(subtle().getRandomValues(new Uint8Array(16))); }

/* One AI proxy call. Returns {status, body} (the upstream's HTTP status + text), or
   throws with a plain-words message. `fetch` is injected so the tests drive this exact
   code path over a real socket. */
async function request(opts) {
  const { fetch: f, url, aiKey, mode, upstreamKey, payload } = opts;
  if (!aiKey) throw new Error('No AI proxy key set — Settings ▸ AI cleanup');
  if (!MODES.includes(mode)) throw new Error('bad mode');
  if (URL_MODES.includes(mode) && (typeof opts.upstreamUrl !== 'string' || !opts.upstreamUrl.trim())) throw new Error(mode + ' requires an upstream URL');
  const key = await importKey(aiKey);
  const known = wireOf.get(url);
  const wires = known ? [known].concat(WIRES.filter((w) => w !== known)) : WIRES;
  let nonce, wire, r, j;
  for (let i = 0; i < wires.length; i++) {
    wire = wires[i];
    nonce = newNonce();
    const inner = { v: V, ts: opts.now ? opts.now() : Date.now(), nonce, mode, key: upstreamKey || '', payload };
    if (URL_MODES.includes(mode)) inner.url = opts.upstreamUrl;
    const env = await seal(key, inner, wire.req);
    r = await f(url, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(env)
    });
    const text = await r.text();
    j = null;
    try { j = JSON.parse(text); } catch (e) {}
    /* refused before anything ran: a proxy that does not know this protocol string cannot open it */
    if (!(r.status === 401 && j && j.error === 'decrypt failed')) break;
  }
  if (!r.ok || !j || j.v !== V) {
    const why = (j && j.error) || (r.status === 403 && !j ? 'blocked before the proxy (WAF?)' : '');
    throw new Error('AI proxy HTTP ' + r.status + (why ? ': ' + why : ''));
  }
  wireOf.set(url, wire);
  const res = await open(key, j, wire.resp + nonce);
  if (res.error) throw new Error('AI proxy: ' + res.error + (res.status ? ' (' + res.status + ')' : ''));
  return { status: res.status | 0, body: typeof res.body === 'string' ? res.body : '' };
}

return { V, AAD_REQ, AAD_RESP, importKey, seal, open, request, newNonce, b64u, unb64u };
});
