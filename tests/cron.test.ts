import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GET,
  POST,
} from '../src/app/api/cron/release-expired-orders/route';

test('cron rejects an invalid bearer token before opening a database connection', async () => {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'a-secure-test-secret-with-32-characters';

  try {
    for (const [method, handler] of [
      ['POST', POST],
      ['GET', GET],
    ] as const) {
      const response = await handler(
        new Request('https://cue.example/api/cron/release-expired-orders', {
          method,
          headers: { authorization: 'Bearer incorrect' },
        }),
      );

      assert.equal(response.status, 401);
      const body = await response.json();
      assert.equal(body.error.code, 'UNAUTHORIZED');
    }
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});
