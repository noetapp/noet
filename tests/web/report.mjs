/* Report a problem and the disclaimer, in a real browser against staged bundles.
 *   PLAYWRIGHT_FROM=/path/to/package.json node tests/web/report.mjs [chromium,webkit]
 * A source build must send nothing; a build with (test) report settings must send one signed,
 * sealed report to the intake it names, which is answered here. */
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const pw = require('playwright');
const ENGINES = (process.argv[2] || 'chromium,webkit').split(',');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const tmp = mkdtempSync(path.join(os.tmpdir(), 'noet-report-web-'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NOET_REPORT_')));
function stage(name, vars) {
  const dir = path.join(tmp, name);
  execFileSync('bash', [path.join(ROOT, 'scripts/stage-bundle.sh'), dir, 'webtest'], { env: { ...clean, ...vars }, stdio: 'pipe' });
  return dir;
}
async function serve(dir) {
  const server = http.createServer((req, res) => {
    const file = path.join(dir, path.basename(new URL(req.url, 'http://x').pathname) || 'index.html');
    if (!existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: 'http://localhost:' + server.address().port };
}

let passed = 0; const failed = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ok    ' + name); }
  catch (e) { failed.push(name); console.log('  FAIL  ' + name + '\n        ' + String(e && e.message || e).split('\n').slice(0, 8).join('\n        ')); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

async function openApp(browser, base, requests) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.on('request', (r) => { if (!/^(data|blob):/.test(r.url())) requests.push(r.url()); });
  await page.goto(base + '/Notes.dc.html');
  await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && document.querySelector('#ed') && document.querySelector('#ed').innerText.trim());   // the note is in: it is compared below
  return { ctx, page };
}
const openSettings = (page) => page.evaluate(() => window.__noetApp.openSettings());

const source = await serve(stage('source', {}));
const official = await serve(stage('official', {
  NOET_REPORT_ENDPOINT: 'https://intake.test/v1/reports',
  NOET_REPORT_PUBKEY: 'zEm62i+1XCAj+3+9QU8+0nTYtSSXBJhe59dCrljvCjI=',
  NOET_REPORT_HMAC: 'ab'.repeat(32)
}));

for (const engine of ENGINES) {
  const browser = await pw[engine].launch();
  const requests = [];

  await check(engine + ': first run shows the disclaimer once; About shows it again', async () => {
    const { ctx, page } = await openApp(browser, source.url, requests);
    const box = page.getByRole('dialog', { name: 'About using noet' });
    await box.waitFor();
    assert((await box.innerText()).includes('No warranty.'), 'no disclaimer text');
    const before = await page.evaluate(() => document.querySelector('#ed').innerText);
    await page.keyboard.press('x');   // must not reach the note underneath
    assert((await page.evaluate(() => document.querySelector('#ed').innerText)) === before, 'typing reached the note');
    await box.getByRole('button', { name: 'Got it' }).click();
    await page.reload();
    await page.waitForFunction(() => window.__noetApp && document.querySelector('#ed'));
    await page.waitForTimeout(500);
    assert((await box.count()) === 0, 'the disclaimer came back');
    await openSettings(page);
    await page.locator('.dk-aboutlink').click();
    await box.waitFor();
    await page.keyboard.press('Escape');
    assert((await box.count()) === 0, 'Escape did not close About');
    assert((await page.evaluate(() => window.__noetApp.state.settingsOpen)) === true, 'Escape also closed Settings');
    await ctx.close();
  });

  await check(engine + ': a source build offers text to copy and sends nothing', async () => {
    requests.length = 0;
    const { ctx, page } = await openApp(browser, source.url, requests);
    await page.getByRole('button', { name: 'Got it' }).click();
    await openSettings(page);
    await page.locator('.dk-reportlink').click();
    const box = page.getByRole('dialog', { name: 'Report a problem or idea' });
    await box.waitFor();
    await box.locator('textarea[name=notes]').fill('the list jumps');
    const text = await box.locator('textarea[name=text]').inputValue();
    assert(text.includes('the list jumps') && text.startsWith('noet bug report'), 'text: ' + text);
    assert((await box.getByRole('button', { name: 'Send' }).count()) === 0, 'a Send button');
    await box.getByRole('button', { name: 'Copy report text' }).click();
    await box.getByRole('status').filter({ hasText: /Cop/ }).waitFor();
    await page.waitForTimeout(4500);   // past the point an official build loads its reporter
    const away = requests.filter((u) => !u.startsWith(source.url));
    assert(!away.length, 'requests left the app: ' + away.join(' '));
    assert(!requests.some((u) => u.includes('noet-report-kit')), 'the reporter was loaded');
    await ctx.close();
  });

  await check(engine + ': a build with settings shows the screenshot and sends one signed report', async () => {
    const { ctx, page } = await openApp(browser, official.url, requests);
    const posts = [];
    await ctx.route('https://intake.test/**', async (route) => {
      const req = route.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      posts.push({ headers: req.headers(), body: req.postDataBuffer() });
      return route.fulfill({ status: 201, headers: cors, contentType: 'application/json', body: '{"id":"noet-99"}' });
    });
    await page.getByRole('button', { name: 'Got it' }).click();
    await openSettings(page);
    await page.locator('.dk-reportlink').click();
    const box = page.getByRole('dialog', { name: 'Send a report' });
    await box.waitFor();
    assert((await page.evaluate(() => window.__noetApp.state.settingsOpen)) === false, 'Settings stayed open');
    assert((await box.locator('img').count()) === 1, 'no screenshot: ' + (await box.locator('.rpt-shot').innerText()));
    await box.locator('textarea[name=notes]').fill('report from the web test');
    assert(!posts.length, 'sent before Send');
    await box.getByRole('button', { name: 'Send' }).click();
    await box.getByRole('status').filter({ hasText: 'noet-99' }).waitFor();
    assert(posts.length === 1, posts.length + ' posts');
    assert(posts[0].headers['x-report-app'] === 'noet', 'app header');
    assert(/^[0-9a-f]{64}$/.test(posts[0].headers['x-report-signature']), 'signature');
    if (posts[0].body) assert(posts[0].body.subarray(0, 4).toString() === 'RPT1' && !posts[0].body.includes('report from the web test'), 'the body is not sealed');
    await ctx.close();
  });

  await browser.close();
}

source.server.close(); official.server.close();
rmSync(tmp, { recursive: true, force: true });
console.log(`report: ${passed} passed, ${failed.length} failed`);
process.exit(failed.length || !passed ? 1 : 0);
