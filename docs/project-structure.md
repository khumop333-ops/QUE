# CUE project structure

This is the current Phase 1 tree. Steps 1–4 are implemented locally; scanner,
operations, live database/provider validation, and migration review remain
sequential delivery boundaries.

```text
.
├── .env.example
├── .gitignore
├── README.md
├── package.json
├── tsconfig.json
├── next.config.ts
├── next-env.d.ts
├── postcss.config.mjs
├── drizzle.config.ts
├── drizzle/                         # generated, unapplied PostgreSQL migrations
├── docs/
│   └── project-structure.md
├── public/                          # later scanner PWA assets
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx                 # upcoming public events
│   │   ├── globals.css
│   │   ├── not-found.tsx
│   │   ├── events/
│   │   │   ├── page.tsx             # home events anchor
│   │   │   └── [slug]/page.tsx      # public event and checkout
│   │   ├── orders/
│   │   │   └── [orderId]/confirmation/page.tsx
│   │   ├── checkout/
│   │   │   └── [orderId]/
│   │   │       ├── cancelled/page.tsx
│   │   │       └── failed/page.tsx
│   │   ├── scanner/                 # later offline-first gate PWA
│   │   ├── dashboard/               # later organizer operations
│   │   └── api/
│   │       ├── orders/
│   │       │   ├── reserve/route.ts
│   │       │   └── [orderId]/confirmation/route.ts
│   │       ├── payments/initialize/route.ts
│   │       ├── quotes/route.ts
│   │       ├── webhooks/yoco/route.ts
│   │       ├── cron/
│   │       │   ├── release-expired-orders/route.ts
│   │       │   └── reconcile-payments/route.ts
│   │       └── scanner/             # later manifest and batch sync
│   ├── components/
│   │   ├── brand.tsx
│   │   ├── event-checkout.tsx       # three-step buyer flow
│   │   ├── confirmation-view.tsx    # private confirmation and public sharing
│   │   └── order-summary.tsx
│   ├── db/
│   │   ├── index.ts                 # pooled transaction-capable connection
│   │   └── schema.ts                # inventory, payments, escrow, and audit tables
│   ├── lib/
│   │   ├── cron-auth.ts             # constant-time cron Bearer verification
│   │   ├── env.ts                   # strict server environment/fee parsing
│   │   ├── expiry.ts                # expired-hold cleanup with payment grace
│   │   ├── fees.ts                  # integer-cent Yoco quotes
│   │   ├── money.ts                 # shared integer-cent ZAR formatter
│   │   ├── event-format.ts          # Africa/Johannesburg display formatting
│   │   ├── event-types.ts           # public/quote/confirmation contracts
│   │   ├── public-events.ts         # public reads and non-binding quotes
│   │   ├── guest-checkout.ts        # signed per-order HTTP cookie helpers
│   │   ├── confirmations.ts         # authorized buyer-safe confirmations/QR images
│   │   ├── quote-contract.ts        # preview/reserved-total comparison
│   │   ├── yoco-redirect.ts         # HTTPS Yoco-host redirect validation
│   │   ├── order-errors.ts          # safe API/domain errors
│   │   ├── orders.ts                # atomic reservation service
│   │   ├── payments.ts              # checkout initialization/reconciliation/fulfillment
│   │   ├── refunds.ts               # idempotent refund and clawback handling
│   │   ├── rate-limit.ts            # shared PostgreSQL fixed-window limiter
│   │   ├── qr.ts                    # server-only Ed25519 signing and SHA-256
│   │   ├── qr-verify.ts             # universal browser/Node Web Crypto verifier
│   │   ├── webhook-store.ts         # provider-scoped event deduplication
│   │   ├── yoco.ts                  # server-only Yoco Checkout API client
│   │   └── yoco-webhook.ts          # raw-body HMAC/timestamp verification
│   └── types/                       # later shared type boundaries
└── tests/
    ├── buyer-api.test.ts
    ├── buyer-contracts.test.ts
    ├── confirmations.test.ts
    ├── cron.test.ts
    ├── env.test.ts
    ├── fees.test.ts
    ├── guest-checkout.test.ts
    ├── orders.test.ts
    ├── qr.test.ts
    ├── refunds.test.ts
    ├── schema.test.ts
    ├── yoco.test.ts
    └── yoco-webhook.test.ts
```

## Step boundaries

1. **Foundation:** schema, relations, constraints, environment template, and
   integer-cent ZAR fee calculator.
2. **Inventory:** database connection, atomic reservations, and expired-hold
   cleanup with provider-aware payment grace.
3. **Payments:** Yoco Hosted Checkout initialization, signed/idempotent
   webhooks, authoritative reconciliation, refunds, escrow transitions, and
   Ed25519 QR crypto.
4. **Buyer experience:** public events, exact fee breakdown, three-step checkout,
   cookie-authorized confirmation, QR images, and public-event sharing.
5. **Gate access:** scanner PWA, public-key Web Crypto verification,
   IndexedDB, service worker, QR HTTP routes, and idempotent batch sync with
   earliest `scannedAt` winning.
6. **Operations:** organizer dashboard, escrow payout workflow, comp tickets,
   compliance onboarding, and POPIA-compliant CSV export.
