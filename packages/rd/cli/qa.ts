import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { attachPixelResult, classifyAgainstIntent, lintScreen, markNewFindings, renderLintMarkdown, compareRecords, comparePixels, createImage, cropImage, findIntentFrame, intentRecord, parseScreenRecord, recordToDocument, renderIntentMarkdown, renderMarkdownReport, renderMarkdownSummary, type CompareResult, type EvidenceLinks, type ReportEntry, type RgbaImage, type ScreenRecord } from '../compare/index.ts';
import { encodePng, readPng } from '../compare/png.ts';
import { rustyCapture as appCapture } from '../capture-app/appium.ts';
import { parseDocument, type DesignDocument } from '../core/index.ts';
import { listWorktrees, markCaptured, prepareWorktree, readQaConfig, removeWorktree, repoRoot, resolveCommit, runCapture, QA_CONFIG_FILE } from './qaLocal.ts';

const run = promisify(execFile);
const MAX_RECORD_BYTES = 50 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{7,64}$/;

export const QA_HELP = `control-tower-rd qa <명령>
  save    --captures <폴더> [--store .rusty/baselines] [--commit <해시>]
          이번 캡처를 현재 커밋의 기준 화면으로 저장합니다(main에서 실행).
  compare --captures <폴더> [--store .rusty/baselines] [--base-branch main] [--out qa-report] [--fail-on-change] [--no-pixels] [--intent <기획.rusty.json>]
          merge-base 커밋의 기준 화면과 비교해 report.json·report.md를 씁니다.
          양쪽에 스크린샷(.png)이 있으면 픽셀 차이도 요소에 붙이고 <이름>.diff.png를 씁니다.
  run     save/compare와 같은 인자. 현재 브랜치가 기준 브랜치면 save, 아니면 compare.
          --lint: PR 화면의 디자인 점검(잘림·가림·넘침·색·정렬·간격·글자 크기)과 기준 화면에 없던 발견을 함께 씁니다.
          --intent: 화면 이름과 같은 이름의 프레임(크기 접미사 무시)을 기획 화면으로 삼아 변경을 의도함·잘못됨·여전히 다름·미반영·기획 밖으로 분류합니다.
  diff    <이전.json> <PR.json> [--json] [--no-pixels] [--diff-image <경로.png>] [--intent <기획.rusty.json>]
          화면 구조 기록 두 개를 바로 비교합니다. 같은 이름의 .png가 옆에 있으면 픽셀도 비교합니다.
  lint    <기록.json> [--intent <기획.rusty.json>] [--json]
          화면 하나의 디자인 점검. 기획 문서를 주면 그 색 토큰 밖의 색도 봅니다. 결함(warn)이 있으면 종료 1.
  doc     <기록.json> [--out <폴더>]
          화면 구조 기록을 Rusty-Design 문서(<이름>.rusty.json)로 바꾸고 변환 보고서(<이름>.conversion.json·md)를 씁니다.
  app     <page.xml> <화면.png> --name <이름> [--out <폴더>] [--mask <식별자,식별자>] [--mask-area <x,y,w,h;…>]
          Appium으로 저장한 page source와 스크린샷을 화면 기록으로 바꿉니다(Dart·Java·Python 테스트용).
          --out이 없으면 RUSTY_QA_CAPTURES, 그다음 qa-captures.
  capture [--out qa-captures]
          ${QA_CONFIG_FILE}의 캡처 명령으로 현재 작업 트리를 찍습니다.
  baseline --at <커밋> [--force] [--rebuild] [--remove-after]
          과거 커밋을 로컬 작업 폴더(git worktree)에 꺼내 빌드하고, 현재 캡처 명령으로 찍어 그 커밋의 기준 화면으로 저장합니다.
  worktree list | remove <커밋>|--all [--purge] | restore <커밋> [--rebuild]
          작업 폴더 목록·삭제·복원. 삭제해도 커밋은 남으므로 restore로 다시 만들고 빌드할 수 있습니다.
종료 코드: 0 정상, 1 차이 있음(--fail-on-change), 2 오류`;

interface Io {
    cwd: string;
    log: (message: string) => void;
    error: (message: string) => void;
}

