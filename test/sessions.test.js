import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../lib/sessions.js';
import { MockPayer } from '../lib/payers.js';
import { fakeClock } from './helpers.js';

function setup({ balanceCkb = '200' } = {}) {
  const clock = fakeClock();
  const payer = new MockPayer({ balanceCkb, delayMs: 0 });
  const sessions = new Sessions({ payer, tickSeconds: 10, now: clock.now });
  const session = sessions.create({ expertName: 'Ada', topic: 'Calculus', ratePerMinuteCkb: '6' });
  return { clock, payer, sessions, id: session.id };
}

test('meter waits until both people join', async () => {
  const { clock, sessions, id } = setup();
  await sessions.join(id, 'expert');
  clock.advance(30);
  await sessions.tick(id);
  assert.equal(sessions.view(id).status, 'waiting');
  assert.equal(sessions.view(id).paid, '0.0000'); // an expert alone is never paid

  await sessions.join(id, 'client');
  assert.equal(sessions.view(id).status, 'live');
});

test('pays each tick for the seconds used', async () => {
  const { clock, sessions, id } = setup();
  await sessions.join(id, 'expert');
  await sessions.join(id, 'client');
  clock.advance(10);
  await sessions.tick(id);
  clock.advance(10);
  await sessions.tick(id);
  const view = sessions.view(id);
  assert.equal(view.seconds, 20);
  assert.equal(view.paid, '2.0000'); // 6 CKB/min = 1 CKB per 10 s
  assert.equal(view.payments.length, 2);
  assert.equal(view.balance.client, '198.0000');
  assert.equal(view.balance.expert, '2.0000');
});

test('hang-up stops the clock and pays only the last seconds used', async () => {
  const { clock, sessions, id } = setup();
  await sessions.join(id, 'expert');
  await sessions.join(id, 'client');
  clock.advance(10);
  await sessions.tick(id);
  clock.advance(7);
  await sessions.hangup(id, 'client');
  clock.advance(60); // time after hang-up is free
  await sessions.tick(id);

  const view = sessions.view(id);
  assert.equal(view.status, 'ended');
  assert.equal(view.endedBy, 'client');
  assert.equal(view.seconds, 17);
  assert.equal(view.paid, '1.7000');
  assert.equal(view.payments.length, 2);
});

test('hanging up before the call starts costs nothing', async () => {
  const { sessions, id } = setup();
  await sessions.join(id, 'client');
  await sessions.hangup(id, 'client');
  assert.equal(sessions.view(id).paid, '0.0000');
  assert.equal(sessions.view(id).payments.length, 0);
});

test('a failed payment pauses the call; resume pays what is owed', async () => {
  const { clock, payer, sessions, id } = setup();
  await sessions.join(id, 'expert');
  await sessions.join(id, 'client');
  payer.failNext = true;
  clock.advance(10);
  await sessions.tick(id);

  let view = sessions.view(id);
  assert.equal(view.status, 'paused');
  assert.match(view.notice.text, /Payment failed/);
  clock.advance(120); // paused time is not billed
  assert.equal(sessions.view(id).seconds, 10);

  sessions.resume(id);
  clock.advance(10);
  await sessions.tick(id);
  view = sessions.view(id);
  assert.equal(view.status, 'live');
  assert.equal(view.paid, '2.0000'); // the missed 10 s plus the new 10 s
});

test('low balance warns, then too little balance pauses', async () => {
  const { clock, sessions, id } = setup({ balanceCkb: '3.5' });
  await sessions.join(id, 'expert');
  await sessions.join(id, 'client');
  clock.advance(10);
  await sessions.tick(id);
  assert.equal(sessions.view(id).notice.type, 'warning');
  assert.match(sessions.view(id).notice.text, /Low balance/);

  clock.advance(30); // owes 3 CKB, has 2.5
  await sessions.tick(id);
  const view = sessions.view(id);
  assert.equal(view.status, 'paused');
  assert.match(view.notice.text, /Insufficient channel balance/);
});

test('no open channel pauses with a clear message', async () => {
  const { clock, payer, sessions, id } = setup();
  payer.balance = async () => ({ ready: false, local: 0n, remote: 0n, channelId: null });
  await sessions.join(id, 'expert');
  await sessions.join(id, 'client');
  clock.advance(10);
  await sessions.tick(id);
  assert.match(sessions.view(id).notice.text, /No open Fiber channel/);
});

test('if one side disappears, the call ends and settles', async () => {
  const { clock, sessions, id } = setup();
  await sessions.join(id, 'expert');
  await sessions.join(id, 'client');
  for (let i = 0; i < 3; i++) {
    clock.advance(10);
    sessions.seen(id, 'expert'); // expert keeps polling, client tab was closed
    await sessions.tickDue();
  }
  const view = sessions.view(id);
  assert.equal(view.status, 'ended');
  assert.equal(view.endedBy, 'client');
  assert.equal(view.endReason, 'lost connection');
  assert.equal(view.seconds, 20); // ended at the tick that noticed: 20 s billed, not 30
  assert.equal(view.paid, '2.0000');
});

test('rejects bad input', () => {
  const { sessions } = setup();
  assert.throws(() => sessions.create({ ratePerMinuteCkb: '0' }), /Rate must be/);
  assert.throws(() => sessions.create({ ratePerMinuteCkb: 'ten' }), /Invalid CKB amount/);
  assert.throws(() => sessions.get('nope'), /Session not found/);
});
