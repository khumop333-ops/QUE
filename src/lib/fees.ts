import { z } from 'zod';

/**
 * Server-authoritative ZAR fee calculations for CUE.
 *
 * All monetary values are integer cents. Percentage and VAT components use
 * BigInt intermediates and round half up; no floating-point money is used.
 * Paystack helpers are retained only for historical audit calculations. New
 * orders use the configurable Yoco Core card policy below.
 */

export const paymentMethods = [
  'local_card',
  'international_card',
  'capitec_pay',
  'ozow_eft',
] as const;

export const paymentMethodSchema = z.enum(paymentMethods);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

// Capitec Pay and Ozow EFT are deliberately not offered by the Yoco checkout
// in this step. They remain in the legacy Paystack audit schema only.
export const yocoPaymentMethods = [
  'local_card',
  'international_card',
] as const;
export const yocoPaymentMethodSchema = z.enum(yocoPaymentMethods);
export type YocoPaymentMethod = z.infer<typeof yocoPaymentMethodSchema>;

export const feeAbsorbedBySchema = z.enum(['buyer', 'organizer']);
export type FeeAbsorbedBy = z.infer<typeof feeAbsorbedBySchema>;

// Drizzle's integer columns are PostgreSQL integers. Keep quotes within the
// range that can actually be persisted instead of accepting a larger JS int.
export const MAX_CENTS = 2_147_483_647;

const centsSchema = z.number().int().nonnegative().max(MAX_CENTS);
const rateSchema = z.number().int().nonnegative().max(10_000);

const cardRateSchema = z.object({
  percentageBps: rateSchema,
  fixedCents: centsSchema,
});

export const feeConfigSchema = z.object({
  bookingFeeRateBps: rateSchema,
  bookingFeeFixedCents: centsSchema,
  vatRateBps: rateSchema,
  // Historical Paystack rates are not used for new Yoco orders.
  paystack: z.object({
    local_card: cardRateSchema,
    international_card: cardRateSchema,
    capitec_pay: cardRateSchema,
    ozow_eft: cardRateSchema,
  }),
  yoco: z.object({
    local_card: cardRateSchema,
    international_card: cardRateSchema,
  }),
});

export type FeeConfig = z.infer<typeof feeConfigSchema>;

export const DEFAULT_FEE_CONFIG: FeeConfig = {
  bookingFeeRateBps: 600,
  bookingFeeFixedCents: 500,
  vatRateBps: 1_500,
  paystack: {
    local_card: { percentageBps: 290, fixedCents: 100 },
    international_card: { percentageBps: 310, fixedCents: 100 },
    capitec_pay: { percentageBps: 200, fixedCents: 0 },
    ozow_eft: { percentageBps: 200, fixedCents: 0 },
  },
  // Published Yoco Core online-card estimates, before VAT. These assume the
  // lower-volume band; override them from the merchant's actual rate card.
  yoco: {
    local_card: { percentageBps: 295, fixedCents: 200 },
    international_card: { percentageBps: 350, fixedCents: 200 },
  },
};

const orderQuoteInputSchema = z.object({
  subtotalCents: centsSchema,
  feeAbsorbedBy: feeAbsorbedBySchema.default('buyer'),
  paymentMethod: yocoPaymentMethodSchema.default('local_card'),
});

export type OrderQuoteInput = z.input<typeof orderQuoteInputSchema>;

export interface PaymentFeeBreakdown {
  /** Percentage component before VAT. */
  percentageCents: number;
  /** Fixed component before VAT. */
  fixedCents: number;
  feeExclVatCents: number;
  vatCents: number;
  /** Estimated amount to include in the customer-facing quote. */
  feeInclVatCents: number;
}

/** @deprecated Use PaymentFeeBreakdown for new integrations. */
export type PaystackFeeBreakdown = PaymentFeeBreakdown;

export interface OrderQuote {
  subtotalCents: number;
  /** Platform booking fee, separate from Yoco processing. */
  bookingFeeCents: number;
  /** Yoco processing fee, including VAT, calculated on the charged amount. */
  gatewayFeeEstimateCents: number;
  /** Exact amount to send to Yoco for this quote. */
  totalCents: number;
  /** Portions of the fees paid by the buyer. */
  buyerBookingFeeCents: number;
  buyerGatewayFeeCents: number;
  feeAbsorbedBy: FeeAbsorbedBy;
  paymentMethod: YocoPaymentMethod;
  gatewayFee: PaymentFeeBreakdown;
}

const BPS_DENOMINATOR = 10_000n;
const MAX_CENTS_BIGINT = BigInt(MAX_CENTS);

