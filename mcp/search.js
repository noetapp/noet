'use strict';
/* search_notes matching. A phrase must find the note however the editor happened to space it:
   the note's text carries newlines (<br>, </p>), NBSP characters, &#160; and double spaces, and
   a plain substring test missed "Steve Jobs" in all of those while "Jobs" alone hit.
   Behaviour: whitespace is collapsed on both sides, then
     1. the whole phrase found (title or body) -> match, ranked first;
     2. else every term found somewhere in title+body (AND) -> match, ranked after phrases.
   A single-word query is the same as before (case-insensitive substring). */
const norm = (s) => String(s || '').toLowerCase().replace(/&#160;|&#xa0;/gi, ' ').replace(/[\s ​]+/g, ' ').trim();

/* returns null for no match, else { kind: 'phrase'|'terms', inTitle, idx } where idx indexes the
   ORIGINAL text for a snippet (-1 if the body has no anchor) */
function matchNote(query, title, text) {
  const q = norm(query);
  if (!q) return null;
  const t = norm(title), b = norm(text);
  const inTitle = t.includes(q);
  if (inTitle || b.includes(q)) return { kind: 'phrase', inTitle, idx: anchor(text, q.split(' ')[0]) };
  const terms = q.split(' ');
  const all = t + ' ' + b;
  if (terms.length > 1 && terms.every((w) => all.includes(w))) {
    const first = terms.find((w) => b.includes(w));
    return { kind: 'terms', inTitle: terms.some((w) => t.includes(w)), idx: first ? anchor(text, first) : -1 };
  }
  return null;
}
/* index of the first (case-insensitive) occurrence of a word in the original text, for the snippet */
function anchor(text, word) { return String(text || '').toLowerCase().indexOf(word); }

module.exports = { matchNote, norm };
