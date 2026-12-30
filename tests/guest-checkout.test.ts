import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGuestCheckoutCookie,
  getGuestCheckoutAuthorization,
  guestCookieName,
  verifyGuestCheckoutCookie,
} from '../src/lib/guest-checkout';

const orderId = '11111111-1111-4111-8111-111111111111';
const otherOrderId = '22222222-2222-4222-8222-222222222222';
const secret = 'test-only-guest-cookie-secret-with-32-bytes';
const nowMs = Date.parse('2026-12-30T09:00:00.000Z');

function makeCookie(orderIdValue = orderId) {
  return createGuestCheckoutCookie(orderIdValue, 'reservation-key-123', {
    secret,
    nowMs,
    ttlSeconds: 60,
  });
}

test('guest cookie is order-scoped and verifies the original reservation key', () => {
  const cookie = makeCookie();
  assert.equal(cookie.name, guestCookieName(orderId));
  assert.equal(cookie.maxAge, 60);
  assert.equal(
    verifyGuestCheckoutCookie(cookie.value, orderId, secret, nowMs),
    'reservation-key-123',
  );
  assert.equal(
    verifyGuestCheckoutCookie(cookie.value, otherOrderId, secret, nowMs),
    null,
  );
});

test('guest cookie rejects tampering, malformed values, and expiry', () => {
  const cookie = makeCookie();
  const tampered = `${cookie.value.slice(0, -1)}${cookie.value.endsWith('A') ? 'B' : 'A'}`;
  assert.equal(verifyGuestCheckoutCookie(tampered, orderId, secret, nowMs), null);
  assert.equal(verifyGuestCheckoutCookie('not-a-cookie', orderId, secret, nowMs), null);
  assert.equal(
    verifyGuestCheckoutCookie(cookie.value, orderId, secret, nowMs + 60_000),
    null,
  );
});

test('request authorization reads only the matching HTTP cookie', () => {
  const cookie = makeCookie();
  const request = new Request('https://cue.example.com/api/payments/initialize', {
    headers: {
      cookie: `unrelated=value; ${cookie.name}=${cookie.value}`,
    },
  });
  assert.equal(
    getGuestCheckoutAuthorization(request, orderId, secret, nowMs),
    'reservation-key-123',
  );
  assert.equal(
    getGuestCheckoutAuthorization(request, otherOrderId, secret, nowMs),
    null,
  );
});
