import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inkOn, roleOf, TYPE_ROLES, typeStyle, DEFAULT_COLORS } from './typeColors.ts'

test('타입 글자를 역할로 묶는다: 추정 타입과 DB 타입, 배열, 모르는 타입 (REQ-0030)', () => {
  const cases: Record<string, string[]> = {
    id: ['id', 'uuid', 'UUID'], number: ['number', 'int', 'int4', 'bigint', 'Int', 'numeric(10,2)', 'double precision', 'bigserial'], text: ['text', 'string', 'varchar(255)', 'character varying'],
    date: ['date', 'timestamp', 'timestamptz', 'time without time zone', 'datetime'], boolean: ['boolean', 'bool'], json: ['json', 'jsonb', 'int[]', '_text', 'ARRAY'],
    email: ['email'], phone: ['phone'], other: ['unknown', 'OrderStatus', 'bytea', 'interval', 'point', ''],
  }
  for (const [role, types] of Object.entries(cases)) for (const type of types) assert.equal(roleOf(type), role, type)
})

test('기본 색은 서로 다르고 글자가 읽힌다 (대비 7 이상)', () => {
  const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map(i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
  assert.equal(new Set(TYPE_ROLES.map(r => r.color)).size, TYPE_ROLES.length)
  for (const { key } of TYPE_ROLES) { const s = typeStyle(DEFAULT_COLORS, key); const [a, b] = [light(s.background), light(s.color)].sort((x, y) => y - x); assert.ok((a! + 0.05) / (b! + 0.05) >= 7, key) }
  assert.deepEqual([inkOn('#000000'), inkOn('#ffffff'), inkOn('#1e3a8a')], ['#ffffff', '#000000', '#ffffff'])
})
