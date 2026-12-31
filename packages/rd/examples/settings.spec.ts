// 예시 3 — 설정: 의도한 변경의 영향 범위 확인.
// 어두운 화면을 켜면 색만 바뀌어야 한다. 위치·크기·글자가 바뀌거나 요소가 생기고 사라지면 실패한다.
import { expect, test } from '@playwright/test';
import { rustyCapture } from '@wonderwall1995/control-tower-rd/playwright';
import { compareRecords, renderMarkdownReport } from '@wonderwall1995/control-tower-rd';

test.use({ viewport: { width: 1280, height: 800 } });
const COLOR_PROPERTIES = ['color', 'backgroundColor', 'borderColor'];

test('settings: 어두운 화면은 색만 바꾼다', async ({ page }, testInfo) => {
    await page.goto('/settings');
    const light = await rustyCapture(page, { name: 'settings-light@1280x800' });
    await page.getByTestId('dark-mode').check();
    const dark = await rustyCapture(page, { name: 'settings-dark@1280x800' });

    await test.step('RD 비교: 밝은 화면 ↔ 어두운 화면', async () => {
        const result = compareRecords(light.record, dark.record);
        await testInfo.attach('rd-compare-settings.md', { body: renderMarkdownReport(result), contentType: 'text/markdown' });
        expect(result.summary.changes).toBeGreaterThan(0); // 실제로 바뀌었는지
        expect(result.summary.added + result.summary.removed).toBe(0);
        const notColor = result.changes.filter(change => !COLOR_PROPERTIES.includes(change.property ?? ''));
        expect(notColor.map(change => change.label + ' ' + (change.property ?? change.type))).toEqual([]);
    });
});
