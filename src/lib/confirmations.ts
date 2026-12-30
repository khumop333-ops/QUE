import { timingSafeEqual } from 'node:crypto';

import QRCode from 'qrcode';
import { eq } from 'drizzle-orm';

import { getDb, type Database } from '@/db/index';
import {
  events,
  orderItems,
  orders,
  ticketTiers,
  tickets,
} from '@/db/schema';
import type {
  ConfirmationResponse,
  PublicPaymentMethod,
} from '@/lib/event-types';

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function publicPaymentMethod(
  value: typeof orders.$inferSelect.paymentMethod,
): PublicPaymentMethod | null {
  return value === 'local_card' || value === 'international_card'
    ? value
    : null;
}

/**
 * Return a buyer-safe confirmation only after the per-order guest cookie has
 * been verified. A Yoco success redirect alone never fulfills an order here.
 */
export async function getOrderConfirmation(
  orderId: string,
  reservationKey: string,
  database: Database = getDb(),
): Promise<ConfirmationResponse | null> {
  const orderRows = await database
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  const order = orderRows[0];
  if (!order || !safeEqual(order.idempotencyKey, reservationKey)) return null;

  const [eventRows, itemRows] = await Promise.all([
    database
      .select()
      .from(events)
      .where(eq(events.id, order.eventId))
      .limit(1),
    database
      .select({
        tierId: orderItems.tierId,
        tierName: ticketTiers.name,
        quantity: orderItems.quantity,
        unitPriceCents: orderItems.unitPriceCents,
      })
      .from(orderItems)
      .innerJoin(ticketTiers, eq(orderItems.tierId, ticketTiers.id))
      .where(eq(orderItems.orderId, order.id)),
  ]);
  // Do not even read raw QR material for pending, expired, or refunded orders.
  const ticketRows =
    order.status === 'paid'
      ? await database
          .select({
            id: tickets.id,
            status: tickets.status,
            qrToken: tickets.qrToken,
            tierName: ticketTiers.name,
          })
          .from(tickets)
          .innerJoin(ticketTiers, eq(tickets.tierId, ticketTiers.id))
          .where(eq(tickets.orderId, order.id))
      : [];
  const event = eventRows[0];
  if (!event) return null;

  const confirmationTickets = [];
  if (order.status === 'paid') {
    for (const ticket of ticketRows) {
      const qrDataUrl =
        ticket.status === 'valid'
          ? await QRCode.toDataURL(ticket.qrToken, {
              errorCorrectionLevel: 'M',
              margin: 2,
              width: 320,
              color: { dark: '#17251f', light: '#ffffff' },
            })
          : null;
      confirmationTickets.push({
        id: ticket.id,
        tierName: ticket.tierName,
        status: ticket.status,
        qrDataUrl,
      });
    }
  }

  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      subtotalCents: order.subtotalCents,
      bookingFeeCents: order.bookingFeeCents,
      gatewayFeeEstimateCents: order.gatewayFeeEstimateCents,
      totalCents: order.totalCents,
      paidAt: iso(order.paidAt),
      paymentMethod: publicPaymentMethod(order.paymentMethod),
      feeAbsorbedBy: event.feeAbsorbedBy,
    },
    event: {
      slug: event.slug,
      title: event.title,
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
      venueName: event.venueName,
      city: event.city,
      status: event.status,
    },
    items: itemRows,
    tickets: confirmationTickets,
  };
}
