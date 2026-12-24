<?php
/**
 * noet AI relay — end-to-end encrypted, stateless apart from a replay cache.
 *
 * Why a relay: z.ai's API (and Brave's search API) do not answer browser CORS
 * preflights, so the app cannot call them page-direct. Why encrypted: a network
 * HTTPS-inspection proxy on some networks reads every request in the clear —
 * the GLM key, the Brave key and the note text. So every call is sealed with a
 * dedicated AES-256-GCM key (NOET_AI_KEY) that only the browser and this script
 * hold. The inspection proxy sees POST /app/ai-proxy.php with an opaque
 * {"v":1,"iv":..,"ct":..} body, and an opaque body back. Nothing about the mode,
 * the keys or the note rides in headers or the URL.
 *
 * Wire (client: source-app/noet-ai-crypt.js):
 *   request  POST JSON {v:1, iv:b64url(12), ct:b64url(ciphertext||tag16)}
 *            plaintext {v:1, ts:<ms>, nonce, mode:'chat'|'chat-url'|'models-url'|'search', key, payload, url?}
 *            AAD 'noet-ai/v1/req'
 *   response 200 JSON {v:1, iv, ct}, plaintext {status, body} | {status, error}
 *            AAD 'noet-ai/v1/resp/<nonce>'
 *   refusals before decryption are plain JSON {ok:false,error} and never echo
 *   anything from the request. Unencrypted (legacy plaintext) requests get 400.
 *
 * The key file lives OUTSIDE public_html: ~/noet-ai-key.php (home of the hosting
 * user, i.e. two levels above this script), containing exactly
 *     <?php return '<NOET_AI_KEY base64url>';
 * Installed once by `the deploy script --install-ai-key` (from a secrets manager). The normal
 * deploy never uploads it. Missing key → 503.
 *
 * Replay guard: a request is accepted only if ts is within ±5 min of server time AND
 * its nonce has not been seen within the last 15 min (one empty file per nonce hash
 * in ~/.noet-ai-nonces, created with exclusive-create 'x'). If that directory
 * cannot be written the proxy fails closed (503).
 *
 * Legacy chat/search use fixed upstreams. chat-url validates the sealed endpoint
 * with ai-url-guard.php and pins a public DNS address; redirects are never followed.
 * models-url carries the same CHAT url; the server derives its sibling GET .../models itself
 * (the client never names another path), with the same guard and pin.
 * Nothing is logged; keys and bodies stay in memory.
 *
 * Test overrides (server env only — a request cannot set these): NOET_AI_KEY_FILE,
 * NOET_AI_NONCE_DIR, and NOET_AI_UPSTREAM_CHAT / _SEARCH, the latter honoured only
 * for http://127.0.0.1 under cli-server (stub upstreams in tests/aiproxy). The
 * NOET_AI_TEST_UPSTREAM_ORIGIN / _DNS / _ORIGIN hooks also require cli-server.
 *
 * NOTE: this host executes PHP scripts inside an enclosing scope, so PHP's
 * `global` keyword does NOT see file-level variables here (verified: allow_origin
 * saw a null pattern while the same value was readable at file level). This file
 * passes all shared state through function parameters and define() constants —
 * never `global`/$GLOBALS.
 */

define('NOET_AI_GUARD_INCLUDE', true);
require __DIR__ . '/ai-url-guard.php';

/* NOET_AI_* is the name of every server setting */
function env_name($name) {
  return $name;
}
function env_or($name, $default) { $v = getenv(env_name($name)); return ($v === false || $v === '') ? $default : $v; }
function local_override($name, $default) {
  $v = getenv(env_name($name));
  return (PHP_SAPI === 'cli-server' && is_string($v) && preg_match('#^http://127\.0\.0\.1:[0-9]{1,5}/#D', $v)) ? $v : $default;
}

