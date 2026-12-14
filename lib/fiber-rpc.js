// Minimal JSON-RPC client for a Fiber node (fnn v0.10.1).
// Method names and params follow the fnn RPC reference:
// https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/rpc/README.md

export class RpcError extends Error {
  constructor(message, { code, method } = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.method = method;
  }
}

export class FiberRpc {
  constructor(url, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
    if (!url) throw new Error('Fiber RPC URL is required');
    this.url = url;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
  }

  async call(method, params) {
    const body = { jsonrpc: '2.0', id: this.nextId++, method };
    if (params !== undefined) body.params = params;

    let response;
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new RpcError(`Cannot reach Fiber node at ${this.url}: ${err.message}`, { method });
    }
    if (!response.ok) {
      throw new RpcError(`Fiber node returned HTTP ${response.status} for ${method}`, { method });
    }
    const data = await response.json();
    if (data.error) {
      throw new RpcError(data.error.message || 'Unknown RPC error', { code: data.error.code, method });
    }
    return data.result;
  }

  // Fiber params are a single object inside an array: "params": [{ ... }]
  nodeInfo() { return this.call('node_info'); }
  newInvoice(p) { return this.call('new_invoice', [p]); }
  getInvoice(paymentHash) { return this.call('get_invoice', [{ payment_hash: paymentHash }]); }
  sendPayment(p) { return this.call('send_payment', [p]); }
  getPayment(paymentHash) { return this.call('get_payment', [{ payment_hash: paymentHash }]); }
  listChannels(p = {}) { return this.call('list_channels', [p]); }
}

// list_channels returns state as { state_name: "ChannelReady", ... }.
export function channelStateName(channel) {
  const state = channel?.state;
  return typeof state === 'string' ? state : state?.state_name;
}
