import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import {
  getDb,
  type Database,
  type DatabaseTransaction,
} from '@/db/index';
import {
  orders,
  payoutLedger,
  paymentTransactions,
  tickets,
} from '@/db/schema';
import { getYocoConfig, type YocoConfig } from '@/lib/env';
import { refundYocoCheckout } from '@/lib/yoco';
import {
  claimWebhookEvent,
  markWebhookEventProcessed,
  type WebhookEventInput,
} from '@/lib/webhook-store';

export type RefundWebhookResult =
  | { kind: 'refunded' }
  | { kind: 'refund_failed' }
  | { kind: 'refund_review' }
  | { kind: 'refund_retry' }
  | { kind: 'not_found' }
  | { kind: 'ignored' }
  | { kind: 'duplicate' };

function refundCorrelationKey(orderId: string): string {
  return `cue-refund-${orderId}`;
}

/**
 * Only finalize when Yoco echoes the correlation metadata from CUE's own full
 * refund request. The public event schema alone cannot distinguish a partial
 * refund from CUE's request.
 */
export function hasCueRefundCorrelation(
  event: WebhookEventInput,
  order: { id: string; orderNumber: string },
  checkoutId: string,
): boolean {
  if (
    !event.payload ||
    typeof event.payload !== 'object' ||
    Array.isArray(event.payload)
  ) {
    return false;
  }
  const container = event.payload as Record<string, unknown>;
  const nestedPayload = container.payload;
  const payload =
    nestedPayload &&
    typeof nestedPayload === 'object' &&
    !Array.isArray(nestedPayload)
      ? (nestedPayload as Record<string, unknown>)
      : container;
  const metadata = payload.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return false;
  }
  const values = metadata as Record<string, unknown>;
  return (
    values.cueRefundKey === refundCorrelationKey(order.id) &&
    values.orderId === order.id &&
    values.orderNumber === order.orderNumber &&
    values.checkoutId === checkoutId
  );
}

/**
 * Initiate one full refund for an order marked for late-payment reversal.
 * The idempotency key is stable across retries and function instances.
 */
export async function requestAutomaticRefund(
  orderId: string,
  database: Database = getDb(),
  config: YocoConfig = getYocoConfig(),
): Promise<boolean> {
  if (config.mode !== 'live') return false;

  try {
    return await database.transaction(async (tx) => {
      // Hold the order lock across the idempotent provider call. A refund
      // webhook therefore cannot observe a half-updated local refund state,
      // and concurrent cron/function attempts serialize on this row.
      const rows = await tx
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.status, 'disputed'),
            eq(orders.paymentProvider, 'yoco'),
            eq(orders.paymentMode, 'live'),
            isNotNull(orders.paymentReference),
            isNotNull(orders.processorPaymentId),
            isNotNull(orders.autoRefundRequestedAt),
            isNull(orders.autoRefundInitiatedAt),
            isNull(orders.autoRefundCompletedAt),
          ),
        )
        .limit(1)
        .for('update');
      const order = rows[0];
      if (!order?.paymentReference) return false;

      const existingRefunds = await tx
        .select({
          provider: paymentTransactions.provider,
          refundId: paymentTransactions.refundId,
          status: paymentTransactions.status,
        })
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.orderId, order.id),
            eq(paymentTransactions.checkoutId, order.paymentReference),
          ),
        )
        .limit(1)
        .for('update');
      const existingRefund = existingRefunds[0];
      if (existingRefund && existingRefund.provider !== 'yoco') return false;
      if (
        existingRefund?.refundId ||
        (existingRefund &&
          [
            'refund_pending',
            'refund_requested',
            'refund_review',
            'refunded',
            'refund_failed',
          ].includes(existingRefund.status))
      ) {
        return false;
      }

      const refund = await refundYocoCheckout(
        order.paymentReference,
        config,
        refundCorrelationKey(order.id),
        {
          amount: order.totalCents,
          metadata: {
            orderId: order.id,
            orderNumber: order.orderNumber,
            checkoutId: order.paymentReference,
            cueRefundKey: refundCorrelationKey(order.id),
            reason: 'inventory_unavailable',
          },
        },
      );

      const initiated = await tx
        .update(orders)
        .set({ autoRefundInitiatedAt: sql`NOW()` })
        .where(
          and(
            eq(orders.id, order.id),
            eq(orders.status, 'disputed'),
            eq(orders.paymentMode, 'live'),
            eq(orders.paymentReference, order.paymentReference),
            eq(orders.processorPaymentId, order.processorPaymentId!),
            eq(orders.totalCents, order.totalCents),
            isNotNull(orders.autoRefundRequestedAt),
            isNull(orders.autoRefundInitiatedAt),
            isNull(orders.autoRefundCompletedAt),
          ),
        )
        .returning({ id: orders.id });
      if (initiated.length !== 1) {
        throw new Error('Refund initiation state changed');
      }

      const updatedPayment = await tx
        .update(paymentTransactions)
        .set({
          refundId: refund.refundId,
          status: 'refund_pending',
          updatedAt: sql`NOW()`,
        })
        .where(
          and(
            eq(paymentTransactions.orderId, order.id),
            eq(paymentTransactions.checkoutId, order.paymentReference),
            eq(paymentTransactions.provider, 'yoco'),
          ),
        )
        .returning({ id: paymentTransactions.id });
      if (updatedPayment.length === 0) {
        await tx.insert(paymentTransactions).values({
          orderId: order.id,
          provider: 'yoco',
          checkoutId: order.paymentReference,
          paymentId: order.processorPaymentId,
          refundId: refund.refundId,
          mode: 'live',
          amountCents: order.totalCents,
          currency: 'ZAR',
          status: 'refund_pending',
        });
      }
      return true;
    });
  } catch {
    // The cron reconciler retries with the same idempotency key. If the
    // provider accepted the request before a rollback, that key recovers it.
    // Do not log upstream bodies, checkout URLs, credentials, or buyer data.
    return false;
  }
}

