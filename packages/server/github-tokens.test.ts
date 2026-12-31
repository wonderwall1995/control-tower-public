import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addGitHubToken, readGitHubTokens, removeGitHubToken } from './github-tokens.ts';
import { gitHubAny, GitHubError, type GitHub } from './github.ts';
import { SettingsStore } from './settings.ts';

test('keeps up to six tokens, starting from the earlier GT token', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tokens-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SettingsStore(dir);
  await store.update('git-tracker', () => ({ value: {}, secrets: { githubToken: 'old' } }));
  assert.deepEqual((await readGitHubTokens(store)).map(x => x.token), ['old']);
  for (let i = 1; i <= 5; i++) await addGitHubToken(store, `t${i}`, 'me');
  await assert.rejects(addGitHubToken(store, 't6', 'me'), /6개/);
  await assert.rejects(addGitHubToken(store, 't1', 'me'), /이미/);
  for (const token of await readGitHubTokens(store)) await removeGitHubToken(store, token.id);
  // Removing everything must not bring the earlier token back.
  assert.deepEqual(await readGitHubTokens(store), []);
});

test('tries the next token when one cannot see the repository', async () => {
  const make = (name: string) => ({ rest: async () => { if (name === 'a') throw new GitHubError(404, 'no'); return name; } }) as unknown as GitHub;
  assert.equal(await gitHubAny(['a', 'b'], make).rest('/repos/o/r'), 'b');
  await assert.rejects(gitHubAny(['a'], make).rest('/repos/o/r'), /no/);
});
