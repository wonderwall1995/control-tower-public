// RD capture history (REQ-0085). Product repositories are only read; copies stay in this PC's Git-ignored .local/rd.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseScreenRecord, type ScreenRecord } from '@wonderwall1995/control-tower-rd';
import type { CaptureKind, CaptureList, CaptureMeta, CollectResult } from '@control-tower/shared/rd.ts';

const exec = promisify(execFile);
const CAPTURES = 'qa-captures';
const MAX_RECORD = 50 * 1024 * 1024, MAX_IMAGE = 30 * 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const PROJECT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
export const CAPTURE_ID = /^\d{17}-[0-9a-f]{12}$/;
const SCREEN = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,99}$/;

export class CaptureError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) { super(message); this.statusCode = statusCode; }
}

const git = async (dir: string, ...args: string[]) => (await exec('git', ['--no-optional-locks', '-C', dir, ...args], { timeout: 10_000, windowsHide: true })).stdout.trim();

/** A page address can carry tokens or ids in its query, fragment or user part; none of that is needed to compare. */
export function plainAddress(value: string): string {
  if (!URL.canParse(value)) return value.split(/[?#]/)[0]!;
  const url = new URL(value);
  url.username = url.password = url.search = url.hash = '';
  return url.href;
}

/** A regular file (never a link) up to the limit; null when it is absent. */
async function regular(file: string, limit: number): Promise<Buffer | null> {
  const info = await lstat(file).catch(() => null);
  if (!info) return null;
  if (!info.isFile()) throw new CaptureError('일반 파일이 아닙니다');
  if (info.size > limit) throw new CaptureError('파일이 너무 큽니다');
  return readFile(file);
}

export class CaptureStore {
  private dir: string;
  private projects: () => Promise<{ name: string; path: string }[]>;
  private writing: Promise<unknown> = Promise.resolve();
  constructor(dir: string, projects: () => Promise<{ name: string; path: string }[]>) { this.dir = dir; this.projects = projects; }

  /** One write at a time: collecting twice or a delete during a golden change must not interleave. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writing.then(work, work);
    this.writing = next.catch(() => undefined);
    return next;
  }
  private folder(project: string, id: string) {
    if (!PROJECT.test(project) || !CAPTURE_ID.test(id)) throw new CaptureError('잘못된 캡처 주소입니다.');
    return path.join(this.dir, 'captures', project, id);
  }
  private async golden(): Promise<Record<string, string>> {
    const text = await readFile(path.join(this.dir, 'golden.json'), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return '{}'; throw error; });
    return JSON.parse(text) as Record<string, string>;
  }
  private async saveGolden(value: Record<string, string>) {
    await mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, 'golden.json');
    await writeFile(file + '.tmp', JSON.stringify(value, null, 1) + '\n');
    await rename(file + '.tmp', file);
  }
  private async meta(project: string, id: string): Promise<CaptureMeta> {
    const text = await readFile(path.join(this.folder(project, id), 'meta.json'), 'utf8').catch(() => { throw new CaptureError('없는 캡처입니다.', 404); });
    return JSON.parse(text) as CaptureMeta;
  }

  async list(): Promise<CaptureList> {
    const root = path.join(this.dir, 'captures');
    const captures: CaptureMeta[] = [];
    for (const project of (await readdir(root).catch(() => [])).filter(name => PROJECT.test(name)))
      for (const id of (await readdir(path.join(root, project))).filter(name => CAPTURE_ID.test(name)))
        captures.push(await this.meta(project, id));
    captures.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
    const names = (await this.projects()).map(item => item.name);
    return { projects: [...new Set([...names, ...captures.map(item => item.project)])].sort(), captures, golden: await this.golden() };
  }

  /** Returns false when this exact capture is already kept. */
  private async keep(project: string, value: unknown, image: Buffer | null, from: { branch: string | null; commit: string | null; kind?: CaptureKind }): Promise<boolean> {
    const record: ScreenRecord = parseScreenRecord(value);
    const at = new Date(record.capturedAt);
    if (!SCREEN.test(record.name) || Number.isNaN(at.getTime())) throw new CaptureError('화면 이름 또는 캡처 시각이 올바르지 않습니다');
    if (image && !image.subarray(0, 8).equals(PNG)) throw new CaptureError('PNG 파일이 아닙니다');
    record.environment.url = plainAddress(record.environment.url);
    const body = JSON.stringify(record);
    const id = at.toISOString().replace(/\D/g, '') + '-' + createHash('sha256').update(body).digest('hex').slice(0, 12);
    const folder = this.folder(project, id);
    if (await lstat(folder).catch(() => null)) return false;
    const meta: CaptureMeta = { id, project, screen: record.name, kind: from.kind ?? (record.environment.userAgent.startsWith('appium ') ? 'app' : 'web'),
      capturedAt: at.toISOString(), collectedAt: new Date().toISOString(), branch: from.branch, commit: from.commit, image: image !== null };
    // Written aside and renamed, so a stopped collection never leaves half a capture in the list.
    const part = path.join(this.dir, 'part');
    await rm(part, { recursive: true, force: true });
    await mkdir(part, { recursive: true });
    await writeFile(path.join(part, 'record.json'), body);
    if (image) await writeFile(path.join(part, 'screen.png'), image);
    await writeFile(path.join(part, 'meta.json'), JSON.stringify(meta, null, 1) + '\n');
    await mkdir(path.dirname(folder), { recursive: true });
    await rename(part, folder);
    return true;
  }

  /** Copies qa-captures/ of the project and of its Git worktrees (a pull request is often checked out in one). */
  collect(project: string): Promise<CollectResult> {
    return this.exclusive(async () => {
      const found = (await this.projects()).find(item => item.name === project);
      if (!found) throw new CaptureError('연결된 프로젝트가 아닙니다.', 404);
      const result: CollectResult = { added: 0, known: 0, problems: [], warnings: [] };
      const checkouts = (await git(found.path, 'worktree', 'list', '--porcelain')).split(/\r?\n/).filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
      let seen = false;
      for (const checkout of checkouts) {
        const dir = path.join(checkout, CAPTURES);
        const info = await lstat(dir).catch(() => null);
        if (!info?.isDirectory()) continue; // absent, or a link to somewhere else
        seen = true;
        const label = path.basename(checkout);
        const [branch, commit, ignored, tracked] = await Promise.all([
          git(checkout, 'branch', '--show-current').catch(() => ''), git(checkout, 'rev-parse', 'HEAD').catch(() => ''),
          git(checkout, 'check-ignore', '-q', '--no-index', CAPTURES + '/x.json').then(() => true, () => false),
          git(checkout, 'ls-files', '--', CAPTURES).catch(() => '')]);
        if (tracked) result.warnings.push(`${label}: qa-captures/가 이미 Git에 올라가 있습니다. 화면 내용이 저장소로 공유됩니다.`);
        else if (!ignored) result.warnings.push(`${label}: qa-captures/가 .gitignore에 없어 실수로 커밋될 수 있습니다.`);
        for (const name of (await readdir(dir)).filter(name => name.endsWith('.json')).sort()) {
          try {
            const text = await regular(path.join(dir, name), MAX_RECORD);
            const added = await this.keep(project, JSON.parse(text!.toString('utf8')), await regular(path.join(dir, name.slice(0, -5) + '.png'), MAX_IMAGE), { branch: branch || null, commit: commit || null });
            result[added ? 'added' : 'known']++;
          } catch (error) {
            result.problems.push(`${label}/${name}: ${error instanceof SyntaxError ? 'JSON을 읽을 수 없습니다' : (error as Error).message}`);
          }
        }
      }
      if (!seen) result.problems.push('qa-captures/ 폴더가 없습니다. 제품 테스트에서 rustyCapture를 먼저 실행하세요.');
      return result;
    });
  }

  /** A frame drawn in Design, kept as one more candidate for the golden capture. */
  addDesign(project: string, record: unknown, image: Buffer): Promise<boolean> {
    return this.exclusive(async () => {
      const list = await this.list();
      if (!list.projects.includes(project)) throw new CaptureError('연결된 프로젝트가 아닙니다.', 404);
      return this.keep(project, record, image, { branch: null, commit: null, kind: 'design' });
    });
  }

  async record(project: string, id: string): Promise<string> {
    await this.meta(project, id);
    return readFile(path.join(this.folder(project, id), 'record.json'), 'utf8');
  }
  async image(project: string, id: string): Promise<Buffer> {
    if (!(await this.meta(project, id)).image) throw new CaptureError('스크린샷이 없는 캡처입니다.', 404);
    return readFile(path.join(this.folder(project, id), 'screen.png'));
  }

  setGolden(project: string, id: string, on: boolean): Promise<void> {
    return this.exclusive(async () => {
      const meta = await this.meta(project, id), golden = await this.golden(), key = `${project}/${meta.screen}`;
      if (on) golden[key] = id;
      else if (golden[key] === id) delete golden[key];
      await this.saveGolden(golden);
    });
  }
  remove(project: string, id: string): Promise<void> {
    return this.exclusive(async () => {
      const meta = await this.meta(project, id);
      if ((await this.golden())[`${project}/${meta.screen}`] === id) throw new CaptureError('Golden은 지울 수 없습니다. 먼저 Golden을 해제하세요.', 409);
      await rm(this.folder(project, id), { recursive: true });
    });
  }
}
