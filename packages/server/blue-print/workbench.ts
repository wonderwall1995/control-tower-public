import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile as readText, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { parseSync } from 'rolldown/utils';
import { partition, supported, maxSize, parseFile } from './partition.ts';
import { analyze, inspectSource, relations, useLines, type Fragment, type Imports } from './analysis.ts';
import { ActivityStore } from './activity.ts';
import { ReviewStore } from './reviews.ts';
import { BoardStore, validBoard } from './boards.ts';
import { readGitHubTokens } from '../github-tokens.ts';
import { gitHub, gitHubAny, GitHubError } from '../github.ts';
import type { SettingsStore } from '../settings.ts';

const exec = promisify(execFile);
const repoPattern = /^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/;
const key = (repo: string, branch: string) =>
  createHash('sha256')
    .update(repo.toLowerCase() + '\n' + branch)
    .digest('hex');
const source =
  /\.(tsx?|jsx?|mjs|cjs|dart|py|java|kt|go|rs|css|html|vue|svelte|sql|cs|cpp|c|h|rb|swift|php|sh|ps1|md|json|ya?ml)$/i;
const excluded = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor']);
const decoder = new TextDecoder('utf-8', { fatal: true });

async function git(dir: string, args: string[], token?: string) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  if (token) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    env.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
  }
  const { stdout } = await exec(
    'git',
    ['-c', 'http.followRedirects=false', '-c', 'credential.helper=', '-c', 'core.hooksPath=', '-C', dir, ...args],
    { env, encoding: 'buffer', windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 },
  );
  return stdout;
}

type Snapshot = { commit: string; branch: string };

