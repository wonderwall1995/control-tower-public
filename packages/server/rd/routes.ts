import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CAPTURE_ID, PROJECT, type CaptureStore } from './captures.ts';

const project = { type: 'string', pattern: PROJECT.source } as const;
const params = { type: 'object', required: ['project', 'id'], properties: { project, id: { type: 'string', pattern: CAPTURE_ID.source } } } as const;
type At = { Params: { project: string; id: string } };

export async function rdRoutes(app: FastifyInstance, o: { store: CaptureStore; sameOrigin: (request: FastifyRequest) => boolean }): Promise<void> {
  app.addHook('onRequest', async (request, reply) => {
    // Captures show product screens: other sites open in this browser must not embed them.
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    if (request.method !== 'GET' && !o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청입니다.' });
  });
  const tags = ['rd'];
  app.get('/api/rd/captures', { schema: { tags, summary: '화면 캡처 이력과 Golden' } }, () => o.store.list());
  app.post<{ Params: { project: string } }>('/api/rd/captures/:project/collect', { schema: { tags, summary: '연결 프로젝트의 qa-captures/를 이 PC의 .local/rd로 복사', params: { type: 'object', required: ['project'], properties: { project } } } },
    request => o.store.collect(request.params.project));
  app.post<{ Params: { project: string }; Body: { record: object; image: string } }>('/api/rd/captures/:project/design', { bodyLimit: 20 * 1024 * 1024, schema: { tags, summary: 'Design 프레임을 이력에 추가',
    params: { type: 'object', required: ['project'], properties: { project } },
    body: { type: 'object', additionalProperties: false, required: ['record', 'image'], properties: { record: { type: 'object', additionalProperties: true }, image: { type: 'string' } } } } },
    async request => ({ added: await o.store.addDesign(request.params.project, request.body.record, Buffer.from(request.body.image, 'base64')) }));
  app.get<At>('/api/rd/captures/:project/:id/record', { schema: { tags, summary: '캡처의 화면 구조 기록', params } }, async (request, reply) => reply.type('application/json').send(await o.store.record(request.params.project, request.params.id)));
  app.get<At>('/api/rd/captures/:project/:id/image', { schema: { tags, summary: '캡처 스크린샷', params } }, async (request, reply) => reply.type('image/png').send(await o.store.image(request.params.project, request.params.id)));
  app.put<At & { Body: { golden: boolean } }>('/api/rd/captures/:project/:id/golden', { schema: { tags, summary: '이 화면의 Golden 지정·해제', params,
    body: { type: 'object', additionalProperties: false, required: ['golden'], properties: { golden: { type: 'boolean' } } } } },
    async (request, reply) => { await o.store.setGolden(request.params.project, request.params.id, request.body.golden); return reply.code(204).send(); });
  app.delete<At>('/api/rd/captures/:project/:id', { schema: { tags, summary: '캡처 지우기(Golden 제외)', params } }, async (request, reply) => { await o.store.remove(request.params.project, request.params.id); return reply.code(204).send(); });
}
