import { useEffect, useRef, type ReactNode } from 'react';

/** Modal rules (DEC-0006): outside click closes, a drag that leaves the box does not, one top-right X, inner scroll. */
export default function Modal({ title, onClose, children, className }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const downOutside = useRef(false);
  // showModal focuses the first button (X), whatever autoFocus says: start in the text field, or on 취소 when there is none.
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>('.sr-modal-body input:not([type=checkbox]), .sr-modal-body .sr-plain')?.focus();
  }, []);
  return <dialog ref={dialog} className={'sr-modal ' + (className ?? '')} onCancel={event => { event.preventDefault(); onClose(); }}
    onPointerDown={event => { downOutside.current = event.target === dialog.current; }}
    onClick={event => { if (downOutside.current && event.target === dialog.current) onClose(); downOutside.current = false; }}>
    <div className="sr-modal-box">
      <div className="sr-modal-head"><h2>{title}</h2><button type="button" className="sr-icon-button" aria-label="닫기" onClick={onClose}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg></button></div>
      <div className="sr-modal-body">{children}</div>
    </div>
  </dialog>;
}
