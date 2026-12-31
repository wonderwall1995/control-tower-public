// control-tower toasts (REQ-0025): one bottom-right toast stack for every page. Features import `toast` from here, never from sonner.
import { Toaster } from 'sonner';
// The 4310 CSP (style-src 'self') blocks the <style> tag sonner would inject, so its stylesheet comes in as a file.
import 'sonner/dist/styles.css';
import './toast.css';

export { toast } from 'sonner';

/** Rendered once, outside every page, by main.tsx (was inside Key-tagger only). */
export function AppToaster() {
  return <Toaster position="bottom-right" visibleToasts={5}
    toastOptions={{ classNames: { toast: 'app-toast', success: 'app-toast--success', error: 'app-toast--error' }, duration: 3000 }}/>;
}
