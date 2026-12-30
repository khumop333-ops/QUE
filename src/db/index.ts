import { drizzle } from 'drizzle-orm/neon-serverless';
import ws from 'ws';

import { getDatabaseUrl } from '@/lib/env';
import * as schema from './schema';

function createDatabase() {
  // neon-serverless, rather than neon-http, is required because reservations
  // and expiry cleanup use real transactions and row locks.
  return drizzle({
    connection: {
      connectionString: getDatabaseUrl(),
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    },
    ws,
    schema,
  });
}

export type Database = ReturnType<typeof createDatabase>;
export type DatabaseTransaction = Parameters<
  Parameters<Database['transaction']>[0]
>[0];

// Keep one pool per Node.js process across Next.js hot reloads. Initialization
// is lazy so importing a route during a build never opens a database connection.
const globalForCue = globalThis as unknown as {
  cueDatabase?: Database;
};

export function getDb(): Database {
  if (!globalForCue.cueDatabase) {
    globalForCue.cueDatabase = createDatabase();
  }
  return globalForCue.cueDatabase;
}

export async function closeDb(): Promise<void> {
  if (globalForCue.cueDatabase) {
    await globalForCue.cueDatabase.$client.end();
    delete globalForCue.cueDatabase;
  }
}
