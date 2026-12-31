// REQ-0059/0069: a linked worktree gets its own ports and database, so `pnpm dev` runs beside the main checkout and other worktrees.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { SettingsStore } from '../packages/server/settings.ts';

// Compatibility default only for the loopback development container. Never use it for the app profile.
const development = new URL('postgres://control_tower@127.0.0.1:54329/control_tower');
development.password = encodeURIComponent(process.env.CONTROL_TOWER_DB_PASSWORD || 'control_tower_dev');
export const DEV_DATABASE = development.href;

/** Database of a checkout. In a linked worktree `.git` is a file, and the folder name picks a stable database name. */
export function devDefaults(root: string) {
  if (!statSync(path.join(root, '.git'), { throwIfNoEntry: false })?.isFile()) return { databaseUrl: DEV_DATABASE, worktree: false };
  const name = path.basename(root).toLowerCase();
  const hash = createHash('sha256').update(name).digest();
  const url = new URL(DEV_DATABASE);
  // PostgreSQL cuts names at 63 bytes; the hash keeps names that differ only in dropped characters apart.
  url.pathname = `/ct_wt_${name.replace(/[^a-z0-9]+/g, '_').slice(0, 40)}_${hash.toString('hex', 0, 4)}`;
  return { databaseUrl: url.href, worktree: true };
}

/** The main checkout of a linked worktree, or '' anywhere else. */
function mainCheckout(root: string) {
  if (!devDefaults(root).worktree) return '';
  const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(path.join(root, '.git'), 'utf8'))?.[1];
  const main = gitdir ? path.resolve(root, gitdir.trim(), '../../..') : '';
  return main && statSync(path.join(main, '.git'), { throwIfNoEntry: false })?.isDirectory() ? main : '';
}

// REQ-0069: screen port ranges by who first starts a worktree; its API port is 1000 lower.
const FIRST_UI_PORT = { claude: 5273, codex: 5373, user: 5473 };
const PORTS_PER_RANGE = 7;
const PORT_FILE = '.local/dev-port.json';

function savedPort(root: string): number | undefined {
  try {
    const port = JSON.parse(readFileSync(path.join(root, PORT_FILE), 'utf8')).uiPort;
    if (Number.isInteger(port) && Object.values(FIRST_UI_PORT).some(first => port >= first && port < first + PORTS_PER_RANGE)) return port;
  }
  catch { return undefined; }
}

/** The main checkout keeps 4310/5173. A worktree takes the lowest number no other worktree holds and keeps it, whoever runs it later. */
export function devPorts(root: string, env: NodeJS.ProcessEnv = process.env) {
  if (!devDefaults(root).worktree) return { apiPort: 4310, uiPort: 5173 };
  let uiPort = savedPort(root);
  if (!uiPort) {
    const main = mainCheckout(root);
    const list = main ? path.join(main, '.git/worktrees') : '';
    // Removing a worktree removes its file, so its number is free again.
    const taken = new Set((list && existsSync(list) ? readdirSync(list) : []).map(name => {
      try { return savedPort(path.dirname(readFileSync(path.join(list, name, 'gitdir'), 'utf8').trim())); }
      catch { return undefined; }
    }));
    const agent = env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_CI ? 'codex' : env.CLAUDECODE ? 'claude' : 'user';
    const first = FIRST_UI_PORT[agent];
    uiPort = Array.from({ length: PORTS_PER_RANGE }, (_, i) => first + i).find(port => !taken.has(port));
    if (!uiPort) throw new Error(`${agent} 포트 ${first}~${first + PORTS_PER_RANGE - 1}이 모두 사용 중입니다. 끝난 worktree를 지우거나 CONTROL_TOWER_PORT·CONTROL_TOWER_UI_PORT를 설정하세요.`);
    // shortcut: two first starts at the same moment can take one number; the second fails to listen. Delete its file and start again.
    mkdirSync(path.join(root, '.local'), { recursive: true });
    writeFileSync(path.join(root, PORT_FILE), JSON.stringify({ uiPort }));
  }
  return { apiPort: uiPort - 1000, uiPort };
}

// Settings sections a worktree takes over. Not `common` (it would point at the main database), not `api` (the Worker token would
// let a worktree consume the main server's events) and not `api-factory` (one work folder for two servers).
const SHARED_SECTIONS = ['github', 'git-tracker', 'key-tagger', 'tc', 'ui', 'kt-types', 'safe-room'];

/**
 * A worktree starts without the Git-ignored local files. Copies the missing ones from the main checkout, once: tokens, KT
 * databases, Hermes and the TC sheet settings (REQ-0065). Not the TC sync bases: they belong to the main checkout's TC files,
 * and beside this checkout's committed ones they made a sync push old values to the sheet (REQ-0067).
 * Only `pnpm dev` in a linked worktree calls this.
 */
export async function copyLocalSettings(root: string): Promise<string[]> {
  const main = mainCheckout(root);
  if (!main) return [];
  const copied: string[] = [];
  const source = new SettingsStore(path.join(main, '.local/settings')), target = new SettingsStore(path.join(root, '.local/settings'));
  for (const id of SHARED_SECTIONS) {
    const from = await source.read(id), to = await target.read(id);
    if ((from.value === undefined && !Object.keys(from.secrets).length) || to.value !== undefined || Object.keys(to.secrets).length) continue;
    await target.write(id, from.value, from.secrets);
    copied.push(id);
  }
  const config = 'data/tc/tc-to-json.config.json';
  if (existsSync(path.join(main, config)) && !existsSync(path.join(root, config))) {
    cpSync(path.join(main, config), path.join(root, config));
    copied.push('TC 설정');
  }
  return copied;
}

/** Creates the worktree's database when it is missing. Throws when PostgreSQL cannot be reached. */
export async function ensureDatabase(databaseUrl: string) {
  const name = new URL(databaseUrl).pathname.slice(1);
  const client = new pg.Client({ connectionString: DEV_DATABASE, connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [name]);
    if (!rowCount) await client.query(`create database ${client.escapeIdentifier(name)}`);
  } finally { await client.end(); }
}
