import { randomUUID, timingSafeEqual } from 'node:crypto';

import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm';

import {
  getDb,
  type Database,
  type DatabaseTransaction,
} from '@/db/index';
import {
  events,
  orderItems,
  orders,
  payoutLedger,
  paymentTransactions,
  ticketTiers,
  tickets,
} from '@/db/schema';
import { MAX_CENTS } from '@/lib/fees';
import { getYocoConfig, type YocoConfig } from '@/lib/env';
import {
  CheckoutExpiredError,
  CheckoutStateError,
  InsufficientInventoryError,
  InventoryIntegrityError,
  PaymentAuthorizationError,
  PaymentIntegrityError,
  PaymentNotFoundError,
} from '@/lib/order-errors';
import { createQrToken, hashQrToken } from '@/lib/qr';
import { requestAutomaticRefund } from '@/lib/refunds';
import {
  assertCheckoutMatchesOrder,
  assertCheckoutPaid,
  createYocoCheckout,
  getYocoCheckout,
  YocoApiError,
  type YocoCheckout,
} from '@/lib/yoco';
import {
  claimWebhookEvent,
  markWebhookEventProcessed,
  type WebhookEventInput,
} from '@/lib/webhook-store';

export type OrderRecord = typeof orders.$inferSelect;

const MAX_TICKETS_PER_ORDER = 1_000;
const CHECKOUT_EXPIRY_NETWORK_BUFFER_MS = 60_000;

export interface CheckoutResult {
  status:
    | 'redirect'
    | 'pending'
    | 'paid'
    | 'expired'
    | 'refunded'
    | 'refund_required'
    | 'duplicate';
  order?: OrderRecord;
  checkout?: YocoCheckout;
  redirectUrl?: string;
  refundInitiated?: boolean;
}

class LatePaymentError extends Error {}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

async function lockOrder(
  tx: DatabaseTransaction,
  orderId: string,
): Promise<OrderRecord> {
  const rows = await tx
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1)
    .for('update');
  const order = rows[0];
  if (!order) throw new PaymentNotFoundError();
  return order;
}

async function findOrderByCheckoutId(
  checkoutId: string,
  database: Database,
): Promise<OrderRecord | null> {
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

function referenceForOrder(
  order: OrderRecord,
  checkoutId = order.paymentReference,
) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    totalCents: order.totalCents,
    paymentMode: order.paymentMode,
    paymentReference: checkoutId,
  };
}

function assertRedirectUrl(checkout: YocoCheckout): string {
  if (!checkout.redirectUrl) {
    throw new PaymentIntegrityError();
  }
  try {
    const url = new URL(checkout.redirectUrl);
    if (url.protocol !== 'https:') throw new Error('insecure redirect');
    return url.toString();
  } catch {
    throw new PaymentIntegrityError();
  }
}

