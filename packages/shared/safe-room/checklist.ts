export type Row = { key: string; text: string; links: { label: string; url: string }[] };
export type Draft = { rows: Row[]; memo: string };
export type Preview = {
  revision: number; token: string; saved?: Draft; next: Draft; restore?: number;
};

export function changes(before: Draft | undefined, after: Draft) {
  const old = new Map(before?.rows.map(r => [r.key, r.text]));
  const next = new Map(after.rows.map(r => [r.key, r.text]));
  if (before) old.set('memo', before.memo);
  next.set('memo', after.memo);
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter(key => old.get(key) !== next.get(key))
    .map(key => ({ key, before: old.get(key), after: next.get(key) }));
}

export function markdown(draft: Draft) {
  return ['# 회귀 체크리스트 초안', ...draft.rows.map(r => r.text), '## 수기 메모', draft.memo].join('\n\n') + '\n';
}
