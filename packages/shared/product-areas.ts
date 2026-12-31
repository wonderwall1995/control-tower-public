// Server or web, told from folder names only (REQ-0078): a first guess for the person to check, not a registered product structure.
export type Area = 'server' | 'web' | 'shared' | 'other';
export type Areas = Partial<Record<Area, number>>;

const NAMES: Record<string, Area> = {
  server: 'server', backend: 'server', api: 'server', web: 'web', frontend: 'web', client: 'web', ui: 'web', shared: 'shared', common: 'shared', lib: 'shared', libs: 'shared',
};

/** The first folder with a known name decides, so `packages/web/src/api/x.ts` is web. Documents and data belong to neither. */
export function areaOf(file: string): Area {
  const folders = file.split('/').slice(0, -1);
  if (folders[0] === 'docs' || folders[0] === 'data' || folders[0]?.startsWith('.')) return 'other';
  for (const name of folders) if (Object.hasOwn(NAMES, name.toLowerCase())) return NAMES[name.toLowerCase()]!;
  return 'other';
}

export function countAreas(files: string[]): Areas {
  const counts: Areas = {};
  for (const file of files) { const area = areaOf(file); counts[area] = (counts[area] ?? 0) + 1; }
  return counts;
}

export const productKind = ({ server, web }: Areas) => server && web ? '서버 + 웹' : server ? '서버 전용' : web ? '웹 전용' : '구분하지 못함';
