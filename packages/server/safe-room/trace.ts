import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { blocks, plain, inVault } from '../../shared/safe-room/links.ts';
import { refs, type Impact, type Passage, type TraceLink, type TraceReport } from '../../shared/safe-room/trace.ts';
import { executionColumnsOf, type Config } from '../tc/config.ts';
import { isDeprecated } from '../tc/context.ts';
import { traceScope } from '../tc/identity.ts';
import { hashFields } from '../tc/model.ts';
import { JsonStore } from '../tc/store.ts';
import { checklist, type Evidence } from './checklist.ts';
import { Vault } from './vault.ts';

function passages(text: string): Passage[] {
  return blocks(text).filter(b => b.kind !== 'code').map(({ line, anchor, text: raw, kind }) => ({
    line, anchor, raw, quote: plain(raw).replace(/^\[[ xX]\]\s+/, ''),
    requirement: kind !== 'heading' && (/^\s*[-*+] \[[ xX]\]/.test(raw) || refs(raw).some(r => !r.startsWith('TC-'))),
  })).filter(p => p.quote);
}

async function catalog(cfg: Config) {
  const cases: TraceReport['cases'] = [];
  const evidence: Evidence[] = [];
  const warnings: string[] = [];
  const excluded = new Set(executionColumnsOf(cfg));
  const scopes = cfg.sources.map(s => traceScope(cfg, s));
  for (const source of cfg.sources) {
    const scope = traceScope(cfg, source);
    const label = [source.key, source.sheet].filter(Boolean).join(' / ');
    const local = await new JsonStore(source.dataDir).readAll();
    const uncertain = local.issues.length > 0 || scopes.indexOf(scope) !== scopes.lastIndexOf(scope);
    if (uncertain) warnings.push(label + ' · 중복 또는 읽기 오류 확인 필요');
    for (const [id, fields] of local.records) {
      const definition = Object.fromEntries(Object.entries(fields).filter(([key]) => !excluded.has(key)));
      const blocked = uncertain || !!(cfg.contextColumn && isDeprecated(fields[cfg.contextColumn] ?? ''));
      if (!blocked) evidence.push({ scope, id, fields: definition,
        results: [...excluded].filter(k => fields[k]?.trim()).map(k => k + ' · ' + fields[k]) });
      cases.push({ scope, label, id, blocked, version: hashFields(definition),
        refs: refs([id, ...Object.values(definition)].join('\n')) });
    }
  }
  return { cases, warnings, evidence };
}

function assess(link: TraceLink, doc: Passage[] | undefined, cases: TraceReport['cases']): Impact {
  const reasons: string[] = [];
  const matches = doc?.filter(p => p.quote === link.quote && p.anchor === link.anchor) ?? [];
  let current: Passage | undefined = matches[0];
  if (!doc) reasons.push('원문 삭제 또는 경로 변경');
  else if (matches.length > 1) { reasons.push('구절 중복'); current = undefined; }
  else if (current && current.raw !== link.raw) reasons.push("구절 원문 변경");
  else if (!current) {
    const elsewhere = doc.filter(p => p.raw === link.raw);
    if (elsewhere.length) {
      reasons.push(elsewhere.length === 1 ? '구절 이동 후보' : '구절 중복');
      if (elsewhere.length === 1) current = elsewhere[0];
    } else {
      reasons.push('구절 변경 또는 삭제');
      current = doc.find(p => p.anchor === link.anchor && p.line === link.line);
    }
  }
  const tc = cases.find(c => c.scope === link.scope && c.id === link.id);
  if (!tc) {
    const moved = cases.filter(c => c.id === link.id && c.version === link.version);
    reasons.push(moved.length > 1 ? '이동 후보 중복' : moved.length ? 'TC 이동 후보' : 'TC 삭제 또는 범위 이탈');
  } else if (tc.blocked) reasons.push('TC 중복·오류 또는 폐기');
  else if (tc.version !== link.version) reasons.push('TC 정의 변경');
  return { ...link, current, reasons, available: !!tc && !tc.blocked };
}

function valid(link: TraceLink) {
  return link && ['uid','path','hash','anchor','raw','quote','scope','label','id','version']
    .every(k => typeof link[k as keyof TraceLink] === 'string') && inVault(link.path)
    && Number.isInteger(link.line) && typeof link.requirement === 'boolean';
}

