// GitHub ProjectsV2 as the BTS board (REQ-0024): read the board, create, edit, close/reopen, label and move items.
// TestRail and Jira are settings only for now. Every write goes through GraphQL with the token from the central settings.
import type { Board, BoardItem, BoardLabel } from '@control-tower/shared/git-tracker.ts';
import type { GitHub } from '../github.ts';

export class BoardError extends Error {}
/** items: how many board items to read (GT settings, GitHub max 100). */
export type BoardConfig = { ownerType: 'user' | 'org'; owner: string; number: number; repository: string; items?: number };

type Labels = { nodes: BoardLabel[] };
type Content =
  | { __typename: 'Issue' | 'PullRequest'; id: string; number: number; title: string; body: string; state: string; url: string; repository: { nameWithOwner: string }; labels: Labels }
  | { __typename: 'DraftIssue'; id: string; title: string; body: string };
type ProjectNode = {
  id: string; title: string;
  viewerCanUpdate: boolean; closed: boolean;
  fields: { nodes: ({ id: string; name: string; options?: { id: string; name: string }[] } | Record<string, never>)[] };
  items: { pageInfo: { hasNextPage: boolean }; nodes: { id: string; status: { optionId: string } | null; content: Content | null }[] };
};

const CONTENT = `content { __typename
  ... on Issue { id number title body state url repository { nameWithOwner } labels(first: 20) { nodes { id name color } } }
  ... on PullRequest { id number title body state url repository { nameWithOwner } labels(first: 20) { nodes { id name color } } }
  ... on DraftIssue { id title body } }`;
const projectQuery = (items: number) => `id title viewerCanUpdate closed
  fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
  items(first: ${items}, orderBy: { field: POSITION, direction: ASC }) { pageInfo { hasNextPage } nodes { id status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } } ${CONTENT} } }`;

function toItem(node: ProjectNode['items']['nodes'][number]): BoardItem | null {
  const c = node.content;
  if (!c) return null;
  if (c.__typename === 'DraftIssue') return { id: node.id, type: 'DraftIssue', contentId: c.id, title: c.title, body: c.body, number: null, repository: null, state: 'DRAFT', url: null, statusOptionId: node.status?.optionId ?? null, labels: [] };
  return { id: node.id, type: c.__typename, contentId: c.id, title: c.title, body: c.body, number: c.number, repository: c.repository.nameWithOwner, state: c.state, url: c.url,
    statusOptionId: node.status?.optionId ?? null, labels: c.labels.nodes };
}

export class ProjectsBoard {
  private readonly github: GitHub;
  private readonly config: BoardConfig;
  constructor(github: GitHub, config: BoardConfig) { this.github = github; this.config = config; }

  private async project(): Promise<ProjectNode> {
    const scope = this.config.ownerType === 'org' ? 'organization' : 'user';
    const data = await this.github.graphql<Record<string, { projectV2: ProjectNode | null } | null>>(
      `query($owner: String!, $number: Int!) { ${scope}(login: $owner) { projectV2(number: $number) { ${projectQuery(Math.min(100, Math.max(1, Math.trunc(this.config.items ?? 100))))} } } }`, { owner: this.config.owner, number: this.config.number });
    const project = data[scope]?.projectV2;
    if (!project) throw new BoardError('ProjectsV2 보드를 찾지 못했습니다. 소유자·번호와 토큰의 project 권한을 확인하세요.');
    return project;
  }

  private async repository(): Promise<{ id: string; labels: BoardLabel[] } | null> {
    if (!this.config.repository) return null;
    const [owner, name] = this.config.repository.split('/');
    const data = await this.github.graphql<{ repository: { id: string; labels: Labels } | null }>(
      'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id labels(first: 100) { nodes { id name color } } } }', { owner, name });
    if (!data.repository) throw new BoardError(`이슈 저장소를 찾지 못했습니다: ${this.config.repository}`);
    return { id: data.repository.id, labels: data.repository.labels.nodes };
  }

  async read(): Promise<Board> {
    const [project, repo, scope] = await Promise.all([this.project(), this.repository(), this.github.projectWriteScope?.()]);
    const status = project.fields.nodes.find((f): f is { id: string; name: string; options: { id: string; name: string }[] } => 'name' in f && f.name === 'Status' && Array.isArray(f.options));
    return { canWrite: project.viewerCanUpdate && !project.closed && scope !== false, projectId: project.id, title: project.title, statusFieldId: status?.id ?? null, options: status?.options ?? [],
      items: project.items.nodes.map(toItem).filter((i): i is BoardItem => i !== null), labels: repo?.labels ?? [], repository: this.config.repository,
      truncated: project.items.pageInfo?.hasNextPage ?? false };
  }

