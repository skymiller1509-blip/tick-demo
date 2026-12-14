import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ckbToShannons, costForSeconds, formatCkb, fromHex, shannonsToCkb, toHex } from '../lib/money.js';

test('CKB <-> shannons is exact', () => {
  assert.equal(ckbToShannons('500'), 50_000_000_000n);
  assert.equal(ckbToShannons('0.00000001'), 1n);
  assert.equal(ckbToShannons('6.5'), 650_000_000n);
  assert.equal(shannonsToCkb(150_000_000n), '1.5000');
  assert.equal(formatCkb(ckbToShannons('6')), '6');
  assert.equal(formatCkb(ckbToShannons('0.25')), '0.25');
  assert.throws(() => ckbToShannons('1.123456789'));
  assert.throws(() => ckbToShannons('-1'));
  assert.throws(() => ckbToShannons('abc'));
});

test('hex matches the Fiber docs examples', () => {
  assert.equal(toHex(ckbToShannons('500')), '0xba43b7400'); // basic-transfer guide
  assert.equal(toHex(ckbToShannons('100')), '0x2540be400');
  assert.equal(fromHex('0xba43b7400'), 50_000_000_000n);
  assert.equal(fromHex(undefined), 0n);
});

test('cost is computed from the total, so ticks add up exactly', () => {
  const rate = ckbToShannons('7'); // does not divide evenly by 60
  let paid = 0n;
  for (let s = 10; s <= 60; s += 10) paid += costForSeconds(rate, s) - paid;
  assert.equal(paid, rate); // one full minute costs exactly the rate
  assert.equal(costForSeconds(ckbToShannons('6'), 10), ckbToShannons('1'));
});
