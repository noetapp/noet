<?php
/* Client-chosen upstreams: DNS-only HTTPS, all addresses public, pinned connect.
   Pure functions; no globals (the island includes scripts in an enclosing scope). */
if (!defined('NOET_AI_GUARD_INCLUDE')) {   // include-only: includers define this first
  http_response_code(404);
  exit;
}

function ai_ip_in($packed, $network, $bits) {
  $net = inet_pton($network);
  if ($net === false || strlen($packed) !== strlen($net)) return false;
  $bytes = intdiv($bits, 8);
  if (substr($packed, 0, $bytes) !== substr($net, 0, $bytes)) return false;
  $rest = $bits % 8;
  return !$rest || ((ord($packed[$bytes]) & (255 << (8 - $rest))) === (ord($net[$bytes]) & (255 << (8 - $rest))));
}

function ai_ip_public($ip) {
  if (!is_string($ip)) return false;
  $bin = @inet_pton($ip);
  if ($bin === false) return false;
  $ranges = strlen($bin) === 4 ? array(
    array('0.0.0.0', 8), array('10.0.0.0', 8), array('100.64.0.0', 10),
    array('127.0.0.0', 8), array('169.254.0.0', 16), array('172.16.0.0', 12),
    array('192.0.0.0', 24), array('192.0.2.0', 24), array('192.168.0.0', 16),
    array('198.18.0.0', 15), array('198.51.100.0', 24), array('203.0.113.0', 24),
    array('224.0.0.0', 4), array('240.0.0.0', 4)
  ) : array(
    array('::', 128), array('::1', 128), array('fc00::', 7), array('fe80::', 10),
    array('ff00::', 8), array('2001:db8::', 32), array('64:ff9b::', 96),
    array('::ffff:0:0', 96), array('::', 96), array('64:ff9b:1::', 48),
    array('2001::', 32), array('2002::', 16)
  );
  foreach ($ranges as $range) if (ai_ip_in($bin, $range[0], $range[1])) return false;
  return true;
}

function ai_test_upstream($url) {
  if (PHP_SAPI !== 'cli-server') return false;
  $origin = getenv(env_name('NOET_AI_TEST_UPSTREAM_ORIGIN'));
  if (!is_string($origin) || !preg_match('#^http://127\.0\.0\.1:([0-9]{1,5})$#D', $origin, $m)
      || (int)$m[1] < 1 || (int)$m[1] > 65535) return false;
  return $url === $origin || strpos($url, $origin . '/') === 0 || strpos($url, $origin . '?') === 0;
}

function ai_resolve($host) {
  if (PHP_SAPI === 'cli-server' && getenv(env_name('NOET_AI_TEST_DNS')) !== false) {
    $map = json_decode(getenv(env_name('NOET_AI_TEST_DNS')), true);
    return is_array($map) && isset($map[$host]) && is_array($map[$host]) ? $map[$host] : array();
  }
  if (!function_exists('gethostbynamel') && !function_exists('dns_get_record')) return null;
  $ips = function_exists('gethostbynamel') ? (@gethostbynamel($host) ?: array()) : array();
  if (function_exists('dns_get_record')) {
    foreach ((array)@dns_get_record($host, DNS_AAAA) as $row) {
      if (isset($row['ipv6'])) $ips[] = $row['ipv6'];
    }
  }
  return array_values(array_unique($ips));
}

