import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GitHub } from '../../github.ts';
import { parentFolders, type FolderPreview, type ScriptRun } from '@control-tower/shared/script-scan.ts';
import { checkoutOf } from '../local-evidence.ts';

type Entry = { path: string; mode: string; sha: string; size: number };
const git = (folder: string, args: string[], signal: AbortSignal) => new Promise<Buffer>((resolve, reject) => {
  execFile('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', folder, ...args],
    { encoding: 'buffer', signal, timeout: 60000, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    (error, out) => error ? reject(error) : resolve(out));
});

async function localTree(roots: string[], run: ScriptRun, signal: AbortSignal) {
  for (const folder of roots) {
    signal.throwIfAborted();
    if (!await checkoutOf(folder, run.repo)) continue;
    const output = await git(folder, ['ls-tree', '-rlz', run.head], signal).catch(() => null);
    if (!output) continue;
    const entries = output.toString().split('\0').filter(Boolean).map(row => {
      const tab = row.indexOf('\t');
      const [mode, , sha, size] = row.slice(0, tab).split(/\s+/);
      return { mode, sha, size: Number(size), path: row.slice(tab + 1) };
    });
    return { entries, read: (sha: string) => git(folder, ['cat-file', 'blob', sha], signal) };
  }
}

function safeFile(name: string) {
  return name.split('/').every(part => part && !/^[.]{1,2}$|^\.git$|[\\:*?"<>|\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));
}

async function tree(client: GitHub, roots: string[], run: ScriptRun, signal: AbortSignal) {
  const api = '/repos/' + run.repo + '/git/';
  const local = await localTree(roots, run, signal);
  run.source = local ? '로컬 Git' : 'GitHub';
  const remote = local ? undefined : await client.rest<{ truncated: boolean; tree: Entry[] }>(api + 'trees/' + run.head + '?recursive=1');
  if (remote?.truncated) throw new Error('저장소 파일 목록이 잘렸습니다.');
  const entries = local?.entries ?? remote!.tree.filter(e => e.mode !== '040000');
  return { local, entries, api };
}

export async function folderPreview(client: GitHub, roots: string[], run: ScriptRun): Promise<FolderPreview> {
  const { entries } = await tree(client, roots, run, new AbortController().signal);
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const part of parentFolders(entry.path)) {
      counts.set(part, (counts.get(part) ?? 0) + 1);
    }
  }
  return { head: run.head, branch: run.branch, folders: [...counts].map(([path, count]) => ({ path, count })) };
}

export async function snapshot(client: GitHub, roots: string[], run: ScriptRun, folder: string, signal: AbortSignal) {
  const { local, entries, api } = await tree(client, roots, run, signal);
  const excluded = new Set(run.excludedFolders);
  const seen = new Set<string>();
  let bytes = 0;
  for (const entry of entries) {
    signal.throwIfAborted();
    const file = { path: entry.path, checked: [] as string[], excluded: '수집 대기' };
    run.files.push(file);
    const omitted = parentFolders(entry.path).find(name => excluded.has(name));
    if (omitted) { file.excluded = '사용자 지정 제외 · ' + omitted; continue; }
    if (!/^100(644|755)$/.test(entry.mode)) { file.excluded = '링크 또는 하위 저장소'; continue; }
    if (!safeFile(entry.path) || seen.has(entry.path.toLowerCase())) { file.excluded = '경로 충돌 또는 미지원'; continue; }
    if (!Number.isSafeInteger(entry.size) || entry.size > 16 * 1024 * 1024 || bytes + entry.size > 512 * 1024 * 1024) {
      file.excluded = '파일 또는 전체 용량 한도'; continue;
    }
    if (!/^[a-f0-9]{40}$/.test(entry.sha)) { file.excluded = '객체 ID 오류'; continue; }
    const raw = local ? await local.read(entry.sha) : await client.rest<{ encoding: string; content: string }>(api + 'blobs/' + entry.sha)
      .then(blob => {
        if (blob.encoding !== 'base64') throw new Error('GitHub 파일 형식 오류');
        return Buffer.from(blob.content, 'base64');
      });
    signal.throwIfAborted();
    if (raw.length !== entry.size || createHash('sha1').update('blob ' + raw.length + '\0').update(raw).digest('hex') !== entry.sha)
      throw new Error('Git 파일 검증 실패');
    if (raw.toString('utf8', 0, 64).startsWith('version https://git-lfs.github.com/spec/v1')) { file.excluded = 'Git LFS 포인터'; continue; }
    if (raw.includes(0)) { file.excluded = '바이너리'; continue; }
    const output = path.join(folder, entry.path);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, raw, { flag: 'wx', mode: 0o600 });
    bytes += raw.length;
    seen.add(entry.path.toLowerCase());
    file.excluded = '';
  }
}