async function updatePaymentTransaction(
  tx: DatabaseTransaction,
  order: OrderRecord,
  checkout: YocoCheckout,
  statusOverride?: string,
): Promise<void> {
  if (order.paymentReference !== checkout.id) {
    throw new PaymentIntegrityError();
  }
  const paymentMode = order.paymentMode;
  if (!paymentMode) throw new PaymentIntegrityError();
  const existingRows = await tx
    .select()
    .from(paymentTransactions)
    .where(
      and(
        eq(paymentTransactions.orderId, order.id),
        eq(paymentTransactions.checkoutId, checkout.id),
      ),
    )
    .limit(1)
    .for('update');
  const existing = existingRows[0];
  if (
    existing &&
    (existing.amountCents !== order.totalCents ||
      existing.mode !== paymentMode ||
      existing.provider !== 'yoco')
  ) {
    throw new PaymentIntegrityError();
  }

  if (checkout.status === 'completed' && !checkout.paymentId) {
    throw new PaymentIntegrityError();
  }
  const paymentId = checkout.paymentId ?? existing?.paymentId ?? null;
  if (
    existing?.paymentId &&
    checkout.paymentId &&
    existing.paymentId !== checkout.paymentId
  ) {
    throw new PaymentIntegrityError();
  }
  if (paymentId) {
    if (order.processorPaymentId && order.processorPaymentId !== paymentId) {
      throw new PaymentIntegrityError();
    }
    const owners = await tx
      .select({ orderId: paymentTransactions.orderId })
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.provider, 'yoco'),
          eq(paymentTransactions.paymentId, paymentId),
        ),
      )
      .limit(1);
    if (owners[0] && owners[0].orderId !== order.id) {
      throw new PaymentIntegrityError();
    }
    const orderOwners = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.paymentProvider, 'yoco'),
          eq(orders.processorPaymentId, paymentId),
        ),
      )
      .limit(1);
    if (orderOwners[0] && orderOwners[0].id !== order.id) {
      throw new PaymentIntegrityError();
    }
  }

  if (existing) {
    const requestedStatus = statusOverride ?? checkout.status;
    const status =
      ['refund_review', 'refund_failed', 'refunded'].includes(existing.status) &&
      requestedStatus !== existing.status
        ? existing.status
        : requestedStatus;
    await tx
      .update(paymentTransactions)
      .set({
        paymentId,
        status,
        updatedAt: sql`NOW()`,
      })
      .where(eq(paymentTransactions.id, existing.id));
    return;
  }

  await tx.insert(paymentTransactions).values({
    orderId: order.id,
    provider: 'yoco',
    checkoutId: checkout.id,
    paymentId,
    mode: paymentMode,
    amountCents: order.totalCents,
    currency: 'ZAR',
    status: statusOverride ?? checkout.status,
  });
}

async function repairDisputedOrder(
  tx: DatabaseTransaction,
  order: OrderRecord,
  checkout: YocoCheckout,
): Promise<OrderRecord> {
  if (checkout.status !== 'completed') return order;
  assertCheckoutPaid(checkout);
  const paymentId = checkout.paymentId;
  if (!paymentId) throw new PaymentIntegrityError();
  if (order.processorPaymentId) {
    if (order.processorPaymentId !== paymentId) {
      throw new PaymentIntegrityError();
    }
    return order;
  }

  const repaired = await tx
    .update(orders)
    .set({ processorPaymentId: paymentId, checkoutStatus: 'completed' })
    .where(
      and(eq(orders.id, order.id), isNull(orders.processorPaymentId)),
    )
    .returning();
  if (repaired.length !== 1) throw new PaymentIntegrityError();
  return repaired[0];
}

async function paymentGraceIsActive(
  tx: DatabaseTransaction,
  order: OrderRecord,
): Promise<boolean> {
  // Without Yoco's extended grace, the original reservation deadline is the
  // cutoff. This also closes the race before the expiry worker gets its lock.
  const deadline = order.paymentGraceUntil ?? order.expiresAt;
  const result = await tx.execute<{ active: boolean }>(sql`
    SELECT ${deadline} > NOW() AS active
  `);
  return result.rows[0]?.active === true;
}

/**
 * Move a reserved hold to sold and issue tickets while the order row is locked.
 * Any error rolls back inventory, tickets, escrow, and the paid transition.
 */