interface Parsed {
    positional: string[];
    flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set(['--captures', '--store', '--base-branch', '--out', '--commit', '--diff-image', '--at', '--intent', '--name', '--mask', '--mask-area']);
const BOOLEAN_FLAGS = new Set(['--fail-on-change', '--json', '--no-pixels', '--force', '--rebuild', '--remove-after', '--all', '--purge', '--lint']);
const MAX_EVIDENCE = 40;

function parse(args: string[]): Parsed {
    const positional: string[] = [];
    const flags = new Map<string, string | true>();
    for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (VALUE_FLAGS.has(arg)) {
            const value = args[++index];
            if (value === undefined || value.startsWith('--'))
                throw new Error(arg + ' 값이 없습니다.');
            flags.set(arg, value);
        }
        else if (BOOLEAN_FLAGS.has(arg))
            flags.set(arg, true);
        else if (arg.startsWith('--'))
            throw new Error('알 수 없는 인자: ' + arg);
        else
            positional.push(arg);
    }
    return { positional, flags };
}

function text(parsed: Parsed, flag: string, fallback?: string): string {
    const value = parsed.flags.get(flag);
    if (typeof value === 'string')
        return value;
    if (fallback === undefined)
        throw new Error(flag + '가 필요합니다.');
    return fallback;
}

async function git(cwd: string, args: string[]): Promise<string> {
    const { stdout } = await run('git', args, { cwd, windowsHide: true });
    return stdout.trim();
}

async function readRecord(path: string): Promise<ScreenRecord> {
    const info = await stat(path);
    if (info.size > MAX_RECORD_BYTES)
        throw new Error('화면 구조 기록이 너무 큽니다: ' + path);
    return parseScreenRecord(JSON.parse(await readFile(path, 'utf8')));
}

/** 폴더의 화면 구조 기록을 이름별로 읽는다. 하위 폴더는 보지 않는다. */
async function readCaptures(dir: string): Promise<Map<string, { record: ScreenRecord; path: string }>> {
    const result = new Map<string, { record: ScreenRecord; path: string }>();
    let names: string[];
    try {
        names = await readdir(dir);
    }
    catch {
        return result;
    }
    for (const name of names.filter(n => n.endsWith('.json')).sort()) {
        const path = join(dir, name);
        const record = await readRecord(path);
        if (record.name + '.json' !== name)
            throw new Error('파일 이름과 캡처 이름이 다릅니다: ' + name);
        result.set(record.name, { record, path });
    }
    return result;
}

async function exists(path: string): Promise<boolean> {
    return stat(path).then(info => info.isFile(), () => false);
}

/** 기록 옆의 스크린샷 두 장이 모두 있으면 픽셀 비교를 붙이고 차이 이미지를 쓴다. 없으면 그대로 돌려준다. */
async function withPixels(result: CompareResult, records: { before: ScreenRecord; after: ScreenRecord }, pngs: { before: string; after: string }, diffPath: string | null, io: Io): Promise<CompareResult> {
    if (!result.comparable || !(await exists(pngs.before)) || !(await exists(pngs.after)))
        return result;
    try {
        const before = await readPng(pngs.before);
        const after = await readPng(pngs.after);
        const width = Math.max(before.width, after.width);
        const height = Math.max(before.height, after.height);
        const image = diffPath ? createImage(width, height) : undefined;
        const pixels = comparePixels(before, after, { ...records, pairs: result.pairs }, {}, image);
        if (image && diffPath && pixels.comparable && pixels.diffPixels > 0)
            await writeFile(diffPath, encodePng(image));
        return attachPixelResult(result, pixels, records);
    }
    catch (error) {
        io.error('픽셀 비교 실패(' + result.name + '): ' + (error instanceof Error ? error.message : String(error)));
        return { ...result, pixels: { comparable: false, diffPixels: 0, ratio: 0, unownedArea: 0, issues: ['스크린샷을 읽지 못해 픽셀 비교를 하지 않았습니다.'] } };
    }
}

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

async function readIntent(parsed: Parsed, io: Io): Promise<DesignDocument | null> {
    const path = parsed.flags.get('--intent');
    if (typeof path !== 'string')
        return null;
    const file = resolve(io.cwd, path);
    const info = await stat(file);
    if (info.size > MAX_DOCUMENT_BYTES)
        throw new Error('기획 문서가 너무 큽니다: ' + file);
    return parseDocument(await readFile(file, 'utf8'));
}

