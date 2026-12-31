// Feature run/event records (REQ-0023): common.run + common.event, with the feature's own `<schema>.run` detail row.
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { features, type EventInput, type FeatureKey, type Run, type RunEvent, type RunFinish, type RunPage, type RunStart, type RunStatus } from '@control-tower/shared/runs.ts';
import type { Db } from './client.ts';
import { event, feature, featureRuns, run } from './schema.ts';

export class RunNotFound extends Error {}

const runColumns = { id: run.id, feature: feature.key, kind: run.kind, title: run.title, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, summary: run.summary };
type RunRow = { id: string; feature: string; kind: string; title: string; status: RunStatus; startedAt: Date; finishedAt: Date | null; summary: Record<string, unknown> };
const toEvent = (row: typeof event.$inferSelect): RunEvent => ({ id: row.id, runId: row.runId, level: row.level, message: row.message, occurredAt: row.occurredAt.toISOString(), data: row.data });

export class RunStore {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  /** common.feature ids are fixed in packages/shared/runs.ts. */
  private featureId(key: FeatureKey): number {
    const found = features.find(f => f.key === key);
    if (!found) throw new Error(`등록되지 않은 기능: ${key}`);
    return found.id;
  }

  /** Adds each run's feature detail (target, detail) from its feature schema. */
  private async withDetail(rows: RunRow[]): Promise<Run[]> {
    const details = new Map<string, { target: string | null; detail: Record<string, unknown> }>();
    for (const key of new Set(rows.map(r => r.feature))) {
      const table = featureRuns[key];
      const ids = rows.filter(r => r.feature === key).map(r => r.id);
      if (table && ids.length) for (const d of await this.db.select().from(table).where(inArray(table.runId, ids))) details.set(d.runId, { target: d.target, detail: d.detail });
    }
    return rows.map(r => ({ ...r, feature: r.feature as FeatureKey, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      target: details.get(r.id)?.target ?? null, detail: details.get(r.id)?.detail ?? {} }));
  }

  private select() { return this.db.select(runColumns).from(run).innerJoin(feature, eq(run.featureId, feature.id)); }

  async get(id: string): Promise<Run | null> {
    const [row] = await this.select().where(eq(run.id, id));
    return row ? (await this.withDetail([row]))[0]! : null;
  }

  async start(key: FeatureKey, input: RunStart): Promise<Run> {
    const featureId = this.featureId(key);
    const id = await this.db.transaction(async tx => {
      const [row] = await tx.insert(run).values({ featureId, kind: input.kind, title: input.title }).returning({ id: run.id });
      const table = featureRuns[key];
      if (table) await tx.insert(table).values({ runId: row!.id, target: input.target ?? null, detail: input.detail ?? {} });
      return row!.id;
    });
    return (await this.get(id))!;
  }

  /** Ends a running run once. A finished run is returned unchanged. */
  async finish(id: string, input: RunFinish): Promise<Run> {
    await this.db.update(run).set({ status: input.status, finishedAt: sql`now()`, ...(input.summary ? { summary: input.summary } : {}) })
      .where(and(eq(run.id, id), eq(run.status, 'running')));
    const result = await this.get(id);
    if (!result) throw new RunNotFound();
    return result;
  }

  /** Removes a run that turned out not to be one (a preview); its detail and events go with it. */
  async discard(id: string): Promise<void> { await this.db.delete(run).where(eq(run.id, id)); }

  async addEvent(runId: string, input: EventInput): Promise<RunEvent> {
    if (!(await this.get(runId))) throw new RunNotFound();
    const [row] = await this.db.insert(event).values({ runId, level: input.level, message: input.message, data: input.data ?? {} }).returning();
    return toEvent(row!);
  }

  async events(runId: string): Promise<RunEvent[]> {
    if (!(await this.get(runId))) throw new RunNotFound();
    return (await this.db.select().from(event).where(eq(event.runId, runId)).orderBy(asc(event.id))).map(toEvent);
  }

  /** Newest first; `before` is the previous page's `nextCursor` (`startedAt|id`). */
  async list(query: { feature?: FeatureKey; status?: RunStatus; before?: string; limit?: number } = {}): Promise<RunPage> {
    const filters: SQL[] = [];
    if (query.feature) filters.push(eq(run.featureId, this.featureId(query.feature)));
    if (query.status) filters.push(eq(run.status, query.status));
    if (query.before) {
      const [at, id] = query.before.split('|');
      filters.push(sql`(${run.startedAt}, ${run.id}) < (${new Date(at!)}, ${id})`);
    }
    const limit = query.limit ?? 50;
    const rows = await this.select().where(filters.length ? and(...filters) : undefined).orderBy(desc(run.startedAt), desc(run.id)).limit(limit + 1);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const runs = await this.withDetail(rows);
    const last = runs.at(-1);
    return { runs, nextCursor: hasMore && last ? `${last.startedAt}|${last.id}` : null };
  }

  /** Records `fn` as one run: succeeded when it resolves, failed (with the error as an event) when it throws. */
  async record<T>(key: FeatureKey, input: RunStart, fn: (runId: string) => Promise<T>): Promise<T> {
    const started = await this.start(key, input);
    try {
      const result = await fn(started.id);
      await this.finish(started.id, { status: 'succeeded' });
      return result;
    } catch (error) {
      await this.addEvent(started.id, { level: 'error', message: error instanceof Error ? error.message.slice(0, 1000) : '실패' }).catch(() => {});
      await this.finish(started.id, { status: 'failed' }).catch(() => {});
      throw error;
    }
  }
}
