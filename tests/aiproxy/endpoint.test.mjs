// Drive the shipped pure module in Node and its browser UMD branch; no provider calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const Endpoint = createRequire(import.meta.url)('../../source-app/noet-ai-endpoint.js');
const { DEFAULTS, PRESETS, normalizeUrl, presetFor, family, chatBody, parseChat } = Endpoint;

test('endpoint: frozen defaults', () => {
  const expected = {
    key: '', url: 'https://api.z.ai/api/coding/paas/v4/chat/completions',
    model: 'glm-5.3-flash', route: 'proxy'
  };
  assert.deepEqual(DEFAULTS, expected);
  assert.ok(Object.isFrozen(DEFAULTS));
  assert.throws(() => { DEFAULTS.model = 'another-model'; }, TypeError);
  const sandbox = { self: {}, URL, TextEncoder };
  vm.runInNewContext(readFileSync(new URL('../../source-app/noet-ai-endpoint.js', import.meta.url), 'utf8'), sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.self.NoetAiEndpoint.DEFAULTS)), expected);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.self.NoetAiEndpoint.normalizeUrl('https://ollama.com/v1', 'proxy'))),
    { ok: true, url: 'https://ollama.com/v1/chat/completions' });
});

test('endpoint: normalises base and full URLs', () => {
  const cases = [
    [' https://api.z.ai/api/coding/paas/v4/ ', 'proxy', 'https://api.z.ai/api/coding/paas/v4/chat/completions'],
    ['https://openrouter.ai/api/v1', 'proxy', 'https://openrouter.ai/api/v1/chat/completions'],
    ['https://ollama.com/v1/chat/completions', 'proxy', 'https://ollama.com/v1/chat/completions'],
    ['https://api.openai.com/v1/chat/completions/', 'proxy', 'https://api.openai.com/v1/chat/completions'],
    ['https://public.example?tenant=one%20two&x=1', 'proxy', 'https://public.example/chat/completions?tenant=one%20two&x=1'],
    ['https://public.example/v4/?token=a%2Fb', 'proxy', 'https://public.example/v4/chat/completions?token=a%2Fb'],
    ['HTTPS://API.OPENAI.COM:443/v1', 'proxy', 'https://api.openai.com/v1/chat/completions'],
    ['https://api.openai.com:0443/v1', 'proxy', 'https://api.openai.com/v1/chat/completions'],
    ['https://xn--bcher-kva.example/v1', 'proxy', 'https://xn--bcher-kva.example/v1/chat/completions'],
    ['http://localhost:1234/v1', 'direct', 'http://localhost:1234/v1/chat/completions'],
    ['http://127.0.0.1:11434/', 'direct', 'http://127.0.0.1:11434/chat/completions'],
    ['http://[::1]:1234/v1', 'direct', 'http://[::1]:1234/v1/chat/completions'],
    ['https://server.example-tailnet.ts.net:5553/v1', 'direct', 'https://server.example-tailnet.ts.net:5553/v1/chat/completions'],
    ['https://10.0.0.1:1234/v1', 'direct', 'https://10.0.0.1:1234/v1/chat/completions']
  ];
  assert.equal(cases.length, 14);
  for (const [input, route, url] of cases) {
    assert.deepEqual(normalizeUrl(input, route), { ok: true, url }, input);
    assert.deepEqual(normalizeUrl(url, route), { ok: true, url }, 'idempotent: ' + url);
  }
});

