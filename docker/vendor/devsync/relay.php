<?php
/**
 * devsync relay, protocol v1 (spec/PROTOCOL.md sections 8 and 12). One file, no dependencies.
 *
 * Stores ciphertext and metadata only: never plaintext, never an email, never a raw IP
 * (the per-IP limiter keys on SHA-256(rateSalt | REMOTE_ADDR)). Shape follows noet's
 * host/clipboard.php: flock'd files, temp-file-and-rename writes, JSON replies.
 *
 * Config: the block below. A relay.config.php beside this file returns an array that
 * overrides it; under `php -S` the file named by env DEVSYNC_CONFIG overrides both.
 *
 *   php -S 127.0.0.1:8080 php/relay.php
 *   php relay.php --sweep        expiry and delivery over all mailboxes (12.4: at least hourly)
 *
 * Large uploads: newer `php -S` builds refuse bodies over post_max_size, so raise it (-d post_max_size=32M).
 */

// ---- config -----------------------------------------------------------------------
$DS_CFG = [
    'dataDir'             => __DIR__ . '/__devsync-data', // created 0700; keep it out of the web root
    'basePath'            => '',        // mount prefix such as '/devsync'; '' = PATH_INFO, else REQUEST_URI
    'requireGate'         => false,     // gate token, on what gateScope says
    'gateSecret'          => '',        // HMAC key shared with pin-lib.php (NOET_GATE_SECRET)
    'gateEpoch'           => '1',       // pin-lib NOET_PIN_EPOCH
    'corsOrigins'         => [],        // exact origins, e.g. ['https://app.example.org']; '*' = any (12.9)
    'retentionDays'       => 30,
    'mailboxMaxEnvelopes' => 20000,
    'maxMailboxes'        => 10000,
    'snapshotMaxBytes'    => 16777216,  // 16 MiB
    'rateWritesPerMinute' => 300,       // per IP: every POST, PUT, DELETE
    'rateReadsPerMinute'  => 600,       // per IP: every GET
    'rateCreatesPerHour'  => 10,        // per IP: mailbox creations
    'testClock'           => false,     // php -S only: enables PUT /v1/_test/clock
    // Section 12.1. null = unset: the default then depends on delivery (ds_settings).
    'delivery'            => null,      // 'retain' (default) or 'until-synced'
    'gateScope'           => null,      // 'writes' or 'create'
    'maxDevices'          => null,      // until-synced only, >= 2
    'fileMaxBytes'        => null,      // plaintext bytes per file; 0 = no file routes
    'fileRetentionDays'   => null,      // 0 = until deleted (retain only)
    'mailboxMaxFiles'     => null,      // files, and separately wanted ids
    'mailboxMaxBytes'     => null,      // stored bytes per mailbox
    'personMaxBytes'      => null,      // stored bytes per owner; 0 = off
    'personMaxMailboxes'  => null,      // mailboxes per owner; 0 = off
    'relayMaxBytes'       => null,      // stored bytes, whole relay; 0 = off
    'domainMaxBytes'      => null,      // stored bytes per email domain; 0 = off
    'domainMaxMailboxes'  => null,      // mailboxes per email domain; 0 = off
    'exemptDomains'       => null,      // domains with no domain limit; null = DS_PUBLIC_DOMAINS
    // Section 12.11: the paid plan. No owner is on it unless billing (deploy/paddle-webhook.php) says so.
    'plusFileMaxBytes'    => 99614691, // plaintext per file; the blob is then exactly 100 MiB
    'plusMaxBytes'        => 2147483648, // stored bytes per Plus owner, 2 GiB
    'paddleSecret'        => '',        // Paddle notification secret; '' = billing off
    'paddlePriceId'       => '',        // the price that grants Plus; '' = billing off
];
if (is_file(__DIR__ . '/relay.config.php')) {
    $DS_CFG = array_merge($DS_CFG, require __DIR__ . '/relay.config.php');
}
if (PHP_SAPI === 'cli-server' && (($f = getenv('DEVSYNC_CONFIG')) !== false) && $f !== '' && is_file($f)) {
    $DS_CFG = array_merge($DS_CFG, require $f);
}

// ---- protocol constants (not configurable) ----------------------------------------
const DS_ENVELOPE_MAX   = 524288;           // serialised envelope, bytes (6.2)
const DS_PAGE_BYTES     = 4194304;          // GET page byte budget (8.4)
const DS_SKEW_MS        = 300000;           // request time window (7.2)
const DS_REPLAY_MS      = 600000;           // DELETE signature replay cache (7.2)
const DS_SWEEP_MS       = 3600000;          // full sweep at most hourly (8.5)
const DS_RATE_KEEP_S    = 7200;             // rate counter files kept this long
const DS_MAX_CLOCK_MS   = 315360000000;     // test clock bound, +-10 years
const DS_MAX_DSEQ       = 9007199254740991;
const DS_BLOB_OVERHEAD  = 29;               // version, iv, tag (12.6)
const DS_UPLOAD_MS      = 3600000;          // how old a file PUT's time may be (12.2)
const DS_HANDOVER_MS    = 600000;           // silent re-send assignee is replaced (12.5)
const DS_WANT_DEVICES   = 32;               // devices wanting one id (retain has no device list)
const DS_DEV_RE         = '/^[A-Za-z0-9_-]{8}\z/D';
// Section 12.8: public mail services, whose addresses are unrelated people.
const DS_PUBLIC_DOMAINS = [
    'gmail.com', 'googlemail.com',
    'outlook.com', 'outlook.de', 'outlook.fr', 'outlook.es', 'outlook.it', 'outlook.jp', 'outlook.com.au', 'outlook.com.br',
    'hotmail.com', 'hotmail.co.uk', 'hotmail.de', 'hotmail.fr', 'hotmail.es', 'hotmail.it', 'hotmail.ca',
    'live.com', 'live.co.uk', 'live.de', 'live.fr', 'live.it', 'live.nl', 'live.ca', 'live.com.au', 'msn.com',
    'icloud.com', 'me.com', 'mac.com', 'appleid.com',
    'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'yahoo.co.jp', 'yahoo.ca', 'yahoo.de', 'yahoo.fr', 'yahoo.es',
    'yahoo.it', 'yahoo.com.au', 'yahoo.com.br', 'yahoo.com.mx', 'ymail.com', 'rocketmail.com',
    'proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me', 'aol.com', 'fastmail.com', 'fastmail.fm',
    'gmx.com', 'gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch', 'web.de', 't-online.de', 'mail.com', 'zoho.com', 'hey.com',
    'tutanota.com', 'tutamail.com', 'tuta.io', 'duck.com', 'yandex.com', 'yandex.ru', 'mail.ru',
    'qq.com', '163.com', '126.com', 'naver.com',
    'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'cox.net', 'charter.net',
    'btinternet.com', 'orange.fr', 'free.fr', 'libero.it',
    // more regional and ISP mail
    'yandex.by', 'yandex.kz', 'yandex.ua', 'ya.ru', 'bk.ru', 'inbox.ru', 'list.ru', 'zoho.eu', 'zoho.in', 'zohomail.com',
    'tutanota.de', 'tuta.com', 'keemail.me', 'gmx.co.uk', 'gmx.fr', 'gmx.es', 'freenet.de', 'wanadoo.fr', 'sfr.fr',
    'laposte.net', 'virgilio.it', 'tiscali.it', 'alice.it', 'wp.pl', 'o2.pl', 'onet.pl', 'interia.pl', 'seznam.cz',
    'ziggo.nl', 'kpnmail.nl', 'telenet.be', 'skynet.be', 'bluewin.ch', 'sky.com', 'virginmedia.com', 'ntlworld.com',
    'blueyonder.co.uk', 'talktalk.net', 'rogers.com', 'shaw.ca', 'sympatico.ca', 'videotron.ca', 'bigpond.com',
    'bigpond.net.au', 'optusnet.com.au', 'xtra.co.nz', 'frontier.com', 'earthlink.net', 'juno.com', 'windstream.net',
    'optonline.net', 'rr.com', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'rediffmail.com', 'daum.net', 'hanmail.net',
    'foxmail.com', 'sina.com', 'sohu.com', 'yeah.net',
];
// Suffixes under which the registrable domain takes three labels. Short on purpose, not a public-suffix list:
// under a country code, a generic second label (DS_GENERIC_LABELS) counts as a suffix too.
const DS_GENERIC_LABELS = ['com', 'co', 'net', 'org', 'edu', 'gov', 'ac', 'or', 'ne', 'gen'];
const DS_TWO_PART_SUFFIXES = [
    'co.uk', 'org.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'ac.uk', 'gov.uk', 'sch.uk', 'nhs.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'co.nz', 'net.nz', 'org.nz', 'ac.nz',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'co.kr', 'or.kr', 'co.in', 'net.in', 'org.in', 'ac.in',
    'co.za', 'org.za', 'com.br', 'org.br', 'com.mx', 'com.ar', 'com.co', 'com.cn', 'org.cn', 'edu.cn',
    'com.hk', 'com.sg', 'com.tw', 'com.tr', 'com.my', 'co.il', 'co.id',
];