async function fulfillOrderInTransaction(
  tx: DatabaseTransaction,
  order: OrderRecord,
  checkout: YocoCheckout,
): Promise<OrderRecord> {
  if (order.status !== 'pending' || !checkout.paymentId) {
    throw new LatePaymentError();
  }
  if (!order.paymentMode) throw new PaymentIntegrityError();
  if (!(await paymentGraceIsActive(tx, order))) {
    throw new LatePaymentError();
  }

  const itemRows = await tx
    .select({
      tierId: orderItems.tierId,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.tierId));
  if (itemRows.length === 0) throw new InventoryIntegrityError();

  const quantities = new Map<string, number>();
  for (const item of itemRows) {
    const quantity = (quantities.get(item.tierId) ?? 0) + item.quantity;
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new InventoryIntegrityError();
    }
    quantities.set(item.tierId, quantity);
  }
  const totalQuantity = Array.from(quantities.values()).reduce(
    (sum, quantity) => sum + quantity,
    0,
  );
  if (!Number.isSafeInteger(totalQuantity) || totalQuantity > MAX_TICKETS_PER_ORDER) {
    throw new InventoryIntegrityError();
  }
  const tierIds = Array.from(quantities.keys()).sort();
  // Lock the event before tiers, matching reservation lock order. This makes
  // publication/cancellation changes atomic with fulfillment and avoids an
  // event/tier lock cycle with concurrent reservations.
  const eventRows = await tx
    .select({
      id: events.id,
      organizerId: events.organizerId,
      endsAt: events.endsAt,
      status: events.status,
      ended: sql<boolean>`${events.endsAt} <= NOW()`,
    })
    .from(events)
    .where(eq(events.id, order.eventId))
    .limit(1)
    .for('update');
  const event = eventRows[0];
  if (
    !event ||
    (event.status !== 'published' && event.status !== 'sold_out') ||
    event.ended
  ) {
    throw new InventoryIntegrityError();
  }

  const tierRows = await tx
    .select()
    .from(ticketTiers)
    .where(
      and(
        inArray(ticketTiers.id, tierIds),
        eq(ticketTiers.eventId, order.eventId),
      ),
    )
    .orderBy(asc(ticketTiers.id))
    .for('update');
  if (tierRows.length !== tierIds.length) {
    throw new InventoryIntegrityError();
  }

  for (const tierId of tierIds) {
    const quantity = quantities.get(tierId);
    if (!quantity) throw new InventoryIntegrityError();
    const updated = await tx
      .update(ticketTiers)
      .set({
        reservedQuantity: sql`${ticketTiers.reservedQuantity} - ${quantity}`,
        soldQuantity: sql`${ticketTiers.soldQuantity} + ${quantity}`,
      })
      .where(
        and(
          eq(ticketTiers.id, tierId),
          eq(ticketTiers.eventId, order.eventId),
          gte(ticketTiers.reservedQuantity, quantity),
        ),
      )
      .returning({ id: ticketTiers.id });
    if (updated.length !== 1) throw new InventoryIntegrityError();
  }

  const grossCents =
    order.subtotalCents + order.bookingFeeCents + order.gatewayFeeEstimateCents;
  const platformFeeCents =
    order.bookingFeeCents + order.gatewayFeeEstimateCents;
  if (
    grossCents > MAX_CENTS ||
    platformFeeCents > MAX_CENTS ||
    grossCents !== platformFeeCents + order.subtotalCents
  ) {
    throw new InventoryIntegrityError();
  }

  const newTickets: Array<typeof tickets.$inferInsert> = [];
  for (const tierId of tierIds) {
    const quantity = quantities.get(tierId);
    if (!quantity) throw new InventoryIntegrityError();
    for (let index = 0; index < quantity; index += 1) {
      const ticketId = randomUUID();
      const qrToken = await createQrToken({
        ticketId,
        eventId: order.eventId,
      });
      newTickets.push({
        id: ticketId,
        orderId: order.id,
        tierId,
        eventId: order.eventId,
        holderName: order.buyerName,
        holderEmail: order.buyerEmail,
        holderPhone: order.buyerPhone,
        qrToken,
        qrHash: hashQrToken(qrToken),
        status: 'valid',
        isComp: false,
      });
    }
  }
  if (newTickets.length === 0) throw new InventoryIntegrityError();
  await tx.insert(tickets).values(newTickets);

  const ledgerRows = await tx
    .insert(payoutLedger)
    .values({
      organizerId: event.organizerId,
      eventId: event.id,
      orderId: order.id,
      grossCents,
      platformFeeCents,
      netOrganizerCents: order.subtotalCents,
      status: 'held_escrow',
      releaseAt: sql`${event.endsAt} + INTERVAL '48 hours'`,
    })
    .onConflictDoNothing({
      target: [payoutLedger.orderId],
    })
    .returning({ orderId: payoutLedger.orderId });
  if (ledgerRows.length !== 1) throw new InventoryIntegrityError();

  const paidRows = await tx
    .update(orders)
    .set({
      status: 'paid',
      paidAt: sql`NOW()`,
      processorPaymentId: checkout.paymentId,
      checkoutStatus: 'completed',
      autoRefundRequestedAt: null,
      autoRefundInitiatedAt: null,
      autoRefundCompletedAt: null,
      autoRefundReason: null,
    })
    .where(
      and(eq(orders.id, order.id), eq(orders.status, 'pending')),
    )
    .returning();
  const paid = paidRows[0];
  if (!paid) throw new InventoryIntegrityError();
  return paid;
}

