/* noet-ai-endpoint — pure OpenAI-compatible endpoint settings and response handling.
   The defaults are frozen for existing keys: never migrate them to another provider.
   Proxy URL checks mirror the island's syntax/name guard for UX; the server also
   resolves and pins every address. No DOM, storage or network access here. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NoetAiEndpoint = api;
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const DEFAULTS = Object.freeze({
  key: '',
  url: 'https://api.z.ai/api/coding/paas/v4/chat/completions',
  model: 'glm-5.3-flash',
  route: 'proxy'
});

const PRESETS = Object.freeze([
  { id: 'zai', label: 'z.ai GLM', base: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.3-flash', route: 'proxy' },
  { id: 'ollama', label: 'Ollama Cloud', base: 'https://ollama.com/v1', model: '', route: 'proxy' },
  { id: 'openrouter', label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', model: '', route: 'direct' },
  { id: 'openai', label: 'OpenAI', base: 'https://api.openai.com/v1', model: '', route: 'proxy' },
  { id: 'claude', label: 'Claude API', base: 'https://api.anthropic.com/v1', model: 'claude-opus-5-6', route: 'direct' },
  { id: 'ollama-local', label: 'Ollama (this computer)', base: 'http://localhost:11434/v1', model: 'qwen3.8:27b', route: 'direct' },
  { id: 'lmstudio', label: 'LM Studio (this computer)', base: 'http://localhost:1234/v1', model: '', route: 'direct' },
  { id: 'custom', label: 'Custom', base: '', model: '', route: '' }
].map((p) => Object.freeze(p)));

const PRIVATE_NAMES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.arpa', '.ts.net', '.tailscale.net', '.corp', '.intranet'];

function normalizeUrl(input, route) {
  const refuse = (why) => ({ ok: false, why });
  if (typeof input !== 'string') return refuse('bad url');
  if (route !== 'proxy' && route !== 'direct') return refuse('bad route');
  const s = input.trim();
  // Check before URL's forgiving parser removes controls, converts backslashes,
  // decodes host escapes or turns Unicode hosts into punycode.
  if (!s || /[\s\x00-\x1f\x7f\\]/.test(s) || s.includes('#')) return refuse('bad url');
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(s);
  if (!authority || authority[1].includes('@')) return refuse('bad url');
  let u;
  try { u = new URL(s); } catch (e) { return refuse('bad url'); }
  if (u.username || u.password || u.hash || !u.hostname) return refuse('bad url');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  if (u.protocol !== 'https:' && !(route === 'direct' && u.protocol === 'http:' && loopback)) return refuse('https only');
  if (route === 'proxy') {
    if (new TextEncoder().encode(s).length > 2048) return refuse('bad url');
    if (u.port && u.port !== '443') return refuse('port not allowed');
    const rawHost = authority[1].replace(/:\d+$/, '').toLowerCase().replace(/\.$/, '');
    const labels = rawHost.split('.');
    if (rawHost.length > 253 || labels.length < 2 ||
        !labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels[labels.length - 1])) return refuse('ip literal');
    if (host === 'localhost' || PRIVATE_NAMES.some((suffix) => host.endsWith(suffix))) return refuse('private name');
  }
  let path = u.pathname.replace(/\/+$/, '');
  // Claude's own API has its own path; everything else is OpenAI-compatible
  if (host === 'api.anthropic.com') path = '/v1/messages';
  else if (!path.endsWith('/chat/completions')) path += '/chat/completions';
  u.pathname = path;
  return { ok: true, url: u.href };
}

function presetFor(url) {
  return PRESETS.find((p) => p.base && (p.base + '/chat/completions' === url || (p.id === 'claude' && p.base + '/messages' === url))) || PRESETS[PRESETS.length - 1];
}

function family(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ''); } catch (e) { return 'generic'; }
  if (host === 'api.z.ai' || host === 'open.bigmodel.cn') return 'zai';
  if (host === 'api.openai.com') return 'openai';
  if (host === 'ollama.com') return 'ollama';
  if (host === 'openrouter.ai') return 'openrouter';
  if (host === 'api.anthropic.com') return 'anthropic';
  return 'generic';
}

/* Thinking is switched off in each provider's own form (docs checked 2026-11-15):
   z.ai        thinking: {type:'disabled'}   (glm-5.3-flash refuses it: the retry leaves it out)
   Ollama      reasoning_effort:'none' (OpenAI-compatible endpoint; boolean-only models map it to think:false,
               models that cannot disable thinking fall back to their lowest level)
   Local Qwen on Ollama: the same (the configuration measured 2026-12-23; other local models keep thinking)
   OpenRouter  reasoning: {enabled:false}
   OpenAI      reasoning_effort:'none' (some models reject it; the caller retries with {plain:true})
   Claude      its own Messages API; no thinking field, with server-side refusal fallback
   Custom      nothing: unknown servers may reject unknown fields.
   opts.plain leaves the optional field out. */
