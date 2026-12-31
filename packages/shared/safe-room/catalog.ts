import { defaultPolicy, type Policy } from './policy.ts';
import { blocks, findIds, LINKS_NOTE, plain, projectRoot, resolveId, tagsOf, withoutCode, withoutComments } from './links.ts';
import { reasonsOf, type LinkEnd } from './reasons.ts';

export const labels = { product: '제품', quality: '품질', both: '제품·품질', other: '기타' };
export type Category = keyof typeof labels;
export type Classification = { category: Category; manual: boolean; why: string[] };
export type Penalty = { label: string; proof: string };
export type Feedback = { path: string; penalty?: Penalty };
export type SuggestionReport = { items: Suggestion[]; active: string[] };
export type Suggestion = { options: Penalty[]; from: LinkEnd; to: LinkEnd; reasons: string[]; score: number; adjustment: number };
type Document = { path: string; text: string };

const marker = /^<!-- safe-room-category: (product|quality|both|other) -->\r?$/m;

export function setCategory(text: string, choice: Category | 'auto'): string {
  const line = choice === 'auto' ? '' : '<!-- safe-room-category: ' + choice + ' -->';
  const match = marker.exec(withoutCode(text));
  if (!match) return line ? text + (text.endsWith('\n') ? '' : '\n') + line + '\n' : text;
  const tail = text.slice(match.index + match[0].length);
  return text.slice(0, match.index) + line + (line ? tail : tail.replace(/^\n/, ''));
}

const product = /제품 ?(?:문서|명세|사양)|기능 ?(?:명세|사양)|기획서|요구사항 명세|제품 요구사항|화면 설계|사용자 흐름|제품 정책|기능 요구사항|사용자 스토리|요구사항 정의|기능 정의|사용자 가이드|제품 기획|서비스 정책|\b(?:PRD|product spec|user story|requirements?)\b/i;
const quality = /시험 계획|품질 ?문서|테스트 ?(?:명세|설계|케이스|계획|결과|시나리오|전략|보고서)|품질 ?(?:보증|기준|보고서)|결함 보고|회귀 (?:시험|테스트)|인수 (?:조건|시험)|재현 절차|기대 결과|\b(?:QA|test plan|test cases?|test report|bug report)\b/i;

export function classify(path: string, text: string): Classification {
  const source = withoutCode(text);
  const manual = marker.exec(source)?.[1] as Category | undefined;
  if (manual) return { category: manual, manual: true, why: ['문서에 직접 지정'] };
  const body = withoutComments(source);
  const why: string[] = [];
  const tags = tagsOf(body);
  const headings = blocks(body).filter(b => b.kind === 'heading').map(b => plain(b.text)).join('\n');
  const record = /\/(?:tasks|sessions)\/|\/(?:decisions|handoff|context)\.md$/.test(path);
  function detect(keyword: RegExp, folder: RegExp, label: string) {
    const tag = tags.find(t => t.toLowerCase() === (label === '제품' ? 'product' : 'quality') || t === label || t === label + '문서');
    if (tag) return '#' + tag;
    if (folder.test(path)) return '경로 ' + path;
    const title = keyword.exec(headings)?.[0];
    if (title) return '제목 ' + title;
    if (!record) {
      const hits = new Set(body.split('\n').map(line => keyword.exec(plain(line))?.[0]).filter(Boolean));
      if (hits.size >= 2) return '본문 ' + [...hits].slice(0, 2).join(' · ');
    }
    return '';
  }
  const spec = detect(product, /(?:^|\/)(?:products?|specs?|requirements|prd|제품)(?:\/|\.md$)/i, '제품');
  const qa = detect(quality, /(?:^|\/)(?:quality|qa|tests?|test-cases|품질)(?:\/|\.md$)/i, '품질');
  if (spec) why.push(spec);
  if (qa) why.push(qa);
  if (!spec && !qa && /^docs\/[^/]+\.md$/.test(path)) {
    return { category: 'product', manual: false, why: ['프로젝트 최상위 명세 폴더'] };
  }
  if (!why.length) why.push('제품·품질 단서 부족');
  return { category: spec && qa ? 'both' : spec ? 'product' : qa ? 'quality' : 'other', manual: false, why };
}

type Signal = { line: string; end: LinkEnd; label: string; weight: number };
const generalTags = new Set(['제품', '제품문서', '품질', '품질문서', '기타', 'product', 'quality', 'insight', 'qa', 'tc']);

type Classified = { text: string; path: string; tags: string[]; classification: Classification };

