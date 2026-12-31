import { spawn } from 'node:child_process';
import { readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

/**
 * 로컬 작업 폴더(git worktree) 관리와 캡처 명령 실행.
 * 과거 커밋을 별도 폴더에 꺼내 빌드하고, 현재 저장소의 캡처 명령으로 그 빌드를 찍어 기준 화면을 만든다.
 * 커밋은 Git에 남아 있으므로 작업 폴더는 언제든 지우고 같은 커밋으로 다시 만들(복원할) 수 있다.
 */

export const QA_CONFIG_FILE = 'rusty-qa.config.json';
const CONFIG_SCHEMA = 'rusty-design/qa-config';
/** Windows에서 cmd.exe로 넘길 수 있는 인자. 셸 특수문자는 받지 않는다. */
const SAFE_ARG = /^[\w.:/\\@+=,%-]+$/;
const COMMIT = /^[0-9a-f]{40,64}$/;

export interface QaConfig {
    /** 기준 화면 저장소 */
    store: string;
    /** 과거 커밋 작업 폴더 */
    worktrees: string;
    /** baseline --at의 임시 캡처 폴더 */
    captures: string;
    /** 작업 폴더 안에서 차례로 실행하는 빌드 명령(인자 배열) */
    build: string[][];
    /** 현재 저장소에서 실행하는 캡처 명령. 환경 변수 RUSTY_QA_TARGET(찍을 빌드 폴더)·RUSTY_QA_CAPTURES(저장 폴더)·RUSTY_QA_COMMIT */
    capture: string[];
    timeoutSeconds: number;
}

export interface Io {
    cwd: string;
    log: (message: string) => void;
    error: (message: string) => void;
}

function argv(value: unknown, name: string): string[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > 64 || !value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 512))
        throw new Error(QA_CONFIG_FILE + '의 ' + name + '는 비어 있지 않은 문자열 배열이어야 합니다.');
    return value as string[];
}

/** 저장소 안의 상대 경로만 받는다. */
function inside(value: unknown, name: string, fallback: string): string {
    const path = value === undefined ? fallback : value;
    if (typeof path !== 'string' || !path || isAbsolute(path) || normalize(path).split(/[\\/]/).includes('..'))
        throw new Error(QA_CONFIG_FILE + '의 ' + name + '는 저장소 안의 상대 경로여야 합니다.');
    return path;
}

export async function readQaConfig(root: string): Promise<QaConfig> {
    let raw: unknown;
    try {
        raw = JSON.parse(await readFile(join(root, QA_CONFIG_FILE), 'utf8'));
    }
    catch (error) {
        throw new Error(QA_CONFIG_FILE + '를 읽지 못했습니다: ' + (error instanceof Error ? error.message : String(error)), { cause: error });
    }
    const config = raw as Record<string, unknown>;
    if (!config || typeof config !== 'object' || config.schema !== CONFIG_SCHEMA || config.version !== 1)
        throw new Error(QA_CONFIG_FILE + ' 형식이 아닙니다(schema ' + CONFIG_SCHEMA + ', version 1).');
    if (!Array.isArray(config.build) || config.build.length > 16)
        throw new Error(QA_CONFIG_FILE + '의 build는 명령 배열의 목록이어야 합니다.');
    const timeout = config.timeoutSeconds ?? 900;
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 7200)
        throw new Error(QA_CONFIG_FILE + '의 timeoutSeconds는 1~7200 정수여야 합니다.');
    return {
        store: inside(config.store, 'store', '.rusty/baselines'),
        worktrees: inside(config.worktrees, 'worktrees', '.rusty/worktrees'),
        captures: inside(config.captures, 'captures', '.rusty/captures'),
        build: config.build.map((command, index) => argv(command, 'build[' + index + ']')),
        capture: argv(config.capture, 'capture'),
        timeoutSeconds: timeout,
    };
}