define('UPSTREAM_CHAT', local_override('NOET_AI_UPSTREAM_CHAT', 'https://api.z.ai/api/coding/paas/v4/chat/completions'));
define('UPSTREAM_SEARCH', local_override('NOET_AI_UPSTREAM_SEARCH', 'https://api.search.brave.com/res/v1/web/search'));
function key_file() {
  $file = dirname(__DIR__, 2) . '/noet-ai-key.php';
  return $file;
}
define('AI_KEY_FILE', env_or('NOET_AI_KEY_FILE', key_file()));
define('NONCE_DIR', env_or('NOET_AI_NONCE_DIR', dirname(AI_KEY_FILE) . '/.noet-ai-nonces'));
define('ENVELOPE_CAP', 400000);  // wire bytes: 256 KB plaintext cap × 4/3 base64 + slack
define('BODY_CAP', 262144);      // decrypted plaintext — notes are capped far below this
define('UPSTREAM_TIMEOUT', 150);
define('UPSTREAM_RESP_CAP', 1048576);
define('MODELS_RESP_CAP', 4194304);   // model lists with descriptions can be long (size not measured live)
define('TS_WINDOW_MS', 300000);  // ±5 min
define('NONCE_TTL', 900);        // > 2 × window, so a replay inside the window always hits the cache
/* request string => the string its answer is sealed under (defined as AAD_RESP once one opens) */
define('WIRES', array(
  'noet-ai/v1/req' => 'noet-ai/v1/resp/',
));

/* shared-hosting CGI sometimes renames request headers (HTTP_X → REDIRECT_HTTP_X);
   read a named header through every variant PHP exposes. */
function req_header($name) {
  $key = 'HTTP_' . strtoupper(str_replace('-', '_', $name));
  foreach (array($key, 'REDIRECT_' . $key) as $k) {
    if (isset($_SERVER[$k]) && $_SERVER[$k] !== '') return $_SERVER[$k];
  }
  if (function_exists('getallheaders')) {
    foreach (getallheaders() as $h => $v) {
      if (strcasecmp($h, $name) === 0 && $v !== '') return $v;
    }
  }
  return '';
}

function allow_origin() {
  $origin = req_header('Origin');
  $testOrigin = getenv(env_name('NOET_AI_TEST_ORIGIN'));
  if (PHP_SAPI === 'cli-server' && is_string($testOrigin)
      && preg_match('#^http://127\.0\.0\.1:[0-9]{1,5}$#D', $testOrigin) && $origin === $testOrigin) return $origin;
  /* capacitor://localhost = the noet iOS shell (2026-09-23 §20.5) */
  if ($origin && preg_match('#^(https://((homeserver|server|devbox)\.example-tailnet\.ts\.net|noet\.online)(:\d+)?|capacitor://localhost)$#', $origin)) return $origin;
  $ref = req_header('Referer');
  if ($ref) {
    $ref = preg_replace('#^(https://[^/]+).*#', '$1', $ref);
    if (preg_match('#^https://((homeserver|server|devbox)\.example-tailnet\.ts\.net|noet\.online)(:\d+)?$#', $ref)) return $ref;
  }
  return '';
}

function out($body, $code, $cors) {
  http_response_code($code);
  header('Content-Type: application/json; charset=utf-8');
  header('Cache-Control: no-store, max-age=0');
  if ($cors) { header('Access-Control-Allow-Origin: ' . $cors); header('Vary: Origin'); }
  echo $body;
  exit;
}

/* refusal BEFORE a request could be decrypted: fixed message, never request content */
function fail($msg, $code, $cors) { out(json_encode(array('ok' => false, 'error' => $msg)), $code, $cors); }

function b64u_enc($bin) { return rtrim(strtr(base64_encode($bin), '+/', '-_'), '='); }
function b64u_dec($s) {
  if (!is_string($s) || !preg_match('/^[A-Za-z0-9_-]*$/', $s) || strlen($s) % 4 === 1) return false;
  $s = strtr($s, '-_', '+/');
  $pad = strlen($s) % 4;
  if ($pad) $s .= str_repeat('=', 4 - $pad);
  return base64_decode($s, true);
}

function load_key() {
  if (!is_file(AI_KEY_FILE)) return false;
  $k = include AI_KEY_FILE;
  if (!is_string($k)) return false;
  $raw = b64u_dec(rtrim(strtr(trim($k), '+/', '-_'), '='));
  return ($raw !== false && strlen($raw) === 32) ? $raw : false;
}

/* AES-256-GCM open; ct = ciphertext || 16-byte tag (WebCrypto layout). false on ANY failure. */
function gcm_open($key, $ivB64, $ctB64, $aad) {
  $iv = b64u_dec($ivB64);
  $ct = b64u_dec($ctB64);
  if ($iv === false || $ct === false || strlen($iv) !== 12 || strlen($ct) < 16) return false;
  $tag = substr($ct, -16);
  $body = substr($ct, 0, -16);
  $pt = openssl_decrypt($body, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, $aad);
  return $pt === false ? false : $pt;
}

