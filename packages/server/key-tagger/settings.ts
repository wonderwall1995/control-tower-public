// KT DB slots and Hermes profiles in the central settings (REQ-0027): section "key-tagger", both kept as secrets (passwords, API keys).
// The old .local/key-tagger files are imported once when a value was never stored, and left in place.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SettingsStore } from '../settings.ts';
import type { KeyTaggerStored } from './mount.ts';

type Key = 'slots' | 'hermes';
const FILES: Record<Key, string> = { slots: 'db-slots.json', hermes: 'hermes-config.json' };

async function oldJson(file: string): Promise<unknown> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  try { return JSON.parse(text); }
  catch { console.error(`${file} 형식 오류로 가져오지 않았습니다(파일은 그대로).`); return undefined; }
}

export async function keyTaggerStored(store: SettingsStore, oldDir: string): Promise<KeyTaggerStored> {
  const save = (key: Key, value: unknown) => store.update('key-tagger', current => ({ value: current.value, secrets: { ...current.secrets, [key]: JSON.stringify(value) } }));
  const { secrets } = await store.read('key-tagger');
  const loaded: Record<Key, unknown> = { slots: undefined, hermes: undefined };
  for (const key of ['slots', 'hermes'] as const) {
    if (secrets[key]) { loaded[key] = JSON.parse(secrets[key]); continue; }
    const old = await oldJson(path.join(oldDir, FILES[key]));
    if (old !== undefined) { await save(key, old); loaded[key] = old; }
  }
  // Each save changes only its own value inside one store step; mount.ts updates its memory copy after this resolves.
  return { ...loaded, save: async (key, value) => { await save(key, value); } };
}
