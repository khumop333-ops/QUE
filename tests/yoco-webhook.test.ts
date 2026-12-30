import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';

import { POST } from '../src/app/api/webhooks/yoco/route';
import {
  getWebhookCheckoutReference,
  parseYocoWebhookEnvelope,
  verifyYocoWebhookSignature,
  WebhookVerificationError,
} from '../src/lib/yoco-webhook';

const secret = `whsec_${Buffer.from('cue-test-webhook-secret').toString('base64')}`;
const nowMs = 1_700_000_000_000;
const timestamp = String(Math.floor(nowMs / 1000));
const rawBody = JSON.stringify({
  id: 'evt_123',
  type: 'payment.succeeded',
  createdDate: '2023-11-14T22:13:20.000Z',
  payload: { metadata: { checkoutId: 'checkout_123' } },
});

function headers(body = rawBody, time = timestamp): Headers {
  const id = 'msg_123';
  const signature = createHmac('sha256', Buffer.from('cue-test-webhook-secret'))
    .update(`${id}.${time}.${body}`, 'utf8')
    .digest('base64');
  return new Headers({
    'webhook-id': id,
    'webhook-timestamp': time,
    'webhook-signature': `v1,not-valid v1,${signature}`,
  });
}

test('Yoco webhook signatures verify the raw body and accept versioned signature lists', () => {
  assert.doesNotThrow(() =>
    verifyYocoWebhookSignature(headers(), rawBody, secret, nowMs),
  );
  assert.throws(
    () =>
      verifyYocoWebhookSignature(
        headers(),
        `${rawBody} `,
        secret,
        nowMs,
      ),
    WebhookVerificationError,
  );
});

test('Yoco webhook timestamps outside three minutes are rejected', () => {
  const oldTimestamp = String(Math.floor(nowMs / 1000) - 181);
  assert.throws(
    () =>
      verifyYocoWebhookSignature(
        headers(rawBody, oldTimestamp),
        rawBody,
        secret,
        nowMs,
      ),
    /WEBHOOK_TIMESTAMP_INVALID/,
  );
});

test('webhook envelopes expose only documented checkout references', () => {
  const event = parseYocoWebhookEnvelope(rawBody);
  assert.deepEqual(getWebhookCheckoutReference(event), {
    checkoutId: 'checkout_123',
  });
  const expired = parseYocoWebhookEnvelope(
    JSON.stringify({
      id: 'evt_expired',
      type: 'checkout.expired',
      createdDate: '2023-11-14T22:13:20.000Z',
      payload: { clientReferenceId: '11111111-1111-4111-8111-111111111111' },
    }),
  );
  assert.deepEqual(getWebhookCheckoutReference(expired), {
    orderId: '11111111-1111-4111-8111-111111111111',
  });
  const nested = parseYocoWebhookEnvelope(
    JSON.stringify({
      id: 'evt_nested',
      type: 'refund.succeeded',
      createdDate: '2023-11-14T22:13:20.000Z',
      payload: { payload: { metadata: { checkoutId: 'checkout_nested' } } },
    }),
  );
  assert.deepEqual(getWebhookCheckoutReference(nested), {
    checkoutId: 'checkout_nested',
  });
});

test('the webhook route rejects an invalid signature before opening a database', async () => {
  const previous = process.env.YOCO_WEBHOOK_SECRET;
  process.env.YOCO_WEBHOOK_SECRET = secret;
  try {
    const response = await POST(
      new Request('https://cue.example/api/webhooks/yoco', {
        method: 'POST',
        headers: {
          'webhook-id': 'msg_123',
          'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
          'webhook-signature': 'v1,invalid',
        },
        body: rawBody,
      }),
    );
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'WEBHOOK_SIGNATURE_INVALID');
  } finally {
    if (previous === undefined) delete process.env.YOCO_WEBHOOK_SECRET;
    else process.env.YOCO_WEBHOOK_SECRET = previous;
  }
});
