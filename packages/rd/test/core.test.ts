import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commit, createDocument, createHistory, createNode, exportSpecification, parseDocument, redo, renderPageSvg, serializeDocument, undo } from '../core/index.ts';
void test('Exact values and effects survive source roundtrip', () => {
    const doc = createDocument();
    const page = doc.pages[0];
    assert.ok(page);
    page.nodes.push({ ...createNode('text'), x: 12.5, rotation: 17, letterSpacing: 1.25, text: '첫째\n둘째', shadow: { enabled: true, x: -2, y: 6, blur: 16, color: '#123456', opacity: 0.35 } });
    assert.deepEqual(parseDocument(serializeDocument(doc)), doc);
    for (const expected of ['12.5', '17 deg', '1.25 px', 'blur 16 px', '#123456', '0.35'])
        assert.ok(exportSpecification(doc).includes(expected), expected);
});
void test('Reject malformed and oversized external document data', () => {
    for (const mutate of [
        (doc: ReturnType<typeof createDocument>) => { Object.assign(doc, { version: 3 }); },
        (doc: ReturnType<typeof createDocument>) => { doc.pages[0]!.frames[0]!.width = Infinity; },
        (doc: ReturnType<typeof createDocument>) => { doc.pages[0]!.frames[0]!.background = 'url(https://example.com)'; },
        (doc: ReturnType<typeof createDocument>) => { doc.pages.push(structuredClone(doc.pages[0]!)); },
        (doc: ReturnType<typeof createDocument>) => { doc.pages[0]!.frames[0]!.height = 50000; },
        (doc: ReturnType<typeof createDocument>) => { doc.pages[0]!.frames[0]!.x = 8000; },
        (doc: ReturnType<typeof createDocument>) => { doc.pages[0]!.nodes.push({ ...createNode('rectangle'), frameId: 'f-missing' }); },
        (doc: ReturnType<typeof createDocument>) => { Object.assign(doc.pages[0]!.frames[0]!, { clip: 'yes' }); },
    ]) {
        const doc = createDocument();
        mutate(doc);
        assert.throws(() => parseDocument(JSON.stringify(doc)));
    }
    assert.throws(() => parseDocument(' '.repeat(5000001)));
});
void test('SVG and Markdown escape user markup', () => {
    const doc = createDocument();
    const page = doc.pages[0];
    assert.ok(page);
    page.nodes.push({ ...createNode('text'), text: '<script>alert(1)</script>', fontFamily: '" onload="alert(1)', notes: '<img src=x onerror=alert(1)> | bad' });
    const svg = renderPageSvg(doc, page.id);
    assert.ok(!svg.includes('<script>'));
    assert.ok(svg.includes('&lt;script&gt;'));
    assert.ok(!svg.includes('font-family="" onload='));
    const md = exportSpecification(doc);
    assert.ok(!md.includes('<img'));
    assert.ok(md.includes('&#124;'));
});
void test('Undo, redo and branching history', () => {
    const doc = createDocument();
    let history = createHistory(doc);
    history = commit(history, { ...doc, title: 'second' });
    history = commit(history, { ...doc, title: 'third' });
    assert.equal(undo(history).present.title, 'second');
    assert.equal(redo(undo(history)).present.title, 'third');
    assert.equal(commit(undo(history), { ...doc, title: 'branch' }).future.length, 0);
});
void test('ZIP export creates a standard archive with bounded names', async () => {
    const { createZip } = await import('../core/zip.ts');
    const zip = createZip([{ name: 'design.md', data: new TextEncoder().encode('hello') }]);
    assert.equal(new DataView(zip.buffer).getUint32(0, true), 0x04034b50);
    assert.equal(new DataView(zip.buffer).getUint32(zip.length - 22, true), 0x06054b50);
    assert.throws(() => createZip([{ name: '../escape', data: new Uint8Array() }]));
});
void test('Exported source always fits import size limit; frame pixels are integral', () => {
    const doc = createDocument();
    const page = doc.pages[0];
    assert.ok(page);
    page.frames[0]!.width = 1280.5;
    assert.throws(() => serializeDocument(doc));
    page.frames[0]!.width = 1280;
    page.nodes = Array.from({ length: 500 }, () => ({ ...createNode('text'), text: '한'.repeat(10000) }));
    assert.throws(() => serializeDocument(doc), /5MB/u);
});
void test('Text interaction hit area is editor-only and does not alter exported SVG', () => {
    const doc = createDocument();
    const page = doc.pages[0];
    assert.ok(page);
    page.nodes.push(createNode('text'));
    assert.ok(renderPageSvg(doc, page.id, true).includes('pointer-events="all"'));
    assert.ok(!renderPageSvg(doc, page.id).includes('pointer-events="all"'));
});