async function releaseInventoryForRefundInTransaction(
  tx: DatabaseTransaction,
  order: OrderRecord,
): Promise<void> {
  // Expired orders have already restored their inventory in the expiry
  // transaction. Pending/disputed orders may still hold the original reserve.
  if (order.status === 'expired' || order.status === 'refunded') return;
  const itemRows = await tx
    .select({ tierId: orderItems.tierId, quantity: orderItems.quantity })
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id));
  if (itemRows.length === 0) throw new InventoryIntegrityError();
  const quantities = new Map<string, number>();
  for (const item of itemRows) {
    const quantity = (quantities.get(item.tierId) ?? 0) + item.quantity;
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new InventoryIntegrityError();
    }
    quantities.set(item.tierId, quantity);
  }
  const tierIds = Array.from(quantities.keys()).sort();
  const tierRows = await tx
    .select({
      id: ticketTiers.id,
      reservedQuantity: ticketTiers.reservedQuantity,
    })
    .from(ticketTiers)
    .where(
      and(
        inArray(ticketTiers.id, tierIds),
        eq(ticketTiers.eventId, order.eventId),
      ),
    )
    .orderBy(asc(ticketTiers.id))
    .for('update');
  if (tierRows.length !== tierIds.length) {
    throw new InventoryIntegrityError();
  }
  const tiers = new Map(tierRows.map((tier) => [tier.id, tier]));

  for (const tierId of tierIds) {
    const quantity = quantities.get(tierId);
    const tier = tiers.get(tierId);
    if (!quantity || !tier) throw new InventoryIntegrityError();
    if (tier.reservedQuantity === 0) continue; // Already released by expiry.
    if (tier.reservedQuantity < quantity) {
      throw new InventoryIntegrityError();
    }
    const released = await tx
      .update(ticketTiers)
      .set({
        availableQuantity: sql`${ticketTiers.availableQuantity} + ${quantity}`,
        reservedQuantity: sql`${ticketTiers.reservedQuantity} - ${quantity}`,
      })
      .where(
        and(
          eq(ticketTiers.id, tierId),
          gte(ticketTiers.reservedQuantity, quantity),
        ),
      )
      .returning({ id: ticketTiers.id });
    if (released.length !== 1) throw new InventoryIntegrityError();
  }
}

