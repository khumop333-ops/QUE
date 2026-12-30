import { NextResponse } from 'next/server';
import { z, ZodError } from 'zod';

import { getDb } from '@/db/index';
import { getRateLimitConfig } from '@/lib/env';
import { getGuestCheckoutAuthorization } from '@/lib/guest-checkout';
import { OrderDomainError } from '@/lib/order-errors';
import { initializeCheckout, type CheckoutResult } from '@/lib/payments';
import {
  consumeReservationRateLimit,
  getRateLimitKey,
} from '@/lib/rate-limit';
import { YocoApiError } from '@/lib/yoco';
import { parseYocoRedirectUrl } from '@/lib/yoco-redirect';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const initializeSchema = z
  .object({
    orderId: z.string().uuid().transform((value) => value.toLowerCase()),
  })
  .strict();

function validationError(error: ZodError) {
  return NextResponse.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid checkout initialization payload',
        issues: error.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
        })),
      },
    },
    { status: 400 },
  );
}

function orderResponse(result: CheckoutResult) {
  const order = result.order;
  if (!order) return undefined;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    subtotalCents: order.subtotalCents,
    bookingFeeCents: order.bookingFeeCents,
    gatewayFeeEstimateCents: order.gatewayFeeEstimateCents,
    totalCents: order.totalCents,
    paymentProvider: order.paymentProvider,
    paymentMode: order.paymentMode,
    paymentMethod: order.paymentMethod,
    expiresAt: order.expiresAt,
    checkoutExpiresAt: order.checkoutExpiresAt,
    paymentGraceUntil: order.paymentGraceUntil,
    paidAt: order.paidAt,
  };
}

function domainError(error: OrderDomainError) {
  return NextResponse.json(
    { error: { code: error.code, message: error.message } },
    { status: error.statusCode },
  );
}

export async function POST(request: Request) {
  try {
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
    const parsed = initializeSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);

    const reservationKey = getGuestCheckoutAuthorization(
      request,
      parsed.data.orderId,
    );
    if (!reservationKey) {
      return NextResponse.json(
        {
          error: {
            code: 'CHECKOUT_AUTHORIZATION_REQUIRED',
            message: 'Reserve again to authorize this checkout',
          },
        },
        { status: 403 },
      );
    }

    const rateLimit = await consumeReservationRateLimit(
      getDb(),
      getRateLimitKey(request, 'payments/initialize'),
      getRateLimitConfig(),
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many checkout attempts; try again later',
          },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) },
        },
      );
    }

    const result = await initializeCheckout(
      parsed.data.orderId,
      reservationKey,
    );
    if (result.status === 'expired') {
      return NextResponse.json(
        {
          error: {
            code: 'CHECKOUT_EXPIRED',
            message: 'This checkout has expired; create a new reservation',
          },
        },
        { status: 410 },
      );
    }
    if (result.status === 'refund_required') {
      return NextResponse.json(
        {
          error: {
            code: 'PAYMENT_REVIEW_REQUIRED',
            message: 'This payment requires review before checkout can continue',
          },
        },
        { status: 409 },
      );
    }
    if (
      (result.status === 'redirect' || result.status === 'pending') &&
      result.redirectUrl
    ) {
      return NextResponse.json({
        status: 'redirect',
        redirectUrl: parseYocoRedirectUrl(result.redirectUrl),
        order: orderResponse(result),
        checkout: result.checkout
          ? {
              id: result.checkout.id,
              status: result.checkout.status,
              expiresAt: result.checkout.expiresAt ?? null,
            }
          : undefined,
      });
    }
    if (result.status === 'duplicate') {
      return NextResponse.json({ status: 'duplicate' });
    }
    if (result.status === 'paid' || result.status === 'refunded') {
      return NextResponse.json({
        status: result.status,
        order: orderResponse(result),
      });
    }

    return NextResponse.json(
      {
        error: {
          code: 'CHECKOUT_NOT_READY',
          message: 'Checkout is not ready; retry shortly',
        },
      },
      { status: 409 },
    );
  } catch (error) {
    if (error instanceof OrderDomainError) return domainError(error);
    if (error instanceof YocoApiError) {
      return NextResponse.json(
        {
          error: {
            code: 'PAYMENT_PROVIDER_ERROR',
            message: 'Yoco could not complete the checkout request; retry shortly',
          },
        },
        { status: 502 },
      );
    }

    console.error(
      'Checkout initialization failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to initialize checkout',
        },
      },
      { status: 500 },
    );
  }
}
