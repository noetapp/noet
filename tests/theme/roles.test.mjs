// Shape and approved values of the theme module (plan §3.2–§3.5). Expected values are
// typed out from the plan and the mockups, never read back from the module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../../source-app/noet-theme.js');

test('six flavours, in settings order, Honey last', () => {
  assert.deepEqual(T.flavors(), ['latte', 'frappe', 'macchiato', 'mocha', 'arctic', 'honey']);
});

test('palette entry shape (§3.2)', () => {
  const want = {
    latte: ['light', 'light', 9, 'mauve'], frappe: ['dark', 'dark', 9, 'mauve'],
    macchiato: ['dark', 'dark', 9, 'mauve'], mocha: ['dark', 'dark', 9, 'mauve'],
    arctic: ['light', 'dark', 9, 'blue'], honey: ['light', 'light', 4, 'yellow']
  };
  for (const f of Object.keys(want)) {
    const p = T.palette(f), w = want[f];
    assert.equal(p.mode, w[0], f + ' mode');
    assert.equal(p.railMode, w[1], f + ' railMode');
    assert.equal(p.accents.length, w[2], f + ' accents');
    assert.equal(p.defAccent, w[3], f + ' defAccent');
    assert.ok(p.accents.includes(p.defAccent), f + ' offers its default');
    for (const k of ['ok', 'warn', 'err']) assert.match(String(p[p[k]]), /^#[0-9a-fA-F]{6}$/, f + ' ' + k);
    assert.equal(p.dots.length, 8, f + ' dots');
    for (const d of p.dots) assert.match(String(p[d]), /^#[0-9a-fA-F]{6}$/, f + ' dot ' + d);
    for (const a of p.accents) assert.match(String(p[a]), /^#[0-9a-fA-F]{6}$/, f + ' accent ' + a);
    assert.equal('dark' in p, false, f + ': dark:true/false is replaced by mode');
  }
});

test('Honey surfaces, text ramp and accents are the approved values', () => {
  const r = T.roles('honey', 'yellow');
  const want = {
    'stage': '#E8E5DD', 'rail-bg': '#F2EFE8', 'index-bg': '#F7F5F0', 'sheet-bg': '#FDFCF9', 'raised': '#FFFFFF',
    'text': '#1B1A16', 'text-2': '#45423B', 'mute': '#6B655B', 'faint': '#A7A194',
    'line': '#E6E2D8', 'line-2': '#D6D1C5',
    'accent': '#EBA21A', 'accent-ink': '#7f570e',
    'ok': '#2E9A68', 'ok-ink': '#1C6644', 'ok-halo': '#DFF1E7',
    'primary-bg': '#1B1A16', 'primary-fg': '#FDFCF9', 'primary-icon': '#EBA21A',
    'bubble-bg': '#1B1A16', 'bubble-fg': '#ECE8DF', 'bubble-line': '#1B1A16', 'bubble-sep': '#3A3731',
    'bubble-on-bg': '#33302A', 'bubble-on-fg': '#EBA21A',
    'sel-bg': '#FFFFFF', 'sel-ring': '0 0 0 1px #E6E2D8', 'sel-shadow': '0 1px 2px rgba(27,26,22,0.05)',
    'sel-title': '#1B1A16', 'sel-weight': '700', 'sel-bar': '3px', 'sel-icon': '#1B1A16',
    'tab-on-bg': '#FDFCF9', 'tab-on-line': '#D6D1C5', 'tab-on-weight': '600',
    'chip-bg': '#FFFFFF', 'chip-line': '#D6D1C5', 'chip-weight': '600',
    // the Clipboard card (phase 5): OptionD-Main-Honey draws the OPEN card tinted (accentSoft /
    // accentMark); the white card with the #E6E2D8 hairline is the one in OptionD-Editing-Honey
    'swatch-ring': '#1B1A16', 'clip-open-bg': '#fbecd1', 'clip-open-line': '#f7daa3', 'clip-bg': '#FFFFFF', 'clip-line': '#E6E2D8',
    'accent-line': '#D6D1C5', 'stage-glow': 'none',
    // legacy names, so today's app and extras render Honey too
    'editorbg': '#FDFCF9', 'bg': '#F7F5F0', 'rail': '#F2EFE8', 'border': '#E6E2D8'
  };
  for (const k of Object.keys(want)) assert.equal(r[k], want[k], 'honey ' + k);
  assert.equal(T.roles('honey', 'red').accent, '#E0553A');
  assert.equal(T.roles('honey', 'green').accent, '#2E9A68');
  assert.equal(T.roles('honey', 'blue').accent, '#3F73B8');
});

test('light accent derivations are the mockups\' mixes (§3.3)', () => {
  const r = T.roles('honey', 'yellow');
  assert.equal(r['accent-ink'], '#7f570e');   // mix(#EBA21A -> black, .46)
  assert.equal(r['accent-deep'], '#b77e14');  // mix(-> black, .22)
  assert.equal(r['accent-soft'], '#fbecd1');  // mix(-> white, .80)
  assert.equal(r['accent-mark'], '#f7daa3');  // mix(-> white, .60)
});

test('an accent Honey does not offer resolves to yellow, for every other key', () => {
  for (const k of ['mauve', 'teal', 'peach', 'pink', 'ember', undefined, 'nope']) {
    assert.equal(T.roles('honey', k).accent, '#EBA21A', String(k));
    assert.equal(T.accentKey('honey', k), 'yellow', String(k));
  }
  assert.equal(T.accentKey('honey', 'red'), 'red');
  assert.equal(T.accentKey('mocha', 'ember'), 'ember');
});

test('Mocha dark branch matches the dark mockups (§3.4, §3.5)', () => {
  const r = T.roles('mocha', 'peach');
  const want = {
    'rail-bg': '#11111b', 'index-bg': '#181825', 'sheet-bg': '#1e1e2e',
    'text': '#cdd6f4', 'text-2': '#bac2de', 'dim': '#a6adc8',
    'line': 'rgba(205,214,244,0.07)', 'line-2': 'rgba(205,214,244,0.11)',
    'fill-1': 'rgba(205,214,244,0.05)',
    'accent': '#fab387', 'accent-ink': '#fab387', 'accent-deep': '#fab387',
    'accent-soft': 'rgba(250,179,135,0.14)', 'accent-mark': 'rgba(250,179,135,0.28)',
    'accent-line': 'rgba(250,179,135,0.32)',
    'ok': '#a6e3a1', 'ok-halo': 'rgba(166,227,161,0.14)', 'warn': '#fab387', 'err': '#f38ba8',
    'primary-bg': '#fab387', 'primary-fg': '#1e1e2e', 'primary-icon': '#1e1e2e',
    'bubble-bg': '#11111b', 'bubble-fg': '#bac2de', 'bubble-line': 'rgba(205,214,244,0.13)',
    'bubble-sep': 'rgba(205,214,244,0.1)', 'bubble-on-bg': 'rgba(250,179,135,0.14)', 'bubble-on-fg': '#fab387',
    'sel-bg': 'rgba(205,214,244,0.07)', 'sel-ring': 'none', 'sel-shadow': 'none',
    'sel-title': '#fab387', 'sel-weight': '600', 'sel-bar': '2px', 'sel-icon': '#fab387',
    'tab-on-bg': '#1e1e2e', 'tab-on-line': 'rgba(205,214,244,0.11)', 'tab-on-weight': '400',
    'chip-bg': 'rgba(205,214,244,0.05)', 'chip-line': 'rgba(205,214,244,0.07)', 'chip-weight': '400',
    'swatch-ring': '#fab387', 'clip-open-line': 'rgba(250,179,135,0.32)',
    'sheet-shadow': '0 40px 70px -40px rgba(0,0,0,0.7)'
  };
  for (const k of Object.keys(want)) assert.equal(r[k], want[k], 'mocha ' + k);
  assert.match(r['stage-glow'], /^radial-gradient\(.*rgba\(250,179,135,0\.05\)/);
  assert.match(r['clip-open-bg'], /^linear-gradient\(.*rgba\(250,179,135,0\.11\).*rgba\(250,179,135,0\.035\)/);
});

test('Letterpress: light theme, dark rail is data (railMode)', () => {
  const r = T.roles('arctic', 'blue');
  assert.equal(r['sheet-bg'], '#ffffff');
  assert.equal(r['rail-bg'], '#121212');
  assert.equal(r['rail-text'], '#cbd5e1');
  assert.equal(r['rail-line'], '#3c4450');
  // the sheet side takes the light branch…
  assert.equal(r['sel-bg'], '#ffffff');
  assert.equal(r['sel-title'], '#1e293b');
  assert.equal(r['sel-weight'], '700');
  // …and the rail takes the dark one
  assert.equal(r['rail-sel-bg'], 'rgba(203,213,225,0.07)');
  assert.equal(r['rail-sel-ring'], 'none');
  assert.equal(r['rail-sel-weight'], '600');
  assert.equal(r['rail-sel-bar'], '2px');
  assert.equal(T.palette('arctic').appFont, 'Georgia, "Times New Roman", serif');
  // a same-mode rail just mirrors the sheet side
  const h = T.roles('honey', 'yellow');
  assert.equal(h['rail-sel-bg'], h['sel-bg']);
  assert.equal(h['rail-text'], h.text);
  assert.equal(h['rail-line'], h.line);
});

test('rail furniture: Mocha and Honey are the sidebar mockups\' values (Option D phase 1)', () => {
  // typed out from OptionD-Library / OptionD-Editing (dark) and the two Honey files
  const mocha = {
    'rail-row': '#a6adc8', 'rail-icon': '#7f849c', 'rail-mute': '#7f849c', 'rail-on-weight': '400',
    'rail-field': 'rgba(205,214,244,0.05)', 'rail-field-line': 'transparent', 'rail-hair': '0px',
    'rail-card': 'rgba(205,214,244,0.03)', 'rail-line': 'rgba(205,214,244,0.07)', 'rail-line-2': 'rgba(205,214,244,0.11)',
    'rail-mark': '#fab387', 'rail-star-fill': 'none',
    'rail-kbd-bg': 'rgba(205,214,244,0.05)', 'rail-kbd-line': 'rgba(205,214,244,0.07)', 'rail-kbd-weight': '500',
    'rail-primary-bg': '#fab387', 'rail-primary-fg': '#1e1e2e', 'rail-primary-icon': '#1e1e2e',
    // the mockups' ⌘N ink is .72 (4.23:1 on its cap); phase 7 lifts it to the least that clears 4.5
    'rail-primary-kbd-fg': 'rgba(30,30,46,0.76)', 'rail-primary-kbd-bg': 'rgba(30,30,46,0.12)',
    'tile-bg': 'rgba(250,179,135,0.08)', 'tile-ring': 'inset 0 0 0 1px rgba(250,179,135,0.14)', 'tile-fg': '#fab387',
    'rail-label-size': '11px', 'rail-label-track': '0.09em', 'rail-badge': '#9399b2',
    'rail-ok': '#a6e3a1', 'rail-ok-ink': '#a6e3a1', 'rail-ok-halo': 'rgba(166,227,161,0.14)', 'rail-ok-dot': '6px', 'rail-ok-ring': '3px',
    'rail-sel-bg': 'rgba(205,214,244,0.07)', 'rail-sel-box': 'none', 'rail-sel-icon': '#fab387'
  };
  const honey = {
    'rail-row': '#45423B', 'rail-icon': '#7A7469', 'rail-mute': '#6B655B', 'rail-on-weight': '650',
    'rail-field': '#FDFCF9', 'rail-field-line': '#E6E2D8', 'rail-hair': '1px',
    'rail-card': '#FDFCF9', 'rail-line': '#E6E2D8', 'rail-line-2': '#D6D1C5',
    'rail-mark': '#b77e14', 'rail-star-fill': '#EBA21A',
    'rail-kbd-bg': 'transparent', 'rail-kbd-line': '#E6E2D8', 'rail-kbd-weight': '400',
    'rail-primary-bg': '#1B1A16', 'rail-primary-fg': '#FDFCF9', 'rail-primary-icon': '#EBA21A',
    'rail-primary-kbd-fg': 'rgba(253,252,249,0.82)', 'rail-primary-kbd-bg': 'rgba(253,252,249,0.14)',
    'tile-bg': '#1B1A16', 'tile-ring': 'none', 'tile-fg': '#EBA21A',
    'rail-label-size': '10.5px', 'rail-label-track': '0.08em', 'rail-badge': '#6B655B',
    'rail-ok': '#2E9A68', 'rail-ok-ink': '#1C6644', 'rail-ok-halo': '#DFF1E7', 'rail-ok-dot': '7px', 'rail-ok-ring': '2px',
    'rail-sel-bg': '#FFFFFF', 'rail-sel-box': '0 0 0 1px #E6E2D8, 0 1px 2px rgba(27,26,22,0.05)', 'rail-sel-icon': '#1B1A16'
  };
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
  // the kbd face differs by mode: sans on dark rails, mono on light ones
  assert.match(m['rail-kbd-family'], /^-apple-system/);
  assert.match(h['rail-kbd-family'], /^ui-monospace/);
});

test('rail furniture follows the RAIL\'s mode: Letterpress takes the dark branch', () => {
  const r = T.roles('arctic', 'blue');
  assert.equal(r['rail-star-fill'], 'none');
  assert.equal(r['rail-hair'], '0px');
  assert.equal(r['rail-on-weight'], '400');
  assert.equal(r['rail-field'], 'rgba(203,213,225,0.07)');
  assert.equal(r['rail-card'], 'rgba(203,213,225,0.03)');
  assert.equal(r['rail-primary-bg'], '#4a7fb5');          // the accent, not the sheet side's ink
  assert.equal(r['primary-bg'], '#1e293b');               // …which the sheet side keeps
  assert.equal(r['rail-line-2'], '#3c4450');
  assert.notEqual(r['rail-ok-ink'], '#000000');           // a status word must stay visible on the dark card
});

test('note index rows: Mocha and Honey are the index mockups\' values (Option D phase 2)', () => {
  // OptionD-Library.dc.html / OptionD-Light-Honey.dc.html, the middle column, typed out:
  // preview text, the folder tag on the selected row, the day-label tracking, the selection
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  const mocha = { 'text-3': '#9399b2', 'sel-mute': '#9399b2', 'mute': '#82869e', 'label-track': '0.09em',
    'sel-title': '#fab387', 'sel-weight': '600', 'sel-bar': '2px', 'accent-deep': '#fab387', 'sel-box': 'none' };
  // Honey's selection bar is accent-DEEP (raw honey #EBA21A is 2.1:1 on the white card); the
  // mockup draws the raw accent there
  const honey = { 'text-3': '#5A564D', 'sel-mute': '#6B655B', 'mute': '#6B655B', 'label-track': '0.08em',
    'sel-bg': '#FFFFFF', 'sel-title': '#1B1A16', 'sel-weight': '700', 'sel-bar': '3px', 'accent-deep': '#b77e14',
    'sel-box': '0 0 0 1px #E6E2D8, 0 1px 2px rgba(27,26,22,0.05)' };
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
});

test('selection bubble: Mocha and Honey are the editing mockups\' values (Option D phase 4)', () => {
  // OptionD-Editing.dc.html / OptionD-Editing-Honey.dc.html, the bubble over "boring version",
  // typed out: fill, glyphs, hairline, separators, the on-state (the quote button) and the shadow
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  const mocha = { 'bubble-bg': '#11111b', 'bubble-fg': '#bac2de', 'bubble-line': 'rgba(205,214,244,0.13)', 'bubble-sep': 'rgba(205,214,244,0.1)',
    'bubble-on-bg': 'rgba(250,179,135,0.14)', 'bubble-on-fg': '#fab387', 'bubble-shadow': '0 20px 40px -12px rgba(0,0,0,0.75)',
    'bubble-hover': 'rgba(186,194,222,0.09)' };
  const honey = { 'bubble-bg': '#1B1A16', 'bubble-fg': '#ECE8DF', 'bubble-line': '#1B1A16', 'bubble-sep': '#3A3731',
    'bubble-on-bg': '#33302A', 'bubble-on-fg': '#EBA21A', 'bubble-shadow': '0 20px 40px -12px rgba(27,26,22,0.5)',
    'bubble-hover': 'rgba(236,232,223,0.09)' };
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
  // the on-state glyph is NOT the raw accent where that would vanish: Latte's mauve on its
  // slate bubble was 1.1:1 (contrast.test.mjs holds the 4.5 floor for every flavour x accent)
  assert.notEqual(T.roles('latte', 'mauve')['bubble-on-fg'], '#8839ef', 'latte: the on-state glyph is lifted off the raw accent');
});

test('chrome font stacks are the mockups\' system stacks; nothing web-loaded leads a stack', () => {
  assert.match(T.FONTS.serif, /^'Iowan Old Style', Charter, /);
  assert.match(T.FONTS.sans, /^-apple-system, BlinkMacSystemFont, /);
  assert.match(T.FONTS.mono, /^ui-monospace, /);
  // kept only as local fallbacks, after the system faces, so "Serif" still resolves anywhere
  assert.ok(T.FONTS.serif.indexOf("'Source Serif 4'") > T.FONTS.serif.indexOf('Cambria'));
  assert.ok(T.FONTS.mono.indexOf("'JetBrains Mono'") > T.FONTS.mono.indexOf('Menlo'));
  assert.equal(/"/.test(T.FONTS.serif + T.FONTS.sans + T.FONTS.mono), false, 'single quotes only: the stacks are interpolated into style attributes');
  assert.equal(T.roles('mocha', 'mauve').serif, T.FONTS.serif);
});

test('folder dots: a stable hash of the id; the seed folders land on the mockups\' colours', () => {
  // Mocha: Getting started teal, Work blue, Personal green. Honey: leaf, blue, coral.
  const slot = { f1: 3, f2: 2, f3: 4 };
  for (const id of Object.keys(slot)) assert.equal(T.dotIndex(id), slot[id], id);
  const mocha = T.roles('mocha', 'peach'), honey = T.roles('honey', 'yellow');
  assert.deepEqual(['f1', 'f2', 'f3'].map(id => mocha['dot-' + T.dotIndex(id)]), ['#94e2d5', '#89b4fa', '#a6e3a1']);
  assert.deepEqual(['f1', 'f2', 'f3'].map(id => honey['dot-' + T.dotIndex(id)]), ['#2E9A68', '#3F73B8', '#E0553A']);
  // stable, in range, and spread over all eight slots for realistic ids ('f' + Date.now())
  const seen = new Set();
  for (let i = 0; i < 400; i++) {
    const id = 'f' + (1758000000000 + i * 7919), a = T.dotIndex(id);
    assert.equal(a, T.dotIndex(id));
    assert.ok(Number.isInteger(a) && a >= 1 && a <= 8, id + ' -> ' + a);
    seen.add(a);
  }
  assert.equal(seen.size, 8);
  assert.equal(T.dotIndex('f1', 4) >= 1 && T.dotIndex('f1', 4) <= 4, true);
});

test('every flavour x accent emits the same, complete key set with no empty values', () => {
  const NEW = ['stage', 'stage-glow', 'rail-bg', 'index-bg', 'sheet-bg', 'pop-bg', 'raised', 'field', 'fill-1', 'fill-2',
    'line', 'line-2', 'sheet-shadow', 'text-2', 'mute', 'rail-text', 'rail-dim', 'rail-mute', 'rail-line', 'rail-fill',
    'on-accent', 'accent-ink', 'accent-deep', 'accent-soft', 'accent-mark', 'accent-line',
    'ok', 'ok-ink', 'ok-halo', 'warn', 'err', 'kbd-bg', 'kbd-fg', 'kbd-line', 'code-bg', 'serif', 'sans', 'mono',
    'primary-bg', 'primary-fg', 'primary-icon',
    'bubble-bg', 'bubble-fg', 'bubble-line', 'bubble-sep', 'bubble-on-bg', 'bubble-on-fg', 'bubble-hover', 'bubble-shadow',
    'sel-bg', 'sel-ring', 'sel-shadow', 'sel-title', 'sel-weight', 'sel-bar', 'sel-icon',
    'tab-on-bg', 'tab-on-line', 'tab-on-weight', 'chip-bg', 'chip-line', 'chip-weight',
    'swatch-ring', 'clip-open-bg', 'clip-open-line',
    // the Clipboard (phase 5)
    'clip-bg', 'clip-line', 'clip-pill-bg', 'clip-open-pill-bg', 'clip-ink', 'clip-snip', 'clip-mute', 'clip-open-mute', 'clip-err', 'clip-ok',
    'pin-ink', 'tray-bg', 'tray-line', 'tray-drag-line', 'tray-disc-bg', 'tray-disc-ring', 'tray-ink', 'tray-title', 'tray-sub', 'tray-kbd-fg',
    // rail furniture (phase 1)
    'sel-box', 'rail-sel-box', 'rail-row', 'rail-icon', 'rail-on-weight', 'rail-field', 'rail-field-line', 'rail-card',
    'rail-mark', 'rail-star-fill', 'rail-kbd-bg', 'rail-kbd-line', 'rail-kbd-family', 'rail-kbd-weight',
    'rail-primary-bg', 'rail-primary-fg', 'rail-primary-icon', 'rail-primary-kbd-fg', 'rail-primary-kbd-bg',
    'tile-bg', 'tile-ring', 'tile-fg', 'rail-label-size', 'rail-label-track', 'rail-line-2', 'rail-badge', 'rail-hair',
    'rail-ok', 'rail-ok-ink', 'rail-ok-halo', 'rail-ok-dot', 'rail-ok-ring', 'rail-warn-ink', 'rail-err-ink',
    // note index (phase 2)
    'text-3', 'sel-mute', 'label-track',
    // the stage (phase 3)
    'tab-fg', 'icon', 'tag-fg', 'chip-icon', 'zoom-bg', 'zoom-btn', 'zoom-val', 'ok-dot', 'ok-ring', 'gut-ok-fg',
    'warn-ink', 'err-ink', 'kbd-family', 'kbd-weight', 'kbd-size', 'pop-shadow',
    // the tab bar (2026-11-15)
    'tabs-bg', 'tab-bg', 'tab-hover-bg',
    // the Settings dialog (phase 6)
    'scrim', 'dialog-shadow', 'label-size', 'on-weight', 'set-label', 'set-tile', 'set-x-fg', 'set-esc-bg', 'set-esc-line',
    'thumb-ring', 'swatch-check', 'opt-bg', 'opt-line', 'opt-on-bg', 'opt-on-line', 'opt-on-fg', 'opt-mute', 'size-btn-bg',
    'range-track', 'range-halo', 'measure-line', 'node-bg', 'node-on-bg', 'node-on-line', 'node-on-sub', 'node-sub',
    'node-on-err', 'node-on-warn', 'node-link', 'map-dash', 'act-bg', 'act-mute'];
  const LEGACY = ['bg', 'rail', 'panel', 'editorbg', 'text', 'dim', 'faint', 'border', 'input', 'code', 'surface0',
    'sel', 'selbg', 'hover', 'pop', 'pill', 'pillbd', 'accent', 'onaccent', 'railtext', 'railborder'];
  const ref = Object.keys(T.roles('mocha', 'mauve')).sort();
  let n = 0;
  for (const f of ['latte', 'frappe', 'macchiato', 'mocha', 'arctic', 'honey']) {
    for (const a of ['mauve', 'blue', 'teal', 'green', 'yellow', 'peach', 'red', 'pink', 'ember']) {
      const r = T.roles(f, a);
      assert.deepEqual(Object.keys(r).sort(), ref, f + '/' + a);
      for (const k of NEW.concat(LEGACY)) {
        assert.ok(typeof r[k] === 'string' && r[k].length > 0 && !/undefined|NaN/.test(r[k]), f + '/' + a + ' ' + k + ' = ' + r[k]);
      }
      n++;
    }
  }
  assert.equal(n, 54);
});

test('roles() is pure: same input, same output, palette untouched', () => {
  const before = JSON.stringify(T.PALETTES);
  assert.deepEqual(T.roles('honey', 'red'), T.roles('honey', 'red'));
  assert.equal(JSON.stringify(T.PALETTES), before);
});

test('the stage tokens (phase 3): the mockups\' values, typed out', () => {
  // OptionD-Library / -Editing (Mocha + peach) and the Honey mockups, right column
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  const mocha = { 'tag-fg': '#9399b2', icon: '#7f849c', 'chip-icon': '#9399b2', 'zoom-btn': '#9399b2', 'zoom-val': '#a6adc8', 'zoom-bg': 'transparent', 'ok-dot': '6px', 'ok-ring': '3px', 'kbd-size': '10px' };
  const honey = { 'tab-fg': '#6B655B', 'tag-fg': '#6B655B', icon: '#7A7469', 'chip-icon': '#7A7469', 'zoom-btn': '#45423B', 'zoom-val': '#45423B', 'zoom-bg': '#FFFFFF', 'ok-dot': '7px', 'ok-ring': '2px', 'gut-ok-fg': '#1C6644', 'kbd-fg': '#45423B', 'kbd-size': '11px' };
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
  assert.equal(m['stage-glow'], 'radial-gradient(90% 55% at 50% -10%, rgba(250,179,135,0.05), transparent 70%)');
  // Letterpress: a light sheet with a DARK rail. Its gutter "Saved" is a green ink judged on the
  // sheet (ok-ink also has to clear the dark rail, which leaves it black)
  const a = T.roles('arctic', 'blue');
  assert.equal(a['gut-ok-fg'], '#0e5328');
  assert.notEqual(a['gut-ok-fg'], '#000000');
});

test('the tab bar (2026-11-15): bar, other tab, hovered tab, open tab step up to the paper', () => {
  /* the owner: "better highlight that these are tabs vs a row of text". Every flavour: the bar is the
     deepest surface, a tab is half-way to the paper, a hovered one further, the open one IS the
     paper. Deepest = darkest in both modes. The values are typed out for Honey and Mocha. */
  const lum = (h) => { const v = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)).reduce((a, x) => a + x, 0); };
  for (const f of ['latte', 'frappe', 'macchiato', 'mocha', 'arctic', 'honey']) {
    const r = T.roles(f);
    const steps = [r['tabs-bg'], r['tab-bg'], r['tab-hover-bg'], r['tab-on-bg']];
    for (const c of steps) assert.match(c, /^#[0-9a-fA-F]{6}$/, f + ': an opaque hex (the sticky ⇄ and + cover tabs with it): ' + c);
    for (let i = 1; i < steps.length; i++) assert.ok(lum(steps[i]) > lum(steps[i - 1]), f + ': step ' + i + ' ' + steps[i] + ' is lighter than ' + steps[i - 1]);
    assert.equal(r['tab-on-bg'], r['sheet-bg'], f + ': the open tab is the paper');
  }
  const h = T.roles('honey', 'yellow'), m = T.roles('mocha', 'peach');
  assert.deepEqual([h['tabs-bg'], h['tab-bg'], h['tab-hover-bg']], ['#E8E5DD', '#f3f1eb', '#f9f7f3']);
  assert.deepEqual([m['tabs-bg'], m['tab-bg'], m['tab-hover-bg']], ['#11111b', '#181825', '#1b1b2a']);
});

test('the Clipboard tokens (phase 5): the mockups\' values, typed out', () => {
  // OptionD (open card, dark) / OptionD-Editing (plain card, dark) / OptionD-Main-Honey (open,
  // tray) / OptionD-Editing-Honey (plain card). Words the mockups set below 4.5 are lifted.
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  const mocha = {
    'clip-bg': 'rgba(205,214,244,0.025)', 'clip-line': 'rgba(205,214,244,0.11)',
    'clip-open-line': 'rgba(250,179,135,0.32)', 'clip-pill-bg': 'rgba(250,179,135,0.14)', 'clip-open-pill-bg': 'rgba(250,179,135,0.14)',
    'clip-ink': '#fab387', 'clip-snip': '#9399b2', 'pin-ink': '#fab387',
    'tray-line': 'rgba(205,214,244,0.14)', 'tray-disc-bg': 'rgba(250,179,135,0.08)', 'tray-disc-ring': 'rgba(250,179,135,0.14)',
    'tray-ink': '#fab387', 'tray-title': '#bac2de', 'clip-ok': '#a6e3a1'
  };
  const honey = {
    'clip-bg': '#FFFFFF', 'clip-line': '#E6E2D8', 'clip-open-bg': '#fbecd1', 'clip-open-line': '#f7daa3',
    'clip-pill-bg': '#fbecd1', 'clip-open-pill-bg': '#FFFFFF', 'clip-ink': '#7f570e', 'clip-snip': '#5A564D',
    'clip-mute': '#6B655B', 'clip-open-mute': '#5A564D', 'pin-ink': '#7f570e',
    'tray-bg': '#F7F5F0', 'tray-line': '#D6D1C5', 'tray-disc-bg': '#fbecd1', 'tray-disc-ring': '#f7daa3',
    'tray-ink': '#7f570e', 'tray-title': '#45423B', 'tray-sub': '#6B655B', 'tray-drag-line': '#b77e14', 'clip-ok': '#2E9A68', 'tray-kbd-fg': '#45423B'
  };
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
  assert.equal(m['clip-open-bg'], 'linear-gradient(180deg, rgba(250,179,135,0.11), rgba(250,179,135,0.035))');
  assert.equal(m['tray-bg'], 'radial-gradient(60% 80% at 50% 0%, rgba(250,179,135,0.05), transparent 70%)');
  // the dark mockups' #7f849c state line is 4.2 on the tinted card: lifted, never left under 4.5
  assert.notEqual(m['clip-mute'], '#7f849c');
});

test('the Settings tokens (phase 6): the mockups\' values, typed out', () => {
  // OptionD-Settings (Mocha + peach) and OptionD-Settings-Honey (Honey + honey)
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  const mocha = {
    scrim: 'rgba(8,8,14,0.7)', 'set-label': '#a6adc8', 'set-tile': 'rgba(205,214,244,0.05)', 'set-esc-bg': 'rgba(205,214,244,0.05)', 'set-esc-line': 'rgba(205,214,244,0.07)',
    'thumb-ring': 'inset 0 0 0 1px rgba(205,214,244,0.1)', 'swatch-check': '#1e1e2e', 'primary-bg': '#fab387', 'primary-icon': '#1e1e2e',
    'opt-bg': 'rgba(205,214,244,0.02)', 'opt-line': 'rgba(205,214,244,0.11)', 'opt-on-bg': 'rgba(250,179,135,0.08)', 'opt-on-line': '#fab387', 'opt-on-fg': '#fab387',
    'size-btn-bg': 'transparent', 'range-track': '#313244', 'range-halo': 'rgba(250,179,135,0.32)', 'measure-line': '#45475a',
    'node-bg': '#1e1e2e', 'node-on-line': 'rgba(250,179,135,0.32)', 'node-link': '#fab387', 'act-bg': 'rgba(205,214,244,0.025)', 'label-size': '11px', 'on-weight': '600'
  };
  const honey = {
    scrim: 'rgba(27,26,22,0.42)', 'set-label': '#45423B', 'set-tile': '#F2EFE8', 'set-x-fg': '#45423B', 'set-esc-bg': 'transparent', 'set-esc-line': '#D6D1C5',
    'thumb-ring': 'inset 0 0 0 1px rgba(27,26,22,0.14)', 'swatch-check': '#1B1A16', 'primary-bg': '#1B1A16', 'primary-icon': '#EBA21A',
    'opt-bg': '#FFFFFF', 'opt-line': '#E6E2D8', 'opt-on-bg': '#fbecd1', 'opt-on-line': '#EBA21A', 'opt-on-fg': '#7f570e', 'opt-mute': '#6B655B',
    'size-btn-bg': '#FFFFFF', 'range-track': '#E6E2D8', 'range-halo': 'rgba(235,162,26,0.3)', 'measure-line': '#A7A194',
    'node-bg': '#FFFFFF', 'node-on-bg': '#fbecd1', 'node-on-line': '#f7daa3', 'node-on-sub': '#5A564D', 'node-sub': '#6B655B', 'node-link': '#7f570e',
    'map-dash': '#A7A194', 'act-bg': '#FFFFFF', 'act-mute': '#6B655B', 'label-size': '10.5px', 'on-weight': '650'
  };
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
  assert.equal(m['node-on-bg'], 'linear-gradient(180deg, rgba(250,179,135,0.07), transparent), #1e1e2e');
  // the dark mockups' #7f849c labels are under 4.5 on the option cards: lifted, never left under
  assert.notEqual(m['opt-mute'], '#7f849c');
  // Letterpress: a light dialog under a DARK rail — an icon tile is never the rail's near-black
  const a = T.roles('arctic', 'blue');
  assert.equal(a['set-tile'], 'rgba(30,41,59,0.08)');
  assert.equal(a['scrim'], 'rgba(18,18,18,0.42)');
});

test('the extras tokens (phase 7): toasts, the read-only band, the audit\'s small labels', () => {
  // no mockup draws these: the values are the design's, typed out (Mocha + peach, Honey + honey)
  const m = T.roles('mocha', 'peach'), h = T.roles('honey', 'yellow');
  const mocha = {
    'toast-err': '#f38ba8', 'band-bg': '#362b2c', 'band-fg': '#cdd6f4', 'band-icon': '#fab387',
    // the dark mockups' #7f849c key caps / count (4.1-4.4:1 where they sit) lifted to clear 4.5
    'rail-kbd-fg': '#878ba2', 'rail-count-on': '#82869e', 'chip-mute': '#999caf', 'esc-fg': '#8c90a6',
    'quote-fg': '#a6adc8'   // the phone's quote: legacy dim, unchanged where it clears
  };
  const honey = {
    'toast-err': '#E0553A', 'band-bg': '#fbeed6', 'band-fg': '#1B1A16', 'band-icon': '#a57112',
    // Honey's labels already clear: untouched (chip-mute also clears the phone's #E6E2D8 chip)
    'rail-kbd-fg': '#6B655B', 'rail-count-on': '#6B655B', 'chip-mute': '#696359', 'esc-fg': '#6B655B',
    'quote-fg': '#5A564D'
  };
  // Latte's legacy dim is 4.37 on its paper: the phone's quote is lifted
  assert.notEqual(T.roles('latte', 'mauve')['quote-fg'], '#6c6f85');
  for (const k of Object.keys(mocha)) assert.equal(m[k], mocha[k], 'mocha ' + k);
  for (const k of Object.keys(honey)) assert.equal(h[k], honey[k], 'honey ' + k);
  // a toast is the selection bubble's ink in both modes
  assert.equal(m['bubble-bg'], '#11111b');
  assert.equal(h['bubble-bg'], '#1B1A16');
});
