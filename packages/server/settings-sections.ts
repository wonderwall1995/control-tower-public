// Central settings sections (REQ-0027, DEC-0022): one description per section drives validation, the API and the Settings page.
// Stored by SettingsStore in .local/settings (plain values and secrets kept apart). A saved value wins over the environment
// variable listed in `env`; the variable is used only while the value is empty.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import pg from 'pg';
import { dbSsh, throughSsh, type DbSsh } from './db/tunnel.ts';
import type { DbConnection, SettingsField, SettingsSectionInput, SettingsSectionView } from '@control-tower/shared/settings.ts';
import type { SectionData, SettingsStore } from './settings.ts';
import { workerOrigin } from './worker-origin.ts';

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const FOLDER_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const REPO = REPO_RE.source, FOLDER = FOLDER_RE.source;
/** Field patterns travel to the page as text; the server checks with these fixed expressions, never one built from text. */
const COLOR_RE = /^#[0-9a-f]{6}$/;
const COLOR = COLOR_RE.source;
const PORT_RE = /^\d{1,5}$/;
const PATTERNS: Record<string, RegExp> = { [PORT_RE.source]: PORT_RE, [COLOR]: COLOR_RE, [REPO]: REPO_RE, [FOLDER]: FOLDER_RE };
const matches = (pattern: string | undefined, value: string) => {
  if (!pattern) return true;
  const re = PATTERNS[pattern];
  if (!re) throw new Error(`등록되지 않은 설정 형식: ${pattern}`);
  return re.test(value);
};

export const SECTIONS: Record<string, SettingsField[]> = {
  common: [
    { key: 'databaseUrl', label: 'Control-tower DB 주소', type: 'secret', restart: true, env: ['CONTROL_TOWER_DATABASE_URL'] },
    // REQ-0065: the SSH tunnel to that database, as KT's Database window takes it.
    { key: 'sshHost', label: 'SSH 호스트', type: 'text', restart: true },
    { key: 'sshPort', label: 'SSH 포트', type: 'text', pattern: PORT_RE.source, restart: true },
    { key: 'sshUser', label: 'SSH 사용자', type: 'text', restart: true },
    { key: 'sshKey', label: 'SSH 키 경로', type: 'text', restart: true },
  ],
  api: [
    { key: 'inboundToken', label: '수신 토큰(API Factory 변경·로그 입력·GT PR 신호 공용, Bearer)', type: 'secret',
      env: ['CONTROL_TOWER_FACTORY_TOKEN', 'CONTROL_TOWER_LOG_TOKEN'], help: '비어 있으면 입구마다 예전 값(환경 변수, GT의 이전 신호 토큰)을 쓴다' },
    { key: 'workerUrl', label: 'GitHub Worker 주소(https://….workers.dev)', type: 'text', restart: true, env: ['CONTROL_TOWER_WORKER_URL'] },
    { key: 'workerToken', label: 'GitHub Worker 토큰', type: 'secret', restart: true, env: ['CONTROL_TOWER_WORKER_TOKEN'] },
  ],
  tc: [
    { key: 'keyJson', label: 'Google 서비스 계정 키(JSON 내용 붙여넣기)', type: 'secret', restart: true },
    { key: 'keyFile', label: 'Google 서비스 계정 키 파일 경로', type: 'text', restart: true,
      help: '키 내용이 있으면 그것을 먼저 씀. 둘 다 비면 TC 설정 파일의 provider.keyFile, 그다음 provider.credentialsEnv 환경 변수' },
    { key: 'useEnv', label: '환경 변수 TC2J_GOOGLE_KEY 우선 사용', type: 'checkbox', restart: true, help: '켜면 환경 변수(키 파일 경로 또는 JSON 내용)가 있을 때 저장값보다 먼저 씀' },
  ],
  // KT column type colours (REQ-0030): empty = the default in web/src/key-tagger/typeColors.ts. Drawn by KT's own form in Settings › KT.
  'kt-types': [['id', 'ID'], ['number', '숫자'], ['text', '글자'], ['date', '날짜·시간'], ['boolean', '참·거짓'], ['json', '구조'], ['email', '이메일'], ['phone', '전화번호'], ['other', '그 밖']]
    .map(([key, label]): SettingsField => ({ key: key!, label: `${label} 색`, type: 'text', pattern: COLOR })),
  'safe-room': [
    { key: 'view', label: '보기 방식(트리·그래프)', type: 'select',
      options: [{ value: 'knowledge', label: '전체' }, { value: 'history', label: '이력' }, { value: 'all', label: '전체 + 숨긴 기록' }] },
    { key: 'tc', label: 'TC 기능 보기', type: 'checkbox', help: 'TC 탭·검증·재생성·TC 추적·검증 표시. 끄면 화면에서만 숨기고 저장한 연결은 그대로 둔다' },
  ],
  'security-checker': [
    { key: 'auditDays', label: '의존성 검사 결과 유효 기간(일)', type: 'number', min: 1, max: 365,
      help: '이 기간이 지난 로컬 의존성 검사 결과는 근거로 쓰지 않는다(코드가 그대로여도 새 취약점은 공개된다). 기본 7일, 다음 점검부터 적용' },
  ],
  'api-factory': [
    { key: 'dir', label: '작업 폴더(control-tower 기준 또는 절대 경로)', type: 'text', placeholder: '.local/api-factory', restart: true },
    { key: 'targets', label: '대상 저장소', type: 'list', max: 12, unique: 'repository', item: [
      { key: 'repository', label: 'GitHub 저장소(owner/name)', type: 'text', pattern: REPO, required: true },
      { key: 'repo', label: '로컬 저장소 경로(control-tower 기준 또는 절대)', type: 'text', required: true },
      { key: 'target', label: '대상 이름(target)', type: 'text', required: true },
      { key: 'profile', label: '관측 프로필 파일(선택)', type: 'text' },
      { key: 'observed', label: '관측 지도 map.json(선택, 한 줄에 하나)', type: 'lines', max: 20 },
    ] },
  ],
};