function gcm_seal($key, $plain, $aad) {
  $iv = random_bytes(12);   // fresh IV per response
  $tag = '';
  $ct = openssl_encrypt($plain, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, $aad, 16);
  if ($ct === false) return false;
  return json_encode(array('v' => 1, 'iv' => b64u_enc($iv), 'ct' => b64u_enc($ct . $tag)));
}

/* every answer after a successful decrypt is sealed to the request's nonce */
function reply_sealed($key, $nonce, $obj, $cors) {
  $plain = json_encode($obj, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
  $sealed = $plain === false ? false : gcm_seal($key, $plain, AAD_RESP . $nonce);
  if ($sealed === false) fail('could not seal response', 500, $cors);
  out($sealed, 200, $cors);
}

/* true = first sighting (recorded); false = replay; null = cache unusable (fail closed) */
function nonce_fresh($nonce) {
  if (!is_dir(NONCE_DIR) && !@mkdir(NONCE_DIR, 0700, true) && !is_dir(NONCE_DIR)) return null;
  $now = time();
  if (mt_rand(1, 20) === 1) {   // opportunistic prune of expired markers
    foreach ((array)@glob(NONCE_DIR . '/*.n') as $f) {
      $m = @filemtime($f);
      if ($m !== false && $now - $m > NONCE_TTL) @unlink($f);
    }
  }
  $path = NONCE_DIR . '/' . hash('sha256', $nonce) . '.n';
  $m = @filemtime($path);
  if ($m !== false && $now - $m > NONCE_TTL) @unlink($path);   // expired marker: reusable
  $fh = @fopen($path, 'x');                                   // atomic exclusive create
  if ($fh === false) return file_exists($path) ? false : null;
  fclose($fh);
  return true;
}

function curl_upstream($url, $opts, $pin = null, $cap = UPSTREAM_RESP_CAP) {
  @set_time_limit(0);
  if (!function_exists('curl_init')) return array(false, 0, 'curl unavailable');
  $ch = @curl_init($url);
  if (!$ch) return array(false, 0, 'curl unavailable');
  $resp = ''; $tooLarge = false;
  $test = PHP_SAPI === 'cli-server' && parse_url($url, PHP_URL_SCHEME) === 'http' && parse_url($url, PHP_URL_HOST) === '127.0.0.1';
  $safe = array(
    CURLOPT_PROTOCOLS => $test ? CURLPROTO_HTTP : CURLPROTO_HTTPS,
    CURLOPT_FOLLOWLOCATION => false, CURLOPT_MAXREDIRS => 0, CURLOPT_NOPROXY => '*',
    CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => isset($opts[CURLOPT_TIMEOUT]) ? $opts[CURLOPT_TIMEOUT] : UPSTREAM_TIMEOUT,
    CURLOPT_WRITEFUNCTION => function($ch, $chunk) use (&$resp, &$tooLarge, $cap) {
      if (strlen($resp) + strlen($chunk) > $cap) { $tooLarge = true; return 0; }
      $resp .= $chunk;
      return strlen($chunk);
    }
  );
  if ($pin !== null) {
    $safe[CURLOPT_RESOLVE] = array($pin);
    $safe[CURLOPT_IPRESOLVE] = strpos($pin, ':[') === false ? CURL_IPRESOLVE_V4 : CURL_IPRESOLVE_V6;
  }
  if (!curl_setopt_array($ch, $safe + $opts)) return array(false, 0, 'curl configuration failed');
  $ok = curl_exec($ch);
  $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
  // no curl_close(): no-op since PHP 8, deprecated in 8.5
  if ($tooLarge) return array(false, $code, 'upstream response too large');
  if ($ok === false) return array(false, $code, 'upstream unreachable');
  if ($code >= 300 && $code < 400) return array(false, $code, 'upstream redirected (not followed)');
  return array($resp, $code, '');
}

$CORS = allow_origin();

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
  if ($CORS) {
    header('Access-Control-Allow-Origin: ' . $CORS);
    header('Access-Control-Allow-Headers: content-type');
    header('Access-Control-Allow-Methods: POST, OPTIONS');
    header('Access-Control-Max-Age: 86400');
    header('Vary: Origin');
    http_response_code(204);
  } else {
    http_response_code(403);
  }
  exit;
}

if (!$CORS) fail('origin not allowed', 403, '');
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('encrypted POST envelope required', 400, $CORS);

