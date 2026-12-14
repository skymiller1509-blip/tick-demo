// Call sessions and the meter.
// The meter only runs while both people are in the call. Every `tickSeconds`
// it pays for the seconds used since the last payment. On hang-up it freezes
// the clock and pays the last few seconds, so nobody pays for time not used.

import { randomBytes } from 'node:crypto';
import { ckbToShannons, costForSeconds, formatCkb, shannonsToCkb } from './money.js';

const MAX_RATE = ckbToShannons('10000');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clean = (text, max) => String(text || '').trim().slice(0, max);

export class Sessions {
  constructor({ payer, tickSeconds = 10, lowBalanceTicks = 3, presenceSeconds = 15, now = () => Date.now() }) {
    this.payer = payer;
    this.tickSeconds = tickSeconds;
    this.presenceSeconds = presenceSeconds;
    this.lowBalanceTicks = lowBalanceTicks;
    this.now = now;
    this.all = new Map();
  }

  create({ expertName, topic, ratePerMinuteCkb }) {
    const rate = ckbToShannons(ratePerMinuteCkb);
    if (rate <= 0n || rate > MAX_RATE) throw new Error('Rate must be between 0 and 10000 CKB per minute');
    const session = {
      id: randomBytes(5).toString('hex'),
      expertName: clean(expertName, 60) || 'Expert',
      topic: clean(topic, 120) || 'Video call',
      rate,
      status: 'waiting', // waiting -> live <-> paused -> ending -> ended
      joined: { expert: false, client: false },
      createdAt: this.now(),
      startedAt: null,
      endedAt: null,
      endedBy: null,
      endReason: null,
      lastSeen: { expert: null, client: null },
      liveMs: 0,
      liveSince: null,
      nextTickAt: null,
      paid: 0n,
      unpaid: 0n,
      payments: [],
      notice: null,
      balance: null,
      busy: false,
    };
    this.all.set(session.id, session);
    return session;
  }

  get(id) {
    const session = this.all.get(id);
    if (!session) throw new Error('Session not found');
    return session;
  }

  seconds(session) {
    const running = session.status === 'live' ? this.now() - session.liveSince : 0;
    return Math.floor((session.liveMs + running) / 1000);
  }

  async join(id, role) {
    const session = this.get(id);
    if (role !== 'expert' && role !== 'client') throw new Error('Role must be expert or client');
    if (session.status === 'ended' || session.status === 'ending') return session;
    session.joined[role] = true;
    session.lastSeen[role] = this.now();
    if (role === 'client') {
      await this.refreshBalance(session).catch((err) => {
        session.notice = { type: 'error', text: `Cannot read channel balance: ${err.message}` };
      });
    }
    if (session.status === 'waiting' && session.joined.expert && session.joined.client) {
      this.startClock(session);
    }
    return session;
  }

  startClock(session) {
    session.status = 'live';
    session.liveSince = this.now();
    session.startedAt = session.startedAt ?? session.liveSince;
    session.nextTickAt = session.liveSince + this.tickSeconds * 1000;
  }

  stopClock(session) {
    if (session.status === 'live') session.liveMs += this.now() - session.liveSince;
    session.liveSince = null;
  }

  pause(session, text) {
    this.stopClock(session);
    session.status = 'paused';
    session.notice = { type: 'error', text };
  }

  resume(id) {
    const session = this.get(id);
    if (session.status !== 'paused') return session;
    session.notice = null;
    this.startClock(session);
    return session;
  }

  // Each browser polls about once a second; that doubles as a heartbeat.
  seen(id, role) {
    const session = this.get(id);
    if (session.joined[role]) session.lastSeen[role] = this.now();
    return session;
  }

