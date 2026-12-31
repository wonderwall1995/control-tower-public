import { randomUUID } from 'node:crypto';
import { collectAll, type Project } from './collector.ts';
import type { LogStore } from './logs.ts';
import type { LogInput, LogSourceStatus } from '@control-tower/shared/logs.ts';

import { workerOrigin } from './worker-origin.ts';
export { workerOrigin };
/** projects·intervalMs come from the central settings (REQ-0027); defaults: the two first projects, 30 s. */
type LogSourceOptions = { root: string; workerUrl?: string; workerToken?: string; fetch?: typeof fetch; projects?: readonly string[]; intervalMs?: number };
export class LogSources {
  private states: LogSourceStatus[];
  private running: Promise<void> | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private controller = new AbortController();
  private readonly store: LogStore;
  private readonly options: LogSourceOptions;
  constructor(store: LogStore, options: LogSourceOptions) {
    this.store = store; this.options = options;
    this.states = [
      { id: 'harness.tasks', state: 'waiting', checkedAt: null, message: '등록된 프로젝트의 작업 기록 관측 대기' },
      { id: 'github.webhook', state: options.workerUrl && options.workerToken ? 'waiting' : 'unconfigured', checkedAt: null,
        message: options.workerUrl && options.workerToken ? 'Worker 조회 대기' : 'Worker 주소와 서버 토큰이 설정되지 않았습니다.' },
    ];
  }
  status() { return this.states.map(state => ({ ...state })); }
  start() {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.options.intervalMs ?? 30_000);
    this.timer.unref();
  }
  async stop() { this.stopped = true; clearInterval(this.timer); this.controller.abort(); await this.running; }
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.running ??= this.run().finally(() => { this.running = null; });
  }
  private async run() {
    await Promise.all(this.states.map(async state => {
      if (state.state === 'unconfigured') return;
      try {
        if (state.id === 'harness.tasks') {
          const snapshot = await collectAll(this.options.root, this.options.projects);
          await this.observeTasks(snapshot.projects);
          const incomplete = snapshot.projects.some(p => p.issues.some(issue => issue.includes('작업 목록') || issue.includes('기록을 읽지')));
          state.state = incomplete ? 'error' : 'received';
          state.message = incomplete ? '일부 작업 기록을 읽지 못했습니다. 수집된 기록만 보관했습니다.' : '작업 상태를 관측했습니다. 최초 관측은 과거 실행 이력이 아닙니다.';
        } else {
          await this.pullWorker();
          state.state = 'received';
          state.message = 'Worker 대기 이벤트 조회 응답을 받았습니다. 이미 삭제된 이벤트는 수집할 수 없습니다.';
        }
      } catch {
        state.state = 'error'; state.message = '로그 수집에 실패했습니다. 연결 설정·권한·저장소 상태를 확인하세요.';
      } finally { state.checkedAt = new Date().toISOString(); }
    }));
  }
  async observeTasks(projects: Project[]) {
    const previous = new Map<string, string>();
    let before: string | undefined;
    do {
      const page = await this.store.query({ source: 'harness.tasks', kind: 'task', limit: 100, before });
      for (const entry of page.entries) {
        const key = `${entry.project}/${entry.context?.taskId}`;
        if (!previous.has(key)) previous.set(key, String(entry.context?.status));
      }
      before = page.nextCursor ?? undefined;
    } while (before);
    for (const project of projects) for (const task of project.tasks) {
      const taskId = `REQ-${String(task.number).padStart(4, '0')}`;
      const old = previous.get(`${project.id}/${taskId}`);
      if (old === task.status) continue;
      await this.store.append({ project: project.id, source: 'harness.tasks', kind: 'task', level: 'info',
        event: old === undefined ? 'task.observed' : 'task.status.changed',
        externalId: randomUUID(), occurredAt: new Date().toISOString(),
        message: `${taskId} ${task.title}: ${old === undefined ? `최초 관측 (${task.status})` : `${old} → ${task.status}`}`,
        context: { taskId, status: task.status, ...(old === undefined ? {} : { previousStatus: old }) } });
    }
  }
  private async pullWorker() {
    const origin = workerOrigin(this.options.workerUrl!);
    const response = await (this.options.fetch ?? fetch)(`${origin}/events?limit=100`, {
      headers: { Authorization: `Bearer ${this.options.workerToken}` }, redirect: 'error',
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Worker request failed'); }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty Worker response');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 4 * 1024 * 1024) throw new Error('Worker response too large');
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || !('events' in data) || !Array.isArray(data.events) || data.events.length > 100) throw new Error('Invalid Worker response');
    // Validate the entire batch before storing any part of it.
    const events = data.events.map(workerEvent);
    for (const event of events) await this.store.append(event);
    // Deliberately no /events/ack: the observer must not consume the application's queue.
  }
}
export function workerEvent(raw: unknown): LogInput {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid Worker event');
  const value = raw as Record<string, unknown>;
  if (typeof value.deliveryId !== 'string' || !value.deliveryId || value.deliveryId.length > 200 || typeof value.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(value.name) || typeof value.receivedAt !== 'number' || !Number.isFinite(value.receivedAt)) throw new Error('Invalid Worker event');
  const payload = value.payload && typeof value.payload === 'object' ? value.payload as Record<string, unknown> : {};
  const repo = payload.repository && typeof payload.repository === 'object' ? payload.repository as Record<string, unknown> : {};
  const repository = typeof repo.full_name === 'string' ? repo.full_name.slice(0, 200) : '';
  const repoName = typeof repo.name === 'string' ? repo.name : '';
  const project = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(repoName) ? repoName : 'github-app';
  const action = typeof payload.action === 'string' ? payload.action.slice(0, 100) : '';
  return { project, source: 'github.webhook', kind: 'hook', level: 'info', event: 'webhook.received',
    externalId: value.deliveryId, occurredAt: new Date(value.receivedAt).toISOString(),
    message: `${value.name}${action ? ` · ${action}` : ''}${repository ? ` · ${repository}` : ''}`,
    context: { deliveryId: value.deliveryId, event: value.name, ...(action ? { action } : {}), ...(repository ? { repository } : {}) } };
}
