import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPins, savePins } from './pins.ts';

const pin = { line: 2, anchor: '', quote: '문구', tags: [], origin: 'selection' };

test('saving replaces one note only, rejects bad input and never wipes a broken file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sr-pins-'));
  try {
    assert.deepEqual(await readPins(root), []);
    await savePins(root, 'a.md', [pin]);
    await savePins(root, 'b.md', [pin]);
    assert.deepEqual((await savePins(root, 'a.md', [])).map(p => p.path), ['b.md']);
    await assert.rejects(savePins(root, 'a.md', [{ ...pin, quote: '' }]));
    await mkdir(join(root, '.local', 'safe-room'), { recursive: true });
    await writeFile(join(root, '.local', 'safe-room', 'pins.json'), '{');
    await assert.rejects(savePins(root, 'a.md', [pin]));
  } finally { await rm(root, { recursive: true, force: true }); }
});
