// PR feature contract (REQ-0024): GitHub pull requests kept as a read-only archive, my own comments and memo around them,
// and the BTS board (GitHub ProjectsV2 now; TestRail and Jira are settings only for now).
export type BtsKind = 'projects-v2' | 'testrail' | 'jira';
/** Sync limits (REQ-0027): recent pull requests read per repository (GitHub max 100), timeline pages (100 items each), list rows, board items (GitHub max 100). */
export type GitTrackerLimits = { pulls: number; timelinePages: number; list: number; board: number };
export const LIMIT_RANGE: Record<keyof GitTrackerLimits, [number, number]> = { pulls: [1, 100], timelinePages: [1, 100], list: [10, 2000], board: [1, 100] };

/** Settings as the page sees them: secrets are never sent back, only whether they are set. */
export type GitTrackerSettings = {
  github: { account?: string; tokenSet: boolean; webhookTokenSet: boolean; pollMinutes: number };
  /** Legacy settings, retained for existing clients. */
  repos: string[];
  limits: GitTrackerLimits;
  bts: {
    kind: BtsKind | null;
    projectsV2: { ownerType: 'user' | 'org'; owner: string; number: number | null; repository: string };
    testrail: { url: string; user: string; apiKeySet: boolean };
    jira: { url: string; email: string; project: string; apiTokenSet: boolean };
  };
};
/** What the page sends: a secret field left out keeps the stored value, an empty string clears it. */
export type GitTrackerSettingsInput = {
  github: { account?: string; token?: string; webhookToken?: string; pollMinutes: number };
  repos?: string[];
  /** Left out: the defaults. */
  limits?: GitTrackerLimits;
  bts: {
    kind: BtsKind | null;
    projectsV2?: GitTrackerSettings['bts']['projectsV2'];
    testrail: { url: string; user: string; apiKey?: string };
    jira: { url: string; email: string; project: string; apiToken?: string };
  };
};

export type PullState = 'open' | 'closed' | 'merged';
export type PullSummary = {
  repository: string; number: number; title: string; state: PullState; draft: boolean; author: string;
  updatedAt: string; syncedAt: string | null; comments: number; memo: boolean;
};
export type Pull = PullSummary & {
  body: string; url: string; headRef: string; baseRef: string; createdAt: string; closedAt: string | null; mergedAt: string | null;
  /** Earlier titles/descriptions kept when GitHub's text changed (archive). */
  descriptionVersions: number;
  /** False when the timeline was cut at the page limit: only part of GitHub's activity is archived. */
  timelineComplete: boolean;
};
/** One read-only GitHub activity: comment, review, line comment, commit or event. Never edited or deleted here. */
export type PullItem = {
  id: number; kind: string; author: string; body: string; occurredAt: string; url: string | null;
  /** Earlier bodies kept when GitHub's text changed (archive). */
  versions: number; data: Record<string, unknown>;
};
/** My own comment on the timeline; `anchorAt` places it among the read-only items. */
export type MyComment = { id: string; body: string; anchorAt: string; createdAt: string; updatedAt: string };
export type PullDocument = { pull: Pull; items: PullItem[]; comments: MyComment[]; memo: string };
export type TextVersion = { title?: string; body: string; replacedAt: string };
export type Commit = { sha: string; subject: string; date: string | null };
export type Changes = {
  files: { path: string; previousPath?: string; status: string; additions: number; deletions: number; patch?: string }[];
  partial: boolean;
  mergeBase?: string;
};

/** `errors`: one line per repository that failed in the last run (the others still synced). */
export type SyncStatus = { running: boolean; lastRunAt: string | null; lastError: string | null; nextRunAt: string | null; configured: boolean; message: string; errors: string[] };
export type PullList = { pulls: PullSummary[]; truncated: boolean };

export type BoardOption = { id: string; name: string };
export type BoardLabel = { id: string; name: string; color: string };
export type BoardItem = {
  id: string; type: 'Issue' | 'PullRequest' | 'DraftIssue'; contentId: string; title: string; body: string;
  number: number | null; repository: string | null; state: string; url: string | null; statusOptionId: string | null; labels: BoardLabel[];
};
/** `truncated`: the board has more items than the 100 read. */
export type ProjectRef = { ownerType: 'user' | 'org'; owner: string; number: number };
export type ProjectSummary = ProjectRef & { title: string; id: string; closed: boolean };
export type Board = { canWrite: boolean; projectId: string; title: string; statusFieldId: string | null; options: BoardOption[]; items: BoardItem[]; labels: BoardLabel[]; repository: string; truncated: boolean };
