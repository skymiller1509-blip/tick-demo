import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FiberRpc, RpcError, channelStateName } from '../lib/fiber-rpc.js';
import { mockFiberNode } from './helpers.js';

test('sends JSON-RPC 2.0 with params as [ { ... } ]', async () => {
  const node = await mockFiberNode({
    node_info: () => ({ pubkey: '02abc' }),
    list_channels: () => ({ channels: [] }),
  });
  const rpc = new FiberRpc(node.url);
  assert.deepEqual(await rpc.nodeInfo(), { pubkey: '02abc' });
  await rpc.listChannels({ pubkey: '03def' });

  assert.equal(node.calls[0].jsonrpc, '2.0');
  assert.equal(node.calls[0].method, 'node_info');
  assert.equal(node.calls[0].params, undefined); // node_info takes no params
  assert.deepEqual(node.calls[1].params, [{ pubkey: '03def' }]);
  assert.notEqual(node.calls[0].id, node.calls[1].id);
  await node.close();
});

test('turns a JSON-RPC error into RpcError', async () => {
  const node = await mockFiberNode({
    send_payment: () => { throw new Error('Failed to build route'); },
  });
  const rpc = new FiberRpc(node.url);
  await assert.rejects(rpc.sendPayment({ invoice: 'fibt1...' }), (err) => {
    assert.ok(err instanceof RpcError);
    assert.equal(err.method, 'send_payment');
    assert.match(err.message, /Failed to build route/);
    return true;
  });
  await node.close();
});

test('reports an unreachable node clearly', async () => {
  const rpc = new FiberRpc('http://127.0.0.1:1', { timeoutMs: 1000 });
  await assert.rejects(rpc.nodeInfo(), /Cannot reach Fiber node/);
});

test('reads channel state in either shape', () => {
  assert.equal(channelStateName({ state: { state_name: 'ChannelReady' } }), 'ChannelReady');
  assert.equal(channelStateName({ state: 'ChannelReady' }), 'ChannelReady');
  assert.equal(channelStateName({}), undefined);
});
