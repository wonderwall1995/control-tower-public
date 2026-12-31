// Cypress 보류(REQ-0021, 사용자 지시: Playwright만 사용). 배포 exports·빌드에서 빠져 있다. 되살리는 방법은 cli/setup.ts의 CYPRESS_ENABLED 주석.
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ScreenRecord } from '../compare/index.ts';
import { assertCaptureName } from './index.ts';

/**
 * Cypress 플러그인(Node 쪽). cypress.config의 setupNodeEvents에서 registerRustyCapture(on)를 부른다.
 * 기록 저장 task와, `rusty--` 스크린샷을 기록과 같은 폴더(<이름>.png)로 옮기는 after:screenshot을 등록한다.
 * 저장 폴더: options.outDir → 환경 변수 RUSTY_QA_CAPTURES(control-tower-rd qa capture가 지정) → qa-captures.
 */

const SAVE_TASK = 'rusty:save-record';
const PREFIX = 'rusty--';
const MAX_RECORD_BYTES = 50 * 1024 * 1024;

type On = {
    (event: 'task', tasks: Record<string, (arg: unknown) => unknown>): void;
    (event: 'after:screenshot', handler: (details: { path: string; name?: string }) => unknown): void;
};

export function rustyCaptureDir(outDir?: string): string {
    return resolve(outDir ?? process.env.RUSTY_QA_CAPTURES ?? 'qa-captures');
}

export function registerRustyCapture(on: On, options: { outDir?: string } = {}): void {
    on('task', {
        [SAVE_TASK]: async (arg: unknown) => {
            const record = (arg as { record?: ScreenRecord } | null)?.record;
            if (!record || typeof record.name !== 'string')
                throw new Error('rusty:save-record에 화면 구조 기록이 없습니다.');
            assertCaptureName(record.name);
            const text = JSON.stringify(record, null, 1) + '\n';
            if (text.length > MAX_RECORD_BYTES)
                throw new Error('화면 구조 기록이 너무 큽니다: ' + record.name);
            const dir = rustyCaptureDir(options.outDir);
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, record.name + '.json'), text, 'utf8');
            return null; // Cypress task는 undefined를 돌려주면 안 된다
        },
    });
    on('after:screenshot', async details => {
        const name = details.name;
        if (!name?.startsWith(PREFIX))
            return {};
        const capture = name.slice(PREFIX.length);
        assertCaptureName(capture);
        const dir = rustyCaptureDir(options.outDir);
        await mkdir(dir, { recursive: true });
        const target = join(dir, capture + '.png');
        await copyFile(details.path, target);
        await rm(details.path, { force: true });
        return { path: target };
    });
}
