// Contrast floors (Option D plan §3.6) for every flavour x offered accent.
// Flavours, accents, modes and floors are hard-coded here, not read from the module.
// The ratio maths is this file's own (WCAG 2.x), so a broken helper in noet-theme.js
// cannot make its own tokens pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../../source-app/noet-theme.js');

const NINE = ['mauve', 'blue', 'teal', 'green', 'yellow', 'peach', 'red', 'pink', 'ember'];
const OFFERED = {
  latte: NINE, frappe: NINE, macchiato: NINE, mocha: NINE, arctic: NINE,
  honey: ['yellow', 'red', 'green', 'blue']
};
const MODE = { latte: 'light', frappe: 'dark', macchiato: 'dark', mocha: 'dark', arctic: 'light', honey: 'light' };

/* Legacy `dim` is a frozen value (golden.test.mjs) and is below 4.5 on these light
   surfaces today. Recorded, not excused: it may not get worse, and new markup uses
   text-2 (which clears 4.5) for secondary text on them. */
const KNOWN_LEGACY = {
  'latte: dim on sheet ≥ 4.5': 4.36,
  'latte: dim on index ≥ 4.5': 4.05,
  'arctic: dim on index ≥ 4.5': 4.17
};

function parse(c) {
  const s = String(c).trim();
  if (s[0] === '#') {
    const h = s.slice(1), v = h.length === 3 ? h.split('').map(x => x + x).join('') : h;
    assert.match(v, /^[0-9a-fA-F]{6}$/, 'bad hex ' + c);
    return [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16)).concat(1);
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  assert.ok(m, 'not a colour: ' + c);
  const n = m[1].split(',').map(Number);
  assert.ok(n.length >= 3 && n.every(x => Number.isFinite(x)), 'bad colour ' + c);
  return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
}
function over(fg, bg) { // composite fg over an opaque bg
  const f = parse(fg), b = parse(bg);
  assert.equal(b[3], 1, 'background must be opaque: ' + bg);
  return [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3]));
}
function lum(c) {
  const v = c.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}
