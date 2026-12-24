<?php
/**
 * noet clipboard relay — the only server-side piece.
 *
 * Stores ONE encrypted envelope (the clipboard note) plus encrypted attachment
 * blobs, token-gated, expiring after 48h. All payloads arrive encrypted from
 * the browser; this file never sees plaintext and cannot decrypt anything.
 *
 * Configure: set NOET_TOKEN below (deploy script injects a generated one).
 * Empty token = endpoint refuses every request (fails closed).
 */

define('NOET_TOKEN', '{{TOKEN}}');
define('DATA_DIR', __DIR__ . '/__noet-data');
define('META_FILE', 'meta.json');
define('TTL_SECONDS', 48 * 3600);
define('META_CAP', 524288); // 512 KB encrypted envelope is plenty for one note

$NOET_CORS = isset($_SERVER['HTTP_ORIGIN']) && preg_match('#^(https://((homeserver|server|devbox)\.example-tailnet\.ts\.net|noet\.online)(:\\d+)?|capacitor://localhost)$#', $_SERVER['HTTP_ORIGIN'])
  ? $_SERVER['HTTP_ORIGIN'] : '';
/* this host runs scripts inside an enclosing scope, so `global` inside jout()
   cannot see file-level vars — mirror into the true global scope explicitly */
$GLOBALS['NOET_CORS'] = $NOET_CORS;
function jout($arr, $code = 200) {
  global $NOET_CORS;
  http_response_code($code);
  header('Content-Type: application/json; charset=utf-8');
  header('Cache-Control: no-store, max-age=0');
  if ($NOET_CORS) { header('Access-Control-Allow-Origin: ' . $NOET_CORS); header('Vary: Origin'); }
  echo json_encode($arr, JSON_UNESCAPED_SLASHES);
  exit;
}
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
  if ($NOET_CORS) {
    header('Access-Control-Allow-Origin: ' . $NOET_CORS);
    $allow = 'content-type, x-noet-token';
    header('Access-Control-Allow-Headers: ' . $allow);
    header('Access-Control-Allow-Methods: GET, PUT, DELETE, OPTIONS');
    header('Access-Control-Max-Age: 86400');
    header('Vary: Origin');
  }
  http_response_code(204);
  exit;
}

function fail($msg, $code = 400) { jout(array('ok' => false, 'error' => $msg), $code); }

function max_att() {
  $pm = ini_get('post_max_size');
  $bytes = 8 * 1048576; // conservative default
  if ($pm) {
    $pm = trim($pm);
    $unit = strtolower(substr($pm, -1));
    $val = (float)$pm;
    if ($unit === 'k') $val *= 1024;
    elseif ($unit === 'm') $val *= 1048576;
    elseif ($unit === 'g') $val *= 1073741824;
    $bytes = (int)$val;
  }
  return max(1048576, min(20 * 1048576, $bytes - 65536));
}

function ensure_data_dir() {
  if (!is_dir(DATA_DIR)) {
    if (!@mkdir(DATA_DIR, 0750, true)) fail('cannot create data dir', 500);
    @file_put_contents(DATA_DIR . '/.htaccess', "Require all denied\n# Apache 2.2 fallback:\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");
    @file_put_contents(DATA_DIR . '/index.html', '');
  }
  if (!is_writable(DATA_DIR)) fail('data dir not writable', 500);
}

/** Delete every stored artifact older than TTL. Called on each request. */
function expire_old() {
  $now = time();
  foreach (@glob(DATA_DIR . '/*') ?: array() as $f) {
    $base = basename($f);
    if ($base === '.htaccess' || $base === 'index.html') continue;
    if (is_file($f) && ($now - @filemtime($f)) > TTL_SECONDS) @unlink($f);
  }
}

function atomic_put($path, $data) {
  $tmp = $path . '.' . getmypid() . '.tmp';
  if (@file_put_contents($tmp, $data) === false) fail('write failed', 500);
  if (!@rename($tmp, $path)) { @unlink($tmp); fail('rename failed', 500); }
}

function valid_id($id) { return is_string($id) && preg_match('/^[A-Za-z0-9_-]{6,64}$/', $id); }

/* ---- auth ---- */

$token = isset($_SERVER['HTTP_X_NOET_TOKEN']) ? $_SERVER['HTTP_X_NOET_TOKEN'] : '';
// assembled at runtime so a deploy-time token substitution can never rewrite this check
$PLACEHOLDER = '{' . '{TOKEN' . '}' . '}';
if (NOET_TOKEN === '' || NOET_TOKEN === $PLACEHOLDER) fail('endpoint not configured', 503);
if ($token === '' || !hash_equals(NOET_TOKEN, $token)) fail('bad token', 401);

