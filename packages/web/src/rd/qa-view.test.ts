import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareRecords } from '@wonderwall1995/control-tower-rd';
import { changeBoxes, changeTone, describeChange, groupByIntent, groupByRegion, readQaBundle } from './qaBundle.ts';
import { element, record } from '../../../rd/test/qa-helpers.ts';

void test('QA bundles pair report entries with screenshots under the selected folder', async () => {
    const report = { baseCommit: 'abc', headCommit: 'def', entries: [{ name: 'home', status: 'compared', result: compareRecords(record('home', [element(0)]), record('home', [element(0)])) }, { name: 'new', status: 'no-baseline', message: '기준 화면 없음' }] };
    const files = [
        { path: 'qa-report/report.json', file: JSON.stringify(report) },
        { path: 'qa-report/screens/home.before.png', file: 'B' },
        { path: 'qa-report/screens/home.after.png', file: 'A' },
        { path: 'qa-report/home.diff.png', file: 'D' },
        { path: 'qa-report/evidence/home/c1-after.png', file: 'E' },
        { path: 'qa-report/old/report.json', file: '{}' },
    ];
    const bundle = await readQaBundle(files, text => Promise.resolve(text));
    assert.deepEqual([bundle.baseCommit, bundle.headCommit], ['abc', 'def']);
    assert.deepEqual(bundle.screens.map(s => [s.name, s.entry.status, s.images]), [['home', 'compared', { before: 'B', after: 'A', diff: 'D' }], ['new', 'no-baseline', {}]]);
    await assert.rejects(readQaBundle([{ path: 'x.png', file: '' }], text => Promise.resolve(text)), /report\.json이 없습니다/);
    await assert.rejects(readQaBundle([{ path: 'report.json', file: '{"a":1}' }], text => Promise.resolve(text)), /형식이 아닙니다/);
});

void test('Change boxes follow the chosen screen, and changes are toned, described and grouped', () => {
    const before = [element(0, { testId: 'a', box: { x: 0, y: 0, w: 10, h: 10 } }), element(1, { testId: 'gone', box: { x: 50, y: 50, w: 5, h: 5 } }), element(2, { testId: 'n', kind: 'text', text: '1', box: { x: 0, y: 100, w: 10, h: 10 } })];
    const after = [element(0, { testId: 'a', box: { x: 20, y: 0, w: 10, h: 10 } }), element(1, { testId: 'n', kind: 'text', text: '2', box: { x: 0, y: 100, w: 10, h: 10 } })];
    const result = compareRecords(record('s', before), record('s', after));
    const moved = result.changes.find(c => c.type === 'moved')!;
    assert.deepEqual(changeBoxes(result, false).map(b => [b.change.type, b.side, b.x]), [['removed', 'before', 50], ['moved', 'after', 20]]);
    assert.deepEqual(changeBoxes(result, false, 'before').find(b => b.change.id === moved.id)!.x, 0);
    assert.equal(changeBoxes(result, true).length, 3); // 숫자만 바뀐 텍스트(약한 차이) 포함
    assert.deepEqual(result.changes.map(changeTone), ['removed', 'layout', 'content']);
    assert.equal(describeChange(moved), '이동 · 0,0 → 20,0');
    assert.deepEqual(groupByRegion(result.changes).map(([region, list]) => [region, list.length]), [['페이지', 3]]);
});

void test('Intent items are grouped in fix-first order and outside-intent is optional', () => {
    const change = compareRecords(record('s', [element(0)]), record('s', [])).changes[0]!;
    const items = (['intended', 'outside-intent', 'regressed', 'not-applied', 'regressed'] as const).map((category, i) => ({ id: 'i' + (i + 1), category, change }));
    assert.deepEqual(groupByIntent(items, false).map(([category, list]) => [category, list.map(item => item.id)]), [['regressed', ['i3', 'i5']], ['not-applied', ['i4']], ['intended', ['i1']]]);
    assert.equal(groupByIntent(items, true).at(-1)![0], 'outside-intent');
});
