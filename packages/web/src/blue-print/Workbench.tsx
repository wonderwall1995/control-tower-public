import { useEffect, useState, useRef, type Dispatch, type SetStateAction } from 'react';
import { Archive, Feather, GitBranch, Layers, Plus, RefreshCw, Search, X } from 'lucide-react';

import { FilterMenu } from './FilterMenu';
import { formatTime, recordActivity } from './activity';
import { useBackdropClose } from './useBackdropClose';
import { branchPull } from '../branchPull';
import { pullDone } from '../branchPullMessage';
import { toast } from '../toast';
import { copyLabel, workbench, type Workbench } from '../workbench/api';
export type { Workbench } from '../workbench/api';
type BranchList = { branches: string[]; pushedAt: Record<string, number>; complete: boolean; error?: string };
type Account = { id: string; login: string };
class DuplicateRepository extends Error {}

async function api<T>(action: string, body: unknown): Promise<T> {
  const response = await fetch('/api/blue-print/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    if (response.status === 409 && error?.duplicate) throw new DuplicateRepository();
    throw new Error(error?.error || 'BP 작업대 API를 확인하세요. 개발 서버를 다시 시작하면 새 API가 적용됩니다.');
  }
  return response.json();
}
const description = (space: Workbench) =>
  space.branch + ' · ' + space.commit.slice(0, 8) + copyLabel(space);

