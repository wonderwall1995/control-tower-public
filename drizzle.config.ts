import { defineConfig } from 'drizzle-kit';
// REQ-0023: `pnpm db:generate` writes SQL migrations from the schema; the server applies them at start.
export default defineConfig({
  dialect: 'postgresql',
  schema: './packages/server/db/schema.ts',
  out: './packages/server/db/migrations',
  dbCredentials: { url: process.env.CONTROL_TOWER_DATABASE_URL ?? 'postgres://control_tower:control_tower_dev@127.0.0.1:54329/control_tower' },
});
