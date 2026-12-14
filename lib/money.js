// Amount helpers. Fiber counts CKB in shannons (1 CKB = 100,000,000 shannons)
// and its RPC sends numbers as 0x-prefixed hex strings. BigInt keeps it exact.

export const SHANNONS_PER_CKB = 100_000_000n;

export function ckbToShannons(ckb) {
  const text = String(ckb).trim();
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(text);
  if (!match) throw new Error(`Invalid CKB amount: ${ckb}`);
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] || '').padEnd(8, '0'));
  return whole * SHANNONS_PER_CKB + fraction;
}

export function shannonsToCkb(shannons, decimals = 4) {
  const value = BigInt(shannons);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const whole = abs / SHANNONS_PER_CKB;
  const fraction = (abs % SHANNONS_PER_CKB).toString().padStart(8, '0').slice(0, decimals);
  return decimals > 0 ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

export const toHex = (value) => '0x' + BigInt(value).toString(16);

export function fromHex(value) {
  if (value === null || value === undefined) return 0n;
  return BigInt(value); // BigInt('0x1f') and BigInt(31) both work
}

// What the client owes for `seconds` of call time at `ratePerMinute` shannons.
// Always computed from the total, so per-tick rounding never drifts.
export function costForSeconds(ratePerMinute, seconds) {
  return (BigInt(ratePerMinute) * BigInt(seconds)) / 60n;
}

// "6.00000000" -> "6", "0.25000000" -> "0.25"
export const formatCkb = (shannons) => shannonsToCkb(shannons, 8).replace(/\.?0+$/, '');
