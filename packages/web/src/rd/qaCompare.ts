import { attachPixelResult, comparePixels, compareRecords, INTENT_COMPARE_OPTIONS, recordToDocument, type CompareResult, type ScreenRecord } from '@wonderwall1995/control-tower-rd';
import { createPage, WORKSPACE, type DesignPage } from '@wonderwall1995/control-tower-rd/core';
import type { CaptureMeta } from '@control-tower/shared/rd.ts';

export interface Capture { meta: CaptureMeta; record: ScreenRecord; pixels: { width: number; height: number; data: Uint8Array } | null }

/** Golden → selected. A drawn frame knows only some properties and its text renders differently, so it gets the design rules and no pixels. */
export function compareCaptures(golden: Capture, selected: Capture): CompareResult {
    const drawn = golden.meta.kind === 'design' || selected.meta.kind === 'design';
    const result = compareRecords(golden.record, selected.record, drawn ? INTENT_COMPARE_OPTIONS : {});
    if ((golden.meta.kind === 'design') !== (selected.meta.kind === 'design'))
        outsideSpec(result, golden.meta.kind === 'design' ? 'added' : 'removed');
    if (drawn || !result.comparable || !golden.pixels || !selected.pixels)
        return result;
    const records = { before: golden.record, after: selected.record };
    return attachPixelResult(result, comparePixels(golden.pixels, selected.pixels, { ...records, pairs: result.pairs }), records);
}

/** A spec does not list every element of the built screen: what only the screen has is not a problem of either. */
function outsideSpec(result: CompareResult, type: 'added' | 'removed'): void {
    for (const change of result.changes)
        if (change.type === type) {
            change.severity = 'minor';
            change.note = '명세에 없는 요소';
        }
    result.summary.changes = result.changes.filter(change => change.severity === 'change').length;
    result.summary.minor = result.changes.length - result.summary.changes;
}

export type CompareMode = 'branch' | 'spec';
/** Which side the user wants as golden: by age between branches, by origin between a spec and a branch. */
export interface GoldenChoice { branch: 'old' | 'new'; spec: 'spec' | 'built' }
export const DEFAULT_CHOICE: GoldenChoice = { branch: 'old', spec: 'spec' };

export interface Pairing {
    mode: CompareMode;
    golden: CaptureMeta | null;
    target: CaptureMeta;
    /** The other captures the picked one can be compared with in this mode, newest first. */
    others: CaptureMeta[];
    other: CaptureMeta | null;
}

/**
 * Golden and target for the picked capture. Without a chosen mode, a screen that has a spec (a drawn frame) is compared with it.
 * `screen` holds one screen's captures, newest first; `marked` is the spec saved as golden, when there are several.
 */
export function pairing(screen: CaptureMeta[], picked: CaptureMeta, options: { mode?: CompareMode | null; other?: string | null; choice?: GoldenChoice; marked?: string | undefined } = {}): Pairing {
    const choice = options.choice ?? DEFAULT_CHOICE;
    const specs = screen.filter(item => item.kind === 'design');
    const built = screen.filter(item => item.kind !== 'design');
    const mode: CompareMode = options.mode ?? (specs.length ? 'spec' : 'branch');
    const chosen = (items: CaptureMeta[]) => items.find(item => item.id === options.other);
    if (mode === 'spec') {
        const isSpec = picked.kind === 'design';
        const others = isSpec ? built : specs;
        const other = chosen(others) ?? (isSpec ? undefined : specs.find(item => item.id === options.marked)) ?? others[0] ?? null;
        if (!other)
            return { mode, golden: null, target: picked, others, other };
        const spec = isSpec ? picked : other, real = isSpec ? other : picked;
        return choice.spec === 'spec' ? { mode, golden: spec, target: real, others, other } : { mode, golden: real, target: spec, others, other };
    }
    const start = picked.kind === 'design' ? built[0] ?? picked : picked;
    const others = built.filter(item => item.id !== start.id);
    // 브랜치 작업의 상대는 기본 브랜치가 먼저다. 기본 브랜치를 골랐으면 가장 최근의 다른 브랜치다.
    const base = (item: CaptureMeta) => item.branch === 'main' || item.branch === 'master';
    const other = chosen(others) ?? (base(start) ? undefined : others.find(base)) ?? others.find(item => item.branch !== start.branch) ?? others[0] ?? null;
    if (!other)
        return { mode, golden: null, target: start, others, other };
    const [older, newer] = start.capturedAt <= other.capturedAt ? [start, other] : [other, start];
    return choice.branch === 'old' ? { mode, golden: older, target: newer, others, other } : { mode, golden: newer, target: older, others, other };
}

/** Captures of one screen, newest first, under each screen name in alphabetical order. */
export function byScreen(captures: CaptureMeta[]): [string, CaptureMeta[]][] {
    const groups = new Map<string, CaptureMeta[]>();
    for (const capture of captures)
        groups.set(capture.screen, [...(groups.get(capture.screen) ?? []), capture]);
    return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

const GAP = 80;
/** A Design page with the golden screen and the selected one side by side; `problems` are the nodes that differ in the selected frame. */
export function reproductionPage(golden: ScreenRecord, selected: ScreenRecord, result: CompareResult): { page: DesignPage; frameId: string; problems: string[] } {
    // 문서 모델의 페이지당 객체 상한 500을 두 화면이 나눠 쓴다.
    const left = recordToDocument(golden, { maxNodes: 250 }), right = recordToDocument(selected, { maxNodes: 250 });
    const a = left.document.pages[0]!, b = right.document.pages[0]!;
    const frameA = { ...a.frames[0]!, name: 'Golden · ' + golden.name, x: GAP, y: GAP };
    const frameB = { ...b.frames[0]!, name: '선택 · ' + selected.name, x: Math.min(GAP * 2 + frameA.width, WORKSPACE.width - b.frames[0]!.width), y: GAP };
    const changed = new Set(result.changes.filter(change => change.severity === 'change' && change.after !== null).map(change => change.after));
    // The selected frame comes first: Design opens a page on its first frame.
    return {
        page: { ...createPage(), name: '재현 · ' + golden.name, notes: '캡처에서 다시 그린 근사 화면입니다. 판정은 QA (Code)의 원본 캡처로 합니다.', frames: [frameB, frameA], nodes: [...a.nodes, ...b.nodes] },
        frameId: frameB.id,
        problems: right.trace.filter(item => changed.has(item.element)).map(item => item.nodeId),
    };
}
