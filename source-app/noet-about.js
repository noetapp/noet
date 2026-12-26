/* About using noet: the disclaimer, shown on first run and from Settings > About & help.
   The words are DISCLAIMER.md's (tests/report/about.test.mjs keeps the two the same). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.NoetAbout = factory(); root.NoetAbout.start(root); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SEEN = 'noet.disclaimerSeen';
  const TITLE = 'About using noet';
  /* [heading, the term, the plain-words line] */
  const SECTIONS = [
    ['No warranty.',
      'noet is provided "as is", without warranty of any kind, express or implied, including fitness for a particular purpose. There is no guarantee that it works, keeps working, or meets your needs.',
      'In other words: it\'s a side project we\'re sharing because it might be useful to you too.'],
    ['No support.',
      'No support, maintenance or updates are promised. You can report a problem or suggest an idea with "Report a problem" in Settings, or by email to noet.support@gmail.com; reports are read, but there is no commitment to reply, fix or respond within any timeframe.',
      'We do read them, though. Good ideas have a way of showing up in the next version.'],
    ['Your data and backups.',
      'Your data is stored on your own device, and you are solely responsible for backing it up. Software can fail, and an update, a bug or a mistake could damage or delete your data. We do not keep copies of your data and cannot recover it.',
      'noet can save backups and export everything as one zip. Copy those somewhere safe and you\'re covered.'],
    ['Sync and the public relay.',
      'When you turn on sync, changes are encrypted on your device before they leave it, and the relay stores data it cannot read. The public relay may be slow, unavailable, changed or discontinued at any time, with or without notice, and usage limits may apply. You may run your own relay instead; a self-hosted copy is run entirely by you, and these same terms apply to the software.',
      'We\'ll do our best to keep the lights on, but it\'s run on a hobby budget.'],
    ['Limitation of liability.',
      'To the fullest extent permitted by law, the authors are not liable for any direct, indirect or consequential loss or damage, including loss of data, arising from your use of, or inability to use, noet.',
      ''],
    ['', 'By using noet, you accept these terms.', 'Thanks for trying it. We hope it makes your day a little easier.']
  ];

  const CSS = '.tk-about-back{position:fixed;inset:0;z-index:2147482000;display:flex;align-items:center;justify-content:center;padding:calc(env(safe-area-inset-top,0px) + 12px) calc(env(safe-area-inset-right,0px) + 12px) calc(env(safe-area-inset-bottom,0px) + 12px) calc(env(safe-area-inset-left,0px) + 12px);box-sizing:border-box;background:var(--scrim,rgba(8,8,14,.7));}'
    + '.tk-about{box-sizing:border-box;width:min(580px,100%);max-height:100%;display:flex;flex-direction:column;background:var(--sheet-bg,#1e1e2e);color:var(--text,#cdd6f4);border:1px solid var(--line-2,#45475a);border-radius:16px;font-size:13.5px;font-family:var(--appfont,-apple-system,BlinkMacSystemFont,system-ui,sans-serif);line-height:1.5;}'
    + '.tk-about h2{margin:0;padding:18px 22px 6px;font-size:19px;}.tk-about-body{overflow:auto;padding:0 22px;min-height:0;}.tk-about-body p{margin:10px 0;}.tk-about-body em{display:block;opacity:.75;}'
    + '.tk-about-row{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;padding:12px 22px 18px;}'
    + '.tk-about button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid var(--line-2,#45475a);background:transparent;color:inherit;cursor:pointer;}';

  let win = null, shown = null;

  function open(opts) {
    if (shown) return shown;
    const doc = win.document, first = !!(opts && opts.first), opener = doc.activeElement;
    const el = (tag, props, kids) => { const e = doc.createElement(tag); Object.assign(e, props || {}); for (const k of kids || []) e.append(k); return e; };
    const body = el('div', { className: 'tk-about-body', tabIndex: 0 }, SECTIONS.map(([head, term, plain]) => {
      const p = el('p', {}, head ? [el('strong', { textContent: head }), ' ' + term] : [term]);
      if (plain) p.append(el('em', { textContent: plain }));
      return p;
    }));
    const report = el('button', { type: 'button', textContent: 'Report a problem…', className: 'tk-about-report' });
    const ok = el('button', { type: 'button', textContent: first ? 'Got it' : 'Close', className: 'tk-about-ok' });
    const box = el('div', { className: 'tk-about' }, [el('h2', { textContent: TITLE }), body, el('div', { className: 'tk-about-row' }, first ? [ok] : [report, ok])]);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', TITLE);
    const back = el('div', { className: 'tk-about-back' }, [el('style', { textContent: CSS }), box]);
    /* keys stay in the dialog: none may reach the note or the app's shortcuts underneath */
    const onKey = (e) => {
      e.stopImmediatePropagation();
      if (e.key === 'Escape') { e.preventDefault(); done(); }
      else if (e.key === 'Tab') {
        const list = Array.from(box.querySelectorAll('.tk-about-body, button'));
        const i = list.indexOf(doc.activeElement);
        e.preventDefault();
        list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length].focus();
      } else if (!back.contains(e.target)) { e.preventDefault(); ok.focus(); }
    };
    function done() {
      try { win.localStorage.setItem(SEEN, '1'); } catch (e) { /* storage blocked: it shows again */ }
      back.remove();
      shown = null;
      win.removeEventListener('keydown', onKey, true);
      if (opener && opener.isConnected && opener.focus) opener.focus();
    }
    ok.addEventListener('click', done);
    report.addEventListener('click', () => { done(); if (win.NoetReport) win.NoetReport.open(); });
    win.addEventListener('keydown', onKey, true);
    doc.body.appendChild(back);
    ok.focus();
    shown = box;
    return box;
  }

  function start(w) {
    win = w;
    w.addEventListener('DOMContentLoaded', () => {
      let seen = null;
      try { seen = w.localStorage.getItem(SEEN); } catch (e) { /* show it */ }
      if (seen !== '1') open({ first: true });
    });
  }

  return { SEEN, TITLE, SECTIONS, open, start };
});
