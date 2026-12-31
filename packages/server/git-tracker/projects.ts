import type { ProjectRef, ProjectSummary } from '@control-tower/shared/git-tracker.ts';
import type { GitHub } from '../github.ts';
import { BoardError } from './board.ts';

type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };

async function pages<T>(fetchPage: (after: string | null) => Promise<Page<T>>) {
  const result: T[] = [];
  let after: string | null = null;
  do {
    const page = await fetchPage(after);
    result.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === after) throw new BoardError('GitHub 페이지 정보를 확인하세요.');
    after = page.pageInfo.endCursor;
  } while (after);
  return result;
}

export async function listProjects(github: GitHub) {
  const { viewer } = await github.graphql<{ viewer: { login: string } }>('query { viewer { login } }');
  const owners: Pick<ProjectRef, 'owner' | 'ownerType'>[] = [{ owner: viewer.login, ownerType: 'user' }];
  const errors: string[] = [];
  try {
    const orgs = await pages(async after => {
      const data = await github.graphql<{ viewer: { organizations: Page<{ login: string }> } }>(
        'query($after: String) { viewer { organizations(first: 100, after: $after) { nodes { login } pageInfo { hasNextPage endCursor } } } }', { after });
      return data.viewer.organizations;
    });
    for (const org of orgs) owners.push({ owner: org.login, ownerType: 'org' });
  } catch {
    errors.push('조직 목록을 읽지 못했습니다. 조직 조회 권한을 확인하세요.');
  }
  const projects: ProjectSummary[] = [];
  for (const ref of owners) {
    const scope = ref.ownerType === 'org' ? 'organization' : 'user';
    try {
      const rows = await pages(async after => {
        const result = await github.graphql<Record<string, { projectsV2: Page<Omit<ProjectSummary, 'owner' | 'ownerType'>> }>>(
          `query($owner: String!, $after: String) { ${scope}(login: $owner) { projectsV2(first: 100, after: $after) { nodes { id number title closed } pageInfo { hasNextPage endCursor } } } }`,
          { owner: ref.owner, after });
        return result[scope]!.projectsV2;
      });
      for (const row of rows) projects.push({ ...ref, ...row });
    } catch {
      errors.push(`${ref.owner}의 프로젝트를 읽지 못했습니다.`);
    }
  }
  return { projects, errors };
}
