# CUE project structure

This is the target Phase 1 tree. Steps 1–3 are implemented locally; the UI,
scanner, and operations files below remain sequential delivery boundaries.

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
├── public/
│   ├── manifest.webmanifest         # later offline scanner PWA manifest
│   ├── sw.js                        # later scanner service worker
│   └── icons/                       # later scanner install icons
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx
│   │   ├── globals.css
│   │   ├── events/
│   │   │   └── [slug]/page.tsx       # later public event and checkout UI
│   │   ├── orders/
│   │   │   └── [id]/confirmation/page.tsx
│   │   ├── scanner/
│   │   │   └── [eventId]/page.tsx    # later offline-first gate PWA
│   │   ├── dashboard/
│   │   │   ├── page.tsx
│   │   │   └── events/
│   │   │       ├── new/page.tsx
│   │   │       └── [id]/page.tsx
│   │   └── api/
│   │       ├── auth/                 # later session/RBAC boundaries
│   │       ├── orders/
│   │       │   └── reserve/route.ts
│   │       ├── payments/
│   │       │   └── initialize/route.ts
│   │       ├── webhooks/
│   │       │   └── yoco/route.ts
│   │       ├── cron/
│   │       │   ├── release-expired-orders/route.ts
│   │       │   └── reconcile-payments/route.ts
│   │       └── scanner/              # later manifest and batch sync
│   ├── components/
│   │   ├── checkout/
│   │   ├── dashboard/
│   │   ├── events/
│   │   ├── scanner/
│   │   └── ui/
│   ├── db/
│   │   ├── index.ts                 # pooled transaction-capable connection
│   │   └── schema.ts                # inventory, payments, escrow, and audit tables
│   ├── lib/
│   │   ├── auth.ts                  # later session implementation
│   │   ├── cron-auth.ts             # constant-time cron Bearer verification
│   │   ├── env.ts                   # strict server environment/fee parsing
│   │   ├── expiry.ts                # expired-hold cleanup with payment grace
│   │   ├── fees.ts                  # integer-cent Yoco quotes and ZAR formatting
│   │   ├── offline-db.ts            # later IndexedDB wrapper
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
│   └── types/
│       └── index.ts
└── tests/
    ├── cron.test.ts
    ├── env.test.ts
    ├── fees.test.ts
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
4. **Buyer experience:** event page, exact fee breakdown, three-tap checkout,
   confirmation, and ticket sharing.
5. **Gate access:** scanner PWA, public-key Web Crypto verification,
   IndexedDB, service worker, and idempotent batch sync with earliest
   `scannedAt` winning.
6. **Operations:** organizer dashboard, escrow payout workflow, comp tickets,
   compliance onboarding, and POPIA-compliant CSV export.
