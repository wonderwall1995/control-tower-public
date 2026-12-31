import type { Assessment, Check, JobBindings, JobEvidence, LocalEvidence, LocalRecord, Requirement } from '@control-tower/shared/security-checker.ts';
import type { GitHub } from '../github.ts';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

type GitHubChecks = {
  total_count: number;
  check_runs: {
    id: number; name: string; head_sha: string; status: string; conclusion: string | null;
    app?: { id: number; slug: string };
  }[];
};

export async function readJobs(client: GitHub, api: string, sha?: string): Promise<JobEvidence> {
  const missing = { checks: [], checksComplete: false };
  if (!sha) return missing;
  try {
    const data = await client.rest<GitHubChecks>(api + '/commits/' + sha + '/check-runs?per_page=100');
    const checks = data.check_runs.filter(row => row.head_sha === sha).map(row => ({
      id: row.id, name: row.name, outcome: row.status === 'completed' ? row.conclusion ?? 'unknown' : row.status,
      app: row.app?.id, provider: row.app?.slug,
    }));
    return { checks, checksComplete: checks.length === data.total_count };
  } catch {
    return missing;
  }
}

const rules = [
  ['static', '정적 보안 분석'],
  ['dependency', '의존성 보안 검토'],
  ['secrets', '비밀값 검사'],
] as const;

/** The newest record whose checked files equal the commit's (DEC-0071). It is unsigned, so it is always named as local. */
function fromLocal(id: string, record: LocalRecord, auditDays: number): Pick<Requirement, 'verdict' | 'evidence' | 'next'> {
  const evidence = '로컬 검사 · 하네스 보안 검사 묶음 ';
  if (record.security === 'failed' || (id === 'dependency' && record.audit === 'failed')) {
    return { verdict: '조치 필요', evidence: '로컬 검사 · 실패', next: record.folder + ' 폴더에서 하네스 security 결과의 실패 항목을 확인하세요.' };
  }
  if (record.security !== 'passed') return { verdict: '미확인', evidence: evidence + '일부 미검사', next: '하네스 security 결과에서 검사하지 못한 항목을 확인하세요.' };
  // New advisories appear while the code stays the same, so an old dependency result stops being evidence (Settings › SC).
  if (id === 'dependency' && Date.now() - Date.parse(record.time) > auditDays * 86400000) {
    return { verdict: '미확인', evidence: '로컬 검사 · ' + auditDays + '일이 지난 의존성 결과', next: '새로 공개된 취약점이 있을 수 있습니다. 하네스 verify를 다시 실행하세요.' };
  }
  return { verdict: '충족', evidence: evidence + '통과 · ' + record.folder + ' · ' + record.time.slice(0, 10), next: '' };
}

function localNext(local?: LocalEvidence) {
  if (local?.state === 'commit-missing') return '이 PC의 저장소에 이 커밋이 없습니다. git fetch 후 다시 점검하세요.';
  if (local?.state === 'compared') return '이 커밋의 내용으로 하네스 verify를 실행한 뒤 다시 점검하세요.';
  return '빌드 담당자에게 같은 커밋의 보안 검사 보고서를 요청하세요.';
}

export function assessJobs(jobs: JobEvidence, bindings: JobBindings = {}, commit?: string, local?: LocalEvidence, auditDays = 7): Assessment {
  const record = local?.records.filter(r => r.match === 'same' && r.security !== 'none')[0];
  const items = rules.map((rule): Requirement => {
    const item = assessJob(jobs, bindings, commit, local, rule);
    // A connected GitHub check that is cancelled, repeated or unreadable stays unknown: a local pass must not cover it.
    const github = item.binding && (jobs.checks.length > 0 || !jobs.checksComplete);
    return record && !github && item.verdict === '미확인' ? { ...item, ...fromLocal(rule[0], record, auditDays) } : item;
  });
  return { version: 'SC-2', time: new Date().toISOString(), commit, items, ...(local ? { local } : {}) };
}

