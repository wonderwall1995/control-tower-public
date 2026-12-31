import type { Report, ReviewHistory } from '@control-tower/shared/security-checker.ts';
import { QUESTIONS } from '@control-tower/shared/security-questions.ts';
import { ScriptHistory } from './ScriptHistory';
import { FindingIssue } from './FindingIssue';

type Props = {
  account: string;
  repo: string;
  number: number;
  reports: Report[];
  history?: ReviewHistory;
  disabled: boolean;
};

export function IssueList({ account, repo, number, reports, history, disabled }: Props) {
  const alerts = reports[0]?.alerts ?? [];
  const reviews = history?.ai.filter(r => r.head === history.head && r.base === history.base) ?? [];
  const findings = reviews.flatMap(review => review.items.flatMap(item => {
    const last = history?.confirmations.find(c => c.review === review.id && c.question === item.id);
    return last?.verdict === '조치 필요' ? [{ review, item, last }] : [];
  }));
  return <div className="scroll">
    <h3>{repo || '저장소 선택'} {number ? '· PR #' + number : '· 최근 보안 현황'}</h3>
    {number ? findings.map(({ review, item, last }) => <div className="block" key={review.id + item.id}>
      <strong>{QUESTIONS.find(q => q.id === item.id)?.easy ?? item.id}</strong>
      <small>{last.note} · {new Date(last.time).toLocaleString('ko-KR')}</small>
      <FindingIssue account={account} repo={repo} source={{ number, review: review.id, question: item.id }} disabled={disabled}/>
    </div>) : alerts.map(alert => <div className="block" key={alert.url}>
      <a className="sc-link" href={alert.url} target="_blank" rel="noreferrer">{alert.id} · {alert.level} ↗</a>
      <small>{alert.title}</small>
      {alert.alert && <FindingIssue account={account} repo={repo} source={{ alert: alert.alert }} disabled={disabled}/>}
    </div>)}
    {number ? !findings.length && <p>현재 PR에서 조치 필요로 확정한 AI 검토 질문이 없습니다.</p>
      : !reports.length ? <p>저장소를 선택하면 보안 현황을 조회합니다.</p>
      : reports[0].alertStatus === 'unavailable' ? <p>Dependabot 경고를 읽지 못했습니다.</p>
      : !alerts.length && <p>조회된 미해결 경고가 없습니다.</p>}
    {!number && reports[0]?.alertStatus === 'partial' && <p>일부 경고만 조회했습니다.</p>}
  </div>;
}

function stamp(time: string) {
  const date = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return [date.getFullYear() % 100, date.getMonth() + 1, date.getDate()].map(two).join('.') +
    ' ' + [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':');
}

export function Quarantine({ account, repo, number, reports, history }: Props) {
  const rows = [
    ...(history?.runs ?? []).map(run => ({
      time: run.time, kind: 'PR 점검', commit: run.head,
      findings: run.assessment?.items.filter(i => i.verdict === '조치 필요').map(i => i.title) ?? [],
      files: [...run.documents, ...run.tests], label: '변경된 문서·테스트 파일',
    })),
    ...(history?.ai ?? []).map(review => ({
      time: review.time, kind: review.repository ? 'Repo 보안 스캔' : '선택 PR 스캔', commit: review.head,
      findings: review.items.filter(i => i.verdict === '조치 필요').map(i => QUESTIONS.find(q => q.id === i.id)?.easy ?? i.id),
      files: [...new Set(review.runs.flatMap(r => r.calls.filter(c => c.startsWith('Read src/')).map(c => c.slice(9))))],
      label: 'AI가 Read로 요청한 파일',
    })),
    ...(!number ? reports : []).map(report => ({
      time: report.time, kind: '보안 현황 갱신', commit: report.inventory?.commit,
      findings: report.alerts.map(a => a.id + ' · ' + a.title), files: [], label: '',
    })),
  ];
  return <div className="scroll">
    <h3>{repo || '저장소 선택'} {number ? '· PR #' + number : '· 저장소 점검 기록'}</h3>
    <ScriptHistory key={account + repo} account={account} repo={repo}/>
    <div className="block"><small>실행 시각은 현지 시간입니다. 파일 목록은 기록에 남은 범위만 표시합니다.</small></div>
    <table className="sc-history">
      <thead><tr><th>실행 시각</th><th>점검</th><th>커밋</th><th>결과</th></tr></thead>
      <tbody>{rows.sort((a, b) => b.time.localeCompare(a.time)).map(row => <tr key={row.kind + row.time}>
        <td>{stamp(row.time)}</td><td>{row.kind}</td><td>{row.commit?.slice(0, 9) ?? '미확인'}</td>
        <td><details><summary>기록 {row.findings.length}건</summary>
          {row.findings.map((f, i) => <small key={i}>{f}</small>)}
          {row.label ? <details><summary>{row.label} {row.files.length}개</summary>
            {row.files.map((file, i) => <small key={i}>{file}</small>)}
          </details> : <small>파일별 검사 기록 없음</small>}
        </details></td>
      </tr>)}</tbody>
    </table>
    {!rows.length && <p>다른 점검 기록이 없습니다.</p>}
  </div>;
}
