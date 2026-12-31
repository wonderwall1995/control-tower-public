// Manual run from GitHub (REQ-0053): one token lists the open pull requests; the factory keeps its own
// clone under <work folder>/repos and turns the chosen pull requests into changes for the queue.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ChangeInput, FactoryIncoming, FactoryPull } from '@control-tower/shared/api-factory/queue.ts';
import type { GitHub } from '../github.ts';

export const clonePath = (dir: string, repo: string) => path.join(dir, 'repos', repo.replace('/', '__'));

type OpenRepo = { nameWithOwner: string; isArchived: boolean; pullRequests: { nodes: { number: number; title: string; isDraft: boolean; updatedAt: string;
  headRefOid: string; headRefName: string; isCrossRepository: boolean; baseRefName: string; author: { login: string } | null }[] } };

/** Every open pull request (drafts left out) of the repositories the token reaches: what arrives on the belt. */
export async function listOpen(github: GitHub): Promise<FactoryIncoming[]> {
  // shortcut: the 100 most recently pushed repositories and 50 pull requests of each; page through when that is not enough.
  const data = await github.graphql<{ viewer: { repositories: { nodes: OpenRepo[] } } }>(
    `{ viewer { repositories(first: 100, orderBy: {field: PUSHED_AT, direction: DESC}, affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
       ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]) { nodes { nameWithOwner isArchived
       pullRequests(states: OPEN, first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number title isDraft updatedAt headRefOid headRefName isCrossRepository baseRefName author { login } } } } } } }`);
  return data.viewer.repositories.nodes.filter(r => !r.isArchived).flatMap(r => {
    // A pull request whose target is another open one's branch sits on it. Drafts count as ground to stand on.
    const byBranch = new Map(r.pullRequests.nodes.filter(p => !p.isCrossRepository).map(p => [p.headRefName, p]));
    return r.pullRequests.nodes.filter(p => !p.isDraft).map(p => {
      const parent = byBranch.get(p.baseRefName);
      const seen = new Set([p.number]);
      for (let below = parent; below && !seen.has(below.number); below = byBranch.get(below.baseRefName)) seen.add(below.number);
      return { repo: r.nameWithOwner, number: p.number, title: p.title, author: p.author?.login ?? '', base: p.baseRefName, head: p.headRefOid, updatedAt: p.updatedAt,
        ...(p.isCrossRepository ? {} : { branch: p.headRefName }), depth: seen.size, ...(parent && parent !== p ? { parent: parent.number, parentDraft: parent.isDraft } : {}) };
    });
  }).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
}

type RawPull = { number: number; title: string; draft?: boolean; updated_at: string; user: { login: string } | null; base: { ref: string };
  head: { ref: string; repo: { full_name: string } | null } };

/** Open pull requests without drafts. */
export async function listPulls(github: GitHub, repo: string): Promise<FactoryPull[]> {
  const { items } = await github.restPages<RawPull>(`/repos/${repo}/pulls?state=open`, 3);
  return items.filter(p => !p.draft).map(p => ({ number: p.number, title: p.title, author: p.user?.login ?? '', base: p.base.ref, updatedAt: p.updated_at,
    ...(p.head?.repo?.full_name === repo ? { branch: p.head.ref } : {}) }));
}

export async function listCommits(github: GitHub, repo: string, pr: number): Promise<string[]> {
  const { items } = await github.restPages<{ sha: string; commit: { message: string } }>(`/repos/${repo}/pulls/${pr}/commits`, 3);
  return items.map(c => `${c.sha.slice(0, 7)} ${c.commit.message.split('\n')[0]}`);
}

