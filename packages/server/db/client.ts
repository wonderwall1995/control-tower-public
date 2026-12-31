// PostgreSQL connection for control-tower (REQ-0023, DEC-0017). The server owns one pool; migrations run at start.
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { features } from '@control-tower/shared/runs.ts';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;
export interface Database { db: Db; pool: pg.Pool; close(): Promise<void> }

const migrationsFolder = fileURLToPath(new URL('./migrations/', import.meta.url));

/** Connects, applies pending migrations and registers the feature rows. Throws when the database cannot be reached. */
export async function openDatabase(url: string, ssl?: pg.PoolConfig['ssl']): Promise<Database> {
  // A slow or locked database must fail a query, not hang it (the run recorder never waits on it, REQ-0023 review).
  const pool = new pg.Pool({ connectionString: url, ...(ssl ? { ssl } : {}), max: 10, connectionTimeoutMillis: 3000, statement_timeout: 5000, query_timeout: 6000 });
  // An idle client losing its connection must not crash the server; queries report the error instead.
  pool.on('error', error => console.error('control-tower DB 연결 오류', error.message));
  try {
    const db = drizzle(pool, { schema });
    await db.execute(sql`select 1`);
    await migrate(db, { migrationsFolder });
    // Fixed ids: no sequence is involved, so restarts do not use up numbers (REQ-0023 review).
    await db.insert(schema.feature).values(features.map(f => ({ id: f.id, key: f.key, name: f.name })))
      .onConflictDoUpdate({ target: schema.feature.id, set: { key: sql`excluded.key`, name: sql`excluded.name` } });
    return { db, pool, close: () => pool.end() };
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }
}

/** Upserts a reference row (common.project / common.source) by key and returns its id. */
export async function referenceId(db: Db, table: typeof schema.project | typeof schema.source, key: string): Promise<number> {
  const [row] = await db.insert(table).values({ key }).onConflictDoUpdate({ target: table.key, set: { key } }).returning({ id: table.id });
  return row!.id;
}