const DEFAULTS: Record<string, Record<string, unknown>> = {
  api: { workerUrl: '' },
  tc: { keyFile: '', useEnv: false },
  'safe-room': { view: 'knowledge', tc: false },
  'security-checker': { auditDays: 7 },
  'api-factory': { dir: '', targets: [] },
};

export class SectionError extends Error {}
/** The section changed since the page read it (another tab or window saved first). */
export class SectionConflict extends Error {}

const emptyOf = (f: SettingsField): unknown => f.type === 'checkbox' ? false : f.type === 'number' ? 0 : f.type === 'lines' || f.type === 'list' ? [] : '';
const isEmpty = (v: unknown) => v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

function check(f: SettingsField, raw: unknown, where: string): unknown {
  const bad = (why: string) => new SectionError(`${where}${f.label}: ${why}`);
  switch (f.type) {
    case 'secret': throw bad('비밀값은 secrets로 보낸다');
    case 'text': {
      if (typeof raw !== 'string' || raw.length > 1000) throw bad('1000자 이하 문자열');
      const v = raw.trim();
      if (!v) { if (f.required) throw bad('필수'); return v; }
      if (!matches(f.pattern, v)) throw bad(`형식 오류(${v})`);
      return v;
    }
    case 'checkbox':
      if (typeof raw !== 'boolean') throw bad('true 또는 false');
      return raw;
    case 'number':
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < f.min || raw > f.max) throw bad(`${f.min}~${f.max} 정수`);
      return raw;
    case 'select':
      if (!f.options.some(o => o.value === raw)) throw bad('없는 선택지');
      return raw;
    case 'lines': {
      if (!Array.isArray(raw) || raw.some(x => typeof x !== 'string' || x.length > 1000)) throw bad('문자열 목록');
      const lines = [...new Set(raw.map(x => (x as string).trim()).filter(Boolean))];
      if (lines.length > f.max) throw bad(`최대 ${f.max}줄`);
      for (const l of lines) if (!matches(f.pattern, l)) throw bad(`형식 오류(${l})`);
      return lines;
    }
    case 'list': {
      if (!Array.isArray(raw)) throw bad('목록');
      if (raw.length > f.max) throw bad(`최대 ${f.max}개`);
      const rows = raw.map((entry, i) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw bad(`${i + 1}번 항목 형식`);
        return Object.fromEntries(f.item.map(it => [it.key, check(it, (entry as Record<string, unknown>)[it.key] ?? emptyOf(it), `${where}${f.label} ${i + 1}번 `)]));
      });
      if (f.unique) {
        const seen = new Set<unknown>();
        for (const row of rows) { if (seen.has(row[f.unique])) throw bad(`같은 ${String(row[f.unique])}가 두 번 있음`); seen.add(row[f.unique]); }
      }
      return rows;
    }
  }
}

