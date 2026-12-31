// Minimal GitHub client for the PR feature (REQ-0024): REST for pull requests and their timeline, GraphQL for ProjectsV2.
// Tokens come from the central settings (.local); nothing here stores them.
export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export interface GitHub {
  /** Classic PAT scopes are reported on REST responses. Other types may omit this header. */
  projectWriteScope?(): Promise<boolean | undefined>;
  rest<T>(path: string): Promise<T>;
  /** Follows `Link: rel="next"` up to `maxPages`, concatenating array pages. `complete` is false when pages were left. */
  restPages<T>(path: string, maxPages?: number): Promise<{ items: T[]; complete: boolean }>;
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
}

const API = 'https://api.github.com';

export function gitHub(token: string, fetchImpl: typeof fetch = fetch): GitHub {
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'control-tower' };
  async function request(url: string, init: RequestInit = {}) {
    const response = await fetchImpl(url, { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: string } | null;
      throw new GitHubError(response.status, `GitHub ${response.status}: ${body?.message ?? response.statusText}`);
    }
    return response;
  }
  return {
    async projectWriteScope() {
      const response = await request(`${API}/user`);
      const scopes = response.headers.get('x-oauth-scopes')?.split(',').map(scope => scope.trim());
      await response.body?.cancel();
      return scopes?.length && scopes[0] ? scopes.includes('project') : undefined;
    },
    async rest<T>(path: string) { return await (await request(`${API}${path}`)).json() as T; },
    async restPages<T>(path: string, maxPages = 10) {
      const items: T[] = [];
      let url: string | null = `${API}${path}${path.includes('?') ? '&' : '?'}per_page=100`;
      for (let page = 0; url && page < maxPages; page++) {
        const response = await request(url);
        items.push(...await response.json() as T[]);
        url = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1] ?? null;
      }
      return { items, complete: url === null };
    },
    async graphql<T>(query: string, variables: Record<string, unknown> = {}) {
      const response = await request(`${API}/graphql`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
      const body = await response.json() as { data?: T; errors?: { message: string }[] };
      if (body.errors?.length) throw new GitHubError(400, `GitHub GraphQL: ${body.errors.map(e => e.message).join('; ')}`);
      return body.data as T;
    },
  };
}

/**
 * Several tokens as one client: a call a token may not make (401, 403, 404, or a GraphQL "cannot resolve") goes to the next one.
 * Each token reaches its own repositories, so the first that answers is the right one.
 */
export function gitHubAny(tokens: string[], make: (token: string) => GitHub = gitHub): GitHub {
  async function first<T>(call: (github: GitHub) => Promise<T>): Promise<T> {
    let refused: unknown = new GitHubError(401, 'GitHub 토큰이 없습니다.');
    for (const token of tokens) {
      try { return await call(make(token)); }
      catch (error) {
        if (!(error instanceof GitHubError) || ![400, 401, 403, 404].includes(error.status)) throw error;
        refused = error;
      }
    }
    throw refused;
  }
  return {
    rest: <T>(path: string) => first(g => g.rest<T>(path)),
    restPages: <T>(path: string, maxPages?: number) => first(g => g.restPages<T>(path, maxPages)),
    graphql: <T>(query: string, variables?: Record<string, unknown>) => first(g => g.graphql<T>(query, variables)),
  };
}
