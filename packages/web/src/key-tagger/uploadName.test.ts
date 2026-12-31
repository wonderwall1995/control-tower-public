import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uploadName } from './uploadName.ts';

test('upload names: keep the name, or the first free (n) when another file has it', () => {
  const list: Record<string, { path: string }> = {
    'bank_accounts.csv': { path: 'DB-downloads/s/public/bank_accounts.csv' },
    'bank_accounts (2).csv': { path: 'other/bank_accounts.csv' },
    'drop.csv': { path: '' },
  };
  const find = (n: string) => list[n];
  const up = (name: string) => ({ name, path: `S3-downloads/local-downloads/${name}` });
  assert.equal(uploadName(up('new.csv'), find), 'new.csv');
  assert.equal(uploadName(up('bank_accounts.csv'), find), 'bank_accounts (3).csv');
  // A placeholder left by drag-and-drop belongs to this upload.
  assert.equal(uploadName(up('drop.csv'), find), 'drop.csv');
  // Uploading the same file again keeps the name it already has.
  list['bank_accounts (3).csv'] = up('bank_accounts.csv');
  assert.equal(uploadName(up('bank_accounts.csv'), find), 'bank_accounts (3).csv');
  assert.equal(uploadName({ name: 'noext', path: 'b' }, (n) => (n === 'noext' ? { path: 'a' } : undefined)), 'noext (2)');
  assert.throws(() => uploadName({ name: 'x.csv', path: 'b' }, () => ({ path: 'a' })));
});
