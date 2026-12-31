import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LINE_STEPS, fontFamily, lineHeight, readStyle } from './codeStyle.ts';

test('line spacing shrinks in five readable steps and a value out of range keeps the default', () => {
  assert.deepEqual(LINE_STEPS.map((gap) => lineHeight({ size: 14, gap })), [22, 20, 19, 17, 16]);
  assert.deepEqual(readStyle({ size: 99, gap: 100 }), { size: 14, gap: 100, font: '' });
  assert.deepEqual(readStyle({ size: 16, gap: 40, font: 'D2Coding' }), { size: 16, gap: 40, font: 'D2Coding' });
  assert.equal(readStyle({ font: 'x"; color: red' }).font, '');
  assert.equal(fontFamily('D2Coding'), '"D2Coding", Consolas, monospace');
  assert.equal(fontFamily(''), 'Consolas, monospace');
});
