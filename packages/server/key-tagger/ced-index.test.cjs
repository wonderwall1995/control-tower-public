const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { makeWorkspace } = require('./workspace.ts')
const { makeSessionState } = require('./context.ts')
const { keyinfoHandlers } = require('./keyinfo.ts')
const { writeCedIndex } = require('./cedIndex.ts')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ced-index-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const notesPath = path.join(root, 'docs/keyinfo/sample/keynotes.json')
  fs.mkdirSync(path.dirname(notesPath), { recursive: true })
  const notes = [{ id: 'sample-note', title: 'sampleKey', definition: '한 줄 정의',
    status: 'confirmed', body: '설명', valueMeanings: '값 의미',
    members: [{ fileName: 'sample.csv', columnKey: 'sampleKey' }],
    createdAt: '2001-01-01T00:00:00.000Z', updatedAt: '2001-01-01T00:00:00.000Z' }]
  const save = () => fs.writeFileSync(notesPath, JSON.stringify({ notes }))
  save()
  // control-tower: the desktop main is gone; call the same core handler with a desktop-like ctx (CED under <root>/CED).
  const ctx = { ws: makeWorkspace(root), state: makeSessionState(), emit: () => {}, allowOutsidePaths: false, cedDir: () => path.join(root, 'CED') }
  const generate = () => keyinfoHandlers['ced:generate'](ctx, 'sample')
  const file = path.join(root, 'CED/sample/sample.md')
  const read = () => fs.readFileSync(file, 'utf8')
  const markOld = () => {
    const content = read().replace(/^generated: .+$/m, 'generated: "2001-01-01T00:00:00.000Z"')
    fs.writeFileSync(file, content)
    fs.utimesSync(file, new Date('2001-01-01T00:00:00Z'), new Date('2001-01-01T00:00:00Z'))
    return { content, mtime: fs.statSync(file).mtimeMs }
  }
  return { root, notes, save, generate, file, read, markOld }
}

test('a tag note survives column-pin pruning and exports its documents', t => {
  const f = fixture(t)
  const ctx = { ws: makeWorkspace(f.root), state: makeSessionState(), emit: () => {}, allowOutsidePaths: false, cedDir: () => path.join(f.root, 'CED') }
  const source = { type: 'tag', word: 'pay', docs: ['docs/a.md', 'docs/a.md'] }
  keyinfoHandlers['keynote:save'](ctx, null, [{ id: 'kn_tag', title: 'pay', status: 'confirmed', source }])
  assert.deepEqual(keyinfoHandlers['keynote:pruneByPins'](ctx, null, []), [])
  const [note] = keyinfoHandlers['keynote:list'](ctx, null)
  assert.deepEqual(note.source, { type: 'tag', word: 'pay', docs: ['docs/a.md'] })
  keyinfoHandlers['ced:generate'](ctx, null)
  const doc = fs.readFileSync(path.join(f.root, 'CED/none/pay.md'), 'utf8')
  assert.match(doc, /source: \{"type":"tag","word":"pay"\}/)
  assert.match(doc, /- `docs\/a\.md`/)
})

test('repeated CED generation preserves index bytes, timestamp, and file mtime', t => {
  const f = fixture(t)
  const first = f.generate()
  assert(first.files.includes('sample.md'))
  const before = f.markOld()
  f.generate()
  assert.equal(f.read(), before.content)
  assert.equal(fs.statSync(f.file).mtimeMs, before.mtime)
})

test('definition and confirmed note list changes update the index timestamp', t => {
  const f = fixture(t)
  f.generate()
  const before = f.markOld()
  f.notes[0].definition = '바꾼 정의'
  f.save()
  f.generate()
  assert(f.read().includes('바꾼 정의'))
  assert(!f.read().includes('generated: "2001-01-01T00:00:00.000Z"'))
  assert.notEqual(f.read(), before.content)
  f.markOld()
  f.notes[0].status = 'draft'
  f.save()
  f.generate()
  assert(f.read().includes('notes: 0'))
  assert(!f.read().includes('[[sampleKey]]'))
  assert(!f.read().includes('generated: "2001-01-01T00:00:00.000Z"'))
})

test('note body changes update the note while leaving the unchanged index alone', t => {
  const f = fixture(t)
  f.generate()
  const before = f.markOld()
  f.notes[0].body = '새 본문'
  f.save()
  f.generate()
  assert.equal(f.read(), before.content)
  assert.equal(fs.statSync(f.file).mtimeMs, before.mtime)
  assert(fs.readFileSync(path.join(f.root, 'CED/sample/sampleKey.md'), 'utf8').includes('새 본문'))
})

test('body lines named generated are compared as content', t => {
  const f = fixture(t)
  f.generate()
  const before = f.markOld()
  fs.writeFileSync(f.file, before.content + 'generated: body text\n')
  writeCedIndex(f.file, before.content + 'generated: changed body text\n')
  assert(f.read().endsWith('generated: changed body text\n'))
})

test('missing or invalid generated metadata is regenerated', t => {
  const f = fixture(t)
  f.generate()
  const original = f.read()
  for (const replacement of ['', 'generated: "invalid"', 'generated: "2001-01-01T00:00:00.000Z"\ngenerated: "2001-01-01T00:00:00.000Z"']) {
    fs.writeFileSync(f.file, original.replace(/^generated: .+$/m, replacement))
    f.generate()
    const fields = f.read().match(/^generated: .+$/gm)
    assert.equal(fields.length, 1)
    assert(Number.isFinite(Date.parse(JSON.parse(fields[0].slice('generated: '.length)))))
  }
})
