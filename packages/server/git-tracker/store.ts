// PR archive in PostgreSQL (REQ-0024, schema `pr`). GitHub activity is only added or refreshed, never deleted;
// a changed body keeps the earlier text in item_version. My comments and memo are the only things I edit.
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import type { MyComment, Pull, PullDocument, PullItem, PullList, PullState, TextVersion } from '@control-tower/shared/git-tracker.ts';
import type { Db } from '../db/client.ts';
import { comment, item, itemVersion, memo, pull, pullVersion, repository } from '../db/schema.ts';
import type { ArchiveItem } from './timeline.ts';

export class GitTrackerNotFound extends Error {}

/** A pull request as GitHub's REST API returns it (the fields kept). */
export type GitHubPull = {
  node_id: string; number: number; title: string; state: 'open' | 'closed'; draft?: boolean; merged_at: string | null; user: { login: string } | null;
  body: string | null; html_url: string; head: { ref: string }; base: { ref: string }; created_at: string; updated_at: string; closed_at: string | null;
};

const iso = (d: Date | null) => d?.toISOString() ?? null;
const stateOf = (p: GitHubPull): PullState => p.merged_at ? 'merged' : p.state;

export class GitTrackerStore {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  private async repositoryId(fullName: string): Promise<number> {
    const [row] = await this.db.insert(repository).values({ fullName }).onConflictDoUpdate({ target: repository.fullName, set: { fullName } }).returning({ id: repository.id });
    return row!.id;
  }

  private async pullRow(fullName: string, number: number) {
    const [row] = await this.db.select({ id: pull.id }).from(pull).innerJoin(repository, eq(pull.repositoryId, repository.id))
      .where(and(eq(repository.fullName, fullName), eq(pull.number, number)));
    if (!row) throw new GitTrackerNotFound();
    return row.id;
  }

  /** When GitHub last changed this pull request, as stored (null when never seen). */
  async updatedAt(fullName: string, number: number): Promise<string | null> {
    const [row] = await this.db.select({ updatedAt: pull.updatedAt, syncedAt: pull.syncedAt }).from(pull).innerJoin(repository, eq(pull.repositoryId, repository.id))
      .where(and(eq(repository.fullName, fullName), eq(pull.number, number)));
    return row?.syncedAt ? row.updatedAt.toISOString() : null;
  }

  /** Stores a pull request and its timeline. Returns how many items were new and how many bodies changed (description included).
   *  A snapshot older than the archive (an earlier read finishing late) changes nothing: `stale`. */
  async savePull(fullName: string, p: GitHubPull, items: ArchiveItem[], timelineComplete = true): Promise<{ added: number; changed: number; stale?: true }> {
    const repositoryId = await this.repositoryId(fullName);
    return this.db.transaction(async tx => {
      const values = { repositoryId, number: p.number, githubId: p.node_id, title: p.title, state: stateOf(p), draft: p.draft ?? false, author: p.user?.login ?? '',
        body: p.body ?? '', url: p.html_url, headRef: p.head.ref, baseRef: p.base.ref, createdAt: new Date(p.created_at), updatedAt: new Date(p.updated_at),
        closedAt: p.closed_at ? new Date(p.closed_at) : null, mergedAt: p.merged_at ? new Date(p.merged_at) : null, syncedAt: new Date(), timelineComplete };
      // Lock the row so two reads of one pull request apply one after the other.
      const [old] = await tx.select({ id: pull.id, title: pull.title, body: pull.body, updatedAt: pull.updatedAt }).from(pull)
        .where(and(eq(pull.repositoryId, repositoryId), eq(pull.number, p.number))).for('update');
      if (old && old.updatedAt > values.updatedAt) return { added: 0, changed: 0, stale: true as const };
      let changed = 0;
      if (old && (old.title !== values.title || old.body !== values.body)) { await tx.insert(pullVersion).values({ pullId: old.id, title: old.title, body: old.body }); changed++; }
      const { repositoryId: _r, number: _n, ...changes } = values;
      const [row] = await tx.insert(pull).values(values).onConflictDoUpdate({ target: [pull.repositoryId, pull.number], set: changes }).returning({ id: pull.id });
      const pullId = row!.id;
      const existing = new Map((await tx.select({ id: item.id, githubId: item.githubId, body: item.body }).from(item).where(eq(item.pullId, pullId))).map(r => [r.githubId, r]));
      let added = 0;
      for (const a of items) {
        const old = existing.get(a.githubId);
        if (!old) {
          await tx.insert(item).values({ pullId, githubId: a.githubId, kind: a.kind, author: a.author, body: a.body, occurredAt: new Date(a.occurredAt), url: a.url, data: a.data })
            .onConflictDoNothing();
          existing.set(a.githubId, { id: -1, githubId: a.githubId, body: a.body });
          added++;
          continue;
        }
        if (old.body !== a.body) {
          await tx.insert(itemVersion).values({ itemId: old.id, body: old.body });
          changed++;
        }
        await tx.update(item).set({ body: a.body, author: a.author, url: a.url, data: a.data, lastSeenAt: sql`now()` }).where(eq(item.id, old.id));
      }
      return { added, changed };
    });
  }

