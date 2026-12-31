import { useEffect, useState } from 'react';
import type { Project } from '@control-tower/shared/projects.ts';

type Snapshot = { collectedAt: string; projects: Project[] };

// Preserve project connections while the visible UI is redesigned.
export function useProjectConnection() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 25000);
    let current = true;
    async function load() {
      try {
        const response = await fetch('/api/projects', { signal: controller.signal });
        if (!response.ok) throw new Error('프로젝트 연결 응답 오류');
        const snapshot = await response.json() as Snapshot;
        if (current) { setData(snapshot); setError(null); }
      } catch {
        if (current) setError('프로젝트 정보를 가져오지 못했습니다.');
      } finally {
        window.clearTimeout(timeout);
        if (current) setLoading(false);
      }
    }
    void load();
    return () => { current = false; controller.abort(); window.clearTimeout(timeout); };
  }, []);
  return { data, loading, error };
}
