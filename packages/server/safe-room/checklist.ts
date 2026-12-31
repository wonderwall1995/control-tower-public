import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Draft, Preview, Row } from '../../shared/safe-room/checklist.ts';
import type { TraceReport } from '../../shared/safe-room/trace.ts';
import { referencedConflicts } from './context.ts';
import { reasonsOf, relationLabel, type ReasonLink } from '../../shared/safe-room/reasons.ts';

export type Evidence = { scope: string; id: string; fields: Record<string,string>; results: string[] };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
// Keep source text inert even when the downloaded Markdown is rendered.
const literal = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[\\\x60*_[\]#|~!]/g, '\\$&')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function generate(path: string, report: TraceReport, evidence: Evidence[], relations: ReasonLink[], conflicts: ReturnType<typeof referencedConflicts>): Row[] {
  const rows: Row[] = [];
  const keys = new Set<string>();
  const note = (file: string, line?: number, hash?: string) => '/safe-room?' + new URLSearchParams({
    note: file, ...(line && hash ? { line: String(line), hash } : {}),
  });
  const source = (p?: { line: number; raw: string }) => p
    ? note(path) + '&line=' + p.line + '&block=' + digest(p.raw) : note(path);
  function add(key: string, lines: string[], links: Row['links']) {
    const refs = links.map(l => '[' + l.label + '](' + l.url + ')').join(' · ');
    const base = key;
    for (let n = 2; keys.has(key); n++) key = base + ':' + n;
    keys.add(key);
    rows.push({ key, text: [...lines, refs].filter(Boolean).join('\n'), links });
  }
  add('source', ['대상 · ' + literal(path), '계획과 기존 실행 기록을 분리합니다. 현재 버전의 합격 여부는 판정하지 않습니다. 추정은 수기 메모에 표시하세요.',
    ...report.warnings.map(w => '- 검토 필요 · ' + literal(w))], [{ label: '대상 문서', url: note(path) }]);
  for (const conflict of conflicts) {
    add('conflict:' + conflict.why, ['### 정책 충돌', '- [ ] ' + literal(conflict.why) + ' · 적용 정책 확인 필요'],
      [...new Set(conflict.items.map(item => item.path))].map(file => ({ label: '결정 원문', url: note(file) })));
  }
  for (const rel of relations) {
    const reverse = rel.to.path === path;
    const [here, there] = reverse ? [rel.to, rel.from] : [rel.from, rel.to];
    if (here.path !== path) continue;
    const kind = rel.relation?.kind;
    const review = kind === 'conflicts' || kind === 'supersedes' || rel.cycle || here.state !== 'ok' || there.state !== 'ok';
    add('relation:' + rel.anchor, [
      '### ' + (review ? '정책 검토' : '변경 근거') + ' · ' + relationLabel(rel, reverse),
      '- ' + literal(rel.reason), '- ' + literal(here.quote) + ' → ' + literal(there.quote),
      ...(review ? ['- [ ] 어느 정책과 버전을 적용할지 확인하세요.'] : []),
    ], [{ label: '관련 원문', url: note(there.path, there.line, there.hash) }]);
  }
  const impacts = report.impacts.filter(i => i.path === path);
  impacts.sort((a, b) => a.line - b.line || a.scope.localeCompare(b.scope, 'en') || a.id.localeCompare(b.id, 'en'));
  for (const i of impacts) {
    const tc = i.available && evidence.find(c => c.scope === i.scope && c.id === i.id);
    const links = [{ label: '원문', url: source(i.current) }];
    const lines = ['### ' + (i.reasons.length ? '재검토' : '회귀 계획') + ' · ' + literal(i.label + ' / ' + i.id),
      '- 연결 근거 · ' + literal(i.raw)];
    if (i.reasons.length) lines.push('- [ ] ' + i.reasons.join(' · ') + ' — 검증 관계를 다시 확인하세요.');
    if (i.current && i.current.raw !== i.raw) lines.push('- 현재 같은 위치 · ' + literal(i.current.raw));
    if (tc) {
      if (i.reasons.length) lines.push('- 기존 검증 계획을 그대로 적용할 수 있는지 확인하세요.');
      links.push({ label: 'TC', url: '/tc?' + new URLSearchParams({ scope: i.scope, case: i.id }) });
      for (const key of ['사전 조건','동작','테스트데이터','기대 결과']) {
        const value = tc.fields[key]?.trim();
        if (value) lines.push('- 계획 · ' + key + ' · ' + literal(value));
        else if (key !== '테스트데이터') lines.push('- [ ] ' + key + ' 근거가 무엇인가요?');
      }
      if (!i.reasons.length) lines.push('- [ ] 검토 후 재현하고 새 실행 근거를 기록하세요.');
      lines.push('- 기존 실행 기록 · ' + (tc.results.map(literal).join(' / ') || '기록 없음'));
    } else lines.push('- [ ] TC가 삭제·이동·폐기되었거나 읽을 수 없습니다. 대체 TC가 있나요?');
    add('tc:' + JSON.stringify([i.scope, i.id, i.line]), lines, links);
  }
  for (const gap of report.gaps) {
    add('gap:' + gap.line, ['### 검증 공백 · ' + gap.line + '행', '- ' + literal(gap.raw),
      '- [ ] 이 조건을 검증하는 유효한 TC가 있나요?'], [{ label: '원문', url: source(gap) }]);
  }
  if (rows.length === 1) add('empty', ['- [ ] 추적 가능한 항목이 없습니다. 요구 구절과 TC를 지정하세요.'], []);
  return rows;
}

