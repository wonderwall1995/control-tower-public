import { useEffect, useState } from 'react';
import type { LogEntry, LogKind, LogLevel, LogPage, LogSourceStatus } from '@control-tower/shared/logs.ts';
import './logs.css';

const kindNames = { hook: '훅', task: '작업', system: '시스템' };
export default function LogViewer({ initialKind, initialProject, initialSource }: { initialKind?: LogKind; initialProject?: string; initialSource?: string }) {
  const [kind, setKind] = useState(initialKind ?? '');
  const [project, setProject] = useState(initialProject ?? '');
  const [source, setSource] = useState(initialSource ?? '');
  const [level, setLevel] = useState('');
  const [search, setSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState<LogPage | null>(null);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [sources, setSources] = useState<LogSourceStatus[]>([]);
  const [before, setBefore] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (before) return;
    const timer = window.setInterval(() => setRevision(value => value + 1), 15000);
    return () => window.clearInterval(timer);
  }, [before]);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let current = true;
    setLoading(true); setError(null);
    const params = new URLSearchParams({ limit: '30' });
    for (const [key, value] of Object.entries({ kind, project, source, level, search, before })) if (value) params.set(key, value);
    void Promise.all([
      fetch(`/api/logs?${params}`, { signal: controller.signal }).then(async response => { if (!response.ok) throw new Error(); return await response.json() as LogPage; }),
      fetch('/api/logs/sources', { signal: controller.signal }).then(async response => { if (!response.ok) throw new Error(); return await response.json() as { sources: LogSourceStatus[] }; }),
    ]).then(([data, status]) => {
      if (!current) return;
      setPage(data); setSources(status.sources);
      setEntries(old => before ? [...old, ...data.entries.filter(entry => !old.some(previous => previous.id === entry.id))] : data.entries);
    }).catch(() => { if (current) setError('로그를 가져오지 못했습니다. API와 저장소 상태를 확인하세요.'); })
      .finally(() => { window.clearTimeout(timeout); if (current) setLoading(false); });
    return () => { current = false; controller.abort(); window.clearTimeout(timeout); };
  }, [kind, project, source, level, search, before, revision]);
  function filter(set: (value: string) => void, value: string) { set(value); setBefore(''); setEntries([]); setPage(null); }
  return <section className="log-viewer" aria-label="프로젝트 공통 로그" data-ui-id="logs.viewer" data-ui-info="저장된 훅·작업·시스템 로그 조회">
    <p className="log-intro">수집한 로그는 로컬에 보관됩니다. 최초 작업 관측은 과거 실행 이력이 아닙니다.</p>
    <div className="log-source-status" data-ui-id="logs.sources" data-ui-info="수집원별 연결 상태">
      {sources.map(item => <p key={item.id}><strong>{item.id}</strong> · {item.state === 'unconfigured' ? '미설정' : item.state === 'error' ? '수집 실패' : item.state === 'waiting' ? '확인 대기' : '조회 응답 수신'}<br/>{item.message}{item.checkedAt && <small>마지막 확인 {new Date(item.checkedAt).toLocaleString('ko-KR')}</small>}</p>)}
    </div>
    <form className="log-filters" onSubmit={event => { event.preventDefault(); filter(setSearch, searchDraft); }} data-ui-id="logs.filters" data-ui-info="프로젝트·종류·수집원·수준·검색 필터">
      <label>프로젝트<select value={project} onChange={e => filter(setProject, e.target.value)}><option value="">전체 프로젝트</option>{page?.projects.map(id => <option key={id}>{id}</option>)}</select></label>
      <label>종류<select value={kind} onChange={e => filter(setKind, e.target.value)}><option value="">전체 종류</option>{Object.entries(kindNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>수집원<select value={source} onChange={e => filter(setSource, e.target.value)}><option value="">전체 수집원</option>{page?.sources.map(id => <option key={id}>{id}</option>)}</select></label>
      <label>수준<select value={level} onChange={e => filter(setLevel, e.target.value)}><option value="">전체 수준</option><option value="info">정보</option><option value="warning">주의</option><option value="error">오류</option></select></label>
      <label className="log-search">내용 검색<input maxLength={200} value={searchDraft} onChange={e => setSearchDraft(e.target.value)}/></label>
      <button type="submit">검색</button><button type="button" disabled={loading} onClick={() => { setBefore(''); setRevision(value => value + 1); }}>새로고침</button>
    </form>
    <div role="status" aria-live="polite">{error ?? (loading ? '로그를 가져오는 중…' : page ? `${page.total}건 · ${entries.length}건 표시` : '')}</div>
    {!loading && !error && entries.length === 0 && <p className="log-empty">조건에 맞는 수집 로그가 없습니다. 아직 연결되지 않은 수집원의 로그는 표시되지 않습니다.</p>}
    <ol className="log-list" aria-busy={loading} data-ui-id="logs.entries" data-ui-info="최신 수집 순 로그 목록 및 상세">
      {entries.map(entry => <li key={entry.id}>
        <details><summary><span className={`log-level log-level-${entry.level}`}>{entry.level as LogLevel}</span><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString('ko-KR')}</time><span className="log-project">{entry.project}</span><span>{kindNames[entry.kind]} · {entry.message}</span></summary>
          <dl><dt>이벤트</dt><dd>{entry.event}</dd><dt>수집원</dt><dd>{entry.source}</dd><dt>수집 시각</dt><dd>{new Date(entry.receivedAt).toLocaleString('ko-KR')}</dd><dt>외부 식별자</dt><dd>{entry.externalId}</dd></dl>
          {Object.keys(entry.context ?? {}).length > 0 && <pre>{JSON.stringify(entry.context, null, 2)}</pre>}
        </details>
      </li>)}
    </ol>
    {page?.nextCursor && <button type="button" disabled={loading} onClick={() => setBefore(page.nextCursor!)} data-ui-id="logs.more" data-ui-info="이전 수집 로그 더 보기">이전 로그 더 보기</button>}
  </section>;
}
