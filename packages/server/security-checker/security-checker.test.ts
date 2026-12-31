import { noticeCatalog } from '@control-tower/shared/notice-catalog.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { gitHub } from '../github.ts';
import type { SettingsStore } from '../settings.ts';
import { createFeeds } from './feeds.ts';
import { scan, securityCheckerRoutes } from './routes.ts';
import { readInventory } from './inventory.ts';
import { compareNotice, inRange } from '@control-tower/shared/notice-catalog.ts';
import type { Inventory, Notice } from '@control-tower/shared/security-checker.ts';

const repo = { full_name: 'demo/sample', default_branch: 'main', permissions: { pull: true } };

test('공개 공지는 동시 요청을 공유하고 한 출처 장애를 격리한다', async () => {
  let count = 0;
  const feeds = createFeeds(async url => {
    count++;
    if (String(url).includes('github.com')) return new Response(null, { status: 503 });
    if (String(url).includes('cisa.gov')) return Response.json({ vulnerabilities: [
      { cveID: 'CVE-2025-1234', vulnerabilityName: 'example', dateAdded: '2025-05-01' },
    ] });
    return Response.json({ vulnerabilities: [] });
  });
  const [result] = await Promise.all([feeds(), feeds()]);
  assert.equal(result[0].notices[0].cve, 'CVE-2025-1234');
  assert.deepEqual(result.map(f => f.stale), [false, true, false]);
  await feeds();
  assert.equal(count, 3);
  assert.ok(Date.parse(result[0].nextRefresh!) > Date.parse(result[0].updated!));
});

test('권한 부족, 비공개 설정과 잘린 트리는 모두 미확인', async () => {
  const client = gitHub('fixture', async url => String(url).includes('/trees/')
    ? Response.json({ truncated: true, tree: [] }) : new Response(null, { status: 403 }));
  const report = await scan(client, repo);
  assert.equal(report.checks.length, 3);
  assert.ok(report.checks.every(c => c.state === '미확인'));
  assert.match(report.checks[2].evidence, /403/);
  assert.equal(report.alertStatus, 'unavailable');
});

test('계정과 출처 검증, 저장소 목록과 수동 스캔 분리, 기존 경고와 정책 확인', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const paths: string[] = [];
  const settings = { read: async () => ({
    value: { accounts: [{ login: 'demo', id: 'one' }] }, secrets: { one: 'fixture' },
  }) } as unknown as SettingsStore;
  const client = gitHub('fixture', async url => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    if (path === '/user/repos') return Response.json([repo]);
    if (path.endsWith('/branches/main')) return Response.json({ protected: true });
    if (path.endsWith('/trees/main')) return Response.json({ truncated: false, tree: [{ type: 'tree', path: '.github', sha: 'abc' }] });
    if (path.endsWith('/trees/abc')) return Response.json({ truncated: false, tree: [{ type: 'blob', path: 'SECURITY.md' }] });
    if (path.endsWith('/alerts')) return Response.json([{
      number: 10, created_at: '2026-01-02', dependency: { package: { name: 'demo' }, manifest_path: 'package.json' },
      security_advisory: { ghsa_id: 'GHSA-demo', cve_id: 'CVE-2025-1234', summary: 'demo', severity: 'high' },
    }, {
      number: 11, created_at: '2026-01-03', dependency: {},
      security_advisory: { ghsa_id: 'GHSA-other', cve_id: null, summary: 'demo', severity: 'low' },
    }]);
    return Response.json({ ...repo, security_and_analysis: {
      secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'disabled' },
    } });
  });
  await securityCheckerRoutes(app, { settings, sameOrigin: req => req.headers.origin === 'local', client: () => client });
  const post = (action: string, account: string, name?: string, origin = 'local') => app.inject({
    method: 'POST', url: '/api/security-checker/' + action, headers: { origin }, payload: { account, repo: name },
  });
  assert.equal((await post('scan', 'one', repo.full_name, 'other')).statusCode, 403);
  assert.equal((await post('scan', 'missing', repo.full_name)).statusCode, 400);
  assert.equal((await post('scan', 'one', 'demo/..')).statusCode, 400);
  assert.deepEqual((await post('repositories', 'one')).json(), { repos: ['demo/sample'], complete: true });
  assert.equal((await post('scan', 'one', 'demo/other')).statusCode, 403);
  assert.deepEqual(paths, ['/user/repos']);
  const result = await post('scan', 'one', repo.full_name);
  assert.equal(result.statusCode, 200);
  assert.ok(!result.body.includes('fixture'));
  assert.deepEqual(result.json().checks.map((c: {state: string}) => c.state), ['확인', '확인', '조치 필요']);
  assert.deepEqual(result.json().assessment.items.slice(0, 3).map((item: {id: string}) => item.id), ['secret-setting', 'policy', 'alerts']);
  assert.equal(result.json().alertStatus, 'complete');
  assert.match(result.json().alerts[1].title, /패키지 정보 미확인/);
  assert.equal(result.json().alerts[0].cve, 'CVE-2025-1234');
});

