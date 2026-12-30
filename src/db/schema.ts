import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * CUE persistence model.
 *
 * Every monetary column is an integer number of cents. Timestamps are stored
 * with a time zone so that escrow release and offline check-in times remain
 * unambiguous across devices.
 */

export const userRoleEnum = pgEnum('user_role', [
  'buyer',
  'organizer',
  'scanner',
  'admin',
]);

export const kycStatusEnum = pgEnum('kyc_status', [
  'pending',
  'verified',
  'rejected',
]);

export const eventStatusEnum = pgEnum('event_status', [
  'draft',
  'published',
  'sold_out',
  'ended',
  'cancelled',
]);

export const orderStatusEnum = pgEnum('order_status', [
  'pending',
  'paid',
  'expired',
  'refunded',
  'disputed',
]);

export const ticketStatusEnum = pgEnum('ticket_status', [
  'valid',
  'checked_in',
  'revoked',
]);

export const ledgerStatusEnum = pgEnum('ledger_status', [
  'held_escrow',
  'available',
  'paid_out',
  'refund_clawback',
]);

export const feeAbsorbedByEnum = pgEnum('fee_absorbed_by', [
  'buyer',
  'organizer',
]);

export const paymentProviderEnum = pgEnum('payment_provider', [
  'paystack',
  'yoco',
]);

export const paymentModeEnum = pgEnum('payment_mode', ['test', 'live']);

export const paymentMethodEnum = pgEnum('payment_method', [
  'local_card',
  'international_card',
  'capitec_pay',
  'ozow_eft',
]);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    // Phones are normalized to +27 followed by nine digits before insertion.
    phone: text('phone').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: userRoleEnum('role').notNull().default('buyer'),
    popiaConsentAt: timestamp('popia_consent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'users_phone_sa_format',
      sql`${table.phone} ~ '^\\+27[1-9][0-9]{8}$'`,
    ),
    check('users_email_not_blank', sql`char_length(${table.email}) > 0`),
    uniqueIndex('users_email_unique_idx').on(table.email),
  ],
);

export const organizers = pgTable(
  'organizers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    businessName: text('business_name').notNull(),
    registrationNumber: text('registration_number'),
    kycStatus: kycStatusEnum('kyc_status').notNull().default('pending'),
    bankName: text('bank_name').notNull(),
    bankAccountMasked: text('bank_account_masked').notNull(),
    bankRecipientCode: text('bank_recipient_code'),
    payoutBalanceCents: integer('payout_balance_cents').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'organizers_payout_balance_nonnegative',
      sql`${table.payoutBalanceCents} >= 0`,
    ),
    uniqueIndex('organizers_user_unique_idx').on(table.userId),
    index('organizers_kyc_status_idx').on(table.kycStatus),
  ],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => organizers.id, { onDelete: 'restrict' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    venueName: text('venue_name').notNull(),
    address: text('address').notNull(),
    city: text('city').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    doorsOpenAt: timestamp('doors_open_at', { withTimezone: true }),
    status: eventStatusEnum('status').notNull().default('draft'),
    posterUrl: text('poster_url'),
    feeAbsorbedBy: feeAbsorbedByEnum('fee_absorbed_by')
      .notNull()
      .default('buyer'),
    // Required before a paid event can be published.
    liabilityAcceptedAt: timestamp('liability_accepted_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('events_slug_not_blank', sql`char_length(${table.slug}) > 0`),
    check('events_time_range', sql`${table.startsAt} < ${table.endsAt}`),
    uniqueIndex('events_slug_unique_idx').on(table.slug),
    index('events_organizer_idx').on(table.organizerId),
    index('events_status_starts_idx').on(table.status, table.startsAt),
  ],
);

export const eventScanners = pgTable(
  'event_scanners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    gateName: text('gate_name'),
    active: boolean('active').notNull().default(true),
  },
  (table) => [
    uniqueIndex('event_scanners_event_user_unique_idx').on(
      table.eventId,
      table.userId,
    ),
    index('event_scanners_user_idx').on(table.userId),
    index('event_scanners_event_active_idx').on(table.eventId, table.active),
  ],
);

