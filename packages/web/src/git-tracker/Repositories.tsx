import { useState } from 'react';

export function Repositories({ repos, login, onOpen, onRefresh }: {
  repos: string[];
  login: string;
  onOpen: (repo: string) => void;
  onRefresh: () => void;
}) {
  const [query, setQuery] = useState('');
  const visible = repos.filter(name => name.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="gt-repositories" data-ui-id="git-tracker.repositories" data-ui-info="GitHub 계정별 저장소 조회">
    <h2>{login || 'GitHub'} · 저장소 {repos.length}개</h2>
    <div>
      <input type="search" aria-label="저장소 검색" placeholder="저장소 검색" value={query} onChange={e => setQuery(e.target.value)}/>
      <button onClick={onRefresh}>새로고침</button>
    </div>
    {query && !visible.length && <p>검색 결과가 없습니다.</p>}
    <ul>
      {visible.map(name => <li key={name}>
        <span>{name}</span>
        <button onClick={() => onOpen(name)}>PR 불러오기</button>
      </li>)}
    </ul>
  </section>;
}
