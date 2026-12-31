import type { LocalEvidence, LocalRecord } from '@control-tower/shared/security-checker.ts';

const MATCH: Record<LocalRecord['match'], string> = {
  same: '이 커밋의 내용으로 검사함', 'head-only': '이 커밋에 다른 변경을 더해 검사함 · 근거 아님',
  other: '다른 내용을 검사함 · 근거 아님', unknown: '검사한 내용을 알 수 없음 · 근거 아님',
};
const RESULT: Record<LocalRecord['security'], string> = { passed: '통과', failed: '실패', incomplete: '일부 미검사', none: '기록 없음' };

export function LocalRecords({ local }: { local: LocalEvidence }) {
  const same = local.records.filter(r => r.match === 'same').length;
  const others = local.records.filter(r => r.match === 'other').length;
  return <details className="block">
    <summary>로컬 검사 기록 · 일치 {same} / {local.records.length}</summary>
    <small>이 PC의 하네스 검사 기록을 커밋 번호가 아니라 검사한 파일 내용으로 대조합니다. 서명이 없어 GitHub 검사와 구분합니다. 인수인계와 작업 기록 문서는 대조에서 빠집니다.</small>
    {local.state === 'commit-missing' && <small role="alert">이 PC의 저장소에 이 커밋이 없어 대조하지 못했습니다. git fetch 후 다시 점검하세요.</small>}
    {local.state === 'no-checkout' && <small>이 PC에 이 저장소의 작업 폴더가 없습니다.</small>}
    {others > 0 && <small>다른 내용을 검사한 기록 {others}개는 근거로 쓰지 않아 숨겼습니다.</small>}
    {local.records.filter(r => r.match !== 'other').map(r => <small key={r.folder}>
      <strong data-state={r.match === 'same' ? '충족' : undefined}>{r.folder}</strong> · {new Date(r.time).toLocaleString('ko-KR')}<br/>
      {MATCH[r.match]}{r.match === 'same' && ' · 보안 묶음 ' + RESULT[r.security] + ' · 의존성 감사 ' + RESULT[r.audit]}
    </small>)}
  </details>;
}