export async function inspectClone(dir: string, snapshot?: Snapshot) {
  const remote = (await git(dir, ['config', '--local', '--get', 'remote.origin.url'])).toString().trim();
  const repo = remote.slice('https://github.com/'.length, -4);
  if (!repoPattern.test(repo) || remote !== 'https://github.com/' + repo + '.git') throw Error();
  const commit = snapshot?.commit ?? (await git(dir, ['rev-parse', '--verify', 'HEAD'])).toString().trim();
  const branch = snapshot?.branch ?? (await git(dir, ['symbolic-ref', '--short', 'HEAD'])).toString().trim();
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error();
  const tree = await git(dir, ['ls-tree', '-r', '-l', '-z', commit]);
  const files = new Map<string, string>();
  const manifests = new Map<string, string>();
  for (const line of tree.toString('utf8').split('\0')) {
    const entry = /^100(?:644|755) blob ([a-f0-9]{40}) +([0-9]+)\t([\s\S]+)$/.exec(line);
    if (!entry || Number(entry[2]) > 2000000) continue;
    const name = entry[3];
    if (/^(?:packages|apps)\/[^/]+\/package\.json$/.test(name) && Number(entry[2]) <= 128000)
      manifests.set(name, entry[1]);
    if (
      !source.test(name) ||
      name.length > 240 ||
      name.includes('\uFFFD') ||
      name.split('/').some((p) => p.startsWith('.') || excluded.has(p))
    )
      continue;
    files.set(name, entry[1]);
  }
  const aliases = new Map<string, string>();
  for (const [manifest, blob] of manifests) {
    try {
      const pkg = JSON.parse(decoder.decode(await git(dir, ['cat-file', 'blob', blob]))) as {
        name?: string;
        main?: string;
        types?: string;
      };
      if (typeof pkg.name !== 'string') continue;
      const entry = [pkg.main, pkg.types]
        .filter((v): v is string => typeof v === 'string')
        .map((v) => path.posix.join(path.posix.dirname(manifest), v))
        .find((v) => files.has(v));
      if (entry) aliases.set(pkg.name, entry);
    } catch {
      continue;
    }
  }
  const copy = await git(dir, ['config', '--local', '--get', 'blueprint.copy'])
    .then((value) => value.toString().trim() === 'true', () => false);
  const history: Snapshot[] = [];
  const refs = await git(dir, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/blueprint/history/']);
  for (const line of refs.toString().split('\n')) {
    const match = /^([a-f0-9]{40}) refs\/blueprint\/history\/([a-f0-9]{40})\/(.+)$/.exec(line);
    if (match && match[1] === match[2] && match[1] !== commit)
      history.push({ commit: match[1], branch: match[3] });
  }
  return { repo, branch, commit, files, dir, aliases, copy, history };
}

type Workspace = Awaited<ReturnType<typeof inspectClone>>;
async function credentialFor(repo: string, accounts: Awaited<ReturnType<typeof readGitHubTokens>>) {
  for (const account of accounts) {
    try {
      await gitHub(account.token).rest('/repos/' + repo);
      return account;
    } catch (error) {
      if (!(error instanceof GitHubError) || ![401, 403, 404].includes(error.status)) throw error;
    }
  }
}

export async function workbenchRoutes(
  app: FastifyInstance,
  options: {
    root: string;
    reviewRoot?: string;
    /** Where the results (pieces, notes) are kept; in Git, unlike the clones under root. */
    dataRoot?: string;
    settings: SettingsStore;
    sameOrigin: (req: FastifyRequest) => boolean;
  },
) {
  const { root, settings, sameOrigin } = options;
  const spaces = new Map<string, Workspace>();
  const pending = new Set<string>();
  const prefix = '/api/blue-print';
  const reviews = new ReviewStore(options.reviewRoot ?? path.join(root, '..', 'reviews'));
  const activities = new ActivityStore(path.join(root, '..', 'activity'));
  /** Imports of every source file of a commit, read once. */
  const graphs = new Map<string, Promise<Imports>>();
  const boards = new BoardStore(options.dataRoot ?? path.join(root, '..', 'boards'));
  async function record(repo: string, name: string, coalesce = false) {
    try {
      await activities.record(repo, name, coalesce);
    } catch {
      app.log.warn('BP 작업 이력을 저장하지 못했습니다.');
    }
  }
  const loading = (async () => {
    await mkdir(root, { recursive: true });
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      try {
        const space = await inspectClone(path.join(root, entry.name));
        spaces.set(entry.name, space);
      } catch {
        app.log.warn('BP 저장소를 읽을 수 없습니다.');
      }
    }
  })().catch(() => {
    app.log.warn('BP 작업대 폴더를 열 수 없습니다.');
  });
  const summary = (id: string, space: Workspace) => ({
    id,
    repo: space.repo,
    branch: space.branch,
    commit: space.commit,
    files: [...space.files.keys()],
    copy: space.copy,
    history: space.history,
  });
  function allowed(req: FastifyRequest) {
    return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip) && sameOrigin(req);
  }
  app.post('/api/workbench/list', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    return { spaces: Array.from(spaces, ([id, space]) => summary(id, space)) };
  });
  app.post(prefix + '/list', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    return {
      spaces: Array.from(spaces, ([id, space]) => summary(id, space)),
      accounts: (await readGitHubTokens(settings)).map(({ id, login }) => ({ id, login })),
    };
  });
  app.post(prefix + '/repositories', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    const account = (await readGitHubTokens(settings)).find(
      (t) => t.id === (req.body as { account?: string })?.account,
    );
    if (!account) return reply.code(400).send({ error: '공통 설정에서 GitHub 계정을 선택하세요.' });
    try {
      const repos = await gitHub(account.token).rest<{ full_name: string }[]>(
        '/user/repos?sort=updated&per_page=100',
      );
      return { repos: repos.map((r) => r.full_name) };
    } catch {
      return reply.code(502).send({ error: 'GitHub 저장소 목록을 읽을 수 없습니다. 직접 입력할 수 있습니다.' });
    }
  });
  async function snapshotFor(id: string, commit?: string) {
    const space = spaces.get(id);
    if (!space || commit === undefined || commit === space.commit) return space;
    const previous = space.history.find((item) => item.commit === commit);
    if (previous) return inspectClone(space.dir, previous);
  }
  app.post('/api/workbench/snapshot', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; commit: string };
    const space = await snapshotFor(body?.id, body?.commit);
    if (!space || space.commit !== body?.commit) return reply.code(404).send({ error: '보관된 커밋을 확인하세요.' });
    return summary(body.id, space);
  });
  app.post(prefix + '/explorer', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as {
      id: string;
      commit: string;
      state?: { folders: string[]; file: string; tabs?: string[]; pinned?: string[]; top: number; left: number };
    };
    const space = await snapshotFor(body?.id, body?.commit);
    if (!space || space.commit !== body?.commit) return reply.code(404).send({ error: '작업대를 확인하세요.' });
    const dir = path.join(root, '..', 'explorer');
    const target = path.join(dir, body.id + '-' + space.commit + '.json');
    if (body.state === undefined) {
      try {
        return { state: JSON.parse(await readText(target, 'utf8')) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: null };
        throw error;
      }
    }
    const state = body.state;
    const tabs = state?.tabs ?? [];
    if (!Array.isArray(tabs) || tabs.length > space.files.size || !tabs.every((file) => space.files.has(file)))
      return reply.code(400).send({ error: '열린 파일을 확인하세요.' });
    const pinned = state?.pinned ?? [];
    if (!Array.isArray(pinned) || pinned.length > space.files.size || !pinned.every((file) => space.files.has(file)))
      return reply.code(400).send({ error: '고정한 파일을 확인하세요.' });
    if (!state || !Array.isArray(state.folders) || state.folders.length > 5000 ||
        !state.folders.every((folder) => typeof folder === 'string' && folder.length <= 240) ||
        (state.file !== '' && !space.files.has(state.file)) ||
        ![state.top, state.left].every((value) => Number.isFinite(value) && value >= 0))
      return reply.code(400).send({ error: '탐색 상태를 확인하세요.' });
    const folders = new Set<string>(['']);
    for (const file of space.files.keys()) {
      let index = file.indexOf('/');
      while (index !== -1) {
        folders.add(file.slice(0, index));
        index = file.indexOf('/', index + 1);
      }
    }
    const data = {
      folders: [...new Set(state.folders.filter((folder) => folders.has(folder)))],
      file: state.file,
      tabs: [...new Set(tabs)],
      pinned: [...new Set(pinned)],
      top: state.top,
      left: state.left,
    };
    await mkdir(dir, { recursive: true });
    const temp = target + '.' + randomBytes(8).toString('hex') + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
    return { ok: true };
  });
  app.post(prefix + '/relations', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; commit: string; path: string; usesOnly?: boolean };
    const space = await snapshotFor(body?.id, body?.commit);
    if (!space || space.commit !== body.commit || !space.files.has(body.path))
      return reply.code(404).send({ error: '기준 파일을 확인하세요.' });
    const read = async (file: string) => (await git(space.dir, ['cat-file', 'blob', space.files.get(file)!])).toString('utf8').replace(/\r\n?/g, '\n');
    // The code view's import links need only this file; finding its users means reading the whole repository.
    if (body.usesOnly === true) {
      try {
        const names = new Set(space.files.keys());
        return { uses: relations(body.path, new Map([[body.path, inspectSource(body.path, await read(body.path), names, space.aliases)]])).uses };
      } catch {
        return reply.code(422).send({ error: '파일 관계를 읽을 수 없습니다.' });
      }
    }
    const key = space.dir + '@' + space.commit;
    let graph = graphs.get(key);
    if (!graph) {
      graph = (async () => {
        const names = new Set(space.files.keys());
        const result: Imports = new Map();
        for (const file of [...names].filter((f) => /\.(?:[jt]sx?|mjs|cjs|dart)$/i.test(f)).slice(0, 3000))
          result.set(file, { edges: inspectSource(file, await read(file), names, space.aliases).edges });
        return result;
      })();
      graphs.set(key, graph);
      graph.catch(() => graphs.delete(key));
    }
    try {
      const found = relations(body.path, await graph);
      const usedBy = await Promise.all(found.usedBy.map(async (user) => ({ ...user, lines: useLines(await read(user.path), user.names) })));
      return { uses: found.uses, usedBy };
    } catch {
      return reply.code(422).send({ error: '파일 관계를 읽을 수 없습니다.' });
    }
  });
  app.post(prefix + '/board', { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; board?: unknown; revision?: string | null };
    const space = spaces.get(body?.id);
    if (!space) return reply.code(404).send({ error: '저장소를 확인하세요.' });
    if (body.board === undefined) return boards.read(space.repo);
    if (!validBoard(body.board, space.repo)) return reply.code(400).send({ error: '파편 기록의 형식을 확인하세요.' });
    const saved = await boards.save(space.repo, body.board, body.revision ?? null);
    return saved ?? reply.code(409).send({ error: '다른 화면에서 파편 기록이 바뀌었습니다. 다시 불러왔습니다.' });
  });
  app.post(prefix + '/notes', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; text?: unknown; revision?: string | null };
    const space = spaces.get(body?.id);
    if (!space) return reply.code(404).send({ error: '저장소를 확인하세요.' });
    if (body.text === undefined) return boards.readNotes(space.repo);
    if (typeof body.text !== 'string' || body.text.length > 4_000_000) return reply.code(400).send({ error: '주석 크기를 확인하세요.' });
    const saved = await boards.saveNotes(space.repo, body.text, body.revision ?? null);
    return saved ?? reply.code(409).send({ error: '다른 화면에서 주석이 바뀌었습니다. 창을 다시 열어 주세요.' });
  });
  app.post(prefix + '/activity', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; action?: string; path?: string };
    const space = spaces.get(body?.id);
    if (!space) return reply.code(404).send({ error: '저장소를 확인하세요.' });
    if (body.action === undefined) return { entries: await activities.read(space.repo) };
    const actions = new Map([
      ['open', '저장소 불러오기'],
      ['snapshot', '이전 커밋 열기'],
      ['file', '파일 열기'],
      ['note', '주석 저장'],
      ['yamlLoad', 'YAML 불러오기'],
      ['yamlSave', 'YAML 저장'],
      ['assembly', '조립 초안 저장'],
      ['download', '조립본 내보내기'],
      ['check', '코드 정합성 검사'],
    ]);
    const label = actions.get(body.action);
    const file = body.path;
    if (!label || (file !== undefined && (typeof file !== 'string' || file.length > 240 || /[\r\n]/.test(file))))
      return reply.code(400).send({ error: '작업 이력 항목을 확인하세요.' });
    await record(space.repo, file ? label + ' · ' + file : label, body.action === 'note' || body.action === 'assembly');
    return { ok: true };
  });
  app.post(prefix + '/branches', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const space = spaces.get((req.body as { id: string })?.id);
    if (!space) return reply.code(404).send({ error: '저장소를 확인하세요.' });
    try {
      const tokens = (await readGitHubTokens(settings)).map((account) => account.token);
      if (!tokens.length) return reply.code(400).send({ error: 'Settings › Common에 GitHub 토큰을 등록하세요.' });
      const github = gitHubAny(tokens);
      const base = '/repos/' + space.repo;
      const { items, complete } = await github.restPages<{ name: string; commit: { sha: string } }>(base + '/branches');
      const heads = new Map(items.map((item) => ['refs/heads/' + item.name, item.commit.sha]));
      const pushedAt = new Map<string, number>();
      try {
        const { items: events } = await github.restPages<{
          ref: string; after: string; timestamp?: string; pushed_at?: string; activity_type?: string; push_type?: string;
        }>(base + '/activity?direction=desc', 10);
        for (const event of events) {
          if (heads.get(event.ref) !== event.after) continue;
          if (!['push', 'force_push'].includes(event.activity_type ?? '') && !['normal', 'force'].includes(event.push_type ?? ''))
            continue;
          const time = Date.parse(event.timestamp ?? event.pushed_at ?? '');
          const name = event.ref.slice('refs/heads/'.length);
          if (Number.isFinite(time) && time > (pushedAt.get(name) ?? 0)) pushedAt.set(name, time);
        }
      } catch {
        // Branches remain selectable when the account cannot read repository activity.
      }
      const branches = items.map((item) => item.name).sort((a, b) =>
        (pushedAt.get(b) ?? 0) - (pushedAt.get(a) ?? 0) || a.localeCompare(b),
      );
      return { branches, pushedAt: Object.fromEntries(pushedAt), complete, head: heads.get('refs/heads/' + space.branch) };
    } catch {
      return reply.code(502).send({ error: '브랜치 목록을 불러오지 못했습니다. GitHub 권한을 확인하세요.' });
    }
  });
  app.post(prefix + '/sync', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; branch: string; commit: string };
    const space = spaces.get(body?.id);
    if (!space || space.commit !== body.commit)
      return reply.code(409).send({ error: '작업대가 변경되었습니다. 보관함을 다시 열어 주세요.' });
    const branch = body.branch;
    if (typeof branch !== 'string' || !branch || branch.length > 255 || branch.startsWith('-') || branch.includes('\0'))
      return reply.code(400).send({ error: '브랜치 이름을 확인하세요.' });
    if (pending.has(body.id)) return reply.code(409).send({ error: '이미 동기화 중입니다.' });
    pending.add(body.id);
    const incoming = 'refs/blueprint/incoming';
    const target = 'refs/heads/' + branch;
    try {
      await git(space.dir, ['check-ref-format', target]);
      const accounts = await readGitHubTokens(settings);
      const credential = await credentialFor(space.repo, accounts);
      if (!credential) return reply.code(403).send({ error: 'GitHub 저장소 읽기 권한을 확인하세요.' });
      await git(space.dir, [
        'fetch', '--depth=1', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
        '--', 'https://github.com/' + space.repo + '.git', '+' + target + ':' + incoming,
      ], credential.token);
      const commit = (await git(space.dir, ['rev-parse', '--verify', incoming])).toString().trim();
      const action = branch === space.branch ? 'Sync' : '브랜치 변경';
      const event = action + ' · ' + branch + ' · ' + commit.slice(0, 8);
      if (commit === space.commit && branch === space.branch) {
        await record(space.repo, event);
        return summary(body.id, space);
      }
      await git(space.dir, ['update-ref', 'refs/blueprint/history/' + space.commit + '/' + space.branch, space.commit]);
      const next = await inspectClone(space.dir, { branch, commit });
      await git(space.dir, ['update-ref', target, commit]);
      if (branch !== space.branch) await git(space.dir, ['symbolic-ref', 'HEAD', target]);
      spaces.set(body.id, next);
      await record(space.repo, event);
      return summary(body.id, next);
    } catch {
      return reply.code(502).send({ error: '동기화 실패. 브랜치와 GitHub 권한을 확인하세요.' });
    } finally {
      await git(space.dir, ['update-ref', '-d', incoming]).catch(() => undefined);
      pending.delete(body.id);
    }
  });
  app.post(prefix + '/clone', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    const body = req.body as { repo?: string; branch?: string; account?: string; confirmed?: boolean };
    const repo = body?.repo,
      branch = body?.branch ?? '';
    if (
      typeof repo !== 'string' ||
      !repoPattern.test(repo) ||
      repo.endsWith('/.') ||
      repo.endsWith('/..') ||
      typeof branch !== 'string' ||
      (branch && !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,199}$/.test(branch))
    )
      return reply.code(400).send({ error: '저장소는 owner/name 형식으로 입력하세요. 브랜치 이름도 확인하세요.' });
    await loading;
    if (body.confirmed !== true && [...spaces.values()].some((space) => space.repo.toLowerCase() === repo.toLowerCase())) {
      return reply.code(409).send({ duplicate: true, error: '이미 보관된 저장소입니다.' });
    }
    const id = key(repo, branch);
    if (pending.has(id)) return reply.code(409).send({ error: '이미 복제 중입니다.' });
    pending.add(id);
    let temp: string | undefined;
    try {
      const accounts = await readGitHubTokens(settings);
      const ordered = body.account ? accounts.filter((a) => a.id === body.account) : accounts;
      if (!ordered.length) return reply.code(400).send({ error: 'Settings › Common에 GitHub 토큰을 등록하세요.' });
      const credential = await credentialFor(repo, ordered);
      if (!credential) return reply.code(403).send({ error: '저장소 읽기 권한을 확인하세요.' });
      temp = await mkdtemp(path.join(root, 'clone-'));
      await git(
        temp,
        [
          'clone',
          '--bare',
          '--depth=1',
          '--single-branch',
          '--no-tags',
          ...(branch ? ['--branch', branch] : []),
          '--',
          'https://github.com/' + repo + '.git',
          '.',
        ],
        credential.token,
      );
      const workspace = await inspectClone(temp);
      if (branch && workspace.branch !== branch) throw Error();
      const copy = spaces.has(id) || [...spaces.values()].some(
        (s) => s.repo.toLowerCase() === workspace.repo.toLowerCase() && s.branch === workspace.branch,
      );
      const destination = copy ? randomBytes(32).toString('hex') : id;
      if (copy) {
        await git(temp, ['config', '--local', 'blueprint.copy', 'true']);
        workspace.copy = true;
      }
      workspace.dir = path.join(root, destination);
      await rename(temp, workspace.dir);
      temp = undefined;
      spaces.set(destination, workspace);
      await record(workspace.repo, 'GitHub 복제 · ' + workspace.branch + ' · ' + workspace.commit.slice(0, 8));
      return summary(destination, workspace);
    } catch {
      return reply
        .code(502)
        .send({ error: 'GitHub 복제 실패. 저장소, 브랜치, 네트워크와 Contents 읽기 권한을 확인하세요.' });
    } finally {
      pending.delete(id);
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    }
  });
  async function readFile(req: FastifyRequest, reply: import('fastify').FastifyReply) {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; path: string; commit?: string; comments?: boolean; partition?: boolean; draft?: string };
    const workspace = await snapshotFor(body?.id, body?.commit);
    const blob = workspace?.files.get(body?.path);
    if (
      !workspace ||
      !blob ||
      (body.commit !== undefined && body.commit !== workspace.commit) ||
      (req.url === '/api/workbench/file' && body.commit !== workspace.commit)
    )
      return reply.code(404).send({ error: '작업대에 없는 파일입니다.' });
    try {
      const bytes = await git(workspace.dir, ['cat-file', 'blob', blob]);
      if (body.partition) {
        if (!supported.test(body.path) || workspace.commit !== body.commit || bytes.length > maxSize)
          return reply.code(422).send({ error: '512 KiB 이하의 TypeScript 파일을 선택하세요.' });
        if (body.draft !== undefined) {
          if (typeof body.draft !== 'string' || Buffer.byteLength(body.draft) > maxSize)
            return reply.code(400).send({ error: '조립본 크기를 확인하세요.' });
          return { errors: parseFile(body.path, body.draft).errors };
        }
        const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        if (raw.includes('\0') || !Buffer.from(raw).equals(bytes)) throw Error();
        return { ...partition(body.path, raw), blob, size: bytes.length };
      }
      const code = decoder.decode(bytes);
      if (code.includes('\0')) throw Error();
      let comments: { start: number; end: number }[] | undefined;
      if (body.comments && /\.(?:[jt]sx?|mjs|cjs)$/i.test(body.path)) {
        try {
          comments = parseSync(body.path, code).comments.map(({ start, end }) => ({ start, end }));
        } catch {
          // Keep the source readable if the parser cannot handle this file.
        }
      }
      return { code, comments, repository: workspace.repo, commit: workspace.commit, path: body.path };
    } catch {
      return reply.code(422).send({ error: 'UTF-8 소스 파일을 읽을 수 없습니다.' });
    }
  }
  app.post(prefix + '/file', readFile);
  app.post('/api/workbench/file', readFile);
  app.post('/api/workbench/analyze', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as { id: string; commit: string; path: string; fragments?: Fragment[] };
    const space = await snapshotFor(body?.id, body?.commit);
    if (!space || space.commit !== body.commit || !space.files.has(body.path))
      return reply.code(404).send({ error: '기준 파일을 확인하세요.' });
    const parts = body.fragments ?? [];
    if (
      !Array.isArray(parts) ||
      parts.length > 100 ||
      parts.some(
        (p) =>
          !p ||
          !space.files.has(p.path) ||
          !Number.isSafeInteger(p.start) ||
          !Number.isSafeInteger(p.end) ||
          p.start < 1 ||
          p.end < p.start,
      )
    )
      return reply.code(400).send({ error: '파편의 출처와 줄 범위를 확인하세요.' });
    try {
      return await analyze(
        body.path,
        parts,
        new Set(space.files.keys()),
        async (name) => {
          const blob = space.files.get(name);
          if (!blob) throw Error();
          return decoder.decode(await git(space.dir, ['cat-file', 'blob', blob])).replace(/\r\n?/g, '\n');
        },
        space.aliases,
      );
    } catch {
      return reply.code(422).send({ error: '파일 범위나 인코딩, 조립본 크기를 확인하세요.' });
    }
  });
  app.post('/api/workbench/review', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send();
    await loading;
    const body = req.body as {
      id: string;
      commit: string;
      path: string;
      author?: 'bp' | 'safeRoom';
      revision: string | null;
      definition: string;
      body: string;
      related: string;
    };
    const space = await snapshotFor(body?.id, body?.commit);
    if (!space || body.commit !== space.commit || !space.files.has(body.path))
      return reply.code(404).send({ error: '작업대의 기준 커밋과 파일을 확인하세요.' });
    const source = { repository: space.repo, commit: space.commit, path: body.path };
    if (body.author === undefined)
      return { ...(await reviews.read(source)), linked: await reviews.linked(source) };
    if (
      !['bp', 'safeRoom'].includes(body.author) ||
      typeof body.definition !== 'string' ||
      body.definition.length > 500 ||
      typeof body.body !== 'string' ||
      body.body.length > 20000 ||
      typeof body.related !== 'string' ||
      (body.related && (!space.files.has(body.related) || body.related === body.path)) ||
      (body.author === 'safeRoom' && (!body.path.startsWith('docs/') || !body.path.endsWith('.md')))
    )
      return reply.code(400).send({ error: '검토 기록과 연결 파일을 확인하세요.' });
    const result = await reviews.save(
      source,
      body.author,
      { definition: body.definition, body: body.body, related: body.related },
      body.revision,
    );
    if (result && body.author === 'bp') await record(space.repo, '검토 기록 저장 · ' + body.path);
    return (
      result ??
      reply
        .code(409)
        .send({ error: '다른 화면에서 기록이 바뀌었습니다. 작성한 내용을 복사한 뒤 다시 열어 주세요.' })
    );
  });
}
