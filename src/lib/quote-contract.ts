import type { QuoteResponse, ReservationOrder } from '@/lib/event-types';

/** Ensure a reservation has not changed the quote shown before Yoco redirect. */
export function quoteMatchesOrder(
  quote: Pick<
    QuoteResponse,
    'subtotalCents' | 'bookingFeeCents' | 'gatewayFeeEstimateCents' | 'totalCents'
  >,
  order: Pick<
    ReservationOrder,
    'subtotalCents' | 'bookingFeeCents' | 'gatewayFeeEstimateCents' | 'totalCents'
  >,
): boolean {
  return (
    quote.subtotalCents === order.subtotalCents &&
    quote.bookingFeeCents === order.bookingFeeCents &&
    quote.gatewayFeeEstimateCents === order.gatewayFeeEstimateCents &&
    quote.totalCents === order.totalCents
  );
}