function chatBody(url, model, messages, opts) {
  const f = family(url), plain = !!(opts && opts.plain);
  if (f === 'openai') {
    const b = { model, messages, max_completion_tokens: 16000 };
    if (!plain) b.reasoning_effort = 'none';
    return b;
  }
  if (f === 'anthropic') {
    const b = { model, messages, max_tokens: 16000 };
    if (!plain) b.fallbacks = 'default';
    return b;
  }
  const body = { model, messages, max_tokens: 16000, temperature: 0.3 };
  if (f === 'zai' && !plain) body.thinking = { type: 'disabled' };
  else if (f === 'ollama' && !plain) body.reasoning_effort = 'none';
  else if (f === 'openrouter' && !plain) body.reasoning = { enabled: false };
  else if (!plain && isLocal(url) && /:11434\//.test(url) && /qwen/i.test(model)) body.reasoning_effort = 'none';
  return body;
}

/* request headers for a direct (unsealed) call */
function headersFor(url, key) {
  if (family(url) !== 'anthropic') return key ? { Authorization: 'Bearer ' + key } : {};
  return {
    'x-api-key': key || '', 'anthropic-version': '2026-10-21',
    'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true'
  };
}

/* a model on this computer or the owner's own network: it gets much longer to answer */
function isLocal(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ''); } catch (e) { return false; }
  if (host === 'localhost' || host === '[::1]' || PRIVATE_NAMES.some((s) => host.endsWith(s))) return true;
  if (/^(127|10)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return /^[\d.]+$/.test(host);
  return !host.includes('.') && !host.startsWith('[');
}
function timeoutFor(url) { return isLocal(url) ? 600000 : 150000; }

/* true when a failed reply is the provider refusing the optional field itself */
function thinkingRefused(why) {
  return /reasoning|effort|thinking|fallback/i.test(String(why || ''));
}

function parseChat(status, text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { return { ok: false, why: 'upstream returned invalid JSON (HTTP ' + status + ')' }; }
  const error = j && j.error;
  const why = [error && error.message, typeof error === 'string' ? error : null, j && j.message, j && j.detail]
    .find((v) => typeof v === 'string' && v.trim());
  if (status < 200 || status >= 300 || error) return { ok: false, why: why || 'upstream HTTP ' + status };
  const choice = j && Array.isArray(j.choices) && j.choices[0];
  // a reply cut off part way must never replace a note
  if (j && j.stop_reason === 'max_tokens') return { ok: false, why: 'the reply was cut off before the end (too long for the model)' };
  if (j && j.stop_reason === 'refusal') return { ok: false, why: 'the model declined this note' };
  const value = choice ? choice.message && choice.message.content : j && j.content;
  let content = '';
  if (typeof value === 'string') content = value;
  else if (Array.isArray(value)) content = value
    .filter((p) => p && (p.type === 'text' || p.type === 'output_text') && typeof p.text === 'string')
    .map((p) => p.text).join('');
  else if (choice && typeof choice.text === 'string') content = choice.text;
  content = content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '');
  if (!content.trim()) return { ok: false, why: why || (choice && choice.finish_reason === 'length'
    ? 'the model spent its whole budget thinking; pick a non-reasoning model' : 'model returned no text') };
  if (choice && choice.finish_reason === 'length') return { ok: false, why: 'the reply was cut off before the end (too long for the model)' };
  return { ok: true, content };
}

/* ---- the provider's model list (Settings ▸ AI cleanup ▸ Browse models) ---- */

// A pickable id: 1–200 printable ASCII, no leading/trailing space (saveModel trims). The
// same 1–200 printable rule the island applies to a chat payload's model.
const MODEL_ID = /^[\x21-\x7e](?:[\x20-\x7e]{0,198}[\x21-\x7e])?$/;
const MODEL_CAP = 2000;
const NO_LIST = 'the provider answered with something other than a model list';

/* From a normalised chat URL (…/chat/completions) to its OpenAI-compatible sibling
   GET …/models on the same origin and prefix. The query is dropped. null if the URL is
   not a chat completions URL. The island derives the same path itself (models-url). */
function modelsUrl(chatUrl) {
  if (typeof chatUrl !== 'string') return null;
  let u;
  try { u = new URL(chatUrl); } catch (e) { return null; }
  const path = u.pathname.replace(/\/+$/, '');
  const tail = ['/chat/completions', '/messages'].find((t) => path.endsWith(t) && (t !== '/messages' || family(chatUrl) === 'anthropic'));
  if (!tail) return null;
  u.pathname = path.slice(0, -tail.length) + '/models';
  u.search = '', u.hash = '';
  return u.href;
}

