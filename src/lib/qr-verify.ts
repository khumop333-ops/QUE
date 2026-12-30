import { z } from 'zod';

export const QR_PREFIX = 'cue.v1';

export const qrPayloadSchema = z
  .object({
    v: z.literal(1),
    ticketId: z.string().uuid(),
    eventId: z.string().uuid(),
    iat: z.number().int().nonnegative().max(4_102_444_800),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  })
  .strict();

export type QrPayload = z.infer<typeof qrPayloadSchema>;

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  if (encodeBase64Url(bytes) !== value) throw new Error('Non-canonical base64url');
  return bytes;
}

function publicKeyBytes(
  publicKey: string | Uint8Array,
): Uint8Array<ArrayBuffer> {
  if (typeof publicKey !== 'string') {
    if (publicKey.length !== 32) throw new Error('QR public key is invalid');
    const copy = new Uint8Array(publicKey.length);
    copy.set(publicKey);
    return copy;
  }
  const bytes = decodeBase64Url(publicKey);
  if (bytes.length !== 32) throw new Error('QR public key is invalid');
  return bytes;
}

export function qrSignedContent(encodedPayload: string): string {
  return `${QR_PREFIX}.${encodedPayload}`;
}

/**
 * Universal Web Crypto verifier for browsers and Node.js. It imports no Node
 * modules and never receives the private signing seed.
 */
export async function verifyQrToken(
  token: string,
  publicKey: string | Uint8Array,
): Promise<QrPayload | null> {
  try {
    if (token.length === 0 || token.length > 8_192) return null;
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error('Web Crypto is unavailable');
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'cue' || parts[1] !== 'v1') {
      return null;
    }
    const encodedPayload = parts[2];
    const encodedSignature = parts[3];
    if (
      !/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
      !/^[A-Za-z0-9_-]{86}$/.test(encodedSignature)
    ) {
      return null;
    }
    const payloadBytes = decodeBase64Url(encodedPayload);
    const payload = qrPayloadSchema.safeParse(
      JSON.parse(new TextDecoder().decode(payloadBytes)),
    );
    if (!payload.success) return null;

    const signature = decodeBase64Url(encodedSignature);
    if (signature.length !== 64) return null;
    const key = await subtle.importKey(
      'raw',
      publicKeyBytes(publicKey),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const valid = await subtle.verify(
      { name: 'Ed25519' },
      key,
      signature,
      new TextEncoder().encode(qrSignedContent(encodedPayload)),
    );
    return valid ? payload.data : null;
  } catch {
    return null;
  }
}
