import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, validateDocument } from '@wonderwall1995/control-tower-rd/core';
import type { CaptureMeta } from '@control-tower/shared/rd.ts';
import { baseStyle, element, record } from '../../../rd/test/qa-helpers.ts';
import { compareCaptures, pairing, reproductionPage, type Capture } from './qaCompare.ts';

const capture = (color: string, kind: CaptureMeta['kind'] = 'web', pixel = 0): Capture => ({
    meta: { id: '', project: 'p', screen: 's', kind, capturedAt: '', collectedAt: '', branch: null, commit: null, image: true },
    record: record('s', [element(0, { testId: 'buy', box: { x: 0, y: 0, w: 10, h: 10 }, style: { ...baseStyle, backgroundColor: color } })], { width: 10, height: 10 }),
    pixels: { width: 10, height: 10, data: new Uint8Array(400).map((_, index) => index % 4 === 3 ? 255 : 255 - pixel) },
});
void test('Golden comparison reads properties, then pixels the record cannot explain; a drawn frame is never compared by pixel', () => {
    assert.deepEqual(compareCaptures(capture('rgb(1, 2, 3)'), capture('rgb(1, 2, 3)')).changes, []);
    assert.equal(compareCaptures(capture('rgb(0, 0, 255)'), capture('rgb(255, 0, 0)')).changes[0]?.property, 'backgroundColor');
    assert.equal(compareCaptures(capture(''), capture('', 'app', 200)).changes[0]?.type, 'pixel');
    assert.deepEqual(compareCaptures(capture('', 'design'), capture('', 'web', 200)).changes, []);
});
void test('A reproduction is a valid Design page with both frames and the differing nodes', () => {
    const golden = capture('rgb(0, 0, 255)'), selected = capture('rgb(255, 0, 0)');
    const { page, frameId, problems } = reproductionPage(golden.record, selected.record, compareCaptures(golden, selected));
    validateDocument({ ...createDocument(), pages: [page] });
    assert.deepEqual(page.frames.map(frame => frame.name), ['선택 · s', 'Golden · s']);
    assert.ok(problems.length > 0 && problems.every(id => page.nodes.find(node => node.id === id)?.frameId === frameId));
});

const meta = (id: string, branch: string | null, at: string, kind: CaptureMeta['kind'] = 'web'): CaptureMeta => ({ id, project: 'p', screen: 's', kind, capturedAt: at, collectedAt: at, branch, commit: null, image: true });
void test('Golden side: by age between branches, the spec by default when the screen has one, and both can be turned around', () => {
    const main = meta('m', 'main', '1'), pr = meta('p', 'feat/x', '2'), spec = meta('d', null, '0', 'design');
    const branches = [pr, main];
    const ids = (result: ReturnType<typeof pairing>) => [result.mode, result.golden?.id ?? null, result.target.id];
    assert.deepEqual(ids(pairing(branches, pr)), ['branch', 'm', 'p']);
    assert.deepEqual(ids(pairing(branches, main)), ['branch', 'm', 'p']);
    assert.deepEqual(ids(pairing(branches, pr, { choice: { branch: 'new', spec: 'spec' } })), ['branch', 'p', 'm']);
    assert.deepEqual(ids(pairing([main], main)), ['branch', null, 'm']);
    const demo = meta('q', 'demo/y', '3');
    assert.deepEqual(ids(pairing([demo, pr, main], demo)), ['branch', 'm', 'q']);
    assert.deepEqual(ids(pairing([pr, main, spec], pr)), ['spec', 'd', 'p']);
    assert.deepEqual(ids(pairing([pr, main, spec], spec)), ['spec', 'd', 'p']);
    assert.deepEqual(ids(pairing([pr, main, spec], main, { choice: { branch: 'old', spec: 'built' } })), ['spec', 'm', 'd']);
    assert.deepEqual(ids(pairing([pr, main, spec], pr, { mode: 'branch' })), ['branch', 'm', 'p']);
    assert.deepEqual(ids(pairing(branches, pr, { mode: 'spec' })), ['spec', null, 'p']);
    const older = meta('e', null, '-1', 'design');
    assert.equal(pairing([pr, spec, older], pr, { marked: 'e' }).golden?.id, 'e');
});
void test('Elements the spec does not list are weak differences, whichever side is golden', () => {
    const extra = capture('rgb(1, 2, 3)');
    extra.record.elements.push(element(1, { testId: 'nav', path: 'body>nav:1', box: { x: 0, y: 20, w: 5, h: 5 } }));
    for (const [golden, target] of [[capture('', 'design'), extra], [extra, capture('', 'design')]] as const) {
        const result = compareCaptures(golden, target);
        assert.deepEqual(result.changes.map(change => [change.severity, change.note]), [['minor', '명세에 없는 요소']]);
        assert.equal(result.summary.changes, 0);
    }
});
