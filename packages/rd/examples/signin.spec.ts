// 예시 1 — 로그인: 화면 점검(lint)과 상태 전후 비교.
// 첫 화면에 결함(잘린 글자·넘침·가림)이 없는지 보고, 틀린 로그인 뒤에는 오류 문구만 새로 생겼는지 확인한다.
import { expect, test } from '@playwright/test';
import { rustyCapture } from '@wonderwall1995/control-tower-rd/playwright';
import { compareRecords, lintScreen, renderLintMarkdown, renderMarkdownReport } from '@wonderwall1995/control-tower-rd';

test.use({ viewport: { width: 1280, height: 800 } });

test('signin: 첫 화면 결함 없음, 실패 시 오류 문구만 추가', async ({ page }, testInfo) => {
    await page.goto('/signin');
    const first = await rustyCapture(page, { name: 'signin@1280x800' });

    await test.step('RD 점검: 첫 화면', async () => {
        const findings = lintScreen(first.record);
        await testInfo.attach('rd-lint-signin.md', { body: renderLintMarkdown(findings, '로그인 첫 화면'), contentType: 'text/markdown' });
        expect(findings.filter(finding => finding.severity === 'warn')).toEqual([]); // info(일관성)는 참고만
    });

    await page.getByTestId('email').fill('nobody@example.com');
    await page.getByTestId('password').fill('wrong');
    await page.getByTestId('signin').click();
    await expect(page.getByTestId('signin-error')).toBeVisible();
    const failed = await rustyCapture(page, { name: 'signin-error@1280x800' });

    await test.step('RD 비교: 첫 화면 ↔ 로그인 실패', async () => {
        const result = compareRecords(first.record, failed.record);
        await testInfo.attach('rd-compare-signin.md', { body: renderMarkdownReport(result), contentType: 'text/markdown' });
        expect(result.summary.removed).toBe(0);
        expect(result.changes.some(change => (change.type === 'added' || change.type === 'visibility') && change.label.includes('signin-error'))).toBe(true);
    });
});