final class DsStorage extends RuntimeException {}

// ---- entry point ------------------------------------------------------------------
if (defined('DEVSYNC_LIB')) {
    return;                              // included for its functions and config (paddle-webhook.php)
}
if (PHP_SAPI === 'cli') {
    exit(ds_cli($argv));
}
try {
    ds_main();
} catch (Throwable $e) {
    error_log('devsync: ' . get_class($e) . ': ' . $e->getMessage());
    ds_out(503, '{"error":"unavailable"}');
}
ds_out(500, '{"error":"internal"}');

function ds_cli(array $argv): int
{
    global $DS_CFG;
    if (($argv[1] ?? '') !== '--sweep') {
        fwrite(STDERR, "usage: php relay.php --sweep\n");
        return 2;
    }
    try {
        $cfg = ds_settings($DS_CFG);
        if ($cfg === null) {
            fwrite(STDERR, "devsync: misconfigured\n");
            return 1;
        }
        $root = ds_root($cfg);
        $now = ds_now($root, $cfg);
        ds_write("$root/sweep-at", (string)$now);
        $failed = ds_sweep($root, $cfg, $now);
    } catch (Throwable $e) {
        fwrite(STDERR, 'devsync: ' . $e->getMessage() . "\n");
        return 1;
    }
    return $failed === 0 ? 0 : 1;
}

/** Section 12.1: fills the unset keys for the delivery mode. null when a value is unknown. */
function ds_settings(array $cfg): ?array
{
    $delivery = $cfg['delivery'] ?? 'retain';
    if (!in_array($delivery, ['retain', 'until-synced'], true)) {
        return null;
    }
    $sync = $delivery === 'until-synced';
    $cfg['delivery'] = $delivery;
    $cfg['gateScope'] ??= $sync ? 'create' : 'writes';
    if (!in_array($cfg['gateScope'], ['writes', 'create'], true)) {
        return null;
    }
    $cfg['maxDevices'] = $sync ? (int)($cfg['maxDevices'] ?? 5) : 0;
    if ($sync && $cfg['maxDevices'] < 2) {
        return null;
    }
    $cfg['fileMaxBytes'] = (int)($cfg['fileMaxBytes'] ?? 26214400);
    $cfg['fileRetentionDays'] = (int)($sync ? $cfg['retentionDays'] : ($cfg['fileRetentionDays'] ?? $cfg['retentionDays']));
    $cfg['mailboxMaxFiles'] = (int)($cfg['mailboxMaxFiles'] ?? 2000);
    $cfg['personMaxBytes'] = (int)($cfg['personMaxBytes'] ?? 209715200);
    $cfg['personMaxMailboxes'] = (int)($cfg['personMaxMailboxes'] ?? 4);
    $cfg['relayMaxBytes'] = (int)($cfg['relayMaxBytes'] ?? ($sync ? 21474836480 : 0));
    $cfg['domainMaxBytes'] = (int)($cfg['domainMaxBytes'] ?? 5 * $cfg['personMaxBytes']);
    $cfg['domainMaxMailboxes'] = (int)($cfg['domainMaxMailboxes'] ?? 5 * $cfg['personMaxMailboxes']);
    $cfg['exemptDomains'] ??= DS_PUBLIC_DOMAINS;
    if (!is_array($cfg['exemptDomains'])) {
        return null;
    }
    $cfg['mailboxMaxBytes'] = (int)($cfg['mailboxMaxBytes']
        ?? ($sync ? ($cfg['personMaxBytes'] ?: 209715200) : 52428800));
    return $cfg;
}

function ds_main(): void
{
    global $DS_CFG, $DS_CORS;
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $cfg = ds_settings($DS_CFG);
    if ($cfg === null) {
        ds_err(503, 'misconfigured');
    }

    // Protocol path: basePath strips a mount prefix; otherwise PATH_INFO, else REQUEST_URI.
    $uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
    if (!is_string($uriPath)) {
        $uriPath = '/';
    }
    $base = rtrim((string)$cfg['basePath'], '/');
    if ($base !== '') {
        if (!str_starts_with($uriPath, '/' . ltrim($base, '/') . '/')) {
            ds_err(404, 'not_found');
        }
        $path = substr($uriPath, strlen('/' . ltrim($base, '/')));
    } else {
        $path = (isset($_SERVER['PATH_INFO']) && $_SERVER['PATH_INFO'] !== '') ? $_SERVER['PATH_INFO'] : $uriPath;
    }
    $qs = $_SERVER['QUERY_STRING'] ?? '';
    $target = $path . ($qs !== '' ? '?' . $qs : '');

    // 1. CORS: an exact origin, or any origin without credentials when the list holds '*' (12.9).
    $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
    $DS_CORS = [];
    $cookieOk = true;
    if ($origin !== null) {
        if ($origin !== '*' && in_array($origin, $cfg['corsOrigins'], true)) {
            $DS_CORS = [
                'Access-Control-Allow-Origin: ' . $origin,
                'Vary: Origin',
                'Access-Control-Allow-Credentials: true',
                'Access-Control-Expose-Headers: Retry-After',
            ];
        } elseif (in_array('*', $cfg['corsOrigins'], true)) {
            $cookieOk = false;
            $DS_CORS = [
                'Access-Control-Allow-Origin: *',
                'Vary: Origin',
                'Access-Control-Expose-Headers: Retry-After',
            ];
        } else {
            ds_err(403, 'origin');
        }
    }

    // 2. Route.
    $route = ds_route($path, $method, $cfg);
    if ($route === null) {
        ds_err(404, 'not_found');
    }
    [$name, $params] = $route;
    if ($name === 'options') {
        $pre = $origin === null ? [] : array_merge($DS_CORS, [
            'Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS',
            'Access-Control-Allow-Headers: content-type, x-devsync-time, x-devsync-sig, x-devsync-gate',
            'Access-Control-Max-Age: 86400',
        ]);
        ds_out(204, '', $pre);
    }

    $root = ds_root($cfg);
    $now = ds_now($root, $cfg);
    ds_maybe_sweep($root, $cfg, $now);

    // 3. Rate limit, counted before auth.
    if (in_array($name, ['info', 'page', 'snapGet', 'devList', 'fileList', 'fileGet'], true)) {
        ds_rate($root, 'reads', (int)$cfg['rateReadsPerMinute'], 60000, $now);
    } else {
        ds_rate($root, 'writes', (int)$cfg['rateWritesPerMinute'], 60000, $now);
    }

    // 4. Size. A file may be as large as the plan of the mailbox's owner allows, so look that up first.
    if ($name === 'filePut') {
        $peek = ds_meta_load("$root/mb/{$params[0]}");
        if (ds_is_plus(ds_plans($root), $peek['owner'] ?? null, $now)) {
            $cfg = ds_plus_cfg($cfg);
        }
    }
    $cap = match ($name) {
        'append' => DS_ENVELOPE_MAX,
        'snapPut' => (int)$cfg['snapshotMaxBytes'],
        'filePut' => $cfg['fileMaxBytes'] + DS_BLOB_OVERHEAD,
        default => 4096,
    };
    // A file goes to disk as it arrives, so its size costs no memory.
    $spool = null;
    $bodyHash = null;
    if ($name === 'filePut') {
        [$spool, $bodyHash] = ds_spool_body($root, $cap);
        $body = '';
    } else {
        $body = ds_read_body($cap);
    }

    // 5-6. Gate. Under gateScope 'create' only the creation of a mailbox asks, after auth (12.8).
    if ($cfg['requireGate'] && $cfg['gateScope'] === 'writes' && in_array($name, ['register', 'append', 'snapPut', 'filePut'], true)) {
        ds_gate($cfg, $cookieOk);
    }

    if ($name === 'info') {
        ds_out(200, json_encode([
            'v' => 1,
            'requireGate' => (bool)$cfg['requireGate'],
            'retentionDays' => (int)$cfg['retentionDays'],
            'envelopeMaxBytes' => DS_ENVELOPE_MAX,
            'snapshotMaxBytes' => (int)$cfg['snapshotMaxBytes'],
            'delivery' => $cfg['delivery'],
            'gateScope' => $cfg['gateScope'],
            'maxDevices' => $cfg['maxDevices'],
            'fileMaxBytes' => $cfg['fileMaxBytes'],
            'fileRetentionDays' => $cfg['fileRetentionDays'],
            'mailboxMaxBytes' => $cfg['mailboxMaxBytes'],
            'mailboxMaxFiles' => $cfg['mailboxMaxFiles'],
            'personMaxBytes' => $cfg['personMaxBytes'],
            'personMaxMailboxes' => $cfg['personMaxMailboxes'],
            'relayMaxBytes' => $cfg['relayMaxBytes'],
            'domainMaxBytes' => $cfg['domainMaxBytes'],
            'domainMaxMailboxes' => $cfg['domainMaxMailboxes'],
        ]));
    }
    if ($name === 'clock') {
        ds_set_clock($root, $body);
    }
    if ($name === 'register') {
        ds_register($root, $cfg, $params[0], $now, $body, $target, $cookieOk);
    }

    // 7-8. Mailbox routes: lock, expiry (a lapsed mailbox is absent), auth.
    $mb = $params[0];
    $lock = ds_lock($root, $mb);
    $dir = "$root/mb/$mb";
    $m = ds_open($root, $cfg, $mb, $now);
    if ($m === null) {
        ds_err(404, 'no_mailbox');
    }
    ds_check_sig($root, ds_b64u_dec($m['authKey']), $method, $target, $body, $now,
        in_array($name, ['delete', 'devDelete', 'fileDelete'], true), $name === 'filePut' ? DS_UPLOAD_MS : DS_SKEW_MS, $bodyHash);
    $m['lastAuthAt'] = $now;
    if ($name !== 'filePut' && ds_is_plus(ds_plans($root), $m['owner'], $now)) {
        $cfg = ds_plus_cfg($cfg);      // filePut has it already
    }

    // Device (12.2): who is asking.
    $sync = $cfg['delivery'] === 'until-synced';
    $query = [];
    parse_str($qs, $query);
    $device = null;
    if ($name === 'append' || $name === 'served') {
        $device = $params[1];
    } elseif (str_starts_with($name, 'file') || ($name === 'page' && $sync)) {
        if (!array_key_exists('device', $query)) {
            ds_err(400, 'device_required');
        }
        if (!is_string($query['device']) || !preg_match(DS_DEV_RE, $query['device'])) {
            ds_err(400, 'bad_request');
        }
        $device = $query['device'];
    } elseif ($name === 'page' && is_string($query['device'] ?? null) && preg_match(DS_DEV_RE, $query['device'])) {
        $device = $query['device'];
    }
    if ($sync && $device !== null) {
        if (!isset($m['devices'][$device])) {
            ds_meta_save($dir, $m);
            ds_err(409, 'not_joined');
        }
        $m['devices'][$device]['seenAt'] = $now;
    }
    ds_meta_save($dir, $m);

    // 9-10. Body, conflicts, quota.
    switch ($name) {
        case 'delete':
            ds_rm_tree($dir);
            ds_usage_drop($root, $mb);
            ds_out(200, '{"ok":true}');
            // no break: ds_out exits
        case 'append':
            ds_append($root, $cfg, $mb, $m, $params, $body, $now);
            break;
        case 'page':
            ds_page($root, $cfg, $mb, $m, $query, $device, $now);
            break;
        case 'snapPut':
            if ($sync) {
                ds_err(409, 'snapshot_refused');
            }
            ds_snap_put($root, $cfg, $mb, $m, $body, $now);
            break;
        case 'snapGet':
            if ($m['snapshot'] === null) {
                ds_err(404, 'no_snapshot');
            }
            ds_out(200, (string)file_get_contents("$dir/snapshot.json"));
            break;
        case 'devList':
            ds_out(200, json_encode(['devices' => ds_device_list($m)]));
            break;
        case 'devJoin':
            ds_join($root, $cfg, $mb, $m, $params[1], $body, $now);
            break;
        case 'devDelete':
            ds_dev_delete($root, $cfg, $mb, $m, $params[1]);
            break;
        case 'served':
            ds_served($root, $mb, $m, $device, $body);
            break;
        case 'fileList':
            ds_file_list($cfg, $m, $device);
            break;
        case 'filePut':
            ds_file_put($root, $cfg, $mb, $m, $params[1], $device, $spool, $now);
            break;
        case 'fileGet':
            ds_file_get($dir, $m, $params[1], $lock);
            break;
        case 'fileSaved':
            ds_file_saved($root, $cfg, $mb, $m, $params[1], $device);
            break;
        case 'fileWant':
            ds_file_want($root, $cfg, $mb, $m, $params[1], $device, $now);
            break;
        case 'fileDelete':
            ds_file_delete($root, $mb, $m, $params[1]);
            break;
    }
    ds_out(500, '{"error":"internal"}');
}

