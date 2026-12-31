// GitHub tokens shared by every feature (REQ-0053, DEC-0047): up to six, in the central settings section "github".
// The page sees each token's id and account name, never the token.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { gitHub, GitHubError, type GitHub } from './github.ts';
import type { SettingsStore } from './settings.ts';

const SECTION = 'github';
export const MAX_TOKENS = 6;
export type GitHubToken = { id: string; login: string; token: string };
type Account = { id: string; login: string };

/** GT's single token from before this section existed: used until the list is first changed. */
async function earlier(store: SettingsStore): Promise<GitHubToken[]> {
  const token = (await store.read('git-tracker')).secrets.githubToken;
  return token ? [{ id: 'gt', login: '이전 GT 토큰', token }] : [];
}

export async function readGitHubTokens(store: SettingsStore): Promise<GitHubToken[]> {
  const { value, secrets } = await store.read(SECTION);
  const accounts = (value as { accounts?: Account[] } | undefined)?.accounts;
  if (!accounts) return earlier(store);
  return accounts.filter(a => secrets[a.id]).map(a => ({ ...a, token: secrets[a.id]! }));
}

/** One change of the list as one step, starting from what the previous change stored. */
async function change(store: SettingsStore, edit: (tokens: GitHubToken[]) => GitHubToken[]) {
  const before = await earlier(store);
  await store.update(SECTION, ({ value, secrets }) => {
    const accounts = (value as { accounts?: Account[] } | undefined)?.accounts;
    const next = edit(accounts ? accounts.filter(a => secrets[a.id]).map(a => ({ ...a, token: secrets[a.id]! })) : before);
    return { value: { accounts: next.map(({ id, login }) => ({ id, login })) }, secrets: Object.fromEntries(next.map(t => [t.id, t.token])) };
  });
}

export const addGitHubToken = (store: SettingsStore, token: string, login: string) => change(store, tokens => {
  if (tokens.some(t => t.token === token)) throw new GitHubError(409, '이미 등록한 토큰입니다.');
  if (tokens.length >= MAX_TOKENS) throw new GitHubError(409, `토큰은 ${MAX_TOKENS}개까지 등록할 수 있습니다.`);
  return [...tokens, { id: randomBytes(6).toString('hex'), login, token }];
});

export const removeGitHubToken = (store: SettingsStore, id: string) => change(store, tokens => tokens.filter(t => t.id !== id));

export async function githubTokenRoutes(app: FastifyInstance, o: { settings: SettingsStore; sameOrigin: (request: FastifyRequest) => boolean;
  client?: (token: string) => GitHub; onChange?: () => void }) {
  const list = async () => ({ max: MAX_TOKENS, tokens: (await readGitHubTokens(o.settings)).map(({ id, login }) => ({ id, login })) });
  app.get('/api/settings/github-tokens', { schema: { tags: ['settings'], summary: 'GitHub 토큰 목록(계정 이름만, 토큰 값 없음)' } }, list);
  app.post('/api/settings/github-tokens', { schema: { tags: ['settings'], summary: 'GitHub 토큰 추가(GitHub에서 확인 뒤 저장, 최대 6개)',
    body: { type: 'object', additionalProperties: false, required: ['token'], properties: { token: { type: 'string', pattern: '^[A-Za-z0-9_]{20,255}$' } } } } },
  async (request, reply) => {
    if (!o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    const { token } = request.body as { token: string };
    try {
      const { login } = await (o.client ?? gitHub)(token).rest<{ login: string }>('/user');
      await addGitHubToken(o.settings, token, login);
    } catch (error) {
      if (error instanceof GitHubError) return reply.code(error.status === 409 ? 409 : 400).send({ error: error.message });
      throw error;
    }
    o.onChange?.();
    return list();
  });
  app.delete('/api/settings/github-tokens/:id', { schema: { tags: ['settings'], summary: 'GitHub 토큰 지우기',
    params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-z0-9]{1,20}$' } } } } },
  async (request, reply) => {
    if (!o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    await removeGitHubToken(o.settings, (request.params as { id: string }).id);
    o.onChange?.();
    return list();
  });
}
