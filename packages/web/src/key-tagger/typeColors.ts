// Type별 색상 (REQ-0030): 컬럼 타입을 역할로 묶어 머리글과 범례에 같은 색을 준다. 같은 타입 글자는 언제나 같은 색이다.
// 고른 색은 공통 설정의 kt-types 구역(.local/settings)에 저장하고, Settings › KT에서 바꾸면 열린 그리드에 바로 보인다.
import { useSyncExternalStore } from 'react'

export type TypeRole = 'id' | 'number' | 'text' | 'date' | 'boolean' | 'json' | 'email' | 'phone' | 'other'
export const TYPE_ROLES: { key: TypeRole; label: string; types: string; color: string }[] = [
  { key: 'id', label: 'ID', types: 'id · uuid', color: '#b5ead7' },
  { key: 'number', label: '숫자', types: 'int · bigint · decimal · float', color: '#aedff7' },
  { key: 'text', label: '글자', types: 'string · text · varchar', color: '#f3e2c7' },
  { key: 'date', label: '날짜·시간', types: 'date · timestamp · time', color: '#d4c5f9' },
  { key: 'boolean', label: '참·거짓', types: 'boolean', color: '#ffcfa8' },
  { key: 'json', label: '구조', types: 'json · 배열', color: '#f9c6dc' },
  { key: 'email', label: '이메일', types: 'email', color: '#ffc2c2' },
  { key: 'phone', label: '전화번호', types: 'phone', color: '#fff1a8' },
  { key: 'other', label: '그 밖', types: 'enum · bytea · unknown', color: '#d5dbe3' },
]

// 위에서부터 먼저 맞는 역할. 배열(int[])은 원소가 아니라 구조로 본다.
const RULES: [TypeRole, RegExp][] = [
  ['json', /json|\[\]|^_|array|struct|^map|object$/],
  ['id', /^id$|uuid|objectid/],
  ['date', /date|time/],
  ['number', /^(small|big|medium|tiny|unsigned )?int(eger|\d|\b)|number|numeric|decimal|float|double|real|serial|money/],
  ['boolean', /bool/],
  ['email', /email/],
  ['phone', /phone/],
  ['text', /string|text|char/],
]
export function roleOf(type: string): TypeRole {
  const t = type.trim().toLowerCase()
  return RULES.find(([, re]) => re.test(t))?.[0] ?? 'other'
}

/** 색 위에 놓을 글자색: 검정과 흰색 중 대비가 큰 쪽. */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.179 ? '#000000' : '#ffffff'
}

export type TypeColors = Record<TypeRole, string>
export const DEFAULT_COLORS = Object.fromEntries(TYPE_ROLES.map((r) => [r.key, r.color])) as TypeColors
const HEX = /^#[0-9a-f]{6}$/i
const withDefaults = (saved: Record<string, unknown> | undefined): TypeColors =>
  Object.fromEntries(TYPE_ROLES.map((r) => [r.key, HEX.test(String(saved?.[r.key] ?? '')) ? String(saved![r.key]) : r.color])) as TypeColors

const URL = '/api/settings/section/kt-types'
let colors = DEFAULT_COLORS
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
const set = (next: TypeColors) => { colors = next; listeners.forEach((l) => l()) }

function subscribe(listener: () => void) {
  listeners.add(listener)
  // 읽지 못하면 기본 색으로 둔다. 다음에 화면이 열릴 때 다시 읽는다.
  loading ??= fetch(URL).then(async (r) => { if (!r.ok) throw new Error(); set(withDefaults((await r.json() as { values: Record<string, unknown> }).values)) }).catch(() => { loading = null })
  return () => { listeners.delete(listener) }
}
export const useTypeColors = (): TypeColors => useSyncExternalStore(subscribe, () => colors)

export function typeStyle(all: TypeColors, type: string): { background: string; color: string } {
  const background = all[roleOf(type)]
  return { background, color: inkOn(background) }
}

/** 화면에는 바로 적용하고 저장한다. 기본값과 같은 색은 비워 두어, 나중에 기본 색이 바뀌면 따라가게 한다. */
export function previewTypeColors(next: TypeColors) { set(next) }
export async function saveTypeColors(next: TypeColors): Promise<void> {
  const values = Object.fromEntries(TYPE_ROLES.map((r) => [r.key, next[r.key].toLowerCase() === r.color ? '' : next[r.key].toLowerCase()]))
  const response = await fetch(URL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values }) })
  if (!response.ok) throw new Error(response.status === 400 || response.status === 404 ? '서버를 재시작해야 저장할 수 있어요' : `저장 실패 ${response.status}`)
}
