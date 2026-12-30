import assert from 'node:assert/strict';
import test from 'node:test';

import { publicQuoteSchema } from '../src/lib/public-events';
import { quoteMatchesOrder } from '../src/lib/quote-contract';
import { parseYocoRedirectUrl } from '../src/lib/yoco-redirect';

const quote = {
  subtotalCents: 10_000,
  bookingFeeCents: 1_100,
  gatewayFeeEstimateCents: 569,
  totalCents: 11_669,
};
const order = { ...quote };

test('quote and reserved order must match before payment', () => {
  assert.equal(quoteMatchesOrder(quote, order), true);
  assert.equal(quoteMatchesOrder(quote, { ...order, totalCents: 1 }), false);
  assert.equal(
    quoteMatchesOrder(quote, { ...order, gatewayFeeEstimateCents: 1 }),
    false,
  );
});

test('public quote input cannot supply prices, fees, totals, or buyer IDs', () => {
  const parsed = publicQuoteSchema.parse({
    eventId: '11111111-1111-4111-8111-111111111111',
    items: [
      {
        tierId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        quantity: 2,
        unitPriceCents: 1,
      },
    ],
    totalCents: 1,
    buyerId: '22222222-2222-4222-8222-222222222222',
  });
  assert.equal('totalCents' in parsed, false);
  assert.equal('buyerId' in parsed, false);
  assert.equal('unitPriceCents' in parsed.items[0], false);
});

test('Yoco redirects require HTTPS and a Yoco hostname', () => {
  assert.equal(
    parseYocoRedirectUrl('https://checkout.yoco.com/checkout_123'),
    'https://checkout.yoco.com/checkout_123',
  );
  for (const value of [
    'http://checkout.yoco.com/checkout_123',
    'https://yoco.com.evil.example/checkout_123',
    'https://evil.example/checkout_123',
    'not a URL',
  ]) {
    assert.throws(() => parseYocoRedirectUrl(value));
  }
});
