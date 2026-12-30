import { NextResponse } from 'next/server';

import { hasValidCronAuthorization } from '@/lib/cron-auth';
import { getCronSecret } from '@/lib/env';
import { OrderDomainError } from '@/lib/order-errors';
import { reconcilePendingPayments } from '@/lib/payments';
import { reconcileAutomaticRefunds } from '@/lib/refunds';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    if (!hasValidCronAuthorization(request, getCronSecret())) {
      return NextResponse.json(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'A valid cron bearer token is required',
          },
        },
        { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } },
      );
    }

    const payments = await reconcilePendingPayments();
    const refunds = await reconcileAutomaticRefunds();
    return NextResponse.json({ payments, refunds });
  } catch (error) {
    if (error instanceof OrderDomainError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.statusCode },
      );
    }
    console.error(
      'Payment reconciliation cron failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to reconcile payments',
        },
      },
      { status: 500 },
    );
  }
}

export const GET = POST;