/** @return array{0:string,1:array}|null  [route name, params]; null when no path matches (404). */
function ds_route(string $path, string $method, array $cfg): ?array
{
    $mb = '([A-Za-z0-9_-]{22})';
    $dev = '([A-Za-z0-9_-]{8})';
    $fid = '([A-Za-z0-9_-]{22})';
    $table = [
        ['#^/v1/info\z#D', ['GET' => 'info']],
        ["#^/v1/m/$mb\z#D", ['POST' => 'register', 'DELETE' => 'delete']],
        ["#^/v1/m/$mb/e\z#D", ['GET' => 'page']],
        ["#^/v1/m/$mb/e/$dev/([1-9][0-9]{0,15})\z#D", ['PUT' => 'append']],
        ["#^/v1/m/$mb/snapshot\z#D", ['PUT' => 'snapPut', 'GET' => 'snapGet']],
    ];
    if ($cfg['delivery'] === 'until-synced') {
        $table[] = ["#^/v1/m/$mb/d\z#D", ['GET' => 'devList']];
        $table[] = ["#^/v1/m/$mb/d/$dev\z#D", ['PUT' => 'devJoin', 'DELETE' => 'devDelete']];
        $table[] = ["#^/v1/m/$mb/d/$dev/served\z#D", ['PUT' => 'served']];
    }
    if ($cfg['fileMaxBytes'] > 0) {
        $table[] = ["#^/v1/m/$mb/f\z#D", ['GET' => 'fileList']];
        $table[] = ["#^/v1/m/$mb/f/$fid\z#D", ['PUT' => 'filePut', 'GET' => 'fileGet', 'DELETE' => 'fileDelete']];
        $table[] = ["#^/v1/m/$mb/f/$fid/saved\z#D", ['PUT' => 'fileSaved']];
        $table[] = ["#^/v1/m/$mb/f/$fid/want\z#D", ['PUT' => 'fileWant']];
    }
    if (!empty($cfg['testClock'])) {
        $table[] = ['#^/v1/_test/clock\z#D', ['PUT' => 'clock']];
    }
    foreach ($table as [$re, $methods]) {
        if (!preg_match($re, $path, $m)) {
            continue;
        }
        $params = array_slice($m, 1);
        if ($method === 'OPTIONS') {
            return ['options', []];
        }
        if (!isset($methods[$method])) {
            ds_err(405, 'method');
        }
        if (isset($params[2]) && (strlen($params[2]) > 16 || (int)$params[2] > DS_MAX_DSEQ)) {
            return null;
        }
        return [$methods[$method], $params];
    }
    return null;
}

// ---- requests ---------------------------------------------------------------------

function ds_register(string $root, array $cfg, string $mb, int $now, string $body, string $target, bool $cookieOk): void
{
    $b = ds_body_json($body);
    $key = is_string($b['authKey'] ?? null) ? ds_b64u_dec($b['authKey']) : null;
    if ($key === null || strlen($key) !== 32) {
        ds_err(400, 'bad_request');
    }
    // Proof of possession: the signature is checked with the key in the body.
    ds_check_sig($root, $key, 'POST', $target, $body, $now, false);

    $lock = ds_lock($root, $mb);
    $dir = "$root/mb/$mb";
    $m = ds_open($root, $cfg, $mb, $now);
    if ($m !== null) {
        if ($b['authKey'] !== $m['authKey']) {
            ds_err(409, 'auth_key_conflict');
        }
        $m['lastAuthAt'] = $now;
        ds_meta_save($dir, $m);
        ds_out(200, '{"ok":true,"created":false}');
    }

    $owner = null;
    $domain = null;
    if ($cfg['requireGate'] && $cfg['gateScope'] === 'create') {
        $person = ds_person(ds_gate($cfg, $cookieOk));
        $owner = ds_owner_tag($cfg, $person);
        $domain = ds_domain_tag($cfg, substr($person, strrpos($person, '@') + 1));
    }
    ds_rate($root, 'creates', (int)$cfg['rateCreatesPerHour'], 3600000, $now);
    $rl = ds_lock($root, 'relay');      // counting and creating are one step (12.8)
    if ($owner !== null && $cfg['personMaxMailboxes'] > 0
        && ds_live_count($root, $cfg, 0, $owner, $now) >= $cfg['personMaxMailboxes']) {
        ds_err(507, 'person_mailboxes');
    }
    $plans = ds_plans($root);
    if ($cfg['domainMaxMailboxes'] > 0 && !ds_is_plus($plans, $owner, $now) && ds_domain_capped($cfg, $domain)
        && ds_live_count($root, $cfg, 2, $domain, $now, $plans) >= $cfg['domainMaxMailboxes']) {
        ds_err(507, 'domain_mailboxes');
    }
    if (count(scandir("$root/mb")) - 2 >= (int)$cfg['maxMailboxes']) {
        ds_err(507, 'quota');
    }
    if (is_dir($dir)) {
        ds_rm_tree($dir);            // leftovers without meta from a crash
    }
    foreach (["$dir/e", "$dir/s", "$dir/f"] as $d) {
        if (!@mkdir($d, 0700, true)) {
            throw new DsStorage('mkdir failed');
        }
    }
    $new = ds_meta_fill([
        'gen' => bin2hex(random_bytes(4)),
        'authKey' => $b['authKey'],
        'lastSeq' => 0,
        'lo' => 1,
        'lastWrittenAt' => 0,
        'lastAuthAt' => $now,
        'bytes' => 0,
        'count' => 0,
        'snapshot' => null,
        'owner' => $owner,
        'domain' => $domain,
    ]);
    ds_meta_save($dir, $new);
    ds_usage_set($root, $mb, $new);
    ds_unlock($rl);
    ds_unlock($lock);
    ds_out(201, '{"ok":true,"created":true}');
}

