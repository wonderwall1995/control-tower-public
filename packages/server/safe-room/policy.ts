import { readFileSync } from 'node:fs';
import { defaultPolicy, parsePolicy } from '@control-tower/shared/safe-room/policy.ts';

export function loadPolicy(file?: string) {
  if (file === undefined) return defaultPolicy;
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('정책 JSON 파일을 읽거나 해석할 수 없습니다.'); }
  return parsePolicy(raw);
}
