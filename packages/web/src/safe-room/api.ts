import type { Pin } from './formatMarkdown';
import type { Classification, Feedback, SuggestionReport } from '@control-tower/shared/safe-room/catalog.ts';
import type { NoteKind, NoteRole } from '@control-tower/shared/safe-room/links.ts';
import type { ContextResult, Intent } from '@control-tower/shared/safe-room/context.ts';
import type { LinkEnd, ReasonLink, RelationChoice } from '@control-tower/shared/safe-room/reasons.ts';
import type { ConnectResult } from '@control-tower/shared/safe-room/passages.ts';

export type NoteSummary = { classification: Classification; path: string; kind: NoteKind; role: NoteRole; title: string; tags: string[]; links: string[]; mtime: number; readOnly: boolean; movable: boolean };
export type Note = { path: string; text: string; hash: string };
export type SearchHit = { path: string; line: number; text: string };
export type SyncStatus = { branch: string | null; upstream: string | null; ahead: number; behind: number; files: { path: string; state: string; from?: string }[] };

let token: Promise<string> | null = null;

async function call<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const headers: Record<string, string> = {};
  if (init) {
    token ??= call<{ token: string }>('/session').then(s => s.token, e => { token = null; throw e; });
    headers['X-Safe-Room-Token'] = await token;
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch('/api/safe-room' + path, { method: init?.method ?? 'GET', headers, body: init?.body === undefined ? undefined : JSON.stringify(init.body) });
  const value = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(value?.error ?? `HTTP ${response.status}`);
  return value as T;
}

/** The editor works with \n; the server puts a CRLF note's line ends back when saving. */
const lf = (note: Note): Note => ({ ...note, text: note.text.replace(/\r\n/g, '\n') });

export const api = {
  index: () => call<{ notes: NoteSummary[] }>('/index').then(r => r.notes),
  note: (path: string) => call<Note>('/note?path=' + encodeURIComponent(path)).then(lf),
  search: (q: string) => call<{ hits: SearchHit[] }>('/search?q=' + encodeURIComponent(q)).then(r => r.hits),
  save: (path: string, text: string, base: string | null) => call<Note>('/note', { method: 'PUT', body: { path, text, base } }).then(lf),
  connect: (q: string, from: string) => call<ConnectResult>('/connect?q=' + encodeURIComponent(q) + '&from=' + encodeURIComponent(from)),
  context: (q: string, intent: Intent) => call<ContextResult>('/context?q=' + encodeURIComponent(q) + '&intent=' + intent + '&limit=5'),
  suggestions: (path: string, rejected: Feedback[]) => call<SuggestionReport>('/suggestions', { method: 'POST', body: { path, rejected, version: 2 } }),
  reasons: () => call<{ reasons: ReasonLink[] }>('/reasons').then(r => r.reasons),
  addReason: (reason: string, from: LinkEnd, to: LinkEnd, choice: RelationChoice) => call<{ reasons: ReasonLink[] }>('/reason', { method: 'POST', body: { reason, from, to, choice } }).then(r => r.reasons),
  rename: (path: string, name: string, base: string) => call<{ path: string; updated: string[]; outside: string[] }>('/rename', { method: 'POST', body: { path, name, base } }),
  remove: (path: string, base: string) => call<{ path: string }>('/delete', { method: 'POST', body: { path, base } }),
  pins: () => call<{ pins: Pin[] }>('/pins').then(r => r.pins),
  savePins: (path: string, pins: Pin[]) => call<{ pins: Pin[] }>('/pins', { method: 'POST', body: { path, pins } }).then(r => r.pins),
  sync: () => call<SyncStatus>('/sync'),
  pull: () => call<{ message: string }>('/sync/pull', { method: 'POST', body: {} }),
  commit: (message: string, paths: string[]) => call<{ message: string }>('/sync/commit', { method: 'POST', body: { message, paths } }),
  push: () => call<{ message: string }>('/sync/push', { method: 'POST', body: {} }),
};
