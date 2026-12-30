import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';

import { getDb, type Database } from '@/db/index';
import {
  orderItems,
  orders,
  paymentTransactions,
  ticketTiers,
} from '@/db/schema';
import { InventoryIntegrityError } from '@/lib/order-errors';

const MAX_EXPIRED_ORDERS = 100;
const MAX_POSTGRES_INTEGER = 2_147_483_647;

export interface ExpiryResult {
  expiredOrders: number;
  restoredTiers: number;
}

/**
 * Expire up to 100 pending holds and restore their inventory in one transaction.
 * SKIP LOCKED prevents the worker from competing with payment or reservation
 * transactions for the same order rows.
 */
export async function releaseExpiredOrders(
  database: Database = getDb(),
): Promise<ExpiryResult> {
  return database.transaction(async (tx) => {
    const expiredOrders = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'pending'),
          lt(orders.expiresAt, sql`NOW()`),
          // A Yoco payment already in progress may finish shortly after the
          // hosted checkout expires. Do not release its inventory during that
          // grace window; late payments are reconciled separately.
          sql`(${orders.paymentGraceUntil} IS NULL
            OR ${orders.paymentGraceUntil} <= NOW())`,
        ),
      )
      .orderBy(asc(orders.expiresAt), asc(orders.id))
      .limit(MAX_EXPIRED_ORDERS)
      .for('update', { skipLocked: true });

    if (expiredOrders.length === 0) {
      return { expiredOrders: 0, restoredTiers: 0 };
    }

    const orderIds = expiredOrders.map((order) => order.id);
    const items = await tx
      .select({
        orderId: orderItems.orderId,
        tierId: orderItems.tierId,
        quantity: orderItems.quantity,
        eventId: orders.eventId,
        tierEventId: ticketTiers.eventId,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(ticketTiers, eq(orderItems.tierId, ticketTiers.id))
      .where(inArray(orderItems.orderId, orderIds));

    const orderIdsWithItems = new Set(items.map((item) => item.orderId));
    if (
      expiredOrders.some((order) => !orderIdsWithItems.has(order.id)) ||
      items.some((item) => item.eventId !== item.tierEventId)
    ) {
      throw new InventoryIntegrityError();
    }

    const quantitiesByTier = new Map<string, number>();
    for (const item of items) {
      const quantity = (quantitiesByTier.get(item.tierId) ?? 0) + item.quantity;
      if (
        !Number.isSafeInteger(quantity) ||
        quantity > MAX_POSTGRES_INTEGER
      ) {
        throw new InventoryIntegrityError();
      }
      quantitiesByTier.set(item.tierId, quantity);
    }

    const expired = await tx
      .update(orders)
      .set({ status: 'expired' })
      .where(
        and(
          inArray(orders.id, orderIds),
          eq(orders.status, 'pending'),
        ),
      )
      .returning({ id: orders.id });

    if (expired.length !== orderIds.length) {
      throw new InventoryIntegrityError();
    }

    await tx
      .update(paymentTransactions)
      .set({ status: 'expired', updatedAt: sql`NOW()` })
      .where(
        and(
          inArray(paymentTransactions.orderId, orderIds),
          inArray(paymentTransactions.status, [
            'pending',
            'processing',
            'requires_action',
          ]),
        ),
      );

    const tierIds = Array.from(quantitiesByTier.keys()).sort();
    for (const tierId of tierIds) {
      const quantity = quantitiesByTier.get(tierId);
      if (!quantity) throw new InventoryIntegrityError();

      const restored = await tx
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

      // A missing row or insufficient reserved quantity indicates a payment,
      // reservation, or legacy-data race. Roll back the entire batch instead
      // of allowing negative inventory or double-restoring a hold.
      if (restored.length !== 1) throw new InventoryIntegrityError();
    }

    return {
      expiredOrders: expired.length,
      restoredTiers: tierIds.length,
    };
  });
}
