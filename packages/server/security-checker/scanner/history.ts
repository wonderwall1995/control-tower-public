import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ScriptRun } from '@control-tower/shared/script-scan.ts';

export async function saveRun(dir: string, run: ScriptRun) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, run.id + '.json');
  await writeFile(file + '.tmp', JSON.stringify(run), { mode: 0o600 });
  await rename(file + '.tmp', file);
}

export async function readRun(dir: string, id: string, active?: ScriptRun) {
  if (active?.id === id) return active;
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('검사 번호 오류');
  const run = JSON.parse(await readFile(path.join(dir, id + '.json'), 'utf8')) as ScriptRun;
  if (run.state === 'running') {
    run.state = 'cancelled';
    run.steps.push({ tool: '서버 재시작', state: 'failed', detail: '완료 기록 없음' });
  }
  return run;
}

export async function listRuns(dir: string, active?: ScriptRun) {
  const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const runs: ScriptRun[] = [];
  for (const file of files) {
    if (/^[a-f0-9-]{36}\.json$/.test(file)) runs.push(await readRun(dir, file.slice(0, -5), active));
  }
  return runs.sort((a, b) => b.time.localeCompare(a.time));
}