  // Called by the server loop every second: ends calls where someone vanished
  // (closed the tab, lost connection), then pays for sessions whose tick is due.
  async tickDue() {
    const cutoff = this.now() - this.presenceSeconds * 1000;
    const gone = [...this.all.values()].filter((s) => s.status === 'live' || s.status === 'paused')
      .map((s) => [s, ['expert', 'client'].find((r) => s.lastSeen[r] !== null && s.lastSeen[r] < cutoff)])
      .filter(([, role]) => role);
    await Promise.all(gone.map(([s, role]) => this.hangup(s.id, role, 'lost connection')));
    const due = [...this.all.values()].filter(
      (s) => s.status === 'live' && !s.busy && this.now() >= s.nextTickAt,
    );
    await Promise.all(due.map((s) => this.tick(s.id)));
  }

  async tick(id) {
    const session = this.get(id);
    if (session.status !== 'live' || session.busy) return session;
    session.busy = true;
    try {
      const seconds = this.seconds(session);
      const amount = costForSeconds(session.rate, seconds) - session.paid;
      if (amount <= 0n) return session;

      const balance = await this.refreshBalance(session);
      if (!balance.ready) {
        this.pause(session, 'No open Fiber channel between client and expert. Open one, then resume.');
        return session;
      }
      if (balance.local < amount) {
        this.pause(session, 'Insufficient channel balance. Top up the channel, then resume.');
        return session;
      }
      const left = balance.local - amount;
      const lowLine = costForSeconds(session.rate, this.tickSeconds * this.lowBalanceTicks);
      session.notice = left < lowLine
        ? { type: 'warning', text: `Low balance: about ${Math.floor(Number(left * 60n / session.rate))} s left.` }
        : null;

      await this.payAndRecord(session, amount, seconds);
    } catch (err) {
      this.pause(session, `Payment failed: ${err.message}. The call is paused until a payment goes through.`);
    } finally {
      session.busy = false;
      session.nextTickAt = this.now() + this.tickSeconds * 1000;
    }
    return session;
  }

  async payAndRecord(session, amount, seconds) {
    const memo = `Tick ${session.id} #${session.payments.length + 1} (${seconds}s)`;
    const result = await this.payer.pay(amount, memo);
    session.paid += amount;
    session.payments.push({ n: session.payments.length + 1, seconds, amount, at: this.now(), ...result });
    await this.refreshBalance(session).catch(() => {});
  }

  async hangup(id, role, reason = 'hung up') {
    const session = this.get(id);
    if (session.status === 'ended' || session.status === 'ending') return session;
    const wasStarted = session.startedAt !== null;
    this.stopClock(session);
    session.status = 'ending';
    session.endedAt = this.now();
    session.endedBy = role;
    session.endReason = reason;
    while (session.busy) await sleep(50); // let an in-flight tick finish

    const seconds = Math.floor(session.liveMs / 1000);
    const amount = costForSeconds(session.rate, seconds) - session.paid;
    if (wasStarted && amount > 0n) {
      try {
        await this.payAndRecord(session, amount, seconds);
      } catch (err) {
        session.unpaid = amount;
        session.notice = { type: 'error', text: `Final payment failed: ${err.message}` };
      }
    }
    session.status = 'ended';
    return session;
  }

  async refreshBalance(session) {
    session.balance = await this.payer.balance();
    return session.balance;
  }

  // JSON-safe view for the browser.
  view(id) {
    const s = this.get(id);
    const ckb = (v) => shannonsToCkb(v, 4);
    return {
      id: s.id,
      expertName: s.expertName,
      topic: s.topic,
      ratePerMinute: formatCkb(s.rate),
      status: s.status,
      joined: s.joined,
      seconds: this.seconds(s),
      paid: ckb(s.paid),
      unpaid: ckb(s.unpaid),
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      endedBy: s.endedBy,
      endReason: s.endReason,
      notice: s.notice,
      tickSeconds: this.tickSeconds,
      balance: s.balance && {
        ready: s.balance.ready,
        client: ckb(s.balance.local),
        expert: ckb(s.balance.remote),
        channelId: s.balance.channelId,
      },
      payments: s.payments.map((p) => ({
        n: p.n,
        seconds: p.seconds,
        amount: ckb(p.amount),
        hash: p.hash,
        expertConfirmed: p.expertConfirmed,
        at: p.at,
      })),
    };
  }
}
