import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createQrToken,
  getQrPublicKey,
  hashQrToken,
  verifyQrToken,
} from '../src/lib/qr';
import { verifyQrToken as verifyQrTokenUniversal } from '../src/lib/qr-verify';

const secret = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const otherSecret = `${'A'.repeat(42)}Q`;
const eventId = '11111111-1111-4111-8111-111111111111';
const ticketId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('Ed25519 QR tokens verify with Web Crypto and contain no buyer PII', async () => {
  const token = await createQrToken(
    {
      ticketId,
      eventId,
      issuedAt: 1_700_000_000,
      nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
    },
    secret,
  );
  const payload = await verifyQrToken(token, getQrPublicKey(secret));

  assert.equal(payload?.ticketId, ticketId);
  assert.equal(payload?.eventId, eventId);
  assert.equal(
    (await verifyQrTokenUniversal(token, getQrPublicKey(secret)))?.ticketId,
    ticketId,
  );
  assert.equal(token.includes('@'), false);
  assert.equal(token.includes('+27'), false);
  assert.match(hashQrToken(token), /^[0-9a-f]{64}$/);
});

test('QR verification rejects tampering and a different public key', async () => {
  const token = await createQrToken(
    { ticketId, eventId, issuedAt: 1_700_000_000 },
    secret,
  );
  const parts = token.split('.');
  const tampered = `${parts[0]}.${parts[1]}.${parts[2]}A.${parts[3]}`;

  assert.equal(await verifyQrToken(tampered, getQrPublicKey(secret)), null);
  assert.equal(
    await verifyQrToken(token, getQrPublicKey(otherSecret)),
    null,
  );
  assert.equal(await verifyQrToken('not-a-qr-token', getQrPublicKey(secret)), null);
  assert.equal(
    await verifyQrToken('a'.repeat(8_193), getQrPublicKey(secret)),
    null,
  );
});
