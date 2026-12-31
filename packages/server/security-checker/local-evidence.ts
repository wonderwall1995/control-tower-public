// Harness verification records of local checkouts, matched by verified content rather than HEAD (DEC-0071):
// verify usually runs before the commit, so the recorded HEAD is normally the parent of the commit that was checked.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LocalEvidence, LocalRecord } from '@control-tower/shared/security-checker.ts';

/** The harness's own exclusions. A record with any other list could be widened until it matches, so it is not accepted. */
const EXCLUDES = ['docs/ai/handoff.md', 'docs/ai/verification.json', 'docs/ai/tasks'];

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) => new Promise<string>((ok, fail) =>
  execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { env: { ...process.env, ...env }, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    (error, out) => error ? fail(error) : ok(out.trim())));

/** The harness `content_tree` of a commit. New Git objects go to a temporary folder, so the repository is not changed. */
export async function contentTree(checkout: string, commit: string): Promise<string> {
  const objects = await git(checkout, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']);
  const tmp = await mkdtemp(path.join(tmpdir(), 'sc-tree-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index'), GIT_OBJECT_DIRECTORY: tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    await git(checkout, ['read-tree', commit], env);
    await git(checkout, ['rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', ...EXCLUDES.map(p => ':(top)' + p)], env);
    return await git(checkout, ['write-tree'], env);
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

type Raw = { schema_version?: unknown; time_utc?: unknown; head?: unknown; content_tree?: unknown; content_tree_excludes?: unknown; checks?: unknown };
async function readRecord(checkout: string): Promise<Raw | null> {
  const file = path.join(checkout, 'docs/ai/verification.json');
  try {
    if ((await stat(file)).size > 1024 * 1024) return null;
    const raw = JSON.parse(await readFile(file, 'utf8')) as Raw | null;
    return raw?.schema_version === 1 && Array.isArray(raw.checks) && typeof raw.time_utc === 'string' && Number.isFinite(Date.parse(raw.time_utc)) ? raw : null;
  } catch { return null; }
}

function outcome(checks: unknown[], name: string): LocalRecord['security'] {
  const found = checks.filter((c): c is { result?: unknown; exit_code?: unknown } => (c as { name?: unknown } | null)?.name === name);
  if (found.length !== 1) return 'none';
  const { result, exit_code } = found[0]!;
  return result === 'passed' && exit_code === 0 ? 'passed' : result === 'failed' ? 'failed' : 'incomplete';
}

const isRepo = (url: string, repo: string) =>
  /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url)?.[1]?.toLowerCase() === repo.toLowerCase();

/** The folder itself when it is a checkout of `repo`. */
export const checkoutOf = (folder: string, repo: string) =>
  git(folder, ['remote', 'get-url', 'origin']).then(url => isRepo(url, repo) ? folder : null, () => null);

/** Records of every local checkout (linked worktrees included) of `repo`, compared with one commit. */
export async function localEvidence(roots: string[], repo: string, commit: string): Promise<LocalEvidence> {
  if (!/^[a-f0-9]{40}$/.test(commit)) return { state: 'no-checkout', records: [] };
  const own: string[] = [];
  for (const root of roots) if (await checkoutOf(root, repo)) own.push(root);
  if (!own.length) return { state: 'no-checkout', records: [] };
  let tree: string | null = null;
  const folders = new Set<string>();
  for (const root of own) {
    const list = await git(root, ['worktree', 'list', '--porcelain']).catch(() => '');
    for (const line of list.split('\n')) if (line.startsWith('worktree ')) folders.add(path.resolve(line.slice(9).trim()));
    tree ??= await contentTree(root, commit).catch(() => null);
  }
  const records: LocalRecord[] = [];
  for (const folder of folders) {
    const raw = await readRecord(folder);
    if (!raw) continue;
    const comparable = typeof raw.content_tree === 'string' && JSON.stringify(raw.content_tree_excludes) === JSON.stringify(EXCLUDES);
    records.push({
      folder: path.basename(folder), time: new Date(raw.time_utc as string).toISOString(),
      match: !tree || !comparable ? 'unknown' : raw.content_tree === tree ? 'same' : raw.head === commit ? 'head-only' : 'other',
      security: outcome(raw.checks as unknown[], 'required security scans'), audit: outcome(raw.checks as unknown[], 'dependency audit'),
    });
  }
  records.sort((a, b) => b.time.localeCompare(a.time));
  return { state: tree ? 'compared' : 'commit-missing', records };
}
