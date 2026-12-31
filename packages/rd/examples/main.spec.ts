// 예시 2 — 메인: 저장해 둔 기준 화면과 회귀 비교.
// 처음 실행하면 기준을 저장하고, 다음부터는 기준과 비교해 변경이 있으면 실패한다. 날짜처럼 바뀌는 곳은 mask로 뺀다.
// 커밋별 기준 관리가 필요하면 이 방식 대신 CLI `control-tower-rd qa save / qa compare`를 쓴다.
import { expect, test } from '@playwright/test';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { rustyCapture } from '@wonderwall1995/control-tower-rd/playwright';
import { compareRecords, parseScreenRecord, renderMarkdownReport } from '@wonderwall1995/control-tower-rd';

test.use({ viewport: { width: 1280, height: 800 } });
const BASELINE = 'rd-baselines/main@1280x800.json';

test('main: 기준 화면과 같다', async ({ page }, testInfo) => {
    await page.goto('/main');
    const { record, recordPath, screenshotPath } = await rustyCapture(page, { name: 'main@1280x800', mask: ['.today'] });
    if (screenshotPath) await testInfo.attach('현재 화면', { path: screenshotPath, contentType: 'image/png' });

    const saved = await readFile(BASELINE, 'utf8').catch(() => null);
    if (saved === null) {
        await mkdir('rd-baselines', { recursive: true });
        await copyFile(recordPath, BASELINE);
        testInfo.annotations.push({ type: 'rd', description: '기준 화면이 없어 지금 화면을 기준으로 저장했다: ' + BASELINE });
        return;
    }
    await test.step('RD 비교: 기준 ↔ 현재', async () => {
        const result = compareRecords(parseScreenRecord(JSON.parse(saved)), record);
        await testInfo.attach('rd-compare-main.md', { body: renderMarkdownReport(result), contentType: 'text/markdown' });
        expect(result.comparable, result.environmentIssues.join(', ')).toBe(true);
        expect(result.summary.changes, '변경 ' + result.changes.map(change => change.label).join(', ')).toBe(0);
    });
});
