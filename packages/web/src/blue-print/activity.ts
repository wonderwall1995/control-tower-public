import type { Workbench } from '../workbench/api';

type Action = 'open' | 'snapshot' | 'file' | 'note' | 'yamlLoad' | 'yamlSave' | 'assembly' | 'download' | 'check';

export function recordActivity(space: Workbench, action: Action, path?: string) {
  void fetch('/api/blue-print/activity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: space.id, action, path }),
    keepalive: true,
  }).catch(() => undefined);
}

export function formatTime(time: number) {
  const date = new Date(time);
  const two = (value: number) => String(value).padStart(2, '0');
  return [
    two(date.getFullYear() % 100), two(date.getMonth() + 1), two(date.getDate()),
  ].join('.') + ' ' + two(date.getHours()) + '.' + two(date.getMinutes());
}