function bodyKey(text: string) {
  return setCategory(text, 'auto').replace(/\r\n?/g, '\n').normalize('NFC').trim();
}

/** Only direct labels vote. Never feed a prediction back into the next index. */
export function applyCorrections(notes: Classified[], policy = defaultPolicy) {
  const examples = new Map<string, Set<Classified>>();
  const bodies = new Map<Classified, string>();
  const keys = (n: Classified) => n.tags.map(t => t.toLowerCase()).filter(t => !generalTags.has(t))
    .map(t => projectRoot(n.path) + '#' + t);
  for (const note of notes) {
    if (!note.classification.manual || note.path === LINKS_NOTE) continue;
    bodies.set(note, bodyKey(note.text));
    for (const key of keys(note)) {
      if (!examples.has(key)) examples.set(key, new Set());
      examples.get(key)!.add(note);
    }
  }
  for (const note of notes) {
    if (note.classification.manual || note.classification.category !== 'other' || note.path === LINKS_NOTE) continue;
    const voters = new Set<Classified>();
    const tags: string[] = [];
    for (const key of keys(note)) {
      const peers = examples.get(key);
      if (!peers) continue;
      tags.push(key.slice(key.indexOf('#')));
      for (const peer of peers) voters.add(peer);
    }
    if (voters.size < policy.minExamples) continue;
    const groups = new Map<string, Set<Category>>();
    for (const peer of voters) {
      const body = bodies.get(peer)!;
      if (!groups.has(body)) groups.set(body, new Set());
      groups.get(body)!.add(peer.classification.category);
    }
    let total = 0;
    const counts = new Map<Category, number>();
    for (const group of groups.values()) {
      if (group.size !== 1) continue;
      total++;
      const [c] = group;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    for (const [category, count] of counts) {
      if (total < policy.minExamples || count * 100 <= total * policy.majorityPercent) continue;
      note.classification = { category, manual: false,
        why: ['공통 태그 ' + tags.join(' · ') + ' 직접 지정 ' + count + '/' + total + '건 일치'] };
    }
  }
}

function signals(doc: Document, paths: Set<string>, policy: Policy, wanted?: Set<string>) {
  const found = new Map<string, Signal>();
  const visible = withoutComments(withoutCode(doc.text)).split('\n');
  for (const block of blocks(doc.text)) {
    if (block.kind === 'code') continue;
    const lines = block.text.split('\n');
    for (const [index, original] of lines.entries()) {
      const raw = visible[block.line - 1 + index] ?? '';
      const quote = plain(original);
      if (!quote) continue;
      const add = (key: string, label: string, weight: number) => {
        if (found.has(key) || (wanted && !wanted.has(key))) return;
        const at = Math.max(0, quote.indexOf(label) - 60);
        found.set(key, { line: original, label, weight, end: { path: doc.path, anchor: block.anchor, quote: quote.slice(at, at + 220) } });
      };
      if (block.kind === 'heading') {
        const words = plain(raw).match(/[가-힣A-Za-z0-9]{2,}/g) ?? [];
        for (let i = 1; i < words.length; i++) {
          const pair = words[i - 1] + ' ' + words[i];
          if (!quote.includes(pair) || /작업|세션|완료 조건|검증 명령|수행한|테스트 (?:케이스|계획|명세|시나리오)|품질 문서|제품 (?:명세|문서|사양)|기능 명세|다음 시작점|변경 파일|실제 동작|남은 일|결정 사항|시도한|미검증|상태|목표|진행|근거|REQ|DEC/.test(pair)) continue;
          add('title:' + pair.toLowerCase(), pair, policy.title);
        }
      }
      for (const id of findIds(raw)) {
        const target = resolveId(doc.path, id.prefix, id.kind, id.number, paths);
        const label = id.kind + '-' + id.number;
        if (target && quote.includes(label)) add(target.path + '#' + label, label, policy.reference);
      }
      for (const match of plain(raw).matchAll(/\b(?:TC|BUG|SPEC|FR|AC)-\d+\b/gi)) {
        add(projectRoot(doc.path) + ':' + match[0].toUpperCase(), match[0], policy.identifier);
      }
      if (block.kind === 'heading') continue;
      for (const tag of tagsOf(raw)) {
        if (!generalTags.has(tag.toLowerCase()) && quote.includes('#' + tag)) add('#' + tag.toLowerCase(), '#' + tag, policy.tag);
      }
    }
  }
  return found;
}

/** Shared identifiers and tags suggest passages. Only a person can save a connection. */
export function suggestions(path: string, files: Document[], rejected: string[] = [], mode: 'fixed' | 'adjusted' = 'adjusted',
  feedback?: { digest: (value: string) => string; penalties: Map<string, Penalty>; active: Set<string> }, policy = defaultPolicy): Suggestion[] {
  const source = files.find(f => f.path === path);
  if (!source || path === LINKS_NOTE) return [];
  const paths = new Set(files.map(f => f.path));
  const start = signals(source, paths, policy);
  if (!start.size) return [];
  const wanted = new Set(start.keys());
  const linked = new Set<string>();
  // Cap each peer per candidate, after intersecting signals, so an unrelated key cannot consume the cap.
  const votes = new Map<string, Map<string, number>>();
  const identities = new Map<string, string>();
  function vote(peer: string, key: string, value: number) {
    if (!identities.has(peer)) identities.set(peer, projectRoot(peer) + '\0' + bodyKey(byPath.get(peer)!.text));
    const identity = identities.get(peer)!;
    if (!votes.has(key)) votes.set(key, new Map());
    const group = votes.get(key)!;
    const previous = group.get(identity);
    group.set(identity, previous === undefined || previous === value ? value : 0);
  }
  const byPath = new Map(files.map(f => [f.path, f]));
  for (const { from, to, cycle } of reasonsOf(files, feedback?.digest)) {
    if (from.path !== path && to.path !== path) continue;
    const peer = from.path === path ? to.path : from.path;
    if (peer === path) continue;
    linked.add(peer);
    if (cycle || from.state !== 'ok' || to.state !== 'ok') continue;
    const peerDoc = byPath.get(peer);
    if (!peerDoc) continue;
    for (const [key, signal] of signals(peerDoc, paths, policy, wanted)) {
      const label = signal.label.toLowerCase();
      const matches = (quote: string) => (' ' + quote.toLowerCase() + ' ').split(/[^가-힣a-z0-9_#/-]+/).includes(label);
      const has = (quote: string) => key.startsWith('title:') ? quote.toLowerCase().includes(label) : matches(quote);
      if (has(from.quote) && has(to.quote)) vote(peer, key, 1);
    }
  }
  // Bind one signal to the exact two lines and their sections, independent of viewing direction.
  function proof(key: string, match: Signal) {
    if (!feedback) return '';
    const endpoints = [start.get(key)!, match].map(s => JSON.stringify([s.end.path, s.end.anchor, s.line])).sort();
    return feedback.digest(JSON.stringify(['v1', key, ...endpoints]));
  }
  const hidden = new Set(rejected);
  const pending: Map<string, Signal>[] = [];
  for (const doc of files) {
    if (doc.path === path || doc.path === LINKS_NOTE || linked.has(doc.path)) continue;
    const matches = signals(doc, paths, policy, wanted);
    if (!matches.size) continue;
    if (hidden.has(doc.path)) {
      const selected = feedback?.penalties.get(doc.path);
      if (!selected) continue;
      for (const [key, match] of matches) {
        if (selected.proof !== proof(key, match)) continue;
        vote(doc.path, key, -1);
        feedback!.active.add(doc.path);
        break;
      }
    } else pending.push(matches);
  }
  const candidates = pending.map(matches => {
    const keys = [...matches.keys()].sort((a, b) => start.get(b)!.weight - start.get(a)!.weight);
    const first = keys[0]!;
    const base = keys.reduce((sum, key) => sum + start.get(key)!.weight, 0);
    const byPeer = new Map<string, number>();
    for (const key of keys) {
      for (const [peer, amount] of votes.get(key) ?? []) byPeer.set(peer, (byPeer.get(peer) ?? 0) + amount);
    }
    const cap = (n: number, bound: number) => Math.max(-bound, Math.min(bound, n));
    const delta = [...byPeer.values()].reduce((sum, value) => sum + cap(value, policy.perPeer), 0);
    const adjustment = mode === 'fixed' ? 0 : cap(delta, policy.maxAdjustment);
    const score = base + adjustment;
    const reasons = keys.map(key => start.get(key)!.label);
    const options = feedback ? keys.map(key => ({ label: start.get(key)!.label, proof: proof(key, matches.get(key)!) })) : [];
    return { score, suggestion: { options, from: start.get(first)!.end, to: matches.get(first)!.end, reasons, score, adjustment } };
  });
  return candidates.sort((a, b) => b.score - a.score || a.suggestion.to.path.localeCompare(b.suggestion.to.path))
    .slice(0, policy.limit).map(c => c.suggestion);
}