function ai_guard_url($url, $resolver = null) {
  if (!is_string($url) || $url === '' || strlen($url) > 2048 || preg_match('/[\x00-\x20\x7f\p{Z}\p{C}]/u', $url) !== 0)
    return array('ok' => false, 'code' => 'bad url');
  $u = @parse_url($url);
  if ($u === false || !isset($u['scheme'], $u['host']) || isset($u['user']) || isset($u['pass']) || isset($u['fragment']))
    return array('ok' => false, 'code' => 'bad url');
  if (ai_test_upstream($url)) return array('ok' => true, 'host' => '127.0.0.1', 'pin' => null, 'family' => 'generic');
  if ($u['scheme'] !== 'https') return array('ok' => false, 'code' => 'https only');
  if (isset($u['port']) && $u['port'] !== 443) return array('ok' => false, 'code' => 'port not allowed');
  $host = strtolower($u['host']);
  if (substr($host, -1) === '.') $host = substr($host, 0, -1);
  // localhost is a named refusal even though it has only one label.
  if ($host === 'localhost') return array('ok' => false, 'code' => 'private name');
  $labels = explode('.', $host);
  if (strlen($host) > 253 || count($labels) < 2) return array('ok' => false, 'code' => 'ip literal');
  foreach ($labels as $label) {
    if (!preg_match('/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/D', $label))
      return array('ok' => false, 'code' => 'ip literal');
  }
  if (!preg_match('/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/D', end($labels)))
    return array('ok' => false, 'code' => 'ip literal');
  foreach (array('.localhost', '.local', '.internal', '.lan', '.home.arpa', '.arpa', '.ts.net', '.tailscale.net', '.corp', '.intranet') as $suffix) {
    if (substr($host, -strlen($suffix)) === $suffix) return array('ok' => false, 'code' => 'private name');
  }
  $ips = ($resolver === null ? 'ai_resolve' : $resolver)($host);
  if ($ips === null) return array('ok' => false, 'code' => 'resolver unavailable');
  if (!is_array($ips) || !$ips) return array('ok' => false, 'code' => 'unresolvable');
  foreach ($ips as $ip) if (!ai_ip_public($ip)) return array('ok' => false, 'code' => 'private address');
  $pick = $ips[0];
  foreach ($ips as $ip) if (strlen(inet_pton($ip)) === 4) { $pick = $ip; break; }
  $pin = $host . ':443:' . (strpos($pick, ':') === false ? $pick : '[' . $pick . ']');
  $family = in_array($host, array('api.z.ai', 'open.bigmodel.cn'), true) ? 'zai' : ($host === 'api.openai.com' ? 'openai' : ($host === 'ollama.com' ? 'ollama' : ($host === 'openrouter.ai' ? 'openrouter' : 'generic')));
  return array('ok' => true, 'host' => $host, 'pin' => $pin, 'family' => $family);
}

function ai_guard_body($P, $family) {
  if (!is_array($P) || !isset($P['model'], $P['messages']) || !is_string($P['model'])
      || !preg_match('/^[\x20-\x7e]{1,200}$/D', $P['model']) || !is_array($P['messages'])
      || array_values($P['messages']) !== $P['messages']) return false;
  $body = array('model' => $P['model'], 'messages' => $P['messages']);
  foreach (array('max_tokens', 'max_completion_tokens') as $field) {
    if (array_key_exists($field, $P)) {
      if (!is_int($P[$field]) || $P[$field] < 1 || $P[$field] > 200000) return false;
      $body[$field] = $P[$field];
    }
  }
  if (array_key_exists('temperature', $P)) {
    if ((!is_int($P['temperature']) && !is_float($P['temperature'])) || $P['temperature'] < 0 || $P['temperature'] > 2) return false;
    $body['temperature'] = $P['temperature'];
  }
  if ($family === 'zai' && isset($P['thinking'])) $body['thinking'] = $P['thinking'];
  // thinking-off fields, forwarded only in the exact shape each provider documents
  if (($family === 'openai' || $family === 'ollama') && isset($P['reasoning_effort'])) {
    if ($P['reasoning_effort'] !== 'none') return false;
    $body['reasoning_effort'] = 'none';
  }
  if ($family === 'openrouter' && isset($P['reasoning'])) {
    $r = $P['reasoning'];
    if (is_object($r)) $r = get_object_vars($r);
    if (!is_array($r) || $r !== array('enabled' => false)) return false;
    $body['reasoning'] = array('enabled' => false);
  }
  return $body;
}