async function markRefundRequired(
  orderId: string,
  checkout: YocoCheckout,
  event: WebhookEventInput | undefined,
  database: Database,
): Promise<CheckoutResult> {
  return database.transaction(async (tx) => {
    if (event && !(await claimWebhookEvent(tx, event))) {
      return { status: 'duplicate' } as CheckoutResult;
    }
    const order = await lockOrder(tx, orderId);
    assertCheckoutMatchesOrder(checkout, referenceForOrder(order));
    assertCheckoutPaid(checkout);

    if (order.status === 'paid') {
      if (order.processorPaymentId !== checkout.paymentId) {
        throw new PaymentIntegrityError();
      }
      await updatePaymentTransaction(tx, order, checkout);
      if (event) await markWebhookEventProcessed(tx, event);
      return { status: 'paid', order, checkout } as CheckoutResult;
    }
    if (order.status === 'refunded') {
      if (order.processorPaymentId !== checkout.paymentId) {
        throw new PaymentIntegrityError();
      }
      if (event) await markWebhookEventProcessed(tx, event);
      return { status: 'refunded', order, checkout } as CheckoutResult;
    }
    if (order.status === 'disputed') {
      const disputedOrder = await repairDisputedOrder(tx, order, checkout);
      await updatePaymentTransaction(
        tx,
        disputedOrder,
        checkout,
        disputedOrder.autoRefundInitiatedAt
          ? 'refund_pending'
          : disputedOrder.autoRefundRequestedAt
            ? 'refund_required'
            : 'manual_review',
      );
      if (event) await markWebhookEventProcessed(tx, event);
      return {
        status: 'refund_required',
        order: disputedOrder,
        checkout,
        refundInitiated: Boolean(disputedOrder.autoRefundInitiatedAt),
      } as CheckoutResult;
    }
    if (
      order.processorPaymentId &&
      order.processorPaymentId !== checkout.paymentId
    ) {
      throw new PaymentIntegrityError();
    }

    await releaseInventoryForRefundInTransaction(tx, order);
    const requestedAt =
      order.paymentMode === 'live'
        ? sql`COALESCE(${orders.autoRefundRequestedAt}, NOW())`
        : null;
    const updatedRows = await tx
      .update(orders)
      .set({
        status: 'disputed',
        processorPaymentId: checkout.paymentId,
        checkoutStatus: 'completed',
        autoRefundRequestedAt: requestedAt,
        autoRefundCompletedAt: null,
        autoRefundReason:
          order.status === 'expired'
            ? 'payment_received_after_inventory_release'
            : 'payment_received_but_inventory_unavailable',
      })
      .where(eq(orders.id, order.id))
      .returning();
    const updated = updatedRows[0];
    if (!updated) throw new PaymentIntegrityError();

    await updatePaymentTransaction(
      tx,
      updated,
      checkout,
      updated.autoRefundInitiatedAt ? 'refund_pending' : 'refund_required',
    );
    if (event) await markWebhookEventProcessed(tx, event);
    return {
      status: 'refund_required',
      order: updated,
      checkout,
      refundInitiated: Boolean(updated.autoRefundInitiatedAt),
    } as CheckoutResult;
  });
}

async function processCheckoutInTransaction(
  tx: DatabaseTransaction,
  checkout: YocoCheckout,
  orderId: string,
  event: WebhookEventInput | undefined,
): Promise<CheckoutResult> {
  if (event && !(await claimWebhookEvent(tx, event))) {
    return { status: 'duplicate' };
  }
  const order = await lockOrder(tx, orderId);
  assertCheckoutMatchesOrder(checkout, referenceForOrder(order));

  if (order.status === 'paid') {
    if (!order.processorPaymentId) throw new PaymentIntegrityError();
    if (checkout.status === 'completed') {
      assertCheckoutPaid(checkout);
      if (order.processorPaymentId !== checkout.paymentId) {
        throw new PaymentIntegrityError();
      }
      await updatePaymentTransaction(tx, order, checkout);
    }
    if (event) await markWebhookEventProcessed(tx, event);
    return { status: 'paid', order, checkout };
  }
  if (order.status === 'refunded') {
    if (checkout.status === 'completed') {
      assertCheckoutPaid(checkout);
      if (order.processorPaymentId !== checkout.paymentId) {
        throw new PaymentIntegrityError();
      }
    }
    if (event) await markWebhookEventProcessed(tx, event);
    return { status: 'refunded', order, checkout };
  }
  if (order.status === 'disputed') {
    const disputedOrder = await repairDisputedOrder(tx, order, checkout);
    await updatePaymentTransaction(
      tx,
      disputedOrder,
      checkout,
      disputedOrder.autoRefundInitiatedAt
        ? 'refund_pending'
        : disputedOrder.autoRefundRequestedAt
          ? 'refund_required'
          : 'manual_review',
    );
    if (event) await markWebhookEventProcessed(tx, event);
    return {
      status: 'refund_required',
      order: disputedOrder,
      checkout,
      refundInitiated: Boolean(disputedOrder.autoRefundInitiatedAt),
    };
  }

  if (checkout.status === 'completed') {
    assertCheckoutPaid(checkout);
    if (order.status === 'expired') throw new LatePaymentError();
    const paid = await fulfillOrderInTransaction(tx, order, checkout);
    await updatePaymentTransaction(tx, paid, checkout);
    if (event) await markWebhookEventProcessed(tx, event);
    return { status: 'paid', order: paid, checkout };
  }

  if (
    checkout.status === 'expired' ||
    checkout.status === 'cancelled' ||
    checkout.status === 'failed'
  ) {
    await tx
      .update(orders)
      .set({ checkoutStatus: checkout.status })
      .where(eq(orders.id, order.id));
    await updatePaymentTransaction(tx, order, checkout);
    if (event) await markWebhookEventProcessed(tx, event);
    return {
      status: 'expired',
      order: { ...order, checkoutStatus: checkout.status },
      checkout,
    };
  }

  if (
    checkout.status === 'pending' ||
    checkout.status === 'processing' ||
    checkout.status === 'requires_action'
  ) {
    if (
      order.status !== 'expired' &&
      !(await paymentGraceIsActive(tx, order))
    ) {
      throw new CheckoutExpiredError();
    }
    await tx
      .update(orders)
      .set({ checkoutStatus: checkout.status })
      .where(eq(orders.id, order.id));
    await updatePaymentTransaction(tx, order, checkout);
    if (event) await markWebhookEventProcessed(tx, event);
    return {
      status: order.status === 'expired' ? 'expired' : 'pending',
      order: { ...order, checkoutStatus: checkout.status },
      checkout,
      redirectUrl:
        order.status === 'expired' ? undefined : assertRedirectUrl(checkout),
    };
  }

  throw new PaymentIntegrityError();
}

