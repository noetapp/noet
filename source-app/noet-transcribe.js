/* noet-transcribe — transcripts for attached audio and video.
   A transcript is an ordinary text attachment on the recording's note (id `tr-<recording id>-xxxxxx`),
   so it syncs, backs up, exports and is searched like any file. Recordings are only read.
   Two engines: Apple's on this device (Mac app, iPhone; nothing is sent), or an OpenAI-compatible
   /audio/transcriptions address the user set (or their own OpenAI cleanup key). Audio goes to a
   server only after the user agreed to that server. window.NoetTranscribe in the app,
   module.exports in node. `start(host)` supplies everything the app owns. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(root, require('./noet-ai-endpoint.js'));
  else root.NoetTranscribe = factory(root, root.NoetAiEndpoint);
})(typeof self !== 'undefined' ? self : globalThis, function (root, endpoints) {
  'use strict';

  const MB = 1024 * 1024;
  const SEND_LIMIT = 25 * MB;            // OpenAI's limit for one file
  const SENDABLE = /\.(flac|mp3|mp4|mpeg|mpga|m4a|ogg|wav|webm)$/i;
  const RECORDING = /\.(m4a|mp3|wav|aac|flac|ogg|oga|opus|aiff?|caf|mp4|m4v|mov|webm|mpeg|mpga|3gp)$/i;
  const RATE = 16000, PART_SECONDS = 600, CUT_SEARCH = 30;
  const MAX_MINUTES = [60, 20];          // [computer, phone], when the sound is taken out here
  /* the provider preset the cleanup settings offer: one place knows its address */
  const OPENAI = endpoints.PRESETS.find((p) => p.id === 'openai').base + '/audio/transcriptions';
  const MODEL = 'gpt-transcribe';
  const CLIP = 'clipboard';
  const FATAL = /^(setup|work|key|unreachable|denied|store)$/;

  class TrError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
  }

  /* ---------------- which files, which have one (pure) ---------------- */

  const isTranscript = (a) => !!a && /^tr-.+-[a-z0-9]{6}$/.test(String(a.id));
  const isRecording = (a) => !!a && !isTranscript(a) && (/^(audio|video)\//i.test(a.type || '') || RECORDING.test(a.name || ''));
  const prefix = (mediaId) => 'tr-' + String(mediaId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 50) + '-';
  const transcriptId = (mediaId, random) => prefix(mediaId) + ((random || Math.random().toString(36).slice(2)) + '000000').slice(0, 6);
  /* any note in the library counts: the archived original of a cleaned note does not get a second one */
  const hasTranscript = (notes, mediaId) => {
    const p = prefix(mediaId);
    return (notes || []).some((n) => (n.attachments || []).some((a) => isTranscript(a) && a.id.length === p.length + 6 && a.id.startsWith(p)));
  };
  /* every recording with no transcript, once each, on a live note before an archived one */
  const missing = (notes) => {
    const seen = new Set(), out = [];
    const ordered = (notes || []).filter((n) => !n.archived).concat((notes || []).filter((n) => n.archived));
    for (const note of ordered) {
      if (note.id === CLIP) continue;
      for (const att of note.attachments || []) {
        if (!isRecording(att) || seen.has(att.id)) continue;
        seen.add(att.id);
        if (!hasTranscript(notes, att.id)) out.push({ note, att });
      }
    }
    return out;
  };

  /* what the user typed → the address a file is posted to, or null */
  const endpointUrl = (input) => {
    const s = String(input || '').trim();
    if (!s || /[\s\\#]/.test(s)) return null;
    let u;
    try { u = new URL(s); } catch (e) { return null; }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.username || u.password || !(u.protocol === 'https:' || (u.protocol === 'http:' && loopback))) return null;
    let path = u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
    if (!path.endsWith('/audio/transcriptions')) path = (path || '/v1') + '/audio/transcriptions';
    return u.origin + path + u.search;
  };
  const originOf = (url) => { try { return new URL(url).origin; } catch (e) { return ''; } };
  const hostOf = (url) => { try { return new URL(url).host; } catch (e) { return String(url); } };

  /* ---------------- sound: cut into parts that fit (pure) ---------------- */

  /* sample offsets where the parts begin: every ~10 minutes, at the quietest fifth of a second
     in the 30 seconds before the mark */
  const cuts = (samples, rate) => {
    const part = PART_SECONDS * rate, search = CUT_SEARCH * rate, win = Math.max(1, Math.round(rate / 5));
    const out = [0];
    while (samples.length - out[out.length - 1] > part) {
      const end = out[out.length - 1] + part;
      let best = end, quietest = Infinity;
      for (let at = end - search; at + win <= end; at += win) {
        let sum = 0;
        for (let i = at; i < at + win; i++) sum += samples[i] * samples[i];
        if (sum < quietest) { quietest = sum; best = at + (win >> 1); }
      }
      out.push(best);
    }
    return out;
  };

  const wav = (samples, rate) => {
    const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const tag = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
    tag(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    tag(36, 'data'); view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const v = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return view.buffer;
  };

  const clock = (seconds) => {
    const s = Math.floor(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s % 60).padStart(2, '0');
  };

  /* WebKit refuses a QuickTime file until its type tag says mp4. Changes the copy in memory only. */
  const asMp4 = (buffer) => {
    const b = new Uint8Array(buffer.slice(0));
    if (b.length < 12 || String.fromCharCode(...b.subarray(4, 12)) !== 'ftypqt  ') return null;
    b.set([0x6d, 0x70, 0x34, 0x32], 8);
    return b.buffer;
  };

  /* ---------------- the app side ---------------- */

  let host = null;
  const busy = new Map();                 // recording id → the run already making its transcript
  const start = (h) => { host = h; };

  const get = (k) => { try { return root.localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const put = (k, v) => { try { if (v) root.localStorage.setItem(k, v); else root.localStorage.removeItem(k); } catch (e) {} };

  const settings = {
    auto: () => get('noet.tr.auto') !== '0',
    setAuto: (on) => put('noet.tr.auto', on ? '' : '0'),
    url: () => get('noet.tr.url'),
    setUrl: (v) => put('noet.tr.url', v),
    model: () => get('noet.tr.model'),
    setModel: (v) => put('noet.tr.model', v),
    /* web and iPhone keep the key here with the one server it was entered for */
    key: (url) => (get('noet.tr.keyorigin') === originOf(url) ? get('noet.tr.key') : ''),
    setKey: (v, url) => { put('noet.tr.key', v); put('noet.tr.keyorigin', v ? originOf(url) : ''); }
  };

  /* → { kind: 'device' } | { kind: 'endpoint', url, model } | { kind: 'work' | 'none' | 'badurl' } */
  const engine = async () => {
    const typed = settings.url();
    if (typed) {
      if (host.workCopy()) return { kind: 'work' };
      const url = endpointUrl(typed);
      if (!url) return { kind: 'badurl' };
      return { kind: 'endpoint', url, model: settings.model() || (originOf(url) === originOf(OPENAI) ? MODEL : 'whisper-1') };
    }
    if (await host.deviceAvailable()) return { kind: 'device' };
    if (host.workCopy()) return { kind: 'work' };
    const c = host.cleanup();             // no setup when cleanup already uses OpenAI
    if (c.engine === 'api' && originOf(c.url) === originOf(OPENAI) && c.key) return { kind: 'endpoint', url: OPENAI, model: settings.model() || MODEL };
    return { kind: 'none' };
  };

  /* the web asks here, once per server; the desktop app asks in its own system dialog (ai.rs) */
  const agree = (url) => {
    if (host.desktop()) return true;
    const origin = originOf(url);
    const list = get('noet.tr.ok').split(' ').filter(Boolean);
    if (list.includes(origin)) return true;
    if (!host.confirm('Send recordings to ' + hostOf(url) + ' to make transcripts?')) return false;
    put('noet.tr.ok', list.concat(origin).join(' '));
    return true;
  };

  const minutes = () => MAX_MINUTES[host.phone() ? 1 : 0];
  const tooLong = (att, seconds) => new TrError('long', att.name + ' is ' + Math.ceil(seconds / 60) + ' minutes; the limit is ' + MAX_MINUTES[0] + ' on a computer and ' + MAX_MINUTES[1] + ' on the phone.');
  const unreadable = (att) => new TrError('unreadable', 'This app can\u2019t read the sound in ' + att.name + '. Convert it to mp4 or m4a and attach that.');
  const denied = (url) => new TrError('denied', 'Recordings were not sent: sending to ' + hostOf(url) + ' was not allowed.');

  /* the recording as what gets posted: the file itself when the service takes it, else WAV parts */
  const partsFor = async (att, file) => {
    if (file.size <= SEND_LIMIT && SENDABLE.test(att.name)) return [{ blob: file, name: att.name, at: 0 }];
    const known = await host.duration(file, att);        // before decoding: an hour of stereo is ~460 MB
    if (known > minutes() * 60) throw tooLong(att, known);
    let pcm;
    try {
      const bytes = await file.arrayBuffer();
      const patched = asMp4(bytes);
      pcm = await host.decode(bytes, RATE).catch((e) => { if (!patched) throw e; return host.decode(patched, RATE); });
    } catch (e) { throw unreadable(att); }
    if (pcm.length > minutes() * 60 * RATE) throw tooLong(att, pcm.length / RATE);
    const at = cuts(pcm, RATE);
    return at.map((from, i) => ({ blob: new root.Blob([wav(pcm.subarray(from, at[i + 1] === undefined ? pcm.length : at[i + 1]), RATE)], { type: 'audio/wav' }), name: 'part-' + (i + 1) + '.wav', at: from / RATE }));
  };

  const keyFor = (url) => {
    if (host.desktop()) return '';        // Rust attaches the keychain's, by origin
    const own = settings.key(url);
    if (own) return own;
    const c = host.cleanup();
    return originOf(c.url) === originOf(url) ? c.key : '';
  };

  const post = async (to, part) => {
    let r;
    try { r = await host.post(to.url, to.model, part, keyFor(to.url)); }
    catch (e) {
      if (/not allowed/.test(String((e && e.message) || e))) throw denied(to.url);
      throw new TrError('unreachable', 'Couldn\u2019t reach ' + hostOf(to.url) + '. The recording is unchanged; try again later.');
    }
    if (r.status === 401 || r.status === 403) throw new TrError('key', 'The transcription service refused the key. Check it in Settings, AI cleanup.');
    let j = null;
    try { j = JSON.parse(r.body); } catch (e) {}
    /* only a reply that carries `text` counts: anything else must not be saved as "no speech" */
    if (r.status < 200 || r.status >= 300 || !j || typeof j.text !== 'string') {
      const said = j && j.error && (j.error.message || j.error);
      throw new TrError('service', 'The transcription service at ' + hostOf(to.url) + ' answered HTTP ' + r.status + (typeof said === 'string' ? ': ' + said.slice(0, 160) : ' without a transcript') + '.');
    }
    return j.text.trim();
  };

  /* the words of one recording ('' = no speech) */
  const words = async (note, att) => {
    const to = await engine();
    if (to.kind === 'work') throw new TrError('work', 'Transcripts aren\u2019t available in this copy.');
    if (to.kind === 'none') throw new TrError('setup', 'no transcription service is set up');
    if (to.kind === 'badurl') throw new TrError('setup', 'the transcription address must start with https:// (http:// only for this computer)');
    const gone = () => new TrError('absent', att.name + ' hasn\u2019t finished downloading to this device.');
    if (to.kind === 'device') {
      const r = await host.deviceTranscribe(att, note);
      if (!r) throw gone();
      if (r.kind === 'text') return String(r.text || '').trim();
      if (r.kind === 'silent') return '';
      if (r.kind === 'unreadable') throw unreadable(att);
      throw new TrError('service', 'This device couldn\u2019t transcribe ' + att.name + (r.note ? ' (' + r.note + ')' : '') + '. A transcription service can be set in Settings, AI cleanup.');
    }
    if (!agree(to.url)) throw denied(to.url);
    const file = await host.bytes(att, note);
    if (!file) throw gone();
    const parts = await partsFor(att, file);
    const said = [];
    for (const p of parts) {
      const text = await post(to, p);
      if (text) said.push(parts.length > 1 ? '[' + clock(p.at) + ']\n' + text : text);
    }
    return said.join('\n\n');
  };

  /* make and save one transcript → 'made' | 'silent' | 'had' */
  const one = (note, att) => {
    if (busy.has(att.id)) return busy.get(att.id);
    const job = (async () => {
      if (hasTranscript(host.notes(), att.id)) return 'had';
      const text = await words(note, att);
      if (hasTranscript(host.notes(), att.id)) return 'had';   // one arrived by sync meanwhile
      const body = 'Transcript of ' + att.name + '\n\n' + (text || 'No speech found in ' + att.name + '.') + '\n';
      const file = new root.File([body], att.name + ' transcript.txt', { type: 'text/plain' });
      if (!(await host.save(note.id, file, transcriptId(att.id)))) throw new TrError('store', 'The transcript of ' + att.name + ' could not be saved.');
      return text ? 'made' : 'silent';
    })().finally(() => busy.delete(att.id));
    busy.set(att.id, job);
    return job;
  };

  /* items as from missing(). A failure that would repeat for every file ends the run. */
  const run = async (items, opts) => {
    const o = opts || {}, out = { made: 0, silent: [], failed: [], left: 0, stopped: false };
    for (let i = 0; i < items.length; i++) {
      if (o.stopped && o.stopped()) { out.stopped = true; out.left = items.length - i; break; }
      const { note, att } = items[i];
      if (o.stage) o.stage('Transcribing ' + att.name + (items.length > 1 ? ' (' + (i + 1) + ' of ' + items.length + ')' : '') + '\u2026');
      try {
        const did = await one(note, att);
        if (did !== 'had') out.made++;
        if (did === 'silent') out.silent.push(att.name);
      } catch (e) {
        const kind = (e && e.kind) || 'service';
        out.failed.push({ name: att.name, kind, message: (e && e.message) || String(e) });
        if (FATAL.test(kind)) { out.left = items.length - i; break; }
      }
    }
    return out;
  };

  /* what happened, in one line for a notice. '' when there was nothing to say */
  const summary = (r) => {
    const n = (k) => k + (k === 1 ? ' recording has' : ' recordings have');
    const said = [];
    if (r.made) said.push(r.made === 1 ? 'Transcript added.' : r.made + ' transcripts added.');
    for (const name of r.silent) said.push('No speech found in ' + name + '.');
    const setup = r.failed.find((f) => f.kind === 'setup');
    if (setup) said.push(n(Math.max(r.left, r.failed.length)) + ' no transcript: ' + setup.message + '.');
    else {
      for (const f of r.failed.slice(0, 3)) said.push(f.message);
      const rest = Math.max(0, r.failed.length - 3) + Math.max(0, r.left - 1);
      if (rest && !r.stopped) said.push(n(rest) + ' no transcript yet.');
    }
    if (r.stopped) said.push('Stopped; ' + n(r.left) + ' no transcript yet.');
    return said.join(' ');
  };

  return {
    start, settings, engine, run, summary, one, missing, isRecording, isTranscript, hasTranscript, transcriptId,
    endpointUrl, hostOf, cuts, wav, clock, asMp4, TrError, SEND_LIMIT, RATE, MODEL, OPENAI
  };
});
