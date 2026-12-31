import { changes, markdown, type Preview } from '@control-tower/shared/safe-room/checklist.ts';
import { useEffect, useState } from 'react';
import { trace } from './Trace';

export function Checklist({ path, hash, onDirty }: {
  path: string; hash: string; onDirty: (path: string, dirty: boolean) => void;
}) {
  const [selected, setSelected] = useState('');
  const [all, setAll] = useState(false);
  const [view, show] = useState<Preview>();
  const [memo, edit] = useState('');
  const [busy, wait] = useState(false);
  const [message, notify] = useState('');
  const [version, select] = useState(1);
  const [basis, setBasis] = useState('');
  const [stale, setStale] = useState(false);
  const dirty = !!view && memo !== view.next.memo;
  useEffect(() => { onDirty(path, dirty); }, [path, dirty, onDirty]);
  const outdated = stale || basis !== hash;
  async function request(save = false, restore?: number, keep = false) {
    wait(true);
    notify('');
    try {
      const { preview } = await trace({ action: save ? 'saveDraft' : 'preview',
        path, hash, token: view?.token, memo, restore });
      if (!preview) throw Error('체크리스트 응답이 없습니다.');
      show(save ? { ...preview, token: '' } : preview);
      setSelected('');
      setAll(false);
      setBasis(hash);
      setStale(false);
      if (!keep) edit(preview.next.memo);
      if (save) notify('로컬 저장 완료 · 버전 ' + preview.revision);
      else select(Math.max(1, preview.revision - 1));
    } catch (e) {
      setStale(true);
      notify((e as Error).message + ' 입력을 유지했습니다. 최신 근거를 다시 비교하세요.');
    } finally { wait(false); }
  }
  const readable = (s: string) => s.split('\n').filter(line => !/^\[.+\]\(\/(safe-room|tc)\?/.test(line)).join('\n');
  const draft = view && { ...view.next, memo };
  const diff = draft && changes(view?.saved, draft);
  const items = all || !diff?.length ? draft?.rows.map(row => ({
    key: row.key, before: view?.saved?.rows.find(r => r.key === row.key)?.text, after: row.text,
  })) : diff;
  const current = items?.find(item => item.key === selected) ?? items?.[0];
  const prior = view?.saved?.rows.find(row => row.key === current?.key);
  const next = draft?.rows.find(row => row.key === current?.key);
  function download() {
    if (!draft) return;
    const url = URL.createObjectURL(new Blob([markdown(draft)], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'regression-checklist.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="sr-checklist">
    {!view && <button disabled={busy} onClick={() => request()}>회귀 체크리스트 미리보기</button>}
    {message && <p role="status">{message}</p>}
    {view && draft && diff && <>
      <strong>회귀 체크리스트 · 저장 버전 {view.revision}</strong>
      {!view.restore && !outdated && <button disabled={busy} onClick={() => request(false, undefined, dirty)}>초안 다시 생성</button>}
      {outdated && <p role="alert">근거 확인 필요</p>}
      {outdated && <button disabled={busy} onClick={() => request(false, undefined, dirty)}>
        최신 근거와 다시 비교</button>}
      {view.restore && <p>버전 {view.restore} 복구 미리보기 · 당시 메모도 함께 복구합니다.</p>}
      <div className="sr-compare">
        <nav aria-label="체크리스트 항목">
          <button type="button" aria-pressed={!all && !!diff.length} disabled={!diff.length}
            onClick={() => setAll(false)}>변경 {diff.length}건</button>
          <button type="button" aria-pressed={all || !diff.length} onClick={() => setAll(true)}>전체 초안</button>
          {items?.map(item => <button key={item.key} type="button" aria-current={item.key === current?.key}
            onClick={() => setSelected(item.key)}>
            {item.key === 'memo' ? '수기 메모' : (item.after ?? item.before ?? '').split('\n')[0].replace(/^### /, '')}
          </button>)}
        </nav>
        {current && <div className="sr-comparison">
          <section>
            <h3>저장본 · 버전 {view.revision}</h3>
            <pre>{current.before === undefined ? '기존 항목 없음' : current.key === 'memo' ? current.before : readable(current.before)}</pre>
            {prior?.links.map(l => <a key={l.url} target="_blank" rel="noopener" href={l.url}>{l.label} ↗</a>)}
          </section>
          <section>
            <h3>{view.restore ? '복구할 버전 ' + view.restore : '현재 초안'}</h3>
            <pre>{current.after === undefined ? '삭제된 항목' : current.key === 'memo' ? current.after : readable(current.after)}</pre>
            {next?.links.map(l => <a key={l.url} target="_blank" rel="noopener" href={l.url}>{l.label} ↗</a>)}
          </section>
        </div>}
      </div>
      <div className="sr-checklist-controls">
      <label>수기 메모 · 추정은 따로 표시하세요<textarea value={memo} rows={4} disabled={busy || !!view.restore || !view.token}
        maxLength={50000} onChange={e => edit(e.target.value)}/></label>
      <div className="sr-draft-actions">
      <span role="status">{dirty ? '미저장 메모' : '메모 변경 없음'}</span>
      <button disabled={busy || outdated || !view.token || !diff.length} onClick={() => { if (!view.restore || confirm('이전 메모와 계획을 새 버전으로 저장할까요?')) void request(true, view.restore); }}>
        {view.restore ? '복구본 저장' : '초안 저장'}</button>
      <button disabled={busy} onClick={() => {
        if (dirty && !confirm('미저장 메모를 버릴까요?')) return;
        show(undefined);
        notify('');
      }}>{view.token ? '취소' : '닫기'}</button>
      </div>
      <button onClick={download}>Markdown 다운로드</button>
      <small>다운로드에 원문·TC와 로컬 연결 주소가 포함됩니다. 외부 공유 전 검토하세요.</small>
      {view.revision > 1 && !view.restore && <div>
        <input aria-label="복구 버전" type="number" value={version} min={1} max={view.revision - 1}
          onChange={e => select(Number(e.target.value))}/>
        <button disabled={busy || outdated || version < 1 || version >= view.revision}
          onClick={() => { if (!dirty || confirm('미저장 메모를 버리고 이전 버전을 볼까요?')) void request(false, version); }}>복구 미리보기</button>
      </div>}
      </div>
    </>}
  </section>;
}
