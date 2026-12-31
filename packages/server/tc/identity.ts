import { createHash } from 'node:crypto';
import type { Config, Source } from './config.ts';

export function traceScope(cfg: Config, src: Source): string {
  const doc = cfg.provider.type === 'file' ? cfg.provider.path : src.spreadsheetId ?? cfg.provider.spreadsheetId;
  return createHash('sha256').update(JSON.stringify([cfg.provider.type, doc, src.key, src.sheet])).digest('hex');
}
