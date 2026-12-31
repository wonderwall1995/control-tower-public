import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { doctorRoutes, runDoctor, type DoctorCheck } from './doctor.ts';

const base = { scope: 'system' as const, range: '시험', affects: [], fix: '고치는 법' };

test('Doctor reports every check; a throwing or hanging check is a failure, ok items carry no fix (REQ-0028)', async () => {
  const checks: DoctorCheck[] = [
    { ...base, id: 'ok', label: 'ok', run: async () => ({ state: 'ok', detail: '됨' }) },
    { ...base, id: 'throws', label: 'throws', run: async () => { throw new Error('깨짐'); } },
    { ...base, id: 'hangs', label: 'hangs', run: () => new Promise(() => {}) },
    { ...base, id: 'unset', label: 'unset', run: async () => ({ state: 'unset', detail: '없음' }) },
  ];
  const { items } = await runDoctor(checks, 50);
  const by = Object.fromEntries(items.map(i => [i.id, i]));
  assert.deepEqual(items.map(i => i.id), ['ok', 'throws', 'hangs', 'unset']);
  assert.equal(by.ok!.state, 'ok'); assert.equal(by.ok!.fix, undefined);
  assert.equal(by.throws!.state, 'fail'); assert.equal(by.throws!.detail, '깨짐'); assert.equal(by.throws!.fix, '고치는 법');
  assert.equal(by.hangs!.state, 'fail');
  assert.equal(by.unset!.state, 'unset');
  assert.ok(items.every(i => !('run' in i) && i.checkedAt));
});

test('Doctor sends completed checks before slow ones and preserves the JSON response', async (t) => {
  const app = Fastify();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  t.after(async () => { release(); await app.close(); });
  await doctorRoutes(app, { checks: () => [
    { ...base, id: 'slow', label: 'slow', run: async () => {
      await pending;
      return { state: 'ok', detail: '완료' };
    } },
    { ...base, id: 'fast', label: 'fast', run: async () => ({ state: 'ok', detail: '먼저 완료' }) },
  ] });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await fetch(address + '/api/doctor', {
    headers: { Accept: 'application/x-ndjson' }, signal: AbortSignal.timeout(2000),
  });
  const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let data = '';
  while (data.split('\n').length < 3) data += (await stream.read()).value;
  const [count, first] = data.split('\n').slice(0, 2).map(line => JSON.parse(line));
  assert.equal(count.total, 2);
  assert.equal(first.item.id, 'fast');
  assert.equal(first.index, 1);
  release();
  for (;;) {
    const chunk = await stream.read();
    if (chunk.done) break;
    data += chunk.value;
  }
  const events = data.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events[2].item.id, 'slow');
  assert.ok(events[3].checkedAt);
  const json = await app.inject('/api/doctor');
  assert.deepEqual(json.json().items.map((item: { id: string }) => item.id), ['slow', 'fast']);
});
