import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { inRange } from '@control-tower/shared/notice-catalog.ts';
import type { Feed } from '@control-tower/shared/security-checker.ts';
import type { ScriptRun, Step } from '@control-tower/shared/script-scan.ts';
import { lockedPackages } from '../inventory.ts';

function npmPackages(text: string) {
  const lock = JSON.parse(text);
  if (!lock.packages || lock.lockfileVersion < 2) throw new Error();
  const result: Record<string, string[]> = Object.create(null);
  for (const [key, entry] of Object.entries(lock.packages) as [string, { version?: string; name?: string }][]) {
    if (!key.includes('node_modules/') || !entry.version) continue;
    const name = entry.name ?? key.split('node_modules/').pop()!;
    (result[name] ??= []).push(entry.version);
  }
  return result;
}

export async function compare(run: ScriptRun, folder: string, feeds: Feed[], step: Step) {
  const locks = run.files.filter(f => !f.excluded && /(^|\/)(pnpm-lock\.yaml|package-lock\.json)$/.test(f.path));
  run.feeds = feeds.map(({ name, updated, stale, notices }) => ({ name, updated, stale, count: notices.length }));
  const seen = new Set<string>();
  const unknown = new Set<string>();
  let compared = 0;
  const related = new Map<string, string[]>();
  for (const feed of feeds) for (const notice of feed.notices) {
    if (!notice.cve) continue;
    const names = related.get(notice.cve) ?? [];
    names.push(feed.name);
    related.set(notice.cve, names);
  }
  for (const lock of locks) {
    const raw = await readFile(path.join(folder, lock.path), 'utf8');
    const packages = lock.path.endsWith('yaml') ? lockedPackages(raw) : npmPackages(raw);
    if (!Object.keys(packages).length) { step.state = 'unsupported'; continue; }
    for (const feed of feeds) for (const notice of feed.notices) {
      for (const item of notice.packages ?? []) {
        if (item.ecosystem !== 'npm' || !Object.hasOwn(packages, item.name)) continue;
        for (const installed of packages[item.name]) {
          const key = JSON.stringify([lock.path, notice.cve ?? notice.id, item.name, installed]);
          const hit = item.range ? inRange(installed, item.range) : null;
          if (hit === null) { unknown.add(key); continue; }
          compared++;
          if (!hit || seen.has(key)) continue;
          seen.add(key);
          run.findings.push({ tool: step.tool, file: lock.path, rule: notice.id, package: item.name, installed,
            range: item.range!, fix: item.fix, severity: notice.level, cve: notice.cve ?? undefined,
            evidence: [...new Set([feed.name, ...related.get(notice.cve ?? '') ?? []])].join(' · ') });
        }
      }
    }
    lock.checked.push(step.tool);
  }
  step.detail = compared + '건 대조 · ' + unknown.size + '건 미확인';
  if (!locks.length || !feeds.some(f => f.notices.some(n => n.packages?.length)) || feeds.some(f => f.stale) || unknown.size) {
    step.state = 'unsupported';
    if (!locks.length) step.detail = '지원하는 npm 잠금 파일 없음';
    else if (feeds.some(f => f.stale)) step.detail += ' · 일부 공지 갱신 실패';
  }
}
