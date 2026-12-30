import assert from 'node:assert/strict';
import test from 'node:test';

import { hasCueRefundCorrelation } from '../src/lib/refunds';
import type { WebhookEventInput } from '../src/lib/webhook-store';

const order = { id: 'order-123', orderNumber: 'ORD-123' };
const checkoutId = 'checkout_123';

function refundEvent(metadata: unknown): WebhookEventInput {
  return {
    provider: 'yoco',
    eventId: 'event_123',
    eventType: 'refund.succeeded',
    payload: { metadata },
  };
}

test('refund finalization requires the exact CUE full-refund correlation', () => {
  const metadata = {
    cueRefundKey: 'cue-refund-order-123',
    orderId: order.id,
    orderNumber: order.orderNumber,
    checkoutId,
  };

  assert.equal(
    hasCueRefundCorrelation(refundEvent(metadata), order, checkoutId),
    true,
  );
  const enveloped = refundEvent(undefined);
  enveloped.payload = {
    id: 'event_123',
    type: 'refund.succeeded',
    createdDate: '2026-12-30T12:00:00.000Z',
    payload: { metadata },
  };
  assert.equal(
    hasCueRefundCorrelation(enveloped, order, checkoutId),
    true,
  );
  assert.equal(
    hasCueRefundCorrelation(
      refundEvent({ ...metadata, cueRefundKey: 'cue-refund-other-order' }),
      order,
      checkoutId,
    ),
    false,
  );
  assert.equal(
    hasCueRefundCorrelation(
      refundEvent({ ...metadata, checkoutId: 'checkout_other' }),
      order,
      checkoutId,
    ),
    false,
  );
});

test('missing or malformed refund metadata stays in review', () => {
  for (const metadata of [undefined, null, 'partial', [], {}]) {
    assert.equal(
      hasCueRefundCorrelation(refundEvent(metadata), order, checkoutId),
      false,
    );
  }
});
