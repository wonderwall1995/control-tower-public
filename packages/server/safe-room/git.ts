import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inVault } from '@control-tower/shared/safe-room/links.ts';

export class GitError extends Error {}

/** Runs git without a shell; arguments never pass through string assembly. */
export function git(cwd: string, args: string[], timeout = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotepath=off', ...args], { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout, stderr) => error ? reject(new GitError((stderr || error.message).trim())) : resolve(stdout));
  });
}

/** from: the old name of a renamed note. */
export type SyncFile = { path: string; state: string; from?: string };
export type SyncStatus = { branch: string | null; upstream: string | null; ahead: number; behind: number; files: SyncFile[] };

// Git reports an unstaged move as two independent changes. Keep the pairing across restarts.
const movesPath = (root: string) => path.join(root, '.local', 'safe-room', 'moves.json');
type Move = { from: string; to: string };

async function moves(root: string): Promise<Move[]> {
  try {
    const records: Move[] = JSON.parse(await readFile(movesPath(root), 'utf8'));
    return records.filter(m => inVault(m.from) && inVault(m.to));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function rememberMove(root: string, from: string, to: string) {
  const records = await moves(root);
  const tracked = await git(root, ['--literal-pathspecs', 'ls-files', '-z', '--', from]);
  const original = tracked ? from : records.find(m => m.to === from)?.from;
  if (!original) return;
  const next = records.filter(m => m.to !== from && m.to !== to && m.from !== from);
  if (original !== to) next.push({ from: original, to });
  await saveMoves(root, next);
}

async function saveMoves(root: string, next: Move[]) {
  const file = movesPath(root);
  if (!next.length) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file + '.tmp', JSON.stringify(next));
  await rename(file + '.tmp', file);
}

/** Branch, distance to its upstream and the changed vault notes (other changes in the repo are left out). */
export async function status(root: string): Promise<SyncStatus> {
  const entries = (await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0');
  const ask = (args: string[]) => git(root, args).then(out => out.trim(), () => null);
  const branch = await ask(['symbolic-ref', '--short', '-q', 'HEAD']);
  const upstream = branch && await ask(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const [ahead = 0, behind = 0] = upstream ? ((await ask(['rev-list', '--left-right', '--count', 'HEAD...@{u}'])) ?? '').split(/\s+/).map(Number) : [];
  const files: SyncFile[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    const from = code[0] === 'R' || code[0] === 'C' ? entries[++i] : undefined; // the next field is the old name
    if (!inVault(file) || (from && !inVault(from))) continue;
    const state = code === '??' || code === ' A' ? '새 문서' : code.includes('D') ? '삭제' : code[0] === 'R' ? '이름 바꿈' : '수정';
    files.push({ path: file, state, ...(code[0] === 'R' && from ? { from } : {}) });
  }
  for (const move of await moves(root)) {
    const old = files.find(f => f.path === move.from && f.state === '삭제');
    const fresh = files.find(f => f.path === move.to && f.state === '새 문서');
    if (!old || !fresh) continue;
    files.splice(files.indexOf(old), 1);
    fresh.from = old.path;
    fresh.state = '이름 바꿈';
  }
  return { branch, upstream: upstream || null, ahead: ahead || 0, behind: behind || 0, files };
}

/** Fast-forward only: a diverged branch is refused, never merged or rebased here. */
export async function pull(root: string): Promise<string> {
  return (await git(root, ['pull', '--ff-only'], 120_000)).trim() || '최신 상태';
}

/** Commits only the given vault notes; whatever else is staged or changed stays out of the commit. */
export async function commit(root: string, message: string, paths: string[]): Promise<string> {
  const files = (await status(root)).files;
  const changed = new Set(files.map(f => f.path));
  const chosen = paths.length ? paths : [...changed];
  if (!chosen.length) throw new GitError('커밋할 문서 변경이 없음');
  for (const p of chosen) if (!changed.has(p)) throw new GitError(`바뀌지 않았거나 문서가 아님: ${p}`);
  if (!message.trim()) throw new GitError('커밋 메시지가 비어 있음');
  const selected = files.filter(f => chosen.includes(f.path));
  const sources = selected.flatMap(f => f.from ? [f.from] : []);
  const added = selected.filter(f => f.state === '새 문서' || f.from).map(f => f.path);
  if (added.length) await git(root, ['--literal-pathspecs', 'add', '--intent-to-add', '--', ...added]);
  await git(root, ['--literal-pathspecs', 'commit', '--only', '-m', message.trim(), '--', ...chosen, ...sources]);
  if (sources.length) {
    const records = await moves(root);
    const pending = records.filter(m => !sources.includes(m.from));
    if (pending.length !== records.length) {
      await saveMoves(root, pending).catch(() => {
        throw new GitError('커밋은 완료됐지만 이름 변경 기록 정리에 실패했습니다. Git 상태를 확인하세요.');
      });
    }
  }
  return (await git(root, ['log', '-1', '--format=%h %s'])).trim();
}

export async function push(root: string): Promise<string> {
  const out = await git(root, ['push'], 120_000);
  return out.trim() || '푸시 완료';
}
