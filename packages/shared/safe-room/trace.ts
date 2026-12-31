export type Passage = { line: number; anchor: string; quote: string; raw: string; requirement: boolean };
export type CaseRef = { scope: string; id: string; label: string; version: string };
export type TraceLink = CaseRef & Passage & { path: string; hash: string; uid: string };
export type Impact = TraceLink & { reasons: string[]; current?: Passage; available: boolean };
export type TraceReport = {
  preview?: import('./checklist.ts').Preview;
  hash: string;
  passages: Passage[];
  cases: (CaseRef & { blocked: boolean; refs: string[] })[];
  impacts: Impact[];
  gaps: Passage[];
  warnings: string[];
};
export function refs(text: string) {
  return [...new Set(text.match(/(?<![A-Za-z0-9_-])(?:REQ|FR|TC|AC)-[0-9]+(?![A-Za-z0-9_-])/g) ?? [])];
}

export function candidatesFor(report: TraceReport, selected?: Passage) {
  const ids = refs(selected?.raw ?? '');
  return report.cases.filter(c => !c.blocked && c.refs.some(r => ids.includes(r))
    && !report.impacts.some(i => !i.reasons.length && i.current?.line === selected?.line && i.scope === c.scope && i.id === c.id));
}
