import { useState } from 'react';
import { coverage, scopesOf, type Board, type Part } from './board';

const rate = (part: number, total: number) => (total ? part + '/' + total + ' · ' + ((part / total) * 100).toFixed(1) + '%' : '미측정');

/** Code scope (the boundary) is the denominator; test coverage is what test cases (TC) claim inside it. */
export function CoveragePanel({ board, show }: { board: Board; show: (part: Part) => void }) {
  const [scope, choose] = useState('');
  const result = coverage(scope ? board.library.filter((p) => p.scopes.includes(scope)) : board.library);
  const open = (part: Part, text: string, key: string) => (
    <button key={key} onClick={() => show(part)} title={part.path}>{part.label} · {text}</button>
  );
  return (
    <div className="bp-inspector" data-ui-id="blue-print.coverage" data-ui-info="코드 범위와 테스트 커버리지">
      <section>
        <select aria-label="범위" value={scope} onChange={(e) => choose(e.target.value)}>
          <option value="">저장소 전체 파편</option>
          {scopesOf(board).map((s) => <option key={s}>{s}</option>)}
        </select>
        <strong>코드 범위</strong>
        <span>파편 {result.pieces} · 파일 {result.files} · {result.lines}행</span>
        <span>{result.areas.map((a) => a.area + ' ' + a.pieces).join(' → ')}</span>
      </section>
      <section>
        <strong>테스트 커버리지</strong>
        <span>동작 · {rate(result.covered, result.behaviors)}</span>
        <span>파편 · {rate(result.coveredPieces, result.counted)}</span>
        <span>양식 파편 {result.forms}개는 확인 대상에서 뺐습니다 · 해석 필요 {result.unclear.length}개</span>
        <span>기획 근거가 있는 동작 · {rate(result.specified, result.behaviors)}</span>
        <small>TC는 테스트 케이스입니다. QA가 적은 동작과 TC 연결을 센 값이며 테스트 실행 결과가 아닙니다.</small>
      </section>
      <section>
        <strong>해석 필요 · {result.unclear.length}</strong>
        {result.unclear.map((part) => open(part, part.why || part.start + '–' + part.end + '행', part.id))}
      </section>
      <section>
        <strong>TC 없는 동작 · {result.uncovered.length}</strong>
        {result.uncovered.map(({ part, behavior }) => open(part, behavior.text, behavior.id))}
      </section>
      <section>
        <strong>재확인할 동작 · {result.stale.length}</strong>
        {result.stale.map(({ part, behavior }) => open(part, behavior.text, behavior.id))}
      </section>
      <section>
        <strong>문서 없는 파편 · {result.undocumented.length}</strong>
        {result.undocumented.map((part) => open(part, part.start + '–' + part.end + '행', part.id))}
      </section>
      {result.gone.length > 0 && (
        <section>
          <strong>코드가 사라진 파편 · {result.gone.length}</strong>
          {result.gone.map((part) => <small key={part.id}>{part.label} · {part.path}</small>)}
        </section>
      )}
    </div>
  );
}
