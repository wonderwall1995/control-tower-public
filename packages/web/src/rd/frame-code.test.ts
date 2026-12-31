import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, createNode, createFrame } from '@wonderwall1995/control-tower-rd/core';
import { captionZoneFrame } from './captionZone.ts';
import { formatMarkup, frameCode } from './frameCode.ts';

void test('the frame caption zone is only around the top-left corner, in screen pixels', () => {
    const frame = { ...createFrame('A', 1280, 800), x: 1000, y: 1000 };
    const frames = [frame];
    assert.equal(captionZoneFrame(frames, { x: 1010, y: 980 }, 1), frame.id);
    assert.equal(captionZoneFrame(frames, { x: 990, y: 1020 }, 1), frame.id);
    assert.equal(captionZoneFrame(frames, { x: 1300, y: 1000 }, 1), frame.id);
    // 프레임 가운데·오른쪽 위·아래로 멀어지면 숨긴다.
    assert.equal(captionZoneFrame(frames, { x: 1640, y: 1400 }, 1), null);
    assert.equal(captionZoneFrame(frames, { x: 2200, y: 990 }, 1), null);
    assert.equal(captionZoneFrame(frames, { x: 1010, y: 1060 }, 1), null);
    assert.equal(captionZoneFrame(frames, { x: 1010, y: 900 }, 1), null);
    // 영역은 화면 px라서 줌 10%에서는 디자인 좌표로 열 배 넓다.
    assert.equal(captionZoneFrame(frames, { x: 1010, y: 600 }, 0.1), frame.id);
    // 좁은 프레임은 프레임 너비까지만, 겹치면 위의(나중) 프레임.
    const narrow = { ...createFrame('B', 40, 40), x: 1000, y: 1000 };
    assert.equal(captionZoneFrame([frame, narrow], { x: 1020, y: 990 }, 1), narrow.id);
    assert.equal(captionZoneFrame([narrow], { x: 1100, y: 990 }, 1), null);
});

void test('frame code shows SVG rendering and a frame-only XML specification, indented', () => {
    const doc = createDocument(), page = doc.pages[0]!, frame = page.frames[0]!;
    const text = { ...createNode('text'), frameId: frame.id, name: '제목', text: 'a < b' };
    const loose = { ...createNode('rectangle'), name: '페이지 직속' };
    page.nodes.push(text, loose);
    const svg = frameCode(doc, page.id, frame.id, 'svg');
    assert.match(svg, /^<svg [^\n]*>\n {2}<rect /u);
    assert.match(svg, /\n {4}<text[^\n]*>\n {6}<tspan x="0" y="\d+">a &lt; b<\/tspan>\n/u);
    assert.ok(svg.endsWith('\n</svg>'));
    const xml = frameCode(doc, page.id, frame.id, 'xml');
    assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<frame type="object">\n {2}<id type="string">/u);
    assert.ok(xml.includes('<name type="string">제목</name>'));
    assert.ok(xml.includes('<text type="string">a &lt; b</text>'));
    assert.ok(!xml.includes('페이지 직속'), 'page-level objects are not part of a frame');
    assert.ok(xml.includes('<page type="object">'));
});

void test('markup formatting keeps one-text elements on one line and empty elements closed', () => {
    assert.equal(formatMarkup('<a><b>x</b><c/><d></d><e> </e></a>'), '<a>\n  <b>x</b>\n  <c/>\n  <d></d>\n  <e> </e>\n</a>');
});
