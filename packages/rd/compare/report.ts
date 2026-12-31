import type { Change, CompareResult } from './compare.ts';
import { renderIntentMarkdown, type IntentResult } from './intent.ts';
import { renderLintMarkdown, type LintFinding } from './lint.ts';

const TYPE_LABEL: Record<Change['type'], string> = {
    added: '추가',
    removed: '삭제',
    moved: '이동',
    resized: '크기',
    style: '스타일',
    text: '텍스트',
    visibility: '가림',
    'uncertain-match': '짝 불확실',
    pixel: '픽셀',
};

function cell(value: string | number | null | undefined): string {
    if (value === undefined || value === null)
        return '';
    return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function describe(change: Change): string {
    const parts = [TYPE_LABEL[change.type] + (change.property ? ' ' + change.property : '')];
    if (change.delta !== undefined) {
        if (change.type === 'pixel')
            parts.push(change.delta + 'px²');
        else
            parts.push(change.type === 'style' && change.property !== 'opacity' ? 'ΔE ' + change.delta : 'Δ ' + change.delta);
    }
    if (change.confidence !== undefined)
        parts.push('신뢰도 ' + change.confidence);
    if (change.note)
        parts.push(change.note);
    return parts.join(' · ');
}

/** 변경 ID → 증거 조각 상대 경로(리포트 Markdown 기준) */
export type EvidenceLinks = Record<string, { before?: string; after?: string }>;

function link(text: string, path: string): string {
    return '[' + text + '](' + encodeURI(path).replace(/\(/g, '%28').replace(/\)/g, '%29') + ')';
}

/** 같은 요소의 차이는 이어서 쓰고 요소 이름은 첫 행에만 쓴다. */
function table(changes: Change[], evidence: EvidenceLinks): string[] {
    const rows: string[] = ['| ID | 요소 | 차이 | 이전 화면 | PR 화면 | 규칙 · 근거 |', '| --- | --- | --- | --- | --- | --- |'];
    let previous = '';
    for (const c of changes) {
        const files = evidence[c.id];
        const proof = [c.rule ?? '', files?.before ? link('이전', files.before) : '', files?.after ? link('PR', files.after) : ''].filter(Boolean).join(' · ');
        const key = c.before + ':' + c.after;
        rows.push('| ' + c.id + ' | ' + (key === previous ? '〃' : cell(c.label)) + ' | ' + cell(describe(c)) + ' | ' + cell(c.from) + ' | ' + cell(c.to) + ' | ' + cell(proof) + ' |');
        previous = key;
    }
    return rows;
}

/** 영역 → 그 영역의 변경. 영역은 처음 나온 순서, 영역 안에서는 같은 요소끼리 붙인다(원래 순서 유지). */
function byRegion(changes: Change[]): Map<string, Change[]> {
    const groups = new Map<string, Change[]>();
    for (const change of changes) {
        const region = change.region ?? '페이지';
        groups.set(region, [...(groups.get(region) ?? []), change]);
    }
    for (const [region, list] of groups) {
        const order = new Map<string, number>();
        list.forEach((c, i) => { const key = c.before + ':' + c.after; if (!order.has(key)) order.set(key, i); });
        groups.set(region, [...list].sort((x, y) => order.get(x.before + ':' + x.after)! - order.get(y.before + ':' + y.after)! || list.indexOf(x) - list.indexOf(y)));
    }
    return groups;
}

function regionSummary(result: CompareResult): string[] {
    const groups = byRegion(result.changes);
    if (groups.size < 2)
        return [];
    const lines = ['| 영역 | 변경 | 약한 차이 | 추가 | 삭제 | 요소 |', '| --- | --- | --- | --- | --- | --- |'];
    for (const [region, list] of groups) {
        const count = (pred: (c: Change) => boolean) => list.filter(pred).length;
        const elements = new Set(list.map(c => c.before + ':' + c.after)).size;
        lines.push('| ' + cell(region) + ' | ' + count(c => c.severity === 'change') + ' | ' + count(c => c.severity === 'minor') + ' | ' + count(c => c.type === 'added') + ' | ' + count(c => c.type === 'removed') + ' | ' + elements + ' |');
    }
    return [...lines, ''];
}

function percent(value: number): string {
    return Math.round(value * 100) + '%';
}

/** 변경에 등장한 짝·짝 없는 요소의 근거 */
function matchEvidence(result: CompareResult): string[] {
    const lines: string[] = [];
    const involvedBefore = new Set(result.changes.map(c => c.before).filter((v): v is number => v !== null));
    for (const pair of result.pairs) {
        if (pair.via !== 'features' || !involvedBefore.has(pair.before))
            continue;
        const r = pair.reason;
        const parts = r.parts ? '텍스트 ' + percent(r.parts.text) + ' · 경로 ' + percent(r.parts.path) + ' · 역할/태그 ' + percent(r.parts.roleTag) + ' · 겹침 ' + percent(r.parts.overlap) + ' · 크기 ' + percent(r.parts.size) : '';
        const runner = r.runnerUp ? '차점 ' + (r.runnerUp.side === 'before' ? '이전' : 'PR') + ' #' + r.runnerUp.index + ' ' + r.runnerUp.score : '차점 없음';
        lines.push('- 이전 #' + pair.before + ' ↔ PR #' + pair.after + ': 특징값 ' + r.score + ' (' + parts + '), ' + runner);
    }
    const unmatched = (side: string, items: CompareResult['unmatched']['removed']) => {
        for (const item of items) {
            const best = item.best ? '가장 가까운 상대 #' + item.best.index + ' ' + item.best.score + (item.best.taken ? '(이미 다른 짝)' : '(문턱 미만)') : '같은 종류의 상대 없음';
            lines.push('- ' + side + ' #' + item.index + ' 짝 없음: ' + best);
        }
    };
    unmatched('이전', result.unmatched.removed);
    unmatched('PR', result.unmatched.added);
    return lines;
}

/** 한 화면의 비교 결과를 Markdown으로. evidence를 주면 변경마다 증거 조각을 연결한다. */
export function renderMarkdownReport(result: CompareResult, evidence: EvidenceLinks = {}): string {
    const lines = ['## ' + result.name, ''];
    lines.push('- 이전 화면: ' + result.before.capturedAt + ' · ' + result.before.url);
    lines.push('- PR 화면: ' + result.after.capturedAt + ' · ' + result.after.url);
    for (const issue of result.environmentIssues)
        lines.push('- ⚠️ 환경: ' + issue);
    if (!result.comparable)
        return lines.join('\n') + '\n';
    const s = result.summary;
    lines.push('- 요약: 변경 ' + s.changes + ' · 약한 차이 ' + s.minor + ' · 추가 ' + s.added + ' · 삭제 ' + s.removed + ' · 짝 ' + s.matched + ' (불확실 ' + s.uncertain + ')');
    const p = result.pixels;
    if (p) {
        for (const issue of p.issues)
            lines.push('- ⚠️ 픽셀: ' + issue);
        if (p.comparable)
            lines.push('- 픽셀: 차이 ' + p.diffPixels + 'px (' + Math.round(p.ratio * 10000) / 100 + '%) · 요소에 붙지 않은 차이 ' + p.unownedArea + 'px²');
    }
    lines.push('');
    const main = result.changes.filter(c => c.severity === 'change');
    const minor = result.changes.filter(c => c.severity === 'minor');
    if (main.length === 0 && minor.length === 0)
        lines.push('차이 없음.');
    lines.push(...regionSummary(result));
    const regions = byRegion(main);
    for (const [region, list] of regions) {
        if (regions.size > 1)
            lines.push('### ' + region, '');
        lines.push(...table(list, evidence), '');
    }
    if (minor.length > 0)
        lines.push('<details><summary>약한 차이 ' + minor.length + '건</summary>', '', ...table([...byRegion(minor).values()].flat(), evidence), '', '</details>', '');
    const proof = matchEvidence(result);
    if (proof.length > 0)
        lines.push('<details><summary>짝 근거 ' + proof.length + '건 (#은 요소 index, report.json의 elements 참조)</summary>', '', ...proof, '', '</details>');
    return lines.join('\n') + '\n';
}

export interface ReportEntry {
    name: string;
    status: 'compared' | 'no-baseline' | 'missing-capture' | 'error';
    result?: CompareResult;
    message?: string;
    /** 변경 ID → 증거 조각 경로(report 폴더 기준) */
    evidence?: EvidenceLinks;
    /** 기획 화면과의 3자 비교(--intent) */
    intent?: Omit<IntentResult, 'drift'>;
    /** PR 화면 디자인 점검(--lint). isNew = 기준 화면에 없던 발견 */
    lint?: LintFinding[];
}

/** 여러 화면의 결과를 하나의 회귀 리포트로 */
export function renderMarkdownSummary(entries: ReportEntry[], meta: { baseCommit: string | null; headCommit: string | null }): string {
    const lines = ['# 디자인 회귀 리포트', ''];
    lines.push('- 기준 화면 커밋(merge-base): ' + (meta.baseCommit ?? '없음'));
    lines.push('- PR 화면 커밋: ' + (meta.headCommit ?? '알 수 없음'), '');
    lines.push('| 화면 | 상태 | 변경 | 약한 차이 |', '| --- | --- | --- | --- |');
    const status: Record<ReportEntry['status'], string> = { compared: '비교함', 'no-baseline': '기준 화면 없음', 'missing-capture': '캡처 누락', error: '오류' };
    for (const entry of entries) {
        const s = entry.result?.summary;
        const label = entry.result && !entry.result.comparable ? '환경 불일치' : status[entry.status];
        lines.push('| ' + cell(entry.name) + ' | ' + label + ' | ' + (s ? s.changes : '') + ' | ' + (s ? s.minor : '') + ' |');
    }
    lines.push('');
    for (const entry of entries) {
        if (entry.result)
            lines.push(renderMarkdownReport(entry.result, entry.evidence));
        if (entry.intent)
            lines.push(renderIntentMarkdown(entry.intent));
        if (entry.lint)
            lines.push(renderLintMarkdown(entry.lint, '디자인 점검 (PR 화면)'));
        else if (entry.message)
            lines.push('## ' + entry.name, '', entry.message, '');
    }
    return lines.join('\n');
}
