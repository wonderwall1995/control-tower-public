import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IssuePreview, IssueResult, IssueSource } from '@control-tower/shared/security-checker.ts';
import { QUESTIONS } from '@control-tower/shared/security-questions.ts';
import type { GitHub } from '../github.ts';
import { maskSecrets } from './ai-review.ts';
import { readRun } from './scanner/history.ts';
import { identity, scanDirectory } from './scanner/tracking.ts';
import { history, ReviewConflict } from './reviews.ts';

export type IssueInput = IssueSource & { account: string; repo: string; project: string; digest?: string };
export class IssueError extends Error {}
type Issue = { id: string; number: number };
type Target = {
  repository: { id: string; nameWithOwner: string; visibility: string; hasIssuesEnabled: boolean; isArchived: boolean } | null;
  node: { id: string; title: string; public: boolean; closed: boolean; viewerCanUpdate: boolean; url: string } | null;
};
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
// Keep review text inert in Markdown. Never copy raw quotes, tool calls or prompts.
function plain(value: string) {
  return maskSecrets(value).text.replaceAll('@', '＠').slice(0, 2000).split(/\r?\n/).map(line => '    ' + line).join('\n');
}

async function finding(client: GitHub, dir: string, input: IssueInput) {
  const { repo } = input;
  const api = '/repos/' + repo;
  const web = 'https://github.com/' + repo;
  if ('script' in input) {
    const run = await readRun(scanDirectory(dir, input.account), input.script);
    const item = run.findings[input.index];
    if (!item || run.repo !== repo || !['done', 'partial'].includes(run.state)) throw new ReviewConflict();
    return { key: ['script', identity(item)], title: '[SC] ' + item.tool + ' · ' + item.rule.slice(0, 120),
      body: [web + '/commit/' + run.head, '검사 시각 ' + run.time,
        plain([item.rule, item.file, item.line, item.package, item.installed, item.range, item.fix, item.cve].filter(Boolean).join(' · ')),
        '해당 위치와 영향 범위를 확인하고 조치 후 같은 검사로 재검증하세요.'].join('\n\n') };
  }
  if ('alert' in input) {
    const alert = await client.rest<{
      number: number; state: string; dependency: { package: { name: string }; manifest_path?: string };
      security_advisory: { ghsa_id: string; cve_id: string | null; severity: string; summary: string };
      security_vulnerability?: { vulnerable_version_range: string; first_patched_version?: { identifier: string } | null };
    }>(api + '/dependabot/alerts/' + input.alert);
    if (alert.number !== input.alert || alert.state !== 'open') throw new IssueError('열린 경고가 아닙니다. 다시 스캔하세요.');
    const { security_advisory: a, security_vulnerability: v, dependency: d } = alert;
    return { key: ['alert', alert.number], title: '[SC] ' + a.ghsa_id + ' · Dependabot ' + alert.number,
      body: [web + '/security/dependabot/' + alert.number, [a.cve_id, a.severity].filter(Boolean).join(' · '),
        plain([d.package.name, d.manifest_path, a.summary].filter(Boolean).join(' · ')),
        '영향 버전 및 최초 수정 버전', plain([v?.vulnerable_version_range ?? '미확인', v?.first_patched_version?.identifier ?? '수정 버전 미확인'].join(' → ')),
        '사용 경로와 실제 영향을 검토하고 조치 후 잠금 파일과 경고 상태를 다시 확인하세요.'].join('\n\n') };
  }
  const { number, question } = input;
  const pr = await client.rest<{ base: { sha: string }; head: { sha: string } }>(api + '/pulls/' + number);
  const data = await history(path.join(dir, String(number)), { base: pr.base.sha, head: pr.head.sha });
  const review = data.ai.find(r => r.id === input.review);
  const last = data.confirmations.find(c => c.review === input.review && c.question === question);
  const q = QUESTIONS.find(row => row.id === question);
  if (!q || !review?.items.some(i => i.id === question) || review.head !== data.head || review.base !== data.base ||
      last?.verdict !== '조치 필요') throw new ReviewConflict();
  const answers = review.runs.flatMap(r => r.answers.filter(a => a.id === question && a.final === '조치 필요'));
  const locations = new Set(answers.flatMap(a => a.evidence.filter(e => e.check === '일치').map(e => e.path + ':' + e.line)));
  return { key: ['pr', number, review.head, question], title: '[SC] PR ' + number + ' · ' + q.easy,
    body: [web + '/pull/' + number, '검토 커밋 ' + review.head + ' · ASVS ' + question,
      '사람이 확정한 조치 근거', plain(last.note),
      ...(locations.size ? ['확인된 위치', plain([...locations].join('\n'))] : []),
      ...answers.map((a, index) => 'AI 분석 및 제안 ' + (index + 1) + '\n\n' + plain([a.reason, a.next].join('\n'))),
      '수정 후 해당 질문과 회귀 테스트를 재확인하세요.'].join('\n\n') };
}

