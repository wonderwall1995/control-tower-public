// control-tower HTTP app on Fastify (REQ-0023, DEC-0017). Typed routes (logs, runs, db) carry JSON schemas that validate requests
// and feed the OpenAPI document at /api/docs. Merged features keep their own handlers behind one pass-through route for now.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { eventLevels, featureKeys, features as featureList, runStatuses, type DbStatus, type FeatureKey, type RunStatus } from '@control-tower/shared/runs.ts';
import { logKinds, logLevels, type LogSourceStatus } from '@control-tower/shared/logs.ts';
import { LogInputError, validateLog, type LogStore } from './logs.ts';
import { bearerOk } from './log-http.ts';
import { RunNotFound, type RunStore } from './db/runs.ts';
import { reportedRun, type RunKind } from './run-outcome.ts';

export type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
export interface FeatureMount { key: FeatureKey; handle: Handler; runKind?: RunKind }
/** A feature's typed Fastify routes (REQ-0024 PR first); registered in its own scope before the pass-through. */
export type FeatureRoutes = (app: FastifyInstance, helpers: { sameOrigin: (request: FastifyRequest) => boolean }) => Promise<void>;
export interface AppOptions {
  hosts: string[];
  /** Extra browser origins allowed to write (the Vite dev UI). */
  devOrigins: string[];
  dist: string;
  logs: LogStore;
  logSources: () => LogSourceStatus[];
  logToken: () => string | undefined | Promise<string | undefined>;
  runs: RunStore | null;
  /** Asked on each status request, so it reflects the database now, not at start. */
  db: () => Promise<DbStatus>;
  /** Merged features (tc, safe-room, api-factory, key-tagger): handler for /api/<key>/*, and which of its requests are runs. */
  features: FeatureMount[];
  routes?: FeatureRoutes[];
  projects: () => Promise<unknown>;
}

const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
const CSP = "default-src 'self'; style-src 'self'; img-src 'self' data: blob:; script-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'self' http://127.0.0.1:54330 http://localhost:54330; frame-ancestors 'none'";
const key = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$' } as const;
const errorBody = { type: 'object', properties: { error: { type: 'string' } } } as const;
const record = { type: 'object', additionalProperties: true } as const;
const errors = { 400: errorBody, 401: errorBody, 403: errorBody, 404: errorBody, 503: errorBody } as const;
const runSchema = { type: 'object', properties: {
  id: { type: 'string', format: 'uuid' }, feature: { type: 'string', enum: featureKeys }, kind: { type: 'string' }, title: { type: 'string' },
  status: { type: 'string', enum: runStatuses }, startedAt: { type: 'string' }, finishedAt: { type: ['string', 'null'] },
  summary: record, target: { type: ['string', 'null'] }, detail: record } } as const;
const eventSchema = { type: 'object', properties: { id: { type: 'integer' }, runId: { type: 'string' }, level: { type: 'string', enum: eventLevels },
  message: { type: 'string' }, occurredAt: { type: 'string' }, data: record } } as const;
const runId = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } as const;