function ds_append(string $root, array $cfg, string $mb, array $m, array $params, string $body, int $now): void
{
    $dir = "$root/mb/$mb";
    [, $dev, $dseqStr] = $params;
    $dseq = (int)$dseqStr;
    $b = ds_body_json($body);
    $iv = is_string($b['iv'] ?? null) ? ds_b64u_dec($b['iv']) : null;
    $ct = is_string($b['ct'] ?? null) ? ds_b64u_dec($b['ct']) : null;
    if (($b['v'] ?? null) !== 1 || ($b['device'] ?? null) !== $dev
        || !is_int($b['dseq'] ?? null) || $b['dseq'] !== $dseq
        || $iv === null || strlen($iv) !== 12 || $ct === null || strlen($ct) < 16) {
        ds_err(400, 'bad_request');
    }
    $canon = ds_env_canon($dev, $dseq, $b['iv'], $b['ct']);

    // Same slot: identical iv and ct is a duplicate (no quota check); anything else is a conflict.
    $slot = "$dir/s/$dev.$dseq";
    if (is_file($slot)) {
        $seq = (int)file_get_contents($slot);
        if ($seq >= $m['lo'] && $seq <= $m['lastSeq']) {
            $old = json_decode(ds_env_read($dir, $seq)['env'], true);
            if ($old['iv'] === $b['iv'] && $old['ct'] === $b['ct']) {
                ds_out(200, '{"ok":true,"dup":true}');
            }
            ds_err(409, 'slot_taken');
        }
    }
    if ($cfg['delivery'] === 'until-synced' && count($m['devices']) < 2) {
        ds_err(409, 'no_peer');
    }

    $size = strlen($canon);
    if ($m['count'] + 1 > (int)$cfg['mailboxMaxEnvelopes'] || $m['bytes'] + $size > $cfg['mailboxMaxBytes']) {
        ds_err(507, 'quota');
    }
    ds_reserve($root, $cfg, $mb, $m, $m['bytes'] + $size, false, $now);

    // Append: envelope file, slot index, then meta (the commit point), all under the mailbox lock.
    $seq = $m['lastSeq'] + 1;
    $writtenAt = max($now, $m['lastWrittenAt']);
    ds_write(ds_env_path($dir, $seq), json_encode([
        'seq' => $seq,
        'writtenAt' => $writtenAt,
        'device' => $dev,
        'dseq' => $dseq,
        'env' => $canon,
    ], JSON_UNESCAPED_SLASHES));
    ds_write($slot, (string)$seq);
    $m['lastSeq'] = $seq;
    $m['lastWrittenAt'] = $writtenAt;
    $m['bytes'] += $size;
    $m['count'] += 1;
    ds_meta_save($dir, $m);
    ds_out(201, '{"ok":true}');
}

function ds_page(string $root, array $cfg, string $mb, array $m, array $qs, ?string $device, int $now): void
{
    $dir = "$root/mb/$mb";
    $limit = 100;
    if (array_key_exists('limit', $qs)) {
        $l = $qs['limit'];
        if (!is_string($l) || !preg_match('/^[0-9]+\z/D', $l) || (int)$l < 1 || (int)$l > 500) {
            ds_err(400, 'bad_request');
        }
        $limit = (int)$l;
    }
    $after = $qs['after'] ?? null;
    if ($after !== null && (!is_string($after) || !preg_match('/^[A-Za-z0-9._-]{1,64}\z/D', $after))) {
        ds_err(400, 'bad_request');
    }

    $gen = $m['gen'];
    $p = $after === null ? [$gen, 0] : ds_cursor($after);
    $valid = $p !== null && $p[0] === $gen;
    $s = $valid ? $p[1] : 0;
    $gap = !$valid || $s > $m['lastSeq'] || $s + 1 < $m['lo'];
    $sync = $cfg['delivery'] === 'until-synced';

    // Asking for what follows a cursor confirms everything up to it (12.3); then deliver (12.4).
    $resend = [];
    if ($sync && !$gap) {
        $m['devices'][$device]['ack'] = $s;
        $resend = ds_assign($m, $device, $now);
        $dead = [];
        ds_deliver($cfg, $dir, $m, $dead);
        ds_commit($root, $mb, $m, $dead);
    }
    $lo = $m['lo'];
    $last = $m['lastSeq'];

    $envs = [];
    $cur = $s;
    if ($gap) {
        $cur = $lo - 1;
    } else {
        $bytes = 0;
        for ($q = max($s + 1, $lo); $q <= $last && count($envs) < $limit; $q++) {
            $env = ds_env_read($dir, $q)['env'];
            $len = strlen($env);
            if ($envs !== [] && $bytes + $len > DS_PAGE_BYTES) {
                break;
            }
            $envs[] = $env;
            $bytes += $len;
            $cur = $q;
        }
    }
    $more = $gap ? $last >= $lo : $cur < $last;
    $from = $m['snapshot'] !== null ? max($m['snapshot']['seq'], $lo - 1) : $lo - 1;

    $extra = '';
    if ($device !== null) {
        $extra = ',"filesRev":' . $m['filesRev'];
        if ($sync) {
            $extra .= ',"devices":' . json_encode(ds_device_list($m))
                . ',"catchingUp":' . ($m['devices'][$device]['need'] !== null ? 'true' : 'false')
                . ',"resend":' . json_encode($resend);
        }
    }
    if ($m['owner'] !== null) {          // 12.11: the caller's own limits
        $extra .= ',"limits":' . json_encode([
            'plan' => $cfg['plan'] ?? 'free',
            'fileMaxBytes' => $cfg['fileMaxBytes'],
            'waitingMaxBytes' => $cfg['personMaxBytes'],
        ]);
    }
    ds_out(200, '{"envelopes":[' . implode(',', $envs) . '],'
        . '"cursor":' . json_encode($gen . '.' . $cur) . ','
        . '"more":' . ($more ? 'true' : 'false') . ','
        . '"oldest":' . json_encode($gen . '.' . ($lo - 1)) . ','
        . '"gap":' . ($gap ? 'true' : 'false') . ','
        . '"sinceSnapshot":' . ($last - $from) . ','
        . '"snapshotAt":' . ($m['snapshot'] !== null ? (string)$m['snapshot']['writtenAt'] : 'null') . ','
        . '"now":' . $now . $extra . '}');
}

function ds_snap_put(string $root, array $cfg, string $mb, array $m, string $body, int $now): void
{
    $dir = "$root/mb/$mb";
    $R = ds_retention($cfg);
    $b = ds_body_json($body);
    $cur = is_string($b['cursor'] ?? null) ? ds_cursor($b['cursor']) : null;
    $iv = is_string($b['iv'] ?? null) ? ds_b64u_dec($b['iv']) : null;
    $ct = is_string($b['ct'] ?? null) ? ds_b64u_dec($b['ct']) : null;
    if (($b['v'] ?? null) !== 1 || $cur === null || $iv === null || strlen($iv) !== 12 || $ct === null || strlen($ct) < 16) {
        ds_err(400, 'bad_request');
    }
    [$gen, $seq] = $cur;
    if ($gen !== $m['gen']) {
        ds_err(409, 'cursor_gen');
    }
    if ($seq > $m['lastSeq']) {
        ds_err(400, 'bad_request');
    }
    if ($seq + 1 < $m['lo']) {
        ds_err(409, 'stale_snapshot');
    }
    if ($m['snapshot'] !== null && $seq < $m['snapshot']['seq']) {
        ds_err(409, 'snapshot_older');
    }

    $canon = '{"v":1,"cursor":' . json_encode($b['cursor'], JSON_UNESCAPED_SLASHES)
        . ',"iv":' . json_encode($b['iv']) . ',"ct":' . json_encode($b['ct']) . '}';
    $size = strlen($canon);
    $old = $m['snapshot'] !== null ? $m['snapshot']['size'] : 0;
    if ($m['bytes'] - $old + $size > $cfg['mailboxMaxBytes']) {
        ds_err(507, 'quota');
    }
    if ($size > $old) {
        ds_reserve($root, $cfg, $mb, $m, $m['bytes'] - $old + $size, false, $now);
    }
    // The snapshot lives until the envelope after its cursor expires (or until its own window if none).
    $next = $seq + 1 <= $m['lastSeq'] ? ds_env_read($dir, $seq + 1)['writtenAt'] : $now;

    ds_write("$dir/snapshot.json", $canon);
    $m['bytes'] += $size - $old;
    $m['snapshot'] = ['seq' => $seq, 'size' => $size, 'writtenAt' => $now, 'expiresAt' => $next + $R];
    ds_commit($root, $mb, $m, []);
    ds_out(200, '{"ok":true}');
}