$raw = file_get_contents('php://input');
if ($raw === '' || $raw === false || strlen($raw) > ENVELOPE_CAP) fail('bad body size', 413, $CORS);
$wire = json_decode($raw, true);
if (!is_array($wire) || !isset($wire['v'], $wire['iv'], $wire['ct']) || $wire['v'] !== 1
    || !is_string($wire['iv']) || !is_string($wire['ct']) || count($wire) !== 3) {
  fail('encrypted envelope required', 400, $CORS);
}

$KEY = load_key();
if ($KEY === false) fail('AI proxy key not installed on server', 503, $CORS);

$plain = false;
foreach (WIRES as $aadReq => $aadResp) {
  $plain = gcm_open($KEY, $wire['iv'], $wire['ct'], $aadReq);
  if ($plain !== false) { define('AAD_RESP', $aadResp); break; }
}
if ($plain === false) fail('decrypt failed', 401, $CORS);   // wrong key and tampering look the same, on purpose
if (strlen($plain) > BODY_CAP) fail('bad body size', 413, $CORS);
$req = json_decode($plain, true);
if (!is_array($req) || !isset($req['v'], $req['ts'], $req['nonce'], $req['mode']) || $req['v'] !== 1
    || !is_int($req['ts']) || !is_string($req['nonce']) || !preg_match('/^[A-Za-z0-9_-]{16,64}$/', $req['nonce'])
    || !in_array($req['mode'], array('chat', 'chat-url', 'models-url', 'search'), true)
    || (in_array($req['mode'], array('chat-url', 'models-url'), true) && !array_key_exists('url', $req))
    || ($req['mode'] === 'chat' && array_key_exists('url', $req))
    || !isset($req['key']) || !is_string($req['key']) || $req['key'] === '' || strlen($req['key']) > 512
    || !isset($req['payload']) || !is_array($req['payload'])) {
  fail('bad envelope contents', 400, $CORS);
}
$nowMs = (int)floor(microtime(true) * 1000);
if (abs($nowMs - $req['ts']) > TS_WINDOW_MS) fail('stale request (check this device\'s clock)', 401, $CORS);
$fresh = nonce_fresh($req['nonce']);
if ($fresh === null) fail('replay cache unavailable', 503, $CORS);
if ($fresh === false) fail('replayed request', 409, $CORS);

$NONCE = $req['nonce'];
$P = $req['payload'];

/* ---------------- search mode: Brave web search ---------------- */

if ($req['mode'] === 'search') {
  if (preg_match('/[\r\n]/', $req['key'])) reply_sealed($KEY, $NONCE, array('status' => 400, 'error' => 'bad search key'), $CORS);
  $params = array();
  foreach (array('q', 'count', 'country', 'extra_snippets') as $p) {
    if (isset($P[$p]) && is_scalar($P[$p]) && (string)$P[$p] !== '') $params[] = $p . '=' . rawurlencode(mb_substr((string)$P[$p], 0, 400));
  }
  if (empty($params)) reply_sealed($KEY, $NONCE, array('status' => 400, 'error' => 'missing query'), $CORS);
  list($resp, $code, $err) = curl_upstream(UPSTREAM_SEARCH . '?' . implode('&', $params), array(
    CURLOPT_TIMEOUT => 30,
    CURLOPT_HTTPHEADER => array('Accept: application/json', 'X-Subscription-Token: ' . $req['key']),
  ));
  if ($resp === false) reply_sealed($KEY, $NONCE, array('status' => 502, 'error' => $err), $CORS);
  reply_sealed($KEY, $NONCE, array('status' => $code ? $code : 502, 'body' => $resp), $CORS);
}

/* ---------------- chat modes: OpenAI-compatible completions ---------------- */

if (preg_match('/[\r\n\s]/', $req['key'])) reply_sealed($KEY, $NONCE, array('status' => 400, 'error' => 'bad GLM key'), $CORS);

/* models-url: GET the provider's model list. The envelope's url is the CHAT endpoint; the
   path is derived here (.../chat/completions -> .../models, query dropped), so a client cannot
   aim this GET anywhere chat-url could not already reach. Same guard, same pin. */
