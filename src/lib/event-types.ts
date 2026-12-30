export type PublicPaymentMethod = 'local_card' | 'international_card';
export type FeeAbsorbedBy = 'buyer' | 'organizer';
export type PublicEventStatus = 'published' | 'sold_out' | 'ended' | 'cancelled';
export type TicketStatus = 'valid' | 'checked_in' | 'revoked';

export interface PublicEventTier {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  availableQuantity: number;
  maxPerOrder: number;
  salesStart: string | null;
  salesEnd: string | null;
  sortOrder: number;
  salesStatus: 'on_sale' | 'scheduled' | 'closed';
}

export interface PublicEventSummary {
  id: string;
  slug: string;
  title: string;
  startsAt: string;
  endsAt: string;
  venueName: string;
  city: string;
  posterUrl: string | null;
  status: PublicEventStatus;
  organizerName: string;
}

export interface PublicEvent extends PublicEventSummary {
  description: string | null;
  address: string;
  doorsOpenAt: string | null;
  feeAbsorbedBy: FeeAbsorbedBy;
  canPurchase: boolean;
  tiers: PublicEventTier[];
}

export interface QuoteItem {
  tierId: string;
  tierName: string;
  quantity: number;
  unitPriceCents: number;
}

export interface FeeBreakdown {
  percentageCents: number;
  fixedCents: number;
  feeExclVatCents: number;
  vatCents: number;
  feeInclVatCents: number;
}

export interface QuoteResponse {
  eventId: string;
  items: QuoteItem[];
  subtotalCents: number;
  bookingFeeCents: number;
  gatewayFeeEstimateCents: number;
  totalCents: number;
  buyerBookingFeeCents: number;
  buyerGatewayFeeCents: number;
  feeAbsorbedBy: FeeAbsorbedBy;
  paymentMethod: PublicPaymentMethod;
  gatewayFee: FeeBreakdown;
}

export interface ReservationOrder {
  id: string;
  orderNumber: string;
  eventId: string;
  status: 'pending' | 'paid' | 'expired' | 'refunded' | 'disputed';
  subtotalCents: number;
  bookingFeeCents: number;
  gatewayFeeEstimateCents: number;
  totalCents: number;
  paymentProvider: 'yoco' | 'paystack';
  paymentMode: 'test' | 'live' | null;
  paymentMethod: PublicPaymentMethod | 'capitec_pay' | 'ozow_eft' | null;
  expiresAt: string;
  createdAt: string;
  paidAt?: string | null;
}

export interface ConfirmationOrder {
  id: string;
  orderNumber: string;
  status: ReservationOrder['status'];
  subtotalCents: number;
  bookingFeeCents: number;
  gatewayFeeEstimateCents: number;
  totalCents: number;
  paidAt: string | null;
  paymentMethod: PublicPaymentMethod | null;
  feeAbsorbedBy: FeeAbsorbedBy;
}

export interface ConfirmationEvent {
  slug: string;
  title: string;
  startsAt: string;
  endsAt: string;
  venueName: string;
  city: string;
  status: PublicEventStatus | 'draft';
}

export interface ConfirmationItem {
  tierId: string;
  tierName: string;
  quantity: number;
  unitPriceCents: number;
}

export interface ConfirmationTicket {
  id: string;
  tierName: string;
  status: TicketStatus;
  /** A rendered image for the authorized buyer; never a raw QR token. */
  qrDataUrl: string | null;
}

export interface ConfirmationResponse {
  order: ConfirmationOrder;
  event: ConfirmationEvent;
  items: ConfirmationItem[];
  tickets: ConfirmationTicket[];
}
