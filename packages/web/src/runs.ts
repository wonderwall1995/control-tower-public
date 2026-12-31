// Browser side of the run API (REQ-0023). A feature without its own server API (RD) records what the user did here.
import type { FeatureKey, Run, RunFinish, RunStart } from '@control-tower/shared/runs.ts';

const send = async (method: 'POST' | 'PATCH', url: string, body: unknown) => {
  const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`실행 기록 ${response.status}`);
  return response.json();
};

/** Runs `fn` and records it as a run of `feature`. Recording is best effort and never holds `fn` up: the run is started beside it
 *  and finished once both are done (REQ-0023 review). Without a database `fn` still runs. */
export async function recordRun<T>(feature: FeatureKey, start: RunStart, fn: () => Promise<T> | T): Promise<T> {
  const started = send('POST', `/api/${feature}/runs`, start).catch(() => null) as Promise<Run | null>;
  // The event and the finish are independent: a lost event must not leave the run 'running' (REQ-0023 review).
  const finish = (body: RunFinish, message?: string) => void started.then(async run => {
    if (!run) return;
    if (message) await send('POST', `/api/runs/${run.id}/events`, { level: 'error', message: message.slice(0, 2000) }).catch(() => {});
    await send('PATCH', `/api/runs/${run.id}`, body).catch(() => {});
  });
  try {
    const result = await fn();
    finish({ status: 'succeeded' });
    return result;
  } catch (error) {
    finish({ status: 'failed' }, error instanceof Error && error.message ? error.message : '실패');
    throw error;
  }
}
