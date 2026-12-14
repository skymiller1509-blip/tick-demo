import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LivePayer, PaymentError } from '../lib/payers.js';
import { ckbToShannons } from '../lib/money.js';
import { mockFiberNode } from './helpers.js';

const EXPERT_PUBKEY = '03'.padEnd(66, 'e');
const CLIENT_PUBKEY = '02'.padEnd(66, 'c');
const HASH = '0x' + 'ab'.repeat(32);

// Two fake nodes wired like Emily's testnet setup: client pays, expert receives.
async function twoNodes({ paymentStatuses = ['Inflight', 'Success'], failedError } = {}) {
  const statuses = [...paymentStatuses];
  const expert = await mockFiberNode({
    node_info: () => ({ pubkey: EXPERT_PUBKEY }),
    new_invoice: (p) => ({ invoice_address: `fibt${BigInt(p.amount)}1qinvoice`, invoice: {} }),
    get_invoice: () => ({ status: 'Paid' }),
  });
  const client = await mockFiberNode({
    node_info: () => ({ pubkey: CLIENT_PUBKEY }),
    send_payment: () => ({ payment_hash: HASH, status: 'Created', fee: '0x0' }),
    get_payment: () => {
      const status = statuses.shift() ?? 'Success';
      return { payment_hash: HASH, status, fee: '0x3e8', failed_error: status === 'Failed' ? failedError : null };
    },
    list_channels: () => ({
      channels: [
        { channel_id: '0xpending', state: { state_name: 'AwaitingChannelReady' }, local_balance: '0x0', remote_balance: '0x0' },
        { channel_id: '0xready', state: { state_name: 'ChannelReady' }, local_balance: '0xba43b7400', remote_balance: '0x2540be400' },
      ],
    }),
  });
  const close = () => Promise.all([expert.close(), client.close()]);
  return { expert, client, close };
}

test('invoice mode: expert invoices, client pays, waits for Success, expert confirms', async () => {
  const nodes = await twoNodes();
  const payer = new LivePayer({ clientRpc: nodes.client.url, expertRpc: nodes.expert.url, pollMs: 5 });
  const result = await payer.pay(ckbToShannons('1'), 'Tick abc #1 (10s)');

  const invoiceCall = nodes.expert.calls.find((c) => c.method === 'new_invoice');
  assert.deepEqual(invoiceCall.params, [{ amount: '0x5f5e100', currency: 'Fibt', description: 'Tick abc #1 (10s)', expiry: '0x258' }]);
  const sendCall = nodes.client.calls.find((c) => c.method === 'send_payment');
  assert.deepEqual(sendCall.params, [{ invoice: 'fibt1000000001qinvoice' }]);
  const polls = nodes.client.calls.filter((c) => c.method === 'get_payment');
  assert.equal(polls.length, 2); // Inflight, then Success
  assert.deepEqual(polls[0].params, [{ payment_hash: HASH }]);
  assert.deepEqual(nodes.expert.calls.at(-1).params, [{ payment_hash: HASH }]); // get_invoice

  assert.equal(result.hash, HASH);
  assert.equal(result.fee, 1000n);
  assert.equal(result.expertConfirmed, true);
  await nodes.close();
});

test('keysend mode pays the expert pubkey with no invoice', async () => {
  const nodes = await twoNodes({ paymentStatuses: ['Success'] });
  const payer = new LivePayer({ clientRpc: nodes.client.url, expertRpc: nodes.expert.url, mode: 'keysend', pollMs: 5 });
  await payer.pay(ckbToShannons('0.5'), 'memo');

  const sendCall = nodes.client.calls.find((c) => c.method === 'send_payment');
  assert.deepEqual(sendCall.params, [{ target_pubkey: EXPERT_PUBKEY, amount: '0x2faf080', keysend: true }]);
  assert.equal(nodes.expert.calls.some((c) => c.method === 'new_invoice'), false);
  await nodes.close();
});

test('a Failed payment throws PaymentError with the node message', async () => {
  const nodes = await twoNodes({ paymentStatuses: ['Inflight', 'Failed'], failedError: 'no path found' });
  const payer = new LivePayer({ clientRpc: nodes.client.url, expertRpc: nodes.expert.url, pollMs: 5 });
  await assert.rejects(payer.pay(1000n, 'memo'), (err) => {
    assert.ok(err instanceof PaymentError);
    assert.equal(err.message, 'no path found');
    assert.equal(err.hash, HASH);
    return true;
  });
  await nodes.close();
});

test('a payment stuck Inflight times out', async () => {
  const nodes = await twoNodes({ paymentStatuses: Array(1000).fill('Inflight') });
  const payer = new LivePayer({ clientRpc: nodes.client.url, expertRpc: nodes.expert.url, pollMs: 5, payTimeoutMs: 60 });
  await assert.rejects(payer.pay(1000n, 'memo'), /timed out/);
  await nodes.close();
});

test('balance reads the ready channel to the expert', async () => {
  const nodes = await twoNodes();
  const payer = new LivePayer({ clientRpc: nodes.client.url, expertRpc: nodes.expert.url });
  const balance = await payer.balance();
  assert.deepEqual(balance, { ready: true, local: ckbToShannons('500'), remote: ckbToShannons('100'), channelId: '0xready' });
  const listCall = nodes.client.calls.find((c) => c.method === 'list_channels');
  assert.deepEqual(listCall.params, [{ pubkey: EXPERT_PUBKEY }]);
  await nodes.close();
});