/** Says only that the text is not a key; the text itself never goes into the message. */
function checkServiceKey(text: string) {
  let key: unknown;
  try { key = JSON.parse(text); } catch { /* reported below */ }
  const found = key as { client_email?: unknown; private_key?: unknown } | null | undefined;
  if (typeof found?.client_email !== 'string' || typeof found.private_key !== 'string') throw new SectionError('서비스 계정 JSON 키가 아닙니다(client_email·private_key 필요).');
}

/** Checks the running code would make of a value, done at save time too (REQ-0027 review). `host`: the address this request came in on. */
function checkSection(id: string, values: Record<string, unknown>, host: string | undefined) {
  if (id === 'common' && values.sshPort && (Number(values.sshPort) < 1 || Number(values.sshPort) > 65535)) {
    throw new SectionError('SSH 포트는 1~65535 범위여야 합니다.');
  }
  if (id === 'api' && values.workerUrl) {
    try { workerOrigin(values.workerUrl as string); } catch { throw new SectionError('GitHub Worker 주소: https://<이름>.workers.dev 형식(경로·포트·계정 없이)'); }
  }
}

type Section = { values: Record<string, unknown>; secrets: Record<string, string> };
const withDefaults = (id: string, data: SectionData): Section => ({ values: { ...DEFAULTS[id], ...(data.value as Record<string, unknown> | undefined) }, secrets: data.secrets });
/** Changes whenever the stored section changes; secrets go into a hash only, never out. */
const versionOf = (data: SectionData) => createHash('sha256').update(JSON.stringify([data.value ?? null, data.secrets])).digest('hex').slice(0, 16);

/** A section's plain values (defaults filled in) and its secrets, as stored. */
export async function readSection(store: SettingsStore, id: string): Promise<Section & { version: string }> {
  if (!SECTIONS[id]) throw new SectionError(`없는 설정 구역: ${id}`);
  const data = await store.read(id);
  return { ...withDefaults(id, data), version: versionOf(data) };
}

/** The value to use and where it came from: the saved one, else the first environment variable that is set. */
export function resolve(section: Section, id: string, key: string): { value: unknown; source: string } {
  const saved = section.secrets[key] ?? section.values[key];
  if (!isEmpty(saved)) return { value: saved, source: `Settings 저장값` };
  if (id === 'common' && key === 'databaseUrl' && !process.env.CONTROL_TOWER_DATABASE_URL && process.env.CONTROL_TOWER_COMPOSE_DB_PASSWORD) {
    const url = new URL('postgres://control_tower@db:5432/control_tower');
    url.password = encodeURIComponent(process.env.CONTROL_TOWER_COMPOSE_DB_PASSWORD);
    return { value: url.href, source: 'Compose DB' };
  }
  for (const name of SECTIONS[id]!.find(f => f.key === key)?.env ?? []) if (process.env[name]) return { value: process.env[name], source: `환경 변수 ${name}` };
  return { value: saved, source: '없음' };
}
export const effective = (section: Section, id: string, key: string): unknown => resolve(section, id, key).value;

function databaseAddress(value: string): URL {
  try {
    const url = new URL(value);
    const mode = url.searchParams.get('sslmode');
    const allowed = new Set(['sslmode', 'application_name', 'connect_timeout']);
    if (!/^postgres(?:ql)?:$/.test(url.protocol) || !url.hostname || url.port === '0' ||
        !url.pathname.slice(1) || url.hash || /[\\\s]/.test(value) ||
        [...url.searchParams.keys()].some(key => !allowed.has(key)) ||
        url.searchParams.getAll('sslmode').length > 1 ||
        (mode !== null && !['disable', 'require', 'verify-ca', 'verify-full', 'prefer'].includes(mode))) throw new Error();
    decodeURIComponent(value);
    return url;
  } catch {
    throw new SectionError('DB 주소와 포트, 데이터베이스 이름, 연결 옵션을 확인하세요.');
  }
}

function sameTunnel(a: DbSsh, b: DbSsh): boolean {
  if (!a.host && !b.host) return true;
  return a.host === b.host && (a.port || '22') === (b.port || '22')
    && a.username === b.username && a.pemPath === b.pemPath;
}

const reenter = 'DB 접속 경로나 보안 설정이 바뀌었습니다. DB 주소와 비밀번호를 다시 입력하세요.';

