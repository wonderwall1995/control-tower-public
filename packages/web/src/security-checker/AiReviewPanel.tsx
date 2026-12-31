import { FindingIssue } from './FindingIssue';
import { useState } from 'react';
import { QUESTIONS } from '@control-tower/shared/security-questions.ts';
import { ScopeNote } from './PullReview';
import type { AiEvidence, AiReview, Confirmation, ReviewHistory, Verdict } from '@control-tower/shared/security-checker.ts';

const stamp = (value: string) => new Date(value).toLocaleString('ko-KR');
const ORDER: Verdict[] = ['조치 필요', '미확인', '충족', '해당 없음'];


function Quotes({ repo, head, evidence }: { repo: string; head: string; evidence: AiEvidence[] }) {
  return <>{evidence.map((e, i) => <span className="sc-quote" key={i}>
    {e.check === '일치' ? <a className="sc-link" target="_blank" rel="noreferrer"
      href={`https://github.com/${repo}/blob/${head}/${e.path.split('/').map(encodeURIComponent).join('/')}#L${e.line}`}>{e.path}:{e.line} ↗{e.added !== undefined && (e.added ? ' · 이번 변경' : ' · 기존 코드')}</a>
      : <small role="alert">인용 확인 실패 · {e.check} · {e.path}:{e.line}</small>}
    <code>{e.quote}</code>
  </span>)}</>;
}

function Confirm({ last, disabled, onSave }: { last?: Confirmation; disabled: boolean; onSave: (verdict: Verdict, note: string) => Promise<void> }) {
  const [verdict, setVerdict] = useState<Verdict>('미확인');
  const [note, setNote] = useState('');
  return <div>
    <label>사람의 확정{last && ' · ' + last.verdict}<select disabled={disabled} value={verdict} onChange={e => setVerdict(e.target.value as Verdict)}>
      {ORDER.map(v => <option key={v}>{v}</option>)}
    </select></label>
    {last && <small>{last.note} · {stamp(last.time)}</small>}
    <textarea aria-label="확정 근거" disabled={disabled} maxLength={1000} placeholder="확정하거나 고친 이유" value={note} onChange={e => setNote(e.target.value)}/>
    <button className="reload" disabled={disabled || !note.trim()} onClick={() => void onSave(verdict, note).then(() => setNote(''))}>확정 기록</button>
  </div>;
}