/** Reconcile an already fetched checkout without trusting webhook payload fields. */
export async function processCheckout(
  checkout: YocoCheckout,
  orderId: string,
  database: Database = getDb(),
  event?: WebhookEventInput,
  config: YocoConfig = getYocoConfig(),
): Promise<CheckoutResult> {
  try {
    const result = await database.transaction((tx) =>
      processCheckoutInTransaction(tx, checkout, orderId, event),
    );
    if (result.status === 'refund_required' && result.order) {
      if (result.order.paymentMode === 'live' && !result.refundInitiated) {
        result.refundInitiated = await requestAutomaticRefund(
          result.order.id,
          database,
          config,
        );
      }
    }
    return result;
  } catch (error) {
    if (
      error instanceof LatePaymentError ||
      error instanceof InventoryIntegrityError ||
      error instanceof InsufficientInventoryError
    ) {
      const result = await markRefundRequired(
        orderId,
        checkout,
        event,
        database,
      );
      if (result.status === 'refund_required' && result.order) {
        if (result.order.paymentMode === 'live' && !result.refundInitiated) {
          result.refundInitiated = await requestAutomaticRefund(
            result.order.id,
            database,
            config,
          );
        }
      }
      return result;
    }
    throw error;
  }
}

function assertWebhookCheckoutState(
  checkout: YocoCheckout,
  event: WebhookEventInput | undefined,
): void {
  if (event?.eventType === 'payment.succeeded') {
    assertCheckoutPaid(checkout);
  }
  if (
    event?.eventType === 'checkout.expired' &&
    !['completed', 'expired', 'cancelled', 'failed'].includes(checkout.status)
  ) {
    throw new YocoApiError('YOCO_CHECKOUT_NOT_READY');
  }
}

export async function reconcileCheckoutById(
  checkoutId: string,
  database: Database = getDb(),
  event?: WebhookEventInput,
  config: YocoConfig = getYocoConfig(),
  fetcher: typeof fetch = fetch,
): Promise<CheckoutResult | { status: 'not_found' }> {
  const order = await findOrderByCheckoutId(checkoutId, database);
  if (!order) return { status: 'not_found' };
  const checkout = await getYocoCheckout(checkoutId, config, fetcher);
  if (checkout.id !== checkoutId) throw new PaymentIntegrityError();
  assertWebhookCheckoutState(checkout, event);
  return processCheckout(checkout, order.id, database, event, config);
}

