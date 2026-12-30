import { NextResponse } from 'next/server';

import { getDb } from '@/db/index';
import { getYocoWebhookSecret } from '@/lib/env';
import { OrderDomainError } from '@/lib/order-errors';
import {
  reconcileCheckoutById,
  reconcileOrderCheckout,
} from '@/lib/payments';
import {
  processRefundWebhook,
  processRefundWebhookByOrder,
} from '@/lib/refunds';
import {
  getWebhookCheckoutReference,
  hasCueCheckoutMetadata,
  parseYocoWebhookEnvelope,
  verifyYocoWebhookSignature,
  WebhookVerificationError,
  type YocoWebhookEnvelope,
} from '@/lib/yoco-webhook';
import { YocoApiError } from '@/lib/yoco';
import {
  isWebhookEventProcessed,
  recordWebhookEvent,
  type WebhookEventInput,
} from '@/lib/webhook-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function verificationError(error: WebhookVerificationError) {
  return NextResponse.json(
    { error: { code: error.code, message: 'Webhook verification failed' } },
    { status: error.statusCode },
  );
}

function eventInput(event: YocoWebhookEnvelope): WebhookEventInput {
  return {
    provider: 'yoco',
    eventId: event.id,
    eventType: event.type,
    payload: event,
  };
}

async function acknowledgeIgnored(
  input: WebhookEventInput,
): Promise<NextResponse> {
  await recordWebhookEvent(input);
  return NextResponse.json({ received: true });
}

export async function POST(request: Request) {
  let rawBody: string;
  try {
    rawBody = await request.text();
    verifyYocoWebhookSignature(
      request.headers,
      rawBody,
      getYocoWebhookSecret(),
    );
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      return verificationError(error);
    }
    console.error(
      'Yoco webhook verification failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Unable to verify webhook' } },
      { status: 500 },
    );
  }

  try {
    const envelope = parseYocoWebhookEnvelope(rawBody);
    const input = eventInput(envelope);
    if (await isWebhookEventProcessed(input)) {
      return NextResponse.json({ received: true, duplicate: true });
    }

    const reference = getWebhookCheckoutReference(envelope);
    // Process every refund event so unknown/partial variants cannot bypass the
    // review-only branch. Exact full/failed transitions remain correlated.
    const isRefund = envelope.type.startsWith('refund.');
    const isPayment = envelope.type === 'payment.succeeded';
    const isExpired = envelope.type === 'checkout.expired';

    if (isRefund && (reference.checkoutId || reference.orderId)) {
      const result = reference.checkoutId
        ? await processRefundWebhook(input, reference.checkoutId)
        : await processRefundWebhookByOrder(input, reference.orderId!);
      if (result.kind === 'refund_retry') {
        return NextResponse.json(
          {
            error: {
              code: 'REFUND_RECONCILIATION_RETRY',
              message: 'Payment reconciliation must finish before the refund',
            },
          },
          { status: 409 },
        );
      }
      if (result.kind === 'not_found') {
        if (hasCueCheckoutMetadata(envelope) || reference.orderId) {
          return NextResponse.json(
            {
              error: {
                code: 'CHECKOUT_NOT_FOUND_RETRY',
                message: 'Checkout initialization is still being committed',
              },
            },
            { status: 409 },
          );
        }
        await recordWebhookEvent(input);
      }
      return NextResponse.json({ received: true });
    }
    if ((isPayment || isExpired) && reference.checkoutId) {
      const result = await reconcileCheckoutById(
        reference.checkoutId,
        getDb(),
        input,
      );
      if (result.status === 'not_found') {
        if (hasCueCheckoutMetadata(envelope) || reference.orderId) {
          return NextResponse.json(
            {
              error: {
                code: 'CHECKOUT_NOT_FOUND_RETRY',
                message: 'Checkout initialization is still being committed',
              },
            },
            { status: 409 },
          );
        }
        await recordWebhookEvent(input);
      }
      return NextResponse.json({ received: true });
    }
    if ((isPayment || isExpired) && reference.orderId) {
      const result = await reconcileOrderCheckout(
        reference.orderId,
        getDb(),
        input,
      );
      if (result.status === 'not_found') {
        // clientReferenceId is CUE's order ID for our hosted checkouts. A
        // missing reference here is an initialization race, not a safe ack.
        return NextResponse.json(
          {
            error: {
              code: 'CHECKOUT_NOT_FOUND_RETRY',
              message: 'Checkout initialization is still being committed',
            },
          },
          { status: 409 },
        );
      }
      return NextResponse.json({ received: true });
    }

    // Unknown event types and events for another CUE checkout are acknowledged
    // after an audit record; they never mutate an order.
    return acknowledgeIgnored(input);
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      return verificationError(error);
    }
    if (error instanceof OrderDomainError) {
      return NextResponse.json(
        { error: { code: error.code, message: 'Webhook reconciliation failed' } },
        { status: error.statusCode >= 500 ? 500 : 409 },
      );
    }
    if (error instanceof YocoApiError) {
      // A non-2xx response makes Yoco retry with a fresh timestamp/signature.
      return NextResponse.json(
        {
          error: {
            code: 'PAYMENT_RECONCILIATION_RETRY',
            message: 'Payment reconciliation will be retried',
          },
        },
        { status: 502 },
      );
    }

    console.error(
      'Yoco webhook processing failed',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to process webhook',
        },
      },
      { status: 500 },
    );
  }
}
