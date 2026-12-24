import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cli = fileURLToPath(new URL('./guard-cli.php', import.meta.url));
function guard(cases, env = {}) {
  const args = cases.systemResolver ? ['-d', 'disable_functions=gethostbynamel,dns_get_record', cli] : [cli];
  const r = spawnSync('php', args, { input: JSON.stringify(cases), encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const publicDns = { 'openrouter.ai': ['8.8.8.8'], 'ollama.com': ['1.1.1.1'],
  'api.openai.com': ['2001:4860:4860::8888', '8.8.4.4'], 'api.z.ai': ['1.0.0.1'],
  'open.bigmodel.cn': ['9.9.9.9'] };

test('guard: thinking-off fields forwarded only in each provider documented shape', () => {
  const base = { model: 'm', messages: [{ role: 'user', content: 'hi' }] };
  const run = (family, extra) => guard({ bodies: [{ family, payload: { ...base, ...extra } }] }).bodies[0];
  assert.deepEqual(run('ollama', { reasoning_effort: 'none' }), { ...base, reasoning_effort: 'none' });
  assert.deepEqual(run('openai', { reasoning_effort: 'none' }), { ...base, reasoning_effort: 'none' });
  assert.deepEqual(run('openrouter', { reasoning: { enabled: false } }), { ...base, reasoning: { enabled: false } });
  assert.equal(run('ollama', { reasoning_effort: 'high' }), false);
  assert.equal(run('openrouter', { reasoning: { enabled: false, max_tokens: 99 } }), false);
  assert.equal(run('openrouter', { reasoning: { enabled: true } }), false);
  // wrong family: dropped, not forwarded
  assert.deepEqual(run('generic', { reasoning_effort: 'none', reasoning: { enabled: false } }), base);
  assert.deepEqual(run('openrouter', { reasoning_effort: 'none' }), base);
});

test('guard: accepts public https names', () => {
  const urls = ['https://openrouter.ai/api/v1/chat/completions', 'https://ollama.com/v1/chat/completions',
    'https://api.openai.com:443/v1/chat/completions?version=1', 'https://api.z.ai/api/coding/paas/v4/chat/completions',
    'https://API.Z.AI./chat/completions?q=hello', 'https://open.bigmodel.cn/chat/completions'];
  const results = guard({ urls, dns: publicDns }).urls;
  assert.equal(results.length, 6);
  assert.deepEqual(results.map(r => r.ok), [true, true, true, true, true, true]);
  assert.deepEqual(results.map(r => r.pin), ['openrouter.ai:443:8.8.8.8', 'ollama.com:443:1.1.1.1',
    'api.openai.com:443:8.8.4.4', 'api.z.ai:443:1.0.0.1', 'api.z.ai:443:1.0.0.1', 'open.bigmodel.cn:443:9.9.9.9']);
  assert.deepEqual(results.map(r => r.family), ['openrouter', 'ollama', 'openai', 'zai', 'zai', 'zai']);
  assert.equal(guard({ urls: ['https://v6.provider.com/v1'], dns: { 'v6.provider.com': ['2001:4860:4860::8888'] } }).urls[0].pin,
    'v6.provider.com:443:[2001:4860:4860::8888]');
});

test('guard: refuses every IP-literal dress', () => {
  const hosts = ['127.0.0.1', '127.1', '2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1', '017700000001',
    '[::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[fd7a:115c:a1e0::1]', '100.100.100.100', '8.8.8.8'];
  // Even a fake public resolution must not rescue an IP spelling.
  const dns = Object.fromEntries(hosts.map(h => [h, ['8.8.8.8']]));
  const results = guard({ urls: hosts.map(h => `https://${h}/v1`), dns }).urls;
  assert.equal(results.length, 13);
  results.forEach((r, i) => assert.deepEqual(r, { ok: false, code: 'ip literal' }, hosts[i]));
});

test('guard: refuses private names', () => {
  const hosts = ['localhost', 'localhost.', 'a.localhost', 'x.local', 'metadata.google.internal',
    'server.example-tailnet.ts.net', 'router.lan', 'x.home.arpa', 'x.arpa', 'x.tailscale.net', 'x.corp', 'x.intranet'];
  const dns = Object.fromEntries(hosts.map(h => [h, ['8.8.8.8']]));
  const results = guard({ urls: hosts.map(h => `https://${h}/chat/completions`), dns }).urls;
  assert.equal(results.length, 12);
  results.forEach((r, i) => assert.deepEqual(r, { ok: false, code: 'private name' }, hosts[i]));
});

test('guard: refuses names resolving private or mixed', () => {
  const ips = ['0.1.2.3', '10.2.3.4', '100.64.0.1', '100.127.255.254', '169.254.169.254', '172.16.2.3',
    '192.168.1.2', '127.1.2.3', '192.0.0.9', '192.0.2.1', '198.18.0.1', '198.19.255.254', '198.51.100.4',
    '203.0.113.7', '224.0.0.1', '240.1.2.3', '255.255.255.255', '::', '::1', 'fc00::1', 'fd7a:115c:a1e0::1',
    'fe80::1', 'febf::1', 'ff02::1', '2001:db8::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1',
    '::a00:1', '64:ff9b:1::a00:1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2002:a00:1::1'];
  const dns = Object.fromEntries(ips.map((ip, i) => [`case${i}.provider.com`, [ip]]));
  dns['mixed.provider.com'] = ['8.8.8.8', '10.0.0.1'];
  dns['mixedv6.provider.com'] = ['8.8.8.8', '::1'];
  const hosts = [...Object.keys(dns), 'missing.provider.com'];
  const results = guard({ urls: hosts.map(h => `https://${h}/v1`), dns }).urls;
  assert.equal(results.length, 35);
  results.slice(0, -1).forEach((r, i) => assert.deepEqual(r, { ok: false, code: 'private address' }, hosts[i]));
  assert.deepEqual(results.at(-1), { ok: false, code: 'unresolvable' });
  assert.deepEqual(guard({ urls: ['https://openrouter.ai/v1'], resolverUnavailable: true }).urls[0],
    { ok: false, code: 'resolver unavailable' });
});

test('guard: public address boundaries are explicit', () => {
  const ips = ['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0',
    '192.0.1.1', '198.17.255.255', '198.20.0.0', '223.255.255.255', '2001:4860:4860::8888', '2606:4700:4700::1111'];
  assert.deepEqual(guard({ ips }).ips, ips.map(() => true));
  assert.deepEqual(guard({ ips: ['garbage', '999.1.1.1', null, 123] }).ips, [false, false, false, false]);
});

test('guard: resolver handles absent A records, v6-only, mixed records and missing functions', () => {
  const systemDns = { 'v6.provider.com': { AAAA: ['2001:4860:4860::8888'] },
    'v4.provider.com': { A: ['8.8.8.8'] }, 'mixed.provider.com': { A: ['8.8.8.8'], AAAA: ['::1'] } };
  const result = guard({ systemResolver: true, systemDns,
    urls: ['https://v6.provider.com/v1', 'https://v4.provider.com/v1', 'https://mixed.provider.com/v1', 'https://missing.provider.com/v1'] }).urls;
  assert.equal(result.length, 4);
  assert.equal(result[0].pin, 'v6.provider.com:443:[2001:4860:4860::8888]');
  assert.equal(result[1].pin, 'v4.provider.com:443:8.8.8.8');
  assert.deepEqual(result[2], { ok: false, code: 'private address' });
  assert.deepEqual(result[3], { ok: false, code: 'unresolvable' });
  assert.deepEqual(guard({ systemResolver: true, urls: ['https://openrouter.ai/v1'] }).urls[0],
    { ok: false, code: 'resolver unavailable' });
});

test('guard: refuses http, odd ports, userinfo, fragments, whitespace, overlong', () => {
  const cases = [
    ['http://openrouter.ai/v1', 'https only'], ['HTTPS://openrouter.ai/v1', 'https only'],
    ['https://openrouter.ai:444/v1', 'port not allowed'], ['https://openrouter.ai:0/v1', 'port not allowed'],
    ['https://user@openrouter.ai/v1', 'bad url'], ['https://user:pass@openrouter.ai/v1', 'bad url'],
    ['https://openrouter.ai/v1#frag', 'bad url'], ['https://openrouter.ai/v1#', 'bad url'],
    ['https://openrouter.ai/v1 x', 'bad url'], ['https://openrouter.ai/v1\n', 'bad url'],
    ['https://openrouter.ai/v1\0', 'bad url'], ['https://openrouter.ai/' + 'x'.repeat(2048), 'bad url'],
    [null, 'bad url'], [123, 'bad url'], ['', 'bad url'], ['https:///bad', 'bad url'],
    ['https://-bad.example/v1', 'ip literal'], ['https://bad-.example/v1', 'ip literal'],
    ['https://a..example/v1', 'ip literal'], ['https://a.c/v1', 'ip literal'],
    ['https://%31%32%37.example/v1', 'ip literal'], ['https://café.example/v1', 'ip literal'],
    [`https://${'a'.repeat(64)}.example/v1`, 'ip literal'],
    [`https://${Array(5).fill('a'.repeat(63)).join('.')}/v1`, 'ip literal']
  ];
  const results = guard({ urls: cases.map(c => c[0]), dns: publicDns }).urls;
  assert.equal(results.length, 24);
  results.forEach((r, i) => assert.deepEqual(r, { ok: false, code: cases[i][1] }, String(cases[i][0])));
  assert.deepEqual(guard({ urls: ['https://openrouter.ai/v1\u00a0', 'https://openrouter.ai/v1\u0085'] }).urls,
    [{ ok: false, code: 'bad url' }, { ok: false, code: 'bad url' }]);
});

test('guard: test origin override is ignored outside php -S', () => {
  const registry = JSON.parse(readFileSync(new URL('../ports.json', import.meta.url), 'utf8'));
  const origin = 'http://127.0.0.1:' + registry.project_port_blocks.noet.test_ai_upstream;
  const url = origin + '/chat';
  const r = guard({ urls: [url, 'https://openrouter.ai/v1'] }, {
    NOET_AI_TEST_UPSTREAM_ORIGIN: origin, NOET_AI_TEST_DNS: JSON.stringify(publicDns)
  });
  assert.deepEqual(r.urls[0], { ok: false, code: 'https only' });
  assert.deepEqual(r.urls[1], { ok: false, code: 'unresolvable' });
});

test('guard: body whitelist drops stream/tools/n; thinking kept for zai, dropped otherwise', () => {
  const payload = { model: 'model-1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 16000,
    max_completion_tokens: 32000, temperature: 0.3, thinking: { type: 'disabled' }, stream: true, tools: [{}], n: 2, extra: 'gone' };
  const bodies = guard({ bodies: ['zai', 'generic', 'openai'].map(family => ({ family, payload })) }).bodies;
  const expected = { model: 'model-1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 16000,
    max_completion_tokens: 32000, temperature: 0.3 };
  assert.deepEqual(bodies, [{ ...expected, thinking: { type: 'disabled' } }, expected, expected]);
  assert.deepEqual(guard({ bodies: [{ family: 'generic', payload: { model: 'x', messages: [] } }] }).bodies,
    [{ model: 'x', messages: [] }], 'no defaults injected');
});

test('guard: body fields reject invalid types and out-of-range values', () => {
  const base = { model: 'x', messages: [] };
  const invalid = [{ model: '' }, { model: 'x'.repeat(201) }, { model: 'x\n' }, { model: 1 }, { messages: 'x' },
    { messages: { unexpected: true } }, { messages: {} }, { messages: { 0: { role: 'user', content: 'hi' } } },
    { max_tokens: 0 }, { max_tokens: 200001 }, { max_tokens: 1.1 },
    { max_tokens: '100' }, { max_completion_tokens: null }, { max_completion_tokens: true },
    { temperature: -0.1 }, { temperature: 2.1 }, { temperature: '0.3' }, { temperature: false }];
  const results = guard({ bodies: invalid.map(p => ({ family: 'generic', payload: { ...base, ...p } })) }).bodies;
  assert.equal(results.length, 18);
  assert.deepEqual(results, invalid.map(() => false));
  assert.deepEqual(guard({ bodies: [{ family: 'generic', payload: { ...base, max_tokens: 1, max_completion_tokens: 200000, temperature: 2 } }] }).bodies,
    [{ ...base, max_tokens: 1, max_completion_tokens: 200000, temperature: 2 }]);
});
