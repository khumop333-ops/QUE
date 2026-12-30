import { randomBytes } from 'node:crypto';

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { getDb, type Database } from '@/db/index';
import { events, orderItems, orders, ticketTiers } from '@/db/schema';
import { getFeeConfig, getYocoMode } from '@/lib/env';
import {
  calculateOrderQuote,
  calculateSubtotalCents,
  yocoPaymentMethodSchema,
} from '@/lib/fees';
import {
  EventNotFoundError,
  EventUnavailableError,
  IdempotencyConflictError,
  InsufficientInventoryError,
  InventoryIntegrityError,
  MaxPerOrderError,
  OrderNumberGenerationError,
  OrderValueTooLargeError,
  ReservationValidationError,
  TierNotFoundError,
} from '@/lib/order-errors';

const MAX_POSTGRES_INTEGER = 2_147_483_647;
const uuidSchema = z.string().uuid().transform((value) => value.toLowerCase());
const saPhoneSchema = z.string().regex(/^\+27[1-9][0-9]{8}$/);

export const reserveOrderSchema = z.object({
  eventId: uuidSchema,
  items: z
    .array(
      z.object({
        tierId: uuidSchema,
        quantity: z.number().int().positive().max(1_000_000),
      }),
    )
    .min(1)
    .max(50),
  buyerName: z.string().trim().min(1).max(120),
  buyerEmail: z
    .string()
    .trim()
    .max(254)
    .email()
    .transform((value) => value.toLowerCase()),
  buyerPhone: saPhoneSchema,
  idempotencyKey: z.string().trim().min(1).max(200),
  // Only methods supported by the Yoco Hosted Checkout are accepted. Prices,
  // fees, totals, and buyer IDs are never accepted from the client.
  paymentMethod: yocoPaymentMethodSchema.default('local_card'),
});

export type ReserveOrderInput = z.output<typeof reserveOrderSchema>;
export type OrderRecord = typeof orders.$inferSelect;
export type ReservationItem = Pick<
  typeof orderItems.$inferSelect,
  'tierId' | 'quantity' | 'unitPriceCents'
>;

export interface NormalizedReservationItem {
  tierId: string;
  quantity: number;
}

export type NormalizedReservation = Omit<ReserveOrderInput, 'items'> & {
  items: NormalizedReservationItem[];
};

export interface ReservationResult {
  order: OrderRecord;
  items: ReservationItem[];
  created: boolean;
}

function compareItems(
  left: NormalizedReservationItem,
  right: NormalizedReservationItem,
): number {
  return left.tierId < right.tierId ? -1 : left.tierId > right.tierId ? 1 : 0;
}

/** Aggregate duplicate tiers and impose a deterministic lock order. */
export function normalizeReservationItems(
  items: ReadonlyArray<NormalizedReservationItem>,
): NormalizedReservationItem[] {
  const quantities = new Map<string, number>();

  for (const item of items) {
    const quantity = (quantities.get(item.tierId) ?? 0) + item.quantity;
    if (!Number.isSafeInteger(quantity) || quantity > MAX_POSTGRES_INTEGER) {
      throw new ReservationValidationError(
        'The aggregated quantity for a ticket tier is too large',
      );
    }
    quantities.set(item.tierId, quantity);
  }

  return Array.from(quantities, ([tierId, quantity]) => ({
    tierId,
    quantity,
  })).sort(compareItems);
}

export function normalizeReservation(
  input: ReserveOrderInput,
): NormalizedReservation {
  return {
    ...input,
    items: normalizeReservationItems(input.items),
  };
}

function generateOrderNumber(): string {
  // 64 random bits make collisions exceptionally unlikely; the unique index
  // remains the final backstop and the transaction is retried if it fires.
  return `ORD-${randomBytes(8).toString('hex').toUpperCase()}`;
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: unknown;
  };

  if (candidate.code === '23505' && candidate.constraint === constraint) {
    return true;
  }
  return candidate.cause && candidate.cause !== error
    ? isUniqueViolation(candidate.cause, constraint)
    : false;
}

