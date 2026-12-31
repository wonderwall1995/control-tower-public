import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { keyinfoHandlers as H, termScore } from './keyinfo.ts'
import { makeSessionState } from './context.ts'
import { makeWorkspace } from './workspace.ts'
import type { Ctx } from './context.ts'

test('TC 낱말: 대조, 수정 제안, 용어 생성, 검색', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-terms-'))
  try {
    const ws = makeWorkspace(root)
    fs.mkdirSync(path.join(ws.dbDownloadsRoot, 'demo', 'public'), { recursive: true })
    fs.writeFileSync(path.join(ws.dbDownloadsRoot, 'demo', 'public', 'transactions.csv'), 'id,status\n[PK],[NN]\n{string},{string}\n1,accepted\n2,pending\n')
    const ctx = { ws, state: makeSessionState() } as Ctx
    const [exact, wrong, table] = H['tc:check']!(ctx, 'demo', ['accepted', 'Accepted', 'transactions']) as Array<{ hits: Array<{ kind: string }>; suggestions: Array<{ term: string; score: number }> }>
    assert.equal(exact!.hits[0]!.kind, 'value')
    assert.equal(table!.hits[0]!.kind, 'table')
    assert.equal(wrong!.hits.length, 0)
    assert.equal(wrong!.suggestions[0]!.term, 'accepted')
    assert.equal(termScore('ACCEPTED', 'accepted'), 99)
    assert.throws(() => H['tc:check']!(ctx, '../..', ['a']))

    const first = H['tc:addTerm']!(ctx, 'rwa', 'accepted', ['TC-0001'], 'demo') as { id: string }
    const again = H['tc:addTerm']!(ctx, 'rwa', 'accepted', ['TC-0001', 'TC-0002'], null) as { id: string }
    assert.equal(again.id, first.id)
    assert.match(first.id, /^tc_/)
    const [note] = H['keynote:list']!(ctx, 'rwa') as Array<{ source: { type: string; docs: string[] }; members: unknown[] }>
    assert.deepEqual(note!.source.docs, ['TC-0001', 'TC-0002'])
    assert.deepEqual(note!.members, [{ fileName: 'transactions.csv', columnKey: 'status' }])
    assert.deepEqual(H['tc:terms']!(ctx), [{ title: 'accepted', definition: '', product: 'rwa', origin: 'tc', unknown: false }])
    H['keynote:save']!(ctx, 'rwa', [...(H['keynote:list']!(ctx, 'rwa') as object[]), { title: 'old', createdAt: '2026-11-15T00:00:00.000Z' }])
    assert.deepEqual((H['tc:terms']!(ctx) as Array<{ unknown: boolean }>).map((x) => x.unknown), [false, true])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
