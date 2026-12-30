import { formatZar } from '@/lib/money';
import type {
  FeeAbsorbedBy,
  FeeBreakdown,
  PublicPaymentMethod,
} from '@/lib/event-types';

export interface SummaryItem {
  tierId: string;
  tierName: string;
  quantity: number;
  unitPriceCents: number;
}

interface OrderSummaryProps {
  items: SummaryItem[];
  subtotalCents: number;
  bookingFeeCents: number;
  gatewayFeeEstimateCents: number;
  totalCents: number;
  feeAbsorbedBy: FeeAbsorbedBy;
  paymentMethod?: PublicPaymentMethod;
  gatewayFee?: FeeBreakdown;
  compact?: boolean;
  totalLabel?: string;
}

export function OrderSummary({
  items,
  subtotalCents,
  bookingFeeCents,
  gatewayFeeEstimateCents,
  totalCents,
  feeAbsorbedBy,
  paymentMethod,
  gatewayFee,
  compact = false,
  totalLabel = 'Total to pay',
}: OrderSummaryProps) {
  const buyerAbsorbs = feeAbsorbedBy === 'buyer';
  return (
    <div>
      <div className="space-y-3">
        {items.map((item) => (
          <div key={item.tierId} className="flex justify-between gap-4 text-sm">
            <span className="text-ink/70">
              {item.tierName} <span className="text-ink/45">× {item.quantity}</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">
              {formatZar(item.unitPriceCents * item.quantity)}
            </span>
          </div>
        ))}
      </div>
      <div className="my-5 border-t border-dashed border-ink/15" />
      <dl className="space-y-3 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-ink/60">Ticket subtotal</dt>
          <dd className="font-medium tabular-nums">{formatZar(subtotalCents)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-ink/60">
            Booking fee
            <span className="ml-1 text-xs text-ink/40">
              {buyerAbsorbs ? 'included' : 'organizer covers'}
            </span>
          </dt>
          <dd className="font-medium tabular-nums">{formatZar(bookingFeeCents)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-ink/60">
            Yoco processing
            <span className="ml-1 text-xs text-ink/40">
              {buyerAbsorbs ? 'included, incl. VAT' : 'organizer covers'}
            </span>
          </dt>
          <dd className="font-medium tabular-nums">
            {formatZar(gatewayFeeEstimateCents)}
          </dd>
        </div>
      </dl>
      {gatewayFee && paymentMethod && !compact ? (
        <details className="mt-4 rounded-xl bg-cream px-4 py-3 text-xs text-ink/60">
          <summary className="cursor-pointer font-semibold text-forest">
            Processing fee breakdown
          </summary>
          <dl className="mt-3 space-y-2">
            <div className="flex justify-between gap-4">
              <dt>Fee before VAT</dt>
              <dd>{formatZar(gatewayFee.feeExclVatCents)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>VAT</dt>
              <dd>{formatZar(gatewayFee.vatCents)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>
                {paymentMethod === 'local_card' ? 'Local' : 'International'} card estimate
              </dt>
              <dd>{formatZar(gatewayFee.feeInclVatCents)}</dd>
            </div>
          </dl>
        </details>
      ) : null}
      <div className="mt-5 flex items-end justify-between gap-4 border-t border-ink/10 pt-5">
        <div>
          <p className="text-sm font-bold">{totalLabel}</p>
          <p className="mt-1 text-xs text-ink/45">ZAR · exact charged amount</p>
        </div>
        <p className="text-2xl font-black tracking-tight tabular-nums text-forest">
          {formatZar(totalCents)}
        </p>
      </div>
    </div>
  );
}
