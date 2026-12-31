import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { QUESTIONS } from '@control-tower/shared/security-questions.ts';
import { AiReviewError, previewReview, runReview, type Agent } from './ai-review.ts';
import { assessJobs, readJobs } from './requirements.ts';
import type { AiReview, Confirmation, JobBindings, Decision, LocalEvidence, ReviewHistory, ReviewRun, Revision } from '@control-tower/shared/security-checker.ts';
import { countAreas } from '@control-tower/shared/product-areas.ts';
import { readInventory } from './inventory.ts';
import { pullScope } from './pull-scope.ts';
import type { GitHub } from '../github.ts';

type Pull = { base: {sha: string}; head: {sha: string}; changed_files: number };
type Change = { filename: string; status: string };
export type ReviewInput = {
  bindings?: JobBindings; repo: string; number: number; head?: string; run?: string; review?: string; question?: string; verdict?: Decision['verdict']; note?: string;
  /** From Settings › SC, never from the page. */
  auditDays?: number;
};

export class ReviewConflict extends Error {}

async function save(dir: string, record: Decision | ReviewRun | AiReview | Confirmation) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, randomUUID() + '.json');
  await writeFile(file + '.tmp', JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  await rename(file + '.tmp', file);
}

export async function history(dir: string, revision: Revision): Promise<ReviewHistory> {
  const result: ReviewHistory = { ...revision, runs: [], decisions: [], ai: [], confirmations: [] };
  const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const entry = JSON.parse(await readFile(path.join(dir, file), 'utf8')) as ReviewRun | Decision | AiReview | Confirmation;
    if ('kind' in entry) {
      if (entry.kind === 'ai') result.ai.push(entry);
      else result.confirmations.push(entry);
    } else if ('run' in entry) result.decisions.push(entry);
    else result.runs.push(entry);
  }
  for (const list of [result.runs, result.decisions, result.ai, result.confirmations]) list.sort((a, b) => b.time.localeCompare(a.time));
  return result;
}

// One AI review per pull request at a time: a second click must not pay twice.
const reviewing = new Set<string>();

export async function review(client: GitHub, root: string, repoId: number, action: string, input: ReviewInput,
  local?: (repo: string, commit: string) => Promise<LocalEvidence>, ai?: { checkout: string | null; agent?: Agent }) {
  const { repo, number } = input;
  const repository = action.startsWith('repo-');
  const dir = path.join(root, String(repoId), repository ? 'repo-ai' : String(number));
  const api = '/repos/' + repo;
  const pr = api + '/pulls/' + number;
  const pull = repository
    ? { base: { sha: input.head! }, head: { sha: input.head! }, changed_files: 0 }
    : await client.rest<Pull>(pr);
  const revision = { base: pull.base.sha, head: pull.head.sha };
  const current = (r: Revision) => r.head === revision.head && r.base === revision.base;
  if (action === 'history' || action === 'repo-history') return history(dir, revision);
  if (action === 'decision') {
    const previous = await history(dir, revision);
    const run = previous.runs.find(r => r.id === input.run);
    if (!run || !current(run) || previous.runs[0]?.id !== run.id) throw new ReviewConflict();
    await save(dir, { run: run.id, time: new Date().toISOString(), verdict: input.verdict!, note: input.note!.trim() });
    return history(dir, revision);
  }

  if (action === 'confirm') {
    const target = (await history(dir, revision)).ai.find(r => r.id === input.review);
    if (!target || !current(target)) throw new ReviewConflict();
    if (!QUESTIONS.some(q => q.id === input.question)) throw new AiReviewError('질문을 확인하세요.');
    await save(dir, { kind: 'confirm', review: target.id, question: input.question!, verdict: input.verdict!, note: input.note!.trim(), time: new Date().toISOString() });
    return history(dir, revision);
  }
  if (action === 'ai-preview' || action === 'ai-review' || action === 'repo-preview' || action === 'repo-review') {
    // DEC-0071 allows Control Tower's own code only; another product needs a new agreement first.
    if (!ai?.checkout) throw new AiReviewError('AI 검토는 Control Tower 저장소만 허용됩니다. 다른 제품의 코드는 보내지 않습니다.');
    const scope = repository ? undefined : await pullScope(client, api, number, revision);
    if (action === 'ai-preview' || action === 'repo-preview') return previewReview(ai.checkout, revision, scope, repository);
    // The person approved the preview of one commit; a newer one must be previewed again.
    if (input.head !== revision.head) throw new ReviewConflict();
    if (reviewing.has(dir)) throw new AiReviewError('이 대상의 AI 검토가 이미 실행 중입니다. 끝난 뒤 이력을 갱신하세요.');
    reviewing.add(dir);
    try { await save(dir, await runReview(ai.checkout, revision, ai.agent, scope, repository)); }
    finally { reviewing.delete(dir); }
    return history(dir, revision);
  }

  const scope = await pullScope(client, api, number, revision);
  if (action === 'packages') {
    const [before, now] = await Promise.all([scope.start, revision.head].map(sha => readInventory(client, api, sha)));
    return { scope, before, now };
  }
  // GitHub's own file list covers a whole stack; the comparison lists at most 300 files.
  const changes = scope.after === null
    ? client.restPages<Change>(pr + '/files', 30).then(f => ({ items: f.items, complete: f.complete && f.items.length === pull.changed_files }))
    : client.rest<{ files: Change[] }>(`${api}/compare/${scope.start}...${revision.head}`).then(c => ({ items: c.files, complete: c.files.length < 300 }));
  const [jobs, baseJobs, files, headLocal, baseLocal] = await Promise.all([
    readJobs(client, api, revision.head),
    readJobs(client, api, scope.start),
    changes.catch(() => null),
    local?.(repo, revision.head),
    local?.(repo, scope.start),
  ]);
  const names = files?.items.filter(f => f.status !== 'removed').map(f => f.filename) ?? [];
  const run: ReviewRun = {
    ...revision, scope, id: randomUUID(), repo, number, time: new Date().toISOString(),
    ...jobs,
    assessment: assessJobs(jobs, input.bindings, revision.head, headLocal, input.auditDays),
    baseline: assessJobs(baseJobs, input.bindings, scope.start, baseLocal, input.auditDays),
    areas: countAreas((files?.items ?? []).map(f => f.filename)),
    filesComplete: Boolean(files?.complete),
    documents: names.filter(name => /\.(md|mdx|rst|adoc)$/i.test(name)),
    tests: names.filter(name => /(^|\/)(__tests__|tests?|spec)\/|[._-](test|spec)\./i.test(name)),
  };
  const latest = await client.rest<Pull>(pr);
  if (!current({ base: latest.base.sha, head: latest.head.sha })) throw new ReviewConflict();
  await save(dir, run);
  return history(dir, revision);
}
