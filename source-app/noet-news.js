/* What's New (2026-11-02): the release notes every bundle ships (changelog.json), read for
   Settings › What's New and for the popup on the first launch of a new build.

   THE FILE: {"releases":[{"version","date","features":[...],"fixes":[...]}]}, newest FIRST.
   Versions are dates (YYYY.MM.DD, then .2, .3 for a second cut that day), so releases are
   ordered by their POSITION in the array, never by comparing version strings. The running
   build's version is releases[0].version (scripts/changelog-cut.sh writes it at deploy).

   THE RULE (one place, tested in tests/news/):
     seen = the version this device last showed (state.newsSeen, persisted with the library)
       seen === current              -> nothing
       seen === FRESH                -> store current, no popup (a new install: the boot that
                                        seeded or found an empty store wrote FRESH)
       seen is an older version      -> every release above it, newest first
       seen is empty or not in the   -> the newest release only (everyone on the first build
         list                           with this feature, or an entry long since dropped)
     The version is stored when the popup is SHOWN, so a reload never shows it twice.
     Releases with nothing in them are never shown.

   NEVER BLOCKS BOOT: load() resolves null on a missing, offline, slow or malformed file, and a
   null changelog changes nothing (no popup, the stored version is left as it is).

   THE URL: Notes.dc.html carries <link rel="alternate" id="tk-changelog" href="./changelog.json">
   and both stagers stamp it with the build's ?v= (bundle-files.txt marks changelog.json "v"),
   so each build asks for a URL no older build ever cached. The service worker's cache-first
   branch can then only ever answer with this build's own copy (it is in the precache list). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NoetNews = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FRESH = 'fresh';
  const TIMEOUT_MS = 8000;
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const lines = (a) => Array.isArray(a)
    ? a.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
    : [];

  /* -> [{ version, date, features, fixes }] newest first, or null when the file cannot say what
     build this is (not JSON, no releases, or the first release has no version) */
  function parse(text) {
    let j;
    try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { return null; }
    const list = j && Array.isArray(j.releases) ? j.releases : null;
    if (!list || !list.length) return null;
    const out = [], seen = new Set();
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      const version = r && typeof r.version === 'string' ? r.version.trim() : '';
      if (!version) { if (i === 0) return null; continue; }   // releases[0] IS the build's version
      if (seen.has(version)) continue;
      seen.add(version);
      out.push({ version, date: r && typeof r.date === 'string' ? r.date.trim() : '', features: lines(r.features), fixes: lines(r.fixes) });
    }
    return out;
  }

  const hasNews = (r) => !!(r && (r.features.length || r.fixes.length));

  /* -> null (no changelog: change nothing) or { store, show }: store = the version to save now
     (null = leave it), show = the releases the popup lists (empty = no popup) */
  function decide(releases, seen) {
    if (!releases || !releases.length) return null;
    const cur = releases[0].version;
    if (seen === cur) return { store: null, show: [] };
    if (seen === FRESH) return { store: cur, show: [] };
    const k = seen ? releases.findIndex((r) => r.version === seen) : -1;
    const show = (k > 0 ? releases.slice(0, k) : releases.slice(0, 1)).filter(hasNews);
    return { store: cur, show };
  }

  /* "2026-11-02" -> "November 2, 2026"; anything else is shown as written */
  function fmtDate(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
    if (!m || +m[2] < 1 || +m[2] > 12) return String(d || '');
    return MONTHS[+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1];
  }

  function url() {
    const doc = typeof document !== 'undefined' ? document : null;
    const el = doc && doc.getElementById('tk-changelog');
    return (el && el.href) || './changelog.json';
  }

  /* fetch + parse once per page; resolves null on any failure, never rejects */
  let loading = null;
  function load() {
    if (loading) return loading;
    loading = (async () => {
      let timer = null;
      try {
        const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        if (ac) timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
        const res = await fetch(url(), ac ? { signal: ac.signal } : undefined);
        if (!res || !res.ok) return null;
        return parse(await res.text());
      } catch (e) {
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    return loading;
  }

  return { FRESH, parse, decide, hasNews, fmtDate, url, load, _reset: () => { loading = null; } };
});