function assertIdempotencyMatch(
  order: OrderRecord,
  items: ReadonlyArray<ReservationItem>,
  input: NormalizedReservation,
): void {
  const existingItems = items
    .map((item) => ({ tierId: item.tierId, quantity: item.quantity }))
    .sort(compareItems);
  const matches =
    order.eventId === input.eventId &&
    order.buyerName === input.buyerName &&
    order.buyerEmail.toLowerCase() === input.buyerEmail &&
    order.buyerPhone === input.buyerPhone &&
    order.paymentMethod === input.paymentMethod &&
    existingItems.length === input.items.length &&
    existingItems.every(
      (item, index) =>
        item.tierId === input.items[index]?.tierId &&
        item.quantity === input.items[index]?.quantity,
    );

  if (!matches) throw new IdempotencyConflictError();
}

function sortReservationItems(items: ReservationItem[]): ReservationItem[] {
  return items.sort((left, right) =>
    compareItems(
      { tierId: left.tierId, quantity: left.quantity },
      { tierId: right.tierId, quantity: right.quantity },
    ),
  );
}

async function findExistingReservation(
  database: Database,
  input: NormalizedReservation,
): Promise<ReservationResult | null> {
  const existing = await database
    .select()
    .from(orders)
    .where(eq(orders.idempotencyKey, input.idempotencyKey))
    .limit(1);
  const order = existing[0];
  if (!order) return null;

  const items = await database
    .select({
      tierId: orderItems.tierId,
      quantity: orderItems.quantity,
      unitPriceCents: orderItems.unitPriceCents,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id));
  assertIdempotencyMatch(order, items, input);
  return { order, items: sortReservationItems(items), created: false };
}