export function WorkbenchPicker({
  spaces,
  selected,
  onList,
  onSelect,
  onNotes,
  onPull,
  retry,
  onIso,
}: {
  spaces: Workbench[];
  selected?: Workbench;
  onList: Dispatch<SetStateAction<Workbench[]>>;
  onSelect: (space: Workbench) => void;
  onNotes: () => void;
  /** A commit being pulled, or one whose Pull failed, must not be shown (DEC-0081). */
  onPull: (space: Workbench, state?: 'pulling' | 'failed') => void;
  retry: number;
  /** Missing until the repository's pieces are loaded. */
  onIso?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const warning = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<'storage' | 'clone'>('storage');
  const [listRevision, refreshList] = useState(0);
  const [branchLists, setBranchLists] = useState<Map<string, BranchList>>(new Map());
  const [branchFilter, setBranchFilter] = useState<string[]>([]);
  const request = useRef(0);
  const [owner, setOwner] = useState('');
  const [detailId, setDetailId] = useState('');
  const [filter, setFilter] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState('');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [repos, setRepos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState('');
  const [status, setStatus] = useState('');
  const [error, tell] = useState('');
  // A Pull answers late: read what is selected then, not when it started.
  const latest = useRef({ selected, onSelect });
  latest.current = { selected, onSelect };
  const pulledOnEntry = useRef(false);
  useEffect(() => {
    if (!selected || pulledOnEntry.current) return;
    pulledOnEntry.current = true;
    // A link to a file names its own commit; moving past it would lose the file.
    if (!location.search) void sync(selected, selected.branch);
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (retry && selected) void sync(selected, selected.branch);
  }, [retry]); // eslint-disable-line react-hooks/exhaustive-deps
  // A running clone or sync keeps its window open, like the close button does.
  const backdrop = useBackdropClose(() => { if (!busy && !syncing) dialog.current?.close(); });
  const warningBackdrop = useBackdropClose(() => warning.current?.close());

  useEffect(() => {
    let live = true;
    api<{ spaces: Workbench[]; accounts: Account[] }>('list', {})
      .then((data) => {
        if (!live) return;
        onList(data.spaces);
        setAccounts(data.accounts);
        setAccount(data.accounts[0]?.id ?? '');
      })
      .catch((e) => {
        if (live) tell(e.message);
      });
    return () => {
      live = false;
    };
  }, [onList]);
  async function refreshBranches(space: Workbench, revision: number) {
    let data: BranchList;
    try {
      const result = await api<BranchList>('branches', { id: space.id });
      data = { ...result, branches: [...new Set(result.branches)] };
    } catch (e) {
      data = { branches: [], pushedAt: {}, complete: false, error: (e as Error).message };
    }
    if (revision === request.current) setBranchLists((prev) => new Map(prev).set(space.repo, data));
  }
  function open(view: 'storage' | 'clone') {
    setMode(view);
    if (view === 'storage') {
      refreshList((value) => value + 1);
      const revision = ++request.current;
      setBranchLists(new Map());
      setBranchFilter([]);
      void api<{ spaces: Workbench[] }>('list', {}).then(({ spaces: latest }) => {
        if (revision !== request.current) return;
        onList(latest);
        for (const space of new Map(latest.map((item) => [item.repo, item])).values())
          void refreshBranches(space, revision);
        const current = latest.find((item) => item.id === selected?.id);
        if (current && current.commit !== selected?.commit && !current.history?.some((item) => item.commit === selected?.commit))
          onSelect(current);
      }).catch((e) => tell(e.message));
    }
    if (view === 'clone') {
      setRepo('');
      setBranch('');
    }
    setFilter('');
    setOwner('');
    setDetailId(selected?.id ?? '');
    setStatus('');
    tell('');
    if (!dialog.current?.open) dialog.current?.showModal();
  }
  function select(space: Workbench, action: 'open' | 'snapshot' | 'clone' = 'open') {
    if (action !== 'clone') recordActivity(space, action, space.branch);
    onSelect(space);
    dialog.current?.close();
    // A kept commit was chosen on purpose and a new clone is already the latest.
    if (action === 'open') void sync(space, space.branch);
  }
  async function run(action: 'repositories' | 'clone', confirmed = false) {
    setBusy(true);
    tell('');
    try {
      if (action === 'repositories') {
        const data = await api<{ repos: string[] }>('repositories', { account });
        setRepos(data.repos);
      } else {
        const next = await api<Workbench>('clone', { repo: repo.trim(), branch: branch.trim(), account, confirmed });
        onList([next, ...spaces.filter((s) => s.id !== next.id)]);
        toast.success(pullDone(next.repo, next.branch, next.commit));
        select(next, 'clone');
      }
    } catch (e) {
      if (e instanceof DuplicateRepository) {
        warning.current?.showModal();
        return;
      }
      tell(e instanceof Error ? e.message : '작업대를 열 수 없습니다.');
    } finally {
      setBusy(false);
    }
  }
  async function sync(space: Workbench, branch: string) {
    pulledOnEntry.current = true;
    onPull(space, 'pulling');
    setSyncing(space.id);
    setDetailId(space.id);
    tell('');
    setStatus('');
    try {
      const next = await branchPull(space.repo, branch,
        () => api<Workbench>('sync', { id: space.id, commit: space.commit, branch }), (result) => result.commit, space.commit);
      onList((list) => list.map((item) => item.id === space.id ? next : item));
      const now = latest.current;
      if (now.selected?.id === space.id && now.selected.commit === space.commit) now.onSelect(next);
      onPull(space);
      setStatus(next.repo + ' · ' + next.branch + ' · ' + next.commit.slice(0, 8) + ' 동기화 완료');
      if (dialog.current?.open) await refreshBranches(next, request.current);
    } catch (e) {
      onPull(space, 'failed');
      tell(e instanceof Error ? e.message : '동기화에 실패했습니다.');
    } finally {
      setSyncing('');
    }
  }
  async function openHistory(space: Workbench, commit: string) {
    setBusy(true);
    tell('');
    try {
      select(await workbench<Workbench>('snapshot', { id: space.id, commit }), 'snapshot');
    } catch (e) {
      tell(e instanceof Error ? e.message : '이전 커밋을 열 수 없습니다.');
    } finally {
      setBusy(false);
    }
  }
  const groups = branchGroups(spaces, branchLists);
  const owners = Array.from(new Set(spaces.map((space) => space.repo.split('/')[0]))).sort();
  const matches = spaces.filter((space) =>
    (!owner || space.repo.startsWith(owner + '/')) &&
    [space.repo, description(space), space.commit, space.id].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const detail = matches.find((space) => space.id === detailId) ?? matches[0];
  const title = mode === 'storage' ? '저장소 보관함' : 'GitHub에서 가져오기';
  return (
    <>
      <div className="bp-actions" data-ui-id="blue-print.left.tools" data-ui-info="저장소 보관함·청사진 주석·분해도">
        <button aria-label="저장소 보관함" title="저장소 보관함" disabled={busy} onClick={() => open('storage')}>
          <Archive />
        </button>
        <button disabled={!selected} title="청사진 주석" aria-label="청사진 주석" onClick={onNotes}>
          <Feather />
        </button>
        <button className="bp-iso-open" disabled={!onIso} title="저장소 전체 파편을 층으로 보기" onClick={onIso} data-ui-id="blue-print.left.iso" data-ui-info="분해도 열기">
          <Layers />분해도
        </button>
      </div>
      <div className="bp-actions" data-ui-id="blue-print.left.repository" data-ui-info="작업 저장소 선택과 가져오기">
        <label className="bp-scope">
          <span aria-hidden="true">
            {selected?.repo.split('/').at(-1) ?? '저장소 추가'}
          </span>
          <select
            aria-label="작업 저장소"
            title={selected?.repo.split('/').at(-1) ?? '작업 저장소'}
            disabled={!spaces.length || busy || !!syncing}
            value={selected?.id ?? ''}
            onChange={(e) => {
              const space = spaces.find((s) => s.id === e.target.value);
              if (space) select(space);
            }}
          >
            {!spaces.length && <option value="">저장소 추가</option>}
            {spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.repo.split('/').at(-1)}
              </option>
            ))}
          </select>
        </label>
        <button aria-label="GitHub에서 가져오기" title="GitHub에서 가져오기" disabled={busy} onClick={() => open('clone')}>
          <Plus />
        </button>
      </div>
      {error && !dialog.current?.open && <span role="alert" title={error}>!</span>}
      <dialog
        {...backdrop}
        ref={dialog}
        className={mode === 'storage' ? 'bp-dialog bp-storage bp-library' : 'bp-dialog bp-storage'}
        aria-label={title}
        data-ui-id="blue-print.storage.frame"
        onCancel={(e) => { if (busy || syncing) e.preventDefault(); }}
      >
        <div className="bp-modal-head">
          <strong>{title}</strong>
          <button aria-label="닫기" disabled={busy || !!syncing} onClick={() => dialog.current?.close()}><X /></button>
        </div>
        {mode === 'storage' ? (
          <>
            <div className="bp-storage-search">
              <FilterMenu key={listRevision} label="브랜치" groups={groups} selected={branchFilter} onChange={setBranchFilter} />
              <label className="bp-search" data-ui-id="blue-print.storage.search">
                <Search />
                <input
                  aria-label="보관함 검색"
                  placeholder="저장소, 브랜치, 커밋 검색"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </label>
            </div>
            <div className="bp-library-layout">
              <section className="bp-owners" data-ui-id="blue-print.storage.owners" aria-label="저장소 소유주">
                <button aria-pressed={!owner} onClick={() => setOwner('')}>전체</button>
                {owners.map((name) => (
                  <button key={name} aria-pressed={owner === name} onClick={() => setOwner(name)}>
                    {name}
                  </button>
                ))}
              </section>
              <div className="bp-storage-list" data-ui-id="blue-print.storage.list">
                {matches.map((space) => {
                  const current = space.id === selected?.id && space.commit === selected.commit;
                  return (
                    <div
                      key={space.id}
                      className="bp-storage-row"
                      data-current={current}
                      data-ui-id={'blue-print.storage.repo.' + space.id}
                      data-ui-info={space.repo}
                    >
                      <button
                        className="bp-repo-name"
                        data-ui-id={'blue-print.storage.details.' + space.id}
                        data-ui-info="저장소 상세 보기"
                        aria-pressed={detail?.id === space.id}
                        onClick={() => setDetailId(space.id)}
                        title={space.repo}
                      >
                        <GitBranch />
                        <span>{space.repo}</span>
                      </button>
                      <BranchPicker
                        space={space}
                        list={branchLists.get(space.repo)}
                        filter={branchFilter}
                        disabled={busy || !!syncing}
                        syncing={syncing === space.id}
                        onChange={(branch) => void sync(space, branch)}
                      />
                      <button
                        className="bp-choose"
                        data-ui-id={'blue-print.storage.select.' + space.id}
                        data-ui-info="작업 저장소 선택"
                        disabled={busy || !!syncing}
                        onClick={() => select(space)}
                      >
                        {current ? '사용 중' : '선택'}
                      </button>
                    </div>
                  );
                })}
                {!matches.length && <p>{spaces.length ? '검색 결과가 없습니다.' : '보관된 저장소가 없습니다.'}</p>}
              </div>
              <section className="bp-details" data-ui-id="blue-print.storage.details" aria-label="저장소 상세">
                {detail && (
                  <>
                    <strong>{detail.repo.split('/').at(-1)}</strong>
                    <dl>
                      <dt>브랜치</dt><dd>{detail.branch}</dd>
                      <dt>커밋</dt><dd>{detail.commit}</dd>
                    </dl>
                    {!!detail.history?.length && (
                      <select
                        aria-label={detail.repo + ' 이전 커밋'}
                        value=""
                        disabled={busy || !!syncing}
                        onChange={(e) => void openHistory(detail, e.target.value)}
                      >
                        <option value="" disabled>이전 커밋</option>
                        {detail.history.map((item) => (
                          <option value={item.commit} key={item.commit + item.branch}>
                            {item.branch} · {item.commit.slice(0, 8)}
                          </option>
                        ))}
                      </select>
                    )}
                    <ActivityList key={detail.repo + listRevision} space={detail} refresh={status} />
                  </>
                )}
              </section>
            </div>
            <div className="bp-footer" data-ui-id="blue-print.storage.footer">
              <div className="bp-storage-footer">
                <span>{matches.length}/{spaces.length}</span>
                <button disabled={busy || !!syncing} onClick={() => open('clone')}><Plus /> GitHub에서 가져오기</button>
              </div>
              <div className="bp-footer-log" role={error ? 'alert' : 'status'} title={error || status}>
                {error || status || (syncing ? '동기화 중…' : '')}
              </div>
            </div>
          </>
        ) : (
          <div className="bp-clone">
            <span>GitHub에서 지정한 브랜치의 최신 커밋을 새로 복제합니다.</span>
            <select
              disabled={busy}
              aria-label="GitHub 계정"
              value={account}
              onChange={(e) => {
                setAccount(e.target.value);
                setRepos([]);
              }}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.login}
                </option>
              ))}
            </select>
            {!accounts.length && <span>Settings › Common에서 GitHub 토큰을 등록하세요.</span>}
            <button disabled={busy || !account} onClick={() => run('repositories')}>
              저장소 목록
            </button>
            <input
              disabled={busy}
              aria-label="GitHub 저장소"
              placeholder="owner/repository"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              list="bp-repos"
            />
            <datalist id="bp-repos">
              {repos.map((r) => (
                <option value={r} key={r} />
              ))}
            </datalist>
            <input
              disabled={busy}
              aria-label="브랜치"
              placeholder="기본 브랜치"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
            <button className="primary" disabled={busy || !repo.trim() || !account} onClick={() => run('clone')}>
              {busy ? '복제 중…' : 'GitHub에서 복제하고 열기'}
            </button>
          </div>
        )}
        {mode === 'clone' && (
          <div className="bp-storage-footer">
            <button disabled={busy} onClick={() => open('storage')}><Archive /> 보관함으로</button>
          </div>
        )}
        {mode === 'clone' && error && <p role="alert">{error}</p>}
      </dialog>
      <dialog ref={warning} {...warningBackdrop} className="bp-dialog bp-duplicate" aria-label="중복 저장소">
        <p>
          이미 보관된 저장소입니다.<br />
          기존 브랜치를 Pull하는 것을 권장합니다.
        </p>
        <div className="bp-storage-footer">
          <button onClick={() => warning.current?.close()}>취소</button>
          <button onClick={() => {
            warning.current?.close();
            void run('clone', true);
          }}>확인</button>
        </div>
      </dialog>
    </>
  );
}

