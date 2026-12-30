# CUE

CUE is a mobile-first South African event-ticketing, escrow-ledger, and
offline-first gate-access platform. This branch contains the Phase 1 foundation,
atomic reservations, and the Yoco Hosted Checkout payment step.

## Step 1 foundation

- `src/db/schema.ts` — Drizzle PostgreSQL enums, tables, relations, indexes,
  foreign keys, inventory/audit checks, payment audit records, and webhook
  deduplication. Monetary columns are integer cents.
- `src/lib/fees.ts` — integer-only ZAR booking fee, configurable Yoco Core card
  estimates, VAT breakdown, exact order quotes, and ZAR formatting. Historical
  Paystack helpers remain only for audit calculations; they are not used for
  new orders.
- `.env.example` — non-secret configuration template. Replace every placeholder
  with local secret material; never commit real credentials.
- `docs/project-structure.md` — target Phase 1 folder tree and step boundaries.
- `drizzle/0000_mean_white_tiger.sql` — generated initial PostgreSQL migration.

The default booking fee is 6% + R5.00 per order. Yoco defaults are the published
Core online-card estimates before VAT for the lower-volume band; override them
from the merchant's actual rate card. The current quote policy adds 15% VAT and
rounds each required component half up using integer/BigInt arithmetic. The
processing fee is solved against the final charged total, including fee-on-fee
rounding, so the displayed grand total is exact. Only local and international
cards are offered; Capitec Pay and Ozow EFT are not enabled for Yoco.

## Step 2 inventory and expiry

- `src/db/index.ts` — lazy, process-scoped Neon serverless pool using the
  transaction-capable `neon-serverless` Drizzle driver.
- `src/lib/orders.ts` and `POST /api/orders/reserve` — Zod validation,
  deterministic tier locking, conditional atomic inventory updates,
  server-side pricing, idempotency protection, and guest order creation.
- `src/lib/expiry.ts` and `GET|POST /api/cron/release-expired-orders` — constant-time
  Bearer authentication and transactional `FOR UPDATE SKIP LOCKED` cleanup of
  up to 100 expired holds, with aggregated inventory restoration.
- `src/lib/rate-limit.ts` — database-backed fixed-window rate limits shared
  across serverless instances; raw client IPs are not stored.
- `drizzle/0001_remarkable_mantis.sql` — rate-limit bucket migration.

The reservation endpoint accepts only Yoco-supported `local_card` or
`international_card` methods for the server-side estimate. It never accepts
client prices, fees, totals, payment modes, or buyer IDs. New reservations use
guest checkout (`buyerId = null`) until session authentication is added.

The original reservation hold remains 10 minutes. Yoco requires hosted
checkouts to expire at least 30 minutes after receipt, so checkout creation adds
a configurable lifetime plus a 60-second network buffer. A separate
`paymentGraceUntil` deadline prevents the expiry worker from releasing inventory
while Yoco allows an in-progress payment to finish. The default grace period is
35 minutes (30 minutes plus a safety buffer), configurable with
`YOCO_PAYMENT_GRACE_SECONDS`.

## Step 3 Yoco payments and QR crypto

- `src/lib/yoco.ts` — server-only Yoco Checkout API client with strict response
  validation, Bearer authentication, integer-cent ZAR amounts, idempotency keys,
  checkout retrieval/expiry, and full-refund requests. Upstream response bodies
  and credentials are never included in errors or logs.
- `POST /api/payments/initialize` — authorizes the original reservation key,
  rate-limits attempts, creates or resumes the hosted checkout, and returns only
  the Yoco redirect URL and safe order status fields. The browser never receives
  the Yoco secret key.
- `POST /api/webhooks/yoco` — verifies Standard Webhooks HMAC-SHA256 signatures
  over the raw body, enforces a three-minute timestamp window, deduplicates
  provider event IDs, and returns 2xx for handled/duplicate/ignored events.
  Initialization races and provider failures return non-2xx so Yoco retries.
- `src/lib/payments.ts` and `src/lib/refunds.ts` — authoritative checkout
  reconciliation, atomic paid transitions, inventory sale transitions, ticket
  issuance, escrow entries, late-payment handling, and idempotent refunds.
- `GET|POST /api/cron/reconcile-payments` — protected bounded reconciliation for
  missed checkout webhooks and pending automatic refunds.
- `src/lib/qr.ts` and `src/lib/qr-verify.ts` — server-only Ed25519 signing,
  universal browser/Node Web Crypto verification, SHA-256 QR hashes, and
  public-key derivation. QR payloads contain ticket/event IDs and a nonce, never
  buyer email or phone. Raw QR tokens are never logged.

Register one HTTPS Yoco webhook for `https://<your-domain>/api/webhooks/yoco`
with `payment.succeeded`, `refund.succeeded`, `refund.failed`, and
`checkout.expired`. Save the one-time `whsec_...` secret in
`YOCO_WEBHOOK_SECRET`. Updating a webhook's event list replaces the whole list;
include all four events. A signed webhook locates the checkout, but CUE fetches
that checkout from Yoco and verifies its amount, currency, test/live mode,
client/external references, and payment ID before fulfillment. A success redirect
URL is never treated as payment proof.

A late `payment.succeeded` remains authoritative. If inventory is still held,
CUE fulfills it; if the hold was already released, CUE marks the order for
refund instead of silently issuing tickets. Live refunds use a stable idempotency
key. Yoco does not support test-mode refunds, so those cases remain in a safe
manual-review state. Refund requests include a CUE correlation key. A successful
refund finalizes tickets and sets the escrow entry to `refund_clawback` only when
Yoco echoes that exact key with the matching order and checkout references.
Partial refunds and events without that correlation are marked `refund_review`;
they are audited without revoking the whole order or guessing at a full refund.

## Configuration and migrations

Copy `.env.example` to `.env.local` and configure `DATABASE_URL`, `APP_URL`,
`YOCO_SECRET_KEY`, `YOCO_WEBHOOK_SECRET`, `QR_SIGNING_SECRET`, and `CRON_SECRET`.
The Yoco key prefix determines test versus live mode. Live payments require an
HTTPS `APP_URL` and domain verification in Yoco. The QR private seed is
server-only; the scanner manifest in the later gate-access step will publish only
its derived public key for offline Web Crypto verification.

Migrations `0000`, `0001`, and `0002_broken_wild_child` have **not been applied**
to a database. Migration `0002` adds payment audit tables/fields, scopes webhook
event IDs by provider, retains the legacy Paystack reference column, and
backfills pre-Yoco orders as `paystack` before enforcing the new provider
constraint. No destructive database command has been run. After reviewing the
SQL and configuring a database, an explicit migration can be run with
`npm run db:migrate` (using `DIRECT_URL`, or `DATABASE_URL` as a fallback).

## Local checks

```sh
npm install
npm run typecheck
npm test
npm run build
npx drizzle-kit generate   # should report no schema changes
npm audit --omit=dev
git diff --check
```

Later sequential scope: public event page and transparent three-tap checkout,
confirmation/share page, offline scanner PWA/IndexedDB/batch sync, organizer
dashboard, compliance onboarding, and POPIA-compliant CSV export.