function assessJob(jobs: JobEvidence, bindings: JobBindings, commit: string | undefined, local: LocalEvidence | undefined, [id, title]: typeof rules[number]): Requirement {
  const binding = bindings[id];
  const unknown: Requirement = { id, title, binding, verdict: '미확인', evidence: '검사 미연결', next: '이 저장소에서 사용하는 검사를 연결하세요.' };
  if (!commit) return { ...unknown, evidence: '커밋 미확인', next: '대상 브랜치와 커밋 조회 상태를 확인하세요.' };
  // A failure already seen stays a failure even when the rest of the list is missing.
  const seen = binding && jobs.checks.find(c => c.name === binding.name && c.app === binding.app && c.outcome === 'failure');
  if (!jobs.checksComplete && seen) return { ...unknown, runs: [seen.id], evidence: 'failure · 검사 일부만 수집', verdict: '조치 필요', next: '실패한 검사 기록에서 원인을 확인하고 처리 후 재점검하세요.' };
  if (!jobs.checksComplete) return {
    ...unknown, evidence: jobs.checks.length ? '검사 일부만 수집' : '검사 조회 실패 또는 커밋 불일치',
    next: 'GitHub Checks 읽기 권한과 해당 커밋의 전체 검사 목록을 확인하세요.',
  };
  if (!jobs.checks.length) return {
    ...unknown, evidence: '이 커밋의 GitHub Checks 0건',
    next: localNext(local),
  };
  if (!binding) return unknown;
  const matched = jobs.checks.filter(c => c.name === binding.name && c.app === binding.app);
  const runs = matched.map(c => c.id);
  if (matched.length !== 1) {
    const evidence = matched.length ? '같은 이름의 검사 여러 건' : '해당 커밋에 검사 없음';
    return { ...unknown, evidence, runs, next: '해당 커밋의 GitHub Checks와 연결한 작업을 확인하세요.' };
  }
  const evidence = matched[0].outcome;
  if (evidence === 'success') return { ...unknown, runs, evidence, verdict: '충족', next: '' };
  if (evidence === 'failure') return { ...unknown, runs, evidence, verdict: '조치 필요', next: '실패한 검사 기록에서 원인을 확인하고 처리 후 재점검하세요.' };
  return { ...unknown, evidence, runs, next: '완료된 검사 결과를 확보한 뒤 다시 점검하세요.' };
}

const controls = [
  ['secret-setting', '시크릿 스캔 활성화', '저장소 관리자에게 시크릿 스캔 설정을 확인하세요.'],
  ['policy', 'SECURITY.md 존재 (내용은 미검토)', '루트, docs 또는 .github의 신고 정책 문서를 확인하세요.'],
  ['alerts', 'Dependabot 미해결 경고 0건', 'Dependabot에서 경고 상태와 조회 권한을 확인하세요.'],
] as const;

export function repositoryControls(checks: Check[]): Requirement[] {
  return controls.map(([id, title, next], index) => {
    const check = checks[index];
    return { id, title, verdict: check.state === '확인' ? '충족' : check.state,
      evidence: check.evidence, next: check.state === '확인' ? '' : next };
  });
}

// Serialize comparisons for concurrent tabs. Every scan keeps its own summary, never the full alert bodies.
const pending = new Map<string, Promise<unknown>>();
export async function snapshot(root: string, repoId: number, current: Assessment) {
  const dir = path.join(root, String(repoId), 'repository');
  const write = (pending.get(dir) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    await mkdir(dir, { recursive: true });
    const names = (await readdir(dir)).filter(name => /^\d{15}-[a-f0-9-]+\.json$/.test(name)).sort();
    const last = names.at(-1);
    // repository.json: the single summary kept before REQ-0078.
    const previous = await readFile(last ? path.join(dir, last) : dir + '.json', 'utf8').then(raw => JSON.parse(raw) as Assessment)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
    // Two scans in one millisecond must still sort in writing order.
    const order = Math.max(Date.now(), last ? Number(last.slice(0, 15)) + 1 : 0);
    const file = path.join(dir, String(order).padStart(15, '0') + '-' + randomUUID() + '.json');
    await writeFile(file + '.tmp', JSON.stringify(current), { flag: 'wx', mode: 0o600 });
    await rename(file + '.tmp', file);
    return previous;
  });
  pending.set(dir, write);
  try { return await write; }
  finally { if (pending.get(dir) === write) pending.delete(dir); }
}
