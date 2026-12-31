// PR feature API on Fastify (REQ-0024): typed routes with JSON schemas (Swagger /api/docs). Settings live under the central
// /api/settings/git-tracker; data under /api/git-tracker. Browser writes need the same origin; the push signal needs its Bearer token.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LIMIT_RANGE, type GitTrackerSettingsInput } from '@control-tower/shared/git-tracker.ts';
import type { RunStore } from '../db/runs.ts';
import { bearerOk } from '../log-http.ts';
import type { SettingsStore } from '../settings.ts';
import { BoardError, ProjectsBoard } from './board.ts';
import { gitHub, GitHubError, type GitHub } from '../github.ts';
import { checkRepository, repositories, selectedAccount } from './account.ts';
import { readGitHubTokens } from '../github-tokens.ts';
import { listProjects } from './projects.ts';
import { publicSettings, readGitTrackerSettings, saveGitTrackerSettings, SettingsError } from './settings.ts';
import { GitTrackerNotFound, type GitTrackerStore } from './store.ts';
import type { GitTrackerSync } from './sync.ts';
import { compareCommits, pullChanges, recentCommits } from './changes.ts';

export interface GitTrackerRouteOptions {
  settings: SettingsStore;
  /** Null without a database: the archive, comments and memo need PostgreSQL. */
  store: GitTrackerStore | null;
  sync: GitTrackerSync | null;
  runs: RunStore | null;
  sameOrigin: (request: FastifyRequest) => boolean;
  client?: (token: string) => GitHub;
  /** The shared inbound token from the API settings (REQ-0027); while empty, GT's earlier signal token is used. */
  inboundToken?: () => Promise<string | undefined>;
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode, expose: true });
const errorBody = { type: 'object', properties: { error: { type: 'string' } } } as const;
const repoParams = { type: 'object', required: ['owner', 'name', 'number'], properties: {
  owner: { type: 'string', pattern: '^(?![.]{1,2}$)[A-Za-z0-9_.-]{1,100}$' }, name: { type: 'string', pattern: '^(?![.]{1,2}$)[A-Za-z0-9_.-]{1,100}$' }, number: { type: 'integer', minimum: 1 } } } as const;
const secret = { type: 'string', maxLength: 500 } as const;
const text = (max: number) => ({ type: 'string', maxLength: max }) as const;
const settingsBody = { type: 'object', additionalProperties: false, required: ['github', 'limits', 'bts'], properties: {
  github: { type: 'object', additionalProperties: false, required: ['pollMinutes'], properties: { account: text(100), token: secret, webhookToken: secret, pollMinutes: { type: 'integer', minimum: 1, maximum: 1440 } } },
  repos: { type: 'array', maxItems: 100, items: text(201) },
  limits: { type: 'object', additionalProperties: false, required: ['pulls', 'timelinePages', 'list', 'board'],
    properties: Object.fromEntries(Object.entries(LIMIT_RANGE).map(([k, [minimum, maximum]]) => [k, { type: 'integer', minimum, maximum }])) },
  bts: { type: 'object', additionalProperties: false, required: ['kind', 'testrail', 'jira'], properties: {
    kind: { type: ['string', 'null'], enum: ['projects-v2', 'testrail', 'jira', null] },
    projectsV2: { type: 'object', additionalProperties: false, required: ['ownerType', 'owner', 'number', 'repository'], properties: {
      ownerType: { type: 'string', enum: ['user', 'org'] }, owner: text(39), number: { type: ['integer', 'null'], minimum: 1 }, repository: text(201) } },
    testrail: { type: 'object', additionalProperties: false, required: ['url', 'user'], properties: { url: text(300), user: text(200), apiKey: secret } },
    jira: { type: 'object', additionalProperties: false, required: ['url', 'email', 'project'], properties: { url: text(300), email: text(200), project: text(50), apiToken: secret } } } } } } as const;

