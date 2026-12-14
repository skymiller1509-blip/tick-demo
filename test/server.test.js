// End to end over HTTP: the real server in LIVE mode, pointed at two fake Fiber nodes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { configFromEnv, createApp } from '../server.js';
import { mockFiberNode } from './helpers.js';

async function startServer(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body) => {
    const res = await fetch(base + path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined);
    return { status: res.status, data: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('config defaults to mock mode', () => {
  const config = configFromEnv({});
  assert.equal(config.mode, 'mock');
  assert.equal(config.tickSeconds, 10);
  assert.equal(configFromEnv({ TICK_MODE: 'live', TICK_PAY_MODE: 'keysend' }).payMode, 'keysend');
});

test('full call in LIVE mode against fake nodes: create, join, tick, hang up, receipt', async () => {
  let paid = 0n;
  const expert = await mockFiberNode({
    node_info: () => ({ pubkey: '03expert' }),
    new_invoice: (p) => { paid += BigInt(p.amount); return { invoice_address: `fibt-inv-${p.amount}` }; },
    get_invoice: () => ({ status: 'Paid' }),
  });
  let n = 0;
  const client = await mockFiberNode({
    node_info: () => ({ pubkey: '02client' }),
    send_payment: () => ({ payment_hash: `0x${String(++n).padStart(64, '0')}`, status: 'Success', fee: '0x0' }),
    get_payment: (p) => ({ payment_hash: p.payment_hash, status: 'Success', fee: '0x0' }),
    list_channels: () => ({ channels: [{ channel_id: '0x1', state: { state_name: 'ChannelReady' }, local_balance: '0xba43b7400', remote_balance: '0x0' }] }),
  });

  const config = { ...configFromEnv({}), mode: 'live', clientRpc: client.url, expertRpc: expert.url, tickSeconds: 1 };
  const app = createApp(config);
  const server = await startServer(app.handler);

  assert.equal((await server.call('/api/config')).data.mode, 'live');
  const created = await server.call('/api/sessions', { expertName: 'Ada', topic: 'Calculus', ratePerMinuteCkb: '60' });
  assert.equal(created.status, 200);
  const id = created.data.id;
  await server.call(`/api/sessions/${id}/join`, { role: 'expert' });
  const joined = await server.call(`/api/sessions/${id}/join`, { role: 'client' });
  assert.equal(joined.data.status, 'live');
  assert.equal(joined.data.balance.client, '500.0000');

  await new Promise((resolve) => setTimeout(resolve, 1100));
  await app.sessions.tickDue();
  const ended = await server.call(`/api/sessions/${id}/hangup`, { role: 'expert' });

  assert.equal(ended.data.status, 'ended');
  assert.ok(ended.data.payments.length >= 1);
  assert.ok(ended.data.payments.every((p) => p.expertConfirmed === true));
  assert.equal(BigInt(Math.round(Number(ended.data.paid) * 1e8)), paid); // receipt matches invoices issued
  assert.equal((await server.call('/api/mock/fail-next', {})).status, 404); // demo control is mock-only

  await server.close();
  await expert.close();
  await client.close();
});

test('API errors are clear', async () => {
  const app = createApp({ ...configFromEnv({}), mode: 'mock' });
  const server = await startServer(app.handler);
  assert.equal((await server.call('/api/sessions/missing')).status, 404);
  const bad = await server.call('/api/sessions', { ratePerMinuteCkb: '-5' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Invalid CKB amount/);
  assert.equal((await server.call('/../server.js')).status, 404);
  await server.close();
});
