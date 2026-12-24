/* noet-compact.js — compact (phone) layout controller. Shared by the web copies
   (mobile Safari on :5553) and the iOS shell; see noet iOS plan §12 "Layout" and
   §20 decision 4: single pane (note list OR editor) + slide-out drawer sidebar.

   Inert on desktop: everything keys off matchMedia('(max-width:700px)'). When it
   matches, <html> gets class "tk-compact" plus two attributes that noet-compact.css
   styles against:
     data-tk-pane   = "list" | "editor"   which single pane is visible
     data-tk-drawer = "open" | ""         sidebar drawer state
   and the app gets state.compact=true (renderVals keeps the rail + list mounted).

   Notes.dc.html hooks (all guarded by `window.NoetCompact &&`):
     componentDidMount -> attach(app); link click -> tapOpens(e) / openExternal(href);
     renderVals -> openDrawer() / showList().
   Pane switching wraps the app's own methods (openNote/newNote/toggleArchive) and
   watches setState for a `sel` change (folder picked in the drawer) — no app logic
   is forked here. Row swipe actions (archive / favorite) call toggleArchive and
   toggleNoteFav the same way. */
(function () {
  'use strict';
  var MQ = window.matchMedia ? window.matchMedia('(max-width: 700px)') : null;
  var root = document.documentElement;
  var app = null, scrim = null;
  var lastPointer = '', edFocusedAtDown = false;

  function compact() { return !!(MQ && MQ.matches); }
  function ed() { return document.getElementById('ed'); }
  function blurEditor() {
    var a = document.activeElement;
    if (a && (a.id === 'ed' || a.id === 'title')) a.blur();
  }

  function setPane(p) {
    root.setAttribute('data-tk-pane', p);
    if (p === 'list') blurEditor();
    closeDrawer();
  }
  function openDrawer() { if (compact()) { blurEditor(); root.setAttribute('data-tk-drawer', 'open'); } }
  function closeDrawer() { root.setAttribute('data-tk-drawer', ''); }

  function apply() {
    var on = compact();
    root.classList.toggle('tk-compact', on);
    if (on && !root.getAttribute('data-tk-pane')) root.setAttribute('data-tk-pane', 'list');
    if (!on) closeDrawer();
    if (app && !!app.state.compact !== on) app.setState({ compact: on });
    viewport();
  }

  /* Keep the app box equal to the VISUAL viewport, so the editor toolbar (moved to the
     bottom of the pane by the CSS) sits directly above the software keyboard. In the
     iOS shell the webview itself resizes; in mobile Safari only visualViewport does. */
  function viewport() {
    var vv = window.visualViewport;
    // The DESK on a touch screen (iPad, phase 8) has the same problem: WKWebView keeps
    // innerHeight when the software keyboard opens, so the docked formatting bar at the
    // foot of the 100vh root sat BEHIND the keyboard. While a keyboard is up (and the page
    // is not pinch-zoomed, which also shrinks visualViewport) the desk root is fitted to the
    // visual viewport too: html.tk-deskkb, styled in noet-desk.css.
    var deskKb = !compact() && !!vv && (navigator.maxTouchPoints || 0) > 0 &&
      window.innerHeight - vv.height > 120 && Math.abs((vv.scale || 1) - 1) < 0.01;
    root.classList.toggle('tk-deskkb', deskKb);
    if (deskKb) {
      root.style.setProperty('--tk-vvh', Math.round(vv.height) + 'px');
      root.style.setProperty('--tk-vvt', Math.round(vv.offsetTop) + 'px');
      root.classList.remove('tk-kb');
      if (vv.offsetTop) window.scrollTo(0, 0);
      return;
    }
    if (!compact() || !vv) { root.style.removeProperty('--tk-vvh'); root.style.removeProperty('--tk-vvt'); root.classList.remove('tk-kb'); return; }
    root.style.setProperty('--tk-vvh', Math.round(vv.height) + 'px');
    root.style.setProperty('--tk-vvt', Math.round(vv.offsetTop) + 'px');
    // keyboard up => drop the home-indicator inset under the toolbar
    root.classList.toggle('tk-kb', window.innerHeight - vv.height > 120);
    if (vv.offsetTop) window.scrollTo(0, 0);
  }

  function wrap(name, after) {
    var orig = app[name];
    if (typeof orig !== 'function') return;
    app[name] = function () {
      var r = orig.apply(app, arguments);
      if (compact()) after.apply(null, arguments);
      return r;
    };
  }

  function attach(a) {
    if (app === a) return;
    app = a;
    wrap('openNote', function () { setPane('editor'); });
    wrap('newNote', function () { setPane('editor'); });
    var origArchive = app.toggleArchive;
    if (typeof origArchive === 'function') {
      app.toggleArchive = function (id) {
        var wasActive = id === app.state.activeId;
        var n = app.state.notes.find(function (x) { return x.id === id; });
        var r = origArchive.apply(app, arguments);
        // archiving the open note closes it — go back to the list, not an empty editor
        if (compact() && wasActive && n && !n.archived) setPane('list');
        return r;
      };
    }
    // a folder / smart-list pick in the drawer is a plain setState({sel}); close the
    // drawer and show the list. Opening Settings from the drawer closes it too.
    var ss = app.setState;
    app.setState = function (u, cb) {
      if (compact() && u && typeof u === 'object' && !Array.isArray(u)) {
        if (!swipeG) closeRow();   // a re-render may reuse the row element for another note
        if ('sel' in u && !('notes' in u)) setPane('list');
        else if (u.settingsOpen === true) closeDrawer();
      }
      return ss.call(app, u, cb);
    };
    // the scrim must share the .tk-root stacking context (position:fixed makes one),
    // or it paints over the drawer instead of under it
    var r = document.querySelector('.tk-root');
    if (scrim && r) r.appendChild(scrim);
    apply();
  }

  /* Touch link opening (§12): a tap on a link while the editor is NOT focused opens
     it. Decided from the pointerdown, because the tap itself focuses the editor. */
  function tapOpens(e) {
    if (lastPointer !== 'touch' || edFocusedAtDown) return false;
    var a = e.target && e.target.closest && e.target.closest('a');
    if (!a) return false;
    setTimeout(blurEditor, 0);   // don't leave the keyboard up behind the opened link
    return true;
  }
  function openExternal(href) {
    var Cap = window.Capacitor;
    var B = Cap && Cap.Plugins && Cap.Plugins.Browser;
    if (B && Cap.isNativePlatform && Cap.isNativePlatform()) {   // window.open is a no-op in WKWebView
      B.open({ url: href }).catch(function () {});
      return;
    }
    window.open(href, '_blank', 'noopener');
  }

  document.addEventListener('pointerdown', function (e) {
    lastPointer = e.pointerType || '';
    var el = ed();
    edFocusedAtDown = !!el && document.activeElement === el;
  }, true);

  // drawer: tap the scrim or swipe left to close; swipe right from the left edge of
  // the list pane to open
  var sx = 0, sy = 0, sw = null;
  document.addEventListener('touchstart', function (e) {
    if (!compact() || e.touches.length !== 1) { sw = null; return; }
    var t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    var open = root.getAttribute('data-tk-drawer') === 'open';
    sw = open ? 'close' : (sx < 24 && root.getAttribute('data-tk-pane') === 'list' ? 'open' : null);
  }, { passive: true });
  document.addEventListener('touchend', function (e) {
    if (!sw) return;
    var t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
      if (sw === 'close' && dx < 0) closeDrawer();
      if (sw === 'open' && dx > 0) openDrawer();
    }
    sw = null;
  }, { passive: true });

  /* ---- note-list row swipe (Mail-style) ----
     Swipe LEFT reveals Archive (Unarchive in the Archived view), swipe RIGHT reveals
     Favorite/Unfavorite. A long swipe (> half the row) acts at once; a shorter one
     leaves the row open with a tappable button. Only one row is open; any other tap or
     a scroll closes it (and that tap does nothing else). Direction locks after 10px, so
     a vertical drag stays a scroll (rows are touch-action:pan-y in the CSS). The
     actions call the app's own toggleArchive / toggleNoteFav — persist + sync unchanged.
     The revealed button is a fixed layer covering exactly the gap the row slid out of,
     so no nodes are inserted into React-managed markup. The left 24px stay the drawer's
     edge swipe. */
  var LOCK = 10, OPEN = 88;
  var swipeG = null, openRow = null, layer = null, swallowUntil = 0;

  function rowNote(id) { return app && app.state.notes.find(function (x) { return x.id === id; }); }
  function mkLayer() {
    if (layer) return layer;
    layer = document.createElement('div');
    layer.className = 'tk-swipeact';
    layer.innerHTML = '<button type="button"><span class="tk-ico" aria-hidden="true"></span><span class="tk-swipelbl"></span></button>';
    layer.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (openRow) act(openRow.el, openRow.id, openRow.side);
    });
    (document.querySelector('.tk-root') || document.body).appendChild(layer);
    return layer;
  }
  function sideInfo(id, side) {
    var n = rowNote(id) || {};
    if (side === 'fav') return n.favorite ? ['Unfavorite', 'tk-ico-staroff'] : ['Favorite', 'tk-ico-star'];
    return n.archived ? ['Unarchive', 'tk-ico-unarchive'] : ['Archive', 'tk-ico-archive'];
  }
  // off > 0: row slid right, favorite on the left; off < 0: archive on the right
  function setOffset(el, id, off, anim) {
    var r = el.getBoundingClientRect(), left0 = r.left - (el.__tkOff || 0);   // the row's un-slid position
    el.__tkOff = off;
    el.style.transition = anim ? 'transform .18s ease' : 'none';
    el.style.transform = off ? 'translateX(' + off + 'px)' : '';
    var L = mkLayer();
    if (!off) { L.style.display = 'none'; return; }
    var side = off > 0 ? 'fav' : 'arch', info = sideInfo(id, side), w = Math.abs(off);
    L.style.display = 'flex';
    L.style.transition = anim ? 'left .18s ease, width .18s ease' : 'none';
    L.style.top = r.top + 'px'; L.style.height = r.height + 'px';
    L.style.left = (off > 0 ? left0 : left0 + r.width + off) + 'px'; L.style.width = w + 'px';
    L.setAttribute('data-side', side);
    L.setAttribute('data-full', w > r.width / 2 ? '1' : '');
    L.querySelector('.tk-ico').className = 'tk-ico ' + info[1];
    L.querySelector('.tk-swipelbl').textContent = info[0];
    L.querySelector('button').setAttribute('aria-label', info[0]);
  }
  function closeRow(anim) {
    if (!openRow) return;
    var o = openRow; openRow = null;
    setOffset(o.el, o.id, 0, anim);
  }
  function act(el, id, side) {
    openRow = null;
    setOffset(el, id, 0, false);
    if (!app || !rowNote(id)) return;
    if (side === 'fav') { app.toggleNoteFav(id); return; }
    var wasArchived = !!rowNote(id).archived;
    app.toggleArchive(id);
    var X = window.__noetExtras, UI = X && X.UI;
    if (UI && typeof UI.toast === 'function') {
      var t = UI.toast(wasArchived ? 'Note unarchived' : 'Note archived', false, 5000);
      if (t && t.appendChild) {
        var u = document.createElement('button');
        u.type = 'button'; u.className = 'tk-undo'; u.textContent = 'Undo';
        u.addEventListener('click', function (e) {
          e.stopPropagation(); t.remove();
          var n = rowNote(id); if (n && !!n.archived !== wasArchived) app.toggleArchive(id);
        });
        t.appendChild(u);
      }
    }
  }
  document.addEventListener('touchstart', function (e) {
    swipeG = null;
    // a swallow only guards the click of the touch that set it; a NEW touch is the
    // user's next tap and must never be eaten by a stale window from the last swipe
    swallowUntil = 0;
    if (!compact() || !app || e.touches.length !== 1) return;
    if (layer && layer.contains(e.target)) return;          // the revealed button handles itself
    var row = e.target && e.target.closest && e.target.closest('.tk-listitem[data-tk-id]');
    // a touch anywhere but the open row closes it; if that touch is a TAP it does
    // nothing else (swallowed in endSwipe / below), a swipe on another row proceeds
    var closedOther = false;
    if (openRow && row !== openRow.el) {
      closeRow(true); closedOther = true;
      if (!row) { swallowUntil = Date.now() + 700; return; }
    }
    if (!row || root.getAttribute('data-tk-pane') !== 'list' || root.getAttribute('data-tk-drawer') === 'open') return;
    var t = e.touches[0];
    if (t.clientX < 24 && !openRow) { if (closedOther) swallowUntil = Date.now() + 700; return; }   // left edge = drawer gesture
    var base = openRow ? openRow.off : 0;
    swipeG = { el: row, id: row.getAttribute('data-tk-id'), sx: t.clientX, sy: t.clientY, base: base, cur: base, lock: null, closedOther: closedOther };
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    var g = swipeG; if (!g) return;
    var t = e.touches[0], dx = t.clientX - g.sx, dy = t.clientY - g.sy;
    if (!g.lock) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < LOCK) return;
      g.lock = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
      if (g.lock === 'v') { if (openRow) closeRow(true); if (g.closedOther || g.base) swallowUntil = Date.now() + 700; swipeG = null; return; }
      openRow = null;
    }
    if (e.cancelable) e.preventDefault();
    var w = g.el.getBoundingClientRect().width, off = Math.max(-w, Math.min(w, g.base + dx));
    setOffset(g.el, g.id, off, false);
    g.cur = off;
  }, { passive: false });
  function endSwipe() {
    var g = swipeG; swipeG = null;
    if (!g) return;
    if (!g.lock) {                                           // a tap on the open row closes it
      if (g.base) closeRow(true);
      if (g.base || g.closedOther) swallowUntil = Date.now() + 700;
      return;
    }
    swallowUntil = Date.now() + 700;
    var w = g.el.getBoundingClientRect().width, off = g.cur, side = off > 0 ? 'fav' : 'arch';
    if (Math.abs(off) > w / 2) { act(g.el, g.id, side); return; }
    if (Math.abs(off) > 50) {
      var snap = off > 0 ? OPEN : -OPEN;
      openRow = { el: g.el, id: g.id, off: snap, side: side };
      setOffset(g.el, g.id, snap, true);
      return;
    }
    openRow = null; setOffset(g.el, g.id, 0, true);
  }
  document.addEventListener('touchend', endSwipe, { passive: true });
  document.addEventListener('touchcancel', endSwipe, { passive: true });
  document.addEventListener('click', function (e) {
    if (Date.now() < swallowUntil && !(layer && layer.contains(e.target))) { e.preventDefault(); e.stopPropagation(); swallowUntil = 0; }
  }, true);
  document.addEventListener('scroll', function () { if (openRow && !swipeG) closeRow(true); }, true);

  function mkScrim() {
    if (scrim || !document.body) return;
    scrim = document.createElement('div');
    scrim.className = 'tk-scrim';
    scrim.addEventListener('click', closeDrawer);
    document.body.appendChild(scrim);
  }

  if (MQ) {
    if (MQ.addEventListener) MQ.addEventListener('change', apply); else MQ.addListener(apply);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', viewport);
    window.visualViewport.addEventListener('scroll', viewport);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mkScrim(); apply(); });
  else { mkScrim(); apply(); }

  window.NoetCompact = {
    attach: attach, isCompact: compact,
    showList: function () { setPane('list'); }, showEditor: function () { setPane('editor'); },
    openDrawer: openDrawer, closeDrawer: closeDrawer,
    tapOpens: tapOpens, openExternal: openExternal,
    swipeState: function () { return { open: openRow ? { id: openRow.id, side: openRow.side, off: openRow.off } : null, gesture: !!swipeG }; }
  };
})();
