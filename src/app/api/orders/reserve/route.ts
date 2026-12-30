import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { getDb } from '@/db/index';
import { getRateLimitConfig } from '@/lib/env';
import { createGuestCheckoutCookie } from '@/lib/guest-checkout';
import { OrderDomainError } from '@/lib/order-errors';
import {
  reserveOrder,
  reserveOrderSchema,
} from '@/lib/orders';
import {
  consumeReservationRateLimit,
  getReservationRateLimitKey,
} from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function validationError(error: ZodError) {
  return NextResponse.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid reservation payload',
        issues: error.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
        })),
      },
    },
    { status: 400 },
  );
}

function domainError(error: OrderDomainError) {
  return NextResponse.json(
    { error: { code: error.code, message: error.message } },
    { status: error.statusCode },
  );
}

export async function POST(request: Request) {
  try {
    const rateLimit = await consumeReservationRateLimit(
      getDb(),
      getReservationRateLimitKey(request),
      getRateLimitConfig(),
    );

    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many reservation attempts; try again later',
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

    const parsed = reserveOrderSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);

    const result = await reserveOrder(parsed.data);
    const { order } = result;

    const response = NextResponse.json(
      {
        idempotent: !result.created,
        order: {
          id: order.id,
          orderNumber: order.orderNumber,
          eventId: order.eventId,
          status: order.status,
          subtotalCents: order.subtotalCents,
          bookingFeeCents: order.bookingFeeCents,
          gatewayFeeEstimateCents: order.gatewayFeeEstimateCents,
          totalCents: order.totalCents,
          paymentProvider: order.paymentProvider,
          paymentMode: order.paymentMode,
          paymentMethod: order.paymentMethod,
          expiresAt: order.expiresAt,
          createdAt: order.createdAt,
        },
        items: result.items,
      },
      {
        status: result.created ? 201 : 200,
        headers: { 'Cache-Control': 'private, no-store' },
      },
    );
    const guestCookie = createGuestCheckoutCookie(
      order.id,
      parsed.data.idempotencyKey,
    );
    response.cookies.set({
      name: guestCookie.name,
      value: guestCookie.value,
      maxAge: guestCookie.maxAge,
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
    });
    return response;
  } catch (error) {
    if (error instanceof OrderDomainError) return domainError(error);

    // Do not log the error object: database and validation errors can contain
    // connection strings, idempotency keys, or buyer PII.
    console.error(
      'Reservation request failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to create the reservation',
        },
      },
      { status: 500 },
    );
  }
}
