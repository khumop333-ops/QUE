import { and, eq, sql } from 'drizzle-orm';

import {
  getDb,
  type Database,
  type DatabaseTransaction,
} from '@/db/index';
import { webhookEvents } from '@/db/schema';

export interface WebhookEventInput {
  provider: 'yoco';
  eventId: string;
  eventType: string;
  /** The verified event envelope is retained for audit, never logged. */
  payload: unknown;
}

/** Serialize duplicate deliveries of the same provider event. */
export async function claimWebhookEvent(
  tx: DatabaseTransaction,
  event: WebhookEventInput,
): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`yoco:${event.eventId}`}, 0))`,
  );
  const existing = await tx
    .select({ processedAt: webhookEvents.processedAt })
    .from(webhookEvents)
    .where(
      and(
        eq(webhookEvents.provider, event.provider),
        eq(webhookEvents.eventId, event.eventId),
      ),
    )
    .limit(1);
  return !existing[0]?.processedAt;
}

/** Mark an event processed in the caller's transaction. */
export async function markWebhookEventProcessed(
  tx: DatabaseTransaction,
  event: WebhookEventInput,
): Promise<void> {
  await tx
    .insert(webhookEvents)
    .values({
      provider: event.provider,
      eventId: event.eventId,
      eventType: event.eventType,
      payload: event.payload,
      processedAt: sql`NOW()`,
    })
    .onConflictDoUpdate({
      target: [webhookEvents.provider, webhookEvents.eventId],
      set: {
        eventType: event.eventType,
        payload: event.payload,
        processedAt: sql`NOW()`,
      },
    });
}

/** Record an event that needs no order mutation (for example, an unknown checkout). */
export async function recordWebhookEvent(
  event: WebhookEventInput,
  database: Database = getDb(),
): Promise<boolean> {
  return database.transaction(async (tx) => {
    if (!(await claimWebhookEvent(tx, event))) return false;
    await markWebhookEventProcessed(tx, event);
    return true;
  });
}

export async function isWebhookEventProcessed(
  event: WebhookEventInput,
  database: Database = getDb(),
): Promise<boolean> {
  const rows = await database
    .select({ processedAt: webhookEvents.processedAt })
    .from(webhookEvents)
    .where(
      and(
        eq(webhookEvents.provider, event.provider),
        eq(webhookEvents.eventId, event.eventId),
      ),
    )
    .limit(1);
  return Boolean(rows[0]?.processedAt);
}
