import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { Database } from '@/db/index';
import type { RateLimitConfig } from '@/lib/env';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

interface RateLimitRow extends Record<string, unknown> {
  request_count: number | string;
  retry_after_seconds: number | string;
}

/**
 * Return a stable, pseudonymous key for a route/IP pair. Vercel supplies the
 * forwarding headers; the fallback keeps requests limited rather than bypassing
 * the control when the header is absent.
 */
export function getRateLimitKey(request: Request, route: string): string {
  const vercelForwardedFor = request.headers.get('x-vercel-forwarded-for');
  const forwardedFor = request.headers.get('x-forwarded-for');
  const ip =
    vercelForwardedFor?.split(',')[0]?.trim() ||
    forwardedFor?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('cf-connecting-ip')?.trim() ||
    'unknown';

  return createHash('sha256')
    .update(`${route}:${ip}`)
    .digest('hex');
}

export function getReservationRateLimitKey(request: Request): string {
  return getRateLimitKey(request, 'orders/reserve');
}

/**
 * Atomically consume a fixed-window bucket. The upsert row lock makes the
 * counter correct across concurrent function instances; no in-memory state or
 * external rate-limit service is required.
 */
export async function consumeReservationRateLimit(
  database: Database,
  key: string,
  config: RateLimitConfig,
): Promise<RateLimitResult> {
  const result = await database.execute<RateLimitRow>(sql`
    INSERT INTO rate_limit_buckets AS bucket (
      key, window_started_at, request_count, expires_at
    ) VALUES (
      ${key}, NOW(), 1, NOW() + make_interval(secs => ${config.windowSeconds})
    )
    ON CONFLICT (key) DO UPDATE SET
      window_started_at = CASE
        WHEN bucket.expires_at <= NOW() THEN NOW()
        ELSE bucket.window_started_at
      END,
      request_count = CASE
        WHEN bucket.expires_at <= NOW() THEN 1
        ELSE bucket.request_count + 1
      END,
      expires_at = CASE
        WHEN bucket.expires_at <= NOW()
          THEN NOW() + make_interval(secs => ${config.windowSeconds})
        ELSE bucket.expires_at
      END
    RETURNING
      request_count,
      GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (expires_at - NOW())))
      )::int AS retry_after_seconds
  `);

  const bucket = result.rows[0];
  if (!bucket) {
    throw new Error('Rate-limit bucket could not be read');
  }

  const requestCount = Number(bucket.request_count);
  const retryAfterSeconds = Number(bucket.retry_after_seconds);
  if (!Number.isFinite(requestCount) || !Number.isFinite(retryAfterSeconds)) {
    throw new Error('Rate-limit bucket returned an invalid counter');
  }

  return {
    allowed: requestCount <= config.maxRequests,
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
  };
}