function roundedDivide(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) {
    throw new RangeError('Fee arithmetic requires non-negative values');
  }

  // All inputs are non-negative, so this is equivalent to Math.round for the
  // positive rational values used by the fee formulas, without a float.
  return (numerator + denominator / 2n) / denominator;
}

function toSafeCents(value: bigint, label: string): number {
  if (value < 0n || value > MAX_CENTS_BIGINT) {
    throw new RangeError(`${label} exceeds the PostgreSQL integer cents range`);
  }
  return Number(value);
}

function addCents(...values: number[]): number {
  const total = values.reduce((sum, value) => {
    centsSchema.parse(value);
    return sum + BigInt(value);
  }, 0n);
  return toSafeCents(total, 'Order total');
}

function parseConfig(config: FeeConfig): FeeConfig {
  return feeConfigSchema.parse(config);
}

/** Calculate a ticket subtotal with overflow checks before it reaches a quote. */
export function calculateSubtotalCents(
  items: ReadonlyArray<{ quantity: number; unitPriceCents: number }>,
): number {
  let subtotal = 0n;

  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new RangeError('Item quantity must be a positive safe integer');
    }
    centsSchema.parse(item.unitPriceCents);
    subtotal += BigInt(item.quantity) * BigInt(item.unitPriceCents);
    if (subtotal > MAX_CENTS_BIGINT) {
      throw new RangeError('Order subtotal exceeds the PostgreSQL integer cents range');
    }
  }

  return Number(subtotal);
}

function percentageCents(amountCents: number, rateBps: number): number {
  const amount = BigInt(centsSchema.parse(amountCents));
  const rate = BigInt(rateSchema.parse(rateBps));
  return toSafeCents(
    roundedDivide(amount * rate, BPS_DENOMINATOR),
    'Percentage fee',
  );
}

function vatCents(feeExclVatCents: number, vatRateBps: number): number {
  return toSafeCents(
    roundedDivide(
      BigInt(feeExclVatCents) * BigInt(rateSchema.parse(vatRateBps)),
      BPS_DENOMINATOR,
    ),
    'VAT',
  );
}

/** Calculate the platform booking fee: round(subtotal * rate) + fixed fee. */
export function calculateBookingFeeCents(
  subtotalCents: number,
  config: FeeConfig = DEFAULT_FEE_CONFIG,
): number {
  const parsedConfig = parseConfig(config);
  const subtotal = centsSchema.parse(subtotalCents);
  const percentage = percentageCents(
    subtotal,
    parsedConfig.bookingFeeRateBps,
  );
  return addCents(percentage, parsedConfig.bookingFeeFixedCents);
}

function calculateCardFeeBreakdown(
  amountCents: number,
  rates: { percentageBps: number; fixedCents: number },
  vatRateBps: number,
): PaymentFeeBreakdown {
  const amount = centsSchema.parse(amountCents);
  const percentage = percentageCents(amount, rates.percentageBps);
  const feeExclVatCents = addCents(percentage, rates.fixedCents);
  const vat = vatCents(feeExclVatCents, vatRateBps);
  const feeInclVatCents = addCents(feeExclVatCents, vat);

  return {
    percentageCents: percentage,
    fixedCents: rates.fixedCents,
    feeExclVatCents,
    vatCents: vat,
    feeInclVatCents,
  };
}

/** Calculate a historical Paystack processing fee and its VAT breakdown. */
export function calculatePaystackFeeBreakdown(
  amountCents: number,
  method: PaymentMethod,
  config: FeeConfig = DEFAULT_FEE_CONFIG,
): PaystackFeeBreakdown {
  const parsedConfig = parseConfig(config);
  const parsedMethod = paymentMethodSchema.parse(method);
  return calculateCardFeeBreakdown(
    amountCents,
    parsedConfig.paystack[parsedMethod],
    parsedConfig.vatRateBps,
  );
}

/** Return only the historical Paystack processing fee, including VAT. */
export function calculatePaystackFeeCents(
  amountCents: number,
  method: PaymentMethod,
  config: FeeConfig = DEFAULT_FEE_CONFIG,
): number {
  return calculatePaystackFeeBreakdown(amountCents, method, config)
    .feeInclVatCents;
}

/** Calculate a Yoco card fee on the exact amount charged to the buyer. */
export function calculateYocoFeeBreakdown(
  amountCents: number,
  method: YocoPaymentMethod,
  config: FeeConfig = DEFAULT_FEE_CONFIG,
): PaymentFeeBreakdown {
  const parsedConfig = parseConfig(config);
  const parsedMethod = yocoPaymentMethodSchema.parse(method);
  return calculateCardFeeBreakdown(
    amountCents,
    parsedConfig.yoco[parsedMethod],
    parsedConfig.vatRateBps,
  );
}

