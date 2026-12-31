import type { Feed, Notice } from '@control-tower/shared/security-checker.ts';

const interval = 15 * 60_000;
const cveUrl = (id: string) => 'https://nvd.nist.gov/vuln/detail/' + encodeURIComponent(id);

async function read<T>(url: string, request: typeof fetch): Promise<T> {
  const response = await request(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'control-tower-security-checker' },
    signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  if (!response.ok) throw new Error('feed unavailable');
  return await response.json() as T;
}

async function kev(request: typeof fetch): Promise<Notice[]> {
  type Entry = { cveID: string; vulnerabilityName: string; dateAdded: string };
  const data = await read<{ vulnerabilities: Entry[] }>(
    'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', request);
  return data.vulnerabilities.map(row => ({
    id: row.cveID, cve: row.cveID, title: row.vulnerabilityName, date: row.dateAdded,
    level: '악용 확인', url: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=' + encodeURIComponent(row.cveID),
  }));
}

async function github(request: typeof fetch): Promise<Notice[]> {
  type Entry = { ghsa_id: string; cve_id: string | null; summary: string; published_at: string; severity: string;
    vulnerabilities?: { package?: { ecosystem?: string; name?: string }; vulnerable_version_range?: string | null; first_patched_version?: string | null }[] };
  const data = await read<Entry[]>('https://api.github.com/advisories?type=reviewed&sort=published&direction=desc&per_page=100', request);
  return data.map(row => ({
    packages: Array.isArray(row.vulnerabilities) ? row.vulnerabilities.flatMap(v => {
      const { ecosystem, name } = v?.package ?? {};
      if (typeof ecosystem !== 'string' || !ecosystem.trim() || typeof name !== 'string' || !name.trim()) return [];
      const range = v.vulnerable_version_range;
      return [{ ecosystem: ecosystem.trim(), name: name.trim(), ...(v.first_patched_version ? { fix: v.first_patched_version } : {}), range: typeof range === 'string' ? range.trim() || null : null }];
    }) : [],
    id: row.ghsa_id, cve: row.cve_id, title: row.summary, date: row.published_at, level: row.severity,
    url: 'https://github.com/advisories/' + encodeURIComponent(row.ghsa_id),
  }));
}

async function nvd(request: typeof fetch): Promise<Notice[]> {
  const end = Date.now();
  const params = new URLSearchParams({
    pubStartDate: new Date(end - 86400000).toISOString(), pubEndDate: new Date(end).toISOString(),
    resultsPerPage: '2000', noRejected: '',
  });
  type Entry = { cve: { id: string; published: string; descriptions: { lang: string; value: string }[] } };
  const data = await read<{ vulnerabilities: Entry[] }>('https://services.nvd.nist.gov/rest/json/cves/2.0?' + params, request);
  return data.vulnerabilities.map(({ cve }) => ({
    id: cve.id, cve: cve.id, title: cve.descriptions.find(d => d.lang === 'en')?.value ?? cve.id,
    date: cve.published, level: '신규 공개', url: cveUrl(cve.id),
  }));
}

export function createFeeds(request: typeof fetch = fetch) {
  const loaders = Object.entries({ 'CISA KEV': kev, GitHub: github, NVD: nvd }).map(([name, load]) => {
    let last: Feed = { name, updated: null, stale: true, notices: [] };
    let next = 0;
    let pending: Promise<Feed> | undefined;
    return () => {
      if (Date.now() < next) return last;
      return pending ??= load(request).then(notices => {
        if (notices.some(n => !n.id || !n.title || !n.date)) throw new Error('invalid feed');
        const now = Date.now();
        next = now + interval;
        last = { name, updated: new Date(now).toISOString(), stale: false, notices, nextRefresh: new Date(next).toISOString() };
        return last;
      }).catch(() => {
        next = Date.now() + 60000;
        last = { ...last, stale: true, nextRefresh: new Date(next).toISOString() };
        return last;
      }).finally(() => { pending = undefined; });
    };
  });
  return () => Promise.all(loaders.map(load => load()));
}
