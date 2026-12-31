import { securityIssue, IssueError, type IssueInput } from './issues.ts';
import { selectedAccount } from '../git-tracker/account.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { assessJobs, readJobs, repositoryControls, snapshot } from './requirements.ts';
import type { JobBindings, Check, LocalEvidence, Report } from '@control-tower/shared/security-checker.ts';
import { gitHub, GitHubError, type GitHub } from '../github.ts';
import { readGitHubTokens } from '../github-tokens.ts';
import type { SettingsStore } from '../settings.ts';
import { review, ReviewConflict, type ReviewInput } from './reviews.ts';
import { createFeeds } from './feeds.ts';
import { readInventory } from './inventory.ts';
import { checkoutOf, localEvidence } from './local-evidence.ts';
import { treatments } from '@control-tower/shared/script-scan.ts';
import { scanDirectory, treat } from './scanner/tracking.ts';
import path from 'node:path';
import { scriptScan } from './scanner/engine.ts';
import { AiReviewError, type Agent } from './ai-review.ts';
import { readSection } from '../settings-sections.ts';

type Repo = {
  full_name: string;
  default_branch: string;
  security_and_analysis?: Record<string, { status: string }>;
};
type Alert = {
  number: number;
  dependency?: { package?: { name?: string }; manifest_path?: string };
  security_advisory: { ghsa_id: string; cve_id: string | null; severity: string; summary: string };
  created_at: string;
};

function unknown(name: string, error?: unknown): Check {
  const status = error instanceof GitHubError ? ' · HTTP ' + error.status : '';
  return { name, state: '미확인', evidence: '권한 또는 GitHub 응답 확인 필요' + status };
}

async function hasPolicy(client: GitHub, root: string, branch: string) {
  type Tree = { truncated: boolean; tree: { path: string; type: string; sha: string }[] };
  async function entries(ref: string) {
    const data = await client.rest<Tree>(root + '/git/trees/' + encodeURIComponent(ref));
    if (data.truncated) throw new Error('partial tree');
    return data.tree;
  }
  const files = await entries(branch);
  const containsPolicy = (rows: Tree['tree']) => rows.some(row => row.type === 'blob' && row.path.toLowerCase() === 'security.md');
  if (containsPolicy(files)) return true;
  for (const row of files) {
    if (row.type === 'tree' && ['.github', 'docs'].includes(row.path) && containsPolicy(await entries(row.sha))) return true;
  }
  return false;
}

type Local = (repo: string, commit: string) => Promise<LocalEvidence>;
export async function scan(client: GitHub, repo: Repo, bindings?: JobBindings, local?: Local, auditDays?: number): Promise<Report> {
  const root = '/repos/' + repo.full_name;
  const checks: Check[] = [];
  const nameOfScan = '시크릿 스캔';
  const value = repo.security_and_analysis?.secret_scanning?.status;
  checks.push(value === 'enabled' || value === 'disabled'
    ? { name: nameOfScan, state: value === 'enabled' ? '확인' : '조치 필요', evidence: 'GitHub · ' + value }
    : unknown(nameOfScan));
  const [branch, alerts] = await Promise.allSettled([
    client.rest<{ commit?: { sha: string } }>(root + '/branches/' + encodeURIComponent(repo.default_branch)),
    client.restPages<Alert>(root + '/dependabot/alerts?state=open', 20),
  ]);
  const sha = branch.status === 'fulfilled' ? branch.value.commit?.sha : undefined;
  const [policy, jobResult, inventory, records] = await Promise.allSettled([
    hasPolicy(client, root, sha ?? repo.default_branch),
    readJobs(client, root, sha),
    sha ? readInventory(client, root, sha) : undefined,
    sha ? local?.(repo.full_name, sha) : undefined,
  ]);
  const jobs = jobResult.status === 'fulfilled' ? jobResult.value : { checks: [], checksComplete: false };
  const security = '보안 정책 문서';
  if (policy.status === 'fulfilled') {
    const exists = policy.value;
    checks.push({ name: security, state: exists ? '확인' : '조치 필요', evidence: exists ? 'SECURITY.md 확인' : '루트·docs·.github에 SECURITY.md 없음' });
  } else checks.push(unknown(security, policy.status === 'rejected' && policy.reason));
  const report: Report = { repo: repo.full_name, time: new Date().toISOString(), checks, alerts: [], alertStatus: 'unavailable' };
  const name = 'Dependabot 미해결 경고';
  if (alerts.status === 'rejected') checks.push(unknown(name, alerts.reason));
  else {
    const { items, complete } = alerts.value;
    report.alertStatus = complete ? 'complete' : 'partial';
    report.alerts = items.map(({ security_advisory: advisory, dependency, number, created_at }) => ({
      alert: number, id: advisory.ghsa_id, cve: advisory.cve_id, level: advisory.severity, date: created_at,
      title: [dependency?.package?.name || '패키지 정보 미확인', dependency?.manifest_path, advisory.summary].filter(Boolean).join(' · '),
      url: 'https://github.com/' + repo.full_name + '/security/dependabot/' + number,
    }));
    checks.push({ name, state: items.length ? '조치 필요' : complete ? '확인' : '미확인',
      evidence: '미해결 ' + items.length + '건' + (complete ? '' : ' 이상 · 일부 조회') });
  }
  report.jobs = jobs.checks;
  if (inventory.status === 'fulfilled') report.inventory = inventory.value;
  report.assessment = assessJobs(jobs, bindings, sha, records.status === 'fulfilled' ? records.value : undefined, auditDays);
  report.assessment.items.unshift(...repositoryControls(checks));
  report.time = report.assessment.time;
  return report;
}

