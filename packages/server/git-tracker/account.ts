import type { SettingsStore } from '../settings.ts';
import { readGitHubTokens } from '../github-tokens.ts';
import type { GitHub } from '../github.ts';
import { readGitTrackerSettings, SettingsError } from './settings.ts';

export async function selectedAccount(settings: SettingsStore) {
  const { plain } = await readGitTrackerSettings(settings);
  const tokens = await readGitHubTokens(settings);
  const id = plain.github.account;
  const account = id ? tokens.find(t => t.id === id) : tokens[0];
  if (!account) throw new SettingsError('Settings → GT에서 사용할 GitHub 계정을 확인하세요.');
  return { account, plain };
}

export async function repositories(github: GitHub) {
  const result = await github.restPages<{ full_name: string }>('/user/repos?sort=updated', 100);
  return { repos: result.items.map(r => r.full_name), complete: result.complete };
}

export async function checkRepository(github: GitHub, repo: string) {
  const data = await github.rest<{ full_name: string; permissions?: { pull: boolean } }>(`/repos/${repo}`);
  if (!data.permissions?.pull || data.full_name.toLowerCase() !== repo.toLowerCase()) {
    throw new SettingsError('선택한 계정에 저장소 조회 권한이 없습니다.');
  }
}
