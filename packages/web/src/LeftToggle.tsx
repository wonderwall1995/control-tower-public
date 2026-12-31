import './leftToggle.css';

/** The CT/TC sidebar chevron for the other tabs' left sidebars. */
export function LeftToggle({ collapsed, onToggle, id }: { collapsed: boolean; onToggle: () => void; id: string }) {
  const label = collapsed ? '사이드바 펼치기' : '사이드바 접기';
  return <button type="button" className="ct-left-toggle" aria-label={label} title={label} aria-expanded={!collapsed} onClick={onToggle} data-ui-id={id} data-ui-info="왼쪽 사이드바 접기·펼치기">
    <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M7.5 3 4.5 6l3 3"/></svg>
  </button>;
}