async function reserveOrderTransaction(
  input: NormalizedReservation,
  database: Database,
): Promise<ReservationResult> {
  return database.transaction(async (tx) => {
    // Serializes retries of the same key without holding a global lock. A
    // hash collision only serializes unrelated keys and cannot corrupt data.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`,
    );

    const existing = await tx
      .select()
      .from(orders)
      .where(eq(orders.idempotencyKey, input.idempotencyKey))
      .limit(1);
    const existingOrder = existing[0];
    if (existingOrder) {
      const existingItems = await tx
        .select({
          tierId: orderItems.tierId,
          quantity: orderItems.quantity,
          unitPriceCents: orderItems.unitPriceCents,
        })
        .from(orderItems)
        .where(eq(orderItems.orderId, existingOrder.id));
      assertIdempotencyMatch(existingOrder, existingItems, input);
      return {
        order: existingOrder,
        items: sortReservationItems(existingItems),
        created: false,
      };
    }

    // Lock the event before tiers so publication changes cannot race a new
    // reservation. Tier IDs are also locked in ascending order below.
    const eventRows = await tx
      .select({
        id: events.id,
        status: events.status,
        feeAbsorbedBy: events.feeAbsorbedBy,
        ended: sql<boolean>`${events.endsAt} <= NOW()`,
      })
      .from(events)
      .where(eq(events.id, input.eventId))
      .limit(1)
      .for('update');
    const event = eventRows[0];
    if (!event) throw new EventNotFoundError();
    if (event.status !== 'published' || event.ended) {
      throw new EventUnavailableError();
    }

    const tierIds = input.items.map((item) => item.tierId);
    const tierRows = await tx
      .select()
      .from(ticketTiers)
      .where(
        and(
          inArray(ticketTiers.id, tierIds),
          eq(ticketTiers.eventId, input.eventId),
        ),
      )
      .orderBy(asc(ticketTiers.id))
      .for('update');

    if (tierRows.length !== tierIds.length) throw new TierNotFoundError();
    const tiersById = new Map(tierRows.map((tier) => [tier.id, tier]));

    for (const item of input.items) {
      const tier = tiersById.get(item.tierId);
      if (!tier) throw new TierNotFoundError();
      if (item.quantity > tier.maxPerOrder) throw new MaxPerOrderError();
    }

    const reservedItems: Array<
      NormalizedReservationItem & { unitPriceCents: number }
    > = [];

    // The conditional updates are the final inventory guard. The predicates
    // use database time and include event ownership to prevent cross-event
    // tier references. Any zero-row update rolls back every earlier update.
    for (const item of input.items) {
      const updated = await tx
        .update(ticketTiers)
        .set({
          availableQuantity: sql`${ticketTiers.availableQuantity} - ${item.quantity}`,
          reservedQuantity: sql`${ticketTiers.reservedQuantity} + ${item.quantity}`,
        })
        .where(
          sql`${ticketTiers.id} = ${item.tierId}
            AND ${ticketTiers.eventId} = ${input.eventId}
            AND ${ticketTiers.availableQuantity} >= ${item.quantity}
            AND (${ticketTiers.salesStart} IS NULL OR ${ticketTiers.salesStart} <= NOW())
            AND (${ticketTiers.salesEnd} IS NULL OR ${ticketTiers.salesEnd} >= NOW())`,
        )
        .returning({
          id: ticketTiers.id,
          priceCents: ticketTiers.priceCents,
        });

      if (updated.length !== 1) throw new InsufficientInventoryError();
      reservedItems.push({
        ...item,
        unitPriceCents: updated[0].priceCents,
      });
    }

    let subtotalCents: number;
    try {
      subtotalCents = calculateSubtotalCents(reservedItems);
    } catch (error) {
      if (error instanceof RangeError) throw new OrderValueTooLargeError();
      throw error;
    }

    let quote: ReturnType<typeof calculateOrderQuote>;
    try {
      quote = calculateOrderQuote(
        {
          subtotalCents,
          feeAbsorbedBy: event.feeAbsorbedBy,
          paymentMethod: input.paymentMethod,
        },
        getFeeConfig(),
      );
    } catch (error) {
      if (error instanceof RangeError) throw new OrderValueTooLargeError();
      throw error;
    }

    const insertedOrders = await tx
      .insert(orders)
      .values({
        orderNumber: generateOrderNumber(),
        eventId: input.eventId,
        // Authentication is introduced in a later step. Never trust a buyer ID
        // supplied by the browser; guest checkout is the safe default here.
        buyerId: null,
        buyerName: input.buyerName,
        buyerEmail: input.buyerEmail,
        buyerPhone: input.buyerPhone,
        status: 'pending',
        subtotalCents: quote.subtotalCents,
        bookingFeeCents: quote.bookingFeeCents,
        gatewayFeeEstimateCents: quote.gatewayFeeEstimateCents,
        totalCents: quote.totalCents,
        idempotencyKey: input.idempotencyKey,
        paymentProvider: 'yoco',
        paymentMode: getYocoMode(),
        paymentMethod: input.paymentMethod,
        expiresAt: sql`NOW() + INTERVAL '10 minutes'`,
      })
      .returning();
    const order = insertedOrders[0];
    if (!order) throw new InventoryIntegrityError();

    const insertedItems = await tx
      .insert(orderItems)
      .values(
        reservedItems.map((item) => ({
          orderId: order.id,
          tierId: item.tierId,
          quantity: item.quantity,
          unitPriceCents: item.unitPriceCents,
        })),
      )
      .returning({
        tierId: orderItems.tierId,
        quantity: orderItems.quantity,
        unitPriceCents: orderItems.unitPriceCents,
      });

    return {
      order,
      items: sortReservationItems(insertedItems),
      created: true,
    };
  });
}

/**
 * Atomically reserve inventory and create a pending order. The optional
 * database argument is useful for integration tests and transactional workers.
 */
export async function reserveOrder(
  input: ReserveOrderInput,
  database: Database = getDb(),
): Promise<ReservationResult> {
  const normalized = normalizeReservation(input);

  // A rare order-number collision rolls back the whole transaction, including
  // inventory holds. Retry the complete operation rather than weakening the
  // unique constraint or leaving a partially reserved order.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await reserveOrderTransaction(normalized, database);
    } catch (error) {
      if (
        attempt < 4 &&
        isUniqueViolation(error, 'orders_order_number_unique_idx')
      ) {
        continue;
      }
      if (isUniqueViolation(error, 'orders_idempotency_key_unique_idx')) {
        const existing = await findExistingReservation(database, normalized);
        if (existing) return existing;
      }
      if (attempt === 4 && isUniqueViolation(error, 'orders_order_number_unique_idx')) {
        throw new OrderNumberGenerationError();
      }
      throw error;
    }
  }

  throw new OrderNumberGenerationError();
}
