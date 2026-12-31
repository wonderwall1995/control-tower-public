import { useEffect, useRef, useState } from 'react';
import { ChevronRight, ListFilter } from 'lucide-react';

type Group = { id: string; title: string; names: string[]; counts?: Map<string, number> };

export function FilterMenu({ label, groups, selected, onChange }: {
  label: '브랜치' | '확장자';
  groups: Group[];
  selected: string[];
  onChange: (names: string[]) => void;
}) {
  const flat = label === '확장자';
  const id = flat ? 'blue-print.left.filter' : 'blue-print.storage.filter';
  const [query, search] = useState('');
  const filter = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(new Set(['']));
  const term = query.trim().toLowerCase();
  const [collapsedResults, setCollapsedResults] = useState(new Set<string>());
  const visible = groups.map((group) => ({
    ...group,
    names: group.names.filter((name) => name.toLowerCase().includes(term)),
  })).filter((group) => !term || group.names.length);
  useEffect(() => {
    function close(event: Event) {
      if (!filter.current?.contains(event.target as Node)) filter.current?.removeAttribute('open');
    }
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  function options(names: string[], counts?: Map<string, number>) {
    return names.map((name) => (
      <label key={name} title={name}>
        <input
          type="checkbox"
          checked={selected.includes(name)}
          onChange={(e) => onChange(e.target.checked ? [...selected, name] : selected.filter((item) => item !== name))}
        />
        <span>{name}</span>
        {counts && <small>{counts.get(name)}</small>}
      </label>
    ));
  }
  return (
    <details
      ref={filter}
      className="bp-branch-filter"
      data-ui-id={id}
      data-ui-info={label + ' 필터'}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && filter.current?.open) {
          event.preventDefault();
          filter.current.open = false;
          filter.current.querySelector('summary')?.focus();
        }
      }}
    >
      <summary aria-label={label + ' 필터'} title={label + ' 필터'}>
        <ListFilter />{label}{selected.length ? ' ' + selected.length : ''}
      </summary>
      <div className="bp-filter-menu">
        <input
          aria-label={label + ' 검색'}
          placeholder={label + ' 검색'}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            setCollapsedResults(new Set());
          }}
        />
        <button onClick={() => onChange([])}>전체 {label}</button>
        <div className="bp-filter-options">
          {flat ? options(visible[0]?.names ?? [], visible[0]?.counts) : visible.map((group) => (
            <details
              key={group.id}
              className="bp-branch-group"
              open={term ? !collapsedResults.has(group.id) : expanded.has(group.id)}
              data-ui-id={'blue-print.storage.filter.' + (group.id || 'shared')}
            >
              <summary
                title={group.id || group.title}
                onClick={(event) => {
                  event.preventDefault();
                  const next = new Set(term ? collapsedResults : expanded);
                  if (next.has(group.id)) next.delete(group.id);
                  else next.add(group.id);
                  if (term) setCollapsedResults(next);
                  else setExpanded(next);
                }}
              >
                <ChevronRight />
                <span>{group.title}</span>
                <small>{group.names.length}</small>
              </summary>
              {options(group.names)}
            </details>
          ))}
          {!visible.length && <p>검색 결과가 없습니다.</p>}
        </div>
      </div>
    </details>
  );
}
