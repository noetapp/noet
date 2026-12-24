/* #note=<id> (a link from the note menu's "Copy link for agent") opens that note by id: see parseNoteRef / linkFor / controller.handleNote.

   noet://open?q=<text> — open a note by search (iOS; inert on the web, where nothing delivers a URL).

   Why: a background job writes inventory notes with a line like `QR code: https://sf.app/q/SFP12`;
   an iOS Shortcut scans a sticker and opens noet://open?q=<that text>.

   THE MATCHING RULE (one place, tested in tests/openlink/):
     candidates = live notes (not archived, not the ⇄ Clipboard) whose title + ' ' + text contains
                  the query as a literal, case-insensitive substring — the same text the app's
                  search box searches, so what the link shows is what typing the text shows.
     A candidate is a WHOLE-TOKEN match when some occurrence is not glued to more of the same
     token: the character before is not [A-Za-z0-9_/.%-] and the character after is not one (a
     trailing . , ; : ! ? ) ] } > " ' followed by a space or the end is ordinary punctuation).
       exactly ONE whole-token match            -> open that note
       more than one whole-token match          -> show search results for the text
       no whole-token match (none at all, or only
         partial-token hits such as .../SFP12
         for a query ending .../SFP1)           -> show search with the text filled in
     So `.../SFP1` opens the note that holds `.../SFP1` even though `.../SFP12` also contains it,
     and a lone `.../SFP12` is never opened for a scan of `.../SFP1` (a wrong item is worse than
     a visible search).

   Delivery: Capacitor's App plugin gives the URL twice on a cold start (getLaunchUrl + the
   retained appUrlOpen) and once per open while running; both go through handle(). A request that
   arrives before the library has booted is HELD and applied the moment boot finishes (ready()).
   Only the latest held request is kept. Unknown noet:// hosts are ignored (auth-callback is
   not ours: ASWebAuthenticationSession consumes it). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NoetOpenLink = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CLIP_ID = 'clipboard';
  const MAX_Q = 500;
  const SCHEMES = ['noet',
  ];
  const OPEN_URL = new RegExp('^(?:' + SCHEMES.join('|') + '):\\/\\/open\\/?(?:\\?([^#]*))?(?:#.*)?$', 'i');

  /* -> { q } for noet://open?q=…, else null (anything else, an empty q, a bad URL) */
  function parse(url) {
    if (typeof url !== 'string') return null;
    const m = OPEN_URL.exec(url.trim());
    if (!m) return null;
    let q = '';
    try { q = new URLSearchParams(m[1] || '').get('q') || ''; } catch (e) { return null; }
    q = q.trim().slice(0, MAX_Q);
    return q ? { q } : null;
  }

  /* "Copy link for agent": https://<host>/#note=<id>. A note id from a pasted link / a location.hash,
     or null. Ids are the app's own (n<ms>, uuid-ish, 'clipboard'); anything past & # or space is not. */
  function parseNoteRef(s) {
    if (typeof s !== 'string') return null;
    const m = /[#?&]note=([^&#\s]+)/.exec(s);
    if (!m) return null;
    let id = m[1];
    try { id = decodeURIComponent(id); } catch (e) { return null; }
    id = id.trim();
    return id && id !== CLIP_ID ? id : null;
  }
  /* the copy is a tailnet https origin when the app itself is served from one; the work copy
     (noet.online), the iOS shell and file:// fall back to the personal web copy (appUrl, from
     sync config). With no appUrl, an http(s) page links to its own origin; otherwise null. */
  function linkFor(id, loc, profile, appUrl) {
    const l = loc || {};
    /* a work-Mac profile serves the app on loopback http (the local copy IS the copy agents open) */
    const local = /^work-/.test(String(profile || '')) && l.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(l.hostname || '') && l.origin;
    const own = local || (l.protocol === 'https:' && /\.ts\.net$/i.test(l.hostname || '') && l.origin);
    const httpPage = (l.protocol === 'https:' || l.protocol === 'http:') && l.origin;
    const base = own ? l.origin : (appUrl || httpPage || null);
    return base ? base + '/#note=' + encodeURIComponent(id) : null;
  }

  const GLUE = /[A-Za-z0-9_\/.%-]/;
  const TRAIL = /[.,;:!?)\]}>"']/;
  /* does `hay` hold `q` as a whole token? (both already lower case) */
  function wholeToken(hay, q) {
    for (let i = hay.indexOf(q); i >= 0; i = hay.indexOf(q, i + 1)) {
      const before = i === 0 ? '' : hay[i - 1];
      if (before && GLUE.test(before)) continue;
      const j = i + q.length;
      const after = hay[j] || '';
      if (!after || /\s/.test(after) || (TRAIL.test(after) && (!hay[j + 1] || /\s/.test(hay[j + 1])))) return true;
    }
    return false;
  }

  /* notes: the state's notes. textOf(n): lower-case title + ' ' + text. -> { action, id?, hits, whole } */
  function resolve(notes, q, textOf) {
    const lq = String(q).trim().toLowerCase();
    let hits = 0; const whole = [];
    for (const n of notes || []) {
      if (!n || n.archived || n.id === CLIP_ID) continue;
      const hay = textOf(n);
      if (!hay.includes(lq)) continue;
      hits++;
      if (wholeToken(hay, lq)) whole.push(n.id);
    }
    return whole.length === 1 ? { action: 'open', id: whole[0], hits, whole: 1 } : { action: 'search', hits, whole: whole.length };
  }

  /* deps: { notes(), textOf(n), open(id), search(q), log?(o) }. A request made before ready() is held. */
  function controller(deps) {
    let isReady = false, held = null;
    /* a #note=<id> request: open it now, else wait for cloud sync to bring it (deps.schedule, every
       deps.every ms up to deps.tries), else say so quietly */
    function applyNote(id) {
      if (deps.hasNote(id)) { deps.open(id); return; }
      let left = deps.tries == null ? 12 : deps.tries;
      const tick = () => {
        if (deps.hasNote(id)) deps.open(id);
        else if (--left > 0) deps.schedule(tick, deps.every || 1500);
        else deps.missing(id);
      };
      deps.schedule(tick, deps.every || 1500);
    }
    function apply(p) {
      if (p.noteId) { applyNote(p.noteId); return; }
      const r = resolve(deps.notes(), p.q, deps.textOf);
      if (deps.log) deps.log({ q: p.q, action: r.action, id: r.id || null, hits: r.hits, whole: r.whole });
      if (r.action === 'open') deps.open(r.id); else deps.search(p.q);
    }
    return {
      handle(url) {
        const p = parse(url);
        if (!p) return false;
        if (!isReady) { held = p; return true; }
        apply(p); return true;
      },
      /* a pasted link or a location.hash holding #note=<id> */
      handleNote(ref) {
        const id = parseNoteRef(ref);
        if (!id) return false;
        const p = { noteId: id };
        if (!isReady) { held = p; return true; }
        apply(p); return true;
      },
      ready() { isReady = true; const p = held; held = null; if (p) apply(p); },
      get pending() { return !!held; }
    };
  }

  /* wire to the running app (Notes.dc.html componentDidMount). Safe to call on the web. */
  let ctl = null, bootedEarly = false;
  function attach(app) {
    ctl = controller({
      notes: () => app.state.notes,
      textOf: (n) => (n.title || '').toLowerCase() + ' ' + app.searchText(n),
      open: (id) => app.openNote(id),
      search: (q) => app.showSearch(q),
      hasNote: (id) => (app.state.notes || []).some((n) => n.id === id),
      schedule: (fn, ms) => setTimeout(fn, ms),
      missing: () => { const X = window.__noetExtras; if (X && X.UI) X.UI.toast('That linked note is not in this library.', false, 5000); },
      log: (o) => { try { console.log('NOET_OPENLINK ' + JSON.stringify(o)); } catch (e) {} }
    });
    if (bootedEarly) ctl.ready();
    // #note=<id> from "Copy link for agent": taken from the address bar, then the bar is cleared
    const takeHash = () => {
      if (typeof location === 'undefined' || !/note=/.test(location.hash)) return;
      const ok = ctl.handleNote(location.hash);
      if (ok) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }
    };
    takeHash();
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('hashchange', takeHash);
    const C = typeof window !== 'undefined' ? window.Capacitor : null;
    const App = C && C.Plugins && C.Plugins.App;
    if (App && App.addListener) {
      try { App.addListener('appUrlOpen', (e) => { if (e && e.url) ctl.handle(e.url); }); } catch (e) {}
      try { App.getLaunchUrl().then((r) => { if (r && r.url) ctl.handle(r.url); }).catch(() => {}); } catch (e) {}
    }
    return ctl;
  }
  function ready() { bootedEarly = true; if (ctl) ctl.ready(); }

  return { parse, parseNoteRef, linkFor, resolve, wholeToken, controller, attach, ready, handle: (u) => (ctl ? ctl.handle(u) : false), handleNote: (r) => (ctl ? ctl.handleNote(r) : false) };
});
