import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultOutputName, filenameStem, prepareOutput } from './outputName.ts';

void test('chosen filenames supply document titles and a single matching output extension', () => {
    assert.deepEqual(prepareOutput('화면 설계.rusty.json', 'source'), { title: '화면 설계', filename: '화면 설계.json' });
    assert.deepEqual(prepareOutput('전달 문서.json', 'spec'), { title: '전달 문서', filename: '전달 문서.json' });
    assert.equal(prepareOutput('한 페이지.png', 'source', 'png').filename, '한 페이지.png');
    assert.equal(prepareOutput('한 페이지.svg', 'source', 'svg').filename, '한 페이지.svg');
    assert.equal(prepareOutput('전체.xml', 'spec', 'xml').filename, '전체.xml');
    assert.equal(prepareOutput('전체.png', 'spec', 'png').filename, '전체.zip');
    assert.equal(prepareOutput('전체.svg', 'spec', 'svg').filename, '전체.zip');
    assert.equal(prepareOutput('전체 디자인', 'bundle').filename, '전체 디자인.zip');
    assert.equal(filenameStem('다시 연 원본.json'), '다시 연 원본');
    assert.equal(defaultOutputName('새 디자인'), '디자인');
    assert.equal(defaultOutputName('사용자 이름'), '사용자 이름');
    for (const value of ['', '../escape', 'C:\\secret', 'CON', 'a?', '끝.', String.fromCharCode(1) + 'name', 'a'.repeat(181)]) {
        assert.throws(() => prepareOutput(value, 'source'));
    }
});
