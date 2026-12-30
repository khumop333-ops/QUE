import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  webcrypto,
} from 'node:crypto';

import { getQrSigningSecret } from '@/lib/env';
import {
  qrPayloadSchema,
  qrSignedContent,
  verifyQrToken,
  type QrPayload,
} from '@/lib/qr-verify';

if (typeof window !== 'undefined') {
  throw new Error('QR signing must remain server-side');
}

// Ed25519 PKCS#8 and SubjectPublicKeyInfo prefixes from RFC 8410. Keeping the
// key as a 32-byte seed in the environment avoids storing a private JWK in
// client code or logs.
const ED25519_PKCS8_PREFIX = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);
const ED25519_SPKI_PREFIX = Buffer.from(
  '302a300506032b6570032100',
  'hex',
);

export { QR_PREFIX } from '@/lib/qr-verify';
export { qrPayloadSchema, verifyQrToken };
export type { QrPayload };

export interface CreateQrTokenInput {
  ticketId: string;
  eventId: string;
  /** Unix seconds; defaults to the current time. */
  issuedAt?: number;
  /** Random 16-byte nonce, encoded as base64url. */
  nonce?: string;
}

function decodeSigningSeed(secret: string): Buffer {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    throw new Error('QR signing key is invalid');
  }
  const seed = Buffer.from(secret, 'base64url');
  if (seed.length !== 32 || seed.toString('base64url') !== secret) {
    throw new Error('QR signing key is invalid');
  }
  return seed;
}

function privateKeyDer(secret: string): Buffer {
  return Buffer.concat([ED25519_PKCS8_PREFIX, decodeSigningSeed(secret)]);
}

function privateKey(secret: string) {
  return createPrivateKey({
    key: privateKeyDer(secret),
    format: 'der',
    type: 'pkcs8',
  });
}

/** Return the raw 32-byte Ed25519 public key as unpadded base64url. */
export function getQrPublicKey(secret = getQrSigningSecret()): string {
  const publicKey = createPublicKey(privateKey(secret));
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  if (
    spki.length !== ED25519_SPKI_PREFIX.length + 32 ||
    !spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    throw new Error('QR public key could not be derived');
  }
  return spki.subarray(ED25519_SPKI_PREFIX.length).toString('base64url');
}

function encodePayload(payload: QrPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** Sign a QR token with the server-only Ed25519 private key. */
export async function createQrToken(
  input: CreateQrTokenInput,
  secret = getQrSigningSecret(),
): Promise<string> {
  const payload = qrPayloadSchema.parse({
    v: 1,
    ticketId: input.ticketId.toLowerCase(),
    eventId: input.eventId.toLowerCase(),
    iat: input.issuedAt ?? Math.floor(Date.now() / 1000),
    nonce: input.nonce ?? randomBytes(16).toString('base64url'),
  });
  const encodedPayload = encodePayload(payload);
  const key = await webcrypto.subtle.importKey(
    'pkcs8',
    privateKeyDer(secret),
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
  const signature = await webcrypto.subtle.sign(
    { name: 'Ed25519' },
    key,
    new TextEncoder().encode(qrSignedContent(encodedPayload)),
  );
  return `${qrSignedContent(encodedPayload)}.${Buffer.from(signature).toString('base64url')}`;
}

/** Store only a SHA-256 hash for lookups; never log the raw QR token. */
export function hashQrToken(token: string): string {
  if (token.length === 0 || token.length > 8_192) {
    throw new Error('QR token has an invalid length');
  }
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