async function findOrderByCheckout(
  checkoutId: string,
  database: Database,
) {
  const rows = await database
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.paymentProvider, 'yoco'),
        eq(orders.paymentReference, checkoutId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function findOrderById(
  orderId: string,
  database: Database,
) {
  const rows = await database
    .select()
    .from(orders)
    .where(
      and(eq(orders.id, orderId), eq(orders.paymentProvider, 'yoco')),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function processRefundInTransaction(
  tx: DatabaseTransaction,
  orderId: string,
  checkoutId: string,
  event: WebhookEventInput,
): Promise<RefundWebhookResult> {
  if (!(await claimWebhookEvent(tx, event))) return { kind: 'duplicate' };
  const rows = await tx
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1)
    .for('update');
  const order = rows[0];
  if (!order || order.paymentReference !== checkoutId) {
    await markWebhookEventProcessed(tx, event);
    return { kind: 'ignored' };
  }

  if (order.status === 'refunded') {
    await markWebhookEventProcessed(tx, event);
    return { kind: 'refunded' };
  }
  if (order.status === 'pending' || order.status === 'expired') {
    // A refund follows a successful payment. If CUE has not committed that
    // payment yet, retry rather than writing a review state that fulfillment
    // could later overwrite.
    return { kind: 'refund_retry' };
  }

  const refundRows = await tx
    .select({
      provider: paymentTransactions.provider,
      refundId: paymentTransactions.refundId,
    })
    .from(paymentTransactions)
    .where(
      and(
        eq(paymentTransactions.orderId, order.id),
        eq(paymentTransactions.checkoutId, checkoutId),
      ),
    )
    .limit(1);
  const refund = refundRows[0];
  if (!refund || refund.provider !== 'yoco') {
    await markWebhookEventProcessed(tx, event);
    return { kind: 'ignored' };
  }
  // Full and partial refund notifications can use different event types.
  // Only the two explicitly correlated transitions below are allowed to mutate
  // fulfillment; every other refund event stays in the review branch.
  const isRefundEvent = event.eventType.startsWith('refund.');
  const correlatedFullRefund =
    isRefundEvent &&
    order.autoRefundInitiatedAt !== null &&
    Boolean(refund?.refundId) &&
    hasCueRefundCorrelation(event, order, checkoutId);

  if (correlatedFullRefund && event.eventType === 'refund.succeeded') {
    await tx
      .update(orders)
      .set({
        status: 'refunded',
        autoRefundCompletedAt: sql`COALESCE(${orders.autoRefundCompletedAt}, NOW())`,
      })
      .where(eq(orders.id, order.id));
    await tx
      .update(paymentTransactions)
      .set({ status: 'refunded', updatedAt: sql`NOW()` })
      .where(
        and(
          eq(paymentTransactions.orderId, order.id),
          eq(paymentTransactions.checkoutId, checkoutId),
        ),
      );
    await tx
      .update(tickets)
      .set({ status: 'revoked' })
      .where(eq(tickets.orderId, order.id));
    await tx
      .update(payoutLedger)
      .set({ status: 'refund_clawback' })
      .where(eq(payoutLedger.orderId, order.id));
    await markWebhookEventProcessed(tx, event);
    return { kind: 'refunded' };
  }

  if (correlatedFullRefund && event.eventType === 'refund.failed') {
    await tx
      .update(paymentTransactions)
      .set({ status: 'refund_failed', updatedAt: sql`NOW()` })
      .where(
        and(
          eq(paymentTransactions.orderId, order.id),
          eq(paymentTransactions.checkoutId, checkoutId),
        ),
      );
    await tx
      .update(orders)
      .set({
        autoRefundRequestedAt: null,
        autoRefundInitiatedAt: null,
        autoRefundReason: 'refund_failed',
      })
      .where(eq(orders.id, order.id));
    await markWebhookEventProcessed(tx, event);
    return { kind: 'refund_failed' };
  }

  if (isRefundEvent) {
    // Yoco permits partial refunds, and its public refund-event schema does
    // not expose enough fields to prove that this event is CUE's full refund.
    // Never revoke every ticket or clear the escrow from an ambiguous event.
    // Keep the order disputed and stop unattended retries pending review.
    await tx
      .update(paymentTransactions)
      .set({ status: 'refund_review', updatedAt: sql`NOW()` })
      .where(
        and(
          eq(paymentTransactions.orderId, order.id),
          eq(paymentTransactions.checkoutId, checkoutId),
        ),
      );
    // Keep the order row completely untouched. The payment audit row is the
    // manual-review marker; order status, tickets, escrow, and refund timing
    // fields must not change until a verified full-refund transition is proven.
    await markWebhookEventProcessed(tx, event);
    return { kind: 'refund_review' };
  }

  await markWebhookEventProcessed(tx, event);
  return { kind: 'ignored' };
}

export async function processRefundWebhook(
  event: WebhookEventInput,
  checkoutId: string,
  database: Database = getDb(),
): Promise<RefundWebhookResult> {
  const order = await findOrderByCheckout(checkoutId, database);
  if (!order) {
    // The route decides whether this is an initialization race or an event for
    // another integration. Do not acknowledge a CUE event before it can retry.
    return { kind: 'not_found' };
  }
  return database.transaction((tx) =>
    processRefundInTransaction(tx, order.id, checkoutId, event),
  );
}

/** Fallback for a refund event that carries only CUE's client/order reference. */
export async function processRefundWebhookByOrder(
  event: WebhookEventInput,
  orderId: string,
  database: Database = getDb(),
): Promise<RefundWebhookResult> {
  const order = await findOrderById(orderId, database);
  if (!order?.paymentReference) return { kind: 'not_found' };
  return database.transaction((tx) =>
    processRefundInTransaction(tx, order.id, order.paymentReference!, event),
  );
}

export interface AutomaticRefundReconciliationResult {
  attempted: number;
  initiated: number;
}

export async function reconcileAutomaticRefunds(
  database: Database = getDb(),
  config: YocoConfig = getYocoConfig(),
): Promise<AutomaticRefundReconciliationResult> {
  if (config.mode !== 'live') return { attempted: 0, initiated: 0 };
  const pending = await database
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'disputed'),
        eq(orders.paymentProvider, 'yoco'),
        eq(orders.paymentMode, 'live'),
        isNotNull(orders.paymentReference),
        isNotNull(orders.processorPaymentId),
        isNotNull(orders.autoRefundRequestedAt),
        isNull(orders.autoRefundInitiatedAt),
        isNull(orders.autoRefundCompletedAt),
      ),
    )
    .orderBy(orders.createdAt)
    .limit(50);

  let initiated = 0;
  for (const order of pending) {
    if (await requestAutomaticRefund(order.id, database, config)) {
      initiated += 1;
    }
  }
  return { attempted: pending.length, initiated };
}
