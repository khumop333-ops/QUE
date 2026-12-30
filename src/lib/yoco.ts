import { z } from 'zod';

import { MAX_CENTS, type YocoPaymentMethod } from '@/lib/fees';
import type { PaymentMode, YocoConfig } from '@/lib/env';

if (typeof window !== 'undefined') {
  throw new Error('The Yoco API client must remain server-side');
}

const API_ORIGIN = 'https://payments.yoco.com/api';
// Leave time for the webhook endpoint to acknowledge within Yoco's recommended
// 15-second window when reconciliation needs an authoritative API fetch.
const REQUEST_TIMEOUT_MS = 10_000;

const isoDateSchema = z
  .string()
  .max(100)
  .refine((value) => Number.isFinite(Date.parse(value)));

const urlSchema = z.string().url().max(2_048);
const referenceSchema = z.string().min(1).max(200);

export const yocoCheckoutSchema = z
  .object({
    id: referenceSchema,
    amount: z.number().int().nonnegative().max(MAX_CENTS),
    currency: z.literal('ZAR'),
    redirectUrl: urlSchema.nullable().optional(),
    paymentId: referenceSchema.nullable(),
    status: z.string().min(1).max(50),
    processingMode: z.enum(['test', 'live']),
    clientReferenceId: referenceSchema.nullable(),
    externalId: referenceSchema.nullable(),
    metadata: z.unknown().optional(),
    expiresAt: isoDateSchema.nullable().optional(),
  })
  .passthrough();

export type YocoCheckout = z.infer<typeof yocoCheckoutSchema>;

const createCheckoutInputSchema = z
  .object({
    amount: z.number().int().nonnegative().max(MAX_CENTS),
    currency: z.literal('ZAR'),
    successUrl: urlSchema.optional(),
    cancelUrl: urlSchema.optional(),
    failureUrl: urlSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    clientReferenceId: referenceSchema,
    externalId: referenceSchema,
    expiresAt: isoDateSchema,
  })
  .strict();

export type CreateYocoCheckoutInput = z.input<
  typeof createCheckoutInputSchema
>;

const refundResponseSchema = z
  .object({
    id: referenceSchema,
    refundId: referenceSchema,
    message: z.string().max(500),
    status: z.string().min(1).max(50),
  })
  .passthrough();

export type YocoRefundResponse = z.infer<typeof refundResponseSchema>;

/** Safe errors deliberately exclude upstream bodies and credentials. */
export class YocoApiError extends Error {
  readonly code: string;
  readonly upstreamStatus?: number;

