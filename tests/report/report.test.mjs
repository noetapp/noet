// Report a problem: what a build sends and what it never does (source-app/noet-report.js,
// scripts/report-config.mjs, the stagers).  node --test tests/report/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { reportConfigJs } from '../../scripts/report-config.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = require(path.join(ROOT, 'source-app/noet-report.js'));

const VARS = { NOET_REPORT_ENDPOINT: 'https://intake.test/v1/reports', NOET_REPORT_PUBKEY: 'zEm62i+1XCAj+3+9QU8+0nTYtSSXBJhe59dCrljvCjI=', NOET_REPORT_HMAC: 'ab'.repeat(32) };
const configOf = (file) => { const w = {}; vm.runInNewContext(readFileSync(file, 'utf8'), { window: w }); return w.__NOET_REPORT_CONFIG; };
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NOET_REPORT_')));

test('the shipped default has no settings, so it cannot upload', () => {
  const c = configOf(path.join(ROOT, 'source-app/noet-report-config.js'));
  assert.equal(Object.keys(c).length, 0);
  assert.equal(R.settings(c), null);
});

test('settings: all four, well formed, or nothing', () => {
  const full = { endpoint: 'https://intake.test/v1/reports', publicKey: 'k', keyId: 1, signingKey: 'ab'.repeat(32) };
  assert.deepEqual(R.settings(full), full);
  for (const bad of [{ endpoint: '' }, { publicKey: '' }, { signingKey: '' }, { signingKey: 'xyz' }, { keyId: 0 }, { keyId: 256 }]) {
    assert.equal(R.settings({ ...full, ...bad }), null, JSON.stringify(bad));
  }
});

test('the reporter bundle parses as a classic script and offers createReporter', () => {
  const code = readFileSync(path.join(ROOT, 'source-app/noet-report-kit.min.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(code));
  assert.match(code, /NoetReportKit=\{createReporter:/);
});

test('report-config writes nothing unless every setting is there', () => {
  assert.ok(reportConfigJs(VARS));
  for (const k of Object.keys(VARS)) assert.equal(reportConfigJs({ ...VARS, [k]: '' }), null, k);
  assert.equal(reportConfigJs({ ...VARS, NOET_REPORT_ENDPOINT: 'http://intake.test/x' }), null);
});

function staged(vars, cmd) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-report-stage-'));
  try {
    execFileSync(cmd[0], [...cmd.slice(1), dir, ...(cmd[0] === 'bash' ? ['testbuild'] : [])], { env: { ...clean(), ...vars }, stdio: 'pipe' });
    return { config: configOf(path.join(dir, 'noet-report-config.js')), page: readFileSync(path.join(dir, 'Notes.dc.html'), 'utf8'), kit: readFileSync(path.join(dir, 'noet-report-kit.min.js')).length };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('web stage: a source build is off, an official one is on', () => {
  const stage = ['bash', path.join(ROOT, 'scripts/stage-bundle.sh')];
  const source = staged({}, stage);
  assert.equal(R.settings(source.config), null);
  assert.match(source.page, /noet-report\.js\?v=testbuild/);
  assert.ok(source.kit > 100000);
  assert.equal(R.settings(staged(VARS, stage).config).endpoint, VARS.NOET_REPORT_ENDPOINT);
});

test('desktop stage: a source build is off, an official one is on', () => {
  const stage = [process.execPath, path.join(ROOT, 'desktop/scripts/stage-web.mjs')];
  assert.equal(R.settings(staged({}, stage).config), null);
  assert.equal(R.settings(staged(VARS, stage).config).signingKey, VARS.NOET_REPORT_HMAC);
});

test('desktop stage: a leftover local settings file is used only when asked for', () => {
  const local = path.join(ROOT, 'desktop/report-config.local.js');
  assert.ok(!existsSync(local), 'a settings file is lying in the tree');
  writeFileSync(local, reportConfigJs(VARS));
  try {
    const stage = [process.execPath, path.join(ROOT, 'desktop/scripts/stage-web.mjs')];
    assert.equal(R.settings(staged({}, stage).config), null);
    assert.equal(R.settings(staged({ NOET_REPORT_LOCAL: '1' }, stage).config).endpoint, VARS.NOET_REPORT_ENDPOINT);
  } finally { rmSync(local, { force: true }); }
});

test('a recent error is its type and place, never its message', () => {
  const e = new TypeError('cannot read "my secret note"');
  assert.equal(R.errorLine(e, 'https://x.test/noet-extras.js?v=1', 12, 3), 'TypeError at noet-extras.js:12:3');
  e.stack = 'TypeError: my secret note\n    at f (https://x.test/noet-platform.js?v=2:7:9)';
  assert.equal(R.errorLine(e), 'TypeError at noet-platform.js:7:9');
  assert.equal(R.errorLine('my secret note'), 'Error');
  assert.equal(R.errorLine({ name: 'my secret note' }, 'blob:https://x.test/my secret note'), 'Error');
});

test('the copied text is what the user wrote plus version and platform', () => {
  assert.equal(R.reportText({ kind: 'bug', category: 'sync', notes: '  it stopped  ', version: '2026.12.24', build: 'source', platform: 'test' }),
    'noet bug report\nCategory: Sync\nVersion: 2026.12.24 (source)\nPlatform: test\n\nit stopped');
});
