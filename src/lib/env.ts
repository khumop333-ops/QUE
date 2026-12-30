import { z } from 'zod';

import {
  DEFAULT_FEE_CONFIG,
  feeConfigSchema,
  MAX_CENTS,
  type FeeConfig,
} from '@/lib/fees';

const databaseUrlSchema = z.string().min(1).refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'postgresql:' || url.protocol === 'postgres:') &&
      Boolean(url.hostname)
    );
  } catch {
    return false;
  }
});

const cronSecretSchema = z.string().min(32).max(512);
const authSecretSchema = z.string().min(32).max(512);
const yocoSecretSchema = z
  .string()
  .trim()
  .min(12)
  .max(512)
  .regex(/^sk_(test|live)_[^\s]+$/);
const yocoWebhookSecretSchema = z
  .string()
  .trim()
  .min(16)
  .max(512)
  .regex(/^whsec_[^\s]+$/);
// A 32-byte Ed25519 seed encoded as unpadded base64url has 43 characters.
const qrSigningSecretSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{43}$/)
  .refine((value) => value !== 'A'.repeat(43));

function nonNegativeIntegerEnv(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().nonnegative().max(max));
}

function positiveIntegerEnv(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().positive().max(max));
}

function boundedIntegerEnv(min: number, max: number, fallback: number) {
  return z
    .string()
    .trim()
    .min(1)
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .default(fallback);
}

const rateLimitEnvSchema = z.object({
  RATE_LIMIT_MAX_REQUESTS: positiveIntegerEnv(10_000).default(60),
  RATE_LIMIT_WINDOW_SECONDS: positiveIntegerEnv(3_600).default(60),
});

const feeEnvSchema = z.object({
  BOOKING_FEE_RATE_BPS: nonNegativeIntegerEnv(10_000).default(600),
  BOOKING_FEE_FIXED_CENTS: nonNegativeIntegerEnv(MAX_CENTS).default(500),
  VAT_RATE_BPS: nonNegativeIntegerEnv(10_000).default(1_500),
  YOCO_LOCAL_CARD_PERCENTAGE_BPS: nonNegativeIntegerEnv(10_000).default(295),
  YOCO_LOCAL_CARD_FIXED_CENTS: nonNegativeIntegerEnv(MAX_CENTS).default(200),
  YOCO_INTERNATIONAL_CARD_PERCENTAGE_BPS: nonNegativeIntegerEnv(10_000).default(350),
  YOCO_INTERNATIONAL_CARD_FIXED_CENTS: nonNegativeIntegerEnv(MAX_CENTS).default(200),
});

const yocoExpiryEnvSchema = z.object({
  YOCO_CHECKOUT_EXPIRY_SECONDS: boundedIntegerEnv(
    1_800,
    70 * 24 * 60 * 60,
    3_600,
  ),
  // Thirty minutes is Yoco's in-progress payment window. The default adds a
  // five-minute safety buffer before the inventory hold can be released.
  YOCO_PAYMENT_GRACE_SECONDS: boundedIntegerEnv(1_800, 7_200, 2_100),
});

export interface RateLimitConfig {
  maxRequests: number;
  windowSeconds: number;
}

export type PaymentMode = 'test' | 'live';

export interface YocoConfig {
  secretKey: string;
  mode: PaymentMode;
  appUrl: string;
  checkoutExpirySeconds: number;
  paymentGraceSeconds: number;
}

/**
 * Environment parsing deliberately throws a generic error. Zod issues can
 * contain the received value, which must never be logged for database URLs or
 * secrets.
 */
export function getDatabaseUrl(): string {
  const result = databaseUrlSchema.safeParse(process.env.DATABASE_URL);
  if (!result.success) {
    throw new Error('DATABASE_URL is missing or invalid');
  }
  return result.data;
}

export function getCronSecret(): string {
  const result = cronSecretSchema.safeParse(process.env.CRON_SECRET);
  if (!result.success) {
    throw new Error('CRON_SECRET is missing or invalid');
  }
  return result.data;
}

export function getAuthSecret(): string {
  const result = authSecretSchema.safeParse(process.env.AUTH_SECRET);
  if (!result.success) {
    throw new Error('AUTH_SECRET is missing or invalid');
  }
  return result.data;
}

export function getRateLimitConfig(): RateLimitConfig {
  const result = rateLimitEnvSchema.safeParse({
    RATE_LIMIT_MAX_REQUESTS: process.env.RATE_LIMIT_MAX_REQUESTS,
    RATE_LIMIT_WINDOW_SECONDS: process.env.RATE_LIMIT_WINDOW_SECONDS,
  });
  if (!result.success) {
    throw new Error('Rate-limit environment configuration is invalid');
  }

  return {
    maxRequests: result.data.RATE_LIMIT_MAX_REQUESTS,
    windowSeconds: result.data.RATE_LIMIT_WINDOW_SECONDS,
  };
}