export function keepPassword(next: string, saved?: string): string {
  if (!next) return '';
  const a = databaseAddress(next);
  if (!saved || a.password || !URL.canParse(saved)) return next;
  const b = new URL(saved);
  if (!b.password || a.username !== b.username || a.host !== b.host) return next;
  databaseAddress(saved);
  if ((a.searchParams.get('sslmode') ?? 'disable') !== (b.searchParams.get('sslmode') ?? 'disable')) {
    throw new SectionError(reenter);
  }
  a.password = b.password;
  return a.href;
}

function dbSecret(given: string | undefined, saved: string | undefined, changed: boolean) {
  if (given === '') return '';
  if (changed && saved && URL.canParse(saved) && new URL(saved).password) {
    if (!given || !databaseAddress(given).password) throw new SectionError(reenter);
  }
  return given === undefined ? saved : keepPassword(given, changed ? undefined : saved);
}

/** What the page shows of the stored address: everything but the password. */
function connectionOf(url: string | undefined): DbConnection | null {
  if (!url || !URL.canParse(url)) return null;
  const u = new URL(url);
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || '5432', database: decodeURIComponent(u.pathname.slice(1)), user: decodeURIComponent(u.username),
    ssl: (u.searchParams.get('sslmode') ?? 'disable') !== 'disable', hasPassword: Boolean(u.password) };
}

export function sectionView(id: string, section: Section & { version: string }, extra: { status?: string[]; actions?: { name: string; label: string }[] } = {}): SettingsSectionView {
  const fields = SECTIONS[id]!;
  const envSet = (f: SettingsField) => (f.env ?? []).some(name => Boolean(process.env[name]))
    || (f.key === 'databaseUrl' && Boolean(process.env.CONTROL_TOWER_COMPOSE_DB_PASSWORD));
  return {
    id, fields, version: section.version, status: extra.status ?? [], actions: extra.actions ?? [],
    values: Object.fromEntries(fields.filter(f => f.type !== 'secret').map(f => [f.key, section.values[f.key] ?? emptyOf(f)])),
    secrets: Object.fromEntries(fields.filter(f => f.type === 'secret').map(f => [f.key, { set: Boolean(section.secrets[f.key]), env: envSet(f) }])),
    ...(id === 'common' ? { connection: connectionOf(section.secrets.databaseUrl) } : {}),
    fromEnv: fields.filter(f => f.type !== 'secret' && isEmpty(section.values[f.key]) && envSet(f)).map(f => f.key),
  };
}

/**
 * Validates and replaces a section in one store step. A secret left out keeps its latest stored value; an empty string removes it.
 * With `input.version`, a section changed since the page read it is refused (SectionConflict) instead of being overwritten.
 */
export async function saveSection(store: SettingsStore, id: string, input: SettingsSectionInput, host?: string): Promise<SettingsSectionView> {
  const fields = SECTIONS[id];
  if (!fields) throw new SectionError(`없는 설정 구역: ${id}`);
  const values: Record<string, unknown> = {};
  for (const f of fields) if (f.type !== 'secret') values[f.key] = check(f, input.values?.[f.key] ?? emptyOf(f), '');
  for (const f of fields) {
    const given = input.secrets?.[f.key];
    if (f.type === 'secret' && given !== undefined && (typeof given !== 'string' || given.length > (f.key === 'keyJson' ? 10000 : 2000))) throw new SectionError(`${f.label}: ${f.key === 'keyJson' ? 10000 : 2000}자 이하 문자열`);
    if (f.key === 'keyJson' && given?.trim()) checkServiceKey(given);
  }
  checkSection(id, values, host);
  const saved = await store.update(id, current => {
    if (input.version !== undefined && input.version !== versionOf(current)) throw new SectionConflict('다른 창에서 이 설정이 먼저 바뀌었습니다. 다시 읽은 뒤 고쳐 주세요.');
    const secrets: Record<string, string> = {};
    for (const f of fields) if (f.type === 'secret') {
      const given = input.secrets?.[f.key];
      const next = f.key === 'databaseUrl'
        ? dbSecret(given?.trim(), current.secrets[f.key], !sameTunnel(dbSsh(withDefaults(id, current).values), dbSsh(values)))
        : given === undefined ? current.secrets[f.key] : given.trim();
      if (next) secrets[f.key] = next;
    }
    return { value: values, secrets };
  });
  return sectionView(id, { ...withDefaults(id, saved), version: versionOf(saved) });
}

