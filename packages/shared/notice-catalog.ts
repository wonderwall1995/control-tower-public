import type { Feed, Inventory, Notice, Report } from './security-checker.ts';

/** `affected`: an installed version is in range. `clear`: compared, none is. `unrelated`: the product has no such ecosystem. */
export type NoticeVerdict = 'affected' | 'clear' | 'unrelated' | 'unknown';
/** `added`: affected now but not before this pull request. */
export type NoticeResult = { verdict: NoticeVerdict; reason: string; added?: boolean };

type Version = { parts: number[]; pre: string[] };
function version(text: string): Version | null {
  const plain = text.trim().replace(/^v/, '').split('+')[0]!;
  const dash = plain.indexOf('-');
  const parts = (dash < 0 ? plain : plain.slice(0, dash)).split('.');
  const pre = dash < 0 ? [] : plain.slice(dash + 1).split('.');
  if (parts.length > 3 || parts.some(p => !/^[0-9]+$/.test(p)) || pre.some(p => !/^[0-9A-Za-z-]+$/.test(p))) return null;
  return { parts: [0, 1, 2].map(n => Number(parts[n] ?? 0)), pre };
}
/** Semantic Versioning precedence. */
function order(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return a.parts[i]! - b.parts[i]!;
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    return nx !== ny ? (nx ? -1 : 1) : x < y ? -1 : 1;
  }
  return 0;
}
/** GitHub writes ranges as comparators joined by commas, e.g. `>= 1.0.0, < 1.2.3`. Null when either side is not understood. */
export function inRange(installed: string, range: string): boolean | null {
  const v = version(installed);
  if (!v) return null;
  let all = true;
  for (const part of range.split(',')) {
    const m = /^\s*(>=|<=|>|<|=)\s*(\S+)\s*$/.exec(part), limit = m && version(m[2]!);
    if (!m || !limit) return null;
    const d = order(v, limit);
    all &&= m[1] === '>=' ? d >= 0 : m[1] === '<=' ? d <= 0 : m[1] === '>' ? d > 0 : m[1] === '<' ? d < 0 : d === 0;
  }
  return all;
}

const unknown = (reason: string): NoticeResult => ({ verdict: 'unknown', reason });
export function compareNotice(notice: Notice, inventory?: Inventory): NoticeResult {
  if (!inventory) return unknown('저장소 스캔 전');
  if (!notice.packages?.length) return unknown('공지에 패키지 정보 없음');
  const results = notice.packages.map((p): NoticeResult => {
    if (!inventory.known.includes(p.ecosystem)) return unknown('지원하지 않는 생태계 · ' + p.ecosystem);
    if (!inventory.ecosystems.includes(p.ecosystem)) {
      return inventory.complete ? { verdict: 'unrelated', reason: p.ecosystem + ' 의존성 파일 없음' } : unknown('저장소 파일 목록 일부만 조회');
    }
    if (p.ecosystem !== 'npm') return unknown(p.ecosystem + ' 버전 대조 미지원');
    if (!inventory.lockfile) return unknown('npm 잠금 파일을 읽지 못함');
    const versions = Object.hasOwn(inventory.packages, p.name) ? inventory.packages[p.name]! : [];
    if (!versions.length) return { verdict: 'clear', reason: p.name + ' 미설치' };
    if (!p.range) return unknown(p.name + ' ' + versions.join(', ') + ' · 영향 버전 정보 없음');
    const found = versions.map(v => [v, inRange(v, p.range!)] as const);
    const hit = found.filter(([, r]) => r).map(([v]) => v);
    if (hit.length) return { verdict: 'affected', reason: p.name + ' ' + hit.join(', ') + ' 설치 · 영향 범위 ' + p.range };
    if (found.some(([, r]) => r === null)) return unknown(p.name + ' ' + versions.join(', ') + ' · 버전 해석 실패');
    return { verdict: 'clear', reason: p.name + ' ' + versions.join(', ') + ' · 영향 범위 밖' };
  });
  // The least favourable package decides. An installed package explains `clear` better than one that is not.
  for (const verdict of ['affected', 'unknown'] as const) { const r = results.find(x => x.verdict === verdict); if (r) return r; }
  return results.find(r => r.verdict === 'clear' && !r.reason.endsWith('미설치')) ?? results.find(r => r.verdict === 'clear') ?? results[0]!;
}

// Counts refer to feed entries. An ID match is evidence of an alert, not a package version assessment.
export function noticeCatalog(feeds: Feed[], report?: Pick<Report, 'alerts' | 'alertStatus' | 'inventory'> & { before?: Inventory }) {
  const available = report && report.alertStatus !== 'unavailable' && feeds.some(f => f.updated);
  const ids = new Set(available ? report.alerts.flatMap(a => [a.id, a.cve].filter(Boolean)) : []);
  const judge = (n: Notice): NoticeResult => {
    const result = compareNotice(n, report?.inventory);
    return result.verdict === 'affected' && report?.before ? { ...result, added: compareNotice(n, report.before).verdict !== 'affected' } : result;
  };
  const entries = feeds.flatMap(f => f.notices.map(n => ({
    ...n, source: f.name, match: ids.has(n.id) || Boolean(n.cve && ids.has(n.cve)), result: judge(n),
  })));
  const counts: Record<NoticeVerdict, number> = { affected: 0, clear: 0, unrelated: 0, unknown: 0 };
  for (const n of entries) counts[n.result.verdict]++;
  return {
    entries,
    counts: report?.inventory ? counts : null,
    uniqueCves: new Set(entries.map(n => n.cve).filter(Boolean)).size,
    withRange: entries.filter(n => n.packages?.some(p => p.range)).length,
    linked: available ? entries.filter(n => n.match).length : null,
    incomplete: feeds.some(f => f.stale || !f.updated),
  };
}