// Each revision is immutable. An exclusive link publishes a fully written file or loses the race.
export async function checklist(dir: string, path: string, report: TraceReport, evidence: Evidence[],
  files: { path: string; text: string }[], body: Record<string, unknown>): Promise<Preview> {
  const folder = join(dir, 'checklist-' + digest(path));
  const stat = await lstat(folder).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (stat && !stat.isDirectory()) throw Error('invalid folder');
  const versionsOnDisk = stat ? await readdir(folder) : [];
  const revision = versionsOnDisk.reduce((n, f) =>
    /^[1-9]\d*\.json$/.test(f) ? Math.max(n, Number.parseInt(f, 10)) : n, 0);
  const file = (n: number) => join(folder, n + '.json');
  async function read(n: number): Promise<Draft> {
    if (!Number.isSafeInteger(n) || n < 1 || n > revision || !(await lstat(file(n))).isFile()) throw Error('invalid revision');
    const { data, checksum } = JSON.parse(await readFile(file(n), 'utf8'));
    if (checksum !== digest(JSON.stringify([path, n, data]))) throw Error('damaged revision');
    return data;
  }
  const saved = revision ? await read(revision) : undefined;
  const restore = body.restore;
  if (restore !== undefined && typeof restore !== 'number') throw Error('invalid restore');
  const next = restore !== undefined ? await read(restore) : {
    rows: generate(path, report, evidence, reasonsOf(files, digest),
      referencedConflicts(path, report.passages.map(p => p.raw).join('\n'), files)), memo: saved?.memo ?? '',
  };
  const versions = report.impacts.map(i => [i.uid, i.scope, i.id, i.version,
    report.cases.find(c => c.scope === i.scope && c.id === i.id)?.version]);
  const token = digest(JSON.stringify([path, report.hash, versions, revision, saved, restore, next]));
  if (body.action === 'preview') return { revision, saved, next, token, restore };
  if (body.token !== token || typeof body.memo !== 'string' || body.memo.length > 50000) throw Error('stale draft');
  if (restore === undefined) next.memo = body.memo;
  if (JSON.stringify(next) === JSON.stringify(saved)) return { revision, saved, next, token };
  await mkdir(folder, { recursive: true });
  const tmp = join(folder, randomUUID() + '.tmp');
  const checksum = digest(JSON.stringify([path, revision + 1, next]));
  await writeFile(tmp, JSON.stringify({ data: next, checksum }), { flag: 'wx', mode: 0o600 });
  try { await link(tmp, file(revision + 1)); } finally { await unlink(tmp); }
  return { revision: revision + 1, saved: next, next, token: '' };
}
