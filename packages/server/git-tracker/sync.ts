// Poll repositories opened in this server session and archive individual PRs from incoming signals.
import type { GitTrackerLimits, SyncStatus } from '@control-tower/shared/git-tracker.ts';
import type { RunStore } from '../db/runs.ts';
import type { SettingsStore } from '../settings.ts';
import { gitHub, type GitHub } from '../github.ts';
import { checkRepository, selectedAccount } from './account.ts';
import { SettingsError } from './settings.ts';
import type { GitHubPull, GitTrackerStore } from './store.ts';
import { archiveItems } from './timeline.ts';

export class GitTrackerSync {
  private readonly store: GitTrackerStore;
  private readonly settings: SettingsStore;
  private readonly runs: RunStore | null;
  private readonly client: (token: string) => GitHub;
  private timer?: ReturnType<typeof setTimeout>;
  private running: Promise<void> | null = null;
  private stopped = false;
  /** One chain per pull request: two reads of the same pull request never overlap (REQ-0024 review). */
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly repositoryRuns = new Map<string, Promise<{ pulls: number; updated: number }>>();
  private readonly opened = new Map<string, Set<string>>();
  /** Every sync still in flight, so stop() and idle() can wait for all of them. */
  private readonly inFlight = new Set<Promise<unknown>>();
  private state: SyncStatus = { running: false, lastRunAt: null, lastError: null, nextRunAt: null, configured: false, message: '아직 동기화하지 않았습니다.', errors: [] };

  constructor(o: { store: GitTrackerStore; settings: SettingsStore; runs: RunStore | null; client?: (token: string) => GitHub }) {
    this.store = o.store; this.settings = o.settings; this.runs = o.runs; this.client = o.client ?? (token => gitHub(token));
  }

  status(): SyncStatus { return { ...this.state, errors: [...this.state.errors], running: this.running !== null || this.inFlight.size > 0 }; }
  /** Resolves when nothing is syncing (tests, shutdown). */
  async idle() { while (this.inFlight.size) await Promise.allSettled([...this.inFlight]); }
  private track<T>(work: Promise<T>): Promise<T> {
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work)).catch(() => {});
    return work;
  }

  /** Starts polling; call again after the settings change to pick up the new interval. */
  async start() {
    clearTimeout(this.timer);
    if (this.stopped) return;
    const connection = await selectedAccount(this.settings).catch(error => {
      if (!(error instanceof SettingsError)) throw error;
      return null;
    });
    this.state.configured = Boolean(connection);
    if (!connection) { this.state.nextRunAt = null; this.state.message = 'Settings → GT에서 GitHub 계정을 확인하세요.'; return; }
    const { plain } = connection;
    const delay = plain.github.pollMinutes * 60_000;
    this.state.nextRunAt = new Date(Date.now() + delay).toISOString();
    this.timer = setTimeout(() => { void this.syncAll().finally(() => void this.start()); }, delay);
    this.timer.unref();
  }
  async stop() { this.stopped = true; clearTimeout(this.timer); await this.idle(); }

  private async connection() {
    const { account, plain } = await selectedAccount(this.settings);
    const repos = this.opened.get(account.id) ?? new Set<string>();
    this.opened.set(account.id, repos);
    return { github: this.client(account.token), repos, limits: plain.limits, account: account.id };
  }

  /** Only opened repositories are polled. A webhook refreshes one PR without adding a polling target. */
  syncAll(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.running ??= this.track((async () => {
      const errors: string[] = [];
      let total = 0;
      try {
        const { github, repos, limits, account } = await this.connection();
        total = repos.size;
        for (const repo of [...repos]) {
          try { await this.refreshRepository(github, repo, limits, account); }
          catch (error) { errors.push(`${repo}: ${(error as Error).message}`); }
        }
        this.state.lastError = errors.length ? errors.join(' / ') : null;
        this.state.message = errors.length ? `저장소 ${total}개 중 ${errors.length}개 실패` : `저장소 ${total}개 동기화 완료`;
      } catch (error) { this.state.lastError = (error as Error).message; this.state.message = '동기화 실패'; }
      finally { this.state.errors = errors; this.state.lastRunAt = new Date().toISOString(); this.running = null; }
    })());
  }

  syncRepository(repo: string) {
    if (this.stopped) return Promise.reject(new Error('PR 감시가 멈춘 상태입니다.'));
    return this.track((async () => {
      const { github, repos, limits, account } = await this.connection();
      const result = await this.refreshRepository(github, repo, limits, account);
      repos.add(repo);
      return result;
    })());
  }

  // Manual refresh and polling share the same in-flight repository read.
  private refreshRepository(github: GitHub, repo: string, limits: GitTrackerLimits, account: string) {
    const key = account + ':' + repo;
    const existing = this.repositoryRuns.get(key);
    if (existing) return existing;
    const run = this.record(repo, async () => {
      await checkRepository(github, repo);
      return this.archiveRepository(github, repo, limits);
    }).finally(() => this.repositoryRuns.delete(key));
    this.repositoryRuns.set(key, run);
    return run;
  }

  /** Tracked from the very start (settings read included), so stop() waits for it; refused once stopped (REQ-0024 review). */
  syncOne(repo: string, number: number): Promise<{ added: number; changed: number; stale?: true }> {
    if (this.stopped) return Promise.reject(new Error('PR 감시가 멈춘 상태입니다.'));
    return this.track((async () => {
      const { github, limits } = await this.connection();
      await checkRepository(github, repo);
      return this.record(`${repo}#${number}`, () => this.syncPull(github, repo, number, limits.timelinePages));
    })());
  }

  private record<T>(target: string, fn: () => Promise<T>) {
    return this.runs ? this.runs.record('git-tracker', { kind: target.includes('#') ? 'PR 동기화' : '저장소 동기화', title: target, target }, fn) : fn();
  }

  /** The most recently updated pull requests (GT settings, default 100); only those changed since the last archive are read again. */
  private async archiveRepository(github: GitHub, repo: string, limits: GitTrackerLimits) {
    const pulls = await github.rest<GitHubPull[]>(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${limits.pulls}`);
    let updated = 0;
    for (const p of pulls) {
      if ((await this.store.updatedAt(repo, p.number)) === new Date(p.updated_at).toISOString()) continue;
      await this.syncPull(github, repo, p.number, limits.timelinePages);
      updated++;
    }
    return { pulls: pulls.length, updated };
  }

  /** Reads one pull request after any earlier read of it has finished, so a slow old read cannot land last. */
  private syncPull(github: GitHub, repo: string, number: number, timelinePages: number) {
    const key = `${repo}#${number}`;
    const run = (this.chains.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const p = await github.rest<GitHubPull>(`/repos/${repo}/pulls/${number}`);
      const timeline = await github.restPages<Parameters<typeof archiveItems>[0][number]>(`/repos/${repo}/issues/${number}/timeline`, timelinePages);
      return this.store.savePull(repo, p, archiveItems(timeline.items), timeline.complete);
    });
    this.chains.set(key, run);
    void run.finally(() => { if (this.chains.get(key) === run) this.chains.delete(key); }).catch(() => {});
    return run;
  }
}
