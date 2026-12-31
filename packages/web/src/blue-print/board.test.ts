import { test } from 'node:test';
import assert from 'node:assert/strict';
import { added, coverage, emptyBoard, gaps, guessArea, layerOf, locate, merge, type Part } from './board.ts';

const before = ['function check(mail) {', '  return mail.includes("@");', '}', '', 'function save(mail) {', '  db.put(mail);', '}'].join('\n');
const after = ['import db from "db";', '', 'function check(mail) {', '  return mail.includes("@") && mail.length < 99;', '}', '',
  'function save(mail) {', '  db.put(mail);', '}'].join('\n');
const part = (id: string, start: number, end: number, code: string, tcs: string[] = []): Part => ({
  id, path: 'a.ts', start, end, label: id, note: '', code, area: '기타', scopes: ['가입'],
  behaviors: [{ id: id + 'b', text: '동작', spec: '', tcs }], added: { commit: 'old', at: '2026-01-01' },
});
const check = part('check', 1, 3, before.split('\n').slice(0, 3).join('\n'), ['TC-1']);
const save = part('save', 5, 7, before.split('\n').slice(4).join('\n'), ['TC-2']);

test('a piece follows its code: shifted lines stay the same, edited code is marked', () => {
  assert.deepEqual([locate(save, after).status, locate(save, after).start], ['same', 7]);
  const changed = locate(check, after);
  assert.deepEqual([changed.status, changed.start, changed.end], ['changed', 3, 5]);
  assert.equal(locate(check, 'const other = 1;').status, 'gone');
  assert.equal(locate(check, null).status, 'gone');
});

test('uncovered lines are proposed, split at statement boundaries, braces alone are not', () => {
  assert.deepEqual(gaps(before, [check]), [{ start: 5, end: 6 }]);
  assert.deepEqual(gaps(before, [], [1, 5]), [{ start: 1, end: 2 }, { start: 5, end: 6 }]);
  assert.deepEqual(added(before, after), [{ start: 1, end: 1 }, { start: 4, end: 4 }]);
});

test('merging a layer keeps work apart until accepted and makes changed TC links wait', () => {
  const board = { ...emptyBoard('a/b'), base: 'old', library: [check, save],
    draft: { commit: 'new', parts: [part('import', 1, 1, 'import db from "db";')] } };
  const { changes, fresh } = layerOf(board, 'new', new Map([['a.ts', after]]), new Map([['a.ts', before]]));
  assert.deepEqual(fresh, []);
  const merged = merge(board, changes, 'new', 'now');
  assert.equal(merged.base, 'new');
  assert.equal(merged.library.length, 3);
  const result = coverage(merged.library.filter((p) => p.id !== 'import'));
  assert.deepEqual([result.behaviors, result.covered, result.stale.length], [2, 1, 1]);
});

test('a draft left from an earlier commit is moved, not lost, when a later one is merged', () => {
  const board = { ...emptyBoard('a/b'), base: 'old', library: [save], draft: { commit: 'mid', parts: [check] } };
  const { changes } = layerOf(board, 'new', new Map([['a.ts', after]]), new Map([['a.ts', before]]));
  const merged = merge(board, changes, 'new', 'now');
  assert.deepEqual(merged.library.map((p) => [p.id, p.start]), [['check', 3], ['save', 7]]);
  assert.equal(merged.draft.parts.length, 0);
});

test('areas are guessed from the path', () => {
  assert.deepEqual(['src/pages/Join.tsx', 'apps/api/src/user.ts', 'prisma/schema.prisma', 'lib/x.dart'].map(guessArea), ['UI', 'API', 'DB', '기타']);
});
