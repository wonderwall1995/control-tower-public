import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Finding, ScriptRun, Treatment } from '@control-tower/shared/script-scan.ts';
import { listRuns, readRun } from './history.ts';

export const scanDirectory = (root: string, account: string) =>
  path.join(root, 'script', createHash('sha256').update(account).digest('hex'));

export function identity(item: Finding) {
  return createHash('sha256').update(JSON.stringify([item.tool, item.rule, item.file, item.package, item.installed, item.line])).digest('hex');
}

function comparable(run: ScriptRun, item: Finding) {
  const step = run.steps.find(s => s.tool === item.tool);
  return ['done', 'partial'].includes(run.state) && step?.state === 'done' &&
    !!run.files.find(f => f.path === item.file && f.checked.includes(item.tool));
}

export async function tracked(dir: string, id: string, active?: ScriptRun) {
  const run = await readRun(dir, id, active);
  const rows = await listRuns(dir, active);
  const previous = rows.find(row => row.time < run.time && row.branch === run.branch);
  const earlier = new Map(previous?.findings.map(f => [identity(f), f]));
  const current = new Set(run.findings.map(identity));
  const records = await Promise.all(run.findings.map(async item => {
    const key = identity(item);
    const treatment = await readFile(path.join(dir, 'treatments', key + '.json'), 'utf8')
      .then(raw => JSON.parse(raw) as Treatment).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
    const comparison = !previous ? '첫 검사' : earlier.has(key) ? '지속'
      : comparable(previous, item) && comparable(run, item) ? '신규' : '비교 불가';
    return { ...item, comparison, treatment };
  }));
  const missing = [...earlier].filter(([key]) => !current.has(key)).map(([, item]) => ({
    ...item, comparison: comparable(run, item) && comparable(previous!, item) && run.steps.find(s => s.tool === item.tool)?.version === previous!.steps.find(s => s.tool === item.tool)?.version && item.tool !== '공개 공지 대조'
      ? '해결 후보' : '비교 불가',
  }));
  return { ...run, findings: records, missing, previous: previous?.head };
}

export async function treat(dir: string, id: string, index: number, state: string, note: string) {
  const run = await readRun(dir, id);
  const item = run.findings[index];
  if (!item || !['done', 'partial'].includes(run.state)) throw new Error('검사 결과 확인 필요');
  const folder = path.join(dir, 'treatments');
  await mkdir(folder, { recursive: true });
  const temp = path.join(folder, randomUUID() + '.tmp');
  const record = { state, note, time: new Date().toISOString(), run: id };
  await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
  await rename(temp, path.join(folder, identity(item) + '.json'));
  return record;
}
