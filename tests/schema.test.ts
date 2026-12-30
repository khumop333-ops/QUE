import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { getTableConfig } from 'drizzle-orm/pg-core';

import { orders, paymentTransactions, webhookEvents } from '../src/db/schema';

test('legacy payment fields remain nullable while Yoco provider defaults are explicit', () => {
  const config = getTableConfig(orders);
  const columns = new Map(config.columns.map((column) => [column.name, column]));

  assert.equal(columns.get('payment_provider')?.notNull, true);
  assert.equal(columns.get('payment_provider')?.hasDefault, true);
  assert.equal(columns.get('payment_mode')?.notNull, false);
  assert.equal(columns.get('payment_method')?.notNull, false);
  assert.equal(columns.get('paystack_reference')?.notNull, false);
});

test('payment and webhook audit identities are provider-scoped', () => {
  const paymentIndexes = getTableConfig(paymentTransactions).indexes.map(
    (index) => index.config.name,
  );
  const webhookIndexes = getTableConfig(webhookEvents).indexes.map(
    (index) => index.config.name,
  );

  assert.ok(paymentIndexes.includes('payment_transactions_provider_checkout_unique_idx'));
  assert.ok(paymentIndexes.includes('payment_transactions_provider_payment_unique_idx'));
  assert.ok(webhookIndexes.includes('webhook_events_provider_event_unique_idx'));
});

test('the Yoco migration backfills legacy orders before enforcing provider constraints', () => {
  const migration = readdirSync('drizzle').find(
    (name) => name.startsWith('0002_') && name.endsWith('.sql'),
  );
  assert.ok(migration);
  const sql = readFileSync(join('drizzle', migration), 'utf8');

  assert.match(sql, /UPDATE "orders" SET "payment_provider" = 'paystack'/);
  assert.match(sql, /ALTER COLUMN "payment_provider" SET NOT NULL/);
  assert.match(sql, /ADD COLUMN "payment_mode" "payment_mode";/);
  assert.match(sql, /ADD COLUMN "payment_method" "payment_method";/);
  assert.match(sql, /"orders"\."payment_method" IS NOT NULL/);
  assert.match(sql, /"orders"\."status" IN \('pending', 'expired'\)/);
});