export type SectionAction = { label: string; run: () => Promise<string> };
export async function settingsSectionRoutes(app: FastifyInstance, o: { settings: SettingsStore; sameOrigin: (request: FastifyRequest) => boolean;
  /** Lines saying what the running server uses now (no secrets). */
  status?: (id: string) => Promise<string[]>;
  /** Buttons a feature adds to its section, e.g. importing an old file again. */
  actions?: Record<string, Record<string, SectionAction>> }) {
  const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', enum: Object.keys(SECTIONS) } } } as const;
  const view = async (id: string, section: Section & { version: string }) => sectionView(id, section, {
    status: await o.status?.(id) ?? [], actions: Object.entries(o.actions?.[id] ?? {}).map(([name, a]) => ({ name, label: a.label })) });
  const refused = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, error: unknown) => {
    if (error instanceof SectionConflict) return reply.code(409).send({ error: error.message });
    if (error instanceof SectionError) return reply.code(400).send({ error: error.message });
    throw error;
  };
  app.get('/api/settings/section/:id', { schema: { tags: ['settings'], summary: '공통 설정 구역(비밀값은 설정 여부만)', params } }, async request => {
    const { id } = request.params as { id: string };
    return view(id, await readSection(o.settings, id));
  });
  app.put('/api/settings/section/:id', { schema: { tags: ['settings'], summary: '공통 설정 구역 저장(.local, 비밀값은 빈 문자열로 지움, version이 다르면 409)', params,
    body: { type: 'object', required: ['values'], properties: { values: { type: 'object' }, secrets: { type: 'object', additionalProperties: { type: 'string' } }, version: { type: 'string' } } } } },
  async (request, reply) => {
    if (!o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    const { id } = request.params as { id: string };
    try { await saveSection(o.settings, id, request.body as SettingsSectionInput, request.headers.host); return await view(id, await readSection(o.settings, id)); }
    catch (error) { return refused(reply, error); }
  });
  app.post('/api/settings/db-test', { schema: { tags: ['settings'], summary: 'Control-tower DB 연결 확인(주소를 빼면 저장값)', body: { type: 'object', additionalProperties: false, properties: { url: { type: 'string', maxLength: 1000 },
    ssh: { type: 'object', additionalProperties: false, required: ['host', 'port', 'username', 'pemPath'], properties: { host: { type: 'string', maxLength: 255 }, port: { type: 'string', maxLength: 5 }, username: { type: 'string', maxLength: 100 }, pemPath: { type: 'string', maxLength: 1000 } } } } } } },
  async (request, reply) => {
    if (!o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    const section = await readSection(o.settings, 'common');
    const body = request.body as { url?: string; ssh?: DbSsh };
    const stored = dbSsh(section.values);
    const ssh = body.ssh ?? stored;
    const typed = body.url?.trim();
    try {
      const changed = !sameTunnel(stored, ssh);
      const saved = section.secrets.databaseUrl;
      if (!typed && (changed || (!saved && ssh.host))) throw new SectionError(reenter);
      const url = typed ? dbSecret(typed, saved, changed)
        : resolve(section, 'common', 'databaseUrl').value as string | undefined;
      if (!url) throw new SectionError('DB 주소를 입력하세요.');
      if (typed || saved) databaseAddress(url);
      const route = await throughSsh(url, ssh);
      try {
        const client = new pg.Client({ connectionString: route.url, ssl: route.ssl, connectionTimeoutMillis: 3000, query_timeout: 3000 });
        await client.connect();
        try { await client.query('select 1'); } finally { await client.end(); }
      } finally { route.close(); }
    } catch (error) {
      if (error instanceof SectionError) return refused(reply, error);
      return reply.code(400).send({ error: 'DB 연결에 실패했습니다. 접속 정보와 SSH 설정을 확인하세요.' });
    }
    return { message: '연결했습니다.' };
  });
  app.post('/api/settings/section/:id/action/:name', { schema: { tags: ['settings'], summary: '설정 구역 작업(예: 예전 파일 다시 가져오기)',
    params: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string', enum: Object.keys(SECTIONS) }, name: { type: 'string', pattern: '^[a-z-]{1,40}$' } } } } },
  async (request, reply) => {
    if (!o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    const { id, name } = request.params as { id: string; name: string };
    const action = o.actions?.[id]?.[name];
    if (!action) return reply.code(404).send({ error: '없는 작업' });
    try { return { message: await action.run(), ...(await view(id, await readSection(o.settings, id))) }; }
    catch (error) { return refused(reply, error); }
  });
}