/** Fallback for expiry events that identify the client reference instead of checkout ID. */
export async function reconcileOrderCheckout(
  orderId: string,
  database: Database = getDb(),
  event?: WebhookEventInput,
  config: YocoConfig = getYocoConfig(),
  fetcher: typeof fetch = fetch,
): Promise<CheckoutResult | { status: 'not_found' }> {
  const rows = await database
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.paymentProvider, 'yoco')))
    .limit(1);
  const order = rows[0];
  if (!order?.paymentReference) return { status: 'not_found' };
  const checkout = await getYocoCheckout(
    order.paymentReference,
    config,
    fetcher,
  );
  if (checkout.id !== order.paymentReference) {
    throw new PaymentIntegrityError();
  }
  assertWebhookCheckoutState(checkout, event);
  return processCheckout(checkout, order.id, database, event, config);
}

function databaseDate(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new PaymentIntegrityError();
  return date;
}

/** Initialize or resume the hosted Yoco checkout for an authorized guest order. */
export async function initializeCheckout(
  orderId: string,
  reservationKey: string,
  database: Database = getDb(),
  fetcher: typeof fetch = fetch,
): Promise<CheckoutResult> {
  const config = getYocoConfig();
  const initial = await database.transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!safeEqual(order.idempotencyKey, reservationKey)) {
      throw new PaymentAuthorizationError();
    }
    if (order.paymentProvider !== 'yoco') {
      throw new CheckoutStateError('PAYMENT_PROVIDER_UNSUPPORTED');
    }
    if (order.status === 'paid' || order.status === 'refunded') {
      return { order, checkout: null } as const;
    }
    if (order.status === 'disputed') {
      return { order, checkout: null } as const;
    }
    if (order.status === 'expired') throw new CheckoutExpiredError();
    if (order.paymentReference) return { order, checkout: null } as const;

    const eventRows = await tx
      .select({
        status: events.status,
        ended: sql<boolean>`${events.endsAt} <= NOW()`,
      })
      .from(events)
      .where(eq(events.id, order.eventId))
      .limit(1)
      .for('update');
    const event = eventRows[0];
    if (
      !event ||
      (event.status !== 'published' && event.status !== 'sold_out') ||
      event.ended
    ) {
      throw new CheckoutStateError(
        'EVENT_UNAVAILABLE',
        'This event is not currently accepting payments',
      );
    }

    const timeResult = await tx.execute<{ now: unknown }>(sql`SELECT NOW() AS now`);
    const now = databaseDate(timeResult.rows[0]?.now);
    if (databaseDate(order.expiresAt).getTime() <= now.getTime()) {
      throw new CheckoutExpiredError();
    }
    if (order.totalCents <= 0 || order.totalCents > MAX_CENTS) {
      throw new CheckoutStateError(
        'INVALID_CHECKOUT_AMOUNT',
        'The order total cannot be charged',
      );
    }
    if (order.paymentMode !== config.mode) {
      throw new CheckoutStateError(
        'PAYMENT_MODE_CHANGED',
        'The payment mode changed; create a new reservation',
      );
    }

    const checkoutExpiresAt = new Date(
      now.getTime() +
        config.checkoutExpirySeconds * 1000 +
        CHECKOUT_EXPIRY_NETWORK_BUFFER_MS,
    );
    const checkout = await createYocoCheckout(
      {
        amount: order.totalCents,
        currency: 'ZAR',
        successUrl: `${config.appUrl}/orders/${order.id}/confirmation`,
        cancelUrl: `${config.appUrl}/checkout/${order.id}/cancelled`,
        failureUrl: `${config.appUrl}/checkout/${order.id}/failed`,
        metadata: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          cueVersion: '1',
        },
        clientReferenceId: order.id,
        externalId: order.orderNumber,
        expiresAt: checkoutExpiresAt.toISOString(),
      },
      config,
      `cue-checkout-${order.id}`,
      fetcher,
    );
    assertCheckoutMatchesOrder(
      checkout,
      referenceForOrder(order, checkout.id),
    );
    if (checkout.processingMode !== config.mode) {
      throw new PaymentIntegrityError();
    }
    if (checkout.status !== 'completed') assertRedirectUrl(checkout);
    const effectiveCheckoutExpiresAt = checkout.expiresAt
      ? databaseDate(checkout.expiresAt)
      : checkoutExpiresAt;
    const paymentGraceUntil = new Date(
      effectiveCheckoutExpiresAt.getTime() + config.paymentGraceSeconds * 1000,
    );

    const updatedRows = await tx
      .update(orders)
      .set({
        paymentReference: checkout.id,
        checkoutStatus: checkout.status,
        checkoutExpiresAt: effectiveCheckoutExpiresAt,
        paymentGraceUntil,
      })
      .where(
        and(eq(orders.id, order.id), isNull(orders.paymentReference)),
      )
      .returning();
    const updated = updatedRows[0];
    if (!updated) throw new PaymentIntegrityError();
    const paymentMode = updated.paymentMode;
    if (!paymentMode) throw new PaymentIntegrityError();
    await tx.insert(paymentTransactions).values({
      orderId: updated.id,
      provider: 'yoco',
      checkoutId: checkout.id,
      // The payment ID is attached only after fulfillment/reconciliation
      // validates ownership; never trust a create response to claim it.
      paymentId: null,
      mode: paymentMode,
      amountCents: updated.totalCents,
      currency: 'ZAR',
      // Start as pending; the subsequent authoritative reconciliation attaches
      // the final status and payment ID in the same fulfillment transaction.
      status: 'pending',
    });
    return { order: updated, checkout } as const;
  });

  if (!initial.checkout) {
    if (initial.order.status === 'paid') {
      return { status: 'paid', order: initial.order };
    }
    if (initial.order.status === 'refunded') {
      return { status: 'refunded', order: initial.order };
    }
    if (initial.order.status === 'disputed') {
      return {
        status: 'refund_required',
        order: initial.order,
        refundInitiated: Boolean(initial.order.autoRefundInitiatedAt),
      };
    }
    if (!initial.order.paymentReference) throw new PaymentIntegrityError();
    const checkout = await getYocoCheckout(
      initial.order.paymentReference,
      config,
      fetcher,
    );
    return processCheckout(
      checkout,
      initial.order.id,
      database,
      undefined,
      config,
    );
  }

  // The create response can be stale by the time the transaction commits.
  // Reconcile the current server-side representation before changing order state.
  const currentCheckout = await getYocoCheckout(
    initial.checkout.id,
    config,
    fetcher,
  );
  if (currentCheckout.id !== initial.checkout.id) {
    throw new PaymentIntegrityError();
  }
  return processCheckout(
    currentCheckout,
    initial.order.id,
    database,
    undefined,
    config,
  );
}

