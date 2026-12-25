/* Office preview links: a docx whose hyperlink targets javascript: must not run when the
 * preview is opened and the link is clicked. The preview is live DOM on the app's origin.
 *
 *   node tests/web/office-preview-links.mjs      exit 0 = PASS, 1 = a check FAILED, 2 = harness could not run
 *   APP_DIR=/tmp/copy node tests/web/office-preview-links.mjs   run against a copy of source-app
 *   PLAYWRIGHT_FROM=/path/to/package.json        where to resolve playwright from
 *
 * Real Chromium, real input (a locator click), the app's own viewer (window.__noetExtras.Viewer).
 * The docx is built here with the app's own JSZip copy; its libraries are served from source-app.
 */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));

let chromium, JSZip;
try {
  ({ chromium } = require('playwright'));
  JSZip = require(path.join(APP, 'jszip.min.js'));
} catch (e) {
  console.error('harness: could not load playwright or jszip (' + e.message + ')');
  process.exit(2);
}

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(APP, p === '/' ? 'Notes.dc.html' : p);
  if (!f.startsWith(APP) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const zip = new JSZip();
zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdX" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:window.__docxPwned=(window.__docxPwned||0)+1;alert(&quot;docx-js&quot;)" TargetMode="External"/></Relationships>');
zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:hyperlink r:id="rIdX"><w:r><w:t>CLICK-DOCX</w:t></w:r></w:hyperlink></w:p></w:body></w:document>');
const docxBytes = await zip.generateAsync({ type: 'uint8array' });

const results = [];
const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  const dialogs = [];
  ctx.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    if (u.includes('cdn.jsdelivr.net/npm/jszip')) return route.fulfill({ path: path.join(APP, 'jszip.min.js'), contentType: 'application/javascript' });
    if (u.includes('cdn.jsdelivr.net/npm/docx-preview')) return route.fulfill({ path: path.join(APP, 'docx-preview.min.js'), contentType: 'application/javascript' });
    if (u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
    return route.abort();
  });
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__noetExtras, null, { timeout: 30000 });

  await page.evaluate(async (b64) => {
    const bin = atob(b64); const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    await window.__noetExtras.Viewer.show({ id: 'office-links-probe', name: 'evil.docx', type }, new File([arr], 'evil.docx', { type }));
  }, Buffer.from(docxBytes).toString('base64'));
  await page.locator('text=CLICK-DOCX').first().waitFor({ timeout: 20000 });

  const hrefs = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute('href')).filter((h) => /^javascript:/i.test(h)));
  results.push(['docx preview keeps no javascript: href', hrefs.length === 0, `javascript hrefs=${hrefs.length}`]);

  await page.locator('text=CLICK-DOCX').first().click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const flag = await page.evaluate(() => window.__docxPwned || 0);
  results.push(['clicking the docx link runs no script', flag === 0 && !dialogs.includes('docx-js'), `flag=${flag} dialogs=${JSON.stringify(dialogs)}`]);

  /* SVG links carry xlink:href, which a docx cannot produce here: feed the app's scrub directly */
  const svg = await page.evaluate(() => {
    const d = document.createElement('div');
    d.innerHTML = '<svg width="200" height="40"><a xlink:href="javascript:window.__svgPwned=1"><text x="0" y="20">CLICK-SVG</text></a><a href="#x"><set attributeName="href" to="javascript:1"/></a></svg><form action="javascript:1"><button formaction="javascript:1">b</button></form><a href="https://example.com/">ok</a>';
    window.__noetExtras.scrubPreview(d);
    document.body.appendChild(d);
    d.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;background:#fff';
    return { bad: (d.innerHTML.match(/javascript:/gi) || []).length, kept: !!d.querySelector('a[href="https://example.com/"]') };
  });
  await page.locator('text=CLICK-SVG').click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  const svgFlag = await page.evaluate(() => window.__svgPwned || 0);
  results.push(['svg and form script links are removed, https kept', svg.bad === 0 && svg.kept && svgFlag === 0, `left=${svg.bad} kept=${svg.kept} flag=${svgFlag}`]);
  await ctx.close();
} catch (e) {
  console.error('harness error: ' + String(e.message).slice(0, 300));
  await browser.close();
  server.close();
  process.exit(2);
}
await browser.close();
server.close();

let failed = 0;
for (const [name, ok, extra] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${extra})`);
  if (!ok) failed++;
}
console.log(`checks run: ${results.length} (expected 3)`);
if (results.length !== 3) process.exit(2);
process.exit(failed ? 1 : 0);
