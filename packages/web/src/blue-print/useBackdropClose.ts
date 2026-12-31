import { useRef, type MouseEvent } from 'react';

/** For a native dialog: closes only when the button goes down and comes up outside its box, so a drag that
 * starts or ends inside never closes it. The dialog's own padding counts as inside. */
export function useBackdropClose(close: () => void) {
  const pressed = useRef(false);
  const outside = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) return false;
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };
  return {
    onMouseDown: (event: MouseEvent<HTMLDialogElement>) => { pressed.current = outside(event); },
    onMouseUp: (event: MouseEvent<HTMLDialogElement>) => {
      if (pressed.current && outside(event)) close();
      pressed.current = false;
    },
  };
}
