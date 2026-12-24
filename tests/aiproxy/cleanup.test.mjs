// AI cleanup end to end in Node: the shipped noet-ai-endpoint.js and noet-extras.js, driven through
// cleanupCurrent(). Only the model (fetch, or the desktop's Rust commands) and the toasts are fake.
// The cases are the failures measured on 2026-12-23 (Ornith eval) plus the checks that stop them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const src = (f) => readFileSync(new URL('../../source-app/' + f, import.meta.url), 'utf8');
const Endpoint = createRequire(import.meta.url)('../../source-app/noet-ai-endpoint.js');
const stub = (own = {}) => new Proxy(function () {}, {
  get: (t, k) => (k in own ? own[k] : k === 'then' || k === Symbol.iterator ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : stub()),
  apply: () => stub(), construct: () => stub(), set: () => true
});
const element = () => {
  const el = { textContent: '', children: [], dataset: {}, style: {}, appendChild(c) { el.children.push(c); }, remove() {}, addEventListener() {}, setAttribute() {} };
  return el;
};

const LOCAL = { 'noet.ai.url': 'http://localhost:11434/v1/chat/completions', 'noet.ai.model': 'qwen3.8:27b', 'noet.ai.route': 'direct' };
const chat = (content, extra = {}) => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content }, ...extra }] }) });

/* reply: (request) => {status, body}, or for the desktop CLI a string */
function app({ note, reply, ls = LOCAL, desktop = false, keychain = null }) {
  const store = new Map(Object.entries(ls));
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const location = { hostname: 'localhost', origin: 'http://localhost', protocol: 'http:', pathname: '/', hash: '', port: '' };
  const requests = [], timeouts = [], toasts = [], invoked = [];
  const fetch = async (url, o = {}) => {
    const request = { url, body: o.body ? JSON.parse(o.body) : null, headers: o.headers };
    requests.push(request);
    const r = await reply(request);
    return { ok: r.status < 300, status: r.status, text: async () => r.body, json: async () => JSON.parse(r.body) };
  };
  const document = stub({ readyState: 'complete', createElement: element });
  const window = { location, localStorage, fetch };
  for (const k of ['addEventListener', 'removeEventListener', 'matchMedia', 'getComputedStyle', 'requestAnimationFrame', 'dispatchEvent']) window[k] = () => stub();
  window.window = window;
  if (desktop) {
    window.__noetPlatform = { desktop: true };
    window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
      invoked.push([cmd, args]);
      if (cmd === 'ai_run') return reply(args);
      if (cmd === 'ai_http') { requests.push({ url: args.url, body: args.body && JSON.parse(args.body), headers: args.headers }); timeouts.push(args.timeoutMs); return reply(args); }
      if (cmd === 'ai_key_set') keychain = args.key ? new URL(args.url).origin : null;
      return cmd === 'ai_key_status' || cmd === 'ai_key_set' ? { origin: keychain } : null;
    } };
  }
  const state = { notes: [note] };
  window.__noetApp = { state, flushEditor() {}, persist() {}, loadEditor() {}, setState(p, done) { Object.assign(state, p); if (done) done(); } };
  const ctx = vm.createContext(Object.assign(Object.create(null), {
    window, self: window, document, localStorage, location, navigator: stub(), console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, URL, Promise, Date, JSON, Math, Map, Set,
    Blob: function () {}, TextEncoder, TextDecoder, Intl, atob, btoa, encodeURIComponent, decodeURIComponent, fetch,
    AbortSignal: { timeout: (ms) => { timeouts.push(ms); return undefined; } }
  }));
  vm.runInContext(src('noet-ai-endpoint.js'), ctx);
  vm.runInContext(src('noet-extras.js'), ctx);
  const X = window.__noetExtras;
  X.Attach.activeNote = () => state.notes[0];
  X.Attach.hydrateInline = () => {};
  X.UI.toast = (msg) => { const t = element(); t.textContent = msg; toasts.push(t); return t; };
  const said = () => toasts.map((t) => t.textContent).join('\n');
  return { X, state, requests, timeouts, toasts, said, invoked, store, clean: () => X.AI.cleanupCurrent() };
}

const note = (html, attachments = []) => ({ id: 'n1', title: 'T', html, attachments, updated: 1 });
const sent = (request) => request.body.messages[0].content;
const unchanged = (a, html) => { assert.equal(a.state.notes.length, 1); assert.equal(a.state.notes[0].html, html); };
const PAD = 'and a plain sentence with no figures in it at all';

test('a note over 12,000 characters reaches the model whole', async () => {
  const html = '<div>' + (PAD + ' ').repeat(400) + '</div><div>LAST LINE ticket 90817</div>';
  const a = app({ note: note(html), reply: (r) => chat('# Clean\n' + sent(r).slice(sent(r).indexOf(PAD))) });
  await a.clean();
  assert.ok(sent(a.requests[0]).includes('LAST LINE ticket 90817'));
  assert.match(a.state.notes[0].html, /90817/);
});

