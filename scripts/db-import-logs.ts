// Copies the file log archive (.local/logs/*.json) into PostgreSQL (REQ-0023). Idempotent: ids are the same, existing rows are kept.
// Usage: pnpm db:import-logs   (the server's DB address: Settings › Common, then CONTROL_TOWER_DATABASE_URL, else the docker-compose dev database)
import { DEV_DATABASE } from './worktree.ts';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LogEntry } from '../packages/shared/logs.ts';
import { openDatabase } from '../packages/server/db/client.ts';
import { PgLogStore } from '../packages/server/db/logs.ts';
import { SETTINGS_DIR, SettingsStore } from '../packages/server/settings.ts';
import { readSection, resolve } from '../packages/server/settings-sections.ts';
import { dbSsh, throughSsh } from '../packages/server/db/tunnel.ts';

const dir = fileURLToPath(new URL('../.local/logs/', import.meta.url));
// Same choice as the server (REQ-0027 review), shown before anything is written; the password is never printed.
const common = await readSection(new SettingsStore(SETTINGS_DIR), 'common');
const resolved = resolve(common, 'common', 'databaseUrl');
const url = resolved.value as string || DEV_DATABASE;
const shown = (() => { try { const u = new URL(url); return `${u.hostname}:${u.port || 5432}${u.pathname}`; } catch { return '(주소 형식 오류)'; } })();
console.log(`대상 DB: ${shown} (출처: ${resolved.value ? resolved.source : '개발 DB 기본값'})`);
const route = await throughSsh(url, dbSsh(common.secrets.databaseUrl ? common.values : {}));
const database = await openDatabase(route.url, route.ssl);
try {
  const store = new PgLogStore(database.db);
  const names = (await readdir(dir).catch(() => [] as string[])).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
  let inserted = 0;
  for (const name of names) {
    const entry = JSON.parse(await readFile(path.join(dir, name), 'utf8')) as LogEntry;
    const result = await store.append(entry, entry.receivedAt);
    if (result.entry.id !== entry.id) throw new Error(`id가 다릅니다: ${name}`);
    if (result.inserted) inserted++;
  }
  console.log(`파일 로그 ${names.length}건 중 ${inserted}건을 새로 넣었습니다(나머지는 이미 있음). 파일은 그대로 둡니다.`);
} finally { await database.close(); route.close(); }
