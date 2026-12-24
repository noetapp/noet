/* Local web E2E rig (never touches server): a throwaway NODE_ENV=test service on the
 * test port + a static server for source-app/ on the registered local web port
 * (test port list noet.test_web_local, override NOET_WEB_PORT). /sync-config.js is
 * replaced IN FLIGHT with one pointing at the test service and carrying the static
 * test token — the file on disk (and therefore every deploy) never contains it.
 *
 *   node tests/web/e2e-rig.mjs      # runs until killed; prints the URLs
 */
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService, portInUse, ROOT, TOK_A } from '../service/helpers.mjs';

const REG = JSON.parse(readFileSync(process.env.PORT_REGISTRY || new URL('../ports.json', import.meta.url), 'utf8'));
const WEB_PORT = Number(process.env.NOET_WEB_PORT || REG.project_port_blocks.noet.test_web_local);
const APP = path.join(ROOT, 'source-app');
const origin = 'http://127.0.0.1:' + WEB_PORT;

if (await portInUse(WEB_PORT)) { console.error('web port ' + WEB_PORT + ' already in use — refusing'); process.exit(1); }
const svc = await startService({ env: { ALLOWED_ORIGINS: origin + ',http://localhost:' + WEB_PORT } });

// .css matters: a stylesheet served as octet-stream is REFUSED by browsers in standards mode,
// so the page renders unstyled with nothing in the console that reads as a test failure.
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json'
};
const cfg = readFileSync(new URL('../fixtures/sync-config.js', import.meta.url), 'utf8')
  .replace(/serviceUrl:[^\n]*,/, ("serviceUrl: '" + svc.url + "'") + ',')
  .replace(/relayUrl:\s*'[^']*'/, "relayUrl: 'http://127.0.0.1:9/disabled', testToken: '" + TOK_A + "'");

const web = http.createServer((req, res) => {
  const u = new URL(req.url, origin);
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/Notes.dc.html';
  const h = { 'Cache-Control': 'no-store' };
  if (p === '/changelog.json') { res.writeHead(200, Object.assign(h, { 'Content-Type': 'application/json' })); return res.end('{}'); }   // What's New: no popup over this harness's library (desk-ui's news: checks own it)
  if (p === '/sync-config.js') { res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.js'] })); return res.end(cfg); }
  const f = path.join(APP, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(APP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, h); return res.end('not found'); }
  res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }));
  res.end(readFileSync(f));
});
web.listen(WEB_PORT, '127.0.0.1', () => {
  console.log('RIG READY web=' + origin + '/Notes.dc.html service=' + svc.url + ' token=' + TOK_A);
});
const bye = async () => { web.close(); await svc.stop(); process.exit(0); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