// Commits made here only hold a merge result: fixed author and date, so the same heads give the same commit.
const IDENTITY = { GIT_AUTHOR_NAME: 'api-factory', GIT_AUTHOR_EMAIL: 'api-factory@localhost', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'api-factory', GIT_COMMITTER_EMAIL: 'api-factory@localhost', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' };

/** The token goes to git through the environment: not on the command line and not into the clone's config. */
function git(token: string, args: string[]) {
  const auth: Record<string, string> = token ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` } : {};
  return new Promise<string>((ok, fail) => execFile('git', args, { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, ...IDENTITY, ...auth, GIT_TERMINAL_PROMPT: '0' } },
    (error, out, err) => error ? fail(new Error(`git ${args[0] === '-C' ? args[2] : args[0]} 실패: ${(err || error.message).trim().split('\n').at(-1)}`)) : ok(out.trim())));
}

const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) || '(제목 없음)';

/** `open`: every open pull request, to find what the chosen ones stand on (some may be left out of the run). */
export type PrepareInput = { dir: string; repo: string; pulls: FactoryPull[]; merged: boolean; token: string; remote?: string; open?: FactoryPull[] };

/**
 * Fetches the chosen pull requests into the factory's clone and returns the changes to analyse.
 * Each: merge base of the target branch .. the pull request head. Merged: the target branch .. all heads merged onto it.
 */
export async function prepare({ dir, repo, pulls, open = pulls, merged, token, remote = `https://github.com/${repo}.git` }: PrepareInput): Promise<ChangeInput[]> {
  const clone = clonePath(dir, repo);
  if (!existsSync(path.join(clone, '.git'))) await git(token, ['clone', '--no-checkout', '--quiet', remote, clone]);
  const run = (...args: string[]) => git(token, ['-C', clone, ...args]);
  await run('fetch', '--quiet', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*', ...pulls.map(p => `+refs/pull/${p.number}/head:refs/factory/pr/${p.number}`));
  const head = (p: FactoryPull) => run('rev-parse', `refs/factory/pr/${p.number}`);
  // The id covers the repository, the target branch and every commit: the same numbers elsewhere are a different change.
  const change = (ref: string, before: string, after: string, title: string, members: NonNullable<ChangeInput['members']>, pull?: FactoryPull): ChangeInput =>
    ({ source: 'manual', deliveryId: createHash('sha256').update(JSON.stringify([repo, before, after, members])).digest('hex').slice(0, 32), repository: repo, ref, before, after,
      title: oneLine(title), members, ...(pull ? { prNumber: pull.number } : {}), ...(pull?.author ? { author: pull.author.slice(0, 100) } : {}) });
  // A stack lands on the branch under its lowest open pull request, also when that one is left out of this run.
  const byBranch = new Map(open.flatMap(p => p.branch ? [[p.branch, p] as const] : []));
  const below = (p: FactoryPull) => { const chain = [p]; for (let at = byBranch.get(p.base); at && !chain.includes(at); at = byBranch.get(at.base)) chain.push(at); return chain; };

  if (!merged) {
    const changes: ChangeInput[] = [];
    for (const p of pulls) {
      const after = await head(p);
      const before = await run('merge-base', `refs/remotes/origin/${p.base}`, after);
      changes.push(change(`refs/pull/${p.number}/head`, before, after, p.title, [{ number: p.number, head: after, base: p.base }], p));
    }
    return changes;
  }

  const bases = [...new Set(pulls.map(p => below(p).at(-1)!.base))];
  if (bases.length !== 1) throw new Error(`대상 브랜치가 다른 PR은 합칠 수 없습니다: ${bases.join(', ')}`);
  const before = await run('rev-parse', `refs/remotes/origin/${bases[0]}`);
  const ordered = [...pulls].sort((a, b) => below(a).length - below(b).length || a.number - b.number);
  const members: NonNullable<ChangeInput['members']> = [];
  let after = before;
  for (const p of ordered) {
    const next = await head(p);
    members.push({ number: p.number, head: next, base: p.base });
    const tree = await run('merge-tree', '--write-tree', after, next).catch(() => { throw new Error(`PR #${p.number}가 앞의 PR 또는 ${bases[0]}와 충돌합니다. 빼고 다시 실행하거나 PR별로 실행하세요.`); });
    after = await run('commit-tree', tree, '-p', after, '-p', next, '-m', `api-factory: PR #${p.number}`);
  }
  // A ref keeps git from collecting the merge commit while a queue item still names it.
  await run('update-ref', `refs/factory/merged/${after}`, after);
  const numbers = ordered.map(p => `#${p.number}`).join(' ');
  const chosen = new Set(pulls.map(p => p.number));
  const included = [...new Set(pulls.flatMap(p => below(p).slice(1).map(b => b.number)).filter(n => !chosen.has(n)))];
  const merged_ = change(`open-prs ${numbers}`.slice(0, 200), before, after, ordered.length > 1 ? `${ordered[0]!.title} 외 ${ordered.length - 1}개` : ordered[0]!.title, members);
  return [{ ...merged_, ...(included.length ? { included } : {}) }];
}
