// Running generated code (REQ-0054). The tests are written by an agent from a pull request, so they are untrusted:
// the container has no network of its own and reaches only the configured API and database, through forwarders.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type CaseStatus = 'pass' | 'fail' | 'skip' | 'broken';
export type TestCase = {
  file: string; name: string; status: CaseStatus;
  /** The failing line compared HTTP status codes and both were 4xx: refused, with another code. Holds the expected code. */
  wrongCode?: number;
};
/** `complete` is false when the run stopped before the reporter saw the last test. */
export type RunOutput = { cases: TestCase[]; log: string; complete: boolean };
export type Runner = (testsDir: string, env: { apiUrl: string; dbUrl?: string }, signal?: AbortSignal) => Promise<RunOutput>;

const IMAGE = 'api-factory-runner:pg8.16.3';

export function docker(args: string[], options: { env?: Record<string, string>; input?: string; signal?: AbortSignal | undefined } = {}) {
  return new Promise<{ code: number; out: string }>((ok, fail) => {
    const child = execFile('docker', args, { env: { ...process.env, ...options.env, MSYS_NO_PATHCONV: '1' }, maxBuffer: 16 * 1024 * 1024, timeout: 15 * 60_000,
      windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) }, (error, stdout, stderr) => {
      if (options.signal?.aborted) return fail(new Error('취소함'));
      const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
      if (code === -1 || code === 125) fail(new Error(`Docker를 실행하지 못했습니다: ${(stderr || error!.message).trim().split('\n')[0]}`));
      else ok({ code, out: stdout + (code ? stderr : '') });
    });
    if (options.input !== undefined) child.stdin!.end(options.input);
  });
}
const must = async (args: string[], options?: Parameters<typeof docker>[1]) => {
  const result = await docker(args, options);
  if (result.code) throw new Error(`Docker 준비 실패: ${result.out.trim().split('\n').at(-1)}`);
  return result.out;
};

async function ensureImage() {
  if ((await docker(['image', 'inspect', IMAGE])).code === 0) return;
  await must(['build', '-q', '-t', IMAGE, '-'], { input: 'FROM node:22.20.0-alpine\nWORKDIR /runner\nRUN npm install --no-fund --no-audit pg@8.16.3\n' });
}

// ── the only way out of the test container ─────────────────────────────────

export type Target = { url: URL; alias: string; upstream: string; port: number };
/** Where the forwarder for one address listens (`alias`) and what it connects to (`upstream`). */
export async function target(value: string, fallbackAlias: string): Promise<Target> {
  const url = new URL(value);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : 5432));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(host);
  // A real name is kept, so TLS still matches; this PC and bare addresses get a name of their own.
  const alias = local || isIP(host) ? fallbackAlias : host;
  const upstream = local ? 'host.docker.internal' : isIP(host) ? host : (await lookup(host)).address;
  url.hostname = alias;
  return { url, alias, upstream, port };
}

const FORWARD = `const net=require('net');for(const [port,host] of JSON.parse(process.env.FORWARDS))net.createServer(a=>{const b=net.connect(port,host);a.pipe(b).pipe(a);a.on('error',()=>b.destroy());b.on('error',()=>a.destroy())}).listen(port,()=>console.log('ready'))`;

