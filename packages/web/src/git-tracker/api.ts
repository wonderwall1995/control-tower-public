// PR page → server (REQ-0024). Same-origin fetch; the server's { error } becomes the thrown message.
export async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, { method, credentials: 'same-origin', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(data?.error ?? `요청 실패 ${response.status}`);
  return data as T;
}
export const pullUrl = (repository: string, number: number) => `/api/git-tracker/pulls/${repository}/${number}`;