// ---- devices (12.3, 12.5) ---------------------------------------------------------

function ds_join(string $root, array $cfg, string $mb, array $m, string $dev, string $body, int $now): void
{
    $b = ds_body_json($body);
    if (!is_bool($b['resend'] ?? null)) {
        ds_err(400, 'bad_request');
    }
    $new = !isset($m['devices'][$dev]);
    if ($new) {
        if (count($m['devices']) >= $cfg['maxDevices']) {
            ds_err(409, 'device_limit');
        }
        // Everything live waits for a new device.
        $m['devices'][$dev] = ['joinedAt' => $now, 'seenAt' => $now, 'ack' => $m['lo'] - 1, 'need' => null];
    }
    $m['devices'][$dev]['seenAt'] = $now;
    if ($b['resend'] && count($m['devices']) > 1) {
        $m['needSeq'] += 1;
        $m['devices'][$dev]['need'] = ['id' => $m['needSeq'], 'by' => null];
    }
    ds_commit($root, $mb, $m, []);
    ds_out($new ? 201 : 200, json_encode(['ok' => true, 'joined' => $new, 'devices' => count($m['devices'])]));
}

function ds_dev_delete(string $root, array $cfg, string $mb, array $m, string $dev): void
{
    if (isset($m['devices'][$dev])) {
        ds_remove_device($m, $dev);
        $dead = [];
        ds_deliver($cfg, "$root/mb/$mb", $m, $dead);
        ds_commit($root, $mb, $m, $dead);
    }
    ds_out(200, '{"ok":true}');
}

function ds_served(string $root, string $mb, array $m, string $server, string $body): void
{
    $b = ds_body_json($body);
    $for = $b['for'] ?? null;
    if (!is_string($for) || !preg_match(DS_DEV_RE, $for) || !is_int($b['id'] ?? null)) {
        ds_err(400, 'bad_request');
    }
    $cleared = $for !== $server && ($m['devices'][$for]['need']['id'] ?? null) === $b['id'];
    if ($cleared) {
        $m['devices'][$for]['need'] = null;
        ds_commit($root, $mb, $m, []);
    }
    ds_out(200, json_encode(['ok' => true, 'cleared' => $cleared]));
}

/** Section 12.5: the re-send requests device $d is to serve, assigning open ones to it. */
function ds_assign(array &$m, string $d, int $now): array
{
    $ids = ds_device_ids($m);
    $out = [];
    foreach ($ids as $r) {
        $need = $m['devices'][$r]['need'];
        if ($r === $d || $need === null) {
            continue;
        }
        if ($need['by'] !== $d) {
            $eligible = $m['devices'][$d]['need'] === null;
            if (!$eligible) {
                $eligible = true;
                foreach ($ids as $o) {
                    if ($o !== $r && $m['devices'][$o]['need'] === null) {
                        $eligible = false;
                    }
                }
            }
            $by = $need['by'];
            $free = $by === null || !isset($m['devices'][$by]) || $now - $m['devices'][$by]['seenAt'] >= DS_HANDOVER_MS;
            if (!$eligible || !$free) {
                continue;
            }
            $m['devices'][$r]['need']['by'] = $d;
        }
        $out[] = ['for' => $r, 'id' => $need['id']];
    }
    return $out;
}

/** Device ids as strings (PHP turns an all-digit array key into an int). */
function ds_device_ids(array $m): array
{
    return array_map('strval', array_keys($m['devices']));
}

function ds_device_list(array $m): array
{
    $out = [];
    foreach (ds_device_ids($m) as $d) {
        $e = $m['devices'][$d];
        $pending = max(0, $m['lastSeq'] - max($e['ack'], $m['lo'] - 1));
        foreach ($m['files'] as $f) {
            if (!in_array($d, $f['saved'], true)) {
                $pending++;
            }
        }
        $out[] = ['device' => $d, 'seenAt' => $e['seenAt'], 'pending' => $pending];
    }
    return $out;
}

/** Takes a device off the list, with its wants and its need. */
function ds_remove_device(array &$m, string $dev): void
{
    unset($m['devices'][$dev]);
    foreach (array_keys($m['wants']) as $f) {
        ds_unwant($m, (string)$f, $dev);
    }
}

// ---- delete once delivered (12.4) -------------------------------------------------

/**
 * Drops every envelope all listed devices have confirmed and every file all of them have saved.
 * Never with fewer than two devices. $dead collects what ds_commit unlinks after the meta write.
 */
function ds_deliver(array $cfg, string $dir, array &$m, array &$dead): void
{
    if ($cfg['delivery'] !== 'until-synced' || count($m['devices']) < 2) {
        return;
    }
    $confirmed = min(array_column($m['devices'], 'ack'));
    while ($m['lo'] <= $m['lastSeq'] && $m['lo'] <= $confirmed) {
        ds_drop_oldest($m, ds_env_read($dir, $m['lo']), $dead);
    }
    $ids = ds_device_ids($m);
    foreach ($m['files'] as $f => $file) {
        if (array_diff($ids, $file['saved']) === []) {
            ds_drop_file($dir, $m, (string)$f, $dead);
        }
    }
}

function ds_drop_oldest(array &$m, array $e, array &$dead): void
{
    $dead[] = ['env', $e];
    $m['bytes'] -= strlen($e['env']);
    $m['count'] -= 1;
    $m['lo'] += 1;
}

function ds_drop_file(string $dir, array &$m, string $f, array &$dead): void
{
    $m['bytes'] -= $m['files'][$f]['size'];
    unset($m['files'][$f]);
    $m['filesRev'] += 1;
    $dead[] = ['path', "$dir/f/$f"];
}

function ds_unwant(array &$m, string $f, string $dev): void
{
    if (!isset($m['wants'][$f][$dev])) {
        return;
    }
    unset($m['wants'][$f][$dev]);
    if ($m['wants'][$f] === []) {
        unset($m['wants'][$f]);
    }
    $m['filesRev'] += 1;
}

// ---- files (12.6) -----------------------------------------------------------------

function ds_file_list(array $cfg, array $m, string $device): void
{
    $files = [];
    foreach ($m['files'] as $f => $file) {
        $files[] = [
            'file' => (string)$f,
            'size' => $file['size'],
            'saved' => $cfg['delivery'] === 'until-synced' && in_array($device, $file['saved'], true),
        ];
    }
    $wants = [];
    foreach ($m['wants'] as $f => $by) {
        $wants[] = ['file' => (string)$f, 'by' => array_map('strval', array_keys($by))];
    }
    ds_out(200, json_encode(['files' => $files, 'wants' => $wants]));
}

function ds_file_put(string $root, array $cfg, string $mb, array $m, string $f, string $device, string $spool, int $now): void
{
    $dir = "$root/mb/$mb";
    $size = (int)filesize($spool);
    if ($size < DS_BLOB_OVERHEAD || file_get_contents($spool, false, null, 0, 1) !== "\x01") {
        ds_err(400, 'bad_request');
    }
    if (isset($m['files'][$f])) {
        ds_mark_saved($root, $cfg, $mb, $m, $f, $device);
        ds_out(200, '{"ok":true,"exists":true}');
    }
    if ($cfg['delivery'] === 'until-synced' && count($m['devices']) < 2) {
        ds_err(409, 'no_peer');
    }
    if (count($m['files']) + 1 > $cfg['mailboxMaxFiles'] || $m['bytes'] + $size > ds_file_cap($cfg['mailboxMaxBytes'])) {
        ds_err(507, 'quota');
    }
    ds_reserve($root, $cfg, $mb, $m, $m['bytes'] + $size, true, $now);

    if (!is_dir("$dir/f") && !@mkdir("$dir/f", 0700) && !is_dir("$dir/f")) {
        throw new DsStorage('mkdir failed');
    }
    if (!rename($spool, "$dir/f/$f")) {
        throw new DsStorage("rename failed: $f");
    }
    $m['files'][$f] = ['size' => $size, 'writtenAt' => $now, 'saved' => [$device]];
    $m['bytes'] += $size;
    $m['filesRev'] += 1;
    ds_unwant($m, $f, $device);
    ds_commit($root, $mb, $m, []);
    ds_out(201, '{"ok":true}');
}

function ds_file_get(string $dir, array $m, string $f, $lock): void
{
    global $DS_CORS;
    if (!isset($m['files'][$f])) {
        ds_err(404, 'no_file');
    }
    $fh = @fopen("$dir/f/$f", 'rb');
    if ($fh === false) {
        throw new DsStorage("missing file $f");
    }
    ds_unlock($lock);   // a slow download must not hold the mailbox; an open handle outlives an unlink
    http_response_code(200);
    header('Cache-Control: no-store');
    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . $m['files'][$f]['size']);
    foreach ($DS_CORS ?? [] as $h) {
        header($h);
    }
    fpassthru($fh);
    exit;
}

/** "The relay need not keep this for me": joins the saved set, ends the device's want. */
function ds_mark_saved(string $root, array $cfg, string $mb, array &$m, string $f, string $device): void
{
    if (isset($m['files'][$f]) && $cfg['delivery'] === 'until-synced' && !in_array($device, $m['files'][$f]['saved'], true)) {
        $m['files'][$f]['saved'][] = $device;
    }
    ds_unwant($m, $f, $device);
    $dead = [];
    ds_deliver($cfg, "$root/mb/$mb", $m, $dead);
    ds_commit($root, $mb, $m, $dead);
}

