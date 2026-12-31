// PostgreSQL LogStore (REQ-0023): same contract, ids and cursors as FileLogStore, so the API and the web stay unchanged.
import { createHash } from 'node:crypto';
import { and, count, desc, eq, ilike, sql, type SQL } from 'drizzle-orm';
import type { LogEntry, LogInput, LogPage, LogQuery } from '@control-tower/shared/logs.ts';
import { validateLog, type LogStore } from '../logs.ts';
import { referenceId, type Db } from './client.ts';
import { entry, project, source } from './schema.ts';

const columns = {
  id: entry.id, project: project.key, source: source.key, kind: entry.kind, level: entry.level, event: entry.event, message: entry.message,
  externalId: entry.externalId, occurredAt: entry.occurredAt, receivedAt: entry.receivedAt, context: entry.context,
};
type Row = { [K in keyof typeof columns]: (typeof columns)[K]['_']['data'] };
const toEntry = (row: Row): LogEntry => ({
  project: row.project, source: row.source, kind: row.kind, level: row.level, event: row.event, message: row.message,
  occurredAt: row.occurredAt.toISOString(), externalId: row.externalId, context: row.context, schemaVersion: 1, id: row.id, receivedAt: row.receivedAt.toISOString(),
});
const like = (text: string) => `%${text.replace(/[\\%_]/g, m => '\\' + m)}%`;

export class PgLogStore implements LogStore {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  private select() {
    return this.db.select(columns).from(entry).innerJoin(project, eq(entry.projectId, project.id)).innerJoin(source, eq(entry.sourceId, source.id));
  }

  /** `receivedAt` is only for importing the file archive; live logs take the database time. */
  async append(raw: LogInput, receivedAt?: string): Promise<{ inserted: boolean; entry: LogEntry }> {
    const input = validateLog(raw);
    const id = createHash('sha256').update(JSON.stringify([input.project, input.source, input.externalId])).digest('hex');
    const [projectId, sourceId] = [await referenceId(this.db, project, input.project), await referenceId(this.db, source, input.source)];
    const inserted = await this.db.insert(entry).values({
      id, projectId, sourceId, kind: input.kind, level: input.level, event: input.event, message: input.message, externalId: input.externalId,
      occurredAt: new Date(input.occurredAt), context: input.context ?? {}, ...(receivedAt ? { receivedAt: new Date(receivedAt) } : {}),
    }).onConflictDoNothing().returning({ id: entry.id });
    const [row] = await this.select().where(eq(entry.id, id));
    return { inserted: inserted.length > 0, entry: toEntry(row!) };
  }

  async query(query: LogQuery = {}): Promise<LogPage> {
    const filters: SQL[] = [];
    if (query.project) filters.push(eq(project.key, query.project));
    if (query.source) filters.push(eq(source.key, query.source));
    if (query.kind) filters.push(eq(entry.kind, query.kind));
    if (query.level) filters.push(eq(entry.level, query.level));
    // Same text as searchText() in logs.ts: message, event and the context values, so both stores find the same entries.
    if (query.search) filters.push(ilike(sql`${entry.message} || ' ' || ${entry.event} || ' ' || coalesce((select string_agg(value, ' ' order by key collate "C") from jsonb_each_text(${entry.context})), '')`, like(query.search)));
    const where = filters.length ? and(...filters) : undefined;
    const limit = query.limit ?? 50;
    let page = where;
    if (query.before) {
      const [at, id] = query.before.split('|');
      page = and(where, sql`(${entry.receivedAt}, ${entry.id}) < (${new Date(at!)}, ${id})`);
    }
    const rows = await this.select().where(page).orderBy(desc(entry.receivedAt), desc(entry.id)).limit(limit + 1);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const entries = rows.map(toEntry);
    const [total] = await this.db.select({ n: count() }).from(entry).innerJoin(project, eq(entry.projectId, project.id)).innerJoin(source, eq(entry.sourceId, source.id)).where(where);
    const [hooks] = await this.db.select({ n: count() }).from(entry).where(eq(entry.kind, 'hook'));
    const projects = await this.db.selectDistinct({ key: project.key }).from(entry).innerJoin(project, eq(entry.projectId, project.id)).orderBy(project.key);
    const sources = await this.db.selectDistinct({ key: source.key }).from(entry).innerJoin(source, eq(entry.sourceId, source.id)).orderBy(source.key);
    const last = entries.at(-1);
    return { entries, nextCursor: hasMore && last ? `${last.receivedAt}|${last.id}` : null, total: total!.n,
      projects: projects.map(p => p.key), sources: sources.map(s => s.key), hooks: hooks!.n };
  }
}
