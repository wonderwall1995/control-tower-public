import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbStatus } from '@control-tower/shared/runs.ts';
import { collectAll, connectedProjects } from './collector.ts';
import { dbSsh, throughSsh, type DbRoute } from './db/tunnel.ts';
import type { LogStore } from './logs.ts';
import { FileLogStore } from './log-file-store.ts';
import { LogSources } from './log-sources.ts';
import { createTrace } from './safe-room/trace.ts';
import { mountTc } from './tc/mount.ts';
import { savedKey } from './tc/providers.ts';
import { mountSafeRoom } from './safe-room/mount.ts';
import { mountApiFactory } from './api-factory/api.ts';
import { workbenchRoutes } from './blue-print/workbench.ts';
import { securityCheckerRoutes } from './security-checker/routes.ts';
import { githubTokenRoutes, readGitHubTokens } from './github-tokens.ts';
import { FactoryQueue } from './api-factory/queue.ts';
import { defaultWorker } from './api-factory/worker.ts';
import { mountKeyTagger } from './key-tagger/mount.ts';
import { runKind as tcRuns } from './tc/runs.ts';
import { runKind as safeRoomRuns } from './safe-room/runs.ts';
import { runKind as factoryRuns } from './api-factory/runs.ts';
import { runKind as keyTaggerRuns } from './key-tagger/runs.ts';
import { openDatabase, type Database } from './db/client.ts';
import { sql } from 'drizzle-orm';
import { PgLogStore } from './db/logs.ts';
import { RunStore } from './db/runs.ts';
import { buildApp } from './app.ts';
import { SettingsStore, SETTINGS_DIR } from './settings.ts';
import { GitTrackerStore } from './git-tracker/store.ts';
import { GitTrackerSync } from './git-tracker/sync.ts';
import { gitTrackerRoutes } from './git-tracker/routes.ts';
import { uiSettingsRoutes } from './ui-settings.ts';
import { effective, readSection, resolve, SECTIONS, settingsSectionRoutes } from './settings-sections.ts';
import { factoryTargets, importFactoryTargets } from './api-factory/settings.ts';
import { keyTaggerStored } from './key-tagger/settings.ts';
import { readGitTrackerSettings } from './git-tracker/settings.ts';
import { CaptureStore } from './rd/captures.ts';
import { rdRoutes } from './rd/routes.ts';
import { doctorRoutes, type DoctorCheck } from './doctor.ts';
import { execFile } from 'node:child_process';
import { access, constants as fsConstants } from 'node:fs/promises';

// The folder holding control-tower and its sibling projects (log collection, REQ-0003); control-tower itself is ctRoot.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const ctRoot = fileURLToPath(new URL('../../', import.meta.url));
const dist = path.resolve(fileURLToPath(new URL('../../dist/', import.meta.url)));
// REQ-0059: `pnpm dev` in a worktree sets its own ports (scripts/worktree.ts).
const port = Number(process.env.CONTROL_TOWER_PORT || 4310);
const uiPort = Number(process.env.CONTROL_TOWER_UI_PORT || 5173);
// Central settings (REQ-0024, REQ-0027): every feature's settings in .local/settings, secrets kept apart and never sent to the page.
// Values read here apply at start; a saved value wins over its environment variable (DEC-0022).
const settings = new SettingsStore(SETTINGS_DIR);
const common = await readSection(settings, 'common');
const apiSettings = await readSection(settings, 'api');
// Hosts accepted in the Host header (EC2 adds its own name, REQ-0023).
const hosts = process.env.CONTROL_TOWER_HOSTS?.split(',').map(h => h.trim()).filter(Boolean) ?? [`127.0.0.1:${port}`, `localhost:${port}`];
// The dev UI (Vite, 5173 by default) proxies /api here; its pages send that Origin on writes.
const dev = Boolean(process.env.CONTROL_TOWER_DEV);
const devOrigins = dev ? [`http://127.0.0.1:${uiPort}`, `http://localhost:${uiPort}`] : [];

