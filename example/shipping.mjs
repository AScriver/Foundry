// All amounts are integer US cents. Standard and express are flat rates.
export function shippingCents(subtotalCents, express = false) {
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 0) {
    throw new RangeError('Subtotal must be a non-negative safe integer in cents');
  }
  return express ? 1500 : 500;
}
