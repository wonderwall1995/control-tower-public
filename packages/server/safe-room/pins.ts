import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { VaultError } from './vault.ts';

export type SavedPin = { path: string; line: number; anchor: string; quote: string; tags: string[]; origin: 'selection' | 'tag' };

// shortcut: keyed by path, so a renamed or deleted note leaves its pins behind; move them in rename/remove once that bites.
const file = (root: string) => join(root, '.local', 'safe-room', 'pins.json');

export async function readPins(root: string): Promise<SavedPin[]> {
  let raw: string;
  try { raw = await readFile(file(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  // A broken file must fail loudly: reading it as empty would let the next save wipe it.
  const value = JSON.parse(raw) as { pins?: unknown };
  if (!Array.isArray(value.pins)) throw new VaultError(500, '핀 파일 형식 오류');
  return value.pins as SavedPin[];
}

/** Replaces the pins of one note; the caller serialises writes. */
export async function savePins(root: string, path: unknown, list: unknown): Promise<SavedPin[]> {
  if (typeof path !== 'string' || !path.endsWith('.md') || path.length > 500 || !Array.isArray(list) || list.length > 500)
    throw new VaultError(400, '핀 목록 오류');
  const next = list.map((p): SavedPin => {
    if (!p || typeof p.quote !== 'string' || !p.quote || p.quote.length > 5000 || !Number.isInteger(p.line) || typeof p.anchor !== 'string'
      || !Array.isArray(p.tags) || !p.tags.every((t: unknown) => typeof t === 'string') || (p.origin !== 'selection' && p.origin !== 'tag'))
      throw new VaultError(400, '핀 항목 오류');
    return { path, line: p.line, anchor: p.anchor, quote: p.quote, tags: p.tags, origin: p.origin };
  });
  const pins = [...(await readPins(root)).filter(p => p.path !== path), ...next];
  await mkdir(join(root, '.local', 'safe-room'), { recursive: true });
  await writeFile(file(root) + '.tmp', JSON.stringify({ pins }, null, 2), 'utf8');
  await rename(file(root) + '.tmp', file(root));
  return pins;
}
