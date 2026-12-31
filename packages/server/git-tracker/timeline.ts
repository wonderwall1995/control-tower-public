// GitHub issue timeline → read-only archive items (REQ-0024). Pure, so it is tested without GitHub.
export type ArchiveItem = { githubId: string; kind: string; author: string; body: string; occurredAt: string; url: string | null; data: Record<string, unknown> };

type User = { login?: string } | null | undefined;
type TimelineEvent = {
  event?: string; id?: number | string; node_id?: string; created_at?: string; submitted_at?: string; html_url?: string; body?: string | null;
  user?: User; actor?: User; state?: string; sha?: string; message?: string; author?: { name?: string; date?: string } | null;
  label?: { name?: string }; rename?: { from?: string; to?: string }; requested_reviewer?: User; assignee?: User;
  comments?: { id: number; user?: User; body?: string; created_at: string; html_url?: string; path?: string; line?: number | null; original_line?: number | null }[];
  source?: { issue?: { number?: number; title?: string; html_url?: string; repository?: { full_name?: string } } };
  commit_id?: string | null;
};

const login = (user: User) => user?.login ?? '';

/** Maps one timeline page into archive items. Unknown events are kept as generic events, never dropped. */
export function archiveItems(events: TimelineEvent[]): ArchiveItem[] {
  const items: ArchiveItem[] = [];
  for (const e of events) {
    switch (e.event) {
      case 'commented':
        items.push({ githubId: `comment:${e.id}`, kind: 'comment', author: login(e.user ?? e.actor), body: e.body ?? '', occurredAt: e.created_at!, url: e.html_url ?? null, data: {} });
        break;
      case 'reviewed':
        items.push({ githubId: `review:${e.id}`, kind: 'review', author: login(e.user), body: e.body ?? '', occurredAt: e.submitted_at ?? e.created_at!, url: e.html_url ?? null, data: { state: e.state ?? '' } });
        break;
      case 'committed':
        items.push({ githubId: `commit:${e.sha}`, kind: 'commit', author: e.author?.name ?? '', body: e.message ?? '', occurredAt: e.author?.date ?? e.created_at!, url: e.html_url ?? null, data: { sha: e.sha } });
        break;
      case 'line-commented':
        for (const c of e.comments ?? [])
          items.push({ githubId: `review_comment:${c.id}`, kind: 'line_comment', author: login(c.user), body: c.body ?? '', occurredAt: c.created_at, url: c.html_url ?? null,
            data: { path: c.path ?? '', line: c.line ?? c.original_line ?? null } });
        break;
      default: {
        if (!e.event) break;
        const at = e.created_at ?? e.submitted_at;
        if (!at) break;
        const who = login(e.actor ?? e.user);
        const source = e.source?.issue;
        const detail = e.label?.name ? e.label.name
          : e.rename ? `${e.rename.from ?? ''} → ${e.rename.to ?? ''}`
          : e.requested_reviewer ? login(e.requested_reviewer)
          : e.assignee ? login(e.assignee)
          : source ? `${source.repository?.full_name ?? ''}#${source.number ?? ''} ${source.title ?? ''}`.trim()
          : e.commit_id ? e.commit_id.slice(0, 7) : '';
        // Events without an id (cross-referenced…) get a stable one from what they are.
        const id = e.id ?? e.node_id ?? `${e.event}:${at}:${who}:${detail}`;
        items.push({ githubId: `event:${id}`, kind: 'event', author: who, body: detail ? `${e.event}: ${detail}` : e.event, occurredAt: at, url: source?.html_url ?? null, data: { event: e.event } });
      }
    }
  }
  return items;
}
