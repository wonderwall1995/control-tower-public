import { test } from 'node:test'
import assert from 'node:assert/strict'
import { docOfSheet, isUnsaved, presetOf, textOf } from './openDoc.ts'

const state = { folders: [{ id: 'f', name: 'F', expanded: true }], fileToFolder: { 'a.csv': 'f', 'b.csv': 'f' }, fileSources: {}, allColumnWidths: {}, allPageSettings: {}, hiddenFiles: new Set(['b', 'a']),
  fileComments: {}, allColumnDeletions: {}, allHiddenColumns: {}, lorebookIndex: {}, activeProduct: 'shop' }
const text = (over = {}, categories = ['shop']) => textOf(presetOf({ ...state, ...over }, categories))

test('저장 여부: 폴더 접기·제품 목록·키 순서는 변경이 아니고, 내용 변경은 되돌리면 다시 저장됨 (REQ-0030)', () => {
  const doc = { name: 'shop.json', saved: text() }
  assert.equal(isUnsaved(doc, text({ folders: [{ id: 'f', name: 'F', expanded: false }] })), false)
  assert.equal(isUnsaved(doc, text({ fileToFolder: { 'b.csv': 'f', 'a.csv': 'f' }, hiddenFiles: new Set(['a', 'b']) }, ['other'])), false)
  for (const over of [{ fileComments: { a: '메모' } }, { hiddenFiles: new Set() }, { activeProduct: '' }, { folders: [{ id: 'f', name: 'G', expanded: true }] }]) assert.equal(isUnsaved(doc, text(over)), true)
  assert.equal(isUnsaved(doc, text()), false)
})

test('temp.json은 저장 안 됨이 없고, 읽지 못한 JSON에는 주인을 두지 않는다 (REQ-0030)', () => {
  assert.equal(isUnsaved({ name: 'temp.json', saved: 'x' }, text()), false)
  assert.equal(isUnsaved({ name: 'shop.json', saved: null }, text()), false) // 기준을 잡기 전
  assert.deepEqual(docOfSheet({ isDefault: true, jsonFile: 'temp.json' }, null), { name: null, saved: null })
  assert.equal(docOfSheet({ isDefault: false, jsonFile: 'shop.json' }, presetOf(state, [])).name, 'shop.json')
})