export async function securityCheckerRoutes(app: FastifyInstance, options: {
  /** Folders of local projects whose harness records may serve as evidence. */
  localRoots?: () => Promise<string[]>;
  /** Control Tower's own checkout: the only code an AI review may send (DEC-0071). */
  ownCheckout?: string;
  agent?: Agent;
  reviewRoot?: string; settings: SettingsStore; sameOrigin: (request: FastifyRequest) => boolean; client?: (token: string) => GitHub;
}) {
  const feeds = createFeeds();
  const roots = options.localRoots;
  const local: Local | undefined = roots && (async (repo, commit) => localEvidence(await roots(), repo, commit));
  // Only repositories offered by this Common account may be checked. Recheck live access on every scan.
  const listed = new Map<string, Set<string>>();
  const prefix = '/api/security-checker/';
  app.get(prefix + 'feeds', async () => feeds());
  const account = { type: 'string', minLength: 1, maxLength: 100 };
  const repo = { type: 'string', pattern: '^[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_.-]{1,100}$' };
  const job = { type: 'object', required: ['app', 'name'], additionalProperties: false, properties: {
    app: { type: 'integer', minimum: 1 }, name: { type: 'string', minLength: 1, maxLength: 512 },
  } };
  const actions = ['script-branches', 'script-folders', 'script-start', 'script-status', 'script-stop', 'script-history', 'script-detail', 'script-treat', 'repositories', 'scan', 'status', 'repo-history', 'repo-preview', 'repo-review', 'pulls', 'history', 'review', 'packages', 'decision', 'ai-preview', 'ai-review', 'confirm', 'issue-preview', 'issue'];
  for (const action of actions) {
    const required = ['account'];
    if (action !== 'repositories') required.push('repo');
    const issue = action === 'issue-preview' || action === 'issue';
    if (issue) required.push('project');
    if (action === 'issue') required.push('digest');
    if (!issue && !action.startsWith('script-') && !action.startsWith('repo-') && !['repositories', 'scan', 'status', 'pulls'].includes(action)) required.push('number');
    if (action === 'script-start') required.push('head', 'excludedFolders', 'branch');
    if (action === 'script-detail' || action === 'script-stop') required.push('run');
    if (action === 'script-treat') required.push('run', 'index', 'state', 'note');
    if (action === 'decision') required.push('run', 'verdict', 'note');
    if (action === 'ai-review' || action === 'repo-review') required.push('head');
    if (action === 'confirm') required.push('review', 'question', 'verdict', 'note');
    app.post(prefix + action, { schema: { body: {
      type: 'object', required, ...(issue ? { oneOf: [
        { required: ['script', 'index'] }, { required: ['alert'] }, { required: ['number', 'review', 'question'] },
      ] } : {}), properties: {
        script: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
        index: { type: 'integer', minimum: 0 },
        state: { enum: treatments },
        branch: { type: 'string', minLength: 1, maxLength: 255 },
        excludedFolders: { type: 'array', maxItems: 4096, uniqueItems: true, items: {
          type: 'string', minLength: 1, maxLength: 4096, pattern: '^[^\\\\]+$',
        } },
        external: { type: 'boolean' },
        project: { type: 'string', minLength: 1, maxLength: 150 },
        digest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        alert: { type: 'integer', minimum: 1, maximum: 2147483647 },
        bindings: { type: 'object', additionalProperties: false, properties: { static: job, dependency: job, secrets: job } },
        account, repo, number: { type: 'integer', minimum: 1, maximum: 2147483647 },
        run: { type: 'string', maxLength: 40 }, review: { type: 'string', maxLength: 40 }, question: { type: 'string', maxLength: 10 },
        head: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        verdict: { enum: ['충족', '조치 필요', '미확인', '해당 없음'] },
        note: { type: 'string', pattern: '\\S', maxLength: 1000 },
      },
    } } }, async (request, reply) => {
      if (!options.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청입니다.' });
      const body = request.body as ReviewInput & { account: string };
      const bindings = Object.values(body.bindings ?? {}).map(j => JSON.stringify([j.app, j.name]));
      if (new Set(bindings).size !== bindings.length) return reply.code(400).send({ error: '항목마다 별도 검사를 선택하세요.' });
      const tokens = await readGitHubTokens(options.settings);
      for (const id of listed.keys()) if (!tokens.some(t => t.id === id)) listed.delete(id);
      const selected = tokens.find(t => t.id === body.account);
      if (!selected) return reply.code(400).send({ error: 'Common의 GitHub 계정을 확인하세요.' });
      const client = (options.client ?? gitHub)(selected.token);
      try {
        if (action === 'repositories') {
          const result = await client.restPages<Repo>('/user/repos?sort=updated', 100);
          const repos = new Set(result.items.map(r => r.full_name));
          listed.set(selected.id, repos);
          return { repos: [...repos], complete: result.complete };
        }
        if (['.', '..'].includes(body.repo.split('/')[1]!)) return reply.code(400).send({ error: '저장소 이름을 확인하세요.' });
        if (!listed.get(selected.id)?.has(body.repo)) return reply.code(403).send({ error: '목록을 갱신하고 대상 저장소를 선택하세요.' });
        const target = await client.rest<Repo & { id: number; permissions?: { pull: boolean } }>('/repos/' + body.repo);
        if (target.full_name !== body.repo || !target.permissions?.pull) return reply.code(403).send({ error: '저장소 접근 권한을 확인하세요.' });
        if (issue) {
          const gt = await selectedAccount(options.settings).catch(() => null);
          if (!gt || gt.account.id !== selected.id || gt.plain.bts.kind !== 'projects-v2')
            throw new IssueError('GT에서 같은 Common 계정과 ProjectsV2를 선택하세요.');
          if (!options.reviewRoot || !Number.isSafeInteger(target.id)) throw new IssueError('SC 기록 경로를 확인하세요.');
          return await securityIssue(client, options.reviewRoot, target.id, body as IssueInput, action === 'issue');
        }
        const auditDays = (await readSection(options.settings, 'security-checker')).values.auditDays as number;
        if (action === 'scan' || action === 'status') {
          const report = await scan(client, target, body.bindings, local, auditDays);
          if (action === 'scan' && report.assessment && options.reviewRoot && Number.isSafeInteger(target.id)) {
            report.previous = await snapshot(options.reviewRoot, target.id, report.assessment);
          }
          return report;
        }
        if (action === 'pulls') {
          const rows = await client.rest<{number: number; title: string; state: string}[]>(
            '/repos/' + body.repo + '/pulls?state=all&sort=updated&direction=desc&per_page=100');
          return rows.map(({ number, title, state }) => ({ number, title, state }));
        }
        if (!options.reviewRoot || !Number.isSafeInteger(target.id)) throw new Error('Missing review storage');
        if (action === 'script-treat') {
          const record = request.body as ReviewInput & { index: number; state: string };
          return await treat(scanDirectory(path.join(options.reviewRoot, String(target.id)), selected.id),
            record.run!, record.index, record.state, record.note!.trim());
        }
        if (action.startsWith('script-')) {
          if (action === 'script-branches') {
            const result = await client.restPages<{ name: string }>('/repos/' + body.repo + '/branches', 100);
            return { names: [...new Set([target.default_branch, ...result.items.map(row => row.name)])], complete: result.complete };
          }
          const scope = request.body as { head: string; excludedFolders: string[]; branch?: string };
          if (scope.excludedFolders?.some(folder => folder.split('/').some(part => !part || part === '.' || part === '..'))) {
            return reply.code(400).send({ error: '폴더 경로를 확인하세요.' });
          }
          const branchName = scope.branch ?? target.default_branch;
          if (branchName.split('/').some(name => !name || name === '.' || name === '..')) throw new ReviewConflict();
          return scriptScan(action, options.reviewRoot, selected.id, target.id, body.repo, branchName,
            client, ['script-start', 'script-folders'].includes(action) ? await roots?.() ?? [] : [], body.run,
            (body as { external?: boolean }).external === true, feeds, action === 'script-start' ? scope : undefined);
        }
        if (action.startsWith('repo-')) {
          const branch = await client.rest<{ commit: { sha: string } }>('/repos/' + body.repo + '/branches/' + encodeURIComponent(target.default_branch));
          const head = branch.commit.sha;
          if (!/^[a-f0-9]{40}$/.test(head) || (body.head && body.head !== head)) throw new ReviewConflict();
          body.head = head;
        }
        return await review(client, options.reviewRoot, target.id, action, { ...body, auditDays }, local,
          { checkout: options.ownCheckout ? await checkoutOf(options.ownCheckout, body.repo) : null, agent: options.agent });
      } catch (error) {
        if (error instanceof IssueError || error instanceof AiReviewError) return reply.code(400).send({ error: error.message });
        if (error instanceof ReviewConflict && action.startsWith('script-')) return reply.code(409).send({ error: '브랜치 또는 커밋이 변경되었습니다. 스캔 범위를 다시 확인하세요.' });
        if (error instanceof ReviewConflict) return reply.code(409).send({ error: '커밋 또는 검토 기록 변경 · 이력을 갱신하고 다시 점검하세요.' });
        if ((error as NodeJS.ErrnoException)?.code?.startsWith('E') || error instanceof SyntaxError) {
          return reply.code(500).send({ error: '로컬 검토 기록과 저장 경로를 확인하세요.' });
        }
        return reply.code(502).send({ error: 'GitHub 조회 실패 · 계정 권한과 연결을 확인하세요.' });
      }
    });
  }
}