/** 화면 이름과 같은 프레임이 있으면 3자 비교. 없으면 null과 안내 */
function intentFor(doc: DesignDocument | null, result: CompareResult, records: { before: ScreenRecord; after: ScreenRecord }, io: Io): ReportEntry['intent'] | null {
    if (!doc || !result.comparable)
        return null;
    const found = findIntentFrame(doc, records.after.name);
    if (!found) {
        io.error('기획 화면 없음: ' + records.after.name + '와 같은 이름의 프레임이 없습니다.');
        return null;
    }
    const intent = intentRecord(doc, found.pageId, found.frame, records.after.name, records.after.environment.viewport);
    const { drift, ...rest } = classifyAgainstIntent(result, records.before, records.after, intent, found.frame.name);
    void drift;
    return rest;
}

function lintOptions(doc: DesignDocument | null) {
    return doc ? { palette: doc.tokens.colors.map(token => token.value) } : {};
}

async function lint(parsed: Parsed, io: Io): Promise<number> {
    const [input, ...extra] = parsed.positional;
    if (!input || extra.length > 0)
        throw new Error('lint에는 기록 파일 하나가 필요합니다.');
    const record = await readRecord(resolve(io.cwd, input));
    const findings = lintScreen(record, lintOptions(await readIntent(parsed, io)));
    io.log(parsed.flags.has('--json') ? JSON.stringify(findings, null, 1) : renderLintMarkdown(findings, '디자인 점검: ' + record.name));
    return findings.some(finding => finding.severity === 'warn') ? 1 : 0;
}

async function loadPng(path: string): Promise<RgbaImage | null> {
    return (await exists(path)) ? readPng(path).catch(() => null) : null;
}

/** '변경' 항목마다 이전·PR 스크린샷에서 해당 요소 부분을 잘라 evidence/<화면>/<ID>-before|after.png로 쓴다. */
async function writeEvidence(result: CompareResult, records: { before: ScreenRecord; after: ScreenRecord }, pngs: { before: string; after: string }, out: string, name: string, io: Io): Promise<EvidenceLinks | null> {
    const targets = result.changes.filter(change => change.severity === 'change').slice(0, MAX_EVIDENCE);
    if (targets.length === 0)
        return null;
    const images = { before: await loadPng(pngs.before), after: await loadPng(pngs.after) };
    if (!images.before && !images.after)
        return null;
    const dir = join(out, 'evidence', name);
    await mkdir(dir, { recursive: true });
    const links: EvidenceLinks = {};
    for (const change of targets) {
        const entry: { before?: string; after?: string } = {};
        for (const side of ['before', 'after'] as const) {
            const index = change[side];
            const image = images[side];
            const element = index === null ? undefined : result.elements[side][index];
            if (!image || !element)
                continue;
            const crop = cropImage(image, element.box, records[side].environment.devicePixelRatio);
            if (!crop)
                continue;
            const file = change.id + '-' + side + '.png';
            await writeFile(join(dir, file), encodePng(crop));
            entry[side] = 'evidence/' + name + '/' + file;
        }
        if (entry.before || entry.after)
            links[change.id] = entry;
    }
    if (result.changes.filter(change => change.severity === 'change').length > MAX_EVIDENCE)
        io.error('증거 조각은 화면당 ' + MAX_EVIDENCE + '건까지만 씁니다(' + name + ').');
    return links;
}

async function doc(parsed: Parsed, io: Io): Promise<number> {
    const [input, ...extra] = parsed.positional;
    if (!input || extra.length > 0)
        throw new Error('doc에는 기록 파일 하나가 필요합니다.');
    const source = resolve(io.cwd, input);
    const record = await readRecord(source);
    const out = resolve(io.cwd, text(parsed, '--out', dirname(source)));
    await mkdir(out, { recursive: true });
    const conversion = recordToDocument(record);
    const base = join(out, record.name);
    await writeFile(base + '.rusty.json', JSON.stringify(conversion.document, null, 2) + '\n', 'utf8');
    await writeFile(base + '.conversion.json', JSON.stringify({ name: record.name, summary: conversion.summary, losses: conversion.losses, trace: conversion.trace }, null, 1) + '\n', 'utf8');
    const counts = Object.entries(conversion.summary.losses).sort((a, b) => b[1] - a[1]);
    const lines = ['# 변환 보고서: ' + record.name, '', '- 요소 ' + conversion.summary.elements + ' → 노드 ' + conversion.summary.nodes + ' (변환하지 않은 요소 ' + conversion.summary.skipped + ')', '- 문서: ' + record.name + '.rusty.json (노드 메모의 #은 요소 index)', '', '| 손실 | 건수 |', '| --- | --- |', ...counts.map(([code, count]) => '| ' + code + ' | ' + count + ' |'), ''];
    const fidelity = join(dirname(source), 'fidelity', record.name + '.fidelity.json');
    if (await exists(fidelity)) {
        const result = JSON.parse(await readFile(fidelity, 'utf8')) as { match: number; suspects: { element: number; label: string; fidelity: number }[] };
        lines.push('## 충실도', '', '- 다시 그린 화면 일치율 ' + Math.round(result.match * 10000) / 100 + '%', '- 버그 후보(일치도 낮은데 손실 기록 없음) ' + result.suspects.length + '건', ...result.suspects.slice(0, 20).map(s => '  - #' + s.element + ' ' + s.label + ' 일치도 ' + s.fidelity), '');
    }
    await writeFile(base + '.conversion.md', lines.join('\n'), 'utf8');
    io.log('변환: 요소 ' + conversion.summary.elements + ' → 노드 ' + conversion.summary.nodes + ', 손실 ' + conversion.losses.length + '건 → ' + base + '.rusty.json');
    return 0;
}

