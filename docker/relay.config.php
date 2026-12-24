<?php
// The home server keeps data ('retain'): it holds an encrypted copy of the library and cannot
// read it. Every limit can be changed with an environment variable (see docs/guide/self-host.md).
$num = static function (string $name, int $default): int {
    $v = getenv($name);
    return $v !== false && ctype_digit($v) ? (int)$v : $default;
};
return [
    'dataDir'             => '/data',
    'delivery'            => 'retain',
    'requireGate'         => false,   // no email check on your own server
    'corsOrigins'         => ['*'],   // any app may call it; each request is signed with the library's key
    'fileRetentionDays'   => 0,       // keep attachments until they are deleted
    'retentionDays'       => max(1, $num('NOET_RELAY_RETENTION_DAYS', 30)),
    'maxMailboxes'        => $num('NOET_RELAY_MAX_LIBRARIES', 8), // so a stranger on the network cannot fill the disk
    'fileMaxBytes'        => $num('NOET_RELAY_FILE_MAX_MB', 25) * 1048576,
    'mailboxMaxBytes'     => $num('NOET_RELAY_LIBRARY_MAX_MB', 2048) * 1048576,
    // behind Tailscale Serve or a reverse proxy every device shares one address, so allow more
    'rateWritesPerMinute' => 3000,
    'rateReadsPerMinute'  => 6000,
];
