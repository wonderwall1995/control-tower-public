import { CHANNELS } from '@control-tower/shared/key-tagger/channels.ts'

// Web용 TaggerApi. 같은 약속을 HTTP로 구현한다.
//   일반 함수   → POST /api/call/<채널> { args }
//   진행률 구독 → GET /api/events (SSE) 하나를 열어 채널별로 나눠 준다
//   파일 올리기 → POST /api/upload?name=
// 서버에 없는 기능(데스크톱 전용)은 서버가 404로 답하고, 여기서는 오류로 바꾼다. 화면은 caps로 그 버튼을 숨긴다.

// control-tower 서버의 Key-tagger 경로. 모든 요청에 같은 출처 화면만 받는 세션 토큰을 붙인다.
const BASE = '/api/key-tagger'
let tokenPromise: Promise<string> | null = null
function token(): Promise<string> {
  tokenPromise ??= fetch(`${BASE}/session`, { credentials: 'same-origin' })
    .then(r => r.json() as Promise<{ token?: string }>)
    .then(b => { if (!b.token) throw new Error('Key-tagger 세션을 받지 못했습니다.'); return b.token })
    .catch(e => { tokenPromise = null; throw e })
  return tokenPromise
}

// 토큰을 붙여 보낸다. 서버를 다시 켜면 토큰이 바뀌어 403이 오므로, 새 토큰으로 한 번만 다시 보낸다.
// 403은 서버가 처리하기 전에 거절한 것이라 다시 보내도 같은 작업이 두 번 되지 않는다.
async function send(path: string, init: { headers?: Record<string, string>; body: BodyInit }): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { ...init.headers, 'X-Key-Tagger-Token': await token() },
      credentials: 'same-origin',
      body: init.body,
    })
    if (res.status !== 403) return res
    tokenPromise = null
    if (attempt > 0) throw new Error('Key-tagger 세션을 확인하지 못했습니다. 페이지를 새로고침해 주세요.')
  }
}

async function call(channel: string, args: unknown[]): Promise<unknown> {
  const res = await send(`/call/${encodeURIComponent(channel)}`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args }) })
  if (res.status === 404) throw new Error('이 환경에서는 쓸 수 없는 기능입니다.')
  if (res.status === 413) throw new Error('요청이 너무 큽니다.')
  const body = await res.json().catch(() => null) as { ok: boolean; value?: unknown; error?: string } | null
  if (!body) throw new Error('서버 응답을 읽지 못했습니다.')
  if (!body.ok) throw new Error(body.error || '요청이 실패했습니다.')
  return body.value
}

async function upload(file: File): Promise<{ name: string; path: string }> {
  const res = await send(`/upload?name=${encodeURIComponent(file.name)}`, { body: file })
  if (res.status === 413) throw new Error('파일이 너무 큽니다.')
  const body = await res.json().catch(() => null) as { ok: boolean; value?: { name: string; path: string }; error?: string } | null
  if (!body?.ok || !body.value) throw new Error(body?.error || '파일을 올리지 못했습니다.')
  return body.value
}

// 파일 선택 창(브라우저). 고르지 않고 닫으면 null.
function pickCsvFiles(): Promise<File[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv,text/csv'
    input.multiple = true
    input.addEventListener('change', () => resolve(input.files && input.files.length > 0 ? Array.from(input.files) : null))
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
}

// ── 진행률 알림 (SSE) ─────────────────────────────────────────────────────────
type Listener = (data: unknown) => void
const listeners = new Map<string, Listener>()
let source: EventSource | null = null

let connecting = false

// 알림 연결 하나를 연다. 서버가 다시 켜져 토큰이 바뀌면 브라우저의 자동 재접속이 403으로 끝나므로(CLOSED),
// 그때 토큰을 새로 받아 다시 연다.
function connect() {
  if (source || connecting || listeners.size === 0) return
  connecting = true
  token().then(t => {
    connecting = false
    if (source || listeners.size === 0) return
    // EventSource는 머리글을 못 붙여서 토큰을 쿼리로 보낸다.
    const es = new EventSource(`${BASE}/events?token=${encodeURIComponent(t)}`, { withCredentials: true })
    source = es
    es.onmessage = (e) => {
      try {
        const { channel: ch, data } = JSON.parse(e.data) as { channel: string; data: unknown }
        listeners.get(ch)?.(data)
      } catch { /* 형식이 다른 알림은 버린다. */ }
    }
    es.onerror = () => {
      if (es.readyState !== EventSource.CLOSED || source !== es) return
      source = null
      tokenPromise = null
      setTimeout(connect, 2000)
    }
  }, () => { connecting = false; setTimeout(connect, 5000) })
}

function subscribe(channel: string, cb: Listener) {
  listeners.set(channel, cb)
  connect()
}

function unsubscribe(channel: string) {
  listeners.delete(channel)
  if (listeners.size === 0 && source) {
    source.close()
    source = null
  }
}

// ── 조립 ──────────────────────────────────────────────────────────────────────
const special: Partial<TaggerApi> = {
  openCsv: async () => {
    const files = await pickCsvFiles()
    return files ? Promise.all(files.map(upload)) : null
  },
  importDroppedFile: (file: File) => upload(file),
  onExportProgress: (cb) => subscribe('db:exportProgress', cb as Listener),
  offExportProgress: () => unsubscribe('db:exportProgress'),
  onKeyinfoProgress: (cb) => subscribe('keyinfo:progress', cb as Listener),
  offKeyinfoProgress: () => unsubscribe('keyinfo:progress'),
  // 파일 선택 창 대신 경로를 받는다. 서버가 같은 PC에서 그 파일을 읽는다.
  sshPickPemFile: async () => window.prompt('PEM 키 파일의 절대 경로 (이 PC 기준)')?.trim() || null,
}

export function createHttpApi(): TaggerApi {
  const api: Record<string, unknown> = { ...special }
  for (const [method, channel] of Object.entries(CHANNELS)) {
    if (method in api) continue
    api[method] = (...args: unknown[]) => call(channel, args)
  }
  return api as unknown as TaggerApi
}
