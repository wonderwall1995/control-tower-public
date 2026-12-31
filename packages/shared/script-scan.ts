export const defaultExclusions = ['node_modules', 'dist', 'build', 'out', 'coverage', '.cache', '.next', '.nuxt', '.turbo',
  '.venv', 'venv', '__pycache__', 'vendor', 'target', 'bin', 'obj', 'tmp', 'temp', 'logs', 'test-results'];
export type FolderPreview = { head: string; branch: string; folders: { path: string; count: number }[] };
export function parentFolders(file: string) {
  const parts = file.split('/');
  parts.pop();
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

export type FileCheck = { path: string; excluded?: string; checked: string[] };
export const treatments = ['신규', '검토 중', '조치 요청', '수정 확인', '해결', '오탐', '위험 수용', '보류'] as const;
export type Treatment = { state: string; note: string; time: string; run: string };
export type Finding = {
  comparison?: string; treatment?: Treatment;
  tool: string; rule: string; file?: string; line?: number; severity?: string;
  cve?: string; package?: string; installed?: string; range?: string; fix?: string; evidence?: string;
};
export type Step = { tool: string; state: 'running' | 'done' | 'failed' | 'unsupported'; detail?: string; version?: string };
export type ScriptRun = {
  id: string; repo: string; branch: string; head: string; time: string; ended?: string;
  state: 'running' | 'done' | 'partial' | 'cancelled' | 'failed';
  feeds?: { name: string; updated: string | null; stale: boolean; count: number }[];
  previous?: string; missing?: Finding[];
  excludedFolders?: string[];
  source?: string; files: FileCheck[]; findings: Finding[]; steps: Step[];
};
export type ScanSummary = Omit<ScriptRun, 'files' | 'findings'> & { total: number; checked: number; excluded: number; found: number };
