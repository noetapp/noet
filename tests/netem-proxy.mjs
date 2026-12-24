#!/usr/bin/env node
/* netem-proxy — a tiny HTTP fault-injection proxy in front of the noet test
 * service, for resume/timeout testing (node suites and the iOS simulator).
 *
 *   node tests/netem-proxy.mjs [--port P] [--target http://127.0.0.1:T]
 *     defaults: port = test port list noet.test_netem_proxy,
 *               target = http://127.0.0.1:<noet.test_service>
 *
 * Fault modes (set per-proxy; `once:true` reverts to pass after one request):
 *   pass                       forward untouched
 *   throttle  {bps}            response body trickled at ~bps bytes/sec
 *   cut       {cutAfter}       drop the connection after N response-body bytes
 *   503                        answer 503 without contacting the target
 *   stall                      accept the request, never answer (client times out)
 *   corrupt   {at}             flip one response-body byte at offset `at` (default 1000)
 *
 * Every log entry gets `status` and `bytes` (response-body bytes actually sent to the
 * client) once the response ends — the resume tests total them per file.
 *
 * Control plane on the same port (never forwarded):
 *   GET  /__netem              -> current mode
 *   POST /__netem  {"mode":"cut","cutAfter":1000,"once":true}
 *
 * Importable: `startProxy({port, target})` -> { url, set(mode), stop() }. */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function startProxy({ port, target }) {
  const t = new URL(target);
  let mode = { mode: 'pass' };
  const log = [];
  const sockets = new Set();

  // optional filters: {method, path} — a mode applies only to matching requests (others pass)
  const take = (req) => { const m = mode; if ((m.method && req.method !== m.method) || (m.path && !req.url.startsWith(m.path))) return { mode: 'pass' }; if (m.once) mode = { mode: 'pass' }; return m; };

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/__netem')) {
      if (req.method === 'POST') {
        let b = '';
        req.on('data', (c) => { b += c; });
        req.on('end', () => {
          try { mode = JSON.parse(b || '{}'); if (!mode.mode) mode.mode = 'pass'; }
          catch (e) { res.writeHead(400); return res.end('bad json'); }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(mode));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ mode, log: log.slice(-50) }));
    }
    const m = take(req);
    const entry = { at: Date.now(), method: req.method, url: req.url, range: req.headers.range || null, mode: m.mode, status: null, bytes: 0 };
    log.push(entry);
    const w = res.write.bind(res);
    res.write = (c, ...rest) => { if (c) entry.bytes += c.length; return w(c, ...rest); };
    res.on('close', () => { entry.end = Date.now(); if (log.onUpdate) log.onUpdate(entry); });
    if (m.mode === '503') {
      req.resume();
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      return res.end('{"ok":false,"error":"netem 503"}');
    }
    if (m.mode === 'stall') { req.resume(); return; }   // hold until the client gives up

    const up = http.request({
      host: t.hostname, port: t.port, method: req.method, path: req.url,
      headers: Object.assign({}, req.headers, { host: t.host })
    }, (ur) => {
      entry.status = ur.statusCode;
      res.writeHead(ur.statusCode, ur.headers);
      let sent = 0;
      if (m.mode === 'corrupt') {
        const at = Number(m.at || 1000);
        ur.on('data', (c) => {
          if (sent <= at && at < sent + c.length) { c = Buffer.from(c); c[at - sent] ^= 0xff; }
          sent += c.length;
          res.write(c);
        });
        ur.on('end', () => res.end());
        return;
      }
      if (m.mode === 'cut') {
        const limit = Number(m.cutAfter || 0);
        ur.on('data', (c) => {
          if (sent >= limit) return;
          const room = limit - sent;
          const piece = c.length > room ? c.subarray(0, room) : c;
          sent += piece.length;
          res.write(piece);
          if (sent >= limit) { ur.destroy(); res.socket && res.socket.destroy(); }
        });
        ur.on('end', () => res.end());
        return;
      }
      if (m.mode === 'throttle') {
        const bps = Math.max(1, Number(m.bps || 65536));
        const tick = 50, per = Math.max(1, Math.floor(bps * tick / 1000));
        const q = [];
        let ended = false;
        const timer = setInterval(() => {
          let budget = per;
          while (budget > 0 && q.length) {
            const c = q[0];
            if (c.length <= budget) { res.write(q.shift()); budget -= c.length; }
            else { res.write(c.subarray(0, budget)); q[0] = c.subarray(budget); budget = 0; }
          }
          if (!q.length) { ur.resume(); if (ended) { clearInterval(timer); res.end(); } }
        }, tick);
        ur.on('data', (c) => { q.push(c); if (q.length > 8) ur.pause(); });
        ur.on('end', () => { ended = true; });
        res.on('close', () => { clearInterval(timer); ur.destroy(); });
        return;
      }
      ur.on('data', (c) => { if (!res.write(c)) { ur.pause(); res.once('drain', () => ur.resume()); } });
      ur.on('end', () => res.end());
      res.on('close', () => ur.destroy());
    });
    up.on('error', () => { if (!res.headersSent) { res.writeHead(502); } res.end(); });
    req.pipe(up);
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      url: 'http://127.0.0.1:' + port,
      log,
      set(m) { mode = typeof m === 'string' ? { mode: m } : m; },
      stop() { for (const s of sockets) s.destroy(); return new Promise((r) => server.close(r)); }
    }));
  });
}

function registryPort(key) {
  const reg = JSON.parse(readFileSync(process.env.PORT_REGISTRY ||
    new URL('../ports.json', import.meta.url), 'utf8'));
  return Number(reg.project_port_blocks.noet[key]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const port = Number(arg('--port') || registryPort('test_netem_proxy'));
  const target = arg('--target') || 'http://127.0.0.1:' + registryPort('test_service');
  startProxy({ port, target }).then((p) => console.log('netem-proxy on ' + p.url + ' -> ' + target));
}