export function createTrace(root: string) {
  const vault = new Vault(root);
  const parent = join(root, '.local');
  const dir = join(parent, 'safe-room');
  const file = join(dir, 'tc-links.json');
  async function run(cfg: Config, body: Record<string, unknown>): Promise<TraceReport> {
    for (const path of [parent, dir, file]) {
      const stat = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (stat?.isSymbolicLink()) throw Error('unsafe registry');
    }
    const links: TraceLink[] = JSON.parse(await readFile(file, 'utf8').catch(e => {
      if (e.code === 'ENOENT') return '[]';
      throw e;
    }));
    if (!Array.isArray(links) || !links.every(valid) || new Set(links.map(l => l.uid)).size !== links.length)
      throw Error('invalid registry');
    const { cases, warnings, evidence } = await catalog(cfg);
    const { action, path, uid, scope, id } = body;
    const drafting = action === 'preview' || action === 'saveDraft';
    const globalReview = action === 'review';
    const reverse = action === 'reverse' || action === 'locate';
    const note = !reverse && !globalReview && typeof path === 'string' ? await vault.read(path) : undefined;
    const lines = note ? passages(note.text) : [];
    if (action === 'bind' && note) {
      const p = lines.find(b => b.line === body.line);
      const tc = cases.find(c => c.scope === scope && c.id === id);
      if (!p || note.hash !== body.hash || !tc || tc.blocked || tc.version !== body.version ||
          lines.filter(b => b.anchor === p.anchor && b.quote === p.quote).length !== 1)
        throw Error('stale or ambiguous');
      const { label, version } = tc;
      if (!uid && links.some(l => l.path === path && l.scope === scope && l.id === id &&
          l.anchor === p.anchor && l.raw === p.raw)) throw Error('already linked');
      const index = links.findIndex(l => l.path === path && l.scope === scope && l.id === id &&
        l.uid === uid);
      if (links.some((l, i) => i !== index && l.path === path && l.scope === scope && l.id === id &&
          l.raw === p.raw && l.anchor === p.anchor)) throw Error('duplicate link');
      if (uid !== undefined && index < 0) throw Error('missing link');
      const next = { ...p, path: note.path, hash: note.hash, uid: randomUUID(), scope: tc.scope, id: tc.id, label, version };
      if (index < 0) links.push(next);
      else links[index] = next;
    } else if (action === 'remove' && note) {
      const i = links.findIndex(l => l.uid === uid);
      if (i < 0) throw Error('missing link');
      links.splice(i, 1);
    } else if (!reverse && !globalReview && ((action !== 'inspect' && !drafting) || !note)) throw Error('invalid request');
    if (action === 'bind' || action === 'remove') {
      await mkdir(dir, { recursive: true });
      const tmp = file + '.' + randomUUID();
      await writeFile(tmp, JSON.stringify(links), { flag: 'wx', mode: 0o600 });
      await rename(tmp, file);
    }
    const docs = new Map<string, Passage[] | undefined>();
    if (note) docs.set(note.path, lines);
    const impacts: Impact[] = [];
    for (const link of links) {
      if (drafting && link.path !== path) continue;
      if (reverse && !(action === 'locate' ? link.uid === uid : link.scope === scope && link.id === id)) continue;
      if (!docs.has(link.path)) docs.set(link.path, await vault.read(link.path).then(n => passages(n.text), () => undefined));
      const impact = assess(link, docs.get(link.path), cases);
      if (reverse || (!globalReview && impact.path === path) || impact.reasons.length) impacts.push(impact);
    }
    const gaps = lines.filter(p => p.requirement && !impacts.some(i =>
      i.path === path && !i.reasons.length && i.current?.line === p.line));
    const report: TraceReport = { hash: note?.hash ?? '', passages: lines, cases: reverse ? [] : cases, impacts, gaps, warnings };
    if (drafting && note) {
      if (body.hash !== note.hash) throw Error('stale source');
      report.preview = await checklist(dir, note.path, report, evidence, await vault.files(), body);
    }
    return report;
  }
  let tail = Promise.resolve();
  return (cfg: Config, body: Record<string, unknown>) => {
    const result = tail.then(() => run(cfg, body));
    tail = result.then(() => {}, () => {});
    return result;
  };
}
