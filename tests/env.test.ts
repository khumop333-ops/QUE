import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getFeeConfig,
  getQrSigningSecret,
  getRateLimitConfig,
  getYocoConfig,
  getYocoMode,
} from '../src/lib/env';

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('fee environment values are validated and applied server-side', () => {
  const names = [
    'BOOKING_FEE_RATE_BPS',
    'BOOKING_FEE_FIXED_CENTS',
    'VAT_RATE_BPS',
  ] as const;
  const previous = names.map((name) => [name, process.env[name]] as const);

  try {
    process.env.BOOKING_FEE_RATE_BPS = '700';
    process.env.BOOKING_FEE_FIXED_CENTS = '750';
    process.env.VAT_RATE_BPS = '1500';
    const config = getFeeConfig();
    assert.equal(config.bookingFeeRateBps, 700);
    assert.equal(config.bookingFeeFixedCents, 750);
    assert.equal(config.vatRateBps, 1500);

    process.env.BOOKING_FEE_RATE_BPS = 'not-a-number';
    assert.throws(() => getFeeConfig(), /Fee environment configuration/);
    process.env.BOOKING_FEE_RATE_BPS = '';
    assert.throws(() => getFeeConfig(), /Fee environment configuration/);
  } finally {
    for (const [name, value] of previous) restoreEnv(name, value);
  }
});

test('Yoco environment derives test/live mode and validates expiry windows', () => {
  const names = [
    'YOCO_SECRET_KEY',
    'APP_URL',
    'NEXT_PUBLIC_APP_URL',
    'YOCO_CHECKOUT_EXPIRY_SECONDS',
    'YOCO_PAYMENT_GRACE_SECONDS',
  ] as const;
  const previous = names.map((name) => [name, process.env[name]] as const);
  try {
    process.env.YOCO_SECRET_KEY = 'sk_test_example_secret';
    process.env.APP_URL = 'https://cue.example';
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.YOCO_CHECKOUT_EXPIRY_SECONDS;
    delete process.env.YOCO_PAYMENT_GRACE_SECONDS;
    assert.equal(getYocoMode(), 'test');
    assert.deepEqual(getYocoConfig(), {
      secretKey: 'sk_test_example_secret',
      mode: 'test',
      appUrl: 'https://cue.example',
      checkoutExpirySeconds: 3_600,
      paymentGraceSeconds: 2_100,
    });

    process.env.YOCO_SECRET_KEY = 'sk_live_example_secret';
    assert.equal(getYocoMode(), 'live');
    process.env.YOCO_CHECKOUT_EXPIRY_SECONDS = '1799';
    assert.throws(() => getYocoConfig(), /Yoco expiry environment/);
    process.env.YOCO_SECRET_KEY = 'not-a-yoco-key';
    assert.throws(() => getYocoMode(), /YOCO_SECRET_KEY/);
  } finally {
    for (const [name, value] of previous) restoreEnv(name, value);
  }
});

test('Yoco fee overrides and QR key validation stay server-side', () => {
  const names = [
    'YOCO_LOCAL_CARD_PERCENTAGE_BPS',
    'YOCO_LOCAL_CARD_FIXED_CENTS',
    'QR_SIGNING_SECRET',
  ] as const;
  const previous = names.map((name) => [name, process.env[name]] as const);
  try {
    process.env.YOCO_LOCAL_CARD_PERCENTAGE_BPS = '300';
    process.env.YOCO_LOCAL_CARD_FIXED_CENTS = '250';
    process.env.QR_SIGNING_SECRET =
      'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA';
    const config = getFeeConfig();
    assert.equal(config.yoco.local_card.percentageBps, 300);
    assert.equal(config.yoco.local_card.fixedCents, 250);
    assert.equal(getQrSigningSecret().length, 43);
    process.env.QR_SIGNING_SECRET = 'not-a-valid-key';
    assert.throws(() => getQrSigningSecret(), /QR_SIGNING_SECRET/);
  } finally {
    for (const [name, value] of previous) restoreEnv(name, value);
  }
});

test('rate-limit environment values have safe defaults and bounds', () => {
  const maxName = 'RATE_LIMIT_MAX_REQUESTS';
  const windowName = 'RATE_LIMIT_WINDOW_SECONDS';
  const previousMax = process.env[maxName];
  const previousWindow = process.env[windowName];

  try {
    delete process.env[maxName];
    delete process.env[windowName];
    assert.deepEqual(getRateLimitConfig(), {
      maxRequests: 60,
      windowSeconds: 60,
    });

    process.env[maxName] = '0';
    assert.throws(() => getRateLimitConfig(), /Rate-limit environment/);
  } finally {
    restoreEnv(maxName, previousMax);
    restoreEnv(windowName, previousWindow);
  }
});