test('a note too long to clean is refused, never shortened', async () => {
  const html = '<div>' + 'x'.repeat(70000) + '</div>';
  const a = app({ note: note(html), reply: () => chat('# Clean\n' + PAD) });
  await a.clean();
  assert.equal(a.requests.length, 0);
  unchanged(a, html);
  assert.match(a.said(), /too long/);
});

test('link targets, code blocks, tables and pictures reach the model and come back', async () => {
  const html = '<div>Read <a href="https://example.com/doc_(v2)">the manual</a></div><pre><code>if a &lt; b:\n    run()</code></pre>' +
    '<table><tr><td>Desk</td><td>Price</td></tr><tr><td>E7</td><td>469</td></tr></table>' +
    '<img data-noet-att="abc123def" alt="router"><img src="https://img.example.com/p.png" alt="pic">';
  const a = app({ note: note(html, [{ id: 'abc123def', name: 'r.png', type: 'image/png' }]), reply: (r) => chat(sent(r).slice(sent(r).indexOf('Read [the manual]'))) });
  await a.clean();
  const text = sent(a.requests[0]);
  assert.ok(text.includes('[the manual](https://example.com/doc_%28v2%29)'), text);
  assert.ok(text.includes('```\nif a < b:\n    run()\n```'), text);
  assert.ok(text.includes('| Desk | Price |\n| --- | --- |\n| E7 | 469 |'), text);
  assert.ok(text.includes('![router](attachment://abc123def)'), text);
  const out = a.state.notes[0].html;
  assert.match(out, /<a href="https:\/\/example\.com\/doc_%28v2%29">the manual<\/a>/);
  assert.match(out, /<pre><code>if a &lt; b:\n    run\(\)<\/code><\/pre>/);
  assert.match(out, /data-noet-att="abc123def"/);
  assert.match(out, /<img src="https:\/\/img\.example\.com\/p\.png"/);
});

