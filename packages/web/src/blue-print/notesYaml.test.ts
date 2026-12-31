import test from 'node:test';
import assert from 'node:assert/strict';
import { readNotes, writeNotes } from './notesYaml.ts';
test('BP file notes survive YAML export without generated pieces', () => {
  const note = {
    repository: 'org/repo',
    branch: 'main',
    commit: 'a'.repeat(40),
    path: 'src/a.ts',
    definition: '필터',
    body: '경계값\n# 주석',
    keywords: ['금액'],
  };
  const raw = writeNotes([note]);
  assert.deepEqual(readNotes(raw), [note]);
  assert.throws(() => readNotes(writeNotes([note, note])));
  assert.throws(() => readNotes('version: 1\nfiles: [bad]'));
});
