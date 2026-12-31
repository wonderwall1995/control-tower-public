// API Factory 대기열: 밀어넣기 입력 API가 받은 변경 신호를 쌓고, 사람이 실행하면 영향 분석 후 Claude Code 작업 명세를 만든다.
// 저장 위치는 Git 밖 <dir>(기본 .local/api-factory): queue/<id>.json, reports/<id>.json, jobs/<id>.md, records.db, targets.json.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { changeSources, type ChangeInput, type FactoryMark, type FactoryStatus, type QueueItem, type QueueStatus } from '@control-tower/shared/api-factory/queue.ts';
import type { LogStore } from '../logs.ts';
import type { ImpactReport } from './core/index.ts';
import { runAnalyze } from './cli/commands.ts';
import { loadProfile } from './runner/index.ts';
import { RecordStore } from './records/index.ts';
import { clonePath } from './pulls.ts';
import { generate, type Environment, type Worker } from './worker.ts';
import type { TestResult } from '@control-tower/shared/api-factory/queue.ts';

export class FactoryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const sha = /^[0-9a-f]{7,64}$/i;
const deliveryKey = /^[A-Za-z0-9._:-]{1,128}$/;
const repoName = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const line = (value: unknown, name: string, max: number) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new FactoryError(400, `${name} 형식이 올바르지 않습니다.`);
  return value;
};

/** 신뢰 경계: 외부(github-app·Hermes)가 보낸 값. 커밋 값은 git 인자로 쓰이므로 16진수만 받는다. */
export function validateChange(value: unknown): ChangeInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FactoryError(400, '변경 객체가 필요합니다.');
  const v = value as Record<string, unknown>;
  if (!changeSources.includes(v.source as never)) throw new FactoryError(400, `source는 ${changeSources.join('·')} 중 하나입니다.`);
  if (typeof v.deliveryId !== 'string' || !deliveryKey.test(v.deliveryId)) throw new FactoryError(400, 'deliveryId 형식이 올바르지 않습니다.');
  if (typeof v.repository !== 'string' || !repoName.test(v.repository) || v.repository.split('/').some(part => /^\.+$/.test(part))) throw new FactoryError(400, 'repository는 owner/name 형식입니다.');
  const ref = line(v.ref, 'ref', 200);
  if (ref.startsWith('-')) throw new FactoryError(400, 'ref 형식이 올바르지 않습니다.');
  for (const name of ['before', 'after']) if (typeof v[name] !== 'string' || !sha.test(v[name])) throw new FactoryError(400, `${name}는 커밋 해시입니다.`);
  if (v.prNumber !== undefined && (!Number.isSafeInteger(v.prNumber) || (v.prNumber as number) < 1)) throw new FactoryError(400, 'prNumber는 양의 정수입니다.');
  const members = v.members as { number?: unknown; head?: unknown; base?: unknown }[] | undefined;
  const included = v.included as unknown[] | undefined;
  if (included !== undefined && (!Array.isArray(included) || included.length > 50 || included.some(n => !Number.isSafeInteger(n) || (n as number) < 1))) throw new FactoryError(400, 'included 형식이 올바르지 않습니다.');
  if (members !== undefined && (!Array.isArray(members) || members.length > 20 || members.some(m => !Number.isSafeInteger(m?.number) || (m.number as number) < 1 || typeof m.head !== 'string' || !sha.test(m.head)))) {
    throw new FactoryError(400, 'members 형식이 올바르지 않습니다.');
  }
  return {
    source: v.source as ChangeInput['source'], deliveryId: v.deliveryId, repository: v.repository, ref,
    before: (v.before as string).toLowerCase(), after: (v.after as string).toLowerCase(),
    ...(v.prNumber === undefined ? {} : { prNumber: v.prNumber as number }),
    ...(v.title === undefined ? {} : { title: line(v.title, 'title', 200) }),
    ...(v.author === undefined ? {} : { author: line(v.author, 'author', 100) }),
    ...(members === undefined ? {} : { members: members.map(m => ({ number: m.number as number, head: (m.head as string).toLowerCase(), ...(m.base === undefined ? {} : { base: line(m.base, 'base', 200) }) })) }),
    ...(included === undefined ? {} : { included: included as number[] }),
  };
}

const short = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max) : '';

