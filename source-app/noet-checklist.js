/* noet-checklist — checklists in the editor. The whole format is two attributes on an ordinary
   list: <ul data-checklist="1"><li data-check="0|1">. The box is drawn by CSS, so a noet without
   this file shows a bullet list, keeps the text and keeps the attributes. Toggle: click or tap the
   box, or ⌘/Ctrl+Enter on the line. */
'use strict';
(() => {
if (window.NoetChecklist) return;

const ed = () => document.getElementById('ed');
const save = () => { const a = window.__noetApp; if (a) a.queueSave(); };
const elementOf = (node) => (node && node.nodeType === 3 ? node.parentElement : node);
const itemOf = (node) => {
  const el = elementOf(node), li = el && el.closest && el.closest('li'), root = ed();
  return li && root && root.contains(li) && li.parentElement.tagName === 'UL' && li.parentElement.hasAttribute('data-checklist') ? li : null;
};
const caret = () => { const s = window.getSelection(); return s && s.rangeCount && ed() && ed().contains(s.anchorNode) ? s.getRangeAt(0) : null; };
const toggle = (li) => { li.setAttribute('data-check', li.getAttribute('data-check') === '1' ? '0' : '1'); save(); };

/* the attributes follow the structure: every item of a checklist says whether it is done, a list
   indented inside one is a checklist too, and nothing outside one claims to be an item of one */
function normalize(root) {
  root.querySelectorAll('ol[data-checklist]').forEach((l) => l.removeAttribute('data-checklist'));
  root.querySelectorAll('ul[data-checklist] ul').forEach((l) => l.setAttribute('data-checklist', '1'));
  root.querySelectorAll('ul[data-checklist] > li:not([data-check])').forEach((li) => li.setAttribute('data-check', '0'));
  root.querySelectorAll('[data-check]').forEach((el) => {
    const p = el.parentElement;
    if (!(el.tagName === 'LI' && p && p.tagName === 'UL' && p.hasAttribute('data-checklist'))) el.removeAttribute('data-check');
  });
}

/* moving nodes drops the selection: put it back on the same text */
function keepingCaret(fn) {
  const s = window.getSelection(), r = caret();
  const at = r && [r.startContainer, r.startOffset, r.endContainer, r.endOffset];
  fn();
  if (!at || !at[0].isConnected || !at[2].isConnected) return;
  const nr = document.createRange();
  nr.setStart(at[0], at[1]); nr.setEnd(at[2], at[3]);
  s.removeAllRanges(); s.addRange(nr);
}
/* give a run of items in one list their own list of the other kind (a line turned into a checklist
   just under a bullet list is merged into it by the browser: only that line must change) */
function relist(items, checklist) {
  const list = items[0].parentElement;
  if (list.tagName === 'UL' && list.hasAttribute('data-checklist') === checklist) return;
  keepingCaret(() => {
    const mine = document.createElement('ul');
    if (checklist) mine.setAttribute('data-checklist', '1');
    const after = [];
    for (let n = items[items.length - 1].nextSibling; n; n = n.nextSibling) after.push(n);
    list.after(mine);
    items.forEach((li) => mine.appendChild(li));
    if (after.length) { const rest = list.cloneNode(false); mine.after(rest); after.forEach((n) => rest.appendChild(n)); }
    if (!list.querySelector('li')) list.remove();
    /* neighbours of one kind are one list */
    const same = (n) => n && n.tagName === 'UL' && n.hasAttribute('data-checklist') === checklist;
    const prev = mine.previousSibling, next = mine.nextSibling;
    if (same(next)) { while (next.firstChild) mine.appendChild(next.firstChild); next.remove(); }
    if (same(prev)) { while (mine.firstChild) prev.appendChild(mine.firstChild); mine.remove(); }
  });
}
function selectedItems() {
  const r = caret(); if (!r) return [];
  const el = elementOf(r.startContainer), first = el && el.closest('li');
  if (!first || !ed().contains(first)) return [];
  const out = [first];
  for (let li = first.nextElementSibling; li && li.tagName === 'LI' && !r.collapsed && r.intersectsNode(li); li = li.nextElementSibling) out.push(li);
  return out;
}

/* the Checklist command: the line (or selected lines) become items; on an item, plain text again */
function command(done) {
  const root = ed(), r = caret();
  if (!root || !r || (elementOf(r.startContainer).closest('pre'))) return;
  if (itemOf(r.startContainer)) { document.execCommand('insertUnorderedList'); normalize(root); save(); return; }
  let items = selectedItems();
  if (!items.length || items[0].parentElement.tagName === 'OL') { document.execCommand('insertUnorderedList'); items = selectedItems(); }
  if (!items.length) return;
  relist(items, true);
  items.forEach((li) => li.setAttribute('data-check', done ? '1' : '0'));
  normalize(root);
  save();
}
/* the Bulleted list command on an item: an ordinary bullet. False when the caret is on no item. */
function toBullet() {
  const items = selectedItems();
  if (!items.length || !itemOf(items[0])) return false;
  relist(items, false);
  normalize(ed());
  save();
  return true;
}

/* Enter copies the item it splits, tick and all: the new line starts unticked */
function afterInput(e) {
  const root = ed();
  if (!root || e.target !== root || !root.querySelector('[data-checklist],[data-check]')) return;
  if (e.inputType === 'insertParagraph') {
    const r = caret(), li = r && itemOf(r.startContainer), prev = li && li.previousElementSibling;
    if (li && prev) {
      const blank = (x) => !x.textContent && !x.querySelector('img,a');
      (blank(prev) && !blank(li) ? prev : li).setAttribute('data-check', '0');
    }
  }
  normalize(root);
}

/* the item whose box is under the pointer: the padding left of its first line */
function boxAt(target, x, y) {
  const li = itemOf(target);
  if (!li) return null;
  const rect = li.getBoundingClientRect(), style = getComputedStyle(li);
  const pad = parseFloat(style.paddingLeft) || 0, line = Math.max(28, parseFloat(style.lineHeight) || 0);
  return x >= rect.left - 10 && x < rect.left + pad && y >= rect.top - 4 && y <= rect.top + line ? li : null;
}
/* a press on the box must not move the caret (or raise the phone's keyboard) */
document.addEventListener('mousedown', (e) => { if (e.button === 0 && boxAt(e.target, e.clientX, e.clientY)) e.preventDefault(); }, true);
document.addEventListener('click', (e) => {
  const li = e.button === 0 && boxAt(e.target, e.clientX, e.clientY);
  if (li) { e.preventDefault(); toggle(li); }
}, true);
let touch = null;
document.addEventListener('touchstart', (e) => {
  const t = e.touches.length === 1 && e.touches[0];
  const li = t && boxAt(e.target, t.clientX, t.clientY);
  touch = li ? { li, x: t.clientX, y: t.clientY } : null;
}, { capture: true, passive: true });
document.addEventListener('touchend', (e) => {
  const was = touch, t = e.changedTouches[0];
  touch = null;
  if (!was || !t || Math.hypot(t.clientX - was.x, t.clientY - was.y) > 10) return;   // a scroll, not a tap
  e.preventDefault();   // no mouse events and no focus follow
  toggle(was.li);
}, { capture: true, passive: false });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
  const r = caret(), li = r && itemOf(r.startContainer);
  if (li) { e.preventDefault(); e.stopPropagation(); toggle(li); }
}, true);
document.addEventListener('input', afterInput, true);

window.NoetChecklist = { command, toBullet, itemOf, normalize, toggle };
})();