async function receipt(file: string): Promise<Issue | undefined> {
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (raw === undefined) return;
  const issue = JSON.parse(raw) as Issue;
  if (!issue.id || !Number.isSafeInteger(issue.number)) throw new IssueError('생성 중이거나 생성 결과가 불명확합니다. GitHub Issues를 먼저 확인하세요.');
  return issue;
}

export async function securityIssue(client: GitHub, root: string, repoId: number, input: IssueInput, publish: boolean): Promise<IssuePreview | IssueResult> {
  const dir = path.join(root, String(repoId));
  const [owner, name] = input.repo.split('/');
  const { repository, node } = await client.graphql<Target>(`query($owner: String!, $name: String!, $project: ID!) {
    repository(owner: $owner, name: $name) { id nameWithOwner visibility hasIssuesEnabled isArchived }
    node(id: $project) { ... on ProjectV2 { id title public closed viewerCanUpdate url } }
  }`, { owner, name, project: input.project });
  if (!repository || repository.nameWithOwner !== input.repo || repository.visibility !== 'PRIVATE' ||
      !repository.hasIssuesEnabled || repository.isArchived !== false)
    throw new IssueError('Issues가 활성화된 비공개 저장소에서만 등록할 수 있습니다.');
  if (!node || node.id !== input.project || node.public !== false || node.closed !== false || !node.viewerCanUpdate ||
      await client.projectWriteScope?.() === false) throw new IssueError('쓰기 가능한 비공개 ProjectsV2 보드를 선택하세요.');
  const { key, title, body } = await finding(client, dir, input);
  const board = node.title + ' · ' + node.url;
  const file = path.join(dir, 'issues', hash(key) + '.json');
  let issue = await receipt(file);
  const digest = hash([input.account, repository.id, node.id, board, title, body, issue?.id]);
  if (!publish) return { title, body, board, digest, existing: issue?.number };
  if (digest !== input.digest) throw new IssueError('대상이나 분석 결과가 바뀌었습니다. 미리보기를 다시 여세요.');
  const reused = !!issue;
  if (!issue) {
    await mkdir(path.dirname(file), { recursive: true });
    // Reserve before sending. A lost create response must never trigger a blind second creation.
    await writeFile(file, '{}', { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new IssueError('이미 등록을 요청했습니다. 미리보기를 갱신하세요.');
      throw error;
    });
    try {
      const created = await client.graphql<{ createIssue: { issue: Issue } }>(
        'mutation($repo: ID!, $title: String!, $body: String!) { createIssue(input: {repositoryId: $repo, title: $title, body: $body}) { issue { id number } } }',
        { repo: repository.id, title, body });
      issue = created.createIssue.issue;
      if (!issue.id || !Number.isSafeInteger(issue.number)) throw new Error();
      await writeFile(file, JSON.stringify(issue));
    } catch {
      throw new IssueError('이슈 생성 결과를 확인하지 못했습니다. 중복 등록을 막았습니다. GitHub Issues와 쓰기 권한을 확인하세요.');
    }
  }
  try {
    const result = await client.graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
      'mutation($project: ID!, $content: ID!) { addProjectV2ItemById(input: {projectId: $project, contentId: $content}) { item { id } } }',
      { project: node.id, content: issue.id });
    return { issue: issue.number, linked: !!result.addProjectV2ItemById.item.id, reused };
  } catch {
    return { issue: issue.number, linked: false, reused };
  }
}
