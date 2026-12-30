import assert from 'node:assert/strict';
import test from 'node:test';

import { events, orderItems, orders, tickets } from '../src/db/schema';
import type { Database } from '../src/db/index';
import { getOrderConfirmation } from '../src/lib/confirmations';

const orderId = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';
const rawQrToken = 'RAW_QR_SECRET_THAT_MUST_NOT_LEAK';

function makeDatabase(status: 'paid' | 'pending') {
  let ticketQueries = 0;
  const order = {
    id: orderId,
    eventId,
    idempotencyKey: 'reservation-key-123',
    status,
    subtotalCents: 10_000,
    bookingFeeCents: 1_100,
    gatewayFeeEstimateCents: 569,
    totalCents: 11_669,
    paidAt: status === 'paid' ? new Date('2026-12-30T09:00:00.000Z') : null,
    paymentMethod: 'local_card',
  };
  const event = {
    id: eventId,
    slug: 'cue-night',
    title: 'CUE Night',
    startsAt: new Date('2026-12-31T18:00:00.000Z'),
    endsAt: new Date('2026-12-31T22:00:00.000Z'),
    venueName: 'The Venue',
    city: 'Cape Town',
    status: 'published',
    feeAbsorbedBy: 'buyer',
  };
  const item = {
    tierId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    tierName: 'General',
    quantity: 1,
    unitPriceCents: 10_000,
  };
  const ticket = {
    id: '33333333-3333-4333-8333-333333333333',
    status: 'valid',
    qrToken: rawQrToken,
    tierName: 'General',
  };

  const database = {
    select() {
      let table: unknown;
      let rows: unknown[] = [];
      const builder = {
        from(value: unknown) {
          table = value;
          rows = table === orders ? [order] : table === events ? [event] : table === orderItems ? [item] : table === tickets ? [ticket] : [];
          if (table === tickets) ticketQueries += 1;
          return builder;
        },
        innerJoin() {
          return builder;
        },
        where() {
          return builder;
        },
        limit() {
          return Promise.resolve(rows);
        },
        then(onfulfilled: (value: unknown[]) => unknown, onrejected?: (reason: unknown) => unknown) {
          return Promise.resolve(rows).then(onfulfilled, onrejected);
        },
      };
      return builder;
    },
  };
  return {
    database: database as unknown as Database,
    ticketQueryCount: () => ticketQueries,
  };
}

test('paid confirmation renders QR images without returning raw QR tokens', async () => {
  const { database } = makeDatabase('paid');
  const result = await getOrderConfirmation(orderId, 'reservation-key-123', database);
  assert.ok(result);
  assert.equal(result.tickets.length, 1);
  assert.match(result.tickets[0].qrDataUrl ?? '', /^data:image\/png;base64,/);
  assert.equal(JSON.stringify(result).includes(rawQrToken), false);
  assert.equal('buyerEmail' in result.order, false);
  assert.equal('buyerPhone' in result.order, false);
});

test('unpaid confirmation does not query raw ticket QR material', async () => {
  const { database, ticketQueryCount } = makeDatabase('pending');
  const result = await getOrderConfirmation(orderId, 'reservation-key-123', database);
  assert.ok(result);
  assert.deepEqual(result.tickets, []);
  assert.equal(ticketQueryCount(), 0);
});

test('confirmation rejects a different reservation key', async () => {
  const { database } = makeDatabase('paid');
  assert.equal(await getOrderConfirmation(orderId, 'wrong-key', database), null);
});