function ds_file_saved(string $root, array $cfg, string $mb, array $m, string $f, string $device): void
{
    ds_mark_saved($root, $cfg, $mb, $m, $f, $device);
    ds_out(200, '{"ok":true}');
}

function ds_file_want(string $root, array $cfg, string $mb, array $m, string $f, string $device, int $now): void
{
    if (!isset($m['wants'][$f]) && count($m['wants']) >= $cfg['mailboxMaxFiles']) {
        ds_err(507, 'quota');
    }
    if (!isset($m['wants'][$f][$device])) {
        if (count($m['wants'][$f] ?? []) >= DS_WANT_DEVICES) {
            ds_err(507, 'quota');
        }
        $m['filesRev'] += 1;
    }
    $m['wants'][$f][$device] = $now;
    if (isset($m['files'][$f])) {
        $m['files'][$f]['saved'] = array_values(array_diff($m['files'][$f]['saved'], [$device]));
    }
    ds_commit($root, $mb, $m, []);
    ds_out(200, json_encode(['ok' => true, 'present' => isset($m['files'][$f])]));
}

function ds_file_delete(string $root, string $mb, array $m, string $f): void
{
    $dead = [];
    if (isset($m['files'][$f])) {
        ds_drop_file("$root/mb/$mb", $m, $f, $dead);
    }
    if (isset($m['wants'][$f])) {
        unset($m['wants'][$f]);
        $m['filesRev'] += 1;
    }
    ds_commit($root, $mb, $m, $dead);
    ds_out(200, '{"ok":true}');
}

// ---- quota across mailboxes (12.7) ------------------------------------------------
// usage.json maps mailbox -> [owner, bytes, domain tag] under its own lock (order: mailbox, relay, usage).
// Growth is written before the content and shrinkage after the meta, so it never under-counts.

function ds_file_cap(int $cap): int
{
    return $cap - intdiv($cap, 20);     // the last 5 % is for envelopes
}

/** Books $bytes as this mailbox's total, or answers 507. Call before writing the content. */
function ds_reserve(string $root, array $cfg, string $mb, array $m, int $bytes, bool $isFile, int $now): void
{
    $owner = $m['owner'];
    $domain = $m['domain'];
    $lock = ds_lock($root, 'usage');
    $u = ds_read_json("$root/usage.json") ?? [];
    unset($u[$mb]);
    $all = 0;
    $mine = 0;
    $ours = 0;
    $plans = ds_plans($root);           // Plus owners do not count toward their domain
    foreach ($u as $e) {
        [$o, $n] = $e;
        $all += $n;
        if ($o === $owner) {
            $mine += $n;
        }
        if ($domain !== null && ($e[2] ?? null) === $domain && !ds_is_plus($plans, $o, $now)) {
            $ours += $n;
        }
    }
    if ($owner !== null && $cfg['personMaxBytes'] > 0) {
        $cap = $isFile ? ds_file_cap($cfg['personMaxBytes']) : $cfg['personMaxBytes'];
        if ($mine + $bytes > $cap) {
            ds_err(507, 'person_quota');
        }
    }
    if ($cfg['domainMaxBytes'] > 0 && !ds_is_plus($plans, $owner, $now) && ds_domain_capped($cfg, $domain)) {
        $cap = $isFile ? ds_file_cap($cfg['domainMaxBytes']) : $cfg['domainMaxBytes'];
        if ($ours + $bytes > $cap) {
            ds_err(507, 'domain_quota');
        }
    }
    if ($cfg['relayMaxBytes'] > 0 && $all + $bytes > $cfg['relayMaxBytes']) {
        ds_err(507, 'relay_full');
    }
    $u[$mb] = [$owner, $bytes, $domain];
    ds_write("$root/usage.json", json_encode($u));
    ds_unlock($lock);
}

/** Books what the mailbox's meta says it holds. */
function ds_usage_set(string $root, string $mb, array $m): void
{
    $entry = [$m['owner'], $m['bytes'], $m['domain']];
    $lock = ds_lock($root, 'usage');
    $u = ds_read_json("$root/usage.json") ?? [];
    if (($u[$mb] ?? null) !== $entry) {
        $u[$mb] = $entry;
        ds_write("$root/usage.json", json_encode($u));
    }
    ds_unlock($lock);
}

function ds_usage_drop(string $root, string $mb): void
{
    $lock = ds_lock($root, 'usage');
    $u = ds_read_json("$root/usage.json") ?? [];
    if (isset($u[$mb])) {
        unset($u[$mb]);
        ds_write("$root/usage.json", json_encode($u));
    }
    ds_unlock($lock);
}

/**
 * Mailboxes of one owner ($field 0) or domain tag (2) that exist now (lapsed ones do not count).
 * Caller holds the relay lock.
 */
function ds_live_count(string $root, array $cfg, int $field, string $value, int $now, array $skipPlans = []): int
{
    $lock = ds_lock($root, 'usage');
    $u = ds_read_json("$root/usage.json") ?? [];
    ds_unlock($lock);
    $n = 0;
    foreach ($u as $mb => $e) {
        if (($e[$field] ?? null) !== $value || ds_is_plus($skipPlans, $e[0], $now)) {
            continue;
        }
        // Read without that mailbox's lock: meta is replaced atomically.
        $raw = @file_get_contents("$root/mb/$mb/meta.json");
        $m = $raw === false ? null : json_decode($raw, true);
        if (is_array($m) && $now - $m['lastAuthAt'] < ds_retention($cfg)) {
            $n++;
        }
    }
    return $n;
}

function ds_set_clock(string $root, string $body): void
{
    $b = ds_body_json($body);
    if (!is_int($b['offsetMs'] ?? null) || abs($b['offsetMs']) > DS_MAX_CLOCK_MS) {
        ds_err(400, 'bad_request');
    }
    ds_write("$root/test-clock.json", json_encode(['offsetMs' => $b['offsetMs']]));
    ds_out(200, '{"ok":true}');
}

// ---- auth and gate ----------------------------------------------------------------

/** Section 7.2. $key is the 32-byte authKey. Returns only when the request is accepted. */
function ds_check_sig(string $root, string $key, string $method, string $target, string $body, int $now, bool $isDelete, int $maxAge = DS_SKEW_MS, ?string $bodyHash = null): void
{
    $time = $_SERVER['HTTP_X_DEVSYNC_TIME'] ?? '';
    $sig = $_SERVER['HTTP_X_DEVSYNC_SIG'] ?? '';
    if (!preg_match('/^[0-9]{1,16}\z/D', $time) || !preg_match('/^[A-Za-z0-9_-]{43}\z/D', $sig)) {
        ds_err(401, 'bad_sig', ['now' => $now]);
    }
    $canon = $method . '|' . $target . '|' . $time . '|' . ds_b64u_enc($bodyHash ?? hash('sha256', $body, true));
    $want = ds_b64u_enc(hash_hmac('sha256', $canon, $key, true));
    if (!hash_equals($want, $sig)) {
        ds_err(401, 'bad_sig', ['now' => $now]);
    }
    $age = $now - (int)$time;
    if ($age < -DS_SKEW_MS || $age > $maxAge) {
        ds_err(401, 'time', ['now' => $now]);
    }
    if ($isDelete) {
        $rl = ds_lock($root, 'relay');
        $f = "$root/replay/$sig";
        if (is_file($f) && $now - (int)file_get_contents($f) < DS_REPLAY_MS) {
            ds_unlock($rl);
            ds_err(401, 'replay', ['now' => $now]);
        }
        ds_write($f, (string)$now);
        ds_unlock($rl);
    }
}

/** Answers 503 or 403 unless the request carries a valid token; returns the token's email. */
function ds_gate(array $cfg, bool $cookieOk): string
{
    if ($cfg['gateSecret'] === '') {
        ds_err(503, 'misconfigured');
    }
    return ds_gate_email($cfg, $cookieOk) ?? ds_err(403, 'gate');
}

/**
 * Section 8.9: the same token pin_token_ok accepts. Header X-Devsync-Gate, else cookie noet_pin_v1
 * (not for an origin allowed only by '*', 12.9). The email part is decoded with the section 1 strict
 * rule (pin-lib's decode is looser; it only ever mints canonical tokens).
 */
function ds_gate_email(array $cfg, bool $cookieOk): ?string
{
    $tok = $_SERVER['HTTP_X_DEVSYNC_GATE'] ?? '';
    if ($tok === '' && $cookieOk) {
        $tok = $_COOKIE['noet_pin_v1'] ?? '';
    }
    if (!is_string($tok) || $tok === '' || strlen($tok) > 400) {
        return null;
    }
    $p = explode('.', $tok, 2);
    if (count($p) !== 2) {
        return null;
    }
    $email = ds_b64u_dec($p[0]);
    if ($email === null || strlen($email) > 254 || $email !== strtolower(trim($email))
        || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
        return null;
    }
    $mac = hash_hmac('sha256', 'pin-token|' . $cfg['gateEpoch'] . '|' . $email, (string)$cfg['gateSecret']);
    return hash_equals($mac, $p[1]) ? $email : null;
}