test('공지별 패키지 범위와 경고 ID 연결은 별도로 집계한다', async () => {
  const cve = 'CVE-2026-1234';
  const feeds = await createFeeds(async url => {
    if (String(url).includes('github.com')) return Response.json([
      { ghsa_id: 'GHSA-1', cve_id: cve, published_at: '2026-01-01', summary: 'example', vulnerabilities: [
        { package: { ecosystem: 'npm', name: 'sample' }, vulnerable_version_range: '< 2' },
        { package: { ecosystem: 'npm', name: 'other' }, vulnerable_version_range: ' ' },
        { package: null },
      ] },
      { ghsa_id: 'GHSA-2', cve_id: null, published_at: '2026-01-01', summary: 'no package' },
    ]);
    if (String(url).includes('cisa.gov')) return Response.json({ vulnerabilities: [
      { cveID: cve, vulnerabilityName: 'example', dateAdded: '2026-01-01' },
    ] });
    return new Response(null, { status: 503 });
  })();
  const alerts = [feeds[1].notices[0]];
  const catalog = noticeCatalog(feeds, { alerts, alertStatus: 'partial' });
  assert.equal(catalog.entries.length, 3);
  assert.equal(catalog.uniqueCves, 1);
  assert.equal(catalog.withRange, 1);
  assert.equal(catalog.linked, 2);
  assert.equal(catalog.incomplete, true);
  assert.deepEqual(alerts[0].packages, [
    { ecosystem: 'npm', name: 'sample', range: '< 2' },
    { ecosystem: 'npm', name: 'other', range: null },
  ]);
  assert.equal(noticeCatalog(feeds).linked, null);
  assert.equal(noticeCatalog(feeds, { alerts, alertStatus: 'unavailable' }).linked, null);
  assert.equal(noticeCatalog([feeds[2]], { alerts, alertStatus: 'complete' }).linked, null);
  assert.equal(noticeCatalog(feeds, { alerts: [], alertStatus: 'complete' }).linked, 0);
});

test('영향 범위는 GitHub 표기와 시험판 순서를 따르고 모르는 표기는 추정하지 않는다', () => {
  for (const [version, range, expected] of [
    ['1.2.3', '< 1.2.3', false], ['1.2.2', '< 1.2.3', true], ['1.2.3', '<= 1.2.3', true], ['1.2.3', '= 1.2.3', true],
    ['2.0.0', '>= 1.0.0, < 2.0.0', false], ['1.10.0', '>= 1.9.0, < 2.0.0', true], ['2.0.0-rc.1', '< 2.0.0', true],
    ['2.0.0-rc.10', '<= 2.0.0-rc.9', false], ['1.0.0', '< 2', true], ['file:../x', '< 2', null], ['1.0.0', '^1.0.0', null], ['1.0.0', '', null],
  ] as const) assert.equal(inRange(version, range), expected, version + ' ' + range);
});

test('공지 판정은 수집 건수와 합이 같고 근거가 없으면 미확인이다', async () => {
  const lock = "---\nlockfileVersion: '9.0'\npackages:\n\n  pnpm@12.0.0:\n    resolution: {}\n---\nlockfileVersion: '9.0'\npackages:\n\n  '@scope/a@1.0.0':\n    resolution: {}\n\n  b@2.0.0(peer@1.0.0):\n    resolution: {}\n\n  b@3.0.0:\n    resolution: {}\n";
  let paths = ['pnpm-lock.yaml', 'package.json', 'go.mod'], truncated = false;
  const client = gitHub('fixture', async url => String(url).includes('/git/trees/')
    ? Response.json({ truncated, tree: paths.map(p => ({ path: p, type: 'blob', sha: p })) })
    : Response.json({ encoding: 'base64', content: Buffer.from(lock).toString('base64') }));
  const read = () => readInventory(client, '/repos/a/b', 'c');
  const inventory = await read();
  assert.deepEqual({ ...inventory.packages }, { pnpm: ['12.0.0'], '@scope/a': ['1.0.0'], b: ['2.0.0', '3.0.0'] });
  const notice = (...packages: [string, string, string | null][]): Notice => ({ id: 'x', cve: null, title: 't', date: '2026-01-01', level: 'high', url: '',
    packages: packages.map(([ecosystem, name, range]) => ({ ecosystem, name, range })) });
  const judge = (n: Notice, i: Inventory | undefined = inventory) => compareNotice(n, i).verdict;
  const cases: [Notice, string][] = [
    [notice(['npm', 'b', '>= 3.0.0']), 'affected'], [notice(['npm', 'b', '< 2.0.0']), 'clear'], [notice(['npm', 'c', '< 9']), 'clear'],
    [notice(['npm', 'constructor', '< 9']), 'clear'], [notice(['npm', 'b', null]), 'unknown'], [notice(['npm', 'b', '~2']), 'unknown'],
    [notice(['pip', 'x', '< 9']), 'unrelated'], [notice(['go', 'x', '< 9']), 'unknown'], [notice(['other', 'x', '< 9']), 'unknown'], [notice(), 'unknown'],
    [notice(['pip', 'x', '< 9'], ['npm', 'b', '>= 3.0.0']), 'affected'], [notice(['npm', 'c', '< 9'], ['go', 'x', '< 9']), 'unknown'],
  ];
  for (const [n, expected] of cases) assert.equal(judge(n), expected, JSON.stringify(n.packages));
  const feed = { name: 'GitHub', updated: '2026-01-01', stale: false, notices: cases.map(([n]) => n) };
  const { counts, entries } = noticeCatalog([feed], { alerts: [], alertStatus: 'unavailable', inventory });
  assert.equal(Object.values(counts!).reduce((a, b) => a + b), entries.length);
  assert.equal(noticeCatalog([feed]).counts, null);
  truncated = true;
  assert.equal(judge(notice(['pip', 'x', '< 9']), await read()), 'unknown');
  truncated = false;
  paths = ['pnpm-lock.yaml', 'tools/package-lock.json'];
  assert.equal(judge(notice(['npm', 'c', '< 9']), await read()), 'unknown');
});