  /** Up to `limit` newest (GT settings, default 300); `truncated` says there are more. */
  async list(query: { repository?: string; state?: PullState } = {}, limit = 300): Promise<PullList> {
    const filters = [query.repository ? eq(repository.fullName, query.repository) : undefined, query.state ? eq(pull.state, query.state) : undefined].filter(Boolean);
    const rows = await this.db.select({
      repository: repository.fullName, number: pull.number, title: pull.title, state: pull.state, draft: pull.draft, author: pull.author, updatedAt: pull.updatedAt, syncedAt: pull.syncedAt,
      // Correlated subqueries name their tables: drizzle renders bare column names, which would bind to the inner table.
      comments: sql<number>`(select count(*)::int from git_tracker.comment c where c.pull_id = "pull"."id")`,
      memo: sql<boolean>`exists(select 1 from git_tracker.memo m where m.pull_id = "pull"."id" and m.body <> '')`,
    }).from(pull).innerJoin(repository, eq(pull.repositoryId, repository.id)).where(filters.length ? and(...filters) : undefined).orderBy(desc(pull.updatedAt)).limit(limit + 1);
    return { pulls: rows.slice(0, limit).map(r => ({ ...r, state: r.state as PullState, updatedAt: r.updatedAt.toISOString(), syncedAt: iso(r.syncedAt) })), truncated: rows.length > limit };
  }

  async versions(fullName: string, number: number, itemId?: number): Promise<TextVersion[]> {
    const pullId = await this.pullRow(fullName, number);
    const rows = itemId === undefined
      ? await this.db.select({ title: pullVersion.title, body: pullVersion.body, replacedAt: pullVersion.replacedAt })
        .from(pullVersion).where(eq(pullVersion.pullId, pullId)).orderBy(desc(pullVersion.id))
      : await this.db.select({ body: itemVersion.body, replacedAt: itemVersion.replacedAt })
        .from(itemVersion).innerJoin(item, eq(itemVersion.itemId, item.id))
        .where(and(eq(item.pullId, pullId), eq(item.id, itemId))).orderBy(desc(itemVersion.id));
    return rows.map(row => ({ ...row, replacedAt: row.replacedAt.toISOString() }));
  }

  async document(fullName: string, number: number): Promise<PullDocument> {
    const pullId = await this.pullRow(fullName, number);
    const [p] = await this.db.select().from(pull).where(eq(pull.id, pullId));
    const items = await this.db.select({ id: item.id, kind: item.kind, author: item.author, body: item.body, occurredAt: item.occurredAt, url: item.url, data: item.data,
      versions: sql<number>`(select count(*)::int from git_tracker.item_version v where v.item_id = "item"."id")` })
      .from(item).where(eq(item.pullId, pullId)).orderBy(asc(item.occurredAt), asc(item.id));
    const comments = await this.db.select().from(comment).where(eq(comment.pullId, pullId)).orderBy(asc(comment.anchorAt), asc(comment.createdAt));
    const [m] = await this.db.select({ body: memo.body }).from(memo).where(eq(memo.pullId, pullId));
    const [c] = await this.db.select({ n: count() }).from(comment).where(eq(comment.pullId, pullId));
    const summary: Pull = { repository: fullName, number: p!.number, title: p!.title, state: p!.state as PullState, draft: p!.draft, author: p!.author, updatedAt: p!.updatedAt.toISOString(),
      syncedAt: iso(p!.syncedAt), comments: c!.n, memo: Boolean(m?.body), body: p!.body, url: p!.url, headRef: p!.headRef, baseRef: p!.baseRef, createdAt: p!.createdAt.toISOString(),
      closedAt: iso(p!.closedAt), mergedAt: iso(p!.mergedAt), timelineComplete: p!.timelineComplete,
      descriptionVersions: (await this.db.select({ n: count() }).from(pullVersion).where(eq(pullVersion.pullId, pullId)))[0]!.n };
    return {
      pull: summary,
      items: items.map((i): PullItem => ({ ...i, occurredAt: i.occurredAt.toISOString() })),
      comments: comments.map(toComment),
      memo: m?.body ?? '',
    };
  }

  async addComment(fullName: string, number: number, body: string, anchorAt: string): Promise<MyComment> {
    const pullId = await this.pullRow(fullName, number);
    const [row] = await this.db.insert(comment).values({ pullId, body, anchorAt: new Date(anchorAt) }).returning();
    return toComment(row!);
  }
  async editComment(id: string, body: string): Promise<MyComment> {
    const [row] = await this.db.update(comment).set({ body, updatedAt: sql`now()` }).where(eq(comment.id, id)).returning();
    if (!row) throw new GitTrackerNotFound();
    return toComment(row);
  }
  async deleteComment(id: string): Promise<void> {
    const rows = await this.db.delete(comment).where(eq(comment.id, id)).returning({ id: comment.id });
    if (!rows.length) throw new GitTrackerNotFound();
  }
  async saveMemo(fullName: string, number: number, body: string): Promise<void> {
    const pullId = await this.pullRow(fullName, number);
    await this.db.insert(memo).values({ pullId, body }).onConflictDoUpdate({ target: memo.pullId, set: { body, updatedAt: sql`now()` } });
  }
}

const toComment = (row: typeof comment.$inferSelect): MyComment => ({
  id: row.id, body: row.body, anchorAt: row.anchorAt.toISOString(), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
});
