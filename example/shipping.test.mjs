import assert from 'node:assert/strict';
import test from 'node:test';
import { shippingCents } from './shipping.mjs';

test('standard shipping costs $5 for a $20 order', () => {
  assert.equal(shippingCents(2000), 500);
});

test('express shipping costs $15', () => {
  assert.equal(shippingCents(2000, true), 1500);
});

test('invalid amounts are rejected', () => {
  for (const subtotal of [-1, 1.2, '1000', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => shippingCents(subtotal), RangeError);
  }
});
