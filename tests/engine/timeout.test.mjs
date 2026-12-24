/* QA 2026-09-23 D1: timedFetch — the no-progress timeout every sync, auth-wrapped and
 * attachment request goes through. A stalled head or a body that stops mid-way must
 * reject (err.timeout), a slow body that keeps moving must NOT, and the engine must treat
 * the timeout as a network error: status 'err', retry, and push once the path heals. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { startService } from '../service/helpers.mjs';
import { device, server } from './helpers.mjs';
import { TOK_A } from '../service/helpers.mjs';

const require = createRequire(import.meta.url);
const E = require('../../source-app/noet-sync-engine.js');

let srv, base, svc;
before(async () => {
  srv = http.createServer((req, res) => {
    if (req.url === '/stall-head') return;                       // accept, never answer
    if (req.url === '/stall-body') { res.writeHead(200); res.write('partial'); return; }   // head, then nothing
    if (req.url === '/slow-body') {                              // 6 chunks, 150 ms apart: total 900 ms > idle 400 ms
      res.writeHead(200); let i = 0;
      const t = setInterval(() => { res.write('x'.repeat(10)); if (++i === 6) { clearInterval(t); res.end(); } }, 150);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + srv.address().port;
  svc = await startService();
});
after(() => { srv.closeAllConnections(); srv.close(); return svc.stop(); });

test('a stalled head rejects with a timeout error', { timeout: 5000 }, async () => {
  const t0 = Date.now();
  await assert.rejects(E.timedFetch(base + '/stall-head', {}, { headMs: 300 }), (e) => e.timeout === true && /network timeout/.test(e.message));
  assert.ok(Date.now() - t0 < 3000);
});

test('a body that stops mid-way rejects — never a short body', { timeout: 5000 }, async () => {
  await assert.rejects(E.timedFetch(base + '/stall-body', {}, { headMs: 1000, idleMs: 300 }), (e) => e.timeout === true);
});

test('a slow body that keeps moving is not timed out (no-progress, not total)', async () => {
  const r = await E.timedFetch(base + '/slow-body', {}, { headMs: 1000, idleMs: 400 });
  assert.equal((await r.text()).length, 60);
});

test('a normal response is returned intact', async () => {
  const r = await E.timedFetch(base + '/ok', {});
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});

test('engine: a stalled transport is a network error — err state, then the note pushes once the path heals', { timeout: 5000 }, async () => {
  const phone = device(svc, 'iPhone');
  let stall = true;
  phone.relaunch({ transport: async (method, path, body) => {
    const url = stall ? base + '/stall-head' : svc.url + path;
    const r = await E.timedFetch(url, { method, headers: Object.assign({ Authorization: 'Bearer ' + TOK_A }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined }, { headMs: 300 });
    let json = null; try { json = await r.json(); } catch (e) {}
    return { status: r.status, json };
  } });
  phone.add({ id: 'to-stalled', title: 'made during a stall', html: 'x' });
  const t0 = Date.now();
  await assert.rejects(phone.sync(), /network timeout/);
  assert.ok(Date.now() - t0 < 3000, 'the stalled cycle ended by itself');
  assert.equal(phone.eng.status.state, 'err');
  assert.equal(phone.note('to-stalled').html, 'x', 'a timeout never touches data');
  stall = false;
  await phone.sync();
  assert.equal((await server(svc)).note('to-stalled').html, 'x');
});