/**
 * Section 12.8: the address an owner is keyed on, so aliases of one inbox share one allowance.
 * $email is already lowercase (8.9).
 */
function ds_person(string $email): string
{
    $at = strrpos($email, '@');
    $local = explode('+', substr($email, 0, $at), 2)[0];
    $domain = substr($email, $at + 1);
    if ($domain === 'gmail.com' || $domain === 'googlemail.com') {
        $local = str_replace('.', '', $local);
        $domain = 'gmail.com';
    }
    return $local . '@' . $domain;
}

function ds_owner_tag(array $cfg, string $person): string
{
    return hash_hmac('sha256', 'devsync-owner|' . $person, (string)$cfg['gateSecret']);
}

/** Section 12.11: owner tag -> relay time (ms) the paid plan runs out. Replaced atomically, so read unlocked. */
function ds_plans(string $root): array
{
    return ds_read_json("$root/plans.json") ?? [];
}

function ds_is_plus(array $plans, ?string $owner, int $now): bool
{
    return $owner !== null && ($plans[$owner] ?? 0) > $now;
}

/** The limits of a Plus owner. A limit that is off (0) stays off, and no limit gets smaller. */
function ds_plus_cfg(array $cfg): array
{
    foreach (['fileMaxBytes' => 'plusFileMaxBytes', 'personMaxBytes' => 'plusMaxBytes', 'mailboxMaxBytes' => 'plusMaxBytes'] as $limit => $plus) {
        if ($cfg[$limit] > 0) {
            $cfg[$limit] = max($cfg[$limit], (int)$cfg[$plus]);
        }
    }
    $cfg['plan'] = 'plus';
    return $cfg;
}

/** Section 12.8: company.co.uk for mail.company.co.uk. */
function ds_registrable(string $domain): string
{
    $labels = explode('.', strtolower($domain));
    [$second, $tld] = array_slice($labels, -2) + [1 => ''];
    $suffix = in_array("$second.$tld", DS_TWO_PART_SUFFIXES, true)
        || (strlen($tld) === 2 && in_array($second, DS_GENERIC_LABELS, true));
    $keep = $suffix ? 3 : 2;
    return implode('.', array_slice($labels, -$keep));
}

function ds_domain_tag(array $cfg, string $domain): string
{
    return hash_hmac('sha256', 'devsync-domain|' . ds_registrable($domain), (string)$cfg['gateSecret']);
}

/** Checked on every use, so a change to exemptDomains applies to mailboxes that already exist. */
function ds_domain_capped(array $cfg, ?string $tag): bool
{
    if ($tag === null) {
        return false;                    // no owner, or made before the domain limit
    }
    foreach ($cfg['exemptDomains'] as $d) {
        if (ds_domain_tag($cfg, $d) === $tag) {
            return false;
        }
    }
    return true;
}

// ---- mailbox state (all callers hold the mailbox lock) ----------------------------

function ds_retention(array $cfg): int
{
    return (int)$cfg['retentionDays'] * 86400000;
}

/** Keys a mailbox made before section 12 does not have. */
function ds_meta_fill(array $m): array
{
    return $m + ['owner' => null, 'domain' => null, 'devices' => [], 'needSeq' => 0, 'files' => [], 'wants' => [], 'filesRev' => 0];
}

/**
 * Loads a mailbox with expiry, device drops (12.3) and delivery (12.4) already applied.
 * null when there is none, or it has lapsed (and is removed).
 */
function ds_open(string $root, array $cfg, string $mb, int $now): ?array
{
    $dir = "$root/mb/$mb";
    $m = ds_meta_load($dir);
    if ($m === null) {
        return null;
    }
    $m = ds_meta_fill($m);
    $R = ds_retention($cfg);
    if ($now - $m['lastAuthAt'] >= $R) {
        ds_rm_tree($dir);
        ds_usage_drop($root, $mb);
        return null;
    }
    $was = $m;
    $dead = [];

    // Envelopes: writtenAt is monotone in seq, so this is always a prefix.
    while ($m['lo'] <= $m['lastSeq']) {
        $e = ds_env_read($dir, $m['lo']);
        if ($now - $e['writtenAt'] < $R) {
            break;
        }
        ds_drop_oldest($m, $e, $dead);
    }
    // An until-synced relay holds no copy of the library (12.2).
    if ($m['snapshot'] !== null && ($cfg['delivery'] === 'until-synced' || $now >= $m['snapshot']['expiresAt'])) {
        $m['bytes'] -= $m['snapshot']['size'];
        $m['snapshot'] = null;
        $dead[] = ['path', "$dir/snapshot.json"];
    }
    $fileR = $cfg['fileRetentionDays'] * 86400000;
    foreach ($m['files'] as $f => $file) {
        if ($fileR > 0 && $now - $file['writtenAt'] >= $fileR) {
            ds_drop_file($dir, $m, (string)$f, $dead);
        }
    }
    foreach ($m['wants'] as $f => $by) {
        foreach ($by as $d => $at) {
            if ($now - $at >= $R) {
                ds_unwant($m, (string)$f, (string)$d);
            }
        }
    }
    if ($cfg['delivery'] === 'until-synced') {
        foreach (ds_device_ids($m) as $d) {
            if ($now - $m['devices'][$d]['seenAt'] >= $R) {
                ds_remove_device($m, $d);
            }
        }
        ds_deliver($cfg, $dir, $m, $dead);
    }
    if ($m !== $was) {
        ds_commit($root, $mb, $m, $dead);
    }
    return $m;
}

/** Commits the meta, then unlinks what it no longer names, then books the new size. */
function ds_commit(string $root, string $mb, array $m, array $dead): void
{
    $dir = "$root/mb/$mb";
    ds_meta_save($dir, $m);
    foreach ($dead as [$kind, $x]) {
        if ($kind === 'path') {
            @unlink($x);
            continue;
        }
        @unlink(ds_env_path($dir, $x['seq']));
        $slot = "$dir/s/{$x['device']}.{$x['dseq']}";
        if (is_file($slot) && (int)file_get_contents($slot) === $x['seq']) {
            @unlink($slot);
        }
    }
    ds_usage_set($root, $mb, $m);
}

function ds_meta_load(string $dir): ?array
{
    return ds_read_json("$dir/meta.json");
}

function ds_meta_save(string $dir, array $m): void
{
    ds_write("$dir/meta.json", json_encode($m, JSON_UNESCAPED_SLASHES));
}

function ds_env_path(string $dir, int $seq): string
{
    return sprintf('%s/e/%012d.json', $dir, $seq);
}

function ds_env_read(string $dir, int $seq): array
{
    $r = ds_read_json(ds_env_path($dir, $seq));
    if ($r === null || !isset($r['env'], $r['writtenAt'], $r['seq'])) {
        throw new DsStorage("missing envelope $seq");
    }
    return $r;
}

/** The canonical stored form (section 6.2). $iv and $ct are the client's strings, already validated. */
function ds_env_canon(string $dev, int $dseq, string $iv, string $ct): string
{
    return '{"v":1,"device":' . json_encode($dev) . ',"dseq":' . $dseq
        . ',"iv":' . json_encode($iv) . ',"ct":' . json_encode($ct) . '}';
}

function ds_cursor(string $c): ?array
{
    return preg_match('/^([0-9a-f]{8})\.(0|[1-9][0-9]{0,15})\z/D', $c, $m) ? [$m[1], (int)$m[2]] : null;
}

// ---- maintenance ------------------------------------------------------------------

function ds_maybe_sweep(string $root, array $cfg, int $now): void
{
    $rl = ds_lock($root, 'relay');
    $f = "$root/sweep-at";
    $last = is_file($f) ? (int)file_get_contents($f) : null;
    if ($last !== null && $now >= $last && $now - $last < DS_SWEEP_MS) {
        ds_unlock($rl);
        return;
    }
    ds_write($f, (string)$now);
    ds_unlock($rl);
    ds_sweep($root, $cfg, $now);
}

