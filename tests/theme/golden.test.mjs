// Legacy token values are frozen. golden-legacy.json was captured from Component.vars()
// in Notes.dc.html BEFORE the palette moved into noet-theme.js (5 flavours x 9 accents x
// 21 keys), and is a written-out fixture: nothing here is derived from the module under
// test. noet-extras.js and noet-compact.css read these names, so a changed value is a
// visible regression in the shipped app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../../source-app/noet-theme.js');
const golden = JSON.parse(fs.readFileSync(new URL('./golden-legacy.json', import.meta.url), 'utf8'));

const FLAVORS = ['latte', 'frappe', 'macchiato', 'mocha', 'arctic'];
const ACCENTS = ['mauve', 'blue', 'teal', 'green', 'yellow', 'peach', 'red', 'pink', 'ember'];
const KEYS = ['bg', 'rail', 'panel', 'editorbg', 'text', 'dim', 'faint', 'border', 'input', 'code', 'surface0',
  'sel', 'selbg', 'hover', 'pop', 'pill', 'pillbd', 'accent', 'onaccent', 'railtext', 'railborder'];

test('fixture is the whole snapshot (5 flavours x 9 accents x 21 keys)', () => {
  assert.deepEqual(Object.keys(golden), FLAVORS);
  let n = 0;
  for (const f of FLAVORS) {
    assert.deepEqual(Object.keys(golden[f]), ACCENTS, f);
    for (const a of ACCENTS) { assert.deepEqual(Object.keys(golden[f][a]), KEYS, f + '/' + a); n += KEYS.length; }
  }
  assert.equal(n, 945);
  // spot values typed by hand, so a regenerated fixture cannot quietly move them
  assert.equal(golden.mocha.mauve.accent, '#cba6f7');
  assert.equal(golden.mocha.mauve.sel, 'rgba(203,166,247,0.16)');
  assert.equal(golden.latte.blue.onaccent, '#ffffff');
  assert.equal(golden.arctic.blue.railtext, '#cbd5e1');
  assert.equal(golden.arctic.blue.railborder, '#3c4450');
});

let compared = 0;
for (const f of FLAVORS) {
  test('legacy tokens unchanged: ' + f, () => {
    for (const a of ACCENTS) {
      const got = T.roles(f, a);
      for (const k of KEYS) {
        assert.equal(got[k], golden[f][a][k], f + '/' + a + ': legacy key "' + k + '" changed');
        compared++;
      }
    }
  });
}

test('every golden value was compared', () => { assert.equal(compared, 945); });

test('an unknown accent key still resolves (never undefined)', () => {
  for (const f of FLAVORS) {
    const r = T.roles(f, 'no-such-accent');
    assert.match(r.accent, /^#[0-9a-f]{6}$/i, f);
  }
  // the old fallback (p[accent] || p.mauve) for the four Catppuccin flavours
  assert.equal(T.roles('mocha', undefined).accent, '#cba6f7');
  assert.equal(T.roles('latte', 'nope').accent, '#8839ef');
  // an unknown flavour falls back to Mocha, as pal() always did
  assert.equal(T.roles('no-such-flavour', 'mauve').bg, '#181825');
});
