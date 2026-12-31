import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import './inspector.css';

type Target = { id: string; info: string; tag: string; rect: DOMRect; x: number; y: number };

export default function Inspector() {
  const [modal, setModal] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    // A modal dialog occupies the browser top layer and makes outside controls inert.
    const update = () => setModal(document.querySelector<HTMLDialogElement>('dialog.bp-library:modal, dialog.sc-confirm:modal'));
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.target instanceof HTMLDialogElement)) update();
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'class'] });
    update();
    return () => observer.disconnect();
  }, []);
  const [enabled, setEnabled] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!enabled) { setTarget(null); return; }
    const find = (node: EventTarget | null) => node instanceof Element && !node.closest('[data-inspector-controls]')
      ? node.closest<HTMLElement>('[data-ui-id]') : null;
    const inspect = (event: PointerEvent | FocusEvent) => {
      const element = find(event.target);
      if (!element) { setTarget(null); return; }
      const rect = element.getBoundingClientRect();
      setTarget({ id: element.dataset.uiId!, info: element.dataset.uiInfo ?? '', tag: element.tagName.toLowerCase(), rect,
        x: 'clientX' in event ? event.clientX : rect.left,
        y: 'clientY' in event ? event.clientY : rect.bottom });
    };
    const copy = async (element: HTMLElement) => {
      const id = element.dataset.uiId!;
      try {
        await navigator.clipboard.writeText(id);
        setMessage(`복사됨: ${id}`);
      } catch { setMessage(`복사하지 못했습니다. 툴팁의 ID를 확인하세요: ${id}`); }
    };
    const click = (event: MouseEvent) => {
      const element = find(event.target);
      if (!element) return;
      // Inspector clicks identify UI instead of triggering navigation, filters or refresh.
      event.preventDefault(); event.stopImmediatePropagation();
      void copy(element);
    };
    const pointerdown = (event: PointerEvent) => {
      if (find(event.target)) event.preventDefault();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (modal) event.preventDefault();
        setEnabled(false);
        return;
      }
      const element = find(event.target);
      if (element && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault(); event.stopImmediatePropagation(); void copy(element);
      }
    };
    const clear = () => setTarget(null);
    // Feature pages (TC) skip their own shortcuts while this marker is present.
    document.body.setAttribute('data-inspecting', '');
    document.addEventListener('pointermove', inspect, true);
    document.addEventListener('focusin', inspect, true);
    document.addEventListener('pointerdown', pointerdown, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', keydown, true);
    document.addEventListener('scroll', clear, true);
    document.addEventListener('pointerleave', clear);
    window.addEventListener('resize', clear);
    return () => {
      document.body.removeAttribute('data-inspecting');
      document.removeEventListener('pointermove', inspect, true);
      document.removeEventListener('focusin', inspect, true);
      document.removeEventListener('pointerdown', pointerdown, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keydown, true);
      document.removeEventListener('scroll', clear, true);
      document.removeEventListener('pointerleave', clear);
      window.removeEventListener('resize', clear);
    };
  }, [enabled, modal]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);
  const toggle = <button type="button" className={`inspector-toggle ${enabled ? 'on' : ''}`} data-inspector-controls data-ui-id="dev.inspector.toggle" data-ui-info="UI 식별·ID 복사 모드 전환" aria-pressed={enabled}
      aria-label="Inspector" title={`Inspector ${enabled ? 'ON' : 'OFF'}`}
      onClick={() => { setEnabled(value => !value); setMessage(''); }}>
      <span aria-hidden="true">⌖</span>
    </button>;
  return <>
    {modal ? createPortal(<div data-inspector-controls className="inspector-dock">{toggle}</div>, modal) : toggle}
    {createPortal(<div className="inspector-overlay" data-inspector-controls>
      {enabled && target && <>
        <div className="inspector-highlight" style={{ left: target.rect.left, top: target.rect.top, width: target.rect.width, height: target.rect.height }}/>
        <div className="inspector-tooltip" role="tooltip" style={{ left: Math.max(8, Math.min(target.x + 16, window.innerWidth - Math.min(340, window.innerWidth - 16) - 8)), top: Math.max(8, Math.min(target.y + 20, window.innerHeight - 160)) }}>
          <span className="inspector-tooltip-label">UI IDENTIFIER · {target.tag}</span><code>{target.id}</code><p>{target.info}</p><small>클릭하면 ID 복사 · 원래 동작은 잠시 중지</small>
        </div>
      </>}
      <div className={`inspector-toast ${message ? 'visible' : ''}`} role="status" aria-live="polite">{message}</div>
    </div>, modal ?? document.body)}
  </>;
}
