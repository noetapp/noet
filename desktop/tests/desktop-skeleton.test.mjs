// The desktop bundle and the platform kind.  node --test desktop/tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f) => readFileSync(path.join(ROOT, 'source-app', f), 'utf8');

function stage(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'noet-desktop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [path.join(ROOT, 'desktop/scripts/stage-web.mjs'), dir]);
  return { dir, read: (f) => readFileSync(path.join(dir, f), 'utf8') };
}

test('the desktop bundle has the app and no service worker', (t) => {
  const { dir } = stage(t);
  for (const f of ['Notes.dc.html', 'support.js', 'noet-desktop.js', 'noet-platform.js', 'noet-restore.js', 'noet-devsync.js', 'pop.html']) {
    assert.ok(existsSync(path.join(dir, f)), f);
  }
  assert.equal(existsSync(path.join(dir, 'sw.js')), false);
});

test('pages carry a policy that blocks inline scripts but allows their own', (t) => {
  const { read } = stage(t);
  const scriptSrc = (html) => /Content-Security-Policy" content="[^"]*?(script-src [^;"]*)/.exec(html)[1];
  const app = scriptSrc(read('Notes.dc.html'));
  assert.equal(app, "script-src 'self' 'unsafe-eval'");
  const pop = read('pop.html');
  const inline = /<script>([\s\S]*?)<\/script>/.exec(pop)[1];
  const hash = createHash('sha256').update(inline).digest('base64');
  assert.ok(scriptSrc(pop).includes(`'sha256-${hash}'`), 'pop.html inline script is allowed');
  assert.ok(!scriptSrc(pop).includes('unsafe-inline'));
  // the template support.js reads back is untouched apart from the added line
  assert.equal(read('Notes.dc.html').replace(/\n<meta http-equiv="Content-Security-Policy"[^>]*>/, ''), src('Notes.dc.html'));
});

test('the page may reach a sync server over https or on this computer, and no plain http elsewhere', (t) => {
  const { read } = stage(t);
  for (const page of ['Notes.dc.html', 'pop.html']) {
    const connect = /Content-Security-Policy" content="[^"]*?connect-src ([^;"]*)/.exec(read(page))[1].split(' ');
    assert.deepEqual(connect, ["'self'", 'ipc:', 'http://ipc.localhost', 'blob:', 'data:', 'https:', 'http://localhost:*', 'http://127.0.0.1:*'], page);
  }
});

// noet-desktop.js then noet-platform.js, as the page loads them
function boot(tauri) {
  const calls = [];
  const window = { addEventListener() {}, open: (u) => { calls.push(['window.open', u]); return 'opened'; } };
  if (tauri) window.__TAURI_INTERNALS__ = { invoke: (cmd, args) => { calls.push([cmd, args && args.url]); return Promise.resolve(); } };
  const ctx = { window, document: { addEventListener() {}, visibilityState: 'visible' }, console, setTimeout: (f, ms) => (ms < 1000 ? setTimeout(f, ms) : 0), clearTimeout() {}, navigator: {}, performance };
  vm.createContext(ctx);
  vm.runInContext(src('noet-desktop.js'), ctx);
  vm.runInContext(src('noet-platform.js'), ctx);
  return { P: window.__noetPlatform, window, calls };
}

test('desktop is its own kind, not the phone', () => {
  const { P } = boot(true);
  assert.equal(P.kind, 'desktop');
  assert.equal(P.desktop, true);
  assert.equal(P.native, false);
  assert.equal(P.store.native, false);
  assert.equal(P.caps.swOffline, false);
});

test('a plain browser is still the web, and window.open is left alone', () => {
  const { P, window, calls } = boot(false);
  assert.equal(P.kind, 'web');
  assert.equal(P.desktop, false);
  assert.equal(P.caps.swOffline, true);
  assert.equal(window.__noetDesktop, undefined);
  assert.equal(window.open('https://example.org/'), 'opened');
  assert.deepEqual(calls, [['window.open', 'https://example.org/']]);
});

test('on the desktop, web links go to the system browser and app pages do not', () => {
  const { window, calls } = boot(true);
  assert.equal(window.open('https://example.org/'), null);
  assert.equal(window.open('./pop.html#n1'), 'opened');
  assert.deepEqual(calls, [['open_external', 'https://example.org/'], ['window.open', './pop.html#n1']]);
});

test('quitting commits the editor and flushes the store before the app exits', async () => {
  const { window, calls } = boot(true);
  const done = [];
  window.__noetApp = {
    state: { saveState: 'saving' },
    flushEditor() { done.push('editor'); setTimeout(() => { this.state.saveState = 'saved'; done.push('committed'); }, 40); }
  };
  window.__noetPlatform.store = { flush: async () => { done.push('flush'); } };
  await window.__noetDesktop.saveAndQuit();
  assert.deepEqual(done, ['editor', 'committed', 'flush']);
  assert.deepEqual(calls, [['quit_ready', undefined]]);
});
