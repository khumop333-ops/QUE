import { NextResponse } from 'next/server';
import { z } from 'zod';

import { getDb } from '@/db/index';
import { getOrderConfirmation } from '@/lib/confirmations';
import { getGuestCheckoutAuthorization } from '@/lib/guest-checkout';
import { getRateLimitConfig } from '@/lib/env';
import {
  consumeReservationRateLimit,
  getRateLimitKey,
} from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const orderIdSchema = z.string().uuid();

function notFound() {
  return NextResponse.json(
    {
      error: {
        code: 'CONFIRMATION_NOT_FOUND',
        message: 'Confirmation not found or authorization has expired',
      },
    },
    { status: 404, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  try {
    const { orderId: rawOrderId } = await params;
    const parsedOrderId = orderIdSchema.safeParse(rawOrderId);
    if (!parsedOrderId.success) return notFound();
    const orderId = parsedOrderId.data.toLowerCase();

    const reservationKey = getGuestCheckoutAuthorization(request, orderId);
    if (!reservationKey) return notFound();

    const rateLimit = await consumeReservationRateLimit(
      getDb(),
      getRateLimitKey(request, 'orders/confirmation'),
      getRateLimitConfig(),
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many confirmation attempts; try again later',
          },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) },
        },
      );
    }

    const confirmation = await getOrderConfirmation(orderId, reservationKey);
    if (!confirmation) return notFound();
    return NextResponse.json(confirmation, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error(
      'Confirmation request failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to load this confirmation',
        },
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