function Result({ account, number, repo, review, confirmations, disabled, onConfirm }: {
  account: string; number: number; repo: string; review: AiReview; confirmations: Confirmation[]; disabled: boolean; onConfirm: (question: string, verdict: Verdict, note: string) => Promise<void>;
}) {
  const mine = confirmations.filter(c => c.review === review.id);
  const items = [...review.items].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict));
  const cost = review.runs.reduce((sum, r) => sum + (r.cost ?? 0), 0);
  return <>
    <div className="block">
      <strong>AI 판정 · {ORDER.map(v => v + ' ' + items.filter(i => i.verdict === v).length).join(' · ')}</strong>
      {!!number && <small>사람이 확정한 질문 {new Set(mine.map(c => c.question)).size} / {items.length}</small>}
      <small>{stamp(review.time)} · 커밋 {review.head.slice(0, 10)} · 질문 {review.questions}{review.tool && ' · ' + review.tool}</small>
      <ScopeNote scope={review.scope}/>
      {items.some(i => i.origin) && <small>조치 필요 중 이번 변경 {items.filter(i => i.origin === 'change').length} · 기존 코드 {items.filter(i => i.origin === 'existing').length}</small>}
      <small>{review.runs.map(r => r.status === '완료' ? `${r.model || review.model} ${r.seconds}초 · ${review.repository ? '전체 읽은 파일 ' + (r.filesRead ?? 0) + '/' + review.sent.files : '변경분 ' + r.diffRead + '/' + review.sent.diffLines + '줄 읽음'}` : '실행 실패 · ' + r.problem).join(' | ')} · 비용 {cost.toFixed(2)}달러</small>
      <small>질문 {items.length}개를 기준으로 검토했습니다. 충족은 이 질문에 대한 AI의 답이며 제품 전체가 안전하다는 뜻이 아닙니다.</small>
    </div>
    {items.map(item => {
      const question = QUESTIONS.find(q => q.id === item.id), last = mine.find(c => c.question === item.id);
      return <details className="block" key={item.id}>
        <summary><span className="line"><strong>{question?.easy ?? item.id}</strong><b data-state={item.verdict}>AI {item.verdict}{item.origin && (item.origin === 'change' ? ' · 이번 변경' : ' · 기존 코드')}</b></span>
          {last && <small>사람 확정 · {last.verdict}</small>}</summary>
        {item.why && <small>미확인 이유 · {item.why}</small>}
        {review.runs.map((run, i) => {
          const a = run.answers.find(x => x.id === item.id);
          return <div className="sc-answer" key={i}>
            <strong>{i + 1}차 · {a?.verdict ?? '답 없음'}{a?.problem && ' → 미확인(' + a.problem + ')'}</strong>
            {a && <><small>{a.reason}</small>
              <Quotes repo={repo} head={review.head} evidence={a.evidence}/>
              {a.next && <small>다음 행동 · {a.next}</small>}
              <small>찾아본 범위 · {a.searched}</small></>}
          </div>;
        })}
        <small>참고 · OWASP ASVS v5.0.0-{item.id} 일부</small>
        {!!number && <Confirm last={last} disabled={disabled} onSave={(verdict, note) => onConfirm(item.id, verdict, note)}/>}
        {!!number && last?.verdict === '조치 필요' && <FindingIssue key={last.time} account={account} repo={repo} disabled={disabled}
          source={{ number, review: review.id, question: item.id }}/> }
      </details>;
    })}
    <details className="block"><summary>AI가 열어 본 자료</summary>
      <small>{review.repository ? '파일별 Read 결과의 줄 번호를 확인합니다.' : '변경분을 끝까지 읽었는지 확인합니다.'}</small>
      {review.runs.map((run, i) => <div className="sc-answer" key={i}><strong>{i + 1}차 · {run.calls.length}회</strong>{run.calls.map((c, j) => <small key={j}>{c}</small>)}</div>)}
    </details>
    {review.runs.some(r => r.extra.length) && <details className="block">
      <summary>질문 밖에서 찾은 내용 · {review.runs.reduce((n, r) => n + r.extra.length, 0)}</summary>
      <small>두 실행을 합치거나 확인하지 않은 AI의 의견입니다.</small>
      {review.runs.flatMap((run, i) => run.extra.map((x, j) => <div className="sc-answer" key={i + '-' + j}>
        <strong>{i + 1}차 · {x.title}</strong><small>{x.reason}</small><Quotes repo={repo} head={review.head} evidence={x.evidence}/></div>))}
    </details>}
  </>;
}

export function AiReviewPanel({ account, number, repo, data, busy, stale, run }: {
  account: string; number: number; repo: string; data: ReviewHistory; busy: string; stale: boolean;
  run: (action: string, data?: object) => Promise<void>;
}) {
  const [selected, setSelected] = useState('');
  const review = data.ai.find(r => r.id === selected) ?? data.ai[0];
  const current = review && review.head === data.head && review.base === data.base;
  const disabled = !!busy;
  return <>
    <h3 data-ui-id="security-checker.right.ai" data-ui-info="Claude 코드 검토 결과">AI 코드 검토 · Claude</h3>
    {!review && <p>왼쪽에서 {number ? '선택 PR 스캔' : 'Repo 보안 스캔'}을 시작하세요.</p>}
    {review && <>
      {(data.ai.length > 1 || !current) && <div className="block">
        <select aria-label="AI 검토 이력" value={review.id} onChange={e => setSelected(e.target.value)}>
          {data.ai.map(r => <option key={r.id} value={r.id}>{stamp(r.time)} · {r.head.slice(0, 8)}</option>)}
        </select>
        {!current && <strong>이전 커밋의 검토입니다. 현재 커밋은 검토하지 않았습니다.</strong>}
      </div>}
      <Result account={account} number={number} key={review.id} repo={repo} review={review} confirmations={data.confirmations} disabled={disabled || !current || stale}
        onConfirm={(question, verdict, note) => run('confirm', { review: review.id, question, verdict, note })}/>
    </>}
  </>;
}
