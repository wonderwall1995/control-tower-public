// Shared by the database tests (REQ-0023/0024): a disposable PostgreSQL named *_test, emptied before each test.
// Runs only with CONTROL_TOWER_TEST_DATABASE_URL, e.g. postgres://control_tower:control_tower_dev@127.0.0.1:54329/control_tower_test
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { openDatabase, type Database } from './client.ts';

export const url = process.env.CONTROL_TOWER_TEST_DATABASE_URL;
export const skip = url ? false : '시험 DB 주소 없음(CONTROL_TOWER_TEST_DATABASE_URL)';

/** Checks the database name over a plain read-only connection first: openDatabase migrates, so a wrong URL must stop before it. */
async function assertTestDatabase() {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ name: string }>('select current_database() as name');
    if (!rows[0]!.name.endsWith('_test')) throw new Error(`시험 DB 이름이 _test로 끝나지 않아 쓰지 않습니다: ${rows[0]!.name}`);
  } finally { await client.end(); }
}

/** Empties the test database and runs `fn`, holding a database-wide lock so test files run one at a time even when
 *  node runs them in parallel: a second file's truncate must not empty the first file's rows (REQ-0024 review). */
export async function fresh(fn: (database: Database) => Promise<void>) {
  await assertTestDatabase();
  const lock = new pg.Client({ connectionString: url });
  await lock.connect();
  try {
    await lock.query('select pg_advisory_lock(20261223)');
    const database = await openDatabase(url!);
    try {
      await database.db.execute(sql`truncate log.entry, common.event, common.run, common.project, common.source, git_tracker.repository, git_tracker.pull, git_tracker.pull_version, git_tracker.item, git_tracker.item_version, git_tracker.comment, git_tracker.memo restart identity cascade`);
      await fn(database);
    } finally { await database.close(); }
  } finally { await lock.query('select pg_advisory_unlock(20261223)').catch(() => {}); await lock.end(); }
}
