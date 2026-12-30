import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { getDb } from '@/db/index';
import { getRateLimitConfig } from '@/lib/env';
import { OrderDomainError } from '@/lib/order-errors';
import {
  calculatePublicQuote,
  publicQuoteSchema,
} from '@/lib/public-events';
import {
  consumeReservationRateLimit,
  getRateLimitKey,
} from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function validationError(error: ZodError) {
  return NextResponse.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid quote payload',
        issues: error.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
        })),
      },
    },
    { status: 400 },
  );
}

export async function POST(request: Request) {
  try {
    const rateLimit = await consumeReservationRateLimit(
      getDb(),
      getRateLimitKey(request, 'quotes'),
      getRateLimitConfig(),
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many quote attempts; try again later',
          },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) },
        },
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_JSON',
            message: 'Request body must be valid JSON',
          },
        },
        { status: 400 },
      );
    }
    const parsed = publicQuoteSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);

    const quote = await calculatePublicQuote(parsed.data);
    return NextResponse.json(quote, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof OrderDomainError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.statusCode },
      );
    }
    console.error(
      'Quote request failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to calculate the quote',
        },
      },
      { status: 500 },
    );
  }
}
