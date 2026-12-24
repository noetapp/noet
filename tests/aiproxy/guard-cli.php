<?php
define('NOET_AI_GUARD_INCLUDE', true);
require __DIR__ . '/../../host/ai-url-guard.php';
$raw = file_get_contents('php://stdin');
$cases = json_decode($raw, true);
$map = isset($cases['dns']) ? $cases['dns'] : array();
$resolver = !empty($cases['systemResolver']) ? null : function($host) use ($map, $cases) {
  if (!empty($cases['resolverUnavailable'])) return null;
  return isset($map[$host]) ? $map[$host] : array();
};
// The resolver implementation itself runs against deterministic DNS primitives.
// These functions are disabled by the test's php -d before defining the stubs.
if (isset($cases['systemDns'])) {
  define('GUARD_DNS_FIXTURE', $cases['systemDns']);
  function gethostbynamel($host) { return GUARD_DNS_FIXTURE[$host]['A'] ?? false; }
  function dns_get_record($host, $type) {
    return isset(GUARD_DNS_FIXTURE[$host]['AAAA']) ? array_map(function($ip) { return array('ipv6' => $ip); }, GUARD_DNS_FIXTURE[$host]['AAAA']) : false;
  }
}
$out = array('urls' => array(), 'bodies' => array(), 'ips' => array());
foreach (isset($cases['urls']) ? $cases['urls'] : array() as $url) $out['urls'][] = ai_guard_url($url, $resolver);
foreach (json_decode($raw)->bodies ?? array() as $case) {
  $P = is_object($case->payload) ? get_object_vars($case->payload) : $case->payload;
  $out['bodies'][] = ai_guard_body($P, $case->family);
}
foreach (isset($cases['ips']) ? $cases['ips'] : array() as $ip) $out['ips'][] = ai_ip_public($ip);
echo json_encode($out, JSON_THROW_ON_ERROR);