test('endpoint: rejects bad URLs per route', () => {
  const both = [
    '', 'not a URL', '/v1', null, 42, 'ftp://api.openai.com/v1', 'http://public.example/v1',
    'http://10.0.0.1/v1', 'http://server.example-tailnet.ts.net/v1', 'https://u:pw@public.example/v1',
    'https://@public.example/v1', 'https://public.example/v1#fragment', 'https://public.example/v1#',
    'https://public.example/v 1', 'https://public.example/\npath', 'https://public.example/\0path',
    'https://public.example\\@localhost/v1'
  ];
  for (const route of ['proxy', 'direct']) for (const url of both) {
    const result = normalizeUrl(url, route);
    assert.equal(result.ok, false, route + ': ' + url);
    assert.equal(typeof result.why, 'string');
    assert.ok(result.why.length > 0);
    assert.equal(result.url, undefined);
  }
  const proxy = [
    'http://localhost:1234/v1', 'http://127.0.0.1/v1', 'http://[::1]/v1',
    'https://public.example:8443/v1', 'https://public.example:0/v1',
    ...['127.0.0.1', '127.1', '2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1', '017700000001',
      '[::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[fd7a:115c:a1e0::1]', '100.100.100.100', '8.8.8.8',
      'localhost', 'localhost.', 'a.localhost', 'x.local', 'metadata.google.internal', 'server.example-tailnet.ts.net',
      'router.lan', 'x.home.arpa', 'x.arpa', 'x.tailscale.net', 'x.corp', 'x.intranet', 'public.example.local.',
      '-bad.example', 'bad-.example', 'bad..example', 'a'.repeat(64) + '.example', 'a.b.c.12', 'a.b.c.0x12',
      'bücher.example', '%61pi.openai.com', 'example.xn--'].map((host) => 'https://' + host + '/v1'),
    'https://' + Array(5).fill('a'.repeat(60)).join('.') + '.example/v1',
    'https://public.example/' + 'a'.repeat(2048)
  ];
  assert.ok(proxy.length > 40);
  for (const url of proxy) assert.equal(normalizeUrl(url, 'proxy').ok, false, url);
  assert.deepEqual(normalizeUrl('https://public.example', 'auto'), { ok: false, why: 'bad route' });
});

test('endpoint: chat body per family', () => {
  const messages = [{ role: 'user', content: 'a private note' }];
  for (const url of ['https://api.z.ai/v4/chat/completions', 'https://open.bigmodel.cn/api/paas/v4/chat/completions', 'https://API.Z.AI./v4']) {
    assert.equal(family(url), 'zai');
    assert.deepEqual(chatBody(url, 'chosen-model', messages), {
      model: 'chosen-model', messages, max_tokens: 16000, temperature: 0.3, thinking: { type: 'disabled' }
    });
  }
  assert.equal(family('https://api.openai.com/v1'), 'openai');
  assert.deepEqual(chatBody('https://api.openai.com/v1', 'chosen-model', messages), {
    model: 'chosen-model', messages, max_completion_tokens: 16000, reasoning_effort: 'none'
  });
  assert.deepEqual(chatBody('https://api.openai.com/v1', 'm', messages, { plain: true }), { model: 'm', messages, max_completion_tokens: 16000 });
  const small = { max_tokens: 16000, temperature: 0.3 };
  assert.equal(family('https://ollama.com/v1'), 'ollama');
  assert.deepEqual(chatBody('https://ollama.com/v1', 'm', messages), { model: 'm', messages, ...small, reasoning_effort: 'none' });
  assert.equal(family('https://openrouter.ai/api/v1'), 'openrouter');
  assert.deepEqual(chatBody('https://openrouter.ai/api/v1', 'm', messages), { model: 'm', messages, ...small, reasoning: { enabled: false } });
  assert.deepEqual(chatBody('https://openrouter.ai/api/v1', 'm', messages, { plain: true }), { model: 'm', messages, ...small });
  assert.ok(Endpoint.thinkingRefused('Unsupported value: reasoning_effort'));
  assert.ok(!Endpoint.thinkingRefused('invalid api key'));
  for (const url of ['https://api.z.ai.evil.example/v1',
    'https://evil-api.openai.com/v1', 'http://localhost:1234/v1', 'not a URL']) {
    assert.equal(family(url), 'generic');
    const body = chatBody(url, 'chosen-model', messages);
    assert.deepEqual(body, { model: 'chosen-model', messages, max_tokens: 16000, temperature: 0.3 });
    for (const field of ['thinking', 'stream', 'tools', 'n', 'max_completion_tokens']) assert.ok(!(field in body), field);
  }
});