export async function buildApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false, coerceTypes: true } } });

  app.addHook('onRequest', async (request, reply) => {
    // Raw headers survive both normal replies and the hijacked feature pass-through.
    reply.raw.setHeader('Cache-Control', 'no-store');
    reply.raw.setHeader('X-Content-Type-Options', 'nosniff');
    // img-src data:/blob: for RD (REQ-0021). Swagger UI replaces this with its own hashed policy on its pages.
    reply.raw.setHeader('Content-Security-Policy', CSP);
    if (!o.hosts.includes(request.headers.host ?? '')) return reply.code(403).send();
  });
  app.setErrorHandler((error: Error & { statusCode?: number; validation?: unknown }, _request, reply) => {
    const status = error instanceof LogInputError ? 400 : error instanceof RunNotFound ? 404 : error.statusCode ?? 500;
    if (status >= 500 && !(error as { expose?: boolean }).expose) console.error('control-tower API 오류', error);
    const shown = status < 500 || (error as { expose?: boolean }).expose; // expose: an outside service's message the user must act on (GitHub)
    return reply.code(status).send({ error: shown ? (error instanceof RunNotFound ? '없는 실행 기록' : error.message) : '서버 오류' });
  });

  await app.register(swagger, { openapi: { info: { title: 'Control Tower API', version: '0.1.0', description: 'control-tower 공통 API(로그·기능 실행 기록·DB 상태). 병합 기능의 기존 API(/api/tc, /api/safe-room, /api/api-factory, /api/key-tagger)는 아직 이 문서에 없다.' } } });
  await app.register(swaggerUi, { routePrefix: '/api/docs', staticCSP: true });

  /** Browser writes must come from this page (or the dev UI); machine clients use the token-guarded log API instead. */
  const sameOrigin = (request: FastifyRequest) => {
    const origin = request.headers.origin;
    return origin !== undefined && (origin === `http://${request.headers.host}` || o.devOrigins.includes(origin));
  };
  /** A cursor's date must be a real instant written the way the API writes it: the pattern alone lets month 13 (a database 500)
   *  and February 30 (silently another day) through (REQ-0023 review). */
  const cursorOk = (before: string | undefined) => {
    if (!before) return;
    const at = before.split('|')[0]!, time = Date.parse(at);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== at) throw Object.assign(new Error('잘못된 페이지 커서'), { statusCode: 400 });
  };
  const runs = () => {
    if (!o.runs) throw Object.assign(new Error('DB가 설정되지 않았거나 연결되지 않았습니다.'), { statusCode: 503 });
    return o.runs;
  };

  // ── Common log ──
  app.get('/api/logs', { schema: { tags: ['logs'], summary: '공통 로그 조회(최신순, 커서 페이지)', querystring: { type: 'object', additionalProperties: false, properties: {
    project: key, source: key, kind: { type: 'string', enum: logKinds }, level: { type: 'string', enum: logLevels }, search: { type: 'string', maxLength: 200 },
    before: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\|[a-f0-9]{64}$' }, limit: { type: 'integer', minimum: 1, maximum: 100 } } } } },
  async request => {
    cursorOk((request.query as { before?: string }).before);
    try { return await o.logs.query(request.query as never); }
    catch { throw new Error('로그 저장소를 읽거나 쓰지 못했습니다.'); }
  });
  app.get('/api/logs/sources', { schema: { tags: ['logs'], summary: '로그 수집원 상태' } }, async () => ({ sources: o.logSources() }));
  app.post('/api/logs', { bodyLimit: 16 * 1024,
    // Fastify also parses text/plain; this machine API takes JSON only and says so before reading the body.
    onRequest: async (request, reply) => {
      if ((request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') return reply.code(415).send({ error: 'application/json 필요' });
    },
    schema: { tags: ['logs'], summary: '로그 입력(기계 전용, Bearer 토큰)', body: { type: 'object', required: ['project', 'source', 'kind', 'level', 'event', 'message', 'occurredAt', 'externalId'],
    properties: { project: key, source: key, event: key, kind: { type: 'string', enum: logKinds }, level: { type: 'string', enum: logLevels }, message: { type: 'string' }, occurredAt: { type: 'string' }, externalId: { type: 'string' }, context: record } },
    response: { 200: { type: 'object', properties: { inserted: { type: 'boolean' }, id: { type: 'string' } } }, 201: { type: 'object', properties: { inserted: { type: 'boolean' }, id: { type: 'string' } } }, 415: errorBody, ...errors } } },
  async (request, reply) => {
    // Browser-originated writes are not part of this machine-to-machine API.
    if (request.headers.origin || request.headers['sec-fetch-site']) return reply.code(403).send({ error: '브라우저 쓰기 요청 거부' });
    const token = await o.logToken();
    if (!token) return reply.code(503).send({ error: '로그 입력 토큰 미설정' });
    if (!bearerOk(request.raw, token)) return reply.code(401).send({ error: '인증 실패' });
    const input = validateLog(request.body);
    let result;
    try { result = await o.logs.append(input); } catch { throw new Error('로그 저장소를 읽거나 쓰지 못했습니다.'); }
    return reply.code(result.inserted ? 201 : 200).send({ inserted: result.inserted, id: result.entry.id });
  });

  // ── Feature runs and events ──
  app.get('/api/db/status', { schema: { tags: ['db'], summary: 'DB 연결 상태(요청 시점)와 로그 저장소 종류' } }, () => o.db());
  app.get('/api/runs', { schema: { tags: ['runs'], summary: '기능 실행 기록 목록(최신순)', querystring: { type: 'object', additionalProperties: false, properties: {
    feature: { type: 'string', enum: featureKeys }, status: { type: 'string', enum: runStatuses },
    before: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' }, limit: { type: 'integer', minimum: 1, maximum: 100 } } },
    response: { 200: { type: 'object', properties: { runs: { type: 'array', items: runSchema }, nextCursor: { type: ['string', 'null'] } } }, ...errors } } },
  async request => {
    const query = request.query as { feature?: FeatureKey; status?: RunStatus; before?: string; limit?: number };
    cursorOk(query.before);
    return runs().list(query);
  });
  app.get('/api/runs/:id', { schema: { tags: ['runs'], summary: '실행 기록 하나', params: runId, response: { 200: runSchema, ...errors } } },
    async request => { const found = await runs().get((request.params as { id: string }).id); if (!found) throw new RunNotFound(); return found; });
  app.get('/api/runs/:id/events', { schema: { tags: ['runs'], summary: '실행의 이벤트(순서대로)', params: runId, response: { 200: { type: 'object', properties: { events: { type: 'array', items: eventSchema } } }, ...errors } } },
    async request => ({ events: await runs().events((request.params as { id: string }).id) }));
  app.post('/api/:feature/runs', { schema: { tags: ['runs'], summary: '실행 시작(화면에서, 같은 출처)', params: { type: 'object', required: ['feature'], properties: { feature: { type: 'string', enum: featureKeys } } },
    body: { type: 'object', additionalProperties: false, required: ['kind', 'title'], properties: { kind: { type: 'string', minLength: 1, maxLength: 100 }, title: { type: 'string', minLength: 1, maxLength: 300 }, target: { type: 'string', maxLength: 500 }, detail: record } },
    response: { 201: runSchema, ...errors } } },
  async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    const feature = (request.params as { feature: FeatureKey }).feature;
    const body = request.body as { target?: string; detail?: Record<string, unknown> };
    // A feature without a schema (CT) has nowhere to keep target/detail: refuse rather than drop them silently.
    if (!featureList.find(f => f.key === feature)!.schema && (body.target !== undefined || body.detail !== undefined)) return reply.code(400).send({ error: `${feature}에는 대상·상세 칸이 없습니다.` });
    return reply.code(201).send(await runs().start(feature, request.body as never));
  });
  app.patch('/api/runs/:id', { schema: { tags: ['runs'], summary: '실행 끝내기(한 번만)', params: runId,
    body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: runStatuses.filter(s => s !== 'running') }, summary: record } },
    response: { 200: runSchema, ...errors } } },
  async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    return runs().finish((request.params as { id: string }).id, request.body as never);
  });
  app.post('/api/runs/:id/events', { schema: { tags: ['runs'], summary: '실행에 이벤트 추가', params: runId,
    body: { type: 'object', additionalProperties: false, required: ['level', 'message'], properties: { level: { type: 'string', enum: eventLevels }, message: { type: 'string', minLength: 1, maxLength: 2000 }, data: record } },
    response: { 201: eventSchema, ...errors } } },
  async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    return reply.code(201).send(await runs().addEvent((request.params as { id: string }).id, request.body as never));
  });

  for (const routes of o.routes ?? []) await app.register(async scope => routes(scope, { sameOrigin }));

  // ── Merged features, /api/projects and the web app ──
  // Encapsulated so these routes leave bodies unread: the feature handlers read the raw request stream themselves.
  await app.register(async scope => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, _payload, done) => done(null));
    scope.route({ method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], url: '/*', schema: { hide: true }, handler: async (request, reply) => {
      reply.hijack();
      const req = request.raw, res = reply.raw;
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const feature = o.features.find(f => url.pathname === `/api/${f.key}` || url.pathname.startsWith(`/api/${f.key}/`));
        if (feature) {
          const kind = o.runs && feature.runKind?.(req.method ?? 'GET', url.pathname.slice(`/api/${feature.key}`.length));
          if (kind) recordRequest(o.runs!, feature.key, kind, url.pathname, req, res);
          if (await feature.handle(req, res, url)) return;
        }
        if (req.method !== 'GET') { res.writeHead(405).end(); return; }
        if (url.pathname === '/api/projects') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(await o.projects())); return;
        }
        if (url.pathname.startsWith('/api/')) { res.writeHead(404).end(); return; }
        const pathname = decodeURIComponent(url.pathname);
        // Page routes such as /tc have no file extension and all load the single web app.
        const file = path.resolve(o.dist, '.' + (path.extname(pathname) ? pathname : '/index.html'));
        if (!file.startsWith(o.dist + path.sep)) { res.writeHead(403).end(); return; }
        const body = await readFile(file);
        res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
        res.end(body);
      } catch { if (!res.headersSent) res.writeHead(404).end('Not found'); else res.end(); }
    } });
  });
  return app;
}

