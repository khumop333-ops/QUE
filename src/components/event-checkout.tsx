'use client';

import { FormEvent, useRef, useState } from 'react';

import { OrderSummary } from '@/components/order-summary';
import { formatEventDate, formatEventDateTime } from '@/lib/event-format';
import type {
  PublicEvent,
  PublicEventTier,
  PublicPaymentMethod,
  QuoteResponse,
  ReservationOrder,
} from '@/lib/event-types';
import { formatZar } from '@/lib/money';
import { quoteMatchesOrder } from '@/lib/quote-contract';
import { parseYocoRedirectUrl } from '@/lib/yoco-redirect';

type Step = 'tickets' | 'review' | 'payment';

interface ReserveResponse {
  order: ReservationOrder;
}

interface InitializeResponse {
  status: 'redirect' | 'duplicate' | 'paid' | 'refunded' | 'pending';
  redirectUrl?: string;
}

class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `cue-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function apiRequest<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  const data = (await response.json().catch(() => null)) as
    | { error?: { message?: string; code?: string } }
    | T
    | null;
  if (!response.ok) {
    const errorBody = data as { error?: { message?: string; code?: string } } | null;
    throw new ApiRequestError(
      errorBody?.error?.message ?? 'Something went wrong. Please try again.',
      response.status,
      errorBody?.error?.code,
    );
  }
  if (data === null) throw new Error('The server returned an empty response.');
  return data as T;
}

function tierAvailability(tier: PublicEventTier, event: PublicEvent): string {
  if (!event.canPurchase) return event.status === 'sold_out' ? 'Sold out' : 'Sales closed';
  if (tier.salesStatus === 'scheduled') return 'Sales not open yet';
  if (tier.salesStatus === 'closed') return 'Sales closed';
  if (tier.availableQuantity === 0) return 'Sold out';
  if (tier.availableQuantity <= 10) return `Only ${tier.availableQuantity} left`;
  return 'Available';
}

function StepIndicator({ step }: { step: Step }) {
  const steps: Array<{ id: Step; number: number; label: string }> = [
    { id: 'tickets', number: 1, label: 'Tickets' },
    { id: 'review', number: 2, label: 'Review' },
    { id: 'payment', number: 3, label: 'Yoco' },
  ];
  const current = steps.findIndex((item) => item.id === step);
  return (
    <ol className="mb-7 grid grid-cols-3 gap-2" aria-label="Checkout progress">
      {steps.map((item, index) => {
        const active = index === current;
        const complete = index < current;
        return (
          <li key={item.id} className="flex items-center gap-2">
            <span
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black ${
                active || complete
                  ? 'bg-forest text-white'
                  : 'bg-ink/8 text-ink/45'
              }`}
              aria-current={active ? 'step' : undefined}
            >
              {complete ? '✓' : item.number}
            </span>
            <span
              className={`text-xs font-bold ${active ? 'text-forest' : 'text-ink/40'}`}
            >
              {item.label}
            </span>
            {index < steps.length - 1 ? (
              <span className="ml-auto h-px w-3 bg-ink/10 sm:w-5" aria-hidden="true" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const inputClass =
  'mt-1.5 w-full rounded-xl border border-ink/15 bg-white px-3.5 py-3 text-sm text-ink placeholder:text-ink/30 focus:border-forest focus:outline-none';

export function EventCheckout({ event }: { event: PublicEvent }) {
  const [step, setStep] = useState<Step>('tickets');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [paymentMethod, setPaymentMethod] =
    useState<PublicPaymentMethod>('local_card');
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [order, setOrder] = useState<ReservationOrder | null>(null);
  const [buyer, setBuyer] = useState({ name: '', email: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totalChanged, setTotalChanged] = useState(false);
  const [showReserveAgain, setShowReserveAgain] = useState(false);
  const idempotencyKey = useRef<string | null>(null);

  const selectedItems = event.tiers.flatMap((tier) => {
    const quantity = quantities[tier.id] ?? 0;
    return quantity > 0 ? [{ tierId: tier.id, quantity }] : [];
  });
  const selectedCount = selectedItems.reduce((sum, item) => sum + item.quantity, 0);

  function changeQuantity(tier: PublicEventTier, delta: number) {
    const current = quantities[tier.id] ?? 0;
    const maximum = Math.min(tier.maxPerOrder, tier.availableQuantity);
    const next = Math.max(0, Math.min(maximum, current + delta));
    setQuantities((previous) => ({ ...previous, [tier.id]: next }));
    setError(null);
  }

  async function reviewOrder() {
    if (selectedItems.length === 0) {
      setError('Choose at least one ticket to continue.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const nextQuote = await apiRequest<QuoteResponse>('/api/quotes', {
        method: 'POST',
        body: JSON.stringify({
          eventId: event.id,
          items: selectedItems,
          paymentMethod,
        }),
      });
      setQuote(nextQuote);
      setOrder(null);
      setTotalChanged(false);
      setShowReserveAgain(false);
      idempotencyKey.current = newIdempotencyKey();
      setStep('review');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to calculate your quote.');
    } finally {
      setBusy(false);
    }
  }

  async function reserveAndContinue(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      const key = idempotencyKey.current ?? newIdempotencyKey();
      idempotencyKey.current = key;
      const result = await apiRequest<ReserveResponse>('/api/orders/reserve', {
        method: 'POST',
        body: JSON.stringify({
          eventId: event.id,
          items: selectedItems,
          buyerName: buyer.name,
          buyerEmail: buyer.email,
          buyerPhone: buyer.phone,
          paymentMethod,
          idempotencyKey: key,
        }),
      });
      setOrder(result.order);
      setTotalChanged(!quoteMatchesOrder(quote, result.order));
      setShowReserveAgain(false);
      setStep('payment');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to reserve your tickets.');
    } finally {
      setBusy(false);
    }
  }

  async function payWithYoco() {
    if (!order) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiRequest<InitializeResponse>('/api/payments/initialize', {
        method: 'POST',
        body: JSON.stringify({ orderId: order.id }),
      });
      if (result.status === 'redirect' && result.redirectUrl) {
        const redirectUrl = parseYocoRedirectUrl(result.redirectUrl);
        window.location.assign(redirectUrl);
        return;
      }
      if (
        result.status === 'paid' ||
        result.status === 'refunded' ||
        result.status === 'duplicate'
      ) {
        window.location.assign(`/orders/${order.id}/confirmation`);
        return;
      }
      throw new Error('Yoco is not ready yet. Please try again shortly.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to open Yoco checkout.');
      if (
        cause instanceof ApiRequestError &&
        (cause.status === 403 ||
          cause.status === 410 ||
          cause.code === 'CHECKOUT_EXPIRED')
      ) {
        setShowReserveAgain(true);
      }
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    setStep('tickets');
    setQuote(null);
    setOrder(null);
    setError(null);
    setTotalChanged(false);
    setShowReserveAgain(false);
    idempotencyKey.current = null;
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-12">
      <section>
        <div className="relative overflow-hidden rounded-[2rem] bg-forest text-white shadow-xl shadow-forest/10">
          {event.posterUrl ? (
            // Posters are organizer-supplied public images; no remote host allowlist is needed.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={event.posterUrl}
              alt=""
              className="h-64 w-full object-cover sm:h-80"
            />
          ) : (
            <div className="relative flex h-64 flex-col justify-between overflow-hidden p-7 sm:h-80 sm:p-10">
              <div className="absolute -right-16 -top-20 h-72 w-72 rounded-full border-[42px] border-lime/15" />
              <div className="absolute -bottom-24 -left-10 h-64 w-64 rounded-full bg-lime/10" />
              <div className="relative flex items-center justify-between">
                <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.16em] text-lime">
                  {event.organizerName}
                </span>
                <span className="text-xs font-semibold text-white/60">CUE EVENT</span>
              </div>
              <div className="relative">
                <p className="text-sm font-semibold text-lime">
                  {formatEventDate(event.startsAt)}
                </p>
                <p className="mt-3 max-w-md text-3xl font-black leading-tight tracking-[-0.04em] sm:text-4xl">
                  {event.title}
                </p>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-6 py-5 text-sm text-white/75 sm:px-8">
            <span className="inline-flex items-center gap-2">
              <span aria-hidden="true">◷</span>
              {formatEventDateTime(event.startsAt)}
            </span>
            <span className="inline-flex items-center gap-2">
              <span aria-hidden="true">⌖</span>
              {event.venueName}, {event.city}
            </span>
          </div>
        </div>

        <div className="mt-8">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-forest">
              {event.organizerName}
            </p>
            <span className="rounded-full bg-moss px-2.5 py-1 text-xs font-bold text-forest">
              {event.status === 'published' && event.canPurchase
                ? 'Tickets available'
                : event.status === 'sold_out'
                  ? 'Sold out'
                  : 'Sales closed'}
            </span>
          </div>
          <h1 className="mt-3 text-4xl font-black leading-[1.05] tracking-[-0.045em] text-ink sm:text-5xl">
            {event.title}
          </h1>
          <p className="mt-5 text-base leading-7 text-ink/65">
            {formatEventDateTime(event.startsAt)} · {event.venueName}, {event.city}
          </p>
          <p className="mt-2 text-sm leading-6 text-ink/50">{event.address}</p>
          {event.doorsOpenAt ? (
            <p className="mt-2 text-sm font-semibold text-forest">
              Doors open {formatEventDateTime(event.doorsOpenAt)}
            </p>
          ) : null}
          {event.description ? (
            <div className="mt-8 border-t border-ink/10 pt-7">
              <h2 className="text-lg font-black tracking-tight">About this event</h2>
              <p className="mt-3 whitespace-pre-line text-sm leading-7 text-ink/65">
                {event.description}
              </p>
            </div>
          ) : null}
        </div>
      </section>

      <aside className="lg:sticky lg:top-6 lg:self-start">
        <div className="rounded-[1.75rem] border border-ink/10 bg-white p-5 shadow-xl shadow-ink/5 sm:p-6">
          <StepIndicator step={step} />
          {error ? (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-5 text-red-800"
            >
              {error}
            </div>
          ) : null}

          {step === 'tickets' ? (
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-black tracking-tight">Choose your tickets</h2>
                  <p className="mt-1 text-xs leading-5 text-ink/50">
                    Prices and fees are calculated by CUE.
                  </p>
                </div>
                <span className="rounded-full bg-cream px-2.5 py-1 text-xs font-bold text-ink/55">
                  {selectedCount} selected
                </span>
              </div>

              <div className="mt-5 space-y-3">
                {event.tiers.length === 0 ? (
                  <p className="rounded-xl bg-cream p-4 text-sm text-ink/55">
                    Ticket categories are not available yet.
                  </p>
                ) : null}
                {event.tiers.map((tier) => {
                  const quantity = quantities[tier.id] ?? 0;
                  const disabled = !event.canPurchase || tier.salesStatus !== 'on_sale' || tier.availableQuantity === 0;
                  const maximum = Math.min(tier.maxPerOrder, tier.availableQuantity);
                  return (
                    <div
                      key={tier.id}
                      className={`rounded-2xl border p-4 transition-colors ${
                        quantity > 0 ? 'border-forest/45 bg-forest/[0.035]' : 'border-ink/10'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="font-black tracking-tight">{tier.name}</h3>
                          <p className="mt-1 text-xs font-semibold text-forest">
                            {formatZar(tier.priceCents)}
                          </p>
                        </div>
                        <span className="text-right text-[11px] font-semibold leading-4 text-ink/45">
                          {tierAvailability(tier, event)}
                        </span>
                      </div>
                      {tier.description ? (
                        <p className="mt-2 text-xs leading-5 text-ink/50">{tier.description}</p>
                      ) : null}
                      <div className="mt-4 flex items-center justify-between">
                        <span className="text-xs text-ink/45">Max {tier.maxPerOrder} per order</span>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            aria-label={`Remove one ${tier.name} ticket`}
                            disabled={disabled || quantity === 0}
                            onClick={() => changeQuantity(tier, -1)}
                            className="flex h-9 w-9 items-center justify-center rounded-full border border-ink/15 text-lg font-bold disabled:opacity-30"
                          >
                            −
                          </button>
                          <span className="w-5 text-center text-sm font-black tabular-nums" aria-live="polite">
                            {quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={`Add one ${tier.name} ticket`}
                            disabled={disabled || quantity >= maximum}
                            onClick={() => changeQuantity(tier, 1)}
                            className="flex h-9 w-9 items-center justify-center rounded-full bg-forest text-lg font-bold text-white disabled:opacity-30"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <fieldset className="mt-6">
                <legend className="text-sm font-black">Card estimate</legend>
                <p className="mt-1 text-xs leading-5 text-ink/45">
                  This only calculates the processing estimate. Yoco collects your card details securely.
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {(['local_card', 'international_card'] as const).map((method) => (
                    <label
                      key={method}
                      className={`cursor-pointer rounded-xl border px-3 py-3 text-xs font-bold ${
                        paymentMethod === method
                          ? 'border-forest bg-forest/[0.06] text-forest'
                          : 'border-ink/10 text-ink/55'
                      }`}
                    >
                      <input
                        type="radio"
                        name="payment-method"
                        value={method}
                        checked={paymentMethod === method}
                        onChange={() => setPaymentMethod(method)}
                        className="sr-only"
                      />
                      {method === 'local_card' ? 'Local card' : 'International card'}
                    </label>
                  ))}
                </div>
              </fieldset>

              <button
                type="button"
                onClick={reviewOrder}
                disabled={busy || selectedItems.length === 0 || !event.canPurchase}
                className="mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-forest px-5 py-3.5 text-sm font-black text-white transition hover:bg-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? 'Calculating…' : 'Review order'}
                <span aria-hidden="true">→</span>
              </button>
              <p className="mt-3 text-center text-[11px] leading-4 text-ink/40">
                No payment is taken on this step.
              </p>
            </div>
          ) : null}

          {step === 'review' && quote ? (
            <form onSubmit={reserveAndContinue}>
              <button
                type="button"
                onClick={() => {
                  setStep('tickets');
                  setError(null);
                  idempotencyKey.current = null;
                }}
                className="mb-5 text-xs font-bold text-forest"
              >
                ← Edit tickets
              </button>
              <h2 className="text-xl font-black tracking-tight">Review your order</h2>
              <p className="mt-1 text-xs text-ink/50">Check the total and your details before reserving.</p>
              <div className="mt-5 rounded-2xl bg-cream/70 p-4">
                <OrderSummary
                  items={quote.items}
                  subtotalCents={quote.subtotalCents}
                  bookingFeeCents={quote.bookingFeeCents}
                  gatewayFeeEstimateCents={quote.gatewayFeeEstimateCents}
                  totalCents={quote.totalCents}
                  feeAbsorbedBy={quote.feeAbsorbedBy}
                  paymentMethod={quote.paymentMethod}
                  gatewayFee={quote.gatewayFee}
                />
              </div>

              <div className="mt-6 space-y-4">
                <label className="block text-xs font-bold text-ink/65">
                  Full name
                  <input
                    required
                    autoComplete="name"
                    maxLength={120}
                    value={buyer.name}
                    onChange={(changeEvent) => setBuyer({ ...buyer, name: changeEvent.target.value })}
                    className={inputClass}
                    placeholder="Your full name"
                  />
                </label>
                <label className="block text-xs font-bold text-ink/65">
                  Email address
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    value={buyer.email}
                    onChange={(changeEvent) => setBuyer({ ...buyer, email: changeEvent.target.value })}
                    className={inputClass}
                    placeholder="you@example.com"
                  />
                </label>
                <label className="block text-xs font-bold text-ink/65">
                  South African mobile number
                  <input
                    required
                    type="tel"
                    autoComplete="tel"
                    pattern="\+27[1-9][0-9]{8}"
                    value={buyer.phone}
                    onChange={(changeEvent) => setBuyer({ ...buyer, phone: changeEvent.target.value })}
                    className={inputClass}
                    placeholder="+27821234567"
                  />
                  <span className="mt-1 block text-[11px] font-normal leading-4 text-ink/40">
                    Use the +27 format, for example +27821234567.
                  </span>
                </label>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="mt-6 w-full rounded-full bg-forest px-5 py-3.5 text-sm font-black text-white transition hover:bg-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? 'Reserving…' : 'Reserve & continue'}
              </button>
              <p className="mt-3 text-center text-[11px] leading-4 text-ink/40">
                This holds your tickets for 10 minutes. You’ll review the final total before paying.
              </p>
            </form>
          ) : null}

          {step === 'payment' && order && quote ? (
            <div>
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-lime text-lg font-black text-forest" aria-hidden="true">
                  ✓
                </span>
                <div>
                  <h2 className="text-xl font-black tracking-tight">Your tickets are held</h2>
                  <p className="mt-0.5 text-xs text-ink/45">Order {order.orderNumber}</p>
                </div>
              </div>
              <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
                Reservation held until {formatEventDateTime(order.expiresAt)}. Complete payment before it expires.
              </p>
              {totalChanged ? (
                <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
                  The final reserved total differs from the preview. Review the exact amount below before paying.
                </p>
              ) : null}
              <div className="mt-5 rounded-2xl bg-cream/70 p-4">
                <OrderSummary
                  items={quote.items}
                  subtotalCents={order.subtotalCents}
                  bookingFeeCents={order.bookingFeeCents}
                  gatewayFeeEstimateCents={order.gatewayFeeEstimateCents}
                  totalCents={order.totalCents}
                  feeAbsorbedBy={quote.feeAbsorbedBy}
                  paymentMethod={quote.paymentMethod}
                  compact
                />
              </div>
              <button
                type="button"
                onClick={payWithYoco}
                disabled={busy}
                className="mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-forest px-5 py-4 text-sm font-black text-white transition hover:bg-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? 'Opening Yoco…' : `Pay ${formatZar(order.totalCents)} with Yoco`}
                <span aria-hidden="true">↗</span>
              </button>
              <p className="mt-3 text-center text-[11px] leading-5 text-ink/45">
                You’ll be redirected to Yoco’s secure hosted checkout. CUE never sees or stores your card details.
              </p>
              {showReserveAgain ? (
                <button type="button" onClick={startOver} className="mt-4 w-full text-xs font-bold text-forest">
                  Reserve again
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
