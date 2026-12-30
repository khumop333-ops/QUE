import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { getDb, type Database } from '@/db/index';
import { events, organizers, ticketTiers } from '@/db/schema';
import { getFeeConfig } from '@/lib/env';
import {
  calculateOrderQuote,
  calculateSubtotalCents,
  yocoPaymentMethodSchema,
} from '@/lib/fees';
import {
  EventUnavailableError,
  InsufficientInventoryError,
  MaxPerOrderError,
  OrderValueTooLargeError,
  TierNotFoundError,
} from '@/lib/order-errors';
import { normalizeReservationItems } from '@/lib/orders';
import type {
  PublicEvent,
  PublicEventStatus,
  PublicEventSummary,
  PublicEventTier,
  QuoteResponse,
} from '@/lib/event-types';

const uuidSchema = z.string().uuid().transform((value) => value.toLowerCase());

export const publicQuoteSchema = z.object({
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
  paymentMethod: yocoPaymentMethodSchema.default('local_card'),
});

export type PublicQuoteInput = z.output<typeof publicQuoteSchema>;

type EventRow = typeof events.$inferSelect;
type TierRow = typeof ticketTiers.$inferSelect;

function iso(value: Date): string {
  return value.toISOString();
}

function publicStatus(status: EventRow['status']): PublicEventStatus | null {
  return status === 'draft' ? null : status;
}

function toPublicTier(
  tier: TierRow,
  databaseTime: Date,
): PublicEventTier {
  const salesStatus =
    tier.salesStart && tier.salesStart.getTime() > databaseTime.getTime()
      ? 'scheduled'
      : tier.salesEnd && tier.salesEnd.getTime() < databaseTime.getTime()
        ? 'closed'
        : 'on_sale';
  return {
    id: tier.id,
    name: tier.name,
    description: tier.description,
    priceCents: tier.priceCents,
    availableQuantity: salesStatus === 'on_sale' ? tier.availableQuantity : 0,
    maxPerOrder: tier.maxPerOrder,
    salesStart: tier.salesStart ? iso(tier.salesStart) : null,
    salesEnd: tier.salesEnd ? iso(tier.salesEnd) : null,
    sortOrder: tier.sortOrder,
    salesStatus,
  };
}

async function databaseNow(database: Database): Promise<Date> {
  const result = await database.execute<{ now: unknown }>(sql`SELECT NOW() AS now`);
  const value = result.rows[0]?.now;
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid database time');
  return date;
}

/** Read only public event fields; drafts never appear on the public site. */
export async function getPublicEventBySlug(
  slug: string,
  database: Database = getDb(),
): Promise<PublicEvent | null> {
  const rows = await database
    .select({
      event: events,
      organizerName: organizers.businessName,
    })
    .from(events)
    .innerJoin(organizers, eq(events.organizerId, organizers.id))
    .where(
      and(
        eq(events.slug, slug),
        inArray(events.status, ['published', 'sold_out', 'ended', 'cancelled']),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;

  const [now, tierRows] = await Promise.all([
    databaseNow(database),
    database
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.eventId, row.event.id))
      .orderBy(asc(ticketTiers.sortOrder), asc(ticketTiers.id)),
  ]);
  const event = row.event;
  const status = publicStatus(event.status);
  if (!status) return null;

  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    description: event.description,
    startsAt: iso(event.startsAt),
    endsAt: iso(event.endsAt),
    doorsOpenAt: event.doorsOpenAt ? iso(event.doorsOpenAt) : null,
    venueName: event.venueName,
    address: event.address,
    city: event.city,
    posterUrl: event.posterUrl,
    status,
    organizerName: row.organizerName,
    feeAbsorbedBy: event.feeAbsorbedBy,
    canPurchase: status === 'published' && event.endsAt.getTime() > now.getTime(),
    tiers: tierRows.map((tier) => toPublicTier(tier, now)),
  };
}

export async function getPublicEvents(
  database: Database = getDb(),
): Promise<PublicEventSummary[]> {
  const rows = await database
    .select({ event: events, organizerName: organizers.businessName })
    .from(events)
    .innerJoin(organizers, eq(events.organizerId, organizers.id))
    .where(
      and(
        inArray(events.status, ['published', 'sold_out']),
        sql`${events.endsAt} > NOW()`,
      ),
    )
    .orderBy(asc(events.startsAt), asc(events.id));

  return rows.flatMap((row) => {
    const status = publicStatus(row.event.status);
    if (!status) return [];
    const event = row.event;
    return [
      {
        id: event.id,
        slug: event.slug,
        title: event.title,
        startsAt: iso(event.startsAt),
        endsAt: iso(event.endsAt),
        venueName: event.venueName,
        city: event.city,
        posterUrl: event.posterUrl,
        status,
        organizerName: row.organizerName,
      },
    ];
  });
}

/**
 * Calculate a non-binding preview without changing inventory. Reservation still
 * repeats every check in its atomic transaction before creating the order.
 */
export async function calculatePublicQuote(
  input: PublicQuoteInput,
  database: Database = getDb(),
): Promise<QuoteResponse> {
  const items = normalizeReservationItems(input.items);
  const eventRows = await database
    .select({
      id: events.id,
      status: events.status,
      feeAbsorbedBy: events.feeAbsorbedBy,
      ended: sql<boolean>`${events.endsAt} <= NOW()`,
    })
    .from(events)
    .where(eq(events.id, input.eventId))
    .limit(1);
  const event = eventRows[0];
  if (!event || event.status !== 'published' || event.ended) {
    throw new EventUnavailableError();
  }

  const tierIds = items.map((item) => item.tierId);
  const tierRows = await database
    .select()
    .from(ticketTiers)
    .where(
      and(
        inArray(ticketTiers.id, tierIds),
        eq(ticketTiers.eventId, input.eventId),
      ),
    )
    .orderBy(asc(ticketTiers.id));
  if (tierRows.length !== tierIds.length) throw new TierNotFoundError();

  const now = await databaseNow(database);
  const tiersById = new Map(tierRows.map((tier) => [tier.id, tier]));
  for (const item of items) {
    const tier = tiersById.get(item.tierId);
    if (!tier) throw new TierNotFoundError();
    if (item.quantity > tier.maxPerOrder) throw new MaxPerOrderError();
    const onSale =
      (!tier.salesStart || tier.salesStart.getTime() <= now.getTime()) &&
      (!tier.salesEnd || tier.salesEnd.getTime() >= now.getTime());
    if (!onSale || tier.availableQuantity < item.quantity) {
      throw new InsufficientInventoryError();
    }
  }

  const quoteItems = items.map((item) => {
    const tier = tiersById.get(item.tierId);
    if (!tier) throw new TierNotFoundError();
    return {
      tierId: tier.id,
      tierName: tier.name,
      quantity: item.quantity,
      unitPriceCents: tier.priceCents,
    };
  });
  let subtotalCents: number;
  let quote: ReturnType<typeof calculateOrderQuote>;
  try {
    subtotalCents = calculateSubtotalCents(quoteItems);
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

  return {
    eventId: event.id,
    items: quoteItems,
    ...quote,
  };
}
