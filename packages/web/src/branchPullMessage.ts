/** Toast wording of the branch Pull rule (DEC-0081). `showing`: the commit on screen before the Pull.
 * `commit` may be a short result text instead, for a Pull that brings records rather than a commit (GT). */
const name = (repo: string, branch: string) => `${repo.split('/').at(-1)} · ${branch}`;

export const pullDone = (repo: string, branch: string, commit: string, showing?: string) =>
  `Pull 완료 · ${name(repo, branch)} · ${/^[0-9a-f]{40}$/.test(commit) ? commit.slice(0, 8) : commit}${showing === commit ? ' (변경 없음)' : ''}`;

export const pullFailed = (repo: string, branch: string, reason: string, showing?: string) =>
  `Pull 실패 · ${name(repo, branch)}${showing ? ` · ${showing.slice(0, 8)} 이후를 받지 못함` : ''} · ${reason}`;