/** Records a feature request as a run without holding it up: the run is written beside the request, and finished from what the
 *  feature reported (reportRun) or else from the response status. Recording problems never reach the request. */
function recordRequest(runs: RunStore, feature: FeatureKey, kind: string, pathname: string, req: IncomingMessage, res: ServerResponse) {
  const started = Date.now();
  const run = runs.start(feature, { kind, title: kind, target: pathname, detail: { method: req.method } })
    .catch(error => { console.error('실행 기록 시작 실패', (error as Error).message); return null; });
  const failed = (what: string) => (error: unknown) => console.error(what, (error as Error).message);
  res.once('close', () => void run.then(async started_ => {
    if (!started_) return;
    const outcome = reportedRun(res);
    if (outcome && 'record' in outcome) { await runs.discard(started_.id).catch(failed('미리보기 실행 삭제 실패')); return; }
    const status = outcome?.status ?? (res.statusCode < 400 && res.writableFinished ? 'succeeded' : 'failed');
    // The event and the finish are independent: a lost event must not leave the run 'running' (REQ-0023 review).
    if (outcome?.message) await runs.addEvent(started_.id, { level: status === 'failed' ? 'error' : 'info', message: outcome.message.slice(0, 2000) }).catch(failed('실행 이벤트 저장 실패'));
    await runs.finish(started_.id, { status, summary: { statusCode: res.statusCode, durationMs: Date.now() - started, ...outcome?.summary } }).catch(failed('실행 기록 종료 실패'));
  }));
}