/** Expiry, drops and delivery over all mailboxes. Returns how many mailboxes failed. */
function ds_sweep(string $root, array $cfg, int $now): int
{
    // Never holds the relay lock while waiting on a mailbox lock.
    $failed = 0;
    foreach (scandir("$root/mb") as $mb) {
        if ($mb === '.' || $mb === '..') {
            continue;
        }
        $lock = ds_lock($root, $mb);
        try {
            $m = ds_open($root, $cfg, $mb, $now);
            if ($m === null) {
                ds_rm_tree("$root/mb/$mb");     // no meta: leftovers of a crash
                ds_usage_drop($root, $mb);
            } else {
                ds_sweep_orphans("$root/mb/$mb", $m);
                ds_usage_set($root, $mb, $m);
            }
        } catch (DsStorage $e) {
            // One damaged mailbox must not keep the others from expiring.
            error_log("devsync: sweep $mb: " . $e->getMessage());
            $failed++;
        }
        ds_unlock($lock);
    }

    $lock = ds_lock($root, 'usage');
    $u = ds_read_json("$root/usage.json") ?? [];
    $live = array_filter($u, fn($mb) => is_file("$root/mb/$mb/meta.json"), ARRAY_FILTER_USE_KEY);
    if (count($live) !== count($u)) {
        ds_write("$root/usage.json", json_encode($live));
    }
    ds_unlock($lock);

    $rl = ds_lock($root, 'relay');
    foreach (glob("$root/replay/*") ?: [] as $file) {
        if ($now - (int)@file_get_contents($file) >= DS_REPLAY_MS) {
            @unlink($file);
        }
    }
    foreach (glob("$root/tmp/*") ?: [] as $file) {
        if (@filemtime($file) < time() - DS_RATE_KEEP_S) {
            @unlink($file);              // an upload whose process died
        }
    }
    foreach (glob("$root/rate/*") ?: [] as $file) {
        if (@filemtime($file) < time() - DS_RATE_KEEP_S) {
            @unlink($file);
        }
    }
    ds_unlock($rl);
    return $failed;
}

/** Content a crash left behind that the meta no longer (or never) named: nothing may outlive R. */
function ds_sweep_orphans(string $dir, array $m): void
{
    foreach (glob("$dir/e/*") ?: [] as $p) {
        $seq = (int)basename($p);
        if (str_ends_with($p, '.tmp') || $seq < $m['lo'] || $seq > $m['lastSeq']) {
            @unlink($p);
        }
    }
    foreach (glob("$dir/s/*") ?: [] as $p) {
        $seq = (int)file_get_contents($p);
        if (str_ends_with($p, '.tmp') || $seq < $m['lo'] || $seq > $m['lastSeq']) {
            @unlink($p);
        }
    }
    foreach (glob("$dir/f/*") ?: [] as $p) {
        if (!isset($m['files'][basename($p)])) {
            @unlink($p);
        }
    }
    foreach (glob("$dir/*.tmp") ?: [] as $p) {
        @unlink($p);
    }
    if ($m['snapshot'] === null) {
        @unlink("$dir/snapshot.json");
    }
}

/** Fixed window on relay time, keyed by SHA-256(rateSalt | REMOTE_ADDR). Over the limit -> 429. */
function ds_rate(string $root, string $bucket, int $limit, int $windowMs, int $now): void
{
    $rl = ds_lock($root, 'relay');
    $saltFile = "$root/rate-salt";
    if (!is_file($saltFile)) {
        ds_write($saltFile, bin2hex(random_bytes(16)));
    }
    $salt = trim((string)file_get_contents($saltFile));
    $key = hash('sha256', $salt . '|' . ($_SERVER['REMOTE_ADDR'] ?? ''));
    $win = intdiv($now, $windowMs);
    $file = "$root/rate/$bucket-$key-$win";
    $n = is_file($file) ? (int)file_get_contents($file) : 0;
    $n++;
    ds_write($file, (string)$n);
    ds_unlock($rl);
    if ($n > $limit) {
        $retry = max(1, (int)ceil(((($win + 1) * $windowMs) - $now) / 1000));
        ds_err(429, 'rate', [], ['Retry-After: ' . $retry]);
    }
}

// ---- storage primitives -----------------------------------------------------------

function ds_root(array $cfg): string
{
    $root = rtrim((string)$cfg['dataDir'], '/');
    foreach ([$root, "$root/mb", "$root/locks", "$root/rate", "$root/replay"] as $d) {
        if (!is_dir($d) && !@mkdir($d, 0700, true) && !is_dir($d)) {
            throw new DsStorage('mkdir failed');
        }
    }
    // Under a web root: deny-all .htaccess and an empty index.html (section 8.11).
    $doc = $_SERVER['DOCUMENT_ROOT'] ?? '';
    $real = realpath($root);
    $realDoc = $doc !== '' ? realpath($doc) : false;
    if ($real !== false && $realDoc !== false && str_starts_with($real . '/', rtrim($realDoc, '/') . '/')) {
        if (!is_file("$root/.htaccess")) {
            ds_write("$root/.htaccess", "Require all denied\nDeny from all\n");
        }
        if (!is_file("$root/index.html")) {
            ds_write("$root/index.html", '');
        }
    }
    return $root;
}

function ds_now(string $root, array $cfg): int
{
    $off = 0;
    if (!empty($cfg['testClock']) && PHP_SAPI === 'cli-server' && is_file("$root/test-clock.json")) {
        $d = json_decode((string)file_get_contents("$root/test-clock.json"), true);
        $off = is_array($d) && is_int($d['offsetMs'] ?? null) ? $d['offsetMs'] : 0;
    }
    return (int)floor(microtime(true) * 1000) + $off;
}

/** @return resource  exclusive flock on locks/<name>.lock; throws DsStorage on failure */
function ds_lock(string $root, string $name)
{
    $fh = @fopen("$root/locks/$name.lock", 'c');
    if ($fh === false || !flock($fh, LOCK_EX)) {
        throw new DsStorage("lock $name failed");
    }
    return $fh;
}

function ds_unlock($fh): void
{
    flock($fh, LOCK_UN);
    fclose($fh);
}

function ds_write(string $path, string $data): void
{
    $tmp = $path . '.' . bin2hex(random_bytes(6)) . '.tmp';
    if (file_put_contents($tmp, $data) !== strlen($data)) {
        @unlink($tmp);
        throw new DsStorage("write failed: $path");
    }
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        throw new DsStorage("rename failed: $path");
    }
}

function ds_read_json(string $path): ?array
{
    if (!is_file($path)) {
        return null;
    }
    $raw = @file_get_contents($path);
    $d = $raw === false ? null : json_decode($raw, true);
    if (!is_array($d)) {
        throw new DsStorage("corrupt json: $path");
    }
    return $d;
}

function ds_rm_tree(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $f) {
        $ok = $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname());
        if (!$ok) {
            throw new DsStorage('rm failed');
        }
    }
    if (!rmdir($dir)) {
        throw new DsStorage('rm failed');
    }
}

/** Strict base64url (section 1): alphabet, no padding, and encode(decode(s)) === s. */
function ds_b64u_enc(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function ds_b64u_dec(string $s): ?string
{
    if (!preg_match('/^[A-Za-z0-9_-]*\z/D', $s) || strlen($s) % 4 === 1) {
        return null;
    }
    $bin = base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4), true);
    if ($bin === false || ds_b64u_enc($bin) !== $s) {
        return null;
    }
    return $bin;
}

function ds_body_json(string $body): array
{
    $d = json_decode($body, true, 16);
    if (!is_array($d) || array_is_list($d)) {
        ds_err(400, 'bad_request');
    }
    return $d;
}

function ds_read_body(int $cap): string
{
    $len = $_SERVER['CONTENT_LENGTH'] ?? null;
    if ($len !== null && (int)$len > $cap) {
        ds_err(413, 'too_large');
    }
    $in = @fopen('php://input', 'rb');
    $body = $in === false ? '' : stream_get_contents($in, $cap + 1);
    if ($body === false) {
        $body = '';
    }
    if (strlen($body) > $cap) {
        ds_err(413, 'too_large');
    }
    return $body;
}

/** ds_read_body for a file: the body goes to a temp file. @return array{0:string,1:string} [path, raw SHA-256] */
function ds_spool_body(string $root, int $cap): array
{
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > $cap) {
        ds_err(413, 'too_large');
    }
    if (!is_dir("$root/tmp") && !@mkdir("$root/tmp", 0700) && !is_dir("$root/tmp")) {
        throw new DsStorage('mkdir failed');
    }
    $path = "$root/tmp/" . bin2hex(random_bytes(12));
    register_shutdown_function(static function () use ($path): void {
        @unlink($path);                  // gone already when it became a stored file
    });
    $out = @fopen($path, 'xb');
    $in = @fopen('php://input', 'rb');
    if ($out === false || $in === false) {
        throw new DsStorage('spool failed');
    }
    $hash = hash_init('sha256');
    $size = 0;
    while (!feof($in) && ($chunk = fread($in, 1048576)) !== false) {
        $size += strlen($chunk);
        if ($size > $cap) {
            ds_err(413, 'too_large');
        }
        hash_update($hash, $chunk);
        if (fwrite($out, $chunk) !== strlen($chunk)) {
            throw new DsStorage('spool write failed');
        }
    }
    if (!fclose($out)) {
        throw new DsStorage('spool write failed');
    }
    return [$path, hash_final($hash, true)];
}

// ---- output -----------------------------------------------------------------------

function ds_err(int $status, string $code, array $extra = [], array $headers = []): never
{
    ds_out($status, json_encode(['error' => $code] + $extra), $headers);
}

function ds_out(int $status, string $body = '', array $headers = []): never
{
    global $DS_CORS;
    http_response_code($status);
    header('Cache-Control: no-store');
    if ($status !== 204) {
        header('Content-Type: application/json; charset=utf-8');
    }
    foreach (array_merge($DS_CORS ?? [], $headers) as $h) {
        header($h);
    }
    if ($body !== '') {
        echo $body;
    }
    exit;
}
