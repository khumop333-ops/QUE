import assert from 'node:assert/strict';
import test from 'node:test';

import { GET as getConfirmation } from '../src/app/api/orders/[orderId]/confirmation/route';
import { POST as initializePayment } from '../src/app/api/payments/initialize/route';

const orderId = '11111111-1111-4111-8111-111111111111';

test('checkout initialization requires guest authorization before database access', async () => {
  const response = await initializePayment(
    new Request('https://cue.example/api/payments/initialize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId }),
    }),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'CHECKOUT_AUTHORIZATION_REQUIRED');
});

test('checkout initialization does not accept a browser reservation key', async () => {
  const response = await initializePayment(
    new Request('https://cue.example/api/payments/initialize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId, idempotencyKey: 'browser-key' }),
    }),
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
});

test('confirmation returns a generic not-found response without guest authorization', async () => {
  const response = await getConfirmation(
    new Request(`https://cue.example/api/orders/${orderId}/confirmation`),
    { params: Promise.resolve({ orderId }) },
  );
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, 'CONFIRMATION_NOT_FOUND');
});