// PostgreSQL (DEC-0017) when a DB address is set (Settings › Common or CONTROL_TOWER_DATABASE_URL) and reachable; otherwise logs stay in .local/logs and runs are off.
if (process.env.CONTROL_TOWER_COMPOSE_DB_PASSWORD === '' && !common.secrets.databaseUrl && !process.env.CONTROL_TOWER_DATABASE_URL) {
  throw new Error('Compose app 실행에는 CONTROL_TOWER_DB_PASSWORD가 필요합니다.');
}
const database_ = resolve(common, 'common', 'databaseUrl');
const databaseSsh = dbSsh(common.secrets.databaseUrl ? common.values : {});
const databaseUrl = database_.value as string | undefined || undefined;
let database: Database | null = null;
let route: DbRoute | null = null;
let dbMessage = 'DB 주소(Settings › Common 또는 CONTROL_TOWER_DATABASE_URL)가 설정되지 않아 로그는 파일(.local/logs)에 저장하고 실행 기록은 끕니다.';
if (databaseUrl) {
  try { route = await throughSsh(databaseUrl, databaseSsh); database = await openDatabase(route.url, route.ssl); dbMessage = 'PostgreSQL에 연결했습니다.'; }
  catch {
    route?.close();
    route = null;
    dbMessage = 'PostgreSQL 연결 실패로 파일 로그를 사용합니다. DB 접속 정보와 SSH 설정을 확인하세요.';
    console.error(dbMessage);
  }
}
/** Checked per request: a database that went away after start shows as disconnected (REQ-0023 review). */
async function dbStatus(): Promise<DbStatus> {
  const base = { configured: Boolean(databaseUrl), logStore: database ? 'postgres' as const : 'file' as const };
  if (!database) return { ...base, connected: false, message: dbMessage };
  try { await database.db.execute(sql`select 1`); return { ...base, connected: true, message: dbMessage }; }
  catch { return { ...base, connected: false, message: 'PostgreSQL 응답이 없습니다.' }; }
}

const logs: LogStore = database ? new PgLogStore(database.db) : new FileLogStore(fileURLToPath(new URL('../../.local/logs/', import.meta.url)));
// API Factory work folder and target paths are relative to control-tower (docs/api-factory.md); the old base was the parent folder.
const factorySettings = await readSection(settings, 'api-factory');
const factoryDir = path.resolve(ctRoot, factorySettings.values.dir as string || '.local/api-factory');
await importFactoryTargets(settings, factoryDir, true).catch(error => console.error('API Factory targets.json 가져오기:', (error as Error).message));
const factory = new FactoryQueue(factoryDir, ctRoot, logs, { loadTargets: async () => factoryTargets((await settings.read('api-factory')).value), legacyRoot: root,
  // Test generation runs after the request has answered: it is recorded here (the run store exists by the time it is called).
  record: (title, work) => runStore ? runStore.record('api-factory', { kind: '테스트 생성', title, target: title }, work) : work() });
const keyTaggerLocal = fileURLToPath(new URL('../../.local/key-tagger/', import.meta.url));
const handleKeyTagger = mountKeyTagger({ workspace: fileURLToPath(new URL('../../data/key-tagger/', import.meta.url)), localDir: keyTaggerLocal, origins: devOrigins, stored: await keyTaggerStored(settings, keyTaggerLocal) });
const logProjects = await connectedProjects(root);
const logSources = new LogSources(logs, { root, workerUrl: effective(apiSettings, 'api', 'workerUrl') as string || undefined, workerToken: effective(apiSettings, 'api', 'workerToken') as string || undefined,
  projects: logProjects });
let pending: ReturnType<typeof collectAll> | null = null;
/** The shared inbound token (Settings › API), read per request; while empty each entry keeps its earlier token. */
const inbound = async () => (await readSection(settings, 'api')).secrets.inboundToken;

