import test from 'node:test';
import assert from 'node:assert/strict';
import { dbUrl, EMPTY_DB } from './dbUrl.ts';

test('the form builds an address only when complete, with every part escaped', () => {
  assert.equal(dbUrl(EMPTY_DB), '');
  assert.equal(dbUrl({ ...EMPTY_DB, host: 'db', database: 'ct', user: '' }), '');
  assert.equal(dbUrl({ ...EMPTY_DB, host: 'db', database: 'ct', user: 'u', port: 'x' }), '');
  const url = dbUrl({ host: '::1', port: '', database: 'ct', user: 'a@b', password: 'p:/?#', ssl: true });
  assert.equal(url, 'postgres://a%40b:p%3A%2F%3F%23@[::1]:5432/ct?sslmode=verify-full');
  assert.equal(decodeURIComponent(new URL(url).password), 'p:/?#');
});
