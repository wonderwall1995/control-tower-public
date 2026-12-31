// Doctor (REQ-0028): runs read-only checks on request and reports each one; a check that throws or hangs is a failure, not a crash.
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { DoctorItem, DoctorReport } from '@control-tower/shared/doctor.ts';

export type DoctorResult = Pick<DoctorItem, 'state' | 'detail'> & { fix?: string };
export type DoctorCheck = Omit<DoctorItem, 'state' | 'detail' | 'fix' | 'checkedAt'> & { fix?: string; run: () => Promise<DoctorResult> };

const TIMEOUT_MS = 5000;

export async function runDoctor(checks: DoctorCheck[], timeoutMs = TIMEOUT_MS,
  onItem?: (item: DoctorItem, index: number) => void): Promise<DoctorReport> {
  const items = await Promise.all(checks.map(async ({ run, fix: hint, ...meta }, index): Promise<DoctorItem> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<DoctorResult>(resolve => { timer = setTimeout(() => resolve({ state: 'fail', detail: `${timeoutMs / 1000}초 안에 답이 없음` }), timeoutMs); });
    let result: DoctorResult;
    try { result = await Promise.race([run(), late]); }
    catch (error) { result = { state: 'fail', detail: (error as Error).message || '확인 중 오류' }; }
    finally { clearTimeout(timer); }
    const fix = result.fix ?? (result.state === 'ok' ? undefined : hint);
    const item = { ...meta, state: result.state, detail: result.detail, ...(fix ? { fix } : {}), checkedAt: new Date().toISOString() };
    onItem?.(item, index);
    return item;
  }));
  return { checkedAt: new Date().toISOString(), items };
}

export async function doctorRoutes(app: FastifyInstance, o: { checks: () => DoctorCheck[] }) {
  app.get('/api/doctor', { schema: { tags: ['doctor'], summary: 'Doctor: CT 자체·기능별 상태를 지금 확인(읽기 전용, 비밀값 없음)' } }, (request, reply) => {
    const checks = o.checks();
    if (request.headers.accept !== 'application/x-ndjson') return runDoctor(checks);
    const stream = new PassThrough();
    const write = (value: object) => {
      if (!stream.destroyed) stream.write(JSON.stringify(value) + '\n');
    };
    reply.raw.once('close', () => stream.destroy());
    reply.header('Cache-Control', 'no-store').type('application/x-ndjson');
    write({ total: checks.length });
    void runDoctor(checks, TIMEOUT_MS, (item, index) => write({ item, index }))
      .then(({ checkedAt }) => {
        write({ checkedAt });
        stream.end();
      }, error => stream.destroy(error));
    return reply.send(stream);
  });
}