export function getFeeConfig(): FeeConfig {
  const environment = feeEnvSchema.safeParse({
    BOOKING_FEE_RATE_BPS: process.env.BOOKING_FEE_RATE_BPS,
    BOOKING_FEE_FIXED_CENTS: process.env.BOOKING_FEE_FIXED_CENTS,
    VAT_RATE_BPS: process.env.VAT_RATE_BPS,
    YOCO_LOCAL_CARD_PERCENTAGE_BPS:
      process.env.YOCO_LOCAL_CARD_PERCENTAGE_BPS,
    YOCO_LOCAL_CARD_FIXED_CENTS: process.env.YOCO_LOCAL_CARD_FIXED_CENTS,
    YOCO_INTERNATIONAL_CARD_PERCENTAGE_BPS:
      process.env.YOCO_INTERNATIONAL_CARD_PERCENTAGE_BPS,
    YOCO_INTERNATIONAL_CARD_FIXED_CENTS:
      process.env.YOCO_INTERNATIONAL_CARD_FIXED_CENTS,
  });
  if (!environment.success) {
    throw new Error('Fee environment configuration is invalid');
  }

  const config = feeConfigSchema.safeParse({
    ...DEFAULT_FEE_CONFIG,
    bookingFeeRateBps: environment.data.BOOKING_FEE_RATE_BPS,
    bookingFeeFixedCents: environment.data.BOOKING_FEE_FIXED_CENTS,
    vatRateBps: environment.data.VAT_RATE_BPS,
    yoco: {
      local_card: {
        percentageBps: environment.data.YOCO_LOCAL_CARD_PERCENTAGE_BPS,
        fixedCents: environment.data.YOCO_LOCAL_CARD_FIXED_CENTS,
      },
      international_card: {
        percentageBps:
          environment.data.YOCO_INTERNATIONAL_CARD_PERCENTAGE_BPS,
        fixedCents: environment.data.YOCO_INTERNATIONAL_CARD_FIXED_CENTS,
      },
    },
  });
  if (!config.success) {
    throw new Error('Fee environment configuration is invalid');
  }

  return config.data;
}

function getYocoSecretKey(): string {
  const result = yocoSecretSchema.safeParse(process.env.YOCO_SECRET_KEY);
  if (!result.success) {
    throw new Error('YOCO_SECRET_KEY is missing or invalid');
  }
  return result.data;
}

export function getYocoMode(): PaymentMode {
  const secretKey = getYocoSecretKey();
  return secretKey.startsWith('sk_live_') ? 'live' : 'test';
}

export function getAppUrl(): string {
  const result = z
    .string()
    .trim()
    .min(1)
    .max(2_048)
    .refine((value) => {
      try {
        const url = new URL(value);
        const localHttp =
          url.protocol === 'http:' &&
          (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
        return (
          (url.protocol === 'https:' || localHttp) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          (url.pathname === '/' || url.pathname === '')
        );
      } catch {
        return false;
      }
    })
    .safeParse(process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL);

  if (!result.success) {
    throw new Error('APP_URL is missing or invalid');
  }
  return new URL(result.data).origin;
}

export function getYocoConfig(): YocoConfig {
  const secretKey = getYocoSecretKey();
  const expiry = yocoExpiryEnvSchema.safeParse({
    YOCO_CHECKOUT_EXPIRY_SECONDS: process.env.YOCO_CHECKOUT_EXPIRY_SECONDS,
    YOCO_PAYMENT_GRACE_SECONDS: process.env.YOCO_PAYMENT_GRACE_SECONDS,
  });
  if (!expiry.success) {
    throw new Error('Yoco expiry environment configuration is invalid');
  }

  const mode = secretKey.startsWith('sk_live_') ? 'live' : 'test';
  const appUrl = getAppUrl();
  if (mode === 'live' && !appUrl.startsWith('https://')) {
    throw new Error('APP_URL must use HTTPS for live Yoco payments');
  }

  return {
    secretKey,
    mode,
    appUrl,
    checkoutExpirySeconds: expiry.data.YOCO_CHECKOUT_EXPIRY_SECONDS,
    paymentGraceSeconds: expiry.data.YOCO_PAYMENT_GRACE_SECONDS,
  };
}

export function getYocoWebhookSecret(): string {
  const result = yocoWebhookSecretSchema.safeParse(
    process.env.YOCO_WEBHOOK_SECRET,
  );
  if (!result.success) {
    throw new Error('YOCO_WEBHOOK_SECRET is missing or invalid');
  }
  return result.data;
}

export function getQrSigningSecret(): string {
  const result = qrSigningSecretSchema.safeParse(
    process.env.QR_SIGNING_SECRET,
  );
  if (!result.success) {
    throw new Error('QR_SIGNING_SECRET is missing or invalid');
  }
  return result.data;
}
