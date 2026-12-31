import test from 'node:test';
import assert from 'node:assert/strict';
import { areaOf, countAreas, productKind } from '@control-tower/shared/product-areas.ts';
import { noticeCatalog } from '@control-tower/shared/notice-catalog.ts';
import type { AiAnswer, AiRun, Inventory } from '@control-tower/shared/security-checker.ts';
import { gitHub } from '../github.ts';
import { addedLines, combine } from './ai-review.ts';
import { QUESTIONS } from '@control-tower/shared/security-questions.ts';
import { pullScope } from './pull-scope.ts';

test('쌓인 PR은 바로 앞 PR의 마지막 커밋부터 자기 변경으로 본다', async () => {
  let commits: string[] | null = ['one', 'two', 'three'], base: string | undefined = 'fork';
  const pulls = [{ number: 6, head: { sha: 'one' } }, { number: 7, head: { sha: 'two' } }, { number: 8, head: { sha: 'three' } }, { number: 9, head: { sha: 'elsewhere' } }, { number: 1 }];
  const client = gitHub('fixture', async input => {
    const url = new URL(String(input)).pathname;
    if (url.includes('/compare/')) return Response.json({ merge_base_commit: { sha: base } });
    if (url.endsWith('/commits')) return commits ? Response.json(commits.map(sha => ({ sha }))) : new Response(null, { status: 403 });
    return Response.json(pulls);
  });
  const scope = (number: number, head: string) => pullScope(client, '/repos/a/b', number, { base: 'tip', head });
  assert.deepEqual(await scope(8, 'three'), { start: 'two', after: 7, known: true });
  commits = ['one'];
  assert.deepEqual(await scope(6, 'one'), { start: 'fork', after: null, known: true });
  commits = null;
  assert.deepEqual(await scope(8, 'three'), { start: 'fork', after: null, known: false });
  base = undefined; commits = ['alone'];
  assert.deepEqual(await scope(20, 'alone'), { start: 'tip', after: null, known: false });
});

test('변경분에서 추가된 줄만 이번 변경으로 센다', () => {
  const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,3 +1,4 @@ head', ' same', '-old', '+new', '+++ b/fake', ' tail', '@@ -9 +10 @@', '-x', '+y',
    '\\ No newline at end of file', 'diff --git a/gone.ts b/gone.ts', '--- a/gone.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-a', '-b', 'diff --git a/b.ts b/b.ts', '--- /dev/null', '+++ b/b.ts', '@@ -0,0 +1 @@', '+only'].join('\n');
  assert.deepEqual([...addedLines(diff)], ['a.ts:2', 'a.ts:3', 'a.ts:10', 'b.ts:1']);
});

test('조치 필요는 이번 변경과 기존 코드로 나뉜다', () => {
  const run = (added: boolean): AiRun => ({ status: '완료', model: '', seconds: 0, cost: 0, diffRead: 0, calls: [], extra: [], answers: QUESTIONS.map((q, i): AiAnswer => ({
    id: q.id, verdict: i ? '해당 없음' : '조치 필요', final: i ? '해당 없음' : '조치 필요', reason: '', searched: '', next: '', evidence: i ? [] : [{ path: 'a', line: 1, quote: 'x', check: '일치', added }] })) });
  assert.deepEqual(combine([run(false), run(false)])[0], { id: QUESTIONS[0]!.id, verdict: '조치 필요', origin: 'existing' });
  assert.equal(combine([run(false), run(true)])[0]!.origin, 'change');
  assert.equal(combine([run(true), run(true)])[1]!.origin, undefined);
});

test('제품 구성은 첫 번째로 알아본 폴더 이름으로 추정한다', () => {
  assert.deepEqual(['packages/web/src/api/x.ts', 'apps/Server/a.ts', 'src/common/a.ts', 'docs/server/a.md', 'data/web/a.json', 'server.ts', 'constructor/a.ts'].map(areaOf),
    ['web', 'server', 'shared', 'other', 'other', 'other', 'other']);
  assert.deepEqual([['server/a', 'web/a'], ['api/a'], ['client/a'], ['src/a']].map(files => productKind(countAreas(files))), ['서버 + 웹', '서버 전용', '웹 전용', '구분하지 못함']);
});

test('공지 영향은 이번 PR에서 생긴 것과 이전부터 있던 것을 나눈다', () => {
  const inventory = (packages: Record<string, string[]>): Inventory => ({ commit: 'c', complete: true, ecosystems: ['npm'], known: ['npm'], lockfile: 'pnpm-lock.yaml', areas: {}, packages });
  const notice = (name: string) => ({ id: name, cve: null, title: name, date: '2026-01-01', level: 'high', url: '', packages: [{ ecosystem: 'npm', name, range: '< 2.0.0' }] });
  const feed = { name: 'GitHub', updated: '2026-01-01', stale: false, notices: ['old', 'new', 'raised', 'gone'].map(notice) };
  const { entries, counts } = noticeCatalog([feed], { alerts: [], alertStatus: 'unavailable',
    before: inventory({ old: ['1.0.0'], raised: ['2.0.0'], gone: ['1.0.0'] }), inventory: inventory({ old: ['1.0.0'], new: ['1.0.0'], raised: ['1.9.0'] }) });
  assert.deepEqual(entries.map(e => [e.id, e.result.verdict, e.result.added]), [['old', 'affected', false], ['new', 'affected', true], ['raised', 'affected', true], ['gone', 'clear', undefined]]);
  assert.deepEqual(counts, { affected: 3, clear: 1, unrelated: 0, unknown: 0 });
});
