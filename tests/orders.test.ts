import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeReservationItems,
  reserveOrderSchema,
} from '../src/lib/orders';
import { getReservationRateLimitKey } from '../src/lib/rate-limit';
import { ReservationValidationError } from '../src/lib/order-errors';

const eventId = '11111111-1111-4111-8111-111111111111';
const tierA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const tierB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const validInput = {
  eventId,
  items: [{ tierId: tierB, quantity: 1 }],
  buyerName: '  Test Buyer  ',
  buyerEmail: '  BUYER@EXAMPLE.COM  ',
  buyerPhone: '+27821234567',
  idempotencyKey: 'reservation-key-123',
  paymentMethod: 'local_card',
} as const;

test('reservation input normalizes buyer data and UUIDs', () => {
  const parsed = reserveOrderSchema.parse({
    ...validInput,
    eventId: eventId.toUpperCase(),
  });

  assert.equal(parsed.eventId, eventId);
  assert.equal(parsed.buyerName, 'Test Buyer');
  assert.equal(parsed.buyerEmail, 'buyer@example.com');
});

test('duplicate tiers are aggregated and sorted for deterministic locking', () => {
  const items = normalizeReservationItems([
    { tierId: tierB, quantity: 2 },
    { tierId: tierA, quantity: 1 },
    { tierId: tierB, quantity: 3 },
  ]);

  assert.deepEqual(items, [
    { tierId: tierA, quantity: 1 },
    { tierId: tierB, quantity: 5 },
  ]);
});

test('client prices and totals are not part of the validated payload', () => {
  const parsed = reserveOrderSchema.parse({
    ...validInput,
    totalCents: 1,
    items: [{ tierId: tierB, quantity: 1, priceCents: 1 }],
  });

  assert.equal('totalCents' in parsed, false);
  assert.equal('priceCents' in parsed.items[0], false);
  assert.equal(parsed.items[0].quantity, 1);
});

test('invalid phone, email, and fractional quantities are rejected', () => {
  assert.throws(() =>
    reserveOrderSchema.parse({ ...validInput, buyerPhone: '0821234567' }),
  );
  assert.throws(() =>
    reserveOrderSchema.parse({ ...validInput, buyerEmail: 'not-an-email' }),
  );
  assert.throws(() =>
    reserveOrderSchema.parse({
      ...validInput,
      items: [{ tierId: tierA, quantity: 1.5 }],
    }),
  );
});

test('reservation rejects payment methods outside Yoco Hosted Checkout', () => {
  assert.throws(() =>
    reserveOrderSchema.parse({ ...validInput, paymentMethod: 'capitec_pay' }),
  );
  assert.throws(() =>
    reserveOrderSchema.parse({ ...validInput, paymentMethod: 'ozow_eft' }),
  );
});

test('aggregated quantity overflow fails explicitly', () => {
  assert.throws(
    () =>
      normalizeReservationItems([
        { tierId: tierA, quantity: Number.MAX_SAFE_INTEGER },
        { tierId: tierA, quantity: 1 },
      ]),
    ReservationValidationError,
  );
});

test('rate-limit keys are stable hashes and do not contain raw IPs', () => {
  const request = new Request('https://cue.example/api/orders/reserve', {
    headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
  });
  const key = getReservationRateLimitKey(request);

  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(key.includes('203.0.113.10'), false);
  assert.equal(key, getReservationRateLimitKey(request));
});