  /** A real issue in the configured repository (added to the board), or a draft when no repository is set. */
  async create(input: { title: string; body: string; statusOptionId?: string }): Promise<void> {
    const board = await this.read();
    if (!board.canWrite) throw new BoardError('읽기 전용 보드입니다.');
    if (input.statusOptionId && !board.options.some(o => o.id === input.statusOptionId)) throw new BoardError('보드의 상태를 확인하세요.');
    const repo = await this.repository();
    let itemId: string;
    if (repo) {
      const created = await this.github.graphql<{ createIssue: { issue: { id: string } } }>(
        'mutation($repo: ID!, $title: String!, $body: String) { createIssue(input: { repositoryId: $repo, title: $title, body: $body }) { issue { id } } }', { repo: repo.id, title: input.title, body: input.body });
      const added = await this.github.graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
        'mutation($project: ID!, $content: ID!) { addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } } }', { project: board.projectId, content: created.createIssue.issue.id });
      itemId = added.addProjectV2ItemById.item.id;
    } else {
      const added = await this.github.graphql<{ addProjectV2DraftIssue: { projectItem: { id: string } } }>(
        'mutation($project: ID!, $title: String!, $body: String) { addProjectV2DraftIssue(input: { projectId: $project, title: $title, body: $body }) { projectItem { id } } }', { project: board.projectId, title: input.title, body: input.body });
      itemId = added.addProjectV2DraftIssue.projectItem.id;
    }
    if (input.statusOptionId) await this.setStatus(board, itemId, input.statusOptionId);
  }

  async update(itemId: string, change: { title?: string; body?: string; state?: 'open' | 'closed'; statusOptionId?: string; addLabelIds?: string[]; removeLabelIds?: string[] }): Promise<void> {
    const board = await this.read();
    if (!board.canWrite) throw new BoardError('읽기 전용 보드입니다.');
    const item = board.items.find(i => i.id === itemId);
    if (!item) throw new BoardError('보드에 없는 항목입니다.');
    if (change.title !== undefined || change.body !== undefined) {
      // Only the fields the user changed go into the mutation: an unchanged field is never re-sent from this read,
      // so someone else's edit made in between is not overwritten (REQ-0024 review).
      const fields: Record<string, string> = {};
      if (change.title !== undefined) fields.title = change.title;
      if (change.body !== undefined) fields.body = change.body;
      const names = Object.keys(fields);
      const input = names.map(name => `${name}: $${name}`).join(', ');
      const declared = names.map(name => `, $${name}: String!`).join('');
      const mutation = item.type === 'Issue' ? `updateIssue(input: { id: $id, ${input} }) { clientMutationId }`
        : item.type === 'PullRequest' ? `updatePullRequest(input: { pullRequestId: $id, ${input} }) { clientMutationId }`
        : `updateProjectV2DraftIssue(input: { draftIssueId: $id, ${input} }) { clientMutationId }`;
      await this.github.graphql(`mutation($id: ID!${declared}) { ${mutation} }`, { id: item.contentId, ...fields });
    }
    if (change.state) {
      if (item.type === 'DraftIssue') throw new BoardError('초안 항목은 닫거나 다시 열 수 없습니다.');
      const verb = `${change.state === 'closed' ? 'close' : 'reopen'}${item.type === 'Issue' ? 'Issue' : 'PullRequest'}`;
      const key = item.type === 'Issue' ? 'issueId' : 'pullRequestId';
      await this.github.graphql(`mutation($id: ID!) { ${verb}(input: { ${key}: $id }) { clientMutationId } }`, { id: item.contentId });
    }
    if (change.addLabelIds?.length || change.removeLabelIds?.length) {
      if (item.type === 'DraftIssue') throw new BoardError('초안 항목에는 라벨을 붙일 수 없습니다.');
      if (change.addLabelIds?.length) await this.github.graphql('mutation($id: ID!, $labels: [ID!]!) { addLabelsToLabelable(input: { labelableId: $id, labelIds: $labels }) { clientMutationId } }', { id: item.contentId, labels: change.addLabelIds });
      if (change.removeLabelIds?.length) await this.github.graphql('mutation($id: ID!, $labels: [ID!]!) { removeLabelsFromLabelable(input: { labelableId: $id, labelIds: $labels }) { clientMutationId } }', { id: item.contentId, labels: change.removeLabelIds });
    }
    if (change.statusOptionId) await this.setStatus(board, itemId, change.statusOptionId);
  }

  private async setStatus(board: Board, itemId: string, optionId: string) {
    if (!board.statusFieldId || !board.options.some(o => o.id === optionId)) throw new BoardError('보드에 Status 필드나 그 선택지가 없습니다.');
    await this.github.graphql('mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { clientMutationId } }',
      { project: board.projectId, item: itemId, field: board.statusFieldId, option: optionId });
  }
}
