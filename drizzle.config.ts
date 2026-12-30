import { defineConfig } from 'drizzle-kit';

const databaseUrl = process.env.DIRECT_URL ?? process.env.DATABASE_URL;

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  // Generation is offline; explicit migrate/push commands use the direct URL
  // when it is supplied, without making generation require a live database.
  ...(databaseUrl ? { dbCredentials: { url: databaseUrl } } : {}),
});
