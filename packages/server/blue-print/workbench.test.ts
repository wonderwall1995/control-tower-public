import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ReviewStore } from './reviews.ts';
import { BoardStore, validBoard } from './boards.ts';
import { analyze, inspectSource, relations, useLines } from './analysis.ts';

test('workbench reviews keep source identity and reject stale saves', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-bp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ReviewStore(dir);
  const source = { repository: 'org/repo', commit: 'a'.repeat(40), path: 'docs/a.md' };
  const code = { ...source, path: 'src/logic.ts' };
  const note = { definition: '조건', body: '검토', related: code.path };
  const saved = await store.save(source, 'safeRoom', note, null);
  assert.ok(saved);
  assert.equal(await store.save(source, 'bp', note, null), null);
  const both = await store.save(source, 'bp', { ...note, related: '' }, saved.revision);
  assert.deepEqual(both?.record.safeRoom, note);
  const reopened = new ReviewStore(dir);
  assert.deepEqual(
    (await reopened.linked(code)).map((link) => link.path),
    [source.path],
  );
  assert.deepEqual(await reopened.linked({ ...code, commit: 'b'.repeat(40) }), []);
  assert.deepEqual(await reopened.linked({ ...code, repository: 'org/other' }), []);
});
test('workbench follows named imports, re-exports and cycles without executing files', async () => {
  const sources = new Map([
    ['src/a.ts', 'import { Base } from "./b";\nexport class A extends Base {}'],
    ['src/b.ts', 'export { Base } from "./c";'],
    ['src/c.ts', 'import "./a"; export class Base {}'],
    ['src/extra.ts', 'import { helper } from "./c";\nexport const calc = helper();'],
  ]);
  const files = new Set(sources.keys());
  const read = async (path: string) => sources.get(path)!;
  const base = await analyze('src/a.ts', [], files, read);
  assert.deepEqual(
    base.nodes.map((n) => n.depth),
    [0, 1, 2],
  );
  assert.deepEqual(base.nodes[0].inheritance, ['A → Base']);
  const mixed = await analyze(
    'src/a.ts',
    [
      { path: 'src/a.ts', start: 1, end: 2 },
      { path: 'src/extra.ts', start: 2, end: 2 },
    ],
    files,
    read,
  );
  assert.ok(mixed.warnings.some((w) => w.includes('helper')));
  assert.equal(mixed.identical, false);
  assert.ok(inspectSource('src/a.ts', 'const value = ;', files).errors.length);
  assert.deepEqual(
    inspectSource('app/lib/a.dart', "import 'b.dart';", new Set(['app/lib/b.dart'])).edges[0].target,
    'app/lib/b.dart',
  );
});

test('a board is kept per repository and rejects stale or malformed saves', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-bp-board-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const board = { version: 1, repo: 'org/repo', base: '', target: '', parts: [], saved: [], library: [], draft: { commit: '', parts: [] }, axes: [] };
  assert.ok(validBoard(board, 'org/repo'));
  assert.equal(validBoard(board, 'org/other'), false);
  assert.equal(validBoard({ ...board, library: [{ id: 'x', start: 0 }] }, 'org/repo'), false);
  const store = new BoardStore(dir);
  const saved = await store.save('org/repo', board, null);
  assert.ok(saved);
  assert.equal(await store.save('org/repo', board, null), null);
  assert.deepEqual((await new BoardStore(dir).read('ORG/repo')).board, board);
  assert.deepEqual((await readdir(dir)).sort(), ['org__repo.json']);
  const notes = await store.readNotes('org/repo');
  assert.deepEqual(notes, { text: null, revision: null });
  assert.ok(await store.saveNotes('org/repo', 'version: 1\n', null));
  assert.equal(await store.saveNotes('org/repo', 'version: 1\n', null), null);
  assert.equal((await store.readNotes('org/repo')).text, 'version: 1\n');
});

test('relations show who uses a file, through index re-exports', () => {
  const sources = new Map([
    ['src/choice.ts', 'export const toChoice = 1;\nexport const other = 2;'],
    ['src/index.ts', 'export { toChoice } from "./choice";'],
    ['src/send.ts', 'import { toChoice } from "./index";\nconst x = toChoice;'],
    ['src/none.ts', 'import { nothing } from "./index";'],
  ]);
  const files = new Set(sources.keys());
  const modules = new Map([...sources].map(([file, code]) => [file, inspectSource(file, code, files)]));
  assert.deepEqual(relations('src/choice.ts', modules).usedBy, [{ path: 'src/send.ts', names: ['toChoice'] }]);
  assert.deepEqual(relations('src/send.ts', modules).uses.map((u) => u.target), ['src/index.ts']);
  assert.deepEqual(useLines(sources.get('src/send.ts')!, ['toChoice']), [2]);
});
