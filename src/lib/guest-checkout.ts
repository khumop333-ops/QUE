import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { getAuthSecret } from '@/lib/env';

const GUEST_COOKIE_PREFIX = 'cue_guest_';
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const uuidSchema = z.string().uuid();
const payloadSchema = z
  .object({
    v: z.literal(1),
    orderId: z.string().uuid(),
    key: z.string().min(1).max(200),
    exp: z.number().int().positive(),
  })
  .strict();

export interface GuestCheckoutCookie {
  name: string;
  value: string;
  maxAge: number;
}

function assertOrderId(orderId: string): string {
  const parsed = uuidSchema.safeParse(orderId);
  if (!parsed.success) throw new Error('Invalid guest order ID');
  return parsed.data.toLowerCase();
}

export function guestCookieName(orderId: string): string {
  return `${GUEST_COOKIE_PREFIX}${assertOrderId(orderId)}`;
}

function decodeBase64Url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

function sign(encodedPayload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(encodedPayload, 'utf8').digest();
}

/** Create a signed, per-order cookie; the raw reservation key stays out of URLs. */
export function createGuestCheckoutCookie(
  orderId: string,
  key: string,
  options: { secret?: string; nowMs?: number; ttlSeconds?: number } = {},
): GuestCheckoutCookie {
  const normalizedOrderId = assertOrderId(orderId);
  const nowMs = options.nowMs ?? Date.now();
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(nowMs) || !Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error('Invalid guest checkout cookie options');
  }
  const payload = payloadSchema.safeParse({
    v: 1,
    orderId: normalizedOrderId,
    key,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
  });
  if (!payload.success) throw new Error('Invalid guest checkout authorization');

  const encodedPayload = Buffer.from(
    JSON.stringify(payload.data),
    'utf8',
  ).toString('base64url');
  const signature = sign(encodedPayload, options.secret ?? getAuthSecret());
  return {
    name: guestCookieName(normalizedOrderId),
    value: `${encodedPayload}.${signature.toString('base64url')}`,
    maxAge: ttlSeconds,
  };
}

/** Verify a cookie value and return its reservation key, or null if invalid. */
export function verifyGuestCheckoutCookie(
  value: string,
  orderId: string,
  secret = getAuthSecret(),
  nowMs = Date.now(),
): string | null {
  try {
    if (value.length === 0 || value.length > 8_192) return null;
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, encodedSignature] = parts;
    const providedSignature = decodeBase64Url(encodedSignature);
    if (!providedSignature) return null;
    const expectedSignature = sign(encodedPayload, secret);
    if (
      providedSignature.length !== expectedSignature.length ||
      !timingSafeEqual(providedSignature, expectedSignature)
    ) {
      return null;
    }

    const payloadBytes = decodeBase64Url(encodedPayload);
    if (!payloadBytes) return null;
    const payload = payloadSchema.safeParse(
      JSON.parse(payloadBytes.toString('utf8')),
    );
    if (!payload.success) return null;
    if (
      payload.data.orderId.toLowerCase() !== assertOrderId(orderId) ||
      payload.data.exp <= Math.floor(nowMs / 1000)
    ) {
      return null;
    }
    return payload.data.key;
  } catch {
    return null;
  }
}

function cookieValue(
  cookieHeader: string,
  name: string,
): string | null {
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value.length > 0 ? value : null;
  }
  return null;
}

/** Read and verify the per-order guest cookie from an incoming request. */
export function getGuestCheckoutAuthorization(
  request: Request,
  orderId: string,
  secret?: string,
  nowMs = Date.now(),
): string | null {
  const value = cookieValue(
    request.headers.get('cookie') ?? '',
    guestCookieName(orderId),
  );
  if (!value) return null;
  return verifyGuestCheckoutCookie(
    value,
    orderId,
    secret ?? getAuthSecret(),
    nowMs,
  );
}