/* A model-list answer → {ok:true, models:[{id, name}]} (sorted by id, de-duped, capped;
   name is '' when it only repeats the id) or {ok:false, why} in plain words. Reads the
   OpenAI / OpenRouter shape {data:[{id, name?}]} and Ollama's {models:[{model|name}]}.
   Names are plain text: the caller must render them with textContent. */
function parseModels(status, text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { j = undefined; }
  if (status === 401 || status === 403) return { ok: false, why: 'the provider rejected the API key (HTTP ' + status + ')' };
  if (status === 404) return { ok: false, why: "this provider doesn't publish a model list — type the model id" };
  const error = j && j.error;
  const why = [error && error.message, typeof error === 'string' ? error : null, j && j.message, j && j.detail]
    .find((v) => typeof v === 'string' && v.trim());
  if (status < 200 || status >= 300 || error) return { ok: false, why: why || 'upstream HTTP ' + status };
  const rows = j && typeof j === 'object' ? (Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : null) : null;
  if (!rows) return { ok: false, why: NO_LIST };
  const seen = new Set(), models = [];
  for (const r of rows) {
    let id, name = '';
    if (typeof r === 'string') id = r;
    else if (r && typeof r === 'object') {
      id = [r.id, r.model, r.name].find((v) => typeof v === 'string');
      if (typeof r.name === 'string') name = r.name;
    }
    if (typeof id !== 'string') continue;
    if (!MODEL_ID.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    name = name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200);
    models.push({ id, name: name === id ? '' : name });
  }
  if (!models.length) return { ok: false, why: 'the provider listed no usable models — type the model id' };
  models.sort((a, b) => {
    const x = a.id.toLowerCase(), y = b.id.toLowerCase();
    return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return { ok: true, models: models.slice(0, MODEL_CAP) };
}

/* ---- note html → the text the model sees. Link and image targets, code blocks, tables and
   lists survive: whatever is dropped here is lost from the cleaned note. ---- */
function decodeEntities(s) {
  const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return Object.prototype.hasOwnProperty.call(named, e.toLowerCase()) ? named[e.toLowerCase()] : m;
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}
const attr = (tag, name) => {
  const m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  return m ? decodeEntities(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]) : '';
};
const LINK_SCHEMES = [/^(https?:|mailto:|tel:|noet:|#)/i,
];
const linkOk = (href) => LINK_SCHEMES.some((r) => r.test(href));
const ATT_NS = [
  'data-noet-',
];
const attOf = (tag, what) => ATT_NS.map((p) => attr(tag, p + what)).find(Boolean) || '';
// a target that sits safely inside markdown's ( )
const mdUrl = (u) => u.trim().replace(/[\s()<>"]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
const plainText = (h) => decodeEntities(h.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

function html2text(html) {
  const kept = [];   // finished pieces, held out of the tag stripping and entity decoding
  const keep = (s) => '\x01' + (kept.push(s) - 1) + '\x01';
  let t = String(html || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  t = t.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (m, body) => {
    const code = decodeEntities(body.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p)>/gi, '\n').replace(/<[^>]+>/g, ''));
    return '\n' + keep('```\n' + code.replace(/\n+$/, '') + '\n```') + '\n';
  });
  t = t.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (m, body) => keep('`' + plainText(body) + '`'));
  t = t.replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = (attr(tag, 'alt') || 'image').replace(/[\[\]\r\n]/g, ' ').trim() || 'image';
    const id = attOf(tag, 'att'), src = attr(tag, 'src');
    if (id) return keep('![' + alt + '](attachment://' + id + ')');
    if (/^https?:\/\/(www\.)?google\.com\/s2\/favicons/i.test(src)) return '';   // our own link icons
    return /^https?:/i.test(src) ? keep('![' + alt + '](' + mdUrl(src) + ')') : '';
  });
  t = t.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (tag, body) => {
    const open = tag.slice(0, tag.indexOf('>') + 1);
    let href = attr(open, 'href');
    const att = attOf(open, 'att-link') || (/^#att-(.+)$/.exec(href) || [])[1];
    if (att) href = 'attachment://' + att;
    else if (!linkOk(href)) return body;
    const images = body.match(/\x01\d+\x01/g) || [];
    const text = plainText(body.replace(/\x01\d+\x01/g, (p) => {
      const piece = kept[Number(p.slice(1, -1))];
      return piece.startsWith('`') ? piece : '';
    })).replace(/\[/g, '(').replace(/\]/g, ')');
    return images.join(' ') + keep('[' + (text || href) + '](' + mdUrl(href) + ')');
  });
  t = t.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (m, body) => {
    const rows = (body.match(/<tr\b[\s\S]*?<\/tr>/gi) || []).map((tr) =>
      (tr.match(/<t[dh]\b[^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) =>
        c.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim()));
    const lines = rows.filter((r) => r.length).map((r) => '| ' + r.join(' | ') + ' |');
    if (lines.length) lines.splice(1, 0, '|' + rows.find((r) => r.length).map(() => ' --- |').join(''));
    return '\n' + lines.join('\n') + '\n';
  });
  t = t.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (m, body) => '\n' +
    body.replace(/<br\s*\/?>|<\/(div|p|li)>/gi, '\n').replace(/<[^>]+>/g, '').split('\n').filter((l) => l.trim()).map((l) => '> ' + l.trim()).join('\n') + '\n');
  t = t.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (m, body) => { let n = 0; return '\n' + body.replace(/<li\b[^>]*>/gi, () => (++n) + '. ') + '\n'; })
    .replace(/<li\b[^>]*\bdata-check="([01])"[^>]*>(\s*<br\s*\/?>)?/gi, (m, done) => (done === '1' ? '- [x] ' : '- [ ] '))
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<h([1-6])\b[^>]*>/gi, (m, n) => '\x02' + '#'.repeat(Number(n)) + ' ')
    .replace(/<(div|p|ul)\b[^>]*>/gi, '\x02')
    .replace(/<br\s*\/?>(\s*<\/(div|p|li)>)?/gi, '\n')
    .replace(/<\/(div|p|h[1-6]|li|tr|ul)>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '');
  t = decodeEntities(t).replace(/\n?\x02/g, '\n').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  for (let i = 0; i < 3 && t.includes('\x01'); i++) t = t.replace(/\x01(\d+)\x01/g, (m, n) => kept[Number(n)]);
  return t;
}

