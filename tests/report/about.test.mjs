// The disclaimer in the app is DISCLAIMER.md, word for word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const About = require(path.join(ROOT, 'source-app/noet-about.js'));
// the private tree keeps the public text under public/overlay; the public tree has it at the top
const FILE = ['public/overlay/DISCLAIMER.md', 'DISCLAIMER.md'].map((f) => path.join(ROOT, f)).find(existsSync);

const words = (s) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim();

test('the in-app disclaimer matches DISCLAIMER.md', () => {
  const app = ['# ' + About.TITLE, ...About.SECTIONS.map((s) => s.filter(Boolean).join(' '))].join(' ');
  assert.equal(About.SECTIONS.length, 6);
  assert.equal(words(app), words(readFileSync(FILE, 'utf8')));
});
