#!/usr/bin/env node
// test-supabase-config — token mode refreshes against the CONFIGURED project and nothing else:
// env, then supabase.json; unconfigured fails with a message. A stub on 127.0.0.1 plays both the
// project and the sync service.
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const supabaseConfig = require('./supabase-config');

let runs = 0, failures = 0;
function eq(actual, expected, label) {
  runs++;
  if (JSON.stringify(actual) === JSON.stringify(expected)) console.log('  ok   ' + label);
  else { failures++; console.log('  FAIL ' + label + '\n         expected: ' + JSON.stringify(expected) + '\n         got:      ' + JSON.stringify(actual)); }
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-mcp-sb-'));
const jwt = (exp) => 'h.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.s';
const seen = [];
const stub = http.createServer((req, res) => {
  seen.push([req.url, req.headers.apikey || req.headers.authorization]);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  if (req.url.startsWith('/auth/v1/token')) return res.end(JSON.stringify({ access_token: 'fresh', refresh_token: 'r2' }));
  res.end(JSON.stringify({ ok: true, rev: 1, notes: [], folders: [] }));
});

/* one list_folders call with an expired session */
function call(extra) {
  const tokenFile = path.join(TMP, 'token.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ access_token: jwt(1), refresh_token: 'r1' }));
  const env = Object.assign({}, process.env, { NOET_SERVICE: 'http://127.0.0.1:' + stub.address().port, NOET_TOKEN_FILE: tokenFile }, extra);
  return new Promise((done, rej) => {
    const c = spawn(process.execPath, [path.join(__dirname, 'index.js')], { env });
    const timer = setTimeout(() => { c.kill(); rej(new Error('no reply')); }, 10000);
    let buf = '';
    c.stdout.on('data', (d) => {
      buf += d;
      const line = buf.split('\n').find((l) => l.includes('"id":2'));
      if (!line) return;
      clearTimeout(timer); c.kill();
      done({ result: JSON.parse(line).result, token: JSON.parse(fs.readFileSync(tokenFile, 'utf8')) });
    });
    const send = (m) => c.stdin.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, m)) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'list_folders', arguments: {} } });
  });
}

(async () => {
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + stub.address().port;
  for (const k of ['NOET_SUPABASE_URL', 'NOET_SUPABASE_ANON_KEY', 'NOET_SUPABASE_FILE', 'NOET_AUTH']) delete process.env[k];

  let r = await call({ NOET_SUPABASE_URL: url + '/', NOET_SUPABASE_ANON_KEY: 'from-env' });
  eq(seen.splice(0), [['/auth/v1/token?grant_type=refresh_token', 'from-env'], ['/sync?since=0', 'Bearer fresh']], 'env: refresh then sync');
  eq(r.token, { refresh_token: 'r2', access_token: 'fresh' }, 'env: rotated token stored');

  const file = path.join(TMP, 'sb.json');
  fs.writeFileSync(file, JSON.stringify({ url, anonKey: 'from-file' }));
  await call({ NOET_SUPABASE_FILE: file });
  eq(seen.splice(0)[0], ['/auth/v1/token?grant_type=refresh_token', 'from-file'], 'file: refresh uses its key');

  r = await call({ NOET_SUPABASE_FILE: path.join(TMP, 'absent.json') });
  eq([r.result.isError, /NOET_SUPABASE_URL/.test(r.result.content[0].text), seen.length], [true, true, 0], 'unconfigured: clear error, no request');
  eq(r.token.refresh_token, 'r1', 'unconfigured: the refresh token is not spent');

  eq(supabaseConfig({}, path.join(__dirname, 'no-such-dir')), null, 'nothing is built in');
  stub.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\nchecks run: ' + runs + ', failures: ' + failures);
  process.exit(failures || runs !== 6 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