/* ---- the check a cleaned note has to pass before it may replace the original ---- */

// whole notes only: past this the reply would not fit the model's answer
const MAX_NOTE_CHARS = 60000;

function facts(text) {
  const urls = new Set();
  let rest = String(text || '').replace(/(?:https?:\/\/|mailto:|tel:)[^\s)\]<>"'`|]+/gi, (u) => {
    urls.add(u.replace(/[.,;:!?*_]+$/, '').replace(/\/$/, ''));
    return ' ';
  }).replace(/(?:attachment|favicon):\/\/[^\s)]+/g, ' ');
  const numbers = new Set((rest.replace(/^\s*\d+[.)]\s/gm, ' ').match(/\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) || [])
    .map((n) => n.replace(/,/g, '')));
  // the output side also counts list markers: "1 …" may come back as item "1."
  const all = new Set((rest.match(/\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) || []).map((n) => n.replace(/,/g, '')));
  return { urls, numbers, all };
}
const attIds = (text) => Array.from(String(text || '').matchAll(/attachment:\/\/([^\s)"'\]]*)/g), (m) => m[1]);

// below this share of the original's words, the reply is a summary or a different note
const MIN_WORDS_KEPT = 0.7;
const words = (text) => String(text || '').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\]\([^)]*\)/g, ' ')
  .replace(/(?:https?:\/\/|mailto:|tel:)\S+/gi, ' ').toLowerCase().match(/\p{L}{2,}/gu) || [];
/* how much of the input's wording is still there, counting repeats */
function wordsKept(input, output) {
  const have = new Map();
  for (const w of words(output)) have.set(w, (have.get(w) || 0) + 1);
  const all = words(input);
  if (all.length < 8) return 1;
  let kept = 0;
  for (const w of all) if (have.get(w) > 0) { have.set(w, have.get(w) - 1); kept++; }
  return kept / all.length;
}

/* input: the text sent to the model; output: the cleaned markdown; known: the note's attachment ids.
   → { unknown: ids the note does not have, missing: links, numbers and images that disappeared } */
function checkCleanup(input, output, known) {
  const ids = new Set([...(known || []), ...attIds(input)]);
  const unknown = [...new Set(attIds(output).filter((id) => !ids.has(id)))];
  const before = facts(input), after = facts(output), kept = new Set(attIds(output));
  const missing = [...before.urls].filter((u) => !after.urls.has(u))
    .concat([...before.numbers].filter((n) => !after.all.has(n)));
  const gone = [...new Set(attIds(input))].filter((id) => !kept.has(id)).length;
  if (gone) missing.push(gone + (gone === 1 ? ' image or file' : ' images or files'));
  const share = wordsKept(input, output);
  if (share < MIN_WORDS_KEPT) missing.push(Math.round((1 - share) * 100) + '% of its words');
  return { unknown, missing };
}

return { headersFor, isLocal, timeoutFor, html2text, checkCleanup, MAX_NOTE_CHARS, DEFAULTS, PRESETS, normalizeUrl, presetFor, family, chatBody, thinkingRefused, parseChat, modelsUrl, parseModels };
});