export async function gitTrackerRoutes(app: FastifyInstance, o: GitTrackerRouteOptions) {
  const client = o.client ?? (token => gitHub(token));
  const store = () => { if (!o.store || !o.sync) throw fail(503, 'PR 보관은 PostgreSQL이 필요합니다(pnpm db:up).'); return { store: o.store, sync: o.sync }; };
  const browserWrite = (request: FastifyRequest) => { if (!o.sameOrigin(request)) throw fail(403, '다른 출처의 요청'); };
  const repoOf = (p: { owner: string; name: string }) => `${p.owner}/${p.name}`;

  // GitHub and settings problems are the user's to fix, so their messages are shown (statusCode < 500 or expose).
  app.addHook('onError', async (_request, _reply, error) => {
    if (error instanceof GitHubError) Object.assign(error, { statusCode: 502, expose: true });
    if (error instanceof BoardError || error instanceof SettingsError) Object.assign(error, { statusCode: 400 });
    if (error instanceof GitTrackerNotFound) Object.assign(error, { statusCode: 404, message: '없는 PR 또는 코멘트입니다.' });
  });

  app.get('/api/settings/git-tracker', { schema: { tags: ['settings'], summary: 'PR 설정(비밀값은 설정 여부만)' } }, async () => {
    const { plain, secrets } = await readGitTrackerSettings(o.settings);
    return publicSettings(plain, secrets);
  });
  app.put('/api/settings/git-tracker', { schema: { tags: ['settings'], summary: 'PR 설정 저장(.local, 비밀값은 빈 문자열로 지움)', body: settingsBody, response: { 403: errorBody, 400: errorBody } } }, async request => {
    browserWrite(request);
    const input = request.body as GitTrackerSettingsInput;
    if (input.github.account && !(await readGitHubTokens(o.settings)).some(t => t.id === input.github.account)) {
      throw new SettingsError('GitHub 계정을 다시 선택하세요.');
    }
    const saved = await saveGitTrackerSettings(o.settings, input);
    await o.sync?.start();
    return saved;
  });

  app.get('/api/git-tracker/status', { schema: { tags: ['git-tracker'], summary: '감시·동기화 상태' } }, async () => o.sync?.status() ?? { running: false, lastRunAt: null, lastError: null, nextRunAt: null, configured: false, message: 'PostgreSQL이 없어 감시하지 않습니다.', errors: [] });
  app.post('/api/git-tracker/sync', { schema: { tags: ['git-tracker'], summary: '열어 본 저장소 동기화' } }, async request => {
    browserWrite(request);
    const { sync } = store();
    await sync.syncAll();
    return sync.status();
  });

  app.post('/api/git-tracker/repositories', { schema: {
    tags: ['git-tracker'], summary: '선택한 GitHub 계정의 저장소 조회',
  } }, async request => {
    browserWrite(request);
    const { account } = await selectedAccount(o.settings);
    return { ...await repositories(client(account.token)), login: account.login, account: account.id };
  });

  const repositoryParams = { type: 'object', required: ['owner', 'name'], properties: {
    owner: repoParams.properties.owner, name: repoParams.properties.name,
  } } as const;
  app.post('/api/git-tracker/repositories/:owner/:name/sync', { schema: {
    tags: ['git-tracker'], summary: '저장소 하나의 최근 PR 동기화',
    params: repositoryParams,
  } }, async request => {
    browserWrite(request);
    const repo = repoOf(request.params as { owner: string; name: string });
    return store().sync.syncRepository(repo);
  });

  app.get('/api/git-tracker/pulls', { schema: { tags: ['git-tracker'], summary: '보관한 PR 목록(최근 변경순)', querystring: { type: 'object', additionalProperties: false, properties: {
    repository: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$' }, state: { type: 'string', enum: ['open', 'closed', 'merged'] } } } } },
  async request => store().store.list(request.query as never, (await readGitTrackerSettings(o.settings)).plain.limits.list));
  app.get('/api/git-tracker/pulls/:owner/:name/:number', { schema: { tags: ['git-tracker'], summary: 'PR 보관 문서: 읽기 전용 항목, 내 코멘트, 메모', params: repoParams } },
    async request => { const p = request.params as { owner: string; name: string; number: number }; return store().store.document(repoOf(p), p.number); });
  const repositoryClient = async (request: FastifyRequest, repo: string) => {
    browserWrite(request);
    const { account } = await selectedAccount(o.settings);
    const github = client(account.token);
    await checkRepository(github, repo);
    return github;
  };
  app.post('/api/git-tracker/pulls/:owner/:name/:number/files', { schema: {
    tags: ['git-tracker'], summary: 'GitHub의 최신 PR 변경 파일', params: repoParams,
  } }, async request => {
    const p = request.params as { owner: string; name: string; number: number };
    const repo = repoOf(p);
    return pullChanges(await repositoryClient(request, repo), repo, p.number);
  });
  app.post('/api/git-tracker/repositories/:owner/:name/commits', { schema: {
    tags: ['git-tracker'], summary: '기본 브랜치의 최근 커밋', params: repositoryParams,
  } }, async request => {
    const repo = repoOf(request.params as { owner: string; name: string });
    return recentCommits(await repositoryClient(request, repo), repo);
  });
  const sha = { type: 'string', pattern: '^[a-f0-9]{40}$' } as const;
  app.post('/api/git-tracker/repositories/:owner/:name/compare', { schema: {
    tags: ['git-tracker'], summary: '두 커밋의 공통 조상부터 대상까지 비교', params: repositoryParams,
    body: { type: 'object', additionalProperties: false, required: ['base', 'head'], properties: { base: sha, head: sha } },
  } }, async request => {
    const repo = repoOf(request.params as { owner: string; name: string });
    const { base, head } = request.body as { base: string; head: string };
    return compareCommits(await repositoryClient(request, repo), repo, base, head);
  });
  app.get('/api/git-tracker/pulls/:owner/:name/:number/versions', { schema: {
    tags: ['git-tracker'], summary: '보관한 PR 설명 또는 활동의 이전 버전', params: repoParams,
    querystring: { type: 'object', additionalProperties: false, properties: { itemId: { type: 'integer', minimum: 1 } } },
  } }, async request => {
    const p = request.params as { owner: string; name: string; number: number };
    return store().store.versions(repoOf(p), p.number, (request.query as { itemId?: number }).itemId);
  });
  app.post('/api/git-tracker/pulls/:owner/:name/:number/sync', { schema: { tags: ['git-tracker'], summary: 'PR 하나 지금 동기화', params: repoParams } }, async request => {
    browserWrite(request);
    const p = request.params as { owner: string; name: string; number: number };
    return store().sync.syncOne(repoOf(p), p.number);
  });
  app.post('/api/git-tracker/pulls/:owner/:name/:number/comments', { schema: { tags: ['git-tracker'], summary: '내 코멘트 추가(anchorAt 시각의 자리)', params: repoParams,
    body: { type: 'object', additionalProperties: false, required: ['body', 'anchorAt'], properties: { body: { type: 'string', minLength: 1, maxLength: 20000 }, anchorAt: { type: 'string', format: 'date-time' } } } } },
  async (request, reply) => {
    browserWrite(request);
    const p = request.params as { owner: string; name: string; number: number }, b = request.body as { body: string; anchorAt: string };
    return reply.code(201).send(await store().store.addComment(repoOf(p), p.number, b.body, b.anchorAt));
  });
  const commentId = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;
  app.patch('/api/git-tracker/comments/:id', { schema: { tags: ['git-tracker'], summary: '내 코멘트 고치기', params: commentId,
    body: { type: 'object', additionalProperties: false, required: ['body'], properties: { body: { type: 'string', minLength: 1, maxLength: 20000 } } } } },
  async request => { browserWrite(request); return store().store.editComment((request.params as { id: string }).id, (request.body as { body: string }).body); });
  app.delete('/api/git-tracker/comments/:id', { schema: { tags: ['git-tracker'], summary: '내 코멘트 지우기', params: commentId } }, async (request, reply) => {
    browserWrite(request);
    await store().store.deleteComment((request.params as { id: string }).id);
    return reply.code(204).send();
  });
  app.put('/api/git-tracker/pulls/:owner/:name/:number/memo', { schema: { tags: ['git-tracker'], summary: 'PR 메모 저장', params: repoParams,
    body: { type: 'object', additionalProperties: false, required: ['body'], properties: { body: { type: 'string', maxLength: 100000 } } } } },
  async request => {
    browserWrite(request);
    const p = request.params as { owner: string; name: string; number: number };
    await store().store.saveMemo(repoOf(p), p.number, (request.body as { body: string }).body);
    return { ok: true };
  });

  // github-app (or Hermes) pushes "this pull request changed"; control-tower then reads it from GitHub.
  app.post('/api/git-tracker/events', { bodyLimit: 16 * 1024, schema: { tags: ['git-tracker'], summary: 'PR 변경 신호 입력(기계 전용, Bearer 웹훅 토큰)',
    body: { type: 'object', required: ['repository', 'number'], properties: { repository: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$' }, number: { type: 'integer', minimum: 1 } } },
    response: { 202: { type: 'object', properties: { accepted: { type: 'boolean' } } }, 401: errorBody, 403: errorBody, 404: errorBody, 503: errorBody } } },
  async (request, reply) => {
    if (request.headers.origin || request.headers['sec-fetch-site']) return reply.code(403).send({ error: '브라우저 쓰기 요청 거부' });
    const { secrets } = await readGitTrackerSettings(o.settings);
    const expected = (await o.inboundToken?.()) || secrets.webhookToken;
    if (!expected) return reply.code(503).send({ error: '수신 토큰 미설정(Settings › API)' });
    if (!bearerOk(request.raw, expected)) return reply.code(401).send({ error: '인증 실패' });
    const b = request.body as { repository: string; number: number };
    const { account } = await selectedAccount(o.settings);
    try { await checkRepository(client(account.token), b.repository); }
    catch (error) {
      if (error instanceof SettingsError || (error instanceof GitHubError && error.status === 404)) {
        return reply.code(404).send({ error: '접근할 수 없는 저장소' });
      }
      throw error;
    }
    const { sync } = store();
    void sync.syncOne(b.repository, b.number).catch(error => console.error('PR 신호 동기화 실패', (error as Error).message));
    return reply.code(202).send({ accepted: true });
  });

  // ── BTS board (GitHub ProjectsV2) ──
  const projectAccount = async () => {
    const { account, plain } = await selectedAccount(o.settings);
    if (plain.bts.kind !== 'projects-v2') throw fail(400, 'Settings → GT에서 GitHub ProjectsV2를 선택하세요.');
    return { account, plain, github: client(account.token) };
  };
  app.post('/api/git-tracker/projects', { schema: { tags: ['bts'], summary: '개인·조직 ProjectsV2 목록' } }, async request => {
    browserWrite(request);
    const { github, account, plain } = await projectAccount();
    const { owner, ownerType, number } = plain.bts.projectsV2;
    return { ...await listProjects(github), account: account.id, legacy: owner && number ? { owner, ownerType, number } : null };
  });
  const boardQuery = { type: 'object', additionalProperties: false, required: ['account', 'ownerType', 'owner', 'number'], properties: {
    account: text(100), ownerType: { type: 'string', enum: ['user', 'org'] },
    owner: { type: 'string', pattern: '^[A-Za-z0-9-]{1,39}$' }, number: { type: 'integer', minimum: 1 },
    repository: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$' },
  } } as const;
  const board = async (request: FastifyRequest) => {
    const { github, plain, account } = await projectAccount();
    const p = request.query as { account: string; ownerType: 'user' | 'org'; owner: string; number: number; repository?: string };
    if (p.account !== account.id) throw fail(409, 'GitHub 계정이 바뀌었습니다. 보드를 다시 여세요.');
    if (p.repository) await checkRepository(github, p.repository);
    return new ProjectsBoard(github, { ownerType: p.ownerType, owner: p.owner, number: p.number, repository: p.repository ?? '', items: plain.limits.board });
  };
  const record = <T>(kind: string, target: string, fn: () => Promise<T>) => o.runs ? o.runs.record('git-tracker', { kind, title: `${kind} ${target}`.trim(), target }, fn) : fn();
  app.get('/api/git-tracker/board', { schema: { tags: ['bts'], summary: 'ProjectsV2 보드(Status 열·항목·라벨)', querystring: boardQuery } }, async request => (await board(request)).read());
  app.post('/api/git-tracker/board/items', { schema: { tags: ['bts'], summary: '보드 항목 만들기(이슈 저장소가 있으면 이슈, 없으면 초안)', querystring: boardQuery,
    body: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string', minLength: 1, maxLength: 256 }, body: text(65536), statusOptionId: text(100) } } } },
  async (request, reply) => {
    browserWrite(request);
    const b = request.body as { title: string; body?: string; statusOptionId?: string };
    const target = await board(request);
    await record('BTS 항목 만들기', b.title, () => target.create({ title: b.title, body: b.body ?? '', ...(b.statusOptionId ? { statusOptionId: b.statusOptionId } : {}) }));
    return reply.code(201).send({ ok: true });
  });
  app.patch('/api/git-tracker/board/items/:itemId', { schema: { tags: ['bts'], summary: '보드 항목 고치기·닫기/열기·라벨·상태 이동', querystring: boardQuery,
    params: { type: 'object', required: ['itemId'], properties: { itemId: { type: 'string', pattern: '^[A-Za-z0-9_=-]{1,100}$' } } },
    body: { type: 'object', additionalProperties: false, properties: { title: { type: 'string', minLength: 1, maxLength: 256 }, body: text(65536), state: { type: 'string', enum: ['open', 'closed'] },
      statusOptionId: text(100), addLabelIds: { type: 'array', maxItems: 50, items: text(100) }, removeLabelIds: { type: 'array', maxItems: 50, items: text(100) } } } } },
  async request => {
    browserWrite(request);
    const target = await board(request);
    const itemId = (request.params as { itemId: string }).itemId;
    await record('BTS 항목 고치기', itemId, () => target.update(itemId, request.body as never));
    return { ok: true };
  });
}
