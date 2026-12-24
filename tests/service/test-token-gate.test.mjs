/* NOET_TEST_TOKENS must be inert unless NODE_ENV=test; tickets need a secret.
 * Instances here run one at a time on the test port. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startService, call, TOK_A } from './helpers.mjs';

async function withService(env, fn) {
  const svc = await startService({ env });
  try { await fn(svc); } finally { await svc.stop(); }
}

test('gate: test tokens rejected when NODE_ENV=production', async () => {
  await withService({ NODE_ENV: 'production' }, async (svc) => {
    assert.equal((await call(svc, 'GET', '/sync?since=0', { token: TOK_A })).status, 401);
    assert.doesNotMatch(svc.log(), /TEST MODE/);
  });
});

test('gate: test tokens rejected when NODE_ENV is unset', async () => {
  await withService({ NODE_ENV: undefined }, async (svc) => {
    assert.equal((await call(svc, 'GET', '/sync?since=0', { token: TOK_A })).status, 401);
  });
});

test('gate: test tokens accepted when NODE_ENV=test (positive control)', async () => {
  await withService({}, async (svc) => {
    assert.equal((await call(svc, 'GET', '/sync?since=0', { token: TOK_A })).status, 200);
    assert.match(svc.log(), /TEST MODE/);
  });
});

test('gate: no ticket secret -> mint 503', async () => {
  await withService({ NOET_ATT_TICKET_SECRET: undefined }, async (svc) => {
    assert.equal((await call(svc, 'POST', '/att/ticket')).status, 503);
  });
});