async function app(parsed: Parsed, io: Io): Promise<number> {
    const [xml, png, ...extra] = parsed.positional;
    if (!xml || !png || extra.length > 0)
        throw new Error('app에는 page source(.xml)와 스크린샷(.png)이 필요합니다.');
    const areas = text(parsed, '--mask-area', '').split(';').filter(Boolean).map(area => {
        const [x, y, w, h, ...rest] = area.split(',').map(Number);
        if (rest.length > 0 || ![x, y, w, h].every(Number.isFinite))
            throw new Error('--mask-area는 x,y,w,h 형식입니다: ' + area);
        return { x: x!, y: y!, w: w!, h: h! };
    });
    const out = parsed.flags.get('--out');
    const result = await appCapture(
        { getPageSource: () => readFile(resolve(io.cwd, xml), 'utf8'), takeScreenshot: async () => (await readFile(resolve(io.cwd, png))).toString('base64') },
        { name: text(parsed, '--name'), outDir: resolve(io.cwd, typeof out === 'string' ? out : process.env.RUSTY_QA_CAPTURES ?? 'qa-captures'), mask: [...text(parsed, '--mask', '').split(',').filter(Boolean), ...areas] },
    );
    io.log('화면 기록: 요소 ' + result.record.elements.length + '개 → ' + result.recordPath);
    return 0;
}

async function capture(parsed: Parsed, io: Io): Promise<number> {
    const root = await repoRoot(io.cwd);
    const config = await readQaConfig(root);
    const out = resolve(io.cwd, text(parsed, '--out', 'qa-captures'));
    const head = await git(root, ['rev-parse', 'HEAD']).catch(() => '');
    const count = await runCapture(root, config, root, out, head, io);
    io.log('캡처 완료: ' + count + '개 → ' + out);
    return 0;
}

async function baseline(parsed: Parsed, io: Io): Promise<number> {
    const root = await repoRoot(io.cwd);
    const config = await readQaConfig(root);
    const commit = await resolveCommit(root, text(parsed, '--at'));
    const store = resolve(root, config.store);
    if (!parsed.flags.has('--force') && await stat(join(store, commit)).then(info => info.isDirectory(), () => false))
        throw new Error('이미 기준 화면이 있습니다: ' + commit.slice(0, 12) + '. 다시 만들려면 --force를 줍니다.');
    const { dir } = await prepareWorktree(root, config, commit, io, { rebuild: parsed.flags.has('--rebuild') });
    const out = join(resolve(root, config.captures), commit.slice(0, 12));
    await runCapture(root, config, dir, out, commit, io);
    await saveCaptures(out, store, commit, io);
    await markCaptured(root, config, commit);
    if (parsed.flags.has('--remove-after'))
        await removeWorktree(root, config, commit, io);
    return 0;
}

