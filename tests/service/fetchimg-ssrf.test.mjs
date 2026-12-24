/* /fetchimg must refuse a DNS NAME that resolves to a private address (e.g. a *.ts.net tailnet
 * name -> 100.64/10), on the request url, on every redirect hop, and on the page's og:image,
 * and must connect to the vetted IP (Host header keeps the name).
 * NOET_TEST_DNS stands in for DNS; NOET_TEST_FETCH_ALLOW_HOSTS exempts the loopback "public"
 * origin so redirects from it to a private name can be exercised. Both honoured only under NODE_ENV=test. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startService, call } from './helpers.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const DNS = { 'pub.example': '127.0.0.1', 'evil.example': '10.0.0.5', 'box.example-tailnet.ts.net': '100.64.1.2', 'v6.example': 'fd00::1' };

async function withOrigin(handler, fn) {
  const hosts = [];
  const origin = await new Promise((resolve) => {
    const s = http.createServer((req, res) => { hosts.push(req.headers.host); handler(req, res, s.address().port); })
      .listen(0, '127.0.0.1', () => resolve(s));
  });
  const svc = await startService({ env: { NOET_TEST_DNS: JSON.stringify(DNS), NOET_TEST_FETCH_ALLOW_HOSTS: 'pub.example' } });
  try { await fn(svc, origin.address().port, hosts); } finally { await svc.stop(); origin.close(); }
}
const fetchimg = (svc, page) => call(svc, 'GET', '/fetchimg?page=' + encodeURIComponent(page));
const html = (res, img) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><head><meta property="og:image" content="' + img + '"></head></html>'); };

test('ssrf: a name resolving to a private v4 / tailnet / ULA v6 address is refused', async () => {
  await withOrigin((req, res) => res.end('x'), async (svc, port, hosts) => {
    for (const name of ['evil.example', 'box.example-tailnet.ts.net', 'v6.example']) {
      const r = await fetchimg(svc, 'http://' + name + ':' + port + '/');
      assert.equal(r.status, 400, name);
    }
    assert.equal(hosts.length, 0, 'nothing connected to the origin');
  });
});

test('ssrf: a public page that redirects to a private-resolving name is refused', async () => {
  await withOrigin((req, res, port) => { res.writeHead(302, { Location: 'http://evil.example:' + port + '/secret' }); res.end(); }, async (svc, port) => {
    const r = await fetchimg(svc, 'http://pub.example:' + port + '/');
    assert.equal(r.status, 400);
  });
});

test('ssrf: an og:image on a private-resolving name is refused', async () => {
  await withOrigin((req, res, port) => html(res, 'http://box.example-tailnet.ts.net:' + port + '/pic.png'), async (svc, port) => {
    const r = await fetchimg(svc, 'http://pub.example:' + port + '/');
    assert.equal(r.status, 400);
  });
});

test('ssrf: an image that redirects to a private-resolving name is refused', async () => {
  await withOrigin((req, res, port) => {
    if (req.url === '/pic.png') { res.writeHead(301, { Location: 'http://evil.example:' + port + '/p.png' }); return res.end(); }
    html(res, '/pic.png');
  }, async (svc, port) => {
    const r = await fetchimg(svc, 'http://pub.example:' + port + '/');
    assert.equal(r.status, 400);
  });
});

test('ssrf: an allowed name still works, via a redirect hop, connecting by pinned IP with the name as Host', async () => {
  await withOrigin((req, res, port) => {
    if (req.url === '/pic.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png); }
    if (req.url === '/start') { res.writeHead(302, { Location: '/' }); return res.end(); }
    html(res, 'http://pub.example:' + port + '/pic.png');
  }, async (svc, port, hosts) => {
    const r = await fetchimg(svc, 'http://pub.example:' + port + '/start');
    assert.equal(r.status, 200);
    assert.equal(Buffer.compare(r.buf, png), 0);
    assert.ok(hosts.length >= 3 && hosts.every((h) => h === 'pub.example:' + port), hosts.join(','));
  });
});
