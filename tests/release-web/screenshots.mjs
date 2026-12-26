/* Retake the README screenshots from a clean browser profile and invented notes.
 *   NOET_URL=http://localhost:<port> node tests/release-web/screenshots.mjs
 * (a running container; PLAYWRIGHT_FROM as in check.mjs) */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const BASE = process.env.NOET_URL;
if (!BASE) { console.error('set NOET_URL to a running noet'); process.exit(2); }
const OUT = path.join(ROOT, 'docs/guide/images');

const li = (xs) => '<ul>' + xs.map((x) => '<li>' + x + '</li>').join('') + '</ul>';
const FOLDERS = [['d1', 'Garden'], ['d2', 'Projects'], ['d3', 'Kitchen']];
const NOTES = [
  ['d2', 'Rain barrel build', '<div>Two barrels under the back gutter, linked at the base so they fill together.</div><div><br></div><h2>Parts</h2>' +
    li(['2 × 200 L food-grade barrels', 'Downpipe diverter', '1 in. bulkhead fittings and a ball valve', 'Mosquito mesh for the lid']) +
    '<h2>Order of work</h2><ol><li>Level two rows of blocks</li><li>Drill the bulkhead holes, deburr, seal</li><li>Join the barrels, then cut the downpipe last</li></ol>' +
    '<blockquote>A full barrel weighs about 200 kg. Do not stand it on soil.</blockquote><div>Overflow goes to the bed by the fence:</div><pre><code>roof 18 m² × 10 mm rain ≈ 180 L</code></pre>'],
  ['d1', 'What to sow in spring', li(['Peas, outdoors once the soil crumbles', 'Tomatoes, indoors on the sill', 'Lettuce every three weeks'])],
  ['d3', 'Flatbread, no oven', '<div>300 g flour, 180 g yoghurt, pinch of salt. Rest 20 minutes, then a very hot dry pan.</div>'],
  ['d2', 'Shed shelving', li(['Measure the back wall', 'Cut four uprights'])],
  ['d1', 'Compost notes', '<div>More browns than greens. Turn it on Sundays.</div>'],
  ['d3', 'Shopping', li(['Lemons', 'Oats', 'Coffee beans'])]
];

async function shot(browser, name, viewport, flavor) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1.5, serviceWorkers: 'block' });
  await context.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  const page = await context.newPage();
  await page.goto(BASE + '/Notes.dc.html');
  await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted);
  await page.evaluate(({ FOLDERS, NOTES, flavor }) => {
    const now = Date.now(), app = window.__noetApp;
    const notes = NOTES.map(([folder, title, html], i) => ({ id: 'demo' + i, folder, title, html, updated: now - i * 3600e3 * 7, archived: false }));
    app.setState({ folders: FOLDERS.map(([id, name]) => ({ id, name, parent: null })), notes: notes.concat(app.state.notes.filter((n) => n.id === 'clipboard')),
      activeId: 'demo0', tabs: ['demo0', 'demo1'], flavor, indexRows: 'line' }, () => app.loadEditor(true));
  }, { FOLDERS, NOTES, flavor });
  const no = page.locator('#__x-offer .no');
  if (await no.waitFor({ timeout: 4000 }).then(() => true, () => false)) await no.click();
  if (viewport.width < 700) await page.locator('.tk-listitem').first().click();
  await page.mouse.move(viewport.width - 5, viewport.height - 5);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, name) });
  await context.close();
}

const browser = await chromium.launch();
await shot(browser, 'desktop-dark.png', { width: 1280, height: 800 }, 'mocha');
await shot(browser, 'desktop-light.png', { width: 1280, height: 800 }, 'latte');
await shot(browser, 'phone.png', { width: 390, height: 780 }, 'mocha');
await browser.close();
console.log('screenshots written to docs/guide/images');