async function worktree(parsed: Parsed, io: Io): Promise<number> {
    const [action, ref, ...extra] = parsed.positional;
    const root = await repoRoot(io.cwd);
    const config = await readQaConfig(root);
    if (extra.length > 0)
        throw new Error('인자가 너무 많습니다.');
    if (action === 'list') {
        const entries = await listWorktrees(root, config);
        if (entries.length === 0)
            io.log('관리 중인 작업 폴더가 없습니다.');
        for (const e of entries)
            io.log([e.commit.slice(0, 12), e.present ? (e.builtAt ? '빌드됨' : '빌드 전') : '삭제됨(복원 가능)', e.baseline ? '기준 화면 있음' : '기준 화면 없음', e.subject].join('\t'));
        return 0;
    }
    if (action === 'remove') {
        const commits = parsed.flags.has('--all') ? (await listWorktrees(root, config)).map(e => e.commit) : [await resolveCommit(root, ref ?? '')];
        if (parsed.flags.has('--all') && ref)
            throw new Error('--all과 커밋을 함께 줄 수 없습니다.');
        for (const commit of commits)
            await removeWorktree(root, config, commit, io, { purge: parsed.flags.has('--purge') });
        return 0;
    }
    if (action === 'restore') {
        const commit = await resolveCommit(root, ref ?? '');
        const { dir } = await prepareWorktree(root, config, commit, io, { rebuild: parsed.flags.has('--rebuild') });
        io.log('작업 폴더 복원: ' + commit.slice(0, 12) + ' → ' + dir);
        return 0;
    }
    throw new Error('worktree 명령은 list·remove·restore 중 하나입니다.');
}

async function save(parsed: Parsed, io: Io): Promise<number> {
    const captures = resolve(io.cwd, text(parsed, '--captures'));
    const store = resolve(io.cwd, text(parsed, '--store', '.rusty/baselines'));
    const commit = text(parsed, '--commit', await git(io.cwd, ['rev-parse', 'HEAD']));
    const dirty = await git(io.cwd, ['status', '--porcelain', '--untracked-files=no']).catch(() => '');
    if (dirty)
        io.error('경고: 커밋되지 않은 변경이 있습니다. 기준 화면이 커밋 ' + commit.slice(0, 12) + '의 실제 화면과 다를 수 있습니다.');
    return saveCaptures(captures, store, commit, io);
}

async function saveCaptures(captures: string, store: string, commit: string, io: Io): Promise<number> {
    if (!COMMIT.test(commit))
        throw new Error('커밋 해시가 올바르지 않습니다: ' + commit);
    const records = await readCaptures(captures);
    if (records.size === 0)
        throw new Error('캡처가 없습니다: ' + captures);
    const target = join(store, commit);
    await mkdir(target, { recursive: true });
    for (const [name, { path }] of records) {
        await copyFile(path, join(target, name + '.json'));
        await copyFile(join(captures, name + '.png'), join(target, name + '.png')).catch(() => undefined);
    }
    io.log('기준 화면 저장: ' + records.size + '개 → ' + target);
    return 0;
}

async function mergeBase(cwd: string, branch: string): Promise<string | null> {
    for (const ref of [branch, 'origin/' + branch]) {
        try {
            return await git(cwd, ['merge-base', 'HEAD', ref]);
        }
        catch {
            // 다음 후보
        }
    }
    return null;
}

