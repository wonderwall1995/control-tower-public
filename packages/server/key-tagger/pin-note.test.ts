import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { cedFileStem, generateCed, keyinfoHandlers as H } from './keyinfo.ts'
import { makeSessionState } from './context.ts'
import { makeWorkspace } from './workspace.ts'
import type { Ctx } from './context.ts'
import { sectionHash, sectionText } from '../../web/src/key-tagger/pinSource.ts'

test('핀 노트: 출처를 보존하고 키워드를 확인된 노트 링크로 내보낸다', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-pin-'))
  try {
    const ws = makeWorkspace(root)
    const ctx = { ws, state: makeSessionState(), cedDir: () => path.join(root, 'CED') } as unknown as Ctx
    const hash = await sectionHash('# 규칙\n\n잔액은 음수가 아니다\n', '규칙')
    const ref = { path: 'docs/a.md', anchor: '규칙', line: 3, hash }
    H['keynote:save']!(ctx, 'rwa', [
      { title: 'balance', status: 'confirmed' },
      { title: 'draft-note', status: 'draft' },
      { title: '잔액', status: 'confirmed', keywords: ['Balance', 'draft-note', '없음'], source: { type: 'pin', word: '잔액', docs: ['docs/a.md'], refs: [ref, { path: 'x', hash: 'bad' }] } },
    ])
    const saved = (H['keynote:list']!(ctx, 'rwa') as Array<{ title: string; source?: { refs?: unknown[] } }>).find(n => n.title === '잔액')!
    assert.deepEqual(saved.source!.refs, [ref])

    const { dir } = generateCed(ctx, 'rwa')
    const md = fs.readFileSync(path.join(dir, `${cedFileStem('잔액')}.md`), 'utf-8')
    assert.ok(md.endsWith(['## 연결', '', '- [[balance]]', ''].join(String.fromCharCode(10))), md)
    assert.doesNotMatch(md, /\[\[draft-note\]\]/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('절 해시는 그 절의 원문만 본다', async () => {
  const text = '# A\n\none\n\n# B\n\ntwo\n'
  assert.equal(await sectionHash(text, 'a'), await sectionHash(text.replace('two', 'changed'), 'a'))
  assert.notEqual(await sectionHash(text, 'a'), await sectionHash(text.replace('one', 'changed'), 'a'))
  assert.equal(sectionText(text, 'gone'), '')
  assert.equal(await sectionHash(text, 'gone'), '')
})