function ActivityList({ space, refresh }: { space: Workbench; refresh: string }) {
  const [entries, setEntries] = useState<{ name: string; time: number }[]>([]);
  const [message, setMessage] = useState('불러오는 중…');
  useEffect(() => {
    let live = true;
    api<{ entries: { name: string; time: number }[] }>('activity', { id: space.id })
      .then(({ entries }) => {
        if (!live) return;
        setEntries(entries);
        setMessage(entries.length ? '' : '아직 작업 내역이 없습니다.');
      })
      .catch(() => {
        if (live) setMessage('작업 내역을 불러오지 못했습니다.');
      });
    return () => { live = false; };
  }, [space.id, refresh]);
  return (
    <>
      <strong className="bp-activity-title">작업 내역</strong>
      <div className="bp-activity" data-ui-id="blue-print.storage.activity" tabIndex={0}>
        {message || entries.map((entry, index) => (
          <div key={entry.time + ':' + index} className="bp-activity-entry">
            <span title={entry.name}>{entry.name}</span>
            <time dateTime={new Date(entry.time).toISOString()}>{formatTime(entry.time)}</time>
          </div>
        ))}
      </div>
    </>
  );
}

function branchGroups(spaces: Workbench[], lists: Map<string, BranchList>) {
  const stats = new Map<string, { count: number; latest: number }>();
  for (const list of lists.values()) {
    for (const name of list.branches) {
      const previous = stats.get(name);
      stats.set(name, {
        count: (previous?.count ?? 0) + 1,
        latest: Math.max(previous?.latest ?? 0, list.pushedAt?.[name] ?? 0),
      });
    }
  }
  const shared = [...stats.entries()]
    .filter(([, item]) => item.count > 1)
    .sort(([a, left], [b, right]) => right.count - left.count || right.latest - left.latest || a.localeCompare(b))
    .map(([name]) => name);
  const repos = Array.from(new Set(spaces.map((space) => space.repo)));
  return [
    { id: '', title: '중복 브랜치', names: shared },
    ...repos.map((repo) => ({
      id: repo,
      title: repo.split('/').at(-1)!,
      names: lists.get(repo)?.branches ?? [],
    })),
  ];
}