test('endpoint: parses OpenAI-compatible answers and errors', () => {
  const answer = (choice) => parseChat(200, JSON.stringify({ choices: [choice] }));
  assert.deepEqual(answer({ message: { content: 'hello ✨' } }), { ok: true, content: 'hello ✨' });
  assert.deepEqual(answer({ message: { content: [
    { type: 'text', text: 'hello ' }, { type: 'image', text: 'ignore' }, null,
    { type: 'output_text', text: 'world' }, { type: 'text', text: 42 }
  ] } }), { ok: true, content: 'hello world' });
  assert.deepEqual(answer({ text: 'legacy answer' }), { ok: true, content: 'legacy answer' });
  assert.deepEqual(answer({ message: { content: null }, text: 'fallback answer' }), { ok: true, content: 'fallback answer' });
  assert.deepEqual(answer({ message: { content: ' \n<think>hidden\nthoughts</think>\nvisible' } }), { ok: true, content: 'visible' });
  assert.deepEqual(answer({ message: { content: '<think>first</think><think>second</think>visible' } }),
    { ok: true, content: '<think>second</think>visible' });
  assert.deepEqual(answer({ message: { content: 'before <think>kept</think>' } }), { ok: true, content: 'before <think>kept</think>' });
  for (const [body, why] of [
    [{ error: { message: 'nested' }, message: 'lower', detail: 'lowest' }, 'nested'],
    [{ error: 'string error', message: 'lower' }, 'string error'],
    [{ error: {}, message: 'message error', detail: 'lower' }, 'message error'],
    [{ detail: 'detail error' }, 'detail error'], [{}, 'upstream HTTP 503']
  ]) assert.deepEqual(parseChat(503, JSON.stringify(body)), { ok: false, why });
  assert.deepEqual(parseChat(200, '{"error":{"message":"error despite 200"}}'), { ok: false, why: 'error despite 200' });
  assert.deepEqual(parseChat(200, '{"detail":"detail despite 200"}'), { ok: false, why: 'detail despite 200' });
  for (const content of ['', '  ', [], [{ type: 'image', text: 'ignored' }], '<think>only thinking</think>']) {
    assert.deepEqual(answer({ message: { content } }), { ok: false, why: 'model returned no text' });
    assert.deepEqual(answer({ message: { content }, finish_reason: 'length' }), {
      ok: false, why: 'the model spent its whole budget thinking; pick a non-reasoning model'
    });
  }
  for (const body of ['null', '[]', '{}', '{"choices":[]}']) assert.deepEqual(parseChat(200, body), { ok: false, why: 'model returned no text' });
  assert.deepEqual(parseChat(502, 'not JSON'), { ok: false, why: 'upstream returned invalid JSON (HTTP 502)' });
});

