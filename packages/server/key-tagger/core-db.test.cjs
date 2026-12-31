const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { makeWorkspace } = require('./workspace.ts')
const { makeSessionState } = require('./context.ts')
const { dbHandlers: h, normalizeSlots } = require('./db.ts')

// Web처럼 슬롯을 메모리에만 두는 ctx
function memoryCtx(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'core-db-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let stored = normalizeSlots({ db1: { added: true }, db2: { added: true } })
  return {
    ws: makeWorkspace(root), state: makeSessionState(), emit: () => {}, allowOutsidePaths: false,
    slots: { load: () => structuredClone(stored), save: (s) => { stored = structuredClone(s) } },
  }
}

const cfg = (over = {}) => ({ name: '면접 DB', folderName: 'interview', host: 'db.example.com', port: '5432', database: 'shop', user: 'reader', password: 'pw1', ssh: { host: '', port: '22', username: '', pemPath: '' }, ...over })

test('슬롯 저장: 비밀번호는 돌려주지 않고, 비워 보내면 기존 값을 유지한다', (t) => {
  const ctx = memoryCtx(t)
  h['db:saveSlot'](ctx, 'db1', cfg())
  const view = h['db:loadSlot'](ctx, 'db1')
  assert.equal(view.password, undefined)
  assert.equal(view.hasPassword, true)
  h['db:saveSlot'](ctx, 'db1', cfg({ name: '새 이름', password: '' }))
  assert.equal(ctx.slots.load().db1.password, 'pw1')
  assert.equal(h['db:listSlots'](ctx)[0].name, '새 이름')
})

test('슬롯 저장: 접속 값이 바뀌면 연결 확인 상태를 해제한다', (t) => {
  const ctx = memoryCtx(t)
  h['db:saveSlot'](ctx, 'db1', cfg())
  const all = ctx.slots.load(); all.db1.verified = true; ctx.slots.save(all)
  assert.equal(h['db:saveSlot'](ctx, 'db1', cfg({ name: '이름만' })), true)
  assert.equal(h['db:saveSlot'](ctx, 'db1', cfg({ host: 'other.example.com' })), false)
})

test('잘못된 슬롯 이름은 거절한다', (t) => {
  const ctx = memoryCtx(t)
  assert.throws(() => h['db:loadSlot'](ctx, '../db1'))
})

test('터널이 없는 환경(Web)에서는 SSH를 쓰는 슬롯을 연결하지 않는다', async (t) => {
  const ctx = memoryCtx(t)
  h['db:saveSlot'](ctx, 'db2', cfg({ ssh: { host: 'bastion.example.com', port: '22', username: 'u', pemPath: '/k.pem' } }))
  const r = await h['db:testConnection'](ctx, 'db2')
  assert.equal(r.ok, false)
  assert.match(r.message, /SSH/)
})

test('내보내기 중단 표시는 사용자마다 따로 있다', (t) => {
  const a = memoryCtx(t)
  const b = memoryCtx(t)
  h['db:abortExport'](a)
  assert.equal(a.state.exportAborted, true)
  assert.equal(b.state.exportAborted, false)
})

test('추가한 DB만 있고 최대 12개(REQ-0030): 빈 가장 작은 번호로 추가, 번호는 다시 매기지 않음, 닉네임은 연결 확인·폴더를 건드리지 않음', async (t) => {
  const ctx = memoryCtx(t)
  const ids = () => h['db:listSlots'](ctx).map(s => s.id)
  for (const id of ids()) await h['db:removeSlot'](ctx, id)
  assert.deepEqual(ids(), []) // 처음에는 하나도 없다
  for (const id of ['db1', 'db2', 'db3']) assert.equal(await h['db:addSlot'](ctx), id)
  h['db:saveSlot'](ctx, 'db2', cfg())
  const all = ctx.slots.load(); all.db2.verified = true; ctx.slots.save(all)
  assert.equal(await h['db:renameSlot'](ctx, 'db2', '  운영 DB '), '운영 DB')
  assert.deepEqual(h['db:listSlots'](ctx)[1], { id: 'db2', name: '운영 DB', configured: true, verified: true })
  assert.deepEqual([ctx.slots.load().db2.folderName, ctx.slots.load().db2.password], ['interview', 'pw1'])
  assert.equal(await h['db:renameSlot'](ctx, 'db2', ''), 'DB2')
  await h['db:removeSlot'](ctx, 'db2')
  assert.deepEqual(ids(), ['db1', 'db3'])
  assert.throws(() => h['db:loadSlot'](ctx, 'db2'), /없는 DB 슬롯/)
  await assert.rejects(h['db:renameSlot'](ctx, 'db2', 'x'), /없는 DB 슬롯/)
  assert.equal(await h['db:addSlot'](ctx), 'db2')
  assert.equal(h['db:loadSlot'](ctx, 'db2').hasPassword, false) // 지웠던 비밀번호는 돌아오지 않는다
  assert.equal(await h['db:addSlot'](ctx, 'db7'), 'db7') // Database 창에서 누른 줄(REQ-0065)
  while (ids().length < 12) await h['db:addSlot'](ctx)
  await assert.rejects(h['db:addSlot'](ctx), /최대 12개/)
})

test('예전 저장(REQ-0030 전, 언제나 네 개): 적은 것이 있는 슬롯만 남고 빈 기본 슬롯은 사라진다', () => {
  const empty = (n) => ({ name: `DB${n}`, folderName: `DB${n}`, host: '', port: '5432', database: '', user: '', password: '', ssh: { host: '', port: '22', username: '', pemPath: '' }, ssl: false, verified: false })
  const ids = (saved) => Object.keys(normalizeSlots(saved))
  assert.deepEqual(ids({ db1: { ...empty(1), host: 'h', database: 'd' }, db2: empty(2), db3: { ...empty(3), name: '메모' }, db4: { ...empty(4), password: 'pw' } }), ['db1', 'db3', 'db4'])
  assert.deepEqual(ids({}), [])
  assert.deepEqual(ids({ db2: null, db5: { ...empty(5), added: true } }), ['db5'])
  assert.deepEqual(normalizeSlots(normalizeSlots({ db1: { name: 'a' } })), normalizeSlots({ db1: { name: 'a' } })) // 다시 읽어도 같다
})
