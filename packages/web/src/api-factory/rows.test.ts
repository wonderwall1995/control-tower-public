import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FactoryIncoming, FactoryMark, QueueItem } from '@control-tower/shared/api-factory/queue.ts';
import { rows, tabs } from './rows.ts';

const pull = (repo: string, number: number, head: string, updatedAt: string, over: Partial<FactoryIncoming> = {}): FactoryIncoming =>
  ({ repo, number, head, updatedAt, title: `t${number}`, author: 'a', base: 'main', depth: 1, ...over });
const item = (over: Partial<QueueItem>): QueueItem => ({ schemaVersion: 1, id: 'i', source: 'manual', deliveryId: 'd', repository: 'o/a', ref: 'refs/pull/1/head', before: 'b', after: 'h1',
  prNumber: 1, status: 'ready', receivedAt: '1', updatedAt: '1', ...over });
const mark = (over: Partial<FactoryMark>): FactoryMark => ({ repository: 'o/a', prNumber: 1, head: 'h1', title: 't', author: 'a', base: 'main', passed: true, restarts: 0, updatedAt: '1', ...over });

test('a single pull request follows its current commit', () => {
  const open = [pull('o/a', 1, 'h1', '2')];
  assert.equal(rows(open, [], {})[0]!.state, 'waiting');
  assert.equal(rows(open, [item({})], {})[0]!.state, 'done');
  assert.equal(rows(open, [item({ status: 'failed', message: 'x' })], {})[0]!.result, '실패: x');
  assert.equal(rows(open, [], { 'o/a#1': mark({}) })[0]!.state, 'pass');
  // A new commit puts a finished or passed one back to waiting.
  assert.equal(rows([pull('o/a', 1, 'h2', '3')], [item({})], { 'o/a#1': mark({}) })[0]!.state, 'waiting');
  assert.equal(rows(open, [item({ status: 'queued', restarts: 1 })], {})[0]!.restarts, 1);
  // A finished run stays after its pull request closes.
  assert.equal(rows([], [item({})], {})[0]!.state, 'done');
});

test('a stack with its branches is one row, done only when the run covers every pull request not passed', () => {
  const open = [pull('o/a', 3, 'h3', '5', { depth: 3, parent: 2 }), pull('o/a', 1, 'h1', '2'), pull('o/a', 2, 'h2', '3', { depth: 2, parent: 1 }),
    pull('o/a', 4, 'h4', '4', { depth: 2, parent: 1 }), pull('o/a', 9, 'h9', '1')];
  const list = rows(open, [], {});
  assert.deepEqual(list.map(r => r.numbers), ['#1 #2 #4 #3', '#9']);
  assert.equal(list[0]!.depth, 3);
  const run = item({ prNumber: undefined, members: [1, 2, 3].map(number => ({ number, head: `h${number}` })) });
  assert.equal(rows(open, [run], {})[0]!.state, 'waiting');
  // Passing the one left out makes the run complete.
  assert.equal(rows(open, [run], { 'o/a#4': mark({ prNumber: 4, head: 'h4' }) })[0]!.state, 'done');
  // Two siblings on a draft, which is not listed, still share a row.
  assert.equal(rows([pull('o/a', 6, 'h6', '1', { depth: 2, parent: 5 }), pull('o/a', 7, 'h7', '1', { depth: 2, parent: 5 })], [], {}).length, 1);
});

test('tabs are ordered by the newest open pull request', () => {
  const list = rows([pull('o/a', 1, 'h', '2'), pull('o/b', 1, 'h', '3')], [item({ repository: 'o/c', updatedAt: '9' })], {});
  assert.deepEqual(tabs(list), ['o/b', 'o/a', 'o/c']);
});

test('a row stays in work while its tests are written, and a failed writing puts it back', () => {
  const open = [pull('o/a', 1, 'h1', '2')];
  const tests = (state: 'writing' | 'done' | 'failed'): QueueItem[] => [item({ tests: { state, message: 'm', updatedAt: '1',
    ...(state === 'done' ? { result: { files: 1, assumed: 2, ran: true, rounds: 0, commit: 'h1', commitConfirmed: false, passed: 3, failed: 0 } } : {}) } })];
  assert.equal(rows(open, tests('writing'), {})[0]!.state, 'running');
  assert.equal(rows(open, tests('done'), {})[0]!.result, 'm · 추정 2');
  assert.equal(rows(open, tests('failed'), {})[0]!.state, 'waiting');
});

test('review 8: a merged run is past history once one of its pull requests closes or changes target', () => {
  const run = item({ prNumber: undefined, members: [1, 2].map(number => ({ number, head: `h${number}`, base: 'main' })) });
  const two = [pull('o/a', 1, 'h1', '2'), pull('o/a', 2, 'h2', '2')];
  assert.deepEqual(rows(two, [run], {}).map(r => [r.state, r.itemIds]), [['done', ['i']], ['done', ['i']]]);
  assert.equal(rows([two[0]!], [run], {})[0]!.state, 'waiting');
  assert.equal(rows([two[0]!, pull('o/a', 2, 'h2', '2', { base: 'release' })], [run], {})[0]!.state, 'waiting');
});

test('review 9: a passed pull request under an active one is shown as still included', () => {
  const stack = [pull('o/a', 1, 'h1', '2'), pull('o/a', 2, 'h2', '3', { depth: 2, parent: 1 })];
  assert.equal(rows(stack, [], { 'o/a#1': mark({}) })[0]!.members[0]!.carried, true);
});

test('recheck 6: a Pass ends when the target branch changes, even with the same head', () => {
  const passed = { 'o/a#1': mark({ base: 'main' }) };
  assert.equal(rows([pull('o/a', 1, 'h1', '2')], [], passed)[0]!.state, 'pass');
  assert.equal(rows([pull('o/a', 1, 'h1', '2', { base: 'release' })], [], passed)[0]!.state, 'waiting');
});