async function compare(parsed: Parsed, io: Io): Promise<number> {
    const captures = resolve(io.cwd, text(parsed, '--captures'));
    const store = resolve(io.cwd, text(parsed, '--store', '.rusty/baselines'));
    const out = resolve(io.cwd, text(parsed, '--out', 'qa-report'));
    const branch = text(parsed, '--base-branch', 'main');
    const head = await git(io.cwd, ['rev-parse', 'HEAD']).catch(() => null);
    const base = await mergeBase(io.cwd, branch);
    const current = await readCaptures(captures);
    if (current.size === 0)
        throw new Error('캡처가 없습니다: ' + captures);
    const baseline = base ? await readCaptures(join(store, base)) : new Map<string, { record: ScreenRecord; path: string }>();
    const pixels = !parsed.flags.has('--no-pixels');
    const design = await readIntent(parsed, io);
    await mkdir(out, { recursive: true });
    const entries: ReportEntry[] = [];
    for (const [name, { record }] of current) {
        const previous = baseline.get(name);
        if (!previous) {
            entries.push({ name, status: 'no-baseline', message: base ? '기준 화면 없음: 커밋 ' + base.slice(0, 12) + '에 이 화면 기록이 없습니다.' : '기준 화면 없음: ' + branch + '와의 merge-base를 찾지 못했습니다.' });
            continue;
        }
        const records = { before: previous.record, after: record };
        let result = compareRecords(records.before, records.after);
        const pngs = { before: join(store, base!, name + '.png'), after: join(captures, name + '.png') };
        if (pixels)
            result = await withPixels(result, records, pngs, join(out, name + '.diff.png'), io);
        const evidence = await writeEvidence(result, records, pngs, out, name, io);
        const intent = intentFor(design, result, records, io);
        const lint = parsed.flags.has('--lint') ? markNewFindings(lintScreen(records.after, lintOptions(design)), lintScreen(records.before, lintOptions(design))) : null;
        // QA 모드(편집기)가 리포트 폴더 하나로 열 수 있게 두 스크린샷을 함께 둔다.
        await mkdir(join(out, 'screens'), { recursive: true });
        await copyFile(pngs.before, join(out, 'screens', name + '.before.png')).catch(() => undefined);
        await copyFile(pngs.after, join(out, 'screens', name + '.after.png')).catch(() => undefined);
        entries.push({ name, status: 'compared', result, ...(evidence ? { evidence } : {}), ...(intent ? { intent } : {}), ...(lint ? { lint } : {}) });
    }
    for (const name of baseline.keys()) {
        if (!current.has(name))
            entries.push({ name, status: 'missing-capture', message: '캡처 누락: 기준 화면에는 있지만 이번 실행에서 찍히지 않았습니다.' });
    }
    const meta = { baseCommit: base, headCommit: head };
    await writeFile(join(out, 'report.json'), JSON.stringify({ ...meta, entries }, null, 1) + '\n', 'utf8');
    await writeFile(join(out, 'report.md'), renderMarkdownSummary(entries, meta), 'utf8');
    const changes = entries.reduce((sum, entry) => sum + (entry.result?.summary.changes ?? 0), 0);
    const missing = entries.filter(entry => entry.status === 'missing-capture').length;
    io.log('디자인 회귀 비교: 화면 ' + entries.length + '개, 변경 ' + changes + '건, 캡처 누락 ' + missing + '개 → ' + join(out, 'report.md'));
    return parsed.flags.has('--fail-on-change') && (changes > 0 || missing > 0) ? 1 : 0;
}

async function diff(parsed: Parsed, io: Io): Promise<number> {
    const [left, right] = parsed.positional;
    if (!left || !right || parsed.positional.length !== 2)
        throw new Error('diff에는 기록 파일 두 개가 필요합니다.');
    const leftPath = resolve(io.cwd, left);
    const rightPath = resolve(io.cwd, right);
    const records = { before: await readRecord(leftPath), after: await readRecord(rightPath) };
    let result = compareRecords(records.before, records.after);
    if (!parsed.flags.has('--no-pixels')) {
        const png = (path: string) => path.replace(/\.json$/i, '') + '.png';
        const diffImage = parsed.flags.get('--diff-image');
        result = await withPixels(result, records, { before: png(leftPath), after: png(rightPath) }, typeof diffImage === 'string' ? resolve(io.cwd, diffImage) : null, io);
    }
    const intent = intentFor(await readIntent(parsed, io), result, records, io);
    io.log(parsed.flags.has('--json') ? JSON.stringify(intent ? { ...result, intent } : result, null, 1) : renderMarkdownReport(result) + (intent ? '\n' + renderIntentMarkdown(intent) : ''));
    return parsed.flags.has('--fail-on-change') && result.summary.changes > 0 ? 1 : 0;
}

/** control-tower-rd qa 명령. 종료 코드를 돌려준다. */
export async function runQa(args: string[], io: Io = { cwd: process.cwd(), log: m => console.log(m), error: m => console.error(m) }): Promise<number> {
    const [command, ...rest] = args;
    try {
        if (!command || command === '--help') {
            io.log(QA_HELP);
            return command ? 0 : 2;
        }
        const parsed = parse(rest);
        if (command === 'save')
            return await save(parsed, io);
        if (command === 'compare')
            return await compare(parsed, io);
        if (command === 'diff')
            return await diff(parsed, io);
        if (command === 'lint')
            return await lint(parsed, io);
        if (command === 'doc')
            return await doc(parsed, io);
        if (command === 'app')
            return await app(parsed, io);
        if (command === 'capture')
            return await capture(parsed, io);
        if (command === 'baseline')
            return await baseline(parsed, io);
        if (command === 'worktree')
            return await worktree(parsed, io);
        if (command === 'run') {
            const branch = text(parsed, '--base-branch', 'main');
            const current = await git(io.cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
            return current === branch ? await save(parsed, io) : await compare(parsed, io);
        }
        throw new Error('알 수 없는 qa 명령: ' + command);
    }
    catch (error) {
        io.error(error instanceof Error ? error.message : 'qa 실패');
        return 2;
    }
}
