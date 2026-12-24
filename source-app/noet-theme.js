/* noet-theme.js — palettes and role tokens (Option D plan §3).
   NOET_THEME_V1

   UMD: window.NoetTheme in the browser, module.exports in Node (tests/theme/).
   Loaded BEFORE the app logic in Notes.dc.html. Pure data and maths: no DOM, no state.

   roles(flavor, accentKey) returns one flat map of CSS custom-property names (without
   the leading "--") to values. It holds:
     - the LEGACY names the app, noet-extras.js and noet-compact.css read today
       (bg rail panel editorbg text dim faint border input code surface0 sel selbg hover
        pop pill pillbd accent onaccent railtext railborder). Their values for the five
       pre-existing flavours are pinned by tests/theme/golden.test.mjs — do not change them.
     - the Option D token set (§3.3 / §3.4). These are free to be tuned; the floors in
       tests/theme/contrast.test.mjs are what they must keep.

   The dark/light fork lives in roles() and nowhere else; `railMode` is the one override
   (Letterpress: light theme, dark rail). Markup never asks "is this light?". */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.NoetTheme = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const ALL_ACCENTS = ['mauve', 'blue', 'teal', 'green', 'yellow', 'peach', 'red', 'pink', 'ember'];
  const INKS = ['text', 'red', 'peach', 'yellow', 'green', 'teal', 'blue', 'mauve', 'pink', 'subtext'];
  const DOTS = ['mauve', 'blue', 'teal', 'green', 'yellow', 'peach', 'red', 'pink'];

  /* The mockups' system stacks (plan D5). Nothing is fetched: 'Source Serif 4' and
     'JetBrains Mono' stay in the stacks only as local fallbacks, so the "Serif" editor face
     still resolves on a machine with none of the system faces. Single quotes on purpose:
     these strings are also interpolated into inline style attributes. */
  const FONTS = {
    serif: "'Iowan Old Style', Charter, 'Bitstream Charter', 'Sitka Text', Cambria, 'Source Serif 4', Georgia, serif",
    sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    mono: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, 'JetBrains Mono', monospace"
  };

  /* Palette entries. The first block of keys on each (base … ember) is the original CAT
     table, verbatim. `text2` / `mute` / `overlay2` are Catppuccin's subtext1 / overlay1 /
     overlay2 (the dark mockups' #9399b2). */
  const PALETTES = {
    latte: { name: 'Latte', mode: 'light', railMode: 'light',
      base: '#eff1f5', mantle: '#e6e9ef', crust: '#dce0e8', text: '#4c4f69', subtext: '#6c6f85', overlay: '#9ca0b0', surface0: '#ccd0da', surface1: '#bcc0cc',
      rosewater: '#dc8a78', red: '#d20f39', peach: '#fe640b', yellow: '#df8e1d', green: '#40a02b', teal: '#179299', blue: '#1e66f5', mauve: '#8839ef', pink: '#ea76cb', ember: '#d76a4e',
      /* overlay (#9ca0b0) fails as text, so Latte's mute is subtext (plan §3.6) */
      text2: '#5c5f77', mute: '#6c6f85', stage: '#dce0e8', raised: '#ffffff', ink: '#232634',
      accents: ALL_ACCENTS, defAccent: 'mauve', thumb: ['mauve', 'blue', 'peach'],
      ok: 'green', warn: 'peach', err: 'red', dots: DOTS },
    frappe: { name: 'Frappé', mode: 'dark', railMode: 'dark',
      base: '#303446', mantle: '#292c3c', crust: '#232634', text: '#c6d0f5', subtext: '#a5adce', overlay: '#737994', surface0: '#414559', surface1: '#51576d',
      rosewater: '#f2d5cf', red: '#e78284', peach: '#ef9f76', yellow: '#e5c890', green: '#a6d189', teal: '#81c8be', blue: '#8caaee', mauve: '#ca9ee6', pink: '#f4b8e4', ember: '#d76a4e',
      text2: '#b5bfe2', mute: '#838ba7', overlay2: '#949cbb',
      accents: ALL_ACCENTS, defAccent: 'mauve', thumb: ['mauve', 'blue', 'peach'],
      ok: 'green', warn: 'peach', err: 'red', dots: DOTS },
    macchiato: { name: 'Macchiato', mode: 'dark', railMode: 'dark',
      base: '#24273a', mantle: '#1e2030', crust: '#181926', text: '#cad3f5', subtext: '#a5adcb', overlay: '#6e738d', surface0: '#363a4f', surface1: '#494d64',
      rosewater: '#f4dbd6', red: '#ed8796', peach: '#f5a97f', yellow: '#eed49f', green: '#a6da95', teal: '#8bd5ca', blue: '#8aadf4', mauve: '#c6a0f6', pink: '#f5bde6', ember: '#d76a4e',
      text2: '#b8c0e0', mute: '#8087a2', overlay2: '#939ab7',
      accents: ALL_ACCENTS, defAccent: 'mauve', thumb: ['mauve', 'blue', 'peach'],
      ok: 'green', warn: 'peach', err: 'red', dots: DOTS },
    mocha: { name: 'Mocha', mode: 'dark', railMode: 'dark',
      base: '#1e1e2e', mantle: '#181825', crust: '#11111b', text: '#cdd6f4', subtext: '#a6adc8', overlay: '#6c7086', surface0: '#313244', surface1: '#45475a',
      rosewater: '#f5e0dc', red: '#f38ba8', peach: '#fab387', yellow: '#f9e2af', green: '#a6e3a1', teal: '#94e2d5', blue: '#89b4fa', mauve: '#cba6f7', pink: '#f5c2e7', ember: '#d76a4e',
      text2: '#bac2de', mute: '#7f849c', overlay2: '#9399b2',
      accents: ALL_ACCENTS, defAccent: 'mauve', thumb: ['mauve', 'blue', 'peach'],
      ok: 'green', warn: 'peach', err: 'red', dots: DOTS },
    /* Arctic — ported from noet's production look (owner dump 9/6/2026): white
       editor on #f0f0f0 panes, dark slate sidebar, steel-blue accent, slate text,
       Georgia serif UI chrome. Values lifted verbatim from the rendered page. */
    arctic: { name: 'Letterpress', mode: 'light', railMode: 'dark',
      base: '#ffffff', mantle: '#f0f0f0', crust: '#121212', text: '#1e293b', subtext: '#64748b', overlay: '#94a3b8', surface0: '#e4e4e4', surface1: '#e8eef4',
      rosewater: '#cbd5e1', red: '#dc2626', peach: '#c2410c', yellow: '#b49a6b', green: '#15803d', teal: '#0f766e', blue: '#4a7fb5', mauve: '#6366f1', pink: '#be185d', ember: '#d76a4e',
      text2: '#334155', mute: '#64748b', stage: '#f0f0f0', raised: '#ffffff', ink: '#121212',
      line: '#e4e4e4', line2: '#d4d4d4',
      railText: '#cbd5e1', railDim: '#aab4c3', railMute: '#8794a8', railLine: '#3c4450',
      appFont: 'Georgia, "Times New Roman", serif',
      accents: ALL_ACCENTS, defAccent: 'blue', thumb: ['mauve', 'blue', 'peach'],
      ok: 'green', warn: 'peach', err: 'red', dots: DOTS },
    /* Honey — the light "writing desk" look (honey palette; plan §3.2). Four accents:
       yellow = Honey, red = Coral, green = Leaf, blue. peach/teal/mauve/pink exist only as
       text-colour inks and folder dots; they are NOT offered as accents. */
    honey: { name: 'Honey', mode: 'light', railMode: 'light',
      base: '#FDFCF9', mantle: '#F7F5F0', crust: '#F2EFE8', text: '#1B1A16', subtext: '#5A564D', overlay: '#A7A194', surface0: '#E6E2D8', surface1: '#D6D1C5',
      red: '#E0553A', yellow: '#EBA21A', green: '#2E9A68', blue: '#3F73B8',
      peach: '#C9641F', teal: '#1F8A8A', mauve: '#7A55C7', pink: '#C4487F',
      text2: '#45423B', mute: '#6B655B', stage: '#E8E5DD', raised: '#FFFFFF', ink: '#1B1A16',
      line: '#E6E2D8', line2: '#D6D1C5',
      okInk: '#1C6644', okHalo: '#DFF1E7', kbdBg: '#ECE8DF', icon: '#7A7469',
      bubbleFg: '#ECE8DF', bubbleSep: '#3A3731', bubbleOnBg: '#33302A',
      autoOnAccent: true,
      accents: ['yellow', 'red', 'green', 'blue'], defAccent: 'yellow', thumb: ['yellow', 'red', 'green'],
      accentNames: { yellow: 'Honey', red: 'Coral', green: 'Leaf', blue: 'Blue' },
      /* same eight slots, Honey's own order: the seed folders land on leaf / blue / coral,
         as the Honey mockups draw them (dotIndex is the same hash for every flavour) */
      ok: 'green', warn: 'yellow', err: 'red', dots: ['mauve', 'blue', 'green', 'red', 'yellow', 'peach', 'teal', 'pink'] }
  };

  /* ---------- colour helpers ---------- */
  function rgb(h) {
    const s = String(h).replace('#', '');
    const v = s.length === 3 ? s.split('').map(x => x + x).join('') : s;
    return [0, 2, 4].map(i => parseInt(v.substr(i, 2), 16));
  }
  /* same string shape the app has always produced ("rgba(203,166,247,0.16)") */
  function rgba(h, a) { const c = rgb(h); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  function hex(c) { return '#' + c.map(x => ('0' + Math.max(0, Math.min(255, Math.round(x))).toString(16)).slice(-2)).join(''); }
  /* mix(hex → 0 (black) or 255 (white), t), as in the mockups */
  function mix(h, to, t) { return hex(rgb(h).map(x => x + (to - x) * t)); }
  /* '#rgb' | '#rrggbb' | 'rgb(…)' | 'rgba(…)' → [r,g,b,a] */
  function parse(c) {
    const s = String(c).trim();
    if (s[0] === '#') { const v = rgb(s); return [v[0], v[1], v[2], 1]; }
    const m = /^rgba?\(([^)]+)\)$/.exec(s);
    if (!m) throw new Error('NoetTheme: not a colour: ' + c);
    const n = m[1].split(',').map(Number);
    return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
  }
  /* composite a (possibly translucent) colour over an opaque one → hex */
  function over(fg, bg) {
    const f = parse(fg), b = parse(bg), a = f[3];
    return hex([0, 1, 2].map(i => f[i] * a + b[i] * (1 - a)));
  }
  function luminance(c) {
    const v = parse(c).slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  /* WCAG contrast ratio; a translucent fg is composited over bg first */
  function contrast(fg, bg) {
    const a = luminance(over(fg, bg)), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  /* Move an opaque colour away from its backgrounds (toward black on light ones, white on
     dark ones) until it clears `floor` on every one. A colour that already clears is
     returned untouched, so approved values stay exact. */
  function ensure(color, bgs, floor) {
    const ok = c => bgs.every(b => contrast(c, b) >= floor);
    if (ok(color)) return color;
    // preferred direction first; the other one covers mixed surfaces (dark rail + light index)
    const first = luminance(bgs[0]) > 0.4 ? 0 : 255;
    for (let t = 0.02; t <= 1.0001; t += 0.02) {
      const a = mix(color, first, t); if (ok(a)) return a;
      const b = mix(color, 255 - first, t); if (ok(b)) return b;
    }
    return first ? '#ffffff' : '#000000';
  }
  /* first candidate that clears `floor` on bg, else the highest-contrast one */
  function pickFg(bg, candidates, floor) {
    let best = candidates[0];
    for (const c of candidates) {
      if (contrast(c, bg) >= floor) return c;
      if (contrast(c, bg) > contrast(best, bg)) best = c;
    }
    return best;
  }

  /* ---------- lookups ---------- */
  function has(flavor) { return Object.prototype.hasOwnProperty.call(PALETTES, flavor); }
  function palette(flavor) { return has(flavor) ? PALETTES[flavor] : PALETTES.mocha; }
  /* the accent key actually in force: one the flavour does not offer → its defAccent */
  function accentKey(flavor, key) {
    const p = palette(flavor);
    return p.accents.indexOf(key) >= 0 ? key : p.defAccent;
  }

  /* selected-row / smart-view / rail-icon tokens for one mode (§3.4) */
  function selRoles(prefix, isDark, c) {
    const o = {};
    o[prefix + 'sel-bg'] = isDark ? rgba(c.text, 0.07) : c.raised;
    o[prefix + 'sel-ring'] = isDark ? 'none' : '0 0 0 1px ' + c.line;
    o[prefix + 'sel-shadow'] = isDark ? 'none' : '0 1px 2px ' + rgba(c.ink, 0.05);
    /* ring + shadow as ONE box-shadow value ("none, none" is not valid CSS) */
    o[prefix + 'sel-box'] = isDark ? 'none' : o[prefix + 'sel-ring'] + ', ' + o[prefix + 'sel-shadow'];
    o[prefix + 'sel-title'] = isDark ? c.accentText : c.text;
    o[prefix + 'sel-weight'] = isDark ? '600' : '700';
    o[prefix + 'sel-bar'] = isDark ? '2px' : '3px';
    o[prefix + 'sel-icon'] = isDark ? c.accentText : c.text;
    return o;
  }

  /* A folder's dot colour: a stable hash of its id into the flavour's `dots` list (1-based,
     matching the dot-N tokens). No data-model field: the same id gives the same slot on
     every device and after any reorder. Children use their ROOT folder's id (the caller
     walks the parent chain). The salt is chosen so the seed folders f1/f2/f3 land on
     teal/blue/green, as the mockups draw them. */
  function dotIndex(id, count) {
    const s = String(id == null ? '' : id), n = count || DOTS.length;
    let x = (0x811c9dc5 ^ 70) >>> 0;
    for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
    x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d) >>> 0; x ^= x >>> 12;
    return ((x >>> 0) % n) + 1;
  }

  function roles(flavor, accentKeyIn) {
    const p = palette(flavor);
    const dark = p.mode === 'dark', railDark = p.railMode === 'dark';
    const accent = p[accentKey(flavor, accentKeyIn)];

    const sheet = p.base, index = p.mantle, railBg = p.crust;
    const raised = dark ? p.surface0 : (p.raised || '#ffffff');
    const ink = dark ? p.crust : (p.ink || p.text);           // darkest colour the theme owns
    const line = dark ? rgba(p.text, 0.07) : (p.line || p.surface0);
    const line2 = dark ? rgba(p.text, 0.11) : (p.line2 || p.surface1);
    const fill1 = rgba(p.text, dark ? 0.05 : 0.045);
    const fill2 = rgba(p.text, dark ? 0.07 : 0.08);

    /* --- accent family (§3.3) --- */
    const accentSoft = dark ? rgba(accent, 0.14) : mix(accent, 255, 0.80);
    const accentMark = dark ? rgba(accent, 0.28) : mix(accent, 255, 0.60);
    const softOnSheet = over(accentSoft, sheet);
    /* accent-coloured TEXT. Light: the mockups' mix toward black. Both modes then clear 4.5
       on every surface accent text is set on (a no-op for the approved pairs). */
    const accentInk = ensure(dark ? accent : mix(accent, 0, 0.46), [sheet, index, raised, softOnSheet], 4.5);
    /* strokes and markers on paper: 3:1 (raw Honey yellow on paper is about 2:1) */
    const accentDeep = dark ? accent : ensure(mix(accent, 0, 0.22), [sheet, index], 3);
    const legacyOnAccent = dark ? p.crust : '#ffffff';
    /* the selection bubble: crust on dark, the ink colour on light (OptionD-Editing / -Honey) */
    const bubbleBg = dark ? p.crust : p.text;
    const bubbleOnBg = dark ? accentSoft : (p.bubbleOnBg || mix(p.text, 255, 0.10));
    const onAccent = pickFg(accent, [legacyOnAccent, ink, '#000000', '#ffffff'], 4.5);

    /* --- text ramp --- */
    const text2 = ensure(p.text2, [sheet, index], 4.5);
    const mute = ensure(p.mute, [sheet, index], 4.5);
    const bubbleFg = dark ? text2 : (p.bubbleFg || mix(p.text, 255, 0.90));

    /* --- note index rows (Option D phase 2). A row's quiet text is read on the index, on a
       hovered row and on the selected row, so it clears 4.5 on all three. text-3 is the
       preview (dark mockups: overlay2; light: subtext). sel-mute is the folder tag on a
       hovered or selected row, where plain `mute` drops under 4.5 on the dark themes. --- */
    const rowSel = over(dark ? rgba(p.text, 0.07) : raised, index);   // sel-bg as it lands on the index
    const rowHover = over(fill1, index);
    const text3 = ensure(dark ? (p.overlay2 || p.subtext) : p.subtext, [index, sheet, rowSel, rowHover], 4.5);
    const selMute = ensure(dark ? (p.overlay2 || mute) : mute, [rowSel, rowHover], 4.5);

    /* --- rail group: its own ramp, so a dark rail under a light theme is data --- */
    const cross = railDark !== dark;
    const railText = p.railText || p.text;
    const railLine = cross ? (p.railLine || rgba(railText, 0.11)) : line;
    const railFill = cross ? rgba(railText, 0.07) : fill1;
    /* the two raised surfaces ON the rail: the ledger card and the search field. Small grey
       labels sit on both, so rail-mute clears 4.5 on them as well as on the rail itself. */
    const railCard = railDark ? rgba(railText, 0.03) : sheet;
    const railCardBg = over(railCard, railBg);
    const railFieldBg = over(railDark ? railFill : sheet, railBg);
    const railDim = ensure(cross ? (p.railDim || railText) : p.subtext, [railBg], 4.5);
    const railMute = ensure(cross ? (p.railMute || railText) : p.mute, [railBg, railCardBg, railFieldBg], 4.5);
    const railAccentText = railDark ? ensure(accent, [railBg], 4.5) : ensure(accentInk, [railBg], 4.5);

    /* --- status --- */
    const okBgs = [sheet, index, railBg];
    const ok = ensure(p[p.ok], okBgs, 3);
    const okInk = dark ? ok : ensure(p.okInk || mix(p[p.ok], 0, 0.35), [sheet, index, railBg], 4.5);
    const okHalo = dark ? rgba(p[p.ok], 0.14) : (p.okHalo || mix(p[p.ok], 255, 0.80));

    /* --- LEGACY names: formulas unchanged from Component.vars() --- */
    const out = {
      bg: p.mantle, rail: p.crust, panel: p.mantle, editorbg: p.base,
      text: p.text, dim: p.subtext, faint: p.overlay,
      border: p.surface0, input: p.surface0, code: p.surface0, surface0: p.surface0,
      sel: rgba(accent, dark ? 0.16 : 0.14), selbg: rgba(accent, 0.28),
      hover: rgba(p.overlay, 0.18), pop: p.mantle,
      pill: rgba(p.surface0, dark ? 0.62 : 0.68), pillbd: rgba(p.text, 0.1),
      accent: accent, onaccent: p.autoOnAccent ? onAccent : legacyOnAccent,
      railtext: p.railText || p.text,
      railborder: p.railLine || p.surface0
    };

    /* --- Option D tokens --- */
    Object.assign(out, {
      // surfaces
      'stage': p.stage || p.mantle,
      // the dark desk's faint accent light from above: the mockups' own geometry
      'stage-glow': dark ? 'radial-gradient(90% 55% at 50% -10%, ' + rgba(accent, 0.05) + ', transparent 70%)' : 'none',
      'rail-bg': railBg, 'index-bg': index, 'sheet-bg': sheet,
      'pop-bg': dark ? p.mantle : raised, 'raised': raised,
      'field': dark ? fill1 : raised,
      'fill-1': fill1, 'fill-2': fill2, 'line': line, 'line-2': line2,
      'sheet-shadow': dark ? '0 40px 70px -40px rgba(0,0,0,0.7)'
        : '0 40px 80px -40px ' + rgba(ink, 0.45) + ', 0 14px 28px -14px ' + rgba(ink, 0.14),
      // text ramp (text / dim / faint are the legacy keys above)
      'text-2': text2, 'mute': mute, 'text-3': text3, 'sel-mute': selMute,
      'label-track': dark ? '0.09em' : '0.08em',                       // small-caps labels on the index (day headers)
      'rail-text': railText, 'rail-dim': railDim, 'rail-mute': railMute, 'rail-line': railLine, 'rail-fill': railFill,
      'rail-accent': railAccentText,
      // accent
      'on-accent': onAccent, 'accent-ink': accentInk, 'accent-deep': accentDeep,
      'accent-soft': accentSoft, 'accent-mark': accentMark,
      'accent-line': dark ? rgba(accent, 0.32) : line2,
      // status
      'ok': ok, 'ok-ink': okInk, 'ok-halo': okHalo,
      'warn': p[p.warn], 'err': p[p.err],
      // primary action (New note, rail tile)
      'primary-bg': dark ? accent : p.text,
      'primary-fg': dark ? pickFg(accent, [sheet, onAccent], 4.5) : sheet,
      'primary-icon': dark ? pickFg(accent, [sheet, onAccent], 4.5) : ensure(accent, [p.text], 3),
      // selection bubble (the on-state glyph is text: 4.5 on the on-state fill as it lands on
      // the bubble; the raw accent was 1.1:1 for Latte's mauve on its slate bubble. A no-op
      // for the approved pairs, Mocha peach and Honey yellow)
      'bubble-bg': bubbleBg,
      'bubble-fg': bubbleFg,
      'bubble-line': dark ? rgba(p.text, 0.13) : p.text,
      'bubble-sep': dark ? rgba(p.text, 0.10) : (p.bubbleSep || mix(p.text, 255, 0.14)),
      'bubble-on-bg': bubbleOnBg,
      'bubble-on-fg': ensure(accent, [over(bubbleOnBg, bubbleBg)], 4.5),
      'bubble-hover': rgba(bubbleFg, 0.09),
      'bubble-shadow': '0 20px 40px -12px ' + (dark ? 'rgba(0,0,0,0.75)' : rgba(ink, 0.5)),
      // tabs, chips, swatches, clipboard card
      'tab-on-bg': sheet, 'tab-on-line': line2, 'tab-on-weight': dark ? '400' : '600',
      'chip-bg': dark ? fill1 : raised, 'chip-line': dark ? line : line2, 'chip-weight': dark ? '400' : '600',
      'swatch-ring': dark ? accent : p.text,
      // misc
      // kbd-fg clears 4.5 on the key cap as it lands on the sheet (the dark mockups' #7f849c is 4.1 there)
      'kbd-bg': dark ? fill1 : (p.kbdBg || fill2), 'kbd-fg': ensure(dark ? mute : text2, [over(dark ? fill1 : (p.kbdBg || fill2), sheet)], 4.5), 'kbd-line': dark ? line : 'transparent',
      'code-bg': fill1,
      'serif': FONTS.serif, 'sans': FONTS.sans, 'mono': FONTS.mono
    });
    /* --- rail furniture (Option D phase 1). Everything the sidebar paints that differs by
       mode is keyed on the RAIL's mode, so Letterpress (light theme, dark rail) is data. */
    const railPrimaryBg = railDark ? accent : p.text;
    const railPrimaryFg = railDark ? pickFg(accent, [dark ? sheet : railBg, onAccent], 4.5) : sheet;
    Object.assign(out, {
      'rail-row': railDark ? railDim : ensure(text2, [railBg], 4.5),   // row labels
      'rail-icon': railDark ? railMute : ensure(p.icon || p.mute, [railBg], 3),
      'rail-on-weight': railDark ? '400' : '650',
      'rail-field': railDark ? railFill : sheet, 'rail-field-line': railDark ? 'transparent' : railLine,
      'rail-card': railCard,
      'rail-mark': railDark ? ensure(accent, [railBg], 3) : ensure(accentDeep, [railBg, railCardBg], 3),
      'rail-star-fill': railDark ? 'none' : accent,
      'rail-kbd-bg': railDark ? railFill : 'transparent', 'rail-kbd-line': railLine,
      'rail-kbd-family': railDark ? FONTS.sans : FONTS.mono, 'rail-kbd-weight': railDark ? '500' : '400',
      'rail-primary-bg': railPrimaryBg, 'rail-primary-fg': railPrimaryFg,
      'rail-primary-icon': railDark ? railPrimaryFg : ensure(accent, [p.text], 3),
      'rail-primary-kbd-fg': rgba(railPrimaryFg, railDark ? 0.72 : 0.82),
      'rail-primary-kbd-bg': rgba(railPrimaryFg, railDark ? 0.12 : 0.14),
      'tile-bg': railDark ? rgba(accent, 0.08) : railPrimaryBg,
      'tile-ring': railDark ? 'inset 0 0 0 1px ' + rgba(accent, 0.14) : 'none',
      'tile-fg': railDark ? railAccentText : ensure(accent, [p.text], 3),
      'rail-label-size': railDark ? '11px' : '10.5px', 'rail-label-track': railDark ? '0.09em' : '0.08em',
      'rail-line-2': cross ? railLine : line2,                        // the icon rail's separators
      'rail-badge': railDark ? ensure(p.overlay2 || railDim, [railBg], 4.5) : railMute,   // the count on a rail icon
      'rail-hair': railDark ? '0px' : '1px',                          // light rails outline raised things (field border, selected ring); dark ones do not
      // ledger status: words clear 4.5 on the card, the dot 3
      'rail-ok': ensure(p[p.ok], [railBg, railCardBg], 3),
      'rail-ok-ink': ensure(railDark ? p[p.ok] : (p.okInk || mix(p[p.ok], 0, 0.35)), [railBg, railCardBg], 4.5),
      'rail-ok-halo': railDark ? rgba(p[p.ok], 0.14) : (p.okHalo || mix(p[p.ok], 255, 0.80)),
      'rail-ok-dot': railDark ? '6px' : '7px', 'rail-ok-ring': railDark ? '3px' : '2px',
      'rail-warn-ink': ensure(p[p.warn], [railBg, railCardBg], 4.5),
      'rail-err-ink': ensure(p[p.err], [railBg, railCardBg], 4.5)
    });
    /* --- the stage (Option D phase 3): tabs on the desk, the sheet's eyebrow, gutter, docked
       formatting bar and menus. Text clears 4.5 on the surface it sits on (tab labels sit on
       the DESK, not the sheet: Latte's and Letterpress's mute is under 4.5 there), icons 3. */
    const stageBg = p.stage || p.mantle, popBg = dark ? p.mantle : raised;
    const sheetIcon = ensure(dark ? p.mute : (p.icon || p.mute), [sheet], 3);
    /* the tab bar (2026-11-15: "better highlight that these are tabs vs a row of text"). A
       ladder of three surfaces, deepest first, in both modes: the bar, an inactive tab (half-way
       to the paper), the open tab (the paper itself, joined to the note under it). Dark themes
       take the bar down to crust: their mantle sits only a few levels under the paper, which
       leaves no room for a middle step. */
    const tabsBg = dark ? p.crust : stageBg;
    const tabBg = over(rgba(sheet, 0.5), tabsBg), tabHover = over(rgba(sheet, 0.8), tabsBg);
    Object.assign(out, {
      'tabs-bg': tabsBg, 'tab-bg': tabBg, 'tab-hover-bg': tabHover,
      'tab-fg': ensure(mute, [stageBg, tabsBg, tabBg, tabHover], 4.5), // an inactive tab's title, the + and the close glyphs
      'icon': sheetIcon,                                              // quiet icon buttons on the sheet (More, focus, a star that is off)
      'tag-fg': dark ? text3 : mute,                                  // the eyebrow's folder tag
      'chip-icon': dark ? text3 : ensure(p.icon || p.mute, [raised, sheet], 3),
      'zoom-bg': dark ? 'transparent' : raised,
      'zoom-btn': dark ? text3 : text2, 'zoom-val': dark ? ensure(p.subtext, [sheet], 4.5) : text2,
      'ok-dot': dark ? '6px' : '7px', 'ok-ring': dark ? '3px' : '2px',
      // "Saved" in the gutter: quiet on dark, leaf ink on light. Judged on the sheet only (ok-ink
      // also has to clear Letterpress's DARK rail, which leaves it black)
      'gut-ok-fg': dark ? mute : ensure(p.okInk || mix(p[p.ok], 0, 0.35), [sheet, index], 4.5),
      'warn-ink': ensure(p[p.warn], [sheet, index, popBg], 4.5),
      'err-ink': ensure(p[p.err], [sheet, index, popBg], 4.5),
      'kbd-family': dark ? FONTS.sans : FONTS.mono, 'kbd-weight': dark ? '500' : '600', 'kbd-size': dark ? '10px' : '11px',
      'pop-shadow': dark ? '0 16px 44px rgba(0,0,0,0.42)' : '0 18px 40px -12px ' + rgba(ink, 0.28) + ', 0 2px 6px ' + rgba(ink, 0.08)
    });
    /* --- the ⇄ Clipboard (Option D phase 5): its card at the top of the index, its pinned tab,
       the drop tray on its sheet. The card: faint (dark) / white (light) while another note is
       open (OptionD-Editing*), accent-tinted while the Clipboard is (OptionD, OptionD-Main-Honey).
       Its "Encrypted" pill is accent-soft on the plain card and white on the tinted Honey one.
       Words clear 4.5 on every card surface as it lands on the index; the tray's disc icon 3. --- */
    const clipBg = dark ? rgba(p.text, 0.025) : raised;
    const clipOpenTop = dark ? rgba(accent, 0.11) : accentSoft;       // the open card's densest stop
    const clipPill = accentSoft, clipOpenPill = dark ? accentSoft : raised;
    const cardA = over(clipBg, index), cardB = over(clipOpenTop, index);
    const trayFlat = dark ? over(rgba(accent, 0.05), sheet) : index;  // the tray at its densest point
    const discBg = dark ? rgba(accent, 0.08) : accentSoft;
    Object.assign(out, {
      'clip-bg': clipBg, 'clip-line': dark ? line2 : line, 'clip-pill-bg': clipPill,
      'clip-open-bg': dark ? 'linear-gradient(180deg, ' + rgba(accent, 0.11) + ', ' + rgba(accent, 0.035) + ')' : accentSoft,
      'clip-open-line': dark ? rgba(accent, 0.32) : accentMark,
      'clip-open-pill-bg': clipOpenPill,
      'clip-ink': ensure(dark ? accent : accentInk, [cardA, cardB, over(clipPill, cardA), over(clipOpenPill, cardB)], 4.5),
      'clip-snip': ensure(text3, [cardA, cardB], 4.5),
      'clip-mute': ensure(mute, [cardA, cardB], 4.5),
      'clip-open-mute': ensure(dark ? mute : text3, [cardB], 4.5),     // the tinted Honey card sets its state line in subtext
      'clip-err': ensure(p[p.err], [cardA, cardB], 4.5),
      'clip-ok': ensure(p[p.ok], [cardA, cardB], 3),                   // the state line's "Synced" dot (Honey blue's tint took it to 2.7)
      // the pinned ⇄ tab: the accent's text ink on the desk (closed) and on the sheet's paper (open)
      'pin-ink': ensure(accentInk, [stageBg, sheet, tabsBg, tabBg, tabHover], 4.5),
      // the drop tray: a dashed well on the empty Clipboard (dark: a faint accent glow from its top)
      'tray-bg': dark ? 'radial-gradient(60% 80% at 50% 0%, ' + rgba(accent, 0.05) + ', transparent 70%)' : index,
      'tray-line': dark ? rgba(p.text, 0.14) : line2,
      'tray-drag-line': accentDeep,
      'tray-disc-bg': discBg, 'tray-disc-ring': dark ? rgba(accent, 0.14) : accentMark,
      'tray-ink': ensure(dark ? accent : accentInk, [over(discBg, trayFlat)], 3),
      'tray-title': ensure(text2, [trayFlat], 4.5),
      'tray-sub': ensure(mute, [trayFlat], 4.5),
      // the tray's key caps (⌘V, /): the sheet's kbd-fg, lifted where the dark glow brightens its cap
      'tray-kbd-fg': ensure(out['kbd-fg'], [over(out['kbd-bg'], trayFlat)], 4.5)
    });
    /* --- the Settings dialog (Option D phase 6: OptionD-Settings / -Settings-Honey). The dialog is
       the sheet's paper; its option cards (typeface, line width) are faint on dark and white on
       light, tinted with the accent when chosen; "Where your notes live" is a band on the index
       colour holding the three-node map (the node your notes are on is accent-tinted) and the
       action cards. Words clear 4.5 on the surface they land on, the check marks and the close
       glyph 3. The small grey tile behind an icon is the light rail's colour (Honey #F2EFE8),
       but never a DARK rail's (Letterpress): there it is a fill of the text colour. --- */
    const optBg = dark ? rgba(p.text, 0.02) : raised;
    const optOnBg = dark ? rgba(accent, 0.08) : accentSoft;
    const optFlat = over(optBg, sheet), optOnFlat = over(optOnBg, sheet);
    const setTile = dark ? fill1 : (railDark ? fill2 : railBg);
    const nodeBg = dark ? sheet : raised;
    const nodeOnTop = dark ? rgba(accent, 0.07) : accentSoft;          // the tinted node at its densest
    const nodeOnFlat = over(nodeOnTop, nodeBg);
    const actBg = dark ? rgba(p.text, 0.025) : raised, actFlat = over(actBg, index);
    Object.assign(out, {
      'scrim': dark ? 'rgba(8,8,14,0.7)' : rgba(ink, 0.42),
      'dialog-shadow': '0 60px 120px -30px ' + (dark ? 'rgba(0,0,0,0.85)' : rgba(ink, 0.55)),
      'label-size': dark ? '11px' : '10.5px',                          // the small-caps section heads
      'on-weight': dark ? '600' : '650',                               // a chosen theme's / option's name
      'set-label': ensure(dark ? p.subtext : text2, [sheet], 4.5),     // "Typeface", a theme card's name
      'set-tile': setTile,                                             // the close button, an action card's icon tile
      'set-x-fg': ensure(dark ? mute : text2, [over(setTile, sheet)], 3),
      'set-esc-bg': dark ? fill1 : 'transparent', 'set-esc-line': dark ? line : line2,
      'thumb-ring': dark ? 'inset 0 0 0 1px ' + rgba(p.text, 0.1) : 'inset 0 0 0 1px ' + rgba(ink, 0.14),
      'swatch-check': dark ? pickFg(accent, [sheet, onAccent], 4.5) : onAccent,
      'opt-bg': optBg, 'opt-line': dark ? line2 : line,
      'opt-on-bg': optOnBg, 'opt-on-line': accent,
      'opt-on-fg': ensure(accentInk, [optOnFlat], 4.5),
      'opt-mute': ensure(mute, [optFlat, sheet], 4.5),
      'size-btn-bg': dark ? 'transparent' : raised,
      'range-track': p.surface0, 'range-halo': rgba(accent, dark ? 0.32 : 0.3),
      'measure-line': dark ? p.surface1 : p.overlay,
      'node-bg': nodeBg,
      'node-on-bg': dark ? 'linear-gradient(180deg, ' + nodeOnTop + ', transparent), ' + nodeBg : accentSoft,
      'node-on-line': dark ? rgba(accent, 0.32) : accentMark,
      'node-on-sub': ensure(dark ? mute : p.subtext, [nodeOnFlat], 4.5),
      'node-sub': ensure(mute, [nodeBg], 4.5),
      // a store error / read-only tab is said on the tinted node itself
      'node-on-err': ensure(p[p.err], [nodeOnFlat], 4.5), 'node-on-warn': ensure(p[p.warn], [nodeOnFlat], 4.5),
      'node-link': ensure(accentInk, [nodeBg, nodeOnFlat], 4.5),
      'map-dash': dark ? rgba(p.text, 0.3) : p.overlay,
      'act-bg': actBg, 'act-mute': ensure(mute, [actFlat], 4.5)
    });
    /* --- the extras layer (Option D phase 7): its panels and the attachment viewer are the
       dialog's paper with option-card rows (the tokens above); a toast is the selection bubble's
       ink (dark on a light theme, crust on a dark one), and an error toast is marked with the
       error colour as it reads on that ink; the read-only tab's band is a warm tint of the
       warning colour across the top of the window, in the text colour, its icon 3:1. --- */
    const bandBg = dark ? over(rgba(p[p.warn], 0.16), p.crust) : mix(p[p.warn], 255, 0.82);
    Object.assign(out, {
      'toast-err': ensure(p[p.err], [bubbleBg], 4.5),
      'band-bg': bandBg,
      'band-fg': ensure(p.text, [bandBg], 4.5),
      'band-icon': ensure(dark ? p[p.warn] : mix(p[p.warn], 0, 0.3), [bandBg], 3)
    });
    /* --- the phase 7 audit: small labels measured on the surface they really sit on (a key cap,
       a chip, the selected row) that were under 4.5. ensure() leaves a colour that already
       clears untouched (every Honey value); the dark mockups' #7f849c key caps and the selected
       row's count are lifted by the least that clears. --- */
    const railKbdFlat = railDark ? over(railFill, railFieldBg) : railFieldBg;
    const railSelFlat = over(railDark ? rgba(railText, 0.07) : raised, railBg);
    const chipFlat = over(out['chip-bg'], sheet);
    const escFlat = dark ? over(fill1, sheet) : sheet;                 // set-esc-bg (transparent on light)
    Object.assign(out, {
      'rail-kbd-fg': ensure(railMute, [railKbdFlat], 4.5),              // ⌘F in the search field
      'rail-count-on': ensure(railMute, [railSelFlat], 4.5),            // a selected row's count
      // the chip's quiet words (an attachment's size): on the desk's chip and on the phone's (surface0)
      'chip-mute': ensure(mute, [chipFlat, p.surface0], 4.5),
      'esc-fg': ensure(mute, [escFlat], 4.5),                           // the esc key cap (Settings, panels)
      // the phone's quote text: legacy dim (subtext), lifted where it is under 4.5 (Latte, 4.37)
      'quote-fg': ensure(p.subtext, [sheet], 4.5)
    });
    /* ⌘N on New note: the mockups' translucent ink on a cap tinted with the same ink, made only as
       opaque as it must be to clear 4.5 on that cap (Mocha + peach .72 -> .76; Honey's .82
       already clears). Where even the full ink cannot (a mid-tone accent: the tint pulls the cap
       toward the ink), the cap's tint is lightened, down to none: the label itself clears 4.5. */
    {
      const r2 = (x) => Math.round(x * 100) / 100;
      const fg0 = railDark ? 0.72 : 0.82, bg0 = railDark ? 0.12 : 0.14;
      // 4.6, not 4.5: the cap is composited and rounded to whole levels where it is judged
      const ok = (fa, ba) => contrast(rgba(railPrimaryFg, fa), over(rgba(railPrimaryFg, ba), railPrimaryBg)) >= 4.6;
      let fa = fg0, ba = bg0;
      search: for (ba = bg0; ba >= 0; ba = r2(ba - 0.02)) for (fa = fg0; fa <= 1; fa = r2(fa + 0.02)) if (ok(fa, ba)) break search;
      if (ba < 0) { fa = 1; ba = 0; }
      out['rail-primary-kbd-fg'] = fa >= 1 ? railPrimaryFg : rgba(railPrimaryFg, fa);
      out['rail-primary-kbd-bg'] = rgba(railPrimaryFg, Math.max(0, ba));
    }
    Object.assign(out, selRoles('', dark, { text: p.text, raised: raised, line: line, ink: ink, accentText: accentInk }));
    Object.assign(out, selRoles('rail-', railDark, {
      text: railText, raised: raised, line: railLine, ink: ink, accentText: railAccentText }));
    // folder dots: 3:1 on the rail and the index, where they sit
    p.dots.forEach((k, i) => { out['dot-' + (i + 1)] = ensure(p[k], [railBg, index], 3); });
    return out;
  }

  return {
    PALETTES: PALETTES, ACCENTS: ALL_ACCENTS, INKS: INKS, FONTS: FONTS,
    flavors: function () { return Object.keys(PALETTES); },
    has: has, palette: palette, accentKey: accentKey, roles: roles, dotIndex: dotIndex,
    rgb: rgb, rgba: rgba, hex: hex, mix: mix, parse: parse, over: over,
    luminance: luminance, contrast: contrast, ensure: ensure
  };
});