// What this running server uses, for Settings (REQ-0027 review): sources read at start, and saved changes still waiting for a restart. No secrets.
const startup: Record<string, Awaited<ReturnType<typeof readSection>>> = { common, api: apiSettings, tc: await readSection(settings, 'tc'), 'api-factory': factorySettings };
const shown = (file: string) => { const rel = path.relative(ctRoot, file); return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/'); };
async function settingsStatus(id: string): Promise<string[]> {
  const lines: string[] = [];
  if (id === 'common') {
    // The target without the user and password.
    const at = URL.canParse(String(database_.value)) ? new URL(String(database_.value)) : null;
    const via = databaseSsh.host;
    lines.push(`Control-tower DB: ${at ? `${at.host}${at.pathname} · ` : ''}${via ? `SSH ${via} · ` : ''}${database_.source}${database ? '(연결됨)' : ''}`);
  }
  if (id === 'api') {
    const shared = Boolean(await inbound());
    const gt = (await settings.read('git-tracker')).secrets.webhookToken;
    const entry = (env: string) => shared ? '공용 수신 토큰' : process.env[env] ? `예전 환경 변수 ${env}` : '미설정(거부)';
    lines.push(`API Factory 변경 입력: ${entry('CONTROL_TOWER_FACTORY_TOKEN')}`, `로그 입력: ${entry('CONTROL_TOWER_LOG_TOKEN')}`,
      `GT PR 신호: ${shared ? '공용 수신 토큰' : gt ? 'GT의 예전 신호 토큰' : '미설정(거부)'}`, `GitHub Worker: ${resolve(apiSettings, 'api', 'workerUrl').source}`);
  }
  if (id === 'tc') lines.push(`키 파일: ${startup.tc!.values.useEnv && process.env.TC2J_GOOGLE_KEY ? '환경 변수 TC2J_GOOGLE_KEY' : startup.tc!.secrets.keyJson ? 'Settings 저장값(JSON 내용)' : startup.tc!.values.keyFile ? 'Settings 저장값(경로)' : 'TC 설정 파일 provider.keyFile, 없으면 provider.credentialsEnv의 환경 변수'}`);
  if (id === 'api-factory') lines.push(`작업 폴더: ${shown(factoryDir)}`);
  const was = startup[id];
  if (was) {
    const now = await readSection(settings, id);
    const changed = SECTIONS[id]!.filter(f => f.restart && JSON.stringify([was.values[f.key], was.secrets[f.key]]) !== JSON.stringify([now.values[f.key], now.secrets[f.key]])).map(f => f.label);
    if (changed.length) lines.push(`재시작해야 적용: ${changed.join(', ')}`);
  }
  return lines;
}
const runStore = database ? new RunStore(database.db) : null;
const gitTrackerStore = database ? new GitTrackerStore(database.db) : null;
const gitTrackerSync = gitTrackerStore ? new GitTrackerSync({ store: gitTrackerStore, settings, runs: runStore }) : null;

// Doctor (REQ-0028): only what this server can see without calling outside services; the inbound-token policy is unchanged (reported, not enforced).
const git = (...args: string[]) => new Promise<string>((ok, fail) => execFile('git', ['-C', ctRoot, ...args], { timeout: 4000 }, (error, out) => error ? fail(new Error('git 실행 실패: ' + error.message.split('\n')[0])) : ok(out.trim())));
const exists = (file: string, mode = fsConstants.R_OK) => access(file, mode).then(() => true, () => false);
const doctorChecks = (): DoctorCheck[] => [
  { id: 'system.server', scope: 'system', label: 'CT 서버', range: '이 API 프로세스', affects: ['전체'], run: async () => ({ state: 'ok', detail: `응답함 · 포트 ${port} · 호스트 ${hosts.join(', ')}` }) },
  { id: 'system.db', scope: 'system', label: 'CT DB(PostgreSQL)', range: '시작 때 연결 + 지금 select 1', affects: ['Feature Runs', 'GT', '로그(DB 저장)'], settings: 'common',
    fix: 'Settings › Common의 DB 주소 확인, 개발은 pnpm db:up, 바꾼 뒤 서버 재시작',
    run: async () => { const s = await dbStatus(); return { state: s.connected ? 'ok' : s.configured ? 'fail' : 'unset', detail: s.message }; } },
  { id: 'system.settings', scope: 'system', label: '설정 읽기', range: `.local/settings 모든 구역(${Object.keys(SECTIONS).length}개)`, affects: ['전체'], settings: 'common', fix: '.local/settings의 current.json·세대 폴더 확인',
    run: async () => {
      const bad: string[] = [];
      await Promise.all(Object.keys(SECTIONS).map(id =>
        readSection(settings, id).catch((error: Error) => bad.push(`${id}: ${error.message}`))));
      const waiting = (await Promise.all(Object.keys(startup).map(settingsStatus))).flat().filter(l => l.startsWith('재시작해야 적용'));
      return bad.length ? { state: 'fail', detail: bad.join(' / ') } : waiting.length ? { state: 'warn', detail: `읽기 정상 · ${waiting.join(' / ')}`, fix: '서버 재시작' } : { state: 'ok', detail: '읽기 정상, 재시작 대기 없음' };
    } },
  { id: 'system.git', scope: 'system', label: 'Git', range: 'git 실행 + control-tower 작업 트리', affects: ['Safe-room 공유', 'API Factory 분석'], fix: 'git 설치·PATH 확인',
    run: async () => {
      const [version, branch] = await Promise.all([git('--version'), git('rev-parse', '--abbrev-ref', 'HEAD')]);
      return { state: 'ok', detail: `${version} · 브랜치 ${branch}` };
    } },
  { id: 'system.inbound', scope: 'system', label: '공용 수신 토큰', range: 'Settings › API 저장 여부와 입력별 실제 출처(정책 변경 없음)', affects: ['API Factory 변경 입력', '로그 입력', 'GT PR 신호'], settings: 'api',
    fix: 'Settings › API에서 수신 토큰 저장(비어 있으면 입력마다 예전 설정을 쓰거나 거부)',
    run: async () => { const lines = (await settingsStatus('api')).slice(0, 3); return { state: (await inbound()) ? 'ok' : lines.some(l => l.includes('미설정')) ? 'unset' : 'warn', detail: lines.join(' · ') }; } },
  { id: 'system.logs', scope: 'system', label: '로그 수집', range: '수집원 마지막 상태(30초 주기, 지금 새로 조회하지 않음)', affects: ['Hook Status', 'Project Logs'], settings: 'api', fix: 'Settings › API의 Worker 주소·토큰, Common의 로그 수집 프로젝트',
    run: async () => {
      const s = logSources.status();
      const state = s.some(x => x.state === 'error') ? 'fail' : s.every(x => x.state === 'unconfigured') ? 'unset' : s.some(x => x.state === 'unconfigured') ? 'warn' : 'ok';
      return { state, detail: s.map(x => `${x.id}: ${x.message}`).join(' · ') || '수집원 없음' };
    } },
  { id: 'feature.tc', scope: 'feature', label: 'TC', range: '키 파일 경로(Settings 저장값)', affects: ['TC 시트 읽기·쓰기'], settings: 'tc', fix: 'Settings › TC의 키 파일 경로',
    run: async () => {
      const tc = await readSection(settings, 'tc');
      if (tc.values.useEnv && process.env.TC2J_GOOGLE_KEY) return { state: 'unknown', detail: '환경 변수 TC2J_GOOGLE_KEY 우선 사용: 여기선 미확인' };
      if (tc.secrets.keyJson) return { state: 'ok', detail: '키 JSON 저장됨(Google 접속은 미확인)' };
      const key = tc.values.keyFile as string;
      if (!key) return { state: 'unknown', detail: 'Settings에 키 파일 없음: TC 설정 파일(provider.keyFile·credentialsEnv)을 씀, 여기선 미확인' };
      return await exists(path.resolve(ctRoot, key)) ? { state: 'ok', detail: '키 파일 읽기 가능(Google 접속은 미확인)' } : { state: 'fail', detail: '키 파일을 읽을 수 없음' };
    } },
  { id: 'feature.kt', scope: 'feature', label: 'KT', range: '없음(DB 슬롯 접속은 KT 창에서 확인)', affects: ['KT'], settings: 'kt', fix: '제품별 DB 진단은 REQ-0029 이후',
    run: async () => ({ state: 'unknown', detail: 'DB 슬롯 연결은 Doctor에서 아직 확인하지 않음' }) },
  { id: 'feature.rd', scope: 'feature', label: 'RD', range: '캡처 이력(.local/rd) 읽기', affects: ['RD QA (Code)'], run: async () => ({ state: 'ok', detail: `캡처 ${(await rdCaptures.list()).captures.length}개` }) },
  { id: 'feature.gt', scope: 'feature', label: 'GT', range: 'CT DB, GitHub 토큰 저장 여부, 감시 저장소, 마지막 동기화 결과(GitHub를 새로 부르지 않음)', affects: ['GT'], settings: 'gt', fix: 'Settings › Common의 GitHub 토큰, GT의 저장소, CT DB 연결',
    run: async () => {
      if (!gitTrackerSync) return { state: 'fail', detail: 'CT DB가 연결되지 않아 GT가 꺼져 있음' };
      const { plain } = await readGitTrackerSettings(settings);
      const tokens = (await readGitHubTokens(settings)).length;
      if (!tokens || !plain.repos.length) return { state: 'unset', detail: `GitHub 토큰 ${tokens}개 · 감시 저장소 ${plain.repos.length}개` };
      const s = gitTrackerSync.status();
      return { state: s.lastError ? 'fail' : s.lastRunAt ? 'ok' : 'unknown', detail: `저장소 ${plain.repos.length}개 · ${s.message}${s.lastRunAt ? ` · 마지막 ${s.lastRunAt}` : ''}${s.lastError ? ` · ${s.lastError}` : ''}` };
    } },
  { id: 'feature.api-factory', scope: 'feature', label: 'API Factory', range: '작업 폴더 쓰기, 대상 저장소 수, 변경 입력 토큰 출처', affects: ['API Factory'], settings: 'api-factory', fix: 'Settings › API Factory의 작업 폴더·대상, API의 수신 토큰',
    run: async () => {
      const targets = Object.keys(factoryTargets((await settings.read('api-factory')).value) ?? {}).length;
      const token = (await settingsStatus('api'))[0]!;
      if (!await exists(factoryDir, fsConstants.W_OK)) return { state: 'fail', detail: `작업 폴더에 쓸 수 없음: ${shown(factoryDir)}` };
      return { state: targets ? 'ok' : 'unset', detail: `작업 폴더 ${shown(factoryDir)} · 대상 ${targets}개 · ${token}` };
    } },
  { id: 'feature.safe-room', scope: 'feature', label: 'Safe-room', range: 'control-tower Git 작업 트리, 원격 이름(원격 접속은 미확인)', affects: ['Safe-room 공유'], fix: 'control-tower 저장소의 git remote 확인',
    run: async () => { const remotes = (await git('remote')).split('\n').filter(Boolean); return { state: remotes.length ? 'ok' : 'warn', detail: remotes.length ? `원격 ${remotes.join(', ')}` : '원격 없음: 조회·편집만, 공유 불가' }; } },
];

// RD captures (REQ-0085). A worktree has no sibling projects, so they are looked up beside the main checkout.
const rdCaptures = new CaptureStore(path.join(ctRoot, '.local/rd'), async () => {
  const beside = path.dirname(path.dirname(path.resolve(ctRoot, await git('rev-parse', '--git-common-dir').catch(() => '.git'))));
  return (await connectedProjects(beside)).map(name => ({ name, path: path.join(beside, name) }));
});

const app = await buildApp({
  hosts, devOrigins, dist, logs,
  logSources: () => logSources.status(),
  logToken: async () => await inbound() || process.env.CONTROL_TOWER_LOG_TOKEN,
  runs: runStore,
  db: dbStatus,
  features: [
    { key: 'tc', handle: mountTc({ trace: createTrace(ctRoot), configPath: fileURLToPath(new URL('../../data/tc/tc-to-json.config.json', import.meta.url)), origins: devOrigins, key: async () => { const tc = await readSection(settings, 'tc'); return savedKey(tc.values, tc.secrets); } }), runKind: tcRuns },
    { key: 'safe-room', handle: mountSafeRoom({ root: ctRoot, origins: devOrigins }), runKind: safeRoomRuns },
    { key: 'api-factory', handle: mountApiFactory({ queue: factory, origins: devOrigins, ingestToken: async () => await inbound() || process.env.CONTROL_TOWER_FACTORY_TOKEN,
      github: { tokens: async () => (await readGitHubTokens(settings)).map(t => t.token) },
      worker: defaultWorker,
      // Where each repository's tests are run (REQ-0054): the address is a plain value, the database URL a secret.
      environments: {
        read: async repository => {
          const { value, secrets } = await settings.read('factory-env');
          const saved = (value as Record<string, string | { apiUrl?: string; testApis?: string[] }> | undefined)?.[repository];
          const env = typeof saved === 'string' ? { apiUrl: saved } : saved;
          return { apiUrl: env?.apiUrl || undefined, testApis: env?.testApis ?? [], dbUrl: secrets[repository] };
        },
        save: async (repository, apiUrl, dbUrl, testApis) => {
          await settings.update('factory-env', ({ value, secrets }) => {
            const saved = (value as Record<string, string | { apiUrl?: string; testApis?: string[] }> | undefined)?.[repository];
            const old = typeof saved === 'string' ? { apiUrl: saved } : saved;
            // A new server address keeps neither the database nor the permission of the old one.
            const moved = !!old?.apiUrl && old.apiUrl !== apiUrl;
            const next = { ...secrets };
            if (dbUrl !== undefined) { if (dbUrl) next[repository] = dbUrl; else delete next[repository]; }
            else if (moved) delete next[repository];
            return { value: { ...(value as object | undefined), [repository]: { apiUrl, testApis: testApis ?? (moved ? [] : old?.testApis ?? []) } }, secrets: next };
          });
        },
      } }), runKind: factoryRuns },
    { key: 'key-tagger', handle: handleKeyTagger, runKind: keyTaggerRuns },
  ],
  projects: () => pending ??= collectAll(root, logProjects).finally(() => { pending = null; }),
  routes: [(scope, { sameOrigin }) => uiSettingsRoutes(scope, { settings, sameOrigin }), (scope, { sameOrigin }) => settingsSectionRoutes(scope, { settings, sameOrigin, status: settingsStatus,
      actions: { 'api-factory': { 'import-targets': { label: '예전 targets.json 가져오기(대상이 비어 있을 때만)', run: () => importFactoryTargets(settings, factoryDir, false) } } } }),
    (scope, { sameOrigin }) => gitTrackerRoutes(scope, { settings, store: gitTrackerStore, sync: gitTrackerSync, runs: runStore, sameOrigin, inboundToken: inbound }),
    (scope, { sameOrigin }) => workbenchRoutes(scope, { settings, sameOrigin, root: path.join(ctRoot, ".local/blue-print/repos"), dataRoot: path.join(ctRoot, "data/blue-print") }),
    (scope, { sameOrigin }) => securityCheckerRoutes(scope, { settings, sameOrigin, reviewRoot: path.join(ctRoot, '.local/security-checker/reviews'),
      ownCheckout: ctRoot,
      localRoots: async () => {
        const projects = path.basename(root) === 'worktrees' ? path.resolve(root, '../projects') : root;
        return [ctRoot, ...(await connectedProjects(projects)).map(name => path.join(projects, name))];
      } }),
    (scope, { sameOrigin }) => githubTokenRoutes(scope, { settings, sameOrigin, onChange: () => void gitTrackerSync?.start() }),
    (scope, { sameOrigin }) => rdRoutes(scope, { store: rdCaptures, sameOrigin }),
    scope => doctorRoutes(scope, { checks: doctorChecks })],
});
// Time to receive a whole request, body included. 15 minutes so large Key-tagger CSV uploads finish (REQ-0019, was 15 s).
app.server.requestTimeout = 15 * 60_000;
app.addHook('onClose', async () => { await factory.stop(); await logSources.stop(); await gitTrackerSync?.stop(); handleKeyTagger.close(); await database?.close(); route?.close(); });

export const server = app.server;
/** Stops the API (dev script, tests). */
export const close = () => app.close();
await app.listen({ port, host: process.env.CONTROL_TOWER_LISTEN_HOST || '127.0.0.1' });
console.log(`Control Tower http://127.0.0.1:${port}${database ? ' · PostgreSQL' : ''}`);
logSources.start();
void gitTrackerSync?.start().catch(error => console.error('PR 감시 시작 실패', error));
void factory.recover().catch(error => console.error('api-factory 복구 실패', error));
