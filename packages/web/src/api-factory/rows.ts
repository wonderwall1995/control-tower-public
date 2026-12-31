import type { FactoryIncoming, FactoryMark, QueueItem } from '@control-tower/shared/api-factory/queue.ts';

/** The belt's states. Pass counts as finished, like done; a failed run is back to waiting with its reason. */
export type RowState = 'waiting' | 'running' | 'done' | 'pass';
export const STATE_LABEL: Record<RowState, string> = { waiting: '작업 대기', running: '작업 중', done: '작업 완료', pass: 'Pass' };

export type Member = { number: number; title: string; author: string; head: string; base: string; depth: number; parent?: number; passed: boolean;
  /** Passed, but a pull request above it (by target branch) may carry its code. */
  carried?: boolean };

/** One place on the belt: a stack of open pull requests (its branches included), or a finished run whose pull requests closed. */
export type Row = {
  key: string; repository: string; members: Member[]; numbers: string; title: string; author: string; change: string;
  time: string; result: string; state: RowState; restarts: number; depth: number; open: boolean;
  /** The queue item that covers every member not passed. */
  item?: QueueItem;
  /** Every queue item of these pull requests, older commits included: what initialising removes. */
  itemIds: string[];
};

export const pullKey = (repository: string, number: number) => `${repository}#${number}`;

/** An analysed item is still in work while its tests are being written; a failed writing puts it back to waiting. */
function stateOfItem(item: QueueItem | undefined): RowState {
  if (!item) return 'waiting';
  if (item.status === 'running' || item.tests?.state === 'writing' || item.tests?.state === 'running') return 'running';
  return item.status === 'ready' && item.tests?.state !== 'failed' ? 'done' : 'waiting';
}
function resultOf(item: QueueItem): string {
  const t = item.tests;
  if (!t) return (item.status === 'failed' ? '실패: ' : '') + (item.message ?? '');
  if (t.state === 'failed') return `테스트 생성 실패: ${t.message}`;
  if (t.state !== 'done' || !t.result) return t.message;
  const r = t.result;
  return [t.message, r.assumed ? `추정 ${r.assumed}` : '', ...r.warnings ?? []].filter(Boolean).join(' · ');
}

const numbersOf = (item: QueueItem) => item.members?.map(m => m.number) ?? (item.prNumber ? [item.prNumber] : []);
/** A run stands for this pull request only while everything it was made of is still open, at the same commit and target. */
const covers = (item: QueueItem, m: Member, open: Map<string, FactoryIncoming>) => item.members
  ? item.members.some(x => x.number === m.number) && item.members.every(x => {
    const now = open.get(pullKey(item.repository, x.number));
    return !!now && now.head === x.head && (!x.base || x.base === now.base);
  })
  : item.prNumber === m.number && m.head.startsWith(item.after);

/** `items` come newest first. */
export function rows(pulls: FactoryIncoming[], items: QueueItem[], marks: Record<string, FactoryMark>): Row[] {
  const open = new Map(pulls.map(p => [pullKey(p.repo, p.number), p]));
  // Pull requests linked by target branches share a root (a draft below them counts, though it is not listed).
  const rootOf = (p: FactoryIncoming) => {
    const seen = new Set([p.number]);
    let at = p, root = p.number;
    while (at.parent && !seen.has(at.parent)) {
      root = at.parent; seen.add(root);
      const below = open.get(pullKey(p.repo, root));
      if (!below) break;
      at = below;
    }
    return root;
  };
  const stacks = new Map<string, FactoryIncoming[]>();
  for (const p of pulls) {
    const key = `${p.repo}@${rootOf(p)}`;
    stacks.set(key, [...stacks.get(key) ?? [], p]);
  }
  const list: Row[] = [...stacks].map(([key, stack]) => {
    const repository = stack[0]!.repo;
    const members: Member[] = stack.sort((a, b) => a.depth - b.depth || a.number - b.number).map(p => {
      const mark = marks[pullKey(repository, p.number)];
      return { number: p.number, title: p.title, author: p.author, head: p.head, base: p.base, depth: p.depth, parent: p.parent, passed: !!mark?.passed && mark.head === p.head && (!mark.base || mark.base === p.base) };
    });
    const numbers = new Set(members.map(m => m.number));
    const related = items.filter(i => i.repository === repository && numbersOf(i).some(n => numbers.has(n)));
    const active = members.filter(m => !m.passed);
    const item = active.length ? related.find(i => active.every(m => covers(i, m, open))) : undefined;
    for (const m of members) {
      if (!m.passed) continue;
      for (const above of active) {
        const seen = new Set<number>();
        for (let at = above.parent; at && !seen.has(at); at = members.find(x => x.number === at)?.parent) { seen.add(at); if (at === m.number) m.carried = true; }
      }
    }
    const state: RowState = !active.length ? 'pass' : stateOfItem(item);
    const first = members[0]!;
    return {
      key, repository, members, numbers: members.map(m => `#${m.number}`).join(' '),
      title: first.title + (members.length > 1 ? ` 외 ${members.length - 1}개` : ''),
      author: [...new Set(members.map(m => m.author).filter(Boolean))].join(', '),
      change: item ? `${item.before.slice(0, 7)}..${item.after.slice(0, 7)}` : `${first.base} ← ${members.at(-1)!.head.slice(0, 7)}`,
      time: stack.reduce((t, p) => p.updatedAt > t ? p.updatedAt : t, ''),
      result: state === 'pass' ? '' : item ? resultOf(item) : related.length ? '커밋이나 구성이 바뀜' : '',
      state, item, itemIds: related.map(i => i.id), open: true, depth: Math.max(...members.map(m => m.depth)),
      restarts: (item?.restarts ?? 0) + Math.max(0, ...members.map(m => marks[pullKey(repository, m.number)]?.restarts ?? 0)),
    };
  });

  // Runs none of whose pull requests is open any more: history that stays on the belt.
  const shown = new Set<string>();
  for (const item of items) {
    const numbers = numbersOf(item);
    if (numbers.some(n => open.has(pullKey(item.repository, n)))) continue;
    const key = numbers.length ? `${item.repository}!${numbers.join(',')}` : `item:${item.id}`;
    if (shown.has(key)) continue;
    shown.add(key);
    const same = numbers.length ? items.filter(i => i.repository === item.repository && numbersOf(i).join() === numbers.join()) : [item];
    list.push({
      key, repository: item.repository, members: [], numbers: numbers.map(n => `#${n}`).join(' '), title: item.title ?? item.ref, author: item.author ?? '',
      change: `${item.before.slice(0, 7)}..${item.after.slice(0, 7)}`, time: item.updatedAt, result: resultOf(item),
      state: stateOfItem(item), restarts: item.restarts ?? 0, depth: 0, open: false,
      item, itemIds: same.map(i => i.id),
    });
  }
  return list.sort((a, b) => b.time.localeCompare(a.time) || a.key.localeCompare(b.key));
}

/** Repository tabs, the one with the newest open pull request first; without open ones, by its newest row. */
export function tabs(list: Row[]): string[] {
  const newest = new Map<string, { open: string; any: string }>();
  for (const row of list) {
    const seen = newest.get(row.repository) ?? { open: '', any: '' };
    if (row.open && row.time > seen.open) seen.open = row.time;
    if (row.time > seen.any) seen.any = row.time;
    newest.set(row.repository, seen);
  }
  // Repositories with something open come first; a finished one does not jump above them.
  return [...newest].sort(([, a], [, b]) => Number(!!b.open) - Number(!!a.open) || (b.open || b.any).localeCompare(a.open || a.any)).map(([name]) => name);
}