  constructor(code: string, upstreamStatus?: number) {
    super(code);
    this.name = 'YocoApiError';
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

function parseCheckout(value: unknown): YocoCheckout {
  const result = yocoCheckoutSchema.safeParse(value);
  if (!result.success) throw new YocoApiError('YOCO_INVALID_RESPONSE');
  return result.data;
}

async function requestJson(
  config: YocoConfig,
  path: string,
  init: RequestInit,
  fetcher: typeof fetch,
): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  headers.set('Authorization', `Bearer ${config.secretKey}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetcher(`${API_ORIGIN}${path}`, {
      ...init,
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new YocoApiError('YOCO_UNAVAILABLE');
  }

  if (!response.ok) {
    throw new YocoApiError('YOCO_REQUEST_FAILED', response.status);
  }

  try {
    return await response.json();
  } catch {
    throw new YocoApiError('YOCO_INVALID_RESPONSE');
  }
}

export async function createYocoCheckout(
  input: CreateYocoCheckoutInput,
  config: YocoConfig,
  idempotencyKey: string,
  fetcher: typeof fetch = fetch,
): Promise<YocoCheckout> {
  const parsed = createCheckoutInputSchema.parse(input);
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(idempotencyKey)) {
    throw new YocoApiError('YOCO_IDEMPOTENCY_KEY_INVALID');
  }
  const value = await requestJson(
    config,
    '/checkouts',
    {
      method: 'POST',
      body: JSON.stringify(parsed),
      headers: { 'Idempotency-Key': idempotencyKey },
    },
    fetcher,
  );
  return parseCheckout(value);
}

export async function getYocoCheckout(
  checkoutId: string,
  config: YocoConfig,
  fetcher: typeof fetch = fetch,
): Promise<YocoCheckout> {
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(checkoutId)) {
    throw new YocoApiError('YOCO_CHECKOUT_ID_INVALID');
  }
  const value = await requestJson(
    config,
    `/checkouts/${encodeURIComponent(checkoutId)}`,
    { method: 'GET' },
    fetcher,
  );
  return parseCheckout(value);
}

export async function expireYocoCheckout(
  checkoutId: string,
  config: YocoConfig,
  fetcher: typeof fetch = fetch,
): Promise<YocoCheckout> {
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(checkoutId)) {
    throw new YocoApiError('YOCO_CHECKOUT_ID_INVALID');
  }
  const value = await requestJson(
    config,
    `/checkouts/${encodeURIComponent(checkoutId)}/expire`,
    { method: 'POST' },
    fetcher,
  );
  return parseCheckout(value);
}

export async function refundYocoCheckout(
  checkoutId: string,
  config: YocoConfig,
  idempotencyKey: string,
  input: { amount?: number; metadata?: Record<string, unknown> } = {},
  fetcher: typeof fetch = fetch,
): Promise<YocoRefundResponse> {
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(checkoutId)) {
    throw new YocoApiError('YOCO_CHECKOUT_ID_INVALID');
  }
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(idempotencyKey)) {
    throw new YocoApiError('YOCO_IDEMPOTENCY_KEY_INVALID');
  }
  const body = z
    .object({
      amount: z.number().int().positive().max(MAX_CENTS).optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .strict()
    .parse(input);
  const value = await requestJson(
    config,
    `/checkouts/${encodeURIComponent(checkoutId)}/refund`,
    {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Idempotency-Key': idempotencyKey },
    },
    fetcher,
  );
  const result = refundResponseSchema.safeParse(value);
  if (!result.success || result.data.id !== checkoutId) {
    throw new YocoApiError('YOCO_INVALID_RESPONSE');
  }
  return result.data;
}

export interface CheckoutOrderReference {
  id: string;
  orderNumber: string;
  totalCents: number;
  paymentMode: PaymentMode | null;
  paymentReference: string | null;
}

/**
 * Bind a Yoco checkout to the exact server-side order. Webhook payloads are
 * never trusted for amount or payment status; this check uses the fetched
 * checkout representation instead.
 */
export function assertCheckoutMatchesOrder(
  checkout: YocoCheckout,
  order: CheckoutOrderReference,
): void {
  if (
    checkout.id !== order.paymentReference ||
    checkout.amount !== order.totalCents ||
    checkout.currency !== 'ZAR' ||
    checkout.clientReferenceId !== order.id ||
    checkout.externalId !== order.orderNumber ||
    checkout.processingMode !== order.paymentMode
  ) {
    throw new YocoApiError('YOCO_CHECKOUT_MISMATCH');
  }

  if (checkout.metadata !== undefined && checkout.metadata !== null) {
    if (typeof checkout.metadata !== 'object' || Array.isArray(checkout.metadata)) {
      throw new YocoApiError('YOCO_CHECKOUT_MISMATCH');
    }
    const metadata = checkout.metadata as Record<string, unknown>;
    if (
      (metadata.orderId !== undefined && metadata.orderId !== order.id) ||
      (metadata.orderNumber !== undefined &&
        metadata.orderNumber !== order.orderNumber)
    ) {
      throw new YocoApiError('YOCO_CHECKOUT_MISMATCH');
    }
  }
}

export function assertCheckoutPaid(checkout: YocoCheckout): void {
  if (checkout.status !== 'completed' || !checkout.paymentId) {
    throw new YocoApiError('YOCO_PAYMENT_NOT_CONFIRMED');
  }
}

export function isYocoPaymentMethod(
  method: string,
): method is YocoPaymentMethod {
  return method === 'local_card' || method === 'international_card';
}
