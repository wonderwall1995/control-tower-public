import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { open, readdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

const exec = promisify(execFile);
export const projectIds = ['test-architect', 'api-factory'] as const;
import type { Project, Task, Verification } from '@control-tower/shared/projects.ts';
export type { Project, Task, Verification };

async function text(file: string) {
  const handle = await open(file, 'r');
  try {
    if ((await handle.stat()).size > 1024 * 1024) throw new Error('too large');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
export function parseTask(raw: string, number: number): Task {
  return { number, title: raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? `REQ-${number}`,
    status: raw.match(/^- 상태:\s*(.+)$/m)?.[1]?.trim() ?? '미기록' };
}
export function parseVerification(raw: string): Verification {
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== 'object') throw new Error('invalid report');
  const value = data as Record<string, unknown>;
  if (value.schema_version !== 1 || !Array.isArray(value.checks)) throw new Error('invalid report');
  return { time: typeof value.time_utc === 'string' ? value.time_utc : null,
    head: typeof value.head === 'string' ? value.head : null,
    checks: value.checks.map((c: unknown) => {
      if (!c || typeof c !== 'object' || !('name' in c) || !('result' in c) || typeof c.name !== 'string' || typeof c.result !== 'string') throw new Error('invalid check');
      return { name: c.name, result: c.result };
    }) };
}
/** Harness-connected repositories beside this one (REQ-0065). A linked worktree (`.git` is a file) is not its own project. */
export async function connectedProjects(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter(e => e.isDirectory() && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(e.name)
    && existsSync(path.join(root, e.name, '.harness/project.json')) && statSync(path.join(root, e.name, '.git'), { throwIfNoEntry: false })?.isDirectory())
    .map(e => e.name).sort();
}
/** ids: the folders to watch; only these names are read. */
export async function collectProject(id: string, root: string, ids: readonly string[] = projectIds): Promise<Project> {
  if (!ids.includes(id) || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id)) throw new Error('Unknown project');
  const project = path.join(root, id);
  const result: Project = { id, branch: null, head: null, changed: null, tasks: [], verification: null, issues: [] };
  const git = async (...args: string[]) => (await exec('git', ['--no-optional-locks', '-C', project, ...args], { timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.trim();
  try {
    const [branch, head, status] = await Promise.all([git('branch', '--show-current'), git('rev-parse', 'HEAD'), git('status', '--porcelain', '--untracked-files=normal')]);
    result.branch = branch || 'detached HEAD'; result.head = head; result.changed = status ? status.split('\n').length : 0;
  } catch { result.issues.push('Git 상태를 읽지 못했습니다. 경로·권한·초기 커밋을 확인하세요.'); }
  try {
    const dir = path.join(project, 'docs/ai/tasks');
    const entries = (await readdir(dir)).filter(name => /^REQ-\d+$/.test(name)).slice(0, 500);
    for (const entry of entries) {
      try { result.tasks.push(parseTask(await text(path.join(dir, entry, 'README.md')), Number(entry.slice(4)))); }
      catch { result.issues.push(`${entry} 기록을 읽지 못했습니다.`); }
    }
    result.tasks.sort((a, b) => b.number - a.number);
  } catch { result.issues.push('작업 목록이 없거나 읽을 수 없습니다.'); }
  try { result.verification = parseVerification(await text(path.join(project, 'docs/ai/verification.json'))); }
  catch { result.issues.push('자동 검증 기록이 없거나 형식이 올바르지 않습니다.'); }
  return result;
}
export async function collectAll(root: string, ids: readonly string[] = projectIds) {
  return { collectedAt: new Date().toISOString(), projects: await Promise.all(ids.map(id => collectProject(id, root, ids))) };
}