/** Trust boundary: the row the page marks. The key is built here, never taken from the request. */
export function validateMark(value: unknown): { key: string; mark: Omit<FactoryMark, 'restarts' | 'updatedAt'> } {
  const v = (value ?? {}) as Record<string, unknown>;
  if (typeof v.repository !== 'string' || !repoName.test(v.repository) || v.repository.split('/').some(part => /^\.+$/.test(part))) throw new FactoryError(400, 'repository는 owner/name 형식입니다.');
  const prNumber = Number.isSafeInteger(v.prNumber) && (v.prNumber as number) > 0 ? v.prNumber as number : undefined;
  const itemId = typeof v.itemId === 'string' && /^[0-9a-f]{24}$/.test(v.itemId) ? v.itemId : undefined;
  if (!prNumber && !itemId) throw new FactoryError(400, 'prNumber 또는 itemId가 필요합니다.');
  if (typeof v.head !== 'string' || !sha.test(v.head) || typeof v.passed !== 'boolean') throw new FactoryError(400, 'head·passed 형식이 올바르지 않습니다.');
  return { key: prNumber ? `${v.repository}#${prNumber}` : `item:${itemId}`,
    mark: { repository: v.repository, ...(prNumber ? { prNumber } : {}), head: v.head, passed: v.passed, title: short(v.title, 200), author: short(v.author, 100), base: short(v.base, 200) } };
}

/**
 * targets.json 한 항목. 경로는 control-tower 루트 기준 또는 절대.
 * profile: 관측 프로필. 있으면 기록 DB 대상 이름을 프로필 이름으로 등록해 observe(--profile)와 같은 이름을 쓴다.
 * observed: 영향 분석에 함께 쓸 관측 지도(map.json). 없으면 명세 경로만 보고 나머지는 미해결로 남는다.
 */
type Target = { repo: string; target: string; profile?: string; observed?: string[] };

const isTarget = (t: unknown): t is Target => {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
  const v = t as Record<string, unknown>;
  return typeof v.repo === 'string' && !!v.repo && typeof v.target === 'string' && !!v.target &&
    (v.profile === undefined || typeof v.profile === 'string') &&
    (v.observed === undefined || (Array.isArray(v.observed) && v.observed.every(file => typeof file === 'string')));
};