export const ticketTiers = pgTable(
  'ticket_tiers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description'),
    priceCents: integer('price_cents').notNull(),
    totalQuantity: integer('total_quantity').notNull(),
    availableQuantity: integer('available_quantity').notNull(),
    reservedQuantity: integer('reserved_quantity').notNull().default(0),
    soldQuantity: integer('sold_quantity').notNull().default(0),
    maxPerOrder: integer('max_per_order').notNull().default(10),
    salesStart: timestamp('sales_start', { withTimezone: true }),
    salesEnd: timestamp('sales_end', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    check(
      'ticket_tiers_quantity_integrity',
      sql`${table.availableQuantity} >= 0
        AND ${table.reservedQuantity} >= 0
        AND ${table.soldQuantity} >= 0
        AND ${table.totalQuantity} >= 0
        AND ${table.availableQuantity} + ${table.reservedQuantity} + ${table.soldQuantity} = ${table.totalQuantity}`,
    ),
    check(
      'ticket_tiers_price_and_limit_valid',
      sql`${table.priceCents} >= 0 AND ${table.maxPerOrder} > 0`,
    ),
    check(
      'ticket_tiers_sales_window_valid',
      sql`${table.salesStart} IS NULL
        OR ${table.salesEnd} IS NULL
        OR ${table.salesStart} < ${table.salesEnd}`,
    ),
    index('ticket_tiers_event_idx').on(table.eventId),
    index('ticket_tiers_sales_window_idx').on(
      table.eventId,
      table.salesStart,
      table.salesEnd,
    ),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderNumber: text('order_number').notNull(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    // Null is intentional for guest checkout.
    buyerId: uuid('buyer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    buyerName: text('buyer_name').notNull(),
    buyerEmail: text('buyer_email').notNull(),
    buyerPhone: text('buyer_phone').notNull(),
    status: orderStatusEnum('status').notNull().default('pending'),
    subtotalCents: integer('subtotal_cents').notNull(),
    bookingFeeCents: integer('booking_fee_cents').notNull(),
    gatewayFeeEstimateCents: integer('gateway_fee_estimate_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    paymentProvider: paymentProviderEnum('payment_provider')
      .notNull()
      .default('yoco'),
    // Nullable only for legacy Paystack audit rows. Yoco orders must provide
    // both values; the application always sets them explicitly.
    paymentMode: paymentModeEnum('payment_mode'),
    paymentMethod: paymentMethodEnum('payment_method'),
    // Deprecated Paystack audit reference. Retain the column so existing
    // provider-specific records are never destructively renamed or dropped.
    paystackReference: text('paystack_reference'),
    // Yoco checkout ID and successful payment ID, kept separately for audit.
    paymentReference: text('payment_reference'),
    processorPaymentId: text('processor_payment_id'),
    checkoutStatus: text('checkout_status'),
    checkoutExpiresAt: timestamp('checkout_expires_at', {
      withTimezone: true,
    }),
    // Yoco allows an in-progress payment to finish after checkout expiry.
    // The expiry worker uses this later deadline before releasing inventory.
    paymentGraceUntil: timestamp('payment_grace_until', {
      withTimezone: true,
    }),
    autoRefundRequestedAt: timestamp('auto_refund_requested_at', {
      withTimezone: true,
    }),
    autoRefundInitiatedAt: timestamp('auto_refund_initiated_at', {
      withTimezone: true,
    }),
    autoRefundCompletedAt: timestamp('auto_refund_completed_at', {
      withTimezone: true,
    }),
    autoRefundReason: text('auto_refund_reason'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'orders_amounts_nonnegative',
      sql`${table.subtotalCents} >= 0
        AND ${table.bookingFeeCents} >= 0
        AND ${table.gatewayFeeEstimateCents} >= 0
        AND ${table.totalCents} >= 0`,
    ),
    check(
      'orders_buyer_phone_sa_format',
      sql`${table.buyerPhone} ~ '^\\+27[1-9][0-9]{8}$'`,
    ),
    check('orders_buyer_email_not_blank', sql`char_length(${table.buyerEmail}) > 0`),
    uniqueIndex('orders_order_number_unique_idx').on(table.orderNumber),
    uniqueIndex('orders_idempotency_key_unique_idx').on(table.idempotencyKey),
    uniqueIndex('orders_paystack_reference_unique_idx').on(
      table.paystackReference,
    ),
    uniqueIndex('orders_payment_reference_unique_idx')
      .on(table.paymentProvider, table.paymentReference)
      .where(sql`${table.paymentReference} is not null`),
    uniqueIndex('orders_processor_payment_id_unique_idx')
      .on(table.paymentProvider, table.processorPaymentId)
      .where(sql`${table.processorPaymentId} is not null`),
    check(
      'orders_provider_fields_valid',
      sql`(${table.paymentProvider} = 'yoco'
        AND ${table.paymentMode} IS NOT NULL
        AND ${table.paymentMethod} IS NOT NULL
        AND ${table.paymentMethod} IN ('local_card', 'international_card')
        AND (${table.status} IN ('pending', 'expired')
          OR ${table.paymentReference} IS NOT NULL))
        OR (${table.paymentProvider} = 'paystack')`
    ),
    check(
      'orders_paid_payment_reference_valid',
      sql`${table.status} <> 'paid'
        OR ${table.paymentProvider} = 'paystack'
        OR (${table.paymentReference} IS NOT NULL
          AND ${table.processorPaymentId} IS NOT NULL)`
    ),
    check(
      'orders_payment_grace_valid',
      sql`(${table.checkoutExpiresAt} IS NULL AND ${table.paymentGraceUntil} IS NULL)
        OR (${table.checkoutExpiresAt} IS NOT NULL
          AND ${table.paymentGraceUntil} IS NOT NULL
          AND ${table.paymentGraceUntil} > ${table.checkoutExpiresAt})`
    ),
    check(
      'orders_auto_refund_timestamps_valid',
      sql`(${table.autoRefundInitiatedAt} IS NULL
        OR ${table.autoRefundRequestedAt} IS NOT NULL)
        AND (${table.autoRefundCompletedAt} IS NULL
          OR ${table.autoRefundRequestedAt} IS NOT NULL)`
    ),
    index('orders_status_expires_idx').on(table.status, table.expiresAt),
    index('orders_payment_grace_idx').on(table.paymentGraceUntil),
    index('orders_auto_refund_idx')
      .on(table.autoRefundRequestedAt)
      .where(sql`${table.autoRefundRequestedAt} is not null`),
    index('orders_event_idx').on(table.eventId),
    index('orders_buyer_idx').on(table.buyerId),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
  },
  (table) => [
    check(
      'order_items_quantity_and_price_valid',
      sql`${table.quantity} > 0 AND ${table.unitPriceCents} >= 0`,
    ),
    index('order_items_order_idx').on(table.orderId),
    index('order_items_tier_idx').on(table.tierId),
  ],
);

export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull().default('yoco'),
    checkoutId: text('checkout_id').notNull(),
    paymentId: text('payment_id'),
    refundId: text('refund_id'),
    mode: paymentModeEnum('mode').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('ZAR'),
    status: text('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'payment_transactions_amount_valid',
      sql`${table.amountCents} >= 0 AND ${table.currency} = 'ZAR'`,
    ),
    uniqueIndex('payment_transactions_order_checkout_unique_idx').on(
      table.orderId,
      table.checkoutId,
    ),
    uniqueIndex('payment_transactions_provider_checkout_unique_idx')
      .on(table.provider, table.checkoutId),
    uniqueIndex('payment_transactions_provider_payment_unique_idx')
      .on(table.provider, table.paymentId)
      .where(sql`${table.paymentId} IS NOT NULL`),
    uniqueIndex('payment_transactions_provider_refund_unique_idx')
      .on(table.provider, table.refundId)
      .where(sql`${table.refundId} IS NOT NULL`),
    index('payment_transactions_order_status_idx').on(
      table.orderId,
      table.status,
    ),
  ],
);

