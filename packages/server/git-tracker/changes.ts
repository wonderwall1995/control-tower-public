import type { Changes, Commit } from '@control-tower/shared/git-tracker.ts';
import type { GitHub } from '../github.ts';

type FileChange = {
  filename: string; previous_filename?: string; status: string;
  additions: number; deletions: number; patch?: string;
};

function files(rows: FileChange[]): Changes['files'] {
  return rows.map(row => ({
    path: row.filename, previousPath: row.previous_filename, status: row.status,
    additions: row.additions, deletions: row.deletions, patch: row.patch,
  }));
}

export async function pullChanges(github: GitHub, repo: string, number: number): Promise<Changes> {
  const result = await github.restPages<FileChange>(`/repos/${repo}/pulls/${number}/files`, 30);
  return { files: files(result.items), partial: !result.complete || result.items.length >= 3000 };
}

export async function recentCommits(github: GitHub, repo: string): Promise<Commit[]> {
  const rows = await github.rest<{ sha: string; commit: { message: string; committer: { date: string } | null } }[]>(
    `/repos/${repo}/commits?per_page=100`,
  );
  return rows.map(({ sha, commit }) => ({
    sha, subject: commit.message.split('\n')[0]!, date: commit.committer?.date ?? null,
  }));
}

export async function compareCommits(github: GitHub, repo: string, base: string, head: string): Promise<Changes> {
  const result = await github.rest<{ files: FileChange[]; merge_base_commit: { sha: string } }>(
    `/repos/${repo}/compare/${base}...${head}?per_page=1`,
  );
  return { files: files(result.files), partial: result.files.length >= 300, mergeBase: result.merge_base_commit.sha };
}
