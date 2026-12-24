/* POST /att/ticket + ?ticket= auth on GET/HEAD /att. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, call, forgeTicket, TOK_B, USER_A, USER_B } from './helpers.mjs';

let svc;
const Q = '/att?id=ticketAtt1&name=a.txt';

before(async () => {
  svc = await startService();
  assert.equal((await call(svc, 'PUT', Q, { body: 'alice-secret-bytes' })).status, 200);
});
after(() => svc.stop());

async function mint(token) {
  const r = await call(svc, 'POST', '/att/ticket', { token });
  assert.equal(r.status, 200);
  return r.json;
}

test('ticket: mint returns ticket + exp ~24h out', async () => {
  const t = await mint();
  const now = Date.now() / 1000;
  assert.ok(t.exp > now + 23.9 * 3600 && t.exp <= now + 24 * 3600 + 5, 'exp ' + t.exp);
  assert.equal(typeof t.ticket, 'string');
});

test('ticket: valid ticket fetches blob with no bearer (GET and HEAD)', async () => {
  const { ticket } = await mint();
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent(ticket), { token: null });
  assert.equal(r.status, 200);
  assert.equal(r.buf.toString(), 'alice-secret-bytes');
  const h = await call(svc, 'HEAD', Q + '&ticket=' + encodeURIComponent(ticket), { token: null });
  assert.equal(h.status, 200);
});

test('ticket: valid ticket supports Range', async () => {
  const { ticket } = await mint();
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent(ticket), { token: null, headers: { Range: 'bytes=0-4' } });
  assert.equal(r.status, 206);
  assert.equal(r.buf.toString(), 'alice');
});

test('ticket: expired ticket -> 401', async () => {
  const t = forgeTicket(USER_A, Math.floor(Date.now() / 1000) - 5);
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent(t), { token: null });
  assert.equal(r.status, 401);
});

test('ticket: wrong user - forged user swap with the victim MAC -> 401', async () => {
  const { ticket } = await mint(TOK_B);           // bob's genuine ticket
  const [exp, , mac] = ticket.split('.');
  const swapped = exp + '.' + Buffer.from(USER_A).toString('base64url') + '.' + mac;
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent(swapped), { token: null });
  assert.equal(r.status, 401);
});

test('ticket: wrong user - another user\'s valid ticket cannot read alice\'s blob', async () => {
  const { ticket } = await mint(TOK_B);
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent(ticket), { token: null });
  assert.equal(r.status, 404);                    // scoped to bob's own store
});

test('ticket: signed with a different secret -> 401', async () => {
  const t = forgeTicket(USER_A, Math.floor(Date.now() / 1000) + 3600, 'not-the-secret');
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent(t), { token: null });
  assert.equal(r.status, 401);
});

test('ticket: extending exp invalidates the MAC -> 401', async () => {
  const { ticket } = await mint();
  const [exp, u, mac] = ticket.split('.');
  const r = await call(svc, 'GET', Q + '&ticket=' + encodeURIComponent((Number(exp) + 86400) + '.' + u + '.' + mac), { token: null });
  assert.equal(r.status, 401);
});

test('ticket: not accepted on any other route', async () => {
  const { ticket } = await mint();
  for (const [m, p] of [['GET', '/sync?since=0'], ['PUT', Q], ['GET', '/atts/manifest'], ['GET', '/att/status?id=ticketAtt1&name=a.txt']]) {
    const r = await call(svc, m, p + (p.includes('?') ? '&' : '?') + 'ticket=' + encodeURIComponent(ticket), { token: null, body: m === 'PUT' ? 'x' : undefined });
    assert.equal(r.status, 401, m + ' ' + p);
  }
});

test('ticket: minting requires bearer', async () => {
  const r = await call(svc, 'POST', '/att/ticket', { token: null });
  assert.equal(r.status, 401);
});

test('ticket: garbage ticket -> 401', async () => {
  const r = await call(svc, 'GET', Q + '&ticket=abc', { token: null });
  assert.equal(r.status, 401);
});