function BranchPicker({ space, disabled, syncing, onChange, list, filter }: {
  space: Workbench;
  disabled: boolean;
  syncing: boolean;
  onChange: (branch: string) => void;
  list?: BranchList;
  filter: string[];
}) {
  const branches = list?.branches ?? [];
  const visible = filter.length ? branches.filter((name) => filter.includes(name)) : branches;
  const available = branches.includes(space.branch);
  const current = visible.includes(space.branch);
  const message = !list ? '브랜치 불러오는 중…' : list.error || (!list.complete ? '일부 브랜치만 표시됩니다.' : '');
  return (
    <>
      <div className="bp-branches">
        <select
          data-ui-id={'blue-print.storage.branch.' + space.id}
          data-ui-info="GitHub 원격 브랜치 선택"
          aria-label={space.repo + ' 브랜치'}
          title={message || (current ? space.branch : '원격 브랜치 선택')}
          disabled={disabled || !visible.length}
          value={current ? space.branch : ''}
          onChange={(e) => onChange(e.target.value)}
        >
          {!current && (
            <option value="" disabled>
              {message || (visible.length ? '원격 브랜치 선택' : '일치하는 브랜치 없음')}
            </option>
          )}
          {visible.map((name) => (
            <option key={name} value={name}>
              {name} · {list?.pushedAt?.[name] ? formatTime(list.pushedAt[name]) : 'Push 시각 미확인'}
            </option>
          ))}
        </select>
      </div>
      <button
        className="bp-sync"
        data-ui-id={'blue-print.storage.sync.' + space.id}
        data-ui-info="현재 원격 브랜치 동기화"
        aria-label={space.repo + ' Sync'}
        title={available ? space.branch + ' Sync' : '원격 브랜치를 선택하세요.'}
        disabled={disabled || !available}
        onClick={() => onChange(space.branch)}
      >
        <RefreshCw className={syncing ? 'bp-spinning' : undefined} />
      </button>
    </>
  );
}
