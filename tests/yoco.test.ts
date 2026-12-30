import assert from 'node:assert/strict';
import test from 'node:test';

import type { YocoConfig } from '../src/lib/env';
import {
  assertCheckoutMatchesOrder,
  assertCheckoutPaid,
  createYocoCheckout,
  YocoApiError,
  type YocoCheckout,
} from '../src/lib/yoco';

const config: YocoConfig = {
  secretKey: 'sk_test_example_secret',
  mode: 'test',
  appUrl: 'https://cue.example',
  checkoutExpirySeconds: 3_600,
  paymentGraceSeconds: 2_100,
};

const metadata = {
  orderId: '11111111-1111-4111-8111-111111111111',
  orderNumber: 'ORD-123',
};

const checkout: YocoCheckout = {
  id: 'checkout_123',
  amount: 12_345,
  currency: 'ZAR',
  redirectUrl: 'https://checkout.yoco.com/checkout_123',
  paymentId: null,
  status: 'pending',
  processingMode: 'test',
  clientReferenceId: '11111111-1111-4111-8111-111111111111',
  externalId: 'ORD-123',
  metadata,
  expiresAt: '2026-12-30T12:00:00.000Z',
};

test('Yoco checkout creation uses server Bearer auth, ZAR cents, and idempotency', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(JSON.stringify(checkout), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await createYocoCheckout(
    {
      amount: checkout.amount,
      currency: 'ZAR',
      clientReferenceId: checkout.clientReferenceId!,
      externalId: checkout.externalId!,
      expiresAt: checkout.expiresAt!,
      metadata: { orderId: metadata.orderId },
    },
    config,
    'cue-checkout-order-123',
    fetcher,
  );

  assert.equal(result.id, checkout.id);
  assert.equal(capturedUrl, 'https://payments.yoco.com/api/checkouts');
  assert.equal(
    new Headers(capturedInit?.headers).get('authorization'),
    `Bearer ${config.secretKey}`,
  );
  assert.equal(
    new Headers(capturedInit?.headers).get('idempotency-key'),
    'cue-checkout-order-123',
  );
  const body = JSON.parse(String(capturedInit?.body)) as {
    amount: number;
    currency: string;
  };
  assert.equal(body.amount, 12_345);
  assert.equal(body.currency, 'ZAR');
});

test('checkout reconciliation rejects amount, mode, and reference mismatches', () => {
  const order = {
    id: checkout.clientReferenceId!,
    orderNumber: checkout.externalId!,
    totalCents: checkout.amount,
    paymentMode: 'test' as const,
    paymentReference: checkout.id,
  };
  assert.doesNotThrow(() => assertCheckoutMatchesOrder(checkout, order));
  assert.throws(() =>
    assertCheckoutMatchesOrder({ ...checkout, amount: checkout.amount + 1 }, order),
  );
  assert.throws(() =>
    assertCheckoutMatchesOrder(
      { ...checkout, processingMode: 'live' },
      order,
    ),
  );
  assert.throws(() => assertCheckoutPaid(checkout), YocoApiError);
  assert.throws(
    () => assertCheckoutPaid({ ...checkout, status: 'completed', paymentId: null }),
    YocoApiError,
  );
  assert.doesNotThrow(() =>
    assertCheckoutPaid({ ...checkout, status: 'completed', paymentId: 'pay_123' }),
  );
});

test('Yoco client rejects malformed monetary responses without exposing them', async () => {
  const fetcher = (async () =>
    new Response(
      JSON.stringify({ ...checkout, amount: 12.5 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;
  await assert.rejects(
    createYocoCheckout(
      {
        amount: 12_345,
        currency: 'ZAR',
        clientReferenceId: checkout.clientReferenceId!,
        externalId: checkout.externalId!,
        expiresAt: checkout.expiresAt!,
      },
      config,
      'cue-checkout-order-123',
      fetcher,
    ),
    (error: unknown) =>
      error instanceof YocoApiError && error.code === 'YOCO_INVALID_RESPONSE',
  );
});
