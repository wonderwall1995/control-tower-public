import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GitHub } from '../../github.ts';
import type { FolderPreview, ScanSummary, ScriptRun, Step } from '@control-tower/shared/script-scan.ts';
import { tracked, scanDirectory } from './tracking.ts';
import { saveRun, listRuns } from './history.ts';
import { compare } from './advisories.ts';
import type { Feed } from '@control-tower/shared/security-checker.ts';
import { adapters } from './adapters.ts';
import { ReviewConflict } from '../reviews.ts';
import { folderPreview, snapshot } from './snapshot.ts';

export function execute(command: string, args: string[], cwd: string, signal: AbortSignal, allowed = [0]) {
  return new Promise<string>((resolve, reject) => {
    execFile(command, args, { cwd, signal, windowsHide: true, timeout: 600000, maxBuffer: 64 * 1024 * 1024 }, (error, out) => {
      if (!error || allowed.includes(Number(error.code))) resolve(out);
      else reject(new Error(error.killed ? '시간 초과 또는 중단' : error.code === 'ENOENT' ? '도구 미설치' : '실행 실패'));
    });
  });
}

async function secrets(run: ScriptRun, folder: string, signal: AbortSignal, step: Step) {
  const report = path.join(folder, '..', 'secrets.json');
  const config = path.join(folder, '..', 'rules.toml');
  await writeFile(config, '[extend]\nuseDefault = true\n');
  step.version = (await execute('gitleaks', ['version'], path.dirname(folder), signal)).trim();
  await execute('gitleaks', ['dir', folder, '--config', config, '--ignore-gitleaks-allow', '--gitleaks-ignore-path',
    path.dirname(folder), '--redact=100', '--no-banner', '--report-format=json', '--report-path', report], path.dirname(folder), signal, [0, 1]);
  const rows = JSON.parse(await readFile(report, 'utf8')) as { RuleID: string; File: string; StartLine: number }[];
  const files = new Map(run.files.map(f => [f.path, f]));
  for (const row of rows) {
    const file = path.relative(folder, row.File).replaceAll('\\', '/');
    if (!files.has(file) || !row.RuleID || !Number.isSafeInteger(row.StartLine)) throw new Error('검출 위치 확인 실패');
    run.findings.push({ tool: step.tool, rule: row.RuleID, file, line: row.StartLine });
  }
  for (const file of run.files) if (!file.excluded) file.checked.push(step.tool);
}

type Active = { run: ScriptRun; controller: AbortController };
const active = new Map<string, Active>();
export function summary(run: ScriptRun): ScanSummary {
  const { files, findings, ...rest } = run;
  return { ...rest, total: files.length, checked: files.filter(f => f.checked.length).length,
    excluded: files.filter(f => f.excluded).length, found: findings.length };
}

export function scriptScan(action: 'script-start' | 'script-status' | 'script-stop', root: string, account: string, repoId: number, repo: string,
  branch: string, client: GitHub, roots: string[], id?: string, external?: boolean, feeds?: () => Promise<Feed[]>, scope?: { head: string; excludedFolders: string[] }): Promise<ScanSummary | null>;
export function scriptScan(action: string, root: string, account: string, repoId: number, repo: string,
  branch: string, client: GitHub, roots: string[], id?: string, external?: boolean, feeds?: () => Promise<Feed[]>, scope?: { head: string; excludedFolders: string[] }): Promise<ScanSummary | null | ScanSummary[] | ScriptRun | FolderPreview>;
export async function scriptScan(action: string, root: string, account: string, repoId: number, repo: string,
  branch: string, client: GitHub, roots: string[], id?: string, external = false, feeds?: () => Promise<Feed[]>, scope?: { head: string; excludedFolders: string[] }) {
  const key = scanDirectory(path.join(root, String(repoId)), account);
  const job = active.get(key);
  if (action === 'script-history') return (await listRuns(key, job?.run)).map(summary);
  if (action === 'script-detail') return tracked(key, id!, job?.run);
  if (action === 'script-stop') {
    if (job && job.run.id === id) job.controller.abort();
    return job ? summary(job.run) : null;
  }
  if (action === 'script-status') {
    if (job) return summary(job.run);
    const latest = (await listRuns(key))[0];
    return latest ? summary(latest) : null;
  }
  if (job && action !== 'script-folders') return summary(job.run);
  const target = await client.rest<{ commit: { sha: string } }>('/repos/' + repo + '/branches/' + encodeURIComponent(branch));
  const head = target.commit.sha;
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('커밋 확인 실패');
  if (scope && head !== scope.head) throw new ReviewConflict();
  const run: ScriptRun = { id: randomUUID(), repo, head, branch, time: new Date().toISOString(), state: 'running',
    excludedFolders: scope?.excludedFolders, steps: [], files: [], findings: [] };
  if (action === 'script-folders') return folderPreview(client, roots, run);
  const existing = active.get(key);
  if (existing) return summary(existing.run);
  const controller = new AbortController();
  active.set(key, { run, controller });
  try { await saveRun(key, run); }
  catch (error) { active.delete(key); throw error; }
  void perform(key, client, roots, run, controller.signal, external, feeds).finally(() => active.delete(key));
  return summary(run);
}

async function perform(key: string, client: GitHub, roots: string[], run: ScriptRun, signal: AbortSignal, external: boolean, feeds?: () => Promise<Feed[]>) {
  let work: string | undefined;
  const step = async (tool: string, task: (step: Step) => Promise<void>) => {
    signal.throwIfAborted();
    const row: Step = { tool, state: 'running' };
    run.steps.push(row);
    try { await task(row); if (row.state === 'running') row.state = 'done'; }
    catch (error) {
      row.state = 'failed';
      row.detail = error instanceof Error && ['시간 초과 또는 중단', '도구 미설치', '저장소 파일 목록이 잘렸습니다.'].includes(error.message)
        ? error.message : '검사 또는 결과 처리 실패';
    }
    signal.throwIfAborted();
    return row.state === 'done';
  };
  try {
    work = await mkdtemp(path.join(tmpdir(), 'sc-script-'));
    const folder = path.join(work, 'files');
    await mkdir(folder);
    if (!await step('파일 수집', () => snapshot(client, roots, run, folder, signal))) throw new Error();
    await step('Gitleaks', row => secrets(run, folder, signal, row));
    await adapters(run, folder, signal, step, external);
    if (feeds) await step('공개 공지 대조', async row => compare(run, folder, await feeds(), row));
    run.state = run.steps.some(s => s.state !== 'done') || run.files.some(f => f.excluded && !f.excluded.startsWith('사용자 지정 제외 · ')) ? 'partial' : 'done';
  } catch { run.state = signal.aborted ? 'cancelled' : 'failed'; }
  finally {
    if (work) await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => { run.state = 'failed'; });
    run.ended = new Date().toISOString();
    try {
      await saveRun(key, run);
    } catch { run.state = 'failed'; }
  }
}
