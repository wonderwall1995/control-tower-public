import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appiumRecord, rustyCapture } from '../capture-app/appium.ts';
import { compareRecords, lintScreen, parseScreenRecord, recordToDocument } from '../compare/index.ts';
import { createImage } from '../compare/pixel.ts';
import { decodePng, encodePng } from '../compare/png.ts';
import { captureQuality } from '../cli/setup.ts';
import { runQa } from '../cli/qa.ts';

const android = (title: string) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy index="0" class="hierarchy" rotation="0" width="400" height="800">
  <android.widget.FrameLayout index="0" package="com.example" class="android.widget.FrameLayout" bounds="[0,0][400,800]" displayed="true">
    <android.widget.TextView text="${title}" resource-id="com.example:id/title" bounds="[20,40][220,80]" displayed="true" />
    <android.widget.EditText text="hunter2" password="true" resource-id="com.example:id/password" bounds="[20,100][380,140]" />
    <android.widget.Button text="Sign in &amp; go" content-desc="signin" bounds="[20,200][220,240]" />
    <android.widget.TextView text="12:34" resource-id="com.example:id/clock" bounds="[300,0][400,20]" />
    <android.view.View bounds="[0,0][0,0]" />
    <android.widget.TextView text="hidden" bounds="[0,300][10,310]" displayed="false" />
  </android.widget.FrameLayout>
</hierarchy>`;
const size = { width: 400, height: 800 };

test('Android page source → screen record', () => {
    const record = appiumRecord(android('Welcome'), { name: 'signin@test', screenshot: size, mask: ['clock'] });
    parseScreenRecord(JSON.parse(JSON.stringify(record)));
    assert.deepEqual(record.elements.map(item => item.testId), [null, 'title', 'password', 'signin', 'clock']);
    assert.equal(record.elements[2]!.text, '');
    assert.equal(record.elements[3]!.text, 'Sign in & go');
    assert.equal(record.elements[3]!.role, 'button');
    assert.equal(record.elements[4]!.text, null);
    assert.ok(!JSON.stringify(record).includes('hunter2'));
    assert.ok(!JSON.stringify(record).includes('12:34'));
    assert.equal(record.environment.url, 'app:com.example');

    const changes = compareRecords(record, appiumRecord(android('Hello'), { name: 'signin@test', screenshot: size, mask: ['clock'] })).changes;
    assert.deepEqual(changes.map(change => [change.type, change.label]), [['text', '[resource-id=title]']]);
    // The shared engine's other consumers accept a record without styles.
    lintScreen(record);
    assert.ok(recordToDocument(record).document.pages.length);
    assert.ok(captureQuality([record]).length);
});

test('iOS: points to pixel ratio, accessibility id only when it differs from the label', () => {
    const source = `<?xml version="1.0"?><AppiumAUT>
<XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Demo" label="Demo" x="0" y="0" width="200" height="400">
  <XCUIElementTypeStaticText name="Welcome" label="Welcome" visible="true" x="10" y="20" width="100" height="20"/>
  <XCUIElementTypeButton name="signin" label="Sign in" visible="true" x="10" y="100" width="100" height="40"/>
  <XCUIElementTypeSecureTextField value="••••" visible="true" x="10" y="60" width="100" height="30"/>
</XCUIElementTypeApplication></AppiumAUT>`;
    const record = appiumRecord(source, { name: 'signin@ios', screenshot: size });
    assert.equal(record.environment.devicePixelRatio, 2);
    assert.deepEqual(record.environment.viewport, { width: 200, height: 400 });
    assert.deepEqual(record.elements.map(item => [item.tag, item.testId, item.text]), [['application', null, ''], ['statictext', null, 'Welcome'], ['button', 'signin', 'Sign in'], ['securetextfield', null, '']]);
});

test('Flutter: visible text arrives in content-desc and its change is reported', () => {
    const flutter = (title: string) => `<hierarchy width="400" height="800"><android.view.View content-desc="${title}" resource-id="title" bounds="[20,40][220,80]" /><android.view.View content-desc="${title}!" bounds="[20,100][220,140]" /></hierarchy>`;
    const [before, after] = ['Welcome', 'Hello'].map(title => appiumRecord(flutter(title), { name: 'f', screenshot: size }));
    assert.deepEqual(before!.elements.map(item => [item.testId, item.text]), [['title', 'Welcome'], [null, 'Welcome!']]);
    assert.deepEqual(compareRecords(before!, after!).changes.filter(change => change.severity === 'change').map(change => change.type), ['text', 'text']);
});

test('not a native page source', () => {
    assert.throws(() => appiumRecord('<html><body></body></html>', { name: 'x', screenshot: size }), /NATIVE_APP/);
});

test('rustyCapture writes the record and blacks out masked areas', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rd-appium-'));
    try {
        const white = createImage(400, 800);
        white.data.fill(255);
        const driver = { getPageSource: async () => android('Welcome'), takeScreenshot: async () => encodePng(white).toString('base64') };
        const result = await rustyCapture(driver, { name: 'signin@test', outDir: dir, mask: ['clock', { x: 0, y: 780, w: 400, h: 20 }] });
        parseScreenRecord(JSON.parse(await readFile(result.recordPath, 'utf8')));
        const image = decodePng(await readFile(result.screenshotPath));
        const red = (x: number, y: number) => image.data[(y * image.width + x) * 4];
        assert.equal(red(350, 10), 0);
        assert.equal(red(200, 790), 0);
        assert.equal(red(200, 400), 255);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('qa app turns saved XML and PNG into a capture', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rd-app-cli-'));
    try {
        await writeFile(join(dir, 'page.xml'), android('Welcome'));
        await writeFile(join(dir, 'screen.png'), encodePng(createImage(400, 800)));
        const io = { cwd: dir, log: () => {}, error: () => {} };
        assert.equal(await runQa(['app', 'page.xml', 'screen.png', '--name', 'signin@dart', '--out', 'caps', '--mask', 'clock', '--mask-area', '0,0,400,20'], io), 0);
        const record = parseScreenRecord(JSON.parse(await readFile(join(dir, 'caps', 'signin@dart.json'), 'utf8')));
        assert.ok(!JSON.stringify(record).includes('12:34'));
        assert.equal(await runQa(['app', 'page.xml', 'screen.png', '--name', 'x', '--mask-area', '1,2'], io), 2);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('속성값 안의 > 는 태그를 끊지 않는다', () => {
    const source = '<hierarchy width="400" height="800"><android.widget.TextView text="a > b" bounds="[0,0][10,10]" /></hierarchy>';
    assert.equal(appiumRecord(source, { name: 'x', screenshot: size }).elements[0]!.text, 'a > b');
});