/** 응답·공통 로그에 로컬 절대 경로를 남기지 않는다. 아는 경로는 이름표로, 그 밖의 절대 경로는 <경로>로 바꾼다. */
export function redact(message: string, paths: Record<string, string>) {
  let text = message;
  const known = Object.entries(paths).filter(([, value]) => value).sort((a, b) => b[1].length - a[1].length);
  for (const [label, value] of known) for (const form of new Set([value, value.replaceAll('\\', '/')])) text = text.replaceAll(form, label);
  // POSIX는 로컬 파일 뿌리로 시작할 때만 가린다(/api/a 같은 URL 경로는 둔다). /c/는 Git Bash 표기.
  return text.replace(/[A-Za-z]:[\\/][^\s'"`]*/g, '<경로>')
    .replace(/(^|[\s'"`(])\/(?:home|Users|tmp|var|mnt|opt|root|private|srv|[a-zA-Z])\/[^\s'"`]*/g, '$1<경로>');
}

/** 대상 경로가 Git 저장소인지(빈 폴더나 오타 경로는 없음으로 본다). worktree의 .git 파일도 받는다. */
const isRepo = (repo: string) => existsSync(path.join(repo, '.git'));

export class FactoryQueue {
  /** 작업 폴더. 수동 실행의 클론과 작업 명세가 여기 있다. */
  get workDir() { return this.dir; }
  private chain: Promise<unknown> = Promise.resolve();
  // Test generation takes minutes: its own line, one at a time, so the queue stays usable meanwhile.
  private work: Promise<unknown> = Promise.resolve();
  private readonly jobs = new Map<string, AbortController>();
  /** Keeps a generation in the common run history (REQ-0023). */
  private readonly record: (title: string, work: () => Promise<void>) => Promise<void>;
  private readonly dir: string;
  private readonly root: string;
  private readonly logs: LogStore;
  /** 공통 설정의 대상 목록(REQ-0027). 없으면(undefined) 예전처럼 <dir>/targets.json을 읽는다. */
  private readonly loadTargets: (() => Promise<Record<string, unknown> | undefined>) | undefined;
  /** REQ-0027 전 서버는 상대 경로를 control-tower의 상위 폴더 기준으로 풀었다. 두 기준이 서로 다른 곳을 가리키고 둘 다 있으면 고르지 않는다. */
  private readonly legacyRoot: string | undefined;
  /** root: control-tower 루트. 대상의 상대 경로 기준. */
  constructor(dir: string, root: string, logs: LogStore, options: { loadTargets?: () => Promise<Record<string, unknown> | undefined>; legacyRoot?: string; record?: (title: string, work: () => Promise<void>) => Promise<void> } = {}) {
    this.record = options.record ?? ((_title, work) => work());
    this.dir = dir; this.root = root; this.logs = logs; this.loadTargets = options.loadTargets; this.legacyRoot = options.legacyRoot;
  }

  /** 대상의 경로: 절대 경로는 그대로, 상대 경로는 control-tower 기준. 예전 기준에만 있으면 그쪽, 양쪽에 다 있으면 오류(합치거나 고르지 않음). */
  where(file: string): string {
    const here = path.resolve(this.root, file);
    if (path.isAbsolute(file) || !this.legacyRoot) return here;
    const before = path.resolve(this.legacyRoot, file);
    if (before === here) return here;
    const [hereExists, beforeExists] = [existsSync(here), existsSync(before)];
    if (hereExists && beforeExists) throw new Error(`상대 경로 ${file}가 control-tower 기준과 예전 기준(상위 폴더) 양쪽에 있어 어느 쪽인지 정하지 않았습니다. 절대 경로로 적어 주세요.`);
    return beforeExists ? before : here;
  }

  // 쓰기는 한 번에 하나: 같은 항목을 두 번 실행하거나 상태가 섞이지 않게.
  private serial<T>(work: () => Promise<T>): Promise<T> { const run = this.chain.then(work); this.chain = run.catch(() => undefined); return run; }
  private file(id: string) { if (!/^[0-9a-f]{24}$/.test(id)) throw new FactoryError(404, '없는 항목'); return path.join(this.dir, 'queue', `${id}.json`); }

  private async save(item: QueueItem) {
    await mkdir(path.join(this.dir, 'queue'), { recursive: true });
    const file = this.file(item.id);
    await writeFile(file + '.tmp', JSON.stringify(item, null, 2), 'utf8');
    await rename(file + '.tmp', file);
  }

  private async read(id: string): Promise<QueueItem> {
    try { return JSON.parse(await readFile(this.file(id), 'utf8')) as QueueItem; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new FactoryError(404, '없는 항목'); throw error; }
  }

  private async log(item: QueueItem, event: string, level: 'info' | 'warning' | 'error', message: string) {
    try {
      await this.logs.append({ project: 'api-factory', source: 'api-factory', kind: 'task', level, event, message, occurredAt: new Date().toISOString(),
        externalId: `${item.id}:${event}:${item.updatedAt}`, context: { taskId: item.id, deliveryId: item.deliveryId, repository: item.repository, ref: item.ref, status: item.status } });
    } catch (error) { console.error('api-factory 로그 기록 실패', error); }
  }

  /** 명세에 적는 경로: control-tower 안이면 상대 경로(명령을 control-tower에서 실행), 밖이면 절대 경로. */
  private shown(file: string) { const rel = path.relative(this.root, file); return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/'); }

  /** 형식이 틀린 항목은 invalid로 따로 돌려주고 나머지 대상은 계속 쓴다. 파일 자체를 못 읽으면 invalid = ['targets.json']. */
  async targets(): Promise<{ targets: Record<string, Target>; invalid: string[] }> {
    let raw: unknown = await this.loadTargets?.();
    if (raw === undefined) try { raw = JSON.parse(await readFile(path.join(this.dir, 'targets.json'), 'utf8')); }
    catch (error) { return { targets: {}, invalid: (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : ['targets.json'] }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { targets: {}, invalid: ['targets.json'] };
    const targets: Record<string, Target> = {}, invalid: string[] = [];
    for (const [name, value] of Object.entries(raw)) if (isTarget(value)) targets[name] = value; else invalid.push(name);
    return { targets, invalid };
  }

  /** 같은 source·deliveryId는 한 번만 쌓는다(재전송 안전). */
  enqueue(input: ChangeInput): Promise<{ inserted: boolean; item: QueueItem }> {
    return this.serial(async () => {
      const id = createHash('sha256').update(`${input.source}\n${input.deliveryId}`).digest('hex').slice(0, 24);
      try {
        const item = await this.read(id);
        if (item.repository !== input.repository) throw new FactoryError(409, `같은 신호 번호가 다른 저장소(${item.repository})에 이미 있습니다.`);
        return { inserted: false, item };
      } catch (error) { if (!(error instanceof FactoryError) || error.status !== 404) throw error; }
      const now = new Date().toISOString();
      const item: QueueItem = { ...input, schemaVersion: 1, id, status: 'queued', receivedAt: now, updatedAt: now };
      await this.save(item);
      await this.log(item, 'queue.received', 'info', `${item.repository} ${item.ref} ${item.before.slice(0, 8)}..${item.after.slice(0, 8)} 대기열에 받음 (${item.source})`);
      return { inserted: true, item };
    });
  }

  /** 읽지 못한 항목 파일은 broken으로 따로 모으고(손대지 않음) 정상 항목은 계속 처리한다. */
  async scan(): Promise<{ items: QueueItem[]; broken: string[] }> {
    let names: string[] = [];
    try { names = (await readdir(path.join(this.dir, 'queue'))).filter(name => name.endsWith('.json')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const items: QueueItem[] = [], broken: string[] = [];
    for (const name of names) {
      try {
        const item = await this.read(name.slice(0, -5));
        if (item?.id !== name.slice(0, -5) || !['queued', 'running', 'ready', 'failed'].includes(item.status) || typeof item.receivedAt !== 'string') throw new Error();
        items.push(item);
      } catch { broken.push(name); }
    }
    return { items: items.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)), broken };
  }

  /** What people marked on the belt. A broken file throws: reading it as empty would let the next mark wipe it. */
  async marks(): Promise<Record<string, FactoryMark>> {
    try { return JSON.parse(await readFile(path.join(this.dir, 'marks.json'), 'utf8')) as Record<string, FactoryMark>; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  }

  /** Pass, or take a Pass back (which counts as a restart). */
  setMark({ key, mark }: ReturnType<typeof validateMark>): Promise<FactoryMark> {
    return this.serial(async () => {
      const marks = await this.marks();
      const old = marks[key];
      const next = marks[key] = { ...mark, restarts: (old?.restarts ?? 0) + (old?.passed && !mark.passed ? 1 : 0), updatedAt: new Date().toISOString() };
      await mkdir(this.dir, { recursive: true });
      const file = path.join(this.dir, 'marks.json');
      await writeFile(file + '.tmp', JSON.stringify(marks, null, 2), 'utf8');
      await rename(file + '.tmp', file);
      return next;
    });
  }

  /** A finished item goes back to waiting; the belt shows that it was restarted. */
  reset(id: string): Promise<QueueItem> {
    return this.serial(async () => {
      const old = await this.read(id);
      if (old.status !== 'ready') throw new FactoryError(409, `완료된 항목만 되돌립니다(지금 ${old.status}).`);
      if (this.busyTests(old)) throw new FactoryError(409, '테스트를 만드는 중에는 되돌릴 수 없습니다.');
      const { tests: _tests, ...kept } = old;
      const item: QueueItem = { ...kept, status: 'queued', restarts: (old.restarts ?? 0) + 1, message: '재시작: 다시 실행 대기', updatedAt: new Date().toISOString() };
      await this.save(item);
      await this.log(item, 'run.reset', 'info', `${item.repository} 작업 대기로 되돌림(재시작 ${item.restarts}회)`);
      return item;
    });
  }

  /**
   * Back to the start: removes what these runs made (queue item, impact report, job spec, output folder) and the marks.
   * The records database keeps its history and the factory keeps its clone. `dryRun` only lists what would go.
   */
  clear(ids: string[], keys: string[], dryRun: boolean): Promise<{ files: string[]; marks: string[]; prs: string[] }> {
    return this.serial(async () => {
      const files: string[] = [], prs = new Set<string>();
      let targets: string[] = [];
      try { targets = await readdir(path.join(this.dir, 'outputs')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      for (const id of ids) {
        const item = await this.read(id); // also rejects anything that is not an item id
        if (item.status === 'running' || this.busyTests(item)) throw new FactoryError(409, '작업 중인 항목은 초기화할 수 없습니다.');
        // Every pull request this run covered: removing it sends all of them back to waiting.
        for (const n of item.members?.map(m => m.number) ?? (item.prNumber ? [item.prNumber] : [])) prs.add(`${item.repository}#${n}`);
        for (const file of [`queue/${id}.json`, `reports/${id}.json`, `jobs/${id}.md`, ...targets.map(t => `outputs/${t}/${id}`)]) {
          if (existsSync(path.join(this.dir, file))) files.push(file);
        }
      }
      const marks = await this.marks();
      const gone = keys.filter(k => marks[k]);
      if (!dryRun) {
        for (const file of files) await rm(path.join(this.dir, file), { recursive: true, force: true });
        if (gone.length) {
          for (const k of gone) delete marks[k];
          const file = path.join(this.dir, 'marks.json');
          await writeFile(file + '.tmp', JSON.stringify(marks, null, 2), 'utf8');
          await rename(file + '.tmp', file);
        }
      }
      return { files, marks: gone, prs: [...prs] };
    });
  }

  /** Where this item's commits are and which record target it belongs to. */
  private async place(item: QueueItem): Promise<{ repo: string; targetId: string }> {
    const { targets } = await this.targets();
    const clone = clonePath(this.dir, item.repository);
    const useClone = isRepo(clone) && (item.source === 'manual' || !targets[item.repository]);
    const configured = targets[item.repository];
    const repo = useClone ? clone : configured ? this.where(configured.repo) : '';
    if (!repo || !isRepo(repo)) throw new FactoryError(409, '로컬 저장소가 없습니다. 작업 대기로 되돌려 다시 실행하세요.');
    return { repo, targetId: configured?.target ?? item.repository.replace('/', '__') };
  }

  private busyTests(item: QueueItem) { return item.tests?.state === 'writing' || item.tests?.state === 'running'; }

  private setTests(id: string, state: NonNullable<QueueItem['tests']>['state'], message: string, result?: NonNullable<QueueItem['tests']>['result']) {
    return this.serial(async () => {
      const item: QueueItem = { ...await this.read(id), tests: { state, message, updatedAt: new Date().toISOString(), ...(result ? { result } : {}) } };
      await this.save(item);
      return item;
    });
  }

  /** Starts writing QA tests for a ready item and returns at once; the item's `tests` tells how far it is. */
  async startTests(id: string, input: { requirements: () => Promise<string>; env: Environment; worker: Worker }): Promise<QueueItem> {
    const controller = new AbortController();
    // Marked as in work before anything slow happens, so the belt never shows it finished in between.
    const started = await this.serial(async () => {
      const old = await this.read(id);
      if (old.status !== 'ready') throw new FactoryError(409, `분석이 끝난 항목만 테스트를 만듭니다(지금 ${old.status}).`);
      if (this.busyTests(old)) throw new FactoryError(409, '이미 테스트를 만드는 중입니다.');
      const item: QueueItem = { ...old, tests: { state: 'writing', message: '차례를 기다리는 중', updatedAt: new Date().toISOString() } };
      await this.save(item);
      this.jobs.set(id, controller);
      return item;
    });
    const { signal } = controller;
    this.work = this.work.then(async () => {
      try {
        if (signal.aborted) throw new Error('취소함');
        await this.record(`${started.repository} ${started.ref} 테스트 생성`, async () => {
          const { repo, targetId } = await this.place(started);
          const result = await generate({ repo, before: started.before, after: started.after, out: path.join(this.dir, 'outputs', targetId, id), env: input.env,
            worker: input.worker, signal, requirements: await input.requirements(), progress: async (message, state) => { await this.setTests(id, state, message); } });
          const item = await this.setTests(id, 'done', resultMessage(result), result);
          await this.log(item, 'tests.done', result.failed || result.broken || result.runError || result.warnings ? 'warning' : 'info', item.tests!.message);
        });
      } catch (error) {
        const reason = signal.aborted ? '사람이 취소함' : redact((error as Error).message, { '<공장 폴더>': this.dir }).slice(0, 500);
        const item = await this.setTests(id, 'failed', reason);
        await this.log(item, signal.aborted ? 'tests.canceled' : 'tests.failed', signal.aborted ? 'warning' : 'error', item.tests!.message);
      } finally { this.jobs.delete(id); }
    }).catch(error => console.error('api-factory 테스트 생성 기록 실패', (error as Error).message));
    return started;
  }

  /** Stops a waiting or running generation: its agent process and containers end with it. */
  async cancel(id: string): Promise<QueueItem> {
    const item = await this.read(id);
    const job = this.jobs.get(id);
    if (!job || !this.busyTests(item)) throw new FactoryError(409, '만드는 중인 테스트가 없습니다.');
    job.abort();
    return this.setTests(id, item.tests!.state, '취소하는 중');
  }

  /** Server shutdown: stop what is running and wait for it. */
  async stop() { for (const job of this.jobs.values()) job.abort(); await this.work; }

  /** Resolves when no test generation is left (tests, shutdown). */
  async idle() { await this.work; }

  /** The files of one item's generated tests, for the page. Raw logs and the database dump stay on disk only. */
  async testFiles(id: string): Promise<{ name: string; content: string }[]> {
    const item = await this.read(id);
    const outputs = path.join(this.dir, 'outputs');
    let targets: string[] = [];
    try { targets = await readdir(outputs); } catch { /* none yet */ }
    const root = targets.map(t => path.join(outputs, t, item.id)).find(dir => existsSync(dir));
    if (!root) return [];
    const names = (await readdir(root, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
      .filter(name => !name.startsWith('history/') && !name.endsWith('run.log') && !name.endsWith('db-schema.sql'));
    // Tests first, then the notes they were written from.
    names.sort((a, b) => Number(!a.startsWith('tests/')) - Number(!b.startsWith('tests/')) || a.localeCompare(b));
    return Promise.all(names.slice(0, 60).map(async name => ({ name, content: (await readFile(path.join(root, name), 'utf8')).slice(0, 200_000) })));
  }

  async list(): Promise<QueueItem[]> { return (await this.scan()).items; }

  async status(ingest: boolean): Promise<FactoryStatus> {
    const { items, broken } = await this.scan();
    const counts: Record<QueueStatus, number> = { queued: 0, running: 0, ready: 0, failed: 0 };
    for (const item of items) counts[item.status] += 1;
    const { targets, invalid } = await this.targets();
    const entries = Object.entries(targets);
    return { ingest, targets: entries.map(([name]) => name), missingTargets: entries.filter(([, t]) => { try { return !isRepo(this.where(t.repo)); } catch { return true; } }).map(([name]) => name),
      invalidTargets: invalid, brokenItems: broken,
      recordsDb: existsSync(path.join(this.dir, 'records.db')), counts, lastReceivedAt: items[0]?.receivedAt ?? null };
  }

  /**
   * 서버 시작 때 한 번: 이전 프로세스가 분석 도중 끝나 running으로 남은 항목을 failed로 돌려 다시 실행할 수 있게 한다.
   * 실행은 이 프로세스 안에서만 돌므로 시작 시점의 running은 모두 중단된 것이다.
   */
  recover(): Promise<number> {
    return this.serial(async () => {
      let count = 0;
      for (const stale of (await this.scan()).items.filter(item => item.status === 'running')) {
        const item: QueueItem = { ...stale, status: 'failed', message: '서버가 분석 도중 멈춰 중단됨. 다시 실행하세요.', updatedAt: new Date().toISOString() };
        await this.save(item);
        await this.log(item, 'run.interrupted', 'warning', item.message!);
        count += 1;
      }
      for (const stale of (await this.scan()).items.filter(item => this.busyTests(item))) {
        await this.save({ ...stale, tests: { state: 'failed', message: '서버가 만드는 도중 멈춰 중단됨. 다시 실행하세요.', updatedAt: new Date().toISOString() } });
        count += 1;
      }
      return count;
    });
  }

  /** 사람이 화면에서 실행: 영향 분석 → 보고서·기록 DB → Claude Code 작업 명세. 실패한 항목은 다시 실행할 수 있다. */
  run(id: string): Promise<QueueItem> {
    return this.serial(async () => {
      let item = await this.read(id);
      if (item.status !== 'queued' && item.status !== 'failed') throw new FactoryError(409, `이미 ${item.status} 상태입니다.`);
      const update = async (status: QueueStatus, message: string, extra: Partial<QueueItem> = {}) => {
        item = { ...item, ...extra, status, message, updatedAt: new Date().toISOString() };
        await this.save(item);
      };
      await update('running', '영향 분석 중');
      await this.log(item, 'run.started', 'info', `${item.repository} 영향 분석 시작`);
      let repo = '';
      const labels: Record<string, string> = { '<공장 폴더>': this.dir, '<control-tower>': this.root };
      try {
        const { targets, invalid } = await this.targets();
        // 수동 실행(REQ-0053)은 공장이 받은 클론을 쓴다: PR 커밋이 거기 있다. 설정한 대상이 있으면 이름·프로필·지도는 그대로 쓴다.
        const clone = clonePath(this.dir, item.repository);
        const useClone = isRepo(clone) && (item.source === 'manual' || !targets[item.repository]);
        const target = targets[item.repository] ?? (useClone ? { repo: clone, target: item.repository.replace('/', '__') } : undefined);
        if (!target) throw new Error(invalid.includes(item.repository) || invalid.includes('targets.json')
          ? `${item.repository}의 targets.json 항목 형식이 틀렸습니다(repo·target 필요).` : `${item.repository}의 로컬 저장소가 targets.json에 없습니다.`);
        repo = useClone ? clone : this.where(target.repo);
        labels['<대상 저장소>'] = repo;
        if (!isRepo(repo)) throw new Error(`${item.repository}의 로컬 저장소 경로가 없거나 Git 저장소가 아닙니다(targets.json 확인).`);
        const observed = (target.observed ?? []).map(file => this.where(file));
        observed.forEach((file, i) => { labels[`<관측 지도 ${i + 1}>`] = file; if (!existsSync(file)) throw new Error(`${item.repository}의 관측 지도 ${i + 1}번 파일이 없습니다(targets.json observed 확인).`); });
        const profilePath = target.profile ? this.where(target.profile) : undefined;
        if (profilePath) { labels['<프로필>'] = profilePath; if (!existsSync(profilePath)) throw new Error(`${item.repository}의 프로필 파일이 없습니다(targets.json profile 확인).`); }
        const profileName = profilePath ? loadProfile(profilePath).name : undefined;
        const db = path.join(this.dir, 'records.db');
        const warnings: string[] = [];
        // 기존 기록의 대상 이름은 바꾸지 않는다: 다르면 기존 이름으로 분석하고 경고만 남긴다.
        let targetName = profileName;
        if (profileName && existsSync(db)) {
          const store = RecordStore.open(db);
          try {
            const existing = store.getTarget(target.target);
            if (existing && existing.name !== profileName) {
              targetName = undefined;
              warnings.push(`기록 DB의 대상 ${target.target} 이름(${existing.name})이 프로필 이름(${profileName})과 다름. 기존 기록은 그대로 두었다. observe를 쓰려면 --target에 다른 id를 쓰거나 targets.json의 target을 프로필 이름으로 바꿔라.`);
            }
          } finally { store.close(); }
        }
        const maps = observed.map((file, i) => ({ file, label: `관측 지도 ${i + 1}`, rev: (JSON.parse(readFileSync(file, 'utf8')) as { rev?: unknown }).rev }));
        for (const m of maps) {
          if (typeof m.rev !== 'string') warnings.push(`${m.label}에 기준 커밋(rev)이 없어 분석 범위와 맞는지 알 수 없다.`);
          else if (![item.before, item.after].some(c => c.startsWith(m.rev as string) || (m.rev as string).startsWith(c))) warnings.push(`${m.label}의 기준 커밋 ${m.rev.slice(0, 12)}이 분석 범위(${item.before.slice(0, 8)}..${item.after.slice(0, 8)}) 양끝과 다르다. 오래된 지도면 연산이 빠지거나 틀릴 수 있다.`);
        }
        // shortcut: runAnalyze는 동기 git 호출이라 분석 동안 서버가 멈춘다. 대상이 커지면 작업자 프로세스로 옮긴다.
        const result = runAnalyze({ repo, base: item.before, head: item.after, observed,
          trigger: { kind: 'merge', ...(item.prNumber ? { prNumber: item.prNumber } : {}), ...(item.title ? { title: item.title } : {}) },
          record: { db, targetId: target.target, ...(targetName ? { targetName } : {}) } });
        await mkdir(path.join(this.dir, 'reports'), { recursive: true });
        await mkdir(path.join(this.dir, 'jobs'), { recursive: true });
        const report = path.join(this.dir, 'reports', `${item.id}.json`);
        await writeFile(report, result.json, 'utf8');
        await writeFile(path.join(this.dir, 'jobs', `${item.id}.md`), jobSpec(item, target, repo, report, result.report, maps, warnings, { db: this.shown(db), outputs: this.shown(path.join(this.dir, 'outputs', target.target, item.id)) }), 'utf8');
        const s = result.report.summary;
        await update('ready', `영향 연산 ${s.operations}개, 미해결 ${s.unresolved}개${warnings.length ? `, 경고 ${warnings.length}건` : ''}. Claude Code 작업 명세 준비됨`,
          { impact: { operations: s.operations, unresolved: s.unresolved, reportSha256: result.reportSha256 }, ...(warnings.length ? { warnings: warnings.map(w => redact(w, labels)) } : {}) });
        await this.log(item, 'run.ready', warnings.length ? 'warning' : 'info', item.message!);
      } catch (error) {
        await update('failed', redact((error as Error).message, labels).slice(0, 500));
        await this.log(item, 'run.failed', 'error', item.message!);
      }
      return item;
    });
  }
}

/** One line for the belt: what ran and how it came out, in the words the person acts on. */
export function resultMessage(r: TestResult) {
  if (!r.ran) return `테스트 파일 ${r.files}개(${r.runError ? `실행 실패: ${r.runError}` : '실행 안 함: 실행 환경 없음'})`;
  return [`테스트 파일 ${r.files}개: 통과 ${r.passed}`, `실패 ${r.failed}`, r.check ? `확인 필요 ${r.check}` : '', r.skipped ? `미검증 ${r.skipped}` : '',
    r.broken ? `실행 안 됨 ${r.broken}` : '', r.testApi ? `시험용 API 사용 ${r.testApi}(실제 스케줄러 미검증)` : '', r.commitConfirmed ? '' : '서버 버전 미확인'].filter(Boolean).join(', ');
}

type MapInfo = { file: string; label: string; rev: unknown };

/** 작업 명세의 기록 DB·산출 위치: 고른 작업 폴더 기준(REQ-0027 검수). */
function jobSpec(item: QueueItem, target: Target, repo: string, report: string, impact: ImpactReport, maps: MapInfo[], warnings: string[], paths: { db: string; outputs: string }) {
  const summary = impact.summary;
  const unresolved = impact.unresolved.slice(0, 50).map(u => `- \`${u.kind}\` \`${u.path}\` ${u.detail}`).join('\n');
  return `# API 테스트 생성 작업 ${item.id}

Claude Code(직접 또는 Hermes 관리)가 이 명세를 읽고 API 테스트 코드를 만든다. 대상 저장소에는 쓰지 않는다(api-factory D18).

- 대상: ${item.repository} (기록 DB 대상 id \`${target.target}\`)
- 로컬 저장소: \`${repo}\`
- 변경: \`${item.ref}\` ${item.before}..${item.after}${item.prNumber ? ` (PR #${item.prNumber})` : ''}${item.members ? `\n- 구성 PR(쌓인 묶음, 아래부터): ${item.members.map(m => `#${m.number}`).join(' ')}. 합친 결과의 누적 변경을 대상으로 테스트를 만든다. PR마다 따로 만들지 않는다.` : ''}
- 영향 보고서: \`${report}\` — 연산 ${summary.operations}개, 미해결 ${summary.unresolved}개
- 분석 범위: ${item.before}..${item.after} (지도 기준 커밋이 이 범위의 양끝과 같아야 연산 대응이 맞다)
- 관측 지도: ${maps.length ? maps.map(m => `\`${m.file}\` (기준 커밋 ${typeof m.rev === 'string' ? m.rev.slice(0, 12) : '없음'})`).join(', ') : '없음(명세 경로만 분석, 명세 없는 변경은 미해결)'}${target.profile ? `\n- 프로필: \`${target.profile}\`` : ''}
- 산출 위치: \`${paths.outputs}\`

## 할 일

1. 영향 보고서의 연산마다 API 테스트를 만든다. 관측 지도가 있으면 \`pnpm api-factory generate\`(Docker 필요)를 먼저 쓴다.
2. 미해결 항목은 영향 연산에 없으므로 직접 확인해 필요한 테스트를 만든다. 관측 지도가 없거나 기준 커밋이 오래됐으면 \`pnpm api-factory observe\`로 새로 만든다.
3. 생성·실행 기록은 \`--db ${paths.db} --target ${target.target}\`로 남긴다(생성 산출은 \`--outputs ${paths.outputs}\`). 판정(accept·reject·judge)은 사용자만 한다(D8).
${warnings.length ? `\n## 경고\n\n${warnings.map(w => `- ${w}`).join('\n')}\n` : ''}${unresolved ? `\n## 미해결 (${summary.unresolved}개${summary.unresolved > 50 ? ', 앞 50개' : ''})\n\n${unresolved}\n` : ''}`;
}
