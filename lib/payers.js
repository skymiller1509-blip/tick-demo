// A "payer" moves money from the client to the expert, one tick at a time.
// LivePayer talks to two real Fiber nodes. MockPayer fakes it for demos.
// Both have the same three methods: info(), balance(), pay(amount, memo).

import { randomBytes } from 'node:crypto';
import { FiberRpc, channelStateName } from './fiber-rpc.js';
import { ckbToShannons, fromHex, toHex } from './money.js';

export class PaymentError extends Error {
  constructor(message, { hash } = {}) {
    super(message);
    this.name = 'PaymentError';
    this.hash = hash;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isReady = (channel) =>
  String(channelStateName(channel) || '').replace(/_/g, '').toLowerCase() === 'channelready';

export class LivePayer {
  // clientRpc: the paying node. expertRpc: the receiving node.
  // mode 'invoice': expert node issues an invoice per tick, client pays it (default).
  // mode 'keysend': client pays the expert's pubkey directly, no invoice.
  constructor({ clientRpc, expertRpc, mode = 'invoice', currency = 'Fibt', pollMs = 500, payTimeoutMs = 20000 }) {
    this.client = clientRpc instanceof FiberRpc ? clientRpc : new FiberRpc(clientRpc);
    this.expert = expertRpc instanceof FiberRpc ? expertRpc : new FiberRpc(expertRpc);
    this.mode = mode;
    this.currency = currency;
    this.pollMs = pollMs;
    this.payTimeoutMs = payTimeoutMs;
    this.expertPubkey = null;
  }

  async info() {
    if (!this.expertPubkey) {
      const [expert, client] = await Promise.all([this.expert.nodeInfo(), this.client.nodeInfo()]);
      this.expertPubkey = expert.pubkey;
      this.clientPubkey = client.pubkey;
    }
    return { kind: 'live', payMode: this.mode, expertPubkey: this.expertPubkey, clientPubkey: this.clientPubkey };
  }

  // The client's spendable balance in its open channel with the expert.
  async balance() {
    await this.info();
    const { channels = [] } = await this.client.listChannels({ pubkey: this.expertPubkey });
    const channel = channels.find(isReady);
    if (!channel) return { ready: false, local: 0n, remote: 0n, channelId: null };
    return {
      ready: true,
      local: fromHex(channel.local_balance),
      remote: fromHex(channel.remote_balance),
      channelId: channel.channel_id,
    };
  }

  async pay(amount, memo) {
    await this.info();
    let sent;
    let invoicePaymentHash = null;
    if (this.mode === 'keysend') {
      sent = await this.client.sendPayment({ target_pubkey: this.expertPubkey, amount: toHex(amount), keysend: true });
    } else {
      const invoice = await this.expert.newInvoice({
        amount: toHex(amount),
        currency: this.currency,
        description: memo,
        expiry: toHex(600), // seconds
      });
      sent = await this.client.sendPayment({ invoice: invoice.invoice_address });
      invoicePaymentHash = sent.payment_hash;
    }

    const result = await this.waitForPayment(sent);
    // Invoice mode: the expert's own node confirms it got paid.
    let expertConfirmed = null;
    if (invoicePaymentHash) {
      const inv = await this.expert.getInvoice(invoicePaymentHash).catch(() => null);
      expertConfirmed = inv ? inv.status === 'Paid' : null;
    }
    return { hash: result.payment_hash, fee: fromHex(result.fee), expertConfirmed };
  }

  // send_payment can return Created/Inflight; poll get_payment until it settles.
  async waitForPayment(sent) {
    let payment = sent;
    const deadline = Date.now() + this.payTimeoutMs;
    while (payment.status !== 'Success') {
      if (payment.status === 'Failed') {
        throw new PaymentError(payment.failed_error || 'Payment failed', { hash: payment.payment_hash });
      }
      if (Date.now() > deadline) {
        throw new PaymentError('Payment timed out', { hash: payment.payment_hash });
      }
      await sleep(this.pollMs);
      payment = await this.client.getPayment(sent.payment_hash);
    }
    return payment;
  }
}

export class MockPayer {
  constructor({ balanceCkb = '200', delayMs = 300 } = {}) {
    this.local = ckbToShannons(balanceCkb);
    this.remote = 0n;
    this.delayMs = delayMs;
    this.failNext = false;
  }

  async info() {
    return { kind: 'mock', payMode: 'mock', expertPubkey: 'mock-expert', clientPubkey: 'mock-client' };
  }

  async balance() {
    return { ready: true, local: this.local, remote: this.remote, channelId: 'mock-channel' };
  }

  async pay(amount) {
    await sleep(this.delayMs);
    const hash = '0x' + randomBytes(32).toString('hex');
    if (this.failNext) {
      this.failNext = false;
      throw new PaymentError('Simulated failure: no route to the expert', { hash });
    }
    if (amount > this.local) throw new PaymentError('Insufficient channel balance', { hash });
    this.local -= amount;
    this.remote += amount;
    return { hash, fee: 0n, expertConfirmed: true };
  }
}