/** 인자 배열 명령을 셸 해석 없이 실행한다(Windows는 .cmd 실행을 위해 cmd.exe를 쓰되 안전한 인자만 허용). */
export function runCommand(command: string[], options: { cwd: string; env?: Record<string, string>; timeoutSeconds: number }): Promise<number> {
    const [file, ...args] = command;
    if (!file)
        return Promise.reject(new Error('빈 명령입니다.'));
    let executable = file;
    let finalArgs = args;
    if (process.platform === 'win32') {
        const unsafe = command.find(arg => !SAFE_ARG.test(arg));
        if (unsafe !== undefined)
            return Promise.reject(new Error('Windows에서 실행할 수 없는 인자입니다(셸 특수문자·공백 불가): ' + unsafe));
        executable = 'cmd.exe';
        finalArgs = ['/d', '/s', '/c', command.join(' ')];
    }
    return new Promise((resolvePromise, reject) => {
        const child = spawn(executable, finalArgs, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('명령 시간 초과(' + options.timeoutSeconds + '초): ' + command.join(' ')));
        }, options.timeoutSeconds * 1000);
        child.on('error', error => {
            clearTimeout(timer);
            reject(error);
        });
        child.on('exit', code => {
            clearTimeout(timer);
            resolvePromise(code ?? 1);
        });
    });
}

async function git(cwd: string, args: string[]): Promise<string> {
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    const code = await new Promise<number>((resolvePromise, reject) => {
        const child = spawn('git', args, { cwd, windowsHide: true });
        child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
        child.on('error', reject);
        child.on('exit', status => resolvePromise(status ?? 1));
    });
    if (code !== 0)
        throw new Error('git ' + args[0] + ' 실패: ' + Buffer.concat(errors).toString('utf8').trim());
    return Buffer.concat(output).toString('utf8').trim();
}

export async function repoRoot(cwd: string): Promise<string> {
    return resolve(await git(cwd, ['rev-parse', '--show-toplevel']));
}

/** 커밋 이름(해시·브랜치·태그)을 전체 해시로 */
export async function resolveCommit(root: string, ref: string): Promise<string> {
    if (ref.startsWith('-'))
        throw new Error('커밋 이름이 올바르지 않습니다: ' + ref);
    const hash = await git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).catch(() => '');
    if (!COMMIT.test(hash))
        throw new Error('커밋을 찾지 못했습니다: ' + ref);
    return hash;
}

export interface WorktreeState {
    commit: string;
    subject: string;
    createdAt: string;
    builtAt: string | null;
    capturedAt: string | null;
}

interface Paths {
    dir: string;
    state: string;
}

function worktreePaths(root: string, config: QaConfig, commit: string): Paths {
    const base = resolve(root, config.worktrees);
    const dir = join(base, commit.slice(0, 12));
    if (relative(base, dir).startsWith('..') || !dir.startsWith(base + sep))
        throw new Error('작업 폴더 경로가 올바르지 않습니다.');
    return { dir, state: dir + '.qa.json' };
}

async function exists(path: string): Promise<boolean> {
    return stat(path).then(() => true, () => false);
}

async function readState(path: string): Promise<WorktreeState | null> {
    try {
        return JSON.parse(await readFile(path, 'utf8')) as WorktreeState;
    }
    catch {
        return null;
    }
}

async function writeState(path: string, state: WorktreeState): Promise<void> {
    await writeFile(path, JSON.stringify(state, null, 1) + '\n', 'utf8');
}

/** 작업 폴더를 만들고(없으면) 빌드한다(빌드 기록이 없거나 rebuild면). */
export async function prepareWorktree(root: string, config: QaConfig, commit: string, io: Io, options: { rebuild?: boolean } = {}): Promise<{ dir: string; state: WorktreeState }> {
    const paths = worktreePaths(root, config, commit);
    let state = await readState(paths.state);
    if (!(await exists(paths.dir))) {
        await mkdir(resolve(root, config.worktrees), { recursive: true });
        io.log('작업 폴더 만들기: ' + commit.slice(0, 12) + ' → ' + paths.dir);
        await git(root, ['worktree', 'add', '--detach', paths.dir, commit]);
        state = { commit, subject: await git(root, ['log', '-1', '--format=%s', commit]), createdAt: new Date().toISOString(), builtAt: null, capturedAt: null };
        await writeState(paths.state, state);
    }
    if (!state || state.commit !== commit)
        state = { commit, subject: await git(root, ['log', '-1', '--format=%s', commit]), createdAt: new Date().toISOString(), builtAt: null, capturedAt: null };
    if (!state.builtAt || options.rebuild) {
        for (const command of config.build) {
            io.log('빌드: ' + command.join(' '));
            const code = await runCommand(command, { cwd: paths.dir, timeoutSeconds: config.timeoutSeconds });
            if (code !== 0)
                throw new Error('빌드 실패(종료 ' + code + '): ' + command.join(' ') + '. 작업 폴더는 남겨 두었습니다: ' + paths.dir);
        }
        state.builtAt = new Date().toISOString();
        await writeState(paths.state, state);
    }
    return { dir: paths.dir, state };
}

