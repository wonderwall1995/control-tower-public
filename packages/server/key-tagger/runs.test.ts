import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNELS } from '@control-tower/shared/key-tagger/channels.ts';
import { ACTION_CHANNELS, runKind } from './runs.ts';

test('Key-tagger runs: uploads and action channels, not reads or autosaves', () => {
  assert.equal(runKind('POST', '/upload'), 'CSV 업로드');
  assert.equal(runKind('POST', '/call/db%3AexportTables'), 'db:exportTables');
  assert.equal(runKind('POST', '/call/ced%3Agenerate'), 'ced:generate');
  assert.equal(runKind('POST', '/call/product%3AsaveConfig'), 'product:saveConfig');
  assert.equal(runKind('POST', '/call/local%3Asave'), null); // autosave of the sheet state
  assert.equal(runKind('POST', '/call/local%3AlistCsvTree'), null);
});

test('every recorded Key-tagger channel exists in the channel contract', () => {
  const known = new Set(Object.values(CHANNELS));
  assert.deepEqual([...ACTION_CHANNELS].filter(channel => !known.has(channel)), []);
});
