import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

const referenceSchema = z.string().min(1).max(200);
const envelopeSchema = z
  .object({
    id: referenceSchema,
    type: z.string().min(1).max(100),
    createdDate: z.string().max(100).refine((value) => Number.isFinite(Date.parse(value))),
    payload: z.unknown(),
  })
  .passthrough();

export type YocoWebhookEnvelope = z.infer<typeof envelopeSchema>;

export class WebhookVerificationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode = 401) {
    super(code);
    this.name = 'WebhookVerificationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function decodeSecret(secret: string): Buffer {
  if (!secret.startsWith('whsec_')) {
    throw new WebhookVerificationError('WEBHOOK_SECRET_INVALID', 500);
  }
  const encoded = secret.slice('whsec_'.length);
  if (!encoded || /\s/.test(encoded)) {
    throw new WebhookVerificationError('WEBHOOK_SECRET_INVALID', 500);
  }
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const key = Buffer.from(normalized, 'base64');
  if (key.length === 0) {
    throw new WebhookVerificationError('WEBHOOK_SECRET_INVALID', 500);
  }
  return key;
}

function signatureMatches(
  expected: Buffer,
  header: string,
): boolean {
  for (const part of header.trim().split(/\s+/)) {
    if (!part) continue;
    const encoded = part.replace(/^v\d+,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) continue;
    const provided = Buffer.from(encoded, 'base64');
    if (
      provided.length === expected.length &&
      timingSafeEqual(provided, expected)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Verify Standard Webhooks HMAC-SHA256 signatures over the unmodified body.
 * The timestamp check limits replay; event-ID deduplication is handled separately.
 */
export function verifyYocoWebhookSignature(
  headers: Headers,
  rawBody: string,
  secret: string,
  nowMs = Date.now(),
): void {
  if (Buffer.byteLength(rawBody, 'utf8') > 1_000_000) {
    throw new WebhookVerificationError('WEBHOOK_BODY_TOO_LARGE', 413);
  }
  const webhookId = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp');
  const signatureHeader = headers.get('webhook-signature');
  if (
    !webhookId ||
    webhookId.length > 200 ||
    !timestamp ||
    !/^\d{1,13}$/.test(timestamp) ||
    !signatureHeader ||
    signatureHeader.length > 8_192
  ) {
    throw new WebhookVerificationError('WEBHOOK_SIGNATURE_INVALID');
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds)) {
    throw new WebhookVerificationError('WEBHOOK_TIMESTAMP_INVALID');
  }
  if (Math.abs(Math.floor(nowMs / 1000) - timestampSeconds) > 180) {
    throw new WebhookVerificationError('WEBHOOK_TIMESTAMP_INVALID');
  }

  const key = decodeSecret(secret);
  const signedContent = `${webhookId}.${timestamp}.${rawBody}`;
  const expected = createHmac('sha256', key)
    .update(signedContent, 'utf8')
    .digest();
  if (!signatureMatches(expected, signatureHeader)) {
    throw new WebhookVerificationError('WEBHOOK_SIGNATURE_INVALID');
  }
}

export function parseYocoWebhookEnvelope(rawBody: string): YocoWebhookEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    throw new WebhookVerificationError('WEBHOOK_INVALID_JSON', 400);
  }
  const result = envelopeSchema.safeParse(value);
  if (!result.success) {
    throw new WebhookVerificationError('WEBHOOK_INVALID_PAYLOAD', 400);
  }
  if (
    result.data.payload === null ||
    typeof result.data.payload !== 'object' ||
    Array.isArray(result.data.payload)
  ) {
    throw new WebhookVerificationError('WEBHOOK_INVALID_PAYLOAD', 400);
  }
  return result.data;
}

export interface WebhookCheckoutReference {
  checkoutId?: string;
  orderId?: string;
}

/** Identifies checkouts created by this CUE integration without trusting payment fields. */
function eventPayload(event: YocoWebhookEnvelope): Record<string, unknown> {
  const container = event.payload as Record<string, unknown>;
  const nested = container.payload;
  return nested && typeof nested === 'object' && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : container;
}

export function hasCueCheckoutMetadata(event: YocoWebhookEnvelope): boolean {
  const payload = eventPayload(event);
  const metadata = payload.metadata;
  return Boolean(
    metadata &&
      typeof metadata === 'object' &&
      !Array.isArray(metadata) &&
      (metadata as Record<string, unknown>).cueVersion === '1',
  );
}

/** Extract only identifiers documented by Yoco; never trust payment amounts. */
export function getWebhookCheckoutReference(
  event: YocoWebhookEnvelope,
): WebhookCheckoutReference {
  const containerPayload = event.payload as Record<string, unknown>;
  if (event.type === 'checkout.expired') {
    const reference: WebhookCheckoutReference = {};
    if (typeof containerPayload.id === 'string' && containerPayload.id.length > 0) {
      reference.checkoutId = containerPayload.id;
    }
    if (typeof containerPayload.clientReferenceId === 'string') {
      reference.orderId = containerPayload.clientReferenceId;
    }
    return reference;
  }

  const payload = eventPayload(event);
  const metadata = payload.metadata;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const values = metadata as Record<string, unknown>;
    const reference: WebhookCheckoutReference = {};
    if (typeof values.checkoutId === 'string' && values.checkoutId.length > 0) {
      reference.checkoutId = values.checkoutId;
    }
    if (typeof values.orderId === 'string' && values.orderId.length > 0) {
      reference.orderId = values.orderId;
    }
    return reference;
  }
  return {};
}