export interface PendingPaymentReconciliationResult {
  attempted: number;
  reconciled: number;
  failed: number;
}

/** Bounded cron reconciliation for missed or delayed checkout webhooks. */
export async function reconcilePendingPayments(
  database: Database = getDb(),
  config: YocoConfig = getYocoConfig(),
  fetcher: typeof fetch = fetch,
): Promise<PendingPaymentReconciliationResult> {
  const pending = await database
    .select({ id: orders.id, checkoutId: orders.paymentReference })
    .from(orders)
    .where(
      and(
        inArray(orders.status, ['pending', 'expired']),
        eq(orders.paymentProvider, 'yoco'),
        eq(orders.paymentMode, config.mode),
        isNotNull(orders.paymentReference),
      ),
    )
    .orderBy(asc(orders.createdAt))
    .limit(100);

  let reconciled = 0;
  let failed = 0;
  for (const order of pending) {
    if (!order.checkoutId) continue;
    try {
      const checkout = await getYocoCheckout(
        order.checkoutId,
        config,
        fetcher,
      );
      await processCheckout(
        checkout,
        order.id,
        database,
        undefined,
        config,
      );
      reconciled += 1;
    } catch {
      failed += 1;
    }
  }
  return { attempted: pending.length, reconciled, failed };
}