if ($req['mode'] === 'models-url') {
  $mguard = ai_guard_url($req['url']);
  if (!$mguard['ok']) reply_sealed($KEY, $NONCE, array('status' => $mguard['code'] === 'resolver unavailable' ? 503 : 400,
    'error' => $mguard['code'] === 'resolver unavailable' ? 'resolver unavailable' : 'endpoint refused: ' . $mguard['code']), $CORS);
  $parts = parse_url($req['url']);
  $mpath = rtrim(isset($parts['path']) ? $parts['path'] : '', '/');
  if (substr($mpath, -17) !== '/chat/completions')
    reply_sealed($KEY, $NONCE, array('status' => 400, 'error' => 'endpoint refused: not a chat completions url'), $CORS);
  $mpath = substr($mpath, 0, -17) . '/models';
  // pinned: the URL's host must match the normalised RESOLVE host (as chat-url does)
  $murl = ($mguard['pin'] !== null ? 'https://' . $mguard['host']
    : $parts['scheme'] . '://' . $parts['host'] . (isset($parts['port']) ? ':' . $parts['port'] : '')) . $mpath;
  list($resp, $code, $err) = curl_upstream($murl, array(
    CURLOPT_HTTPGET => true, CURLOPT_TIMEOUT => 30,
    CURLOPT_HTTPHEADER => array('Accept: application/json', 'Authorization: Bearer ' . $req['key'])
  ), $mguard['pin'], MODELS_RESP_CAP);
  if ($resp === false) reply_sealed($KEY, $NONCE, array('status' => 502, 'error' => $err), $CORS);
  reply_sealed($KEY, $NONCE, array('status' => $code ? $code : 502, 'body' => $resp), $CORS);
}
if ($req['mode'] === 'chat-url') {
  $guard = ai_guard_url($req['url']);
  if (!$guard['ok']) reply_sealed($KEY, $NONCE, array('status' => $guard['code'] === 'resolver unavailable' ? 503 : 400,
    'error' => $guard['code'] === 'resolver unavailable' ? 'resolver unavailable' : 'endpoint refused: ' . $guard['code']), $CORS);
  // Convert only the payload object: associative decoding would turn {} (or
  // an object with numeric keys) into a messages array and erase its wire type.
  $typedPayload = json_decode($plain)->payload;
  $body = ai_guard_body(is_object($typedPayload) ? get_object_vars($typedPayload) : $typedPayload, $guard['family']);
  if ($body === false) reply_sealed($KEY, $NONCE, array('status' => 400, 'error' => 'bad chat payload'), $CORS);
  $url = $req['url'];
  if ($guard['pin'] !== null) {
    // curl's URL host must match the normalised RESOLVE host, including a trailing dot.
    $parts = parse_url($url);
    $url = 'https://' . $guard['host'] . (isset($parts['path']) ? $parts['path'] : '/')
      . (isset($parts['query']) ? '?' . $parts['query'] : '');
  }
  list($resp, $code, $err) = curl_upstream($url, array(
    CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode($body),
    CURLOPT_HTTPHEADER => array('Content-Type: application/json', 'Accept: application/json', 'Authorization: Bearer ' . $req['key'])
  ), $guard['pin']);
  if ($resp === false) reply_sealed($KEY, $NONCE, array('status' => 502, 'error' => $err), $CORS);
  reply_sealed($KEY, $NONCE, array('status' => $code ? $code : 502, 'body' => $resp), $CORS);
}

// Legacy clients keep their fixed upstream and their injected defaults.
if (!isset($P['model'], $P['messages']) || !is_array($P['messages'])) reply_sealed($KEY, $NONCE, array('status' => 400, 'error' => 'bad chat payload'), $CORS);
// pin the shape the app sends — nothing else rides along
$payload = json_encode(array(
  'model' => $P['model'],
  'messages' => $P['messages'],
  'max_tokens' => isset($P['max_tokens']) ? (int)$P['max_tokens'] : 16000,
  'temperature' => isset($P['temperature']) ? (float)$P['temperature'] : 0.3,
  'thinking' => isset($P['thinking']) ? $P['thinking'] : array('type' => 'disabled'),
));
list($resp, $code, $err) = curl_upstream(UPSTREAM_CHAT, array(
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => $payload,
  CURLOPT_HTTPHEADER => array('Content-Type: application/json', 'Accept: application/json', 'Authorization: Bearer ' . $req['key']),
  CURLOPT_TIMEOUT => UPSTREAM_TIMEOUT,
));
if ($resp === false) reply_sealed($KEY, $NONCE, array('status' => 502, 'error' => $err), $CORS);
reply_sealed($KEY, $NONCE, array('status' => $code ? $code : 502, 'body' => $resp), $CORS);
