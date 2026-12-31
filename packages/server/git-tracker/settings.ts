// PR section of the central settings (REQ-0024). Plain values go back to the page; tokens and API keys never do.
import type { GitTrackerSettings, GitTrackerSettingsInput } from '@control-tower/shared/git-tracker.ts';
import type { SettingsStore } from '../settings.ts';

export const SECTION = 'git-tracker';
type Plain = Omit<GitTrackerSettings, 'github' | 'bts'> & { github: { pollMinutes: number; account?: string }; bts: { kind: GitTrackerSettings['bts']['kind'];
  projectsV2: GitTrackerSettings['bts']['projectsV2']; testrail: { url: string; user: string }; jira: { url: string; email: string; project: string } } };
type Secret = { githubToken?: string; webhookToken?: string; testrailApiKey?: string; jiraApiToken?: string };

const DEFAULTS: Plain = { github: { pollMinutes: 5 }, repos: [], limits: { pulls: 100, timelinePages: 20, list: 300, board: 100 }, bts: { kind: null,
  projectsV2: { ownerType: 'user', owner: '', number: null, repository: '' }, testrail: { url: '', user: '' }, jira: { url: '', email: '', project: '' } } };

export class SettingsError extends Error {}
const REPO = /^(?![.]{1,2}\/)[A-Za-z0-9_.-]{1,100}\/(?![.]{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
const OWNER = /^[A-Za-z0-9-]{1,39}$/;
const httpsUrl = (value: string, name: string) => {
  if (value === '') return value;
  let url: URL;
  try { url = new URL(value); } catch { throw new SettingsError(`${name} 주소 형식이 올바르지 않습니다.`); }
  if (url.protocol !== 'https:') throw new SettingsError(`${name} 주소는 https여야 합니다.`);
  return url.origin + url.pathname.replace(/\/+$/, '');
};

export async function readGitTrackerSettings(store: SettingsStore): Promise<{ plain: Plain; secrets: Secret }> {
  const { value, secrets } = await store.read(SECTION);
  const v = (value ?? {}) as Partial<Plain>;
  return { plain: { github: { ...DEFAULTS.github, ...v.github }, repos: v.repos ?? [], limits: { ...DEFAULTS.limits, ...v.limits }, bts: { ...DEFAULTS.bts, ...v.bts,
    projectsV2: { ...DEFAULTS.bts.projectsV2, ...v.bts?.projectsV2 }, testrail: { ...DEFAULTS.bts.testrail, ...v.bts?.testrail }, jira: { ...DEFAULTS.bts.jira, ...v.bts?.jira } } },
    secrets: secrets as Secret };
}

export function publicSettings(plain: Plain, secrets: Secret): GitTrackerSettings {
  return { github: { ...plain.github, tokenSet: Boolean(secrets.githubToken), webhookTokenSet: Boolean(secrets.webhookToken) },
    repos: plain.repos, limits: plain.limits,
    bts: { kind: plain.bts.kind, projectsV2: plain.bts.projectsV2,
      testrail: { ...plain.bts.testrail, apiKeySet: Boolean(secrets.testrailApiKey) }, jira: { ...plain.bts.jira, apiTokenSet: Boolean(secrets.jiraApiToken) } } };
}

/** Validates and stores the page's input. A secret left out keeps its stored value; an empty string removes it. */
export async function saveGitTrackerSettings(store: SettingsStore, input: GitTrackerSettingsInput): Promise<GitTrackerSettings> {
  const repos = [...new Set((input.repos ?? []).map(r => r.trim()).filter(Boolean))];
  for (const r of repos) if (!REPO.test(r)) throw new SettingsError(`저장소는 owner/name 형식입니다: ${r}`);
  const p = input.bts.projectsV2 ?? DEFAULTS.bts.projectsV2;
  if (p.owner && !OWNER.test(p.owner)) throw new SettingsError('ProjectsV2 소유자 이름 형식이 올바르지 않습니다.');
  if (p.repository && !REPO.test(p.repository)) throw new SettingsError('ProjectsV2 이슈 저장소는 owner/name 형식입니다.');
  const plain: Plain = { github: { pollMinutes: input.github.pollMinutes, account: input.github.account }, repos, limits: { ...DEFAULTS.limits, ...input.limits }, bts: { kind: input.bts.kind,
    projectsV2: { ownerType: p.ownerType, owner: p.owner, number: p.number, repository: p.repository },
    testrail: { url: httpsUrl(input.bts.testrail.url.trim(), 'TestRail'), user: input.bts.testrail.user.trim() },
    jira: { url: httpsUrl(input.bts.jira.url.trim(), 'Jira'), email: input.bts.jira.email.trim(), project: input.bts.jira.project.trim() } } };
  const pick = (given: string | undefined, kept: string | undefined) => given === undefined ? kept : given.trim() || undefined;
  // Kept secrets are taken inside the store step, from the latest saved values (REQ-0027 review: a removed token must not come back).
  const saved = await store.update(SECTION, current => {
    const previous = current.value as Partial<Plain> | undefined;
    if (!input.bts.projectsV2 && previous?.bts?.projectsV2) plain.bts.projectsV2 = previous.bts.projectsV2;
    const old = current.secrets as Secret;
    const secrets: Secret = { githubToken: pick(input.github.token, old.githubToken), webhookToken: pick(input.github.webhookToken, old.webhookToken),
      testrailApiKey: pick(input.bts.testrail.apiKey, old.testrailApiKey), jiraApiToken: pick(input.bts.jira.apiToken, old.jiraApiToken) };
    return { value: plain, secrets: Object.fromEntries(Object.entries(secrets).filter(([, v]) => v)) as Record<string, string> };
  });
  return publicSettings(plain, saved.secrets as Secret);
}
