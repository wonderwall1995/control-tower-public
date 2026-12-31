import { useEffect, useRef } from 'react';
import type { AiPreview } from '@control-tower/shared/security-checker.ts';

type Props = {
  repo: string;
  number: number;
  preview?: AiPreview;
  previous?: string;
  error: string;
  close: () => void;
  confirm: (preview: AiPreview) => void;
};

export function ScanConfirm({ repo, number, preview, previous, error, close, confirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="sc-confirm" aria-labelledby="sc-confirm-title" onCancel={close}
    data-ui-id="security-checker.scan.confirm" data-ui-info="코드 전송 및 Claude 실행 확인">
    <h2 id="sc-confirm-title">에이전트를 활용합니다. 실제로 진행하겠습니까?</h2>
    <p>{repo} · {number ? 'PR #' + number : '기본 브랜치 전체'}</p>
    <p>보안 현황을 갱신하고 Claude Sonnet으로 두 번 검토합니다. 코드가 외부로 전송되며 비용이 발생합니다.</p>
    {error ? <p role="alert">{error}</p> : !preview ? <p role="status">검토할 코드와 비밀값을 확인하고 있습니다…</p> : <>
      {number && preview.scope && !preview.scope.known && <small role="alert">이전 PR과의 경계를 확인하지 못했습니다. 다른 PR의 변경이 포함될 수 있습니다.</small>}
      <p>커밋 {preview.head.slice(0, 10)} · 코드 {preview.sent.files.toLocaleString()}개 파일
        {!!number && ' · 변경 ' + preview.sent.changed + '개 파일, ' + preview.sent.diffLines + '줄'}</p>
      {previous && <small role="alert">같은 코드의 검토 기록이 있습니다. 다시 실행하면 비용이 발생합니다. {new Date(previous).toLocaleString('ko-KR')}</small>}
      <small>비밀값 검사 통과 · 접속 주소의 비밀번호 {preview.sent.masked}개를 가렸습니다.</small>
      {preview.sent.skipped.length > 0 && <details><summary>제외 파일 {preview.sent.skipped.length}개</summary>
        {preview.sent.skipped.map(file => <small key={file}>{file}</small>)}
      </details>}
    </>}
    <div className="sc-actions">
      <button type="button" autoFocus onClick={close}>취소</button>
      <button type="button" className="scan" disabled={!preview || !!error} onClick={() => preview && confirm(preview)}>확인</button>
    </div>
  </dialog>;
}