/** 현재 저장소의 캡처 명령으로 target 폴더의 빌드를 찍는다. 캡처 파일 수를 돌려준다. */
export async function runCapture(root: string, config: QaConfig, target: string, out: string, commit: string, io: Io): Promise<number> {
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    io.log('캡처: ' + config.capture.join(' ') + ' (대상 ' + target + ')');
    const code = await runCommand(config.capture, { cwd: root, env: { RUSTY_QA_TARGET: target, RUSTY_QA_CAPTURES: out, RUSTY_QA_COMMIT: commit }, timeoutSeconds: config.timeoutSeconds });
    const count = (await readdir(out)).filter(name => name.endsWith('.json')).length;
    if (code !== 0) {
        if (count === 0)
            throw new Error('캡처 실패(종료 ' + code + '), 저장된 화면이 없습니다.');
        io.error('경고: 캡처 명령이 종료 ' + code + '로 끝났습니다. 일부 화면이 빠졌을 수 있습니다(저장된 화면 ' + count + '개).');
    }
    return count;
}

export async function markCaptured(root: string, config: QaConfig, commit: string): Promise<void> {
    const paths = worktreePaths(root, config, commit);
    const state = await readState(paths.state);
    if (state) {
        state.capturedAt = new Date().toISOString();
        await writeState(paths.state, state);
    }
}

/** 작업 폴더를 지운다. 기본은 상태 기록을 남겨 목록에서 복원 대상으로 보이게 하고, purge면 기록도 지운다. */
export async function removeWorktree(root: string, config: QaConfig, commit: string, io: Io, options: { purge?: boolean } = {}): Promise<void> {
    const paths = worktreePaths(root, config, commit);
    if (await exists(paths.dir)) {
        await git(root, ['worktree', 'remove', '--force', paths.dir]).catch(async error => {
            io.error('git worktree remove 실패, 폴더를 직접 지웁니다: ' + (error instanceof Error ? error.message : String(error)));
            await rm(paths.dir, { recursive: true, force: true });
        });
    }
    await git(root, ['worktree', 'prune']);
    const state = await readState(paths.state);
    if (options.purge || !state)
        await rm(paths.state, { force: true });
    else
        await writeState(paths.state, { ...state, builtAt: null });
    io.log('작업 폴더 삭제: ' + commit.slice(0, 12) + ' (커밋은 그대로이므로 restore로 복원할 수 있습니다)');
}

export interface WorktreeEntry {
    commit: string;
    subject: string;
    present: boolean;
    builtAt: string | null;
    capturedAt: string | null;
    baseline: boolean;
}

/** 관리 중인 작업 폴더 목록. 폴더가 지워졌어도 상태 기록이 있으면 present=false로 보여 준다. */
export async function listWorktrees(root: string, config: QaConfig): Promise<WorktreeEntry[]> {
    const base = resolve(root, config.worktrees);
    let names: string[];
    try {
        names = await readdir(base);
    }
    catch {
        return [];
    }
    const entries: WorktreeEntry[] = [];
    for (const name of names.filter(n => n.endsWith('.qa.json')).sort()) {
        const state = await readState(join(base, name));
        if (!state || !COMMIT.test(state.commit))
            continue;
        entries.push({
            commit: state.commit,
            subject: state.subject,
            present: await exists(join(base, name.slice(0, -'.qa.json'.length))),
            builtAt: state.builtAt,
            capturedAt: state.capturedAt,
            baseline: await exists(join(resolve(root, config.store), state.commit)),
        });
    }
    return entries;
}