async function sandbox<T>(targets: Target[], work: (network: string) => Promise<T>): Promise<T> {
  const id = `apifactory-${randomBytes(6).toString('hex')}`;
  const forwarders: string[] = [];
  try {
    await must(['network', 'create', '--internal', id]);
    for (const alias of new Set(targets.map(t => t.alias))) {
      const name = `${id}-${forwarders.length}`;
      forwarders.push(name);
      const list = targets.filter(t => t.alias === alias).map(t => [t.port, t.upstream]);
      await must(['create', '--name', name, '--add-host', 'host.docker.internal:host-gateway', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--user', 'node', '-e', 'FORWARDS', IMAGE, 'node', '-e', FORWARD], { env: { FORWARDS: JSON.stringify(list) } });
      await must(['network', 'connect', '--alias', alias, id, name]);
      await must(['start', name]);
    }
    return await work(id);
  } finally {
    for (const name of forwarders) await docker(['rm', '-f', name]).catch(() => {});
    await docker(['network', 'rm', id]).catch(() => {});
  }
}

// ── results from what actually ran ─────────────────────────────────────────

// Mounted into the container: one marked JSON line per test (suites left out), so counts never come from the source.
const REPORTER = `import { readFileSync } from 'node:fs';
// The source line an assertion failed on, to tell a status comparison from any other.
function failingLine(error) {
  const at = /file:\\/\\/(\\/runner\\/tests\\/[^:)]+):(\\d+):\\d+/.exec(String(error?.cause?.stack ?? ''));
  if (!at) return '';
  try { return readFileSync(at[1], 'utf8').split('\\n')[Number(at[2]) - 1] ?? ''; } catch { return ''; }
}
export default async function* (source) {
  const mark = process.env.FACTORY_MARK;
  for await (const e of source) {
    const d = e.data;
    if ((e.type === 'test:pass' || e.type === 'test:fail') && d.details?.type !== 'suite') {
      const error = d.details?.error;
      yield '\\n' + mark + JSON.stringify({ name: d.name, file: d.file ?? '', ok: e.type === 'test:pass', skip: d.skip !== undefined || d.todo !== undefined,
        kind: error?.failureType ?? '', code: error?.cause?.code ?? '', expected: error?.cause?.expected, actual: error?.cause?.actual,
        status: error ? /\\.status\\b/.test(failingLine(error)) : false }) + '\\n';
      if (error) yield 'FAIL ' + d.name + '\\n' + String(error.cause?.message ?? error.message ?? '').slice(0, 1500) + '\\n';
    } else if (e.type === 'test:stdout' || e.type === 'test:stderr') yield String(d.message).slice(0, 2000).split(mark).join('');
  }
  yield '\\n' + mark + '{"done":true}\\n';
}
`;

export function readResults(out: string, mark: string): RunOutput {
  const cases: TestCase[] = [], log: string[] = [];
  let complete = false;
  for (const line of out.split('\n')) {
    if (!line.startsWith(mark)) { if (line) log.push(line); continue; }
    const r = JSON.parse(line.slice(mark.length)) as { done?: boolean; name: string; file: string; ok: boolean; skip: boolean; kind: string; code?: string; expected?: unknown; actual?: unknown; status?: boolean };
    if (r.done) { complete = true; continue; }
    const file = r.file.replace('/runner/tests/', '');
    // A file that would not load, a timeout, a cancelled test or a setup error checked nothing: only assertions judge.
    const broken = !r.ok && (r.name === r.file || r.name.endsWith('.test.mjs') || r.code !== 'ERR_ASSERTION');
    const status: CaseStatus = r.skip ? 'skip' : broken ? 'broken' : r.ok ? 'pass' : 'fail';
    const is4xx = (v: unknown) => typeof v === 'number' && v >= 400 && v < 500;
    cases.push({ file, name: r.name, status, ...(status === 'fail' && r.status && is4xx(r.expected) && is4xx(r.actual) ? { wrongCode: r.expected as number } : {}) });
    log.push(`${status.toUpperCase()} ${file} :: ${r.name}`);
  }
  return { cases, log: log.join('\n').slice(-400_000), complete };
}

/** Logs go back to an agent and are kept on disk: take out what looks like a credential. */
export function scrub(text: string): string {
  return text.replace(/postgres(ql)?:\/\/[^\s'"]+/g, '<DB 접속>')
    .replace(/connect\.sid=[^\s;'"]+/g, 'connect.sid=<세션>')
    .replace(/(authorization|cookie|set-cookie)(["']?\s*[:=]\s*)(["']?)[^\n'"]+/gi, '$1$2$3<가림>')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '<토큰>')
    .replace(/\$2[aby]\$\d\d\$[A-Za-z0-9./]{53}/g, '<비밀번호 해시>');
}

export const dockerRunner: Runner = async (testsDir, env, signal) => {
  await ensureImage();
  const api = await target(env.apiUrl, 'api-target');
  const db = env.dbUrl ? await target(env.dbUrl.replace(/\?schema=.*$/, ''), 'db-target') : undefined;
  const mark = `@@${randomBytes(12).toString('hex')}@@`;
  const factory = await mkdtemp(path.join(tmpdir(), 'api-factory-reporter-'));
  try {
    await writeFile(path.join(factory, 'reporter.mjs'), REPORTER, 'utf8');
    return await sandbox([api, ...(db ? [db] : [])], async network => {
      const name = `${network}-tests`;
      const stop = () => { void docker(['rm', '-f', name]).catch(() => {}); };
      signal?.addEventListener('abort', stop, { once: true });
      try {
        const { code, out } = await docker(['run', '--rm', '--name', name, '--network', network, '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL',
          '--security-opt', 'no-new-privileges', '--memory', '512m', '--pids-limit', '256', '--user', 'node',
          '-e', 'API', ...(db ? ['-e', 'DATABASE_URL'] : []), '-e', 'FACTORY_MARK', '-e', 'NODE_PATH=/runner/node_modules',
          '-v', `${testsDir}:/runner/tests:ro`, '-v', `${factory}:/factory:ro`, IMAGE,
          'node', '--test', '--test-timeout=60000', '--test-reporter=/factory/reporter.mjs', '--test-reporter-destination=stdout', '/runner/tests/**/*.test.mjs'],
        { signal, env: { API: api.url.toString().replace(/\/+$/, ''), FACTORY_MARK: mark, ...(db ? { DATABASE_URL: db.url.toString() } : {}) } });
        const result = readResults(out, mark);
        // node --test ends with 0 or 1; anything else (killed, out of memory) leaves a partial result.
        return { ...result, complete: result.complete && (code === 0 || code === 1) };
      } finally { signal?.removeEventListener('abort', stop); }
    });
  } finally { await rm(factory, { recursive: true, force: true }).catch(() => {}); }
};

// ── the database account ───────────────────────────────────────────────────

const psql = async (dbUrl: string, script: string, signal?: AbortSignal) => {
  const url = new URL(dbUrl.replace(/\?schema=.*$/, ''));
  if (['localhost', '127.0.0.1'].includes(url.hostname)) url.hostname = 'host.docker.internal';
  const { code, out } = await docker(['run', '--rm', '--add-host', 'host.docker.internal:host-gateway', '-e', 'DATABASE_URL', 'postgres:17-alpine', 'sh', '-c', script],
    { env: { DATABASE_URL: url.toString() }, signal });
  if (code) throw new Error('DB에 접속하지 못했습니다');
  return out;
};

/**
 * True when this account has a right to change data that we check: superuser, writing to tables, views or columns, moving sequences,
 * creating in a schema. Functions that write on the caller's behalf are not checked, so "false" is not a proof of read-only.
 */
export const dockerWritable = async (dbUrl: string, signal?: AbortSignal) => (await psql(dbUrl,
  `psql "$DATABASE_URL" -Atc "select (select rolsuper from pg_roles where rolname = current_user)
    or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and (
      (c.relkind in ('r','p','v','m','f') and (has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') or has_any_column_privilege(c.oid, 'INSERT,UPDATE')))
      or (c.relkind = 'S' and has_sequence_privilege(c.oid, 'UPDATE'))))
    or exists (select 1 from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and has_schema_privilege(n.oid, 'CREATE'))"`,
  signal)).trim() !== 'f';

/** Only the schemas this account may use: a read-only account usually cannot lock the others. */
export const dockerSchema = (dbUrl: string, signal?: AbortSignal) => psql(dbUrl,
  `flags=$(psql "$DATABASE_URL" -Atc "select '--schema=' || nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' and has_schema_privilege(nspname, 'USAGE')") && pg_dump --schema-only --no-owner --no-privileges $flags "$DATABASE_URL"`,
  signal);
