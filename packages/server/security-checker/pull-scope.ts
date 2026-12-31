// Where a pull request's own change starts (REQ-0078). A pull request opened on top of another one also contains the earlier
// one's commits, so comparing with its base would show, judge and pay for that work again.
import type { PullScope, Revision } from '@control-tower/shared/security-checker.ts';
import type { GitHub } from '../github.ts';

export async function pullScope(client: GitHub, api: string, number: number, { base, head }: Revision): Promise<PullScope> {
  // The base branch may have moved on since the pull request left it.
  const from = await client.rest<{ merge_base_commit?: { sha?: string } }>(`${api}/compare/${base}...${head}?per_page=1`)
    .then(c => c.merge_base_commit?.sha, () => undefined);
  try {
    // GitHub lists at most 250 commits of a pull request, oldest first.
    const [commits, pulls] = await Promise.all([
      client.restPages<{ sha: string }>(`${api}/pulls/${number}/commits`, 3),
      client.rest<{ number: number; head?: { sha?: string } }[]>(`${api}/pulls?state=all&sort=updated&direction=desc&per_page=100`),
    ]);
    const heads = new Map(pulls.filter(p => p.number !== number && p.head?.sha && p.head.sha !== head).map(p => [p.head!.sha!, p.number]));
    // shortcut: only the nearest earlier pull request is left out; two unrelated ones merged side by side leave the older one in.
    const last = commits.items.findLast(c => heads.has(c.sha));
    if (last) return { start: last.sha, after: heads.get(last.sha)!, known: true };
    return { start: from ?? base, after: null, known: Boolean(from) && commits.items.length < 250 };
  } catch { return { start: from ?? base, after: null, known: false }; }
}
