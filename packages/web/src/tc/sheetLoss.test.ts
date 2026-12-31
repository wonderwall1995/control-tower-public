import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lostCells } from './sheetLoss.js';

test('다른 칸으로 옮긴 값은 잃지 않고, 그냥 비운 값만 센다', () => {
  const change = (before: Record<string, string>, id = 'T1') => ({ id, changes: Object.entries(before).map(([field, value]) => ({ field, before: value })) });
  const preview = (fields: Record<string, string>, before: Record<string, string>) => ({ rows: [{ id: 'T1', fields }], change: [change(before)] });
  assert.equal(lostCells(preview({ data: '', ctx: 'username' }, { data: 'username', ctx: '' })), 0);
  assert.equal(lostCells(preview({ data: '', ctx: 'other' }, { data: 'username', ctx: '' })), 1);
  assert.equal(lostCells(preview({ data: '', ctx: 'username' }, { data: 'username' })), 1);
});