function ratio(fg, bg) {
  const a = lum(over(fg, bg)), b = lum(parse(bg).slice(0, 3));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('ratio maths: black on white is 21, equal colours are 1', () => {
  assert.equal(Math.round(ratio('#000000', '#ffffff') * 100) / 100, 21);
  assert.equal(ratio('#777777', '#777777'), 1);
  assert.equal(Math.round(ratio('#767676', '#ffffff') * 100) / 100, 4.54);
  // a translucent colour is judged as it lands on the surface
  assert.equal(Math.round(ratio('rgba(0,0,0,0.5)', '#ffffff') * 100) / 100, 3.98);
});

let pairs = 0, combos = 0, known = 0;
for (const flavor of Object.keys(OFFERED)) {
  for (const accent of OFFERED[flavor]) {
    test('contrast floors: ' + flavor + ' / ' + accent, () => {
      combos++;
      const r = T.roles(flavor, accent);
      const dark = MODE[flavor] === 'dark';
      const sheet = r['sheet-bg'], index = r['index-bg'], rail = r['rail-bg'];
      const softOnSheet = 'rgb(' + over(r['accent-soft'], sheet).map(Math.round).join(',') + ')';
      const fails = [];
      const check = (what, fg, bg, floor) => {
        assert.ok(fg !== undefined && bg !== undefined, flavor + '/' + accent + ': missing token for ' + what);
        const name = flavor + ': ' + what + ' ≥ ' + floor, got = ratio(fg, bg);
        pairs++;
        if (Object.prototype.hasOwnProperty.call(KNOWN_LEGACY, name)) {
          known++;
          if (got < KNOWN_LEGACY[name]) fails.push(name + ' — known legacy value got WORSE: ' + got.toFixed(2));
          return;
        }
        if (got < floor) fails.push(name + ' (accent ' + accent + ': ' + fg + ' on ' + bg + ' = ' + got.toFixed(2) + ')');
      };

      // body and label text
      for (const t of ['text', 'text-2', 'dim', 'mute']) {
        check(t + ' on sheet', r[t], sheet, 4.5);
        check(t + ' on index', r[t], index, 4.5);
      }
      for (const t of ['rail-text', 'rail-dim', 'rail-mute']) check(t + ' on rail', r[t], rail, 4.5);
      // accent-coloured text
      check('accent-ink on sheet', r['accent-ink'], sheet, 4.5);
      check('accent-ink on index', r['accent-ink'], index, 4.5);
      check('accent-ink on raised', r['accent-ink'], r.raised, 4.5);
      check('accent-ink on accent-soft', r['accent-ink'], softOnSheet, 4.5);
      // filled controls
      check('primary-fg on primary-bg', r['primary-fg'], r['primary-bg'], 4.5);
      check('bubble-fg on bubble-bg', r['bubble-fg'], r['bubble-bg'], 4.5);
      // the selection bubble (phase 4): an on button's glyph on its fill as it lands on the
      // bubble, and a hovered button's glyph (both are text)
      check('bubble-on-fg on bubble-on-bg', r['bubble-on-fg'], 'rgb(' + over(r['bubble-on-bg'], r['bubble-bg']).map(Math.round).join(',') + ')', 4.5);
      check('bubble-fg on bubble-hover', r['bubble-fg'], 'rgb(' + over(r['bubble-hover'], r['bubble-bg']).map(Math.round).join(',') + ')', 4.5);
      check('on-accent on accent', r['on-accent'], r.accent, 4.5);
      // accent as a fill or marker against its surface. Dark: the accent itself. Light:
      // markers on paper are accent-deep, and the raw accent sits on the ink primary tile.
      if (dark) {
        check('accent marker on sheet', r.accent, sheet, 3);
        check('accent marker on index', r.accent, index, 3);
        check('accent marker on rail', r.accent, rail, 3);
      } else {
        check('accent-deep marker on sheet', r['accent-deep'], sheet, 3);
        check('accent-deep marker on index', r['accent-deep'], index, 3);
        check('primary-icon on primary-bg', r['primary-icon'], r['primary-bg'], 3);
      }
      // status
      check('ok dot on sheet', r.ok, sheet, 3);
      check('ok dot on index', r.ok, index, 3);
      check('ok dot on rail', r.ok, rail, 3);
      check('ok-ink on sheet', r['ok-ink'], sheet, 4.5);
      // folder dots
      for (let i = 1; i <= 8; i++) {
        check('dot-' + i + ' on rail', r['dot-' + i], rail, 3);
        check('dot-' + i + ' on index', r['dot-' + i], index, 3);
      }
      // rail furniture (Option D phase 1): the sidebar, the icon rail and the ledger card.
      // Every one is judged on the RAIL, so Letterpress's dark rail is covered too.
      const flat = (c, bg) => 'rgb(' + over(c, bg).map(Math.round).join(',') + ')';
      const card = flat(r['rail-card'], rail), selRow = flat(r['rail-sel-bg'], rail), tile = flat(r['tile-bg'], rail);
      check('rail-row on rail', r['rail-row'], rail, 4.5);
      check('rail-text on selected rail row', r['rail-text'], selRow, 4.5);
      check('rail-badge on selected rail row', r['rail-badge'], selRow, 4.5);
      check('rail-icon on rail', r['rail-icon'], rail, 3);
      check('rail-mark on rail', r['rail-mark'], rail, 3);
      check('rail-primary-fg on rail-primary-bg', r['rail-primary-fg'], r['rail-primary-bg'], 4.5);
      check('rail-primary-icon on rail-primary-bg', r['rail-primary-icon'], r['rail-primary-bg'], 3);
      check('rail-primary-bg on rail', r['rail-primary-bg'], rail, 3);
      check('tile-fg on tile', r['tile-fg'], tile, 3);
      check('rail-text on ledger card', r['rail-text'], card, 4.5);
      check('rail-mute on ledger card', r['rail-mute'], card, 4.5);
      check('rail-mute on search field', r['rail-mute'], flat(r['rail-field'], rail), 4.5);
      check('rail-ok-ink on ledger card', r['rail-ok-ink'], card, 4.5);
      check('rail-warn-ink on ledger card', r['rail-warn-ink'], card, 4.5);
      check('rail-err-ink on ledger card', r['rail-err-ink'], card, 4.5);
      check('rail-ok dot on ledger card', r['rail-ok'], card, 3);
      // note index rows (Option D phase 2): a row's text on the index, on a hovered row and on
      // the selected row (sel-bg as it lands on the index)
      const rowSel = flat(r['sel-bg'], index), rowHover = flat(r['fill-1'], index);
      check('text-3 on index', r['text-3'], index, 4.5);
      check('text-3 on sheet', r['text-3'], sheet, 4.5);
      check('text-3 on selected index row', r['text-3'], rowSel, 4.5);
      check('text-3 on hovered index row', r['text-3'], rowHover, 4.5);
      check('sel-mute on selected index row', r['sel-mute'], rowSel, 4.5);
      check('sel-mute on hovered index row', r['sel-mute'], rowHover, 4.5);
      check('sel-title on selected index row', r['sel-title'], rowSel, 4.5);
      check('accent-deep bar on selected index row', r['accent-deep'], rowSel, 3);
      // the stage (Option D phase 3): tab titles sit on the DESK (not the sheet), the sheet's
      // quiet text and icons, the Attach chip, the zoom control, the gutter's state words, the
      // menus and popovers on their own surface
      const stage = r.stage, pop = r['pop-bg'], chip = flat(r['chip-bg'], sheet);
      const zoom = r['zoom-bg'] === 'transparent' ? sheet : flat(r['zoom-bg'], sheet);
      check('tab-fg on stage', r['tab-fg'], stage, 4.5);
      check('text on the open tab', r.text, r['tab-on-bg'], 4.5);
      // the tab bar (2026-11-15): an other tab's title on its face, on the bar (the + and ×), on a
      // hovered tab (text-2 there), and the pinned ⇄ on each
      for (const [nm, c] of [['the tab bar', r['tabs-bg']], ['a tab', r['tab-bg']], ['a hovered tab', r['tab-hover-bg']]]) {
        check('tab-fg on ' + nm, r['tab-fg'], c, 4.5);
        check('pin-ink on ' + nm, r['pin-ink'], c, 4.5);
      }
      check('text-2 on a hovered tab', r['text-2'], r['tab-hover-bg'], 4.5);
      check('accent-deep edge on the open tab', r['accent-deep'], r['tab-on-bg'], 3);
      check('tag-fg on sheet', r['tag-fg'], sheet, 4.5);
      check('icon on sheet', r.icon, sheet, 3);
      check('text-2 on chip', r['text-2'], chip, 4.5);
      check('chip-icon on chip', r['chip-icon'], chip, 3);
      check('zoom-btn on zoom', r['zoom-btn'], zoom, 4.5);
      check('zoom-val on zoom', r['zoom-val'], zoom, 4.5);
      check('gut-ok-fg on sheet', r['gut-ok-fg'], sheet, 4.5);
      check('warn-ink on sheet', r['warn-ink'], sheet, 4.5);
      check('err-ink on sheet', r['err-ink'], sheet, 4.5);
      check('err-ink on menu', r['err-ink'], pop, 4.5);
      check('text on menu', r.text, pop, 4.5);
      check('mute on menu', r.mute, pop, 4.5);
      check('kbd-fg on kbd', r['kbd-fg'], flat(r['kbd-bg'], sheet), 4.5);
      // the ⇄ Clipboard (phase 5): the card's words on the plain card and on the open (tinted)
      // one as they land on the index (the dark open card is a gradient: its densest stop, the
      // accent at .11, is written out here, not read from the token), the pill's words on the
      // pill, the pinned tab's glyph on the desk and on the paper, the tray's words and disc icon
      const cardA = flat(r['clip-bg'], index);
      const cardB = dark ? flat('rgba(' + parse(r.accent).slice(0, 3).join(',') + ',0.11)', index) : flat(r['clip-open-bg'], index);
      const trayAt = dark ? flat('rgba(' + parse(r.accent).slice(0, 3).join(',') + ',0.05)', sheet) : r['tray-bg'];
      for (const [nm, c] of [['plain', cardA], ['open', cardB]]) {
        check('clip-ink on the ' + nm + ' Clipboard card', r['clip-ink'], c, 4.5);
        check('text on the ' + nm + ' Clipboard card', r.text, c, 4.5);
        check('clip-snip on the ' + nm + ' Clipboard card', r['clip-snip'], c, 4.5);
        check('clip-err on the ' + nm + ' Clipboard card', r['clip-err'], c, 4.5);
      }
      check('clip-mute on the plain Clipboard card', r['clip-mute'], cardA, 4.5);
      check('clip-open-mute on the open Clipboard card', r['clip-open-mute'], cardB, 4.5);
      check('clip-ink on the plain card\'s pill', r['clip-ink'], flat(r['clip-pill-bg'], cardA), 4.5);
      check('clip-ink on the open card\'s pill', r['clip-ink'], flat(r['clip-open-pill-bg'], cardB), 4.5);
      check('clip-ok dot on the plain Clipboard card', r['clip-ok'], cardA, 3);
      check('clip-ok dot on the open Clipboard card', r['clip-ok'], cardB, 3);
      check('pin-ink on stage', r['pin-ink'], r.stage, 4.5);
      check('pin-ink on the open tab', r['pin-ink'], r['tab-on-bg'], 4.5);
      check('tray-title on the tray', r['tray-title'], trayAt, 4.5);
      check('tray-sub on the tray', r['tray-sub'], trayAt, 4.5);
      check('tray-kbd-fg on the tray\'s key cap', r['tray-kbd-fg'], flat(r['kbd-bg'], trayAt), 4.5);
      check('tray-ink on the tray\'s disc', r['tray-ink'], flat(r['tray-disc-bg'], trayAt), 3);
      check('tray-drag-line on the tray', r['tray-drag-line'], trayAt, 3);
      // the Settings dialog (phase 6): its labels and option cards on the dialog (the sheet's
      // paper); the map's nodes and the action cards on the band (the index colour). The dark
      // tinted node is a gradient: its densest stop, the accent at .07, is written out here.
      const optAt = flat(r['opt-bg'], sheet), optOnAt = flat(r['opt-on-bg'], sheet);
      const nodeOnAt = dark ? flat('rgba(' + parse(r.accent).slice(0, 3).join(',') + ',0.07)', r['node-bg']) : r['node-on-bg'];
      const actAt = flat(r['act-bg'], index), tileAt = flat(r['set-tile'], sheet);
      check('set-label on the dialog', r['set-label'], sheet, 4.5);
      check('text on an option card', r.text, optAt, 4.5);
      check('opt-mute on an option card', r['opt-mute'], optAt, 4.5);
      check('opt-on-fg on a chosen option card', r['opt-on-fg'], optOnAt, 4.5);
      check('text-2 on the size buttons', r['text-2'], r['size-btn-bg'] === 'transparent' ? sheet : flat(r['size-btn-bg'], sheet), 4.5);
      check('set-x-fg on the close button', r['set-x-fg'], tileAt, 3);
      check('text on the tinted node', r.text, nodeOnAt, 4.5);
      check('node-on-sub on the tinted node', r['node-on-sub'], nodeOnAt, 4.5);
      check('node-on-err on the tinted node', r['node-on-err'], nodeOnAt, 4.5);
      check('node-on-warn on the tinted node', r['node-on-warn'], nodeOnAt, 4.5);
      check('node-sub on a node', r['node-sub'], r['node-bg'], 4.5);
      check('node-link on a node', r['node-link'], r['node-bg'], 4.5);
      check('node-link on the tinted node', r['node-link'], nodeOnAt, 4.5);
      check('act-mute on an action card', r['act-mute'], actAt, 4.5);
      check('text on an action card', r.text, actAt, 4.5);
      check('swatch-check on the accent', r['swatch-check'], r.accent, 3);
      check('theme check on its badge', r['primary-icon'], r['primary-bg'], 3);
      // the extras layer (phase 7): a panel's fields and option-card rows on the dialog's paper,
      // a toast (the bubble's ink) and its error mark, the read-only band; and the audit's small
      // labels on the surface they really sit on (a key cap, a chip, the selected rail row)
      const fieldAt = flat(r.field, sheet);
      check('text on a field', r.text, fieldAt, 4.5);
      check('text-2 on an option card', r['text-2'], optAt, 4.5);
      check('accent-ink on an option card', r['accent-ink'], optAt, 4.5);
      check('toast-err on a toast', r['toast-err'], r['bubble-bg'], 4.5);
      check('band-fg on the read-only band', r['band-fg'], r['band-bg'], 4.5);
      check('band-icon on the read-only band', r['band-icon'], r['band-bg'], 3);
      const railKbd = flat(r['rail-kbd-bg'] === 'transparent' ? 'rgba(0,0,0,0)' : r['rail-kbd-bg'], flat(r['rail-field'], rail));
      check('rail-kbd-fg on the search field\'s key cap', r['rail-kbd-fg'], railKbd, 4.5);
      check('rail-count-on on selected rail row', r['rail-count-on'], selRow, 4.5);
      check('rail-primary-kbd-fg on its cap', r['rail-primary-kbd-fg'], flat(r['rail-primary-kbd-bg'], r['rail-primary-bg']), 4.5);
      check('chip-mute on chip', r['chip-mute'], chip, 4.5);
      check('chip-mute on the phone\'s chip', r['chip-mute'], r.surface0, 4.5);
      check('esc-fg on the esc key cap', r['esc-fg'], r['set-esc-bg'] === 'transparent' ? sheet : flat(r['set-esc-bg'], sheet), 4.5);
      check('quote-fg on sheet', r['quote-fg'], sheet, 4.5);
      assert.deepEqual(fails, [], '\n' + fails.join('\n'));
    });
  }
}

test('the loops ran: 49 flavour x accent combos, 141 pairs each', () => {
  assert.equal(combos, 49);
  assert.ok(pairs > 2000, 'only ' + pairs + ' pairs checked');
  assert.equal(pairs, 6909);   // 141 x 49 (phase 4 added the bubble's on-state and hover pairs; phase 5 the Clipboard's 21; phase 6 the Settings dialog's 17; phase 7 the extras layer's and the audit's 13; the tab bar 8, 2026-11-15)
  // 2 Latte + 1 Arctic known-legacy pairs, once per accent (9 each)
  assert.equal(known, 27);
});