export const tickets = pgTable(
  'tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Comp tickets do not need an order; regular tickets retain their order.
    orderId: uuid('order_id').references(() => orders.id, {
      onDelete: 'set null',
    }),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id, { onDelete: 'restrict' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    holderName: text('holder_name').notNull(),
    holderEmail: text('holder_email'),
    holderPhone: text('holder_phone'),
    // The raw signed token is never logged; only its hash is used by scanners.
    qrToken: text('qr_token').notNull(),
    qrHash: text('qr_hash').notNull(),
    status: ticketStatusEnum('status').notNull().default('valid'),
    isComp: boolean('is_comp').notNull().default(false),
    checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
    checkedInBy: uuid('checked_in_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    checkInGate: text('check_in_gate'),
    syncedFromOffline: boolean('synced_from_offline').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('tickets_qr_token_not_blank', sql`char_length(${table.qrToken}) > 0`),
    check(
      'tickets_qr_hash_sha256_hex',
      sql`${table.qrHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'tickets_holder_phone_sa_format',
      sql`${table.holderPhone} IS NULL OR ${table.holderPhone} ~ '^\\+27[1-9][0-9]{8}$'`,
    ),
    check(
      'tickets_check_in_state',
      sql`(${table.status} = 'valid' AND ${table.checkedInAt} IS NULL)
        OR (${table.status} = 'checked_in' AND ${table.checkedInAt} IS NOT NULL)
        OR (${table.status} = 'revoked')`,
    ),
    uniqueIndex('tickets_qr_token_unique_idx').on(table.qrToken),
    uniqueIndex('tickets_qr_hash_unique_idx').on(table.qrHash),
    index('tickets_event_status_idx').on(table.eventId, table.status),
    index('tickets_order_idx').on(table.orderId),
    index('tickets_tier_idx').on(table.tierId),
    index('tickets_checked_in_by_idx').on(table.checkedInBy),
  ],
);

export const payoutLedger = pgTable(
  'payout_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => organizers.id, { onDelete: 'restrict' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    // One ledger entry per paid order makes escrow reconciliation idempotent.
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    grossCents: integer('gross_cents').notNull(),
    platformFeeCents: integer('platform_fee_cents').notNull(),
    netOrganizerCents: integer('net_organizer_cents').notNull(),
    status: ledgerStatusEnum('status').notNull().default('held_escrow'),
    // Application invariant: event.endsAt + 48 hours.
    releaseAt: timestamp('release_at', { withTimezone: true }).notNull(),
    paidOutAt: timestamp('paid_out_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'payout_ledger_amounts_nonnegative',
      sql`${table.grossCents} >= 0
        AND ${table.platformFeeCents} >= 0
        AND ${table.netOrganizerCents} >= 0`,
    ),
    check(
      'payout_ledger_paid_out_timestamp',
      sql`${table.status} <> 'paid_out' OR ${table.paidOutAt} IS NOT NULL`,
    ),
    uniqueIndex('payout_ledger_order_unique_idx').on(table.orderId),
    index('payout_ledger_organizer_status_idx').on(
      table.organizerId,
      table.status,
    ),
    index('payout_ledger_release_idx').on(table.status, table.releaseAt),
    index('payout_ledger_event_idx').on(table.eventId),
  ],
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull().default('yoco'),
    eventId: text('event_id').notNull(),
    eventType: text('event_type'),
    payload: jsonb('payload').$type<unknown>().notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('webhook_events_provider_event_unique_idx').on(
      table.provider,
      table.eventId,
    ),
    index('webhook_events_processed_idx').on(table.processedAt),
  ],
);

// Fixed-window rate limits are stored in PostgreSQL rather than process memory
// so the limit is shared by every Vercel function instance. Keys contain a
// SHA-256 hash of the route and client IP, never the raw IP address.
export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    key: text('key').primaryKey(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    requestCount: integer('request_count').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    check('rate_limit_buckets_request_count_positive', sql`${table.requestCount} > 0`),
    index('rate_limit_buckets_expires_idx').on(table.expiresAt),
  ],
);

// Relations are declared after all tables so circular foreign keys remain
// explicit and Drizzle can generate type-safe relational queries.
export const usersRelations = relations(users, ({ one, many }) => ({
  organizer: one(organizers, {
    fields: [users.id],
    references: [organizers.userId],
  }),
  orders: many(orders, { relationName: 'orderBuyer' }),
  checkedInTickets: many(tickets, { relationName: 'ticketCheckedInBy' }),
  eventScanners: many(eventScanners),
}));

export const organizersRelations = relations(organizers, ({ one, many }) => ({
  user: one(users, {
    fields: [organizers.userId],
    references: [users.id],
  }),
  events: many(events),
  payoutLedger: many(payoutLedger),
}));

export const eventsRelations = relations(events, ({ one, many }) => ({
  organizer: one(organizers, {
    fields: [events.organizerId],
    references: [organizers.id],
  }),
  scanners: many(eventScanners),
  ticketTiers: many(ticketTiers),
  orders: many(orders),
  tickets: many(tickets),
  payoutLedger: many(payoutLedger),
}));

export const eventScannersRelations = relations(
  eventScanners,
  ({ one }) => ({
    event: one(events, {
      fields: [eventScanners.eventId],
      references: [events.id],
    }),
    user: one(users, {
      fields: [eventScanners.userId],
      references: [users.id],
    }),
  }),
);

export const ticketTiersRelations = relations(ticketTiers, ({ one, many }) => ({
  event: one(events, {
    fields: [ticketTiers.eventId],
    references: [events.id],
  }),
  orderItems: many(orderItems),
  tickets: many(tickets),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  event: one(events, {
    fields: [orders.eventId],
    references: [events.id],
  }),
  buyer: one(users, {
    fields: [orders.buyerId],
    references: [users.id],
    relationName: 'orderBuyer',
  }),
  items: many(orderItems),
  paymentTransactions: many(paymentTransactions),
  tickets: many(tickets),
  payoutLedger: one(payoutLedger, {
    fields: [orders.id],
    references: [payoutLedger.orderId],
  }),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  tier: one(ticketTiers, {
    fields: [orderItems.tierId],
    references: [ticketTiers.id],
  }),
}));

export const paymentTransactionsRelations = relations(
  paymentTransactions,
  ({ one }) => ({
    order: one(orders, {
      fields: [paymentTransactions.orderId],
      references: [orders.id],
    }),
  }),
);

export const ticketsRelations = relations(tickets, ({ one }) => ({
  order: one(orders, {
    fields: [tickets.orderId],
    references: [orders.id],
  }),
  tier: one(ticketTiers, {
    fields: [tickets.tierId],
    references: [ticketTiers.id],
  }),
  event: one(events, {
    fields: [tickets.eventId],
    references: [events.id],
  }),
  checkedInBy: one(users, {
    fields: [tickets.checkedInBy],
    references: [users.id],
    relationName: 'ticketCheckedInBy',
  }),
}));

export const payoutLedgerRelations = relations(payoutLedger, ({ one }) => ({
  organizer: one(organizers, {
    fields: [payoutLedger.organizerId],
    references: [organizers.id],
  }),
  event: one(events, {
    fields: [payoutLedger.eventId],
    references: [events.id],
  }),
  order: one(orders, {
    fields: [payoutLedger.orderId],
    references: [orders.id],
  }),
}));