test('a quote in a link target cannot add an attribute', () => {
  const a = app({ note: note(''), reply: () => chat('') });
  assert.doesNotMatch(a.X.AI.md2html('[x](https://a.example/"onmouseover=alert`1`//)'), /a\.example\/"/);
});

test('glm-5.3-flash refusing the thinking field is asked again without it', async () => {
  const a = app({ note: note('<div>' + PAD + '</div>'), ls: { 'noet.ai.route': 'direct' }, reply: (r) => (r.body.thinking
    ? { status: 400, body: JSON.stringify({ error: { message: 'This model always engages in thinking and cannot be disabled' } }) }
    : chat('# Clean\n' + PAD)) });
  await a.clean();
  assert.deepEqual(a.requests.map((r) => r.body.thinking && r.body.thinking.type), ['disabled', undefined]);
  assert.match(a.state.notes[0].html, /<h2>Clean<\/h2>/);
});

test('a local model gets 10 minutes, a hosted one 150 seconds', async () => {
  const local = app({ note: note(PAD), reply: () => chat('# Clean\n' + PAD) });
  await local.clean();
  assert.deepEqual(local.timeouts, [600000]);
  const hosted = app({ note: note(PAD), ls: { 'noet.ai.route': 'direct' }, reply: () => chat('# Clean\n' + PAD) });
  await hosted.clean();
  assert.deepEqual(hosted.timeouts, [150000]);
});

test('an attachment id the note does not have: nothing is replaced', async () => {
  const html = '<div>miso butter salmon</div>';
  const a = app({ note: note(html), reply: () => chat('![salmon](attachment://miso-butter-salmon.png)\n# Recipe\nmiso butter salmon') });
  await a.clean();
  unchanged(a, html);
  assert.match(a.said(), /does not have \(miso-butter-salmon\.png\)/);
});

test('missing numbers or links: nothing is replaced until the owner says so', async () => {
  const html = '<div>ticket 4471 and <a href="https://example.com/a">ref</a>, cost $1,299</div>';
  const a = app({ note: note(html), reply: () => chat('# Clean\nticket and ref, cost $1299 only, nothing else here') });
  await a.clean();
  unchanged(a, html);
  const warn = a.toasts.find((t) => /is missing/.test(t.textContent));
  assert.match(warn.textContent, /is missing https:\/\/example\.com\/a, 4471\. /);
  await warn.children[0].onclick();
  assert.equal(a.state.notes.length, 2);
  assert.equal(a.state.notes[1].html, html);
  assert.match(a.state.notes[0].html, /nothing else here/);
});

test('a reply cut off at the token limit replaces nothing', async () => {
  const a = app({ note: note(PAD), reply: () => chat('# Clean\n' + PAD, { finish_reason: 'length' }) });
  await a.clean();
  unchanged(a, PAD);
  assert.match(a.said(), /cut off/);
});

test('a note edited while the model worked is left alone', async () => {
  let a;
  a = app({ note: note(PAD), reply: () => { a.state.notes[0] = { ...a.state.notes[0], html: PAD + ' typed meanwhile' }; return chat('# Clean\n' + PAD); } });
  await a.clean();
  unchanged(a, PAD + ' typed meanwhile');
  assert.match(a.said(), /changed while/);
});

test('desktop: the claude command cleans a note, with the same checks', async () => {
  const cli = { 'noet.ai.engine': 'claude' };
  const ok = app({ desktop: true, ls: cli, note: note('<div>order 55</div>'), reply: () => '```markdown\n# Order\norder 55 is the one to remember here\n```\n' });
  await ok.clean();
  const run = ok.invoked.find(([c]) => c === 'ai_run')[1];
  assert.equal(run.tool, 'claude');
  assert.match(run.prompt, /order 55/);
  assert.match(ok.state.notes[0].html, /<h2>Order<\/h2>/);
  assert.doesNotMatch(ok.state.notes[0].html, /```|<pre>/);
  const bad = app({ desktop: true, ls: cli, note: note('<div>order 55</div>'), reply: () => '# Order\nthe order number went missing from this reply' });
  await bad.clean();
  unchanged(bad, '<div>order 55</div>');
});

test('desktop: the key is write-only for the page and Rust attaches it', async () => {
  const a = app({ desktop: true, ls: { ...LOCAL, 'noet.ai.key': 'old-key' }, note: note(PAD), reply: () => chat('# Clean\n' + PAD) });
  await a.clean();
  assert.equal(a.store.has('noet.ai.key'), false);
  assert.deepEqual(a.invoked.filter(([c]) => c === 'ai_key_set').map(([, x]) => [x.key, x.url]), [['old-key', LOCAL['noet.ai.url']]]);
  assert.ok(!a.invoked.some(([c]) => c === 'ai_key_get'), 'the page asked for the key');
  assert.deepEqual(Object.keys(a.requests[0].headers), ['Content-Type']);
  assert.doesNotMatch(JSON.stringify(a.requests), /old-key/);
  assert.notEqual(a.X.AI.key(), 'old-key');
  assert.equal(a.state.notes.length, 2);
});

test('desktop: a key saved for another provider does not count here', async () => {
  const a = app({ desktop: true, keychain: 'https://models.example.com', note: note(PAD), reply: () => chat('') });
  await a.X.AI.ready();
  assert.equal(a.X.AI.key(), '');
  a.store.set('noet.ai.url', 'https://models.example.com/v1/chat/completions');
  assert.equal(a.X.AI.key(), 'keychain');
});

const PROSE = Array.from({ length: 6 }, (_, i) => 'Entry ' + (i + 1) + ': the desk wobbles when raised, which we talked about at length and agreed not to rush.');

test('most of the text gone: nothing is replaced', async () => {
  const html = '<div>Everything you type is saved one second after you stop, straight to this device, with no account and no network at all.</div>';
  const a = app({ note: note(html), reply: () => chat('# Cleaned by stub\nticket is the number to keep in this note') });
  await a.clean();
  unchanged(a, html);
  assert.match(a.said(), /% of its words/);
});

test('a summarised note is held, a reorganised one is not', async () => {
  const html = PROSE.map((l) => '<div>' + l + '</div>').join('');
  const short = app({ note: note(html), reply: () => chat('# Desk\n' + PROSE.map((l) => '- ' + l.split(', which')[0] + '.').join('\n')) });
  await short.clean();
  unchanged(short, html);
  const tidy = app({ note: note(html), reply: () => chat('# Desk notes\n' + PROSE.map((l) => '- **' + l.replace(': ', ':** ')).join('\n')) });
  await tidy.clean();
  assert.equal(tidy.state.notes.length, 2);
});

test('the Claude API preset sends its own shape and reads its own reply', async () => {
  const preset = Endpoint.PRESETS.find((p) => p.id === 'claude');
  const saved = Endpoint.normalizeUrl(preset.base, preset.route).url;   // what clicking the preset stores
  assert.ok(saved.endsWith('/v1/messages'));
  const a = app({ note: note(PAD), ls: { 'noet.ai.url': saved, 'noet.ai.model': preset.model, 'noet.ai.route': 'direct', 'noet.ai.key': 'k' },
    reply: () => ({ status: 200, body: JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '# Clean\n' + PAD }] }) }) });
  await a.clean();
  assert.equal(a.requests[0].headers['x-api-key'], 'k');
  assert.equal(a.requests[0].headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(a.requests[0].body.temperature, undefined);
  assert.equal(a.state.notes.length, 2);
});