test('endpoint: preset derived from URL', () => {
  assert.deepEqual(PRESETS, [
    { id: 'zai', label: 'z.ai GLM', base: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.3-flash', route: 'proxy' },
    { id: 'ollama', label: 'Ollama Cloud', base: 'https://ollama.com/v1', model: '', route: 'proxy' },
    { id: 'openrouter', label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', model: '', route: 'direct' },
    { id: 'openai', label: 'OpenAI', base: 'https://api.openai.com/v1', model: '', route: 'proxy' },
    { id: 'claude', label: 'Claude API', base: Endpoint.PRESETS[4].base, model: 'claude-opus-5-6', route: 'direct' },
    { id: 'ollama-local', label: 'Ollama (this computer)', base: 'http://localhost:11434/v1', model: 'qwen3.8:27b', route: 'direct' },
    { id: 'lmstudio', label: 'LM Studio (this computer)', base: 'http://localhost:1234/v1', model: '', route: 'direct' },
    { id: 'custom', label: 'Custom', base: '', model: '', route: '' }
  ]);
  assert.ok(Object.isFrozen(PRESETS));
  assert.equal(PRESETS.length, 8);
  for (const p of PRESETS) assert.ok(Object.isFrozen(p));
  for (const [url, id] of [
    ['https://api.z.ai/api/coding/paas/v4/chat/completions', 'zai'], ['https://ollama.com/v1/chat/completions', 'ollama'],
    ['https://openrouter.ai/api/v1/chat/completions', 'openrouter'], ['https://api.openai.com/v1/chat/completions', 'openai'],
    ['https://api.z.ai/api/paas/v4/chat/completions', 'custom'], ['https://api.openai.com/v1/chat/completions?tenant=x', 'custom'],
    ['https://other.example/v1/chat/completions', 'custom'], ['', 'custom']
  ]) assert.equal(presetFor(url).id, id, url);
});

/* ---- model list (Settings ▸ AI cleanup ▸ Browse models) ---- */
const { modelsUrl, parseModels } = Endpoint;

test('endpoint: modelsUrl is the chat URL\'s sibling /models, query dropped', () => {
  for (const [chat, want] of [
    ['https://api.z.ai/api/coding/paas/v4/chat/completions', 'https://api.z.ai/api/coding/paas/v4/models'],
    ['https://openrouter.ai/api/v1/chat/completions', 'https://openrouter.ai/api/v1/models'],
    ['https://ollama.com/v1/chat/completions/', 'https://ollama.com/v1/models'],
    ['https://public.example/chat/completions?tenant=one', 'https://public.example/models'],
    ['http://127.0.0.1:11434/v1/chat/completions', 'http://127.0.0.1:11434/v1/models'],
    ['https://server.example-tailnet.ts.net:5553/v1/chat/completions', 'https://server.example-tailnet.ts.net:5553/v1/models']
  ]) assert.equal(modelsUrl(chat), want, chat);
  // every preset round-trips through normalizeUrl
  for (const p of PRESETS.filter((x) => x.base)) assert.equal(modelsUrl(normalizeUrl(p.base, p.route).url), p.base + '/models', p.id);
  for (const bad of ['https://x.example/v1', 'https://x.example/v1/completions', 'not a url', '', null, 42]) assert.equal(modelsUrl(bad), null, String(bad));
});

test('endpoint: parseModels reads the OpenAI / OpenRouter shape', () => {
  const body = JSON.stringify({ object: 'list', data: [
    { id: 'openai/gpt-5', name: 'OpenAI: GPT-5', context_length: 400000 },
    { id: 'anthropic/claude-opus', name: 'anthropic/claude-opus' },
    { id: 'glm-5.3-flash', object: 'model' }
  ] });
  assert.deepEqual(parseModels(200, body), { ok: true, models: [
    { id: 'anthropic/claude-opus', name: '' }, { id: 'glm-5.3-flash', name: '' }, { id: 'openai/gpt-5', name: 'OpenAI: GPT-5' }
  ] });
});

test('endpoint: parseModels reads the Ollama shape', () => {
  const body = JSON.stringify({ models: [{ name: 'qwen3:32b', model: 'qwen3:32b', size: 1 }, { name: 'Llama Three', model: 'llama3:8b' }, { name: 'gemma3' }] });
  assert.deepEqual(parseModels(200, body), { ok: true, models: [
    { id: 'gemma3', name: '' }, { id: 'llama3:8b', name: 'Llama Three' }, { id: 'qwen3:32b', name: '' }
  ] });
});

test('endpoint: parseModels de-dupes, sorts, drops junk ids and caps', () => {
  const data = [{ id: 'b-model' }, { id: 'A-model' }, { id: 'b-model', name: 'dup' }, { id: 'tab\tmodel' }, { id: 'nul\u0000x' },
    { id: 'é-unicode' }, { id: '' }, { id: ' padded ' }, { id: 'x'.repeat(201) }, { id: 'x'.repeat(200) }, { id: 42 }, null, 'bare-string',
    { id: 'named', name: '<img src=x onerror=alert(1)>\u0007' }];
  const r = parseModels(200, JSON.stringify({ data }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.models.map((m) => m.id), ['A-model', 'b-model', 'bare-string', 'named', 'x'.repeat(200)]);
  assert.equal(r.models.find((m) => m.id === 'b-model').name, '', 'first sighting wins');
  assert.equal(r.models.find((m) => m.id === 'named').name, '<img src=x onerror=alert(1)>', 'names are plain text, controls stripped (escaping is the DOM\'s job)');
  const many = parseModels(200, JSON.stringify({ data: Array.from({ length: 2500 }, (_, i) => ({ id: 'm' + String(2499 - i).padStart(4, '0') })) }));
  assert.equal(many.models.length, 2000);
  assert.equal(many.models[0].id, 'm0000', 'sorted before the cap');
  assert.equal(many.models[1999].id, 'm1999');
});

test('endpoint: parseModels explains refusals in plain words', () => {
  for (const s of [401, 403]) assert.deepEqual(parseModels(s, '{"error":{"message":"invalid key"}}'), { ok: false, why: 'the provider rejected the API key (HTTP ' + s + ')' });
  assert.deepEqual(parseModels(404, 'Not Found'), { ok: false, why: "this provider doesn't publish a model list — type the model id" });
  assert.deepEqual(parseModels(500, '{"error":{"message":"overloaded"}}'), { ok: false, why: 'overloaded' });
  assert.deepEqual(parseModels(502, '<html>bad gateway</html>'), { ok: false, why: 'upstream HTTP 502' });
  for (const junk of ['<html>not json</html>', 'null', '{}', '{"data":{}}', '{"models":"x"}', '42']) {
    assert.deepEqual(parseModels(200, junk), { ok: false, why: 'the provider answered with something other than a model list' }, junk);
  }
  assert.deepEqual(parseModels(200, '{"error":{"message":"error despite 200"}}'), { ok: false, why: 'error despite 200' });
  assert.deepEqual(parseModels(200, '{"data":[{"id":"\\t"}]}'), { ok: false, why: 'the provider listed no usable models — type the model id' });
});
