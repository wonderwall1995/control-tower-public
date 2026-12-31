// API Factory in the central settings (REQ-0027): section "api-factory" holds the work folder and up to 12 target repositories.
// The old <work folder>/targets.json is imported once when the section was never saved, or on request when it has no targets;
// nothing is merged or overwritten, and the file is left in place.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SettingsStore } from '../settings.ts';
import { readSection, saveSection, SectionError } from '../settings-sections.ts';

type TargetRow = { repository: string; repo: string; target: string; profile: string; observed: string[] };

/** The old file as rows, or why it cannot be imported. A missing file is `null` (nothing to import), not an error. */
async function oldTargets(dir: string): Promise<TargetRow[] | null> {
  let text: string;
  try { text = await readFile(path.join(dir, 'targets.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new SectionError(`targets.json을 읽지 못했습니다: ${(error as Error).message}`); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new SectionError('targets.json 형식 오류(JSON이 아님). 파일은 그대로 두었습니다.'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SectionError('targets.json은 { "owner/name": { repo, target } } 형식이어야 합니다. 파일은 그대로 두었습니다.');
  return Object.entries(raw as Record<string, Record<string, unknown> | null>).map(([repository, t]) => ({
    repository, repo: typeof t?.repo === 'string' ? t.repo : '', target: typeof t?.target === 'string' ? t.target : '',
    profile: typeof t?.profile === 'string' ? t.profile : '', observed: Array.isArray(t?.observed) ? t.observed.filter((x): x is string => typeof x === 'string') : [],
  }));
}

/**
 * Imports targets.json into the section. `whenUnset`: only when the section was never saved (server start); otherwise (the Settings
 * button) only when the saved list is empty. All rows are checked like a save from the page (count, format, duplicates) before anything is stored.
 */
export async function importFactoryTargets(store: SettingsStore, dir: string, whenUnset: boolean): Promise<string> {
  const stored = await store.read('api-factory');
  if (whenUnset && stored.value !== undefined) return '이미 설정에 있어 가져오지 않았습니다.';
  const section = await readSection(store, 'api-factory');
  if ((section.values.targets as unknown[]).length) throw new SectionError('대상 저장소가 이미 있어 가져오지 않았습니다(합치거나 덮어쓰지 않음).');
  const rows = await oldTargets(dir);
  if (!rows) return `${path.join(dir, 'targets.json')} 파일이 없어 가져올 것이 없습니다.`;
  if (rows.length > 12) throw new SectionError(`targets.json에 대상이 ${rows.length}개 있어 가져오지 않았습니다(최대 12개). 파일은 그대로 두었습니다.`);
  // The version check makes this a no-op error if the section changed meanwhile.
  await saveSection(store, 'api-factory', { values: { ...section.values, targets: rows }, version: section.version });
  return `targets.json의 대상 ${rows.length}개를 가져왔습니다(파일은 그대로).`;
}

/** The list back in the shape FactoryQueue checks; undefined while the section was never saved (then targets.json is read). */
export function factoryTargets(value: unknown): Record<string, unknown> | undefined {
  const rows = (value as { targets?: TargetRow[] } | undefined)?.targets;
  if (!rows) return undefined;
  return Object.fromEntries(rows.map(r => [r.repository, { repo: r.repo, target: r.target, ...(r.profile ? { profile: r.profile } : {}), ...(r.observed.length ? { observed: r.observed } : {}) }]));
}