/* ---- dispatch ---- */

ensure_data_dir();
expire_old();

$action = isset($_GET['action']) ? $_GET['action'] : '';

if ($action === 'meta' && $_SERVER['REQUEST_METHOD'] === 'GET') {
  $path = DATA_DIR . '/' . META_FILE;
  if (!is_file($path)) jout(array('ok' => true, 'empty' => true, 'maxAtt' => max_att()));
  $raw = @file_get_contents($path);
  if ($raw === false) fail('cannot read meta', 500);
  $meta = json_decode($raw, true);
  if (!is_array($meta)) fail('meta corrupt', 500);
  $meta['maxAtt'] = max_att();
  jout(array('ok' => true, 'empty' => false, 'meta' => $meta));
}

if ($action === 'meta' && $_SERVER['REQUEST_METHOD'] === 'PUT') {
  $raw = file_get_contents('php://input');
  if (strlen($raw) > META_CAP) fail('meta too large');
  $m = json_decode($raw, true);
  if (!is_array($m)) fail('bad json');
  foreach (array('v', 'salt', 'iv', 'ct', 'updated') as $k) {
    if (!isset($m[$k])) fail('missing field: ' . $k);
  }
  if (!is_numeric($m['updated'])) fail('updated must be numeric');
  foreach (array('salt', 'iv', 'ct') as $k) {
    if (!is_string($m[$k]) || strlen($m[$k]) > 65536 || !preg_match('/^[A-Za-z0-9+\/=]+$/', $m[$k])) {
      fail('bad field: ' . $k);
    }
  }
  atomic_put(DATA_DIR . '/' . META_FILE, $raw);
  jout(array('ok' => true, 'maxAtt' => max_att()));
}

if ($action === 'att' && $_SERVER['REQUEST_METHOD'] === 'PUT') {
  $id = isset($_GET['id']) ? $_GET['id'] : '';
  if (!valid_id($id)) fail('bad id');
  $b64 = file_get_contents('php://input');
  if ($b64 === '') fail('empty body');
  if (strlen($b64) > max_att()) fail('attachment too large (max ' . max_att() . ' bytes)', 413);
  // printable-body protocol: the LiteSpeed WAF in front of this host rejects
  // any request body containing raw binary bytes with a 403 BEFORE PHP runs
  // (proven live 2026-09-15: ASCII body 200, same URL with null bytes 403) —
  // so uploads carry base64, exactly like the meta envelope, which is why
  // text sync always worked while every attachment upload ever 403'd unseen.
  // Whitespace is tolerated for CLI clients; strict decode otherwise so an
  // old client's raw-binary body fails cleanly instead of storing garbage.
  $b64 = preg_replace('/\s+/', '', $b64);
  $raw = base64_decode($b64, true);
  if ($raw === false || $raw === '') fail('bad base64 body');
  atomic_put(DATA_DIR . '/att-' . $id . '.bin', $raw);
  jout(array('ok' => true, 'maxAtt' => max_att()));
}

if ($action === 'att' && $_SERVER['REQUEST_METHOD'] === 'GET') {
  $id = isset($_GET['id']) ? $_GET['id'] : '';
  if (!valid_id($id)) fail('bad id');
  $path = DATA_DIR . '/att-' . $id . '.bin';
  if (!is_file($path)) fail('no such attachment (it may have expired)', 404);
  $raw = @file_get_contents($path);
  if ($raw === false) fail('cannot read attachment', 500);
  // base64 in JSON keeps the client simple; attachments are capped well below memory concerns
  jout(array('ok' => true, 'id' => $id, 'size' => strlen($raw),
             'maxAtt' => max_att(), 'data' => base64_encode($raw)));
}

if ($action === 'att' && $_SERVER['REQUEST_METHOD'] === 'DELETE') {
  $id = isset($_GET['id']) ? $_GET['id'] : '';
  if (!valid_id($id)) fail('bad id');
  $path = DATA_DIR . '/att-' . $id . '.bin';
  // idempotent: deleting an already-gone blob is success (the TTL sweep may have
  // taken it, or the same remove synced from a second machine)
  if (is_file($path) && !@unlink($path)) fail('cannot delete attachment', 500);
  jout(array('ok' => true, 'maxAtt' => max_att()));
}

if ($action === 'clear') {
  foreach (@glob(DATA_DIR . '/*') ?: array() as $f) {
    $base = basename($f);
    if ($base === '.htaccess' || $base === 'index.html') continue;
    @unlink($f);
  }
  jout(array('ok' => true, 'maxAtt' => max_att()));
}

fail('unknown action', 404);
