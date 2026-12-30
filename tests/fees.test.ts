import assert from 'node:assert/strict';
import test from 'node:test';

import {
  calculateBookingFeeCents,
  calculateOrderQuote,
  calculatePaystackFeeBreakdown,
  calculateSubtotalCents,
  calculateYocoFeeBreakdown,
  formatZar,
} from '../src/lib/fees';

test('booking fee uses integer percentage rounding plus the fixed fee', () => {
  assert.equal(calculateBookingFeeCents(10_000), 1_100);
  assert.equal(calculateBookingFeeCents(1), 500);
});

test('local card fee separates percentage, fixed fee, and VAT', () => {
  assert.deepEqual(calculatePaystackFeeBreakdown(10_000, 'local_card'), {
    percentageCents: 290,
    fixedCents: 100,
    feeExclVatCents: 390,
    vatCents: 59,
    feeInclVatCents: 449,
  });
});

test('international and EFT rates follow the supplied policy', () => {
  assert.equal(
    calculatePaystackFeeBreakdown(10_000, 'international_card')
      .feeInclVatCents,
    472,
  );
  assert.equal(
    calculatePaystackFeeBreakdown(10_000, 'capitec_pay').feeInclVatCents,
    230,
  );
  assert.equal(
    calculatePaystackFeeBreakdown(10_000, 'ozow_eft').feeInclVatCents,
    230,
  );
});

test('buyer fee absorption produces a transparent total', () => {
  const quote = calculateOrderQuote({
    subtotalCents: 10_000,
    feeAbsorbedBy: 'buyer',
    paymentMethod: 'local_card',
  });

  assert.equal(quote.bookingFeeCents, 1_100);
  assert.equal(
    quote.totalCents,
    quote.subtotalCents +
      quote.buyerBookingFeeCents +
      quote.buyerGatewayFeeCents,
  );
  assert.equal(quote.gatewayFeeEstimateCents, quote.buyerGatewayFeeCents);
});

test('organizer fee absorption leaves the buyer with the subtotal', () => {
  const quote = calculateOrderQuote({
    subtotalCents: 10_000,
    feeAbsorbedBy: 'organizer',
    paymentMethod: 'local_card',
  });

  assert.equal(quote.totalCents, 10_000);
  assert.equal(quote.buyerBookingFeeCents, 0);
  assert.equal(quote.buyerGatewayFeeCents, 0);
  assert.equal(quote.bookingFeeCents, 1_100);
  assert.equal(quote.gatewayFeeEstimateCents, 569);
});

test('Yoco Core card fees use integer percentage, fixed fee, and VAT rounding', () => {
  assert.deepEqual(calculateYocoFeeBreakdown(10_000, 'local_card'), {
    percentageCents: 295,
    fixedCents: 200,
    feeExclVatCents: 495,
    vatCents: 74,
    feeInclVatCents: 569,
  });
  assert.equal(
    calculateYocoFeeBreakdown(10_000, 'international_card').feeInclVatCents,
    633,
  );
});

test('buyer Yoco quote solves the processing fee on the final charged total', () => {
  const quote = calculateOrderQuote({
    subtotalCents: 10_000,
    feeAbsorbedBy: 'buyer',
    paymentMethod: 'local_card',
  });
  const base = quote.subtotalCents + quote.bookingFeeCents;
  const feeOnTotal = calculateYocoFeeBreakdown(
    quote.totalCents,
    'local_card',
  );

  assert.equal(quote.totalCents, base + quote.gatewayFeeEstimateCents);
  assert.equal(quote.gatewayFeeEstimateCents, feeOnTotal.feeInclVatCents);
  assert.ok(quote.totalCents > base);
});

test('Yoco quotes reject payment methods that are not supported by Hosted Checkout', () => {
  assert.throws(() =>
    calculateOrderQuote({
      subtotalCents: 10_000,
      paymentMethod: 'capitec_pay' as 'local_card',
    }),
  );
  assert.throws(() =>
    calculateOrderQuote({
      subtotalCents: 10_000,
      paymentMethod: 'ozow_eft' as 'local_card',
    }),
  );
});

test('ZAR formatter uses integer cents and rejects fractional cents', () => {
  assert.equal(formatZar(0), 'R 0,00');
  assert.equal(formatZar(100), 'R 1,00');
  assert.match(formatZar(123_456), /^R .+234,56$/);
  assert.throws(() => formatZar(1.5), /safe integer cents/);
});

test('fee functions reject negative and fractional input', () => {
  assert.throws(() => calculateBookingFeeCents(-1));
  assert.throws(() => calculateBookingFeeCents(1.5));
  assert.throws(() => calculateBookingFeeCents(2_147_483_648));
  assert.throws(() =>
    calculateOrderQuote({ subtotalCents: Number.NaN }),
  );
});
