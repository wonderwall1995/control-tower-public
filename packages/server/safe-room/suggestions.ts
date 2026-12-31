import { defaultPolicy } from '@control-tower/shared/safe-room/policy.ts';
import { createHash } from 'node:crypto';
import { suggestions, type Feedback, type Penalty, type SuggestionReport } from '@control-tower/shared/safe-room/catalog.ts';

export function suggestionReport(path: string, files: { path: string; text: string }[], records: Feedback[],
  mode: 'fixed' | 'adjusted' = 'adjusted', policy = defaultPolicy): SuggestionReport {
  const penalties = new Map<string, Penalty>();
  for (const r of records) if (r.penalty) penalties.set(r.path, r.penalty);
  const active = new Set<string>();
  const items = suggestions(path, files, records.map(r => r.path), mode, {
    penalties, active, digest: value => createHash('sha256').update(value).digest('hex')
  }, policy);
  const texts = new Map(files.map(f => [f.path, f.text]));
  const hashes = new Map<string, string>();
  for (const item of items) for (const end of [item.from, item.to]) {
    if (!hashes.has(end.path)) hashes.set(end.path, createHash('sha256').update(texts.get(end.path)!).digest('hex'));
    end.hash = hashes.get(end.path);
  }
  return { items, active: [...active] };
}
