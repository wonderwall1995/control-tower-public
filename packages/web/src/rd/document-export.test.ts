import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, createPage, createNode } from '@wonderwall1995/control-tower-rd/core';
import { exportDocument, serializeDocumentXml } from './documentExport.ts';

void test('selected-page export keeps common settings and never drops pages from the live document', () => {
    const doc = createDocument(), second = createPage();
    second.nodes.push(createNode('text'));
    doc.pages.push(second);
    const selected = exportDocument(doc, second.id);
    assert.equal(selected.pages.length, 1);
    assert.equal(selected.pages[0]!.id, second.id);
    assert.deepEqual(selected.tokens, doc.tokens);
    assert.deepEqual(selected.pages[0]!.nodes, second.nodes);
    selected.pages[0]!.name = '출력만 바꾸기';
    assert.equal(doc.pages.length, 2);
    assert.notEqual(doc.pages[1]!.name, selected.pages[0]!.name);
    assert.equal(exportDocument(doc).pages.length, 2);
    assert.throws(() => exportDocument(doc, 'missing'));
});
void test('XML includes every model field with explicit types and preserves XML-sensitive text', () => {
    const doc = createDocument();
    doc.title = '제목 <&>"';
    doc.guidelines = '줄\r\n' + String.fromCharCode(0xfffe);
    doc.pages[0]!.nodes.push(createNode('path'));
    const xml = serializeDocumentXml(doc);
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(xml.includes('제목 &lt;&amp;&gt;&quot;'));
    for (const key of ['tokens', 'pages', 'frames', 'nodes', 'path', 'points', 'inX', 'outY', 'shadow', 'lineHeight']) assert.ok(xml.includes('<' + key + ' type='), key);
    assert.ok(xml.includes('encoding="json"'));
    assert.ok(xml.includes('\\r\\n\\ufffe'));
    assert.ok(!xml.includes(String.fromCharCode(0xfffe)));
    assert.throws(() => serializeDocumentXml({ ...doc, guidelines: String.fromCharCode(1) }));
    assert.ok(!xml.includes('<!DOCTYPE'));
});
