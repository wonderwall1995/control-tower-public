import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RUSTY_SAVE_TASK, addRustyCaptureCommand, rustyCaptureCypress, type CypressChain, type CypressLike } from '../capture-web/cypress.ts';
import { registerRustyCapture, rustyCaptureDir } from '../capture-web/cypressPlugin.ts';
import { element, record } from './qa-helpers.ts';

/** Cypress 명령 큐를 흉내 낸다: 명령은 순서대로, then 안에서 부른 명령은 그 자리에서 실행한다. */
function fakeCypress() {
    const log: string[] = [];
    const win = { document: { fonts: { ready: Promise.resolve() } }, requestAnimationFrame: (callback: () => void) => { callback(); return 0; } } as unknown as Window;
    let tail: Promise<unknown> = Promise.resolve();
    let nested = 0;
    const chain = <T>(promise: Promise<T>): CypressChain<T> => ({
        then<U>(callback: (value: T) => U | PromiseLike<U> | CypressChain<U>): CypressChain<U> {
            const next = promise.then(async value => {
                nested++;
                try {
                    const result = callback(value) as unknown;
                    return await ((result as { __promise?: Promise<U> } | undefined)?.__promise ?? result) as U;
                }
                finally {
                    nested--;
                }
            });
            tail = next;
            return Object.assign(chain(next), { __promise: next });
        },
    });
    const command = <T>(name: string, run: () => T): CypressChain<T> => {
        if (nested > 0) {
            log.push(name);
            const promise = Promise.resolve(run());
            return Object.assign(chain(promise), { __promise: promise });
        }
        const promise = tail.then(() => { log.push(name); return run(); });
        tail = promise;
        return chain(promise);
    };
    const tasks: unknown[] = [];
    const cy: CypressLike = {
        window: () => command('window', () => win),
        wait: ms => command('wait ' + ms, () => undefined),
        task: (name, arg) => command('task ' + name, () => { tasks.push(arg); return null; }),
        screenshot: (name, options) => command('screenshot ' + name + ' ' + options.capture + ' ' + options.blackout.join(','), () => undefined),
    };
    return { cy, log, tasks, done: () => tail };
}

void test('cy.rustyCapture stabilizes, records twice, saves through the plugin task, screenshots and restores', async () => {
    const { cy, log, tasks, done } = fakeCypress();
    const calls: string[] = [];
    let count = 0;
    const functions = {
        stabilize: () => calls.push('stabilize'),
        restore: () => calls.push('restore'),
        collect: () => { count++; calls.push('collect'); return record('checkout@800x600', [element(0, { kind: 'text', text: count === 1 ? '3' : '4' }), element(1)]); },
    };
    rustyCaptureCypress(cy, { name: 'checkout@800x600', mask: ['.today'] }, functions);
    await done();
    await done();
    assert.deepEqual(calls, ['stabilize', 'collect', 'collect', 'restore']);
    assert.deepEqual(log, ['window', 'window', 'window', 'wait 150', 'window', 'task ' + RUSTY_SAVE_TASK, 'screenshot rusty--checkout@800x600 fullPage .today', 'window']);
    const saved = (tasks[0] as { record: ReturnType<typeof record> }).record;
    assert.deepEqual(saved.elements.map(e => e.unstable), [true, false]); // 두 번 찍어 달라진 요소

    const once = fakeCypress();
    rustyCaptureCypress(once.cy, { name: 'a', stabilityDelay: 0, screenshot: false }, functions);
    await once.done();
    await once.done();
    assert.ok(!once.log.some(entry => entry.startsWith('wait') || entry.startsWith('screenshot')));
    assert.throws(() => rustyCaptureCypress(once.cy, { name: '../x' }, functions), /캡처 이름/);

    const added: string[] = [];
    addRustyCaptureCommand({ add: name => added.push(name) }, cy);
    assert.deepEqual(added, ['rustyCapture']);
});

void test('The Cypress plugin saves records and moves rusty screenshots next to them', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'rusty-cypress-')));
    try {
        const handlers: Record<string, unknown> = {};
        registerRustyCapture((event: string, value: unknown) => { handlers[event] = value; }, { outDir: join(dir, 'captures') });
        const tasks = handlers.task as Record<string, (arg: unknown) => Promise<unknown>>;
        assert.equal(await tasks['rusty:save-record']!({ record: record('home@1280x800', [element(0)]) }), null);
        assert.equal((JSON.parse(await readFile(join(dir, 'captures', 'home@1280x800.json'), 'utf8')) as { name: string }).name, 'home@1280x800');
        await assert.rejects(tasks['rusty:save-record']!({ record: { ...record('x', []), name: '../evil' } }), /캡처 이름/);
        await assert.rejects(tasks['rusty:save-record']!({}), /기록이 없습니다/);

        const after = handlers['after:screenshot'] as (details: { path: string; name?: string }) => Promise<{ path?: string }>;
        const shot = join(dir, 'cypress-shot.png');
        await writeFile(shot, 'png');
        assert.deepEqual(await after({ path: shot, name: 'rusty--home@1280x800' }), { path: join(dir, 'captures', 'home@1280x800.png') });
        assert.equal(await readFile(join(dir, 'captures', 'home@1280x800.png'), 'utf8'), 'png');
        await assert.rejects(stat(shot));
        assert.deepEqual(await after({ path: shot, name: 'other' }), {}); // 다른 스크린샷은 건드리지 않는다

        process.env.RUSTY_QA_CAPTURES = join(dir, 'from-env');
        assert.equal(rustyCaptureDir(), join(dir, 'from-env'));
        delete process.env.RUSTY_QA_CAPTURES;
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