/** Return only the Yoco processing fee, including VAT. */
export function calculateYocoFeeCents(
  amountCents: number,
  method: YocoPaymentMethod,
  config: FeeConfig = DEFAULT_FEE_CONFIG,
): number {
  return calculateYocoFeeBreakdown(amountCents, method, config)
    .feeInclVatCents;
}

interface BuyerTotalWithFee {
  totalCents: number;
  gatewayFee: PaymentFeeBreakdown;
}

/**
 * Solve total = base + fee(total). Yoco's percentage applies to the final
 * charged amount, so calculating the fee only on the pre-fee subtotal would
 * undercharge and create a surprise at payment time.
 */
function calculateBuyerTotalWithFee(
  baseCents: number,
  method: YocoPaymentMethod,
  config: FeeConfig,
): BuyerTotalWithFee {
  let totalCents = baseCents;

  // The fee is non-decreasing and its percentage is below 100% for valid
  // configurations. Starting at the base makes this sequence monotonic; the
  // iteration bound turns an invalid 100%+ policy into an explicit error.
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const gatewayFee = calculateYocoFeeBreakdown(totalCents, method, config);
    const nextTotal = addCents(baseCents, gatewayFee.feeInclVatCents);
    if (nextTotal === totalCents) return { totalCents, gatewayFee };
    if (nextTotal < totalCents) {
      throw new RangeError('Yoco fee calculation did not converge');
    }
    totalCents = nextTotal;
  }

  throw new RangeError('Yoco fee calculation did not converge');
}

/**
 * Build a complete, transparent Yoco order quote.
 *
 * When the buyer absorbs fees, the processing estimate is solved against the
 * final total (subtotal + booking fee + processing fee). When the organizer
 * absorbs fees, the buyer total is the subtotal and the processing estimate is
 * calculated on that charged subtotal for organizer-side reconciliation.
 */
export function calculateOrderQuote(
  input: OrderQuoteInput,
  config: FeeConfig = DEFAULT_FEE_CONFIG,
): OrderQuote {
  const parsedInput = orderQuoteInputSchema.parse(input);
  const parsedConfig = parseConfig(config);
  const subtotalCents = parsedInput.subtotalCents;
  const bookingFeeCents = calculateBookingFeeCents(
    subtotalCents,
    parsedConfig,
  );
  const buyerAbsorbsFees = parsedInput.feeAbsorbedBy === 'buyer';
  const gatewayBaseCents = addCents(
    subtotalCents,
    buyerAbsorbsFees ? bookingFeeCents : 0,
  );

  let totalCents: number;
  let gatewayFee: PaymentFeeBreakdown;
  if (buyerAbsorbsFees) {
    const buyerTotal = calculateBuyerTotalWithFee(
      gatewayBaseCents,
      parsedInput.paymentMethod,
      parsedConfig,
    );
    totalCents = buyerTotal.totalCents;
    gatewayFee = buyerTotal.gatewayFee;
  } else {
    totalCents = subtotalCents;
    gatewayFee = calculateYocoFeeBreakdown(
      subtotalCents,
      parsedInput.paymentMethod,
      parsedConfig,
    );
  }

  const buyerBookingFeeCents = buyerAbsorbsFees ? bookingFeeCents : 0;
  const buyerGatewayFeeCents = buyerAbsorbsFees
    ? gatewayFee.feeInclVatCents
    : 0;
  // The escrow gross includes fees even when the organizer absorbs them.
  // Validate that economic amount now, before a buyer can be charged.
  addCents(subtotalCents, bookingFeeCents, gatewayFee.feeInclVatCents);

  return {
    subtotalCents,
    bookingFeeCents,
    gatewayFeeEstimateCents: gatewayFee.feeInclVatCents,
    totalCents,
    buyerBookingFeeCents,
    buyerGatewayFeeCents,
    feeAbsorbedBy: parsedInput.feeAbsorbedBy,
    paymentMethod: parsedInput.paymentMethod,
    gatewayFee,
  };
}

/**
 * Format integer cents without converting the monetary value to a float.
 * The output uses South African Rand notation, for example R 1 234,56.
 */
export function formatZar(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new TypeError('ZAR amounts must be safe integer cents');
  }

  const negative = cents < 0;
  const absoluteCents = Math.abs(cents);
  const rand = Math.floor(absoluteCents / 100);
  const remainder = absoluteCents % 100;
  const groupedRand = new Intl.NumberFormat('en-ZA', {
    useGrouping: true,
  }).format(rand);

  return `${negative ? '-' : ''}R ${groupedRand},${remainder
    .toString()
    .padStart(2, '0')}`;
}
