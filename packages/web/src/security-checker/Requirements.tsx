import { LocalRecords } from './LocalRecords';
import { useState } from 'react';
import type { Assessment, JobBindings, JobResult, Requirement, SecurityJob } from '@control-tower/shared/security-checker.ts';

const labels = { static: '정적 보안 분석', dependency: '의존성 보안 검토', secrets: '비밀값 검사' };
const keys = Object.keys(labels) as (keyof JobBindings)[];
// These rows say whether settings and checks passed, not whether the product meets a requirement (DEC-0070).
const SHOWN = { '충족': '통과', '조치 필요': '조치 필요', '미확인': '확인 못 함' } as const;
const identity = (job?: SecurityJob) => job ? JSON.stringify([job.app, job.name]) : '';

export function useBindings(account: string, repo: string) {
  const key = 'sc:checks:' + JSON.stringify([account, repo]);
  const [saved, setSaved] = useState<Record<string, JobBindings>>({});
  const [warning, setWarning] = useState('');
  let bindings = saved[key];
  if (!bindings) {
    try { bindings = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}; }
    catch { bindings = {}; }
  }
  function update(next: JobBindings) {
    setSaved(previous => ({ ...previous, [key]: next }));
    try { localStorage.setItem(key, JSON.stringify(next)); setWarning(''); }
    catch { setWarning('브라우저 저장 실패 · 이번 화면에서만 연결됩니다.'); }
  }
  return { bindings, update, warning };
}

export type Settings = ReturnType<typeof useBindings>;

function compare(item: Requirement, assessment: Assessment, previous?: Assessment) {
  const before = previous?.items.find(r => r.id === item.id);
  if (!before || assessment.version !== previous?.version || identity(before.binding) !== identity(item.binding)
    || before.verdict === '미확인' || item.verdict === '미확인') return '비교 불가';
  if (before.verdict === item.verdict) return '유지';
  return SHOWN[before.verdict] + ' → ' + SHOWN[item.verdict];
}

export function Requirements({ repo, assessment, previous, baseline, jobs, settings, disabled }: {
  repo: string; assessment: Assessment; previous?: Assessment; baseline?: Assessment;
  jobs: JobResult[]; settings: Settings; disabled: boolean;
}) {
  const { bindings, update, warning } = settings;
  const options = new Map<string, SecurityJob>();
  for (const job of jobs) {
    if (!job.app) continue;
    const value = { app: job.app, name: job.name };
    options.set(identity(value), value);
  }
  const changed = keys.some(k => identity(bindings[k]) !== identity(assessment.items.find(i => i.id === k)?.binding));
  const unbound = keys.some(k => !bindings[k]);
  const summary = (['충족', '조치 필요', '미확인'] as const).map(v => SHOWN[v] + ' ' + assessment.items.filter(i => i.verdict === v).length);
  return <>
    <h3>검사 현황 · {assessment.version}</h3>
    <div className="block">
      <strong>{summary.join(' · ')}</strong>
      <small>{assessment.commit ? '커밋 ' + assessment.commit.slice(0, 10) : '기준 커밋 미확인'} · GitHub 설정과 검사 실행 결과</small>
      <small>코드 내용은 검토하지 않음 · 권한·개인정보 제외</small>
      {previous && <small>직전 점검 {new Date(previous.time).toLocaleString('ko-KR')} · {previous.commit?.slice(0, 9)}</small>}
      {(options.size > 0 || keys.some(k => bindings[k])) && <details open={unbound && options.size > 0}>
        <summary>보안 검사 연결 · 이 브라우저에 저장</summary>
        <small>해당 보안 검사를 실제로 수행하는 작업만 연결하세요. 일반 빌드나 테스트를 연결하면 통과로 잘못 표시됩니다. 재점검부터 반영됩니다.</small>
        {keys.map(key => {
          const selected = identity(bindings[key]);
          return <label key={key}>{labels[key]}
            <select disabled={disabled} value={selected} onChange={e => {
              const next = { ...bindings };
              const chosen = options.get(e.target.value);
              if (chosen) next[key] = chosen;
              else delete next[key];
              update(next);
            }}>
              <option value="">미연결</option>
              {selected && !options.has(selected) && <option value={selected}>{bindings[key]?.name} · 이번 결과에 없음</option>}
              {[...options].map(([id, job]) => <option key={id} value={id}
                disabled={keys.some(k => k !== key && identity(bindings[k]) === id)}>
                {job.name} · 앱 {job.app}
              </option>)}
            </select>
          </label>;
        })}
        {!options.size && <small>연결 가능한 검사 없음 · GitHub Checks의 실행 기록과 읽기 권한을 확인하세요.</small>}
      </details>}
      {changed && <small role="status">연결 설정과 기록이 다릅니다. 다시 점검하세요.</small>}
      {warning && <small role="alert">{warning}</small>}
    </div>
    {assessment.local && <LocalRecords local={assessment.local}/>}
    {assessment.items.map((item, index) => <div className="block" key={item.id}>
      <div className="line"><strong>{item.title}</strong><b data-state={item.verdict}>{SHOWN[item.verdict]}</b></div>
      <small>{item.binding && '연결한 검사 ' + item.binding.name + ' · '}{item.evidence}</small>
      {baseline && <small>기준 커밋 대비 · {compare(item, assessment, baseline)}</small>}
      {previous && <small>직전 점검 대비 · {compare(item, assessment, previous)}</small>}
      {item.next && item.next !== assessment.items[index + 1]?.next && <small>다음 행동 · {item.next}</small>}
      {item.runs?.map(id => <a key={id} className="sc-link" href={'https://github.com/' + repo + '/runs/' + id} target="_blank" rel="noreferrer">검사 #{id} ↗</a>)}
    </div>)}
  </>;
}
