import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, Pointer, RefreshCw } from 'lucide-react'
import { SAFE_ROOM_RECENT } from '../../keyTagging'
import { uiId } from '../ui/uiId'

export type Word = { type: 'tag' | 'pin'; word: string; docs: string[] }

// 접은 묶음은 이 브라우저에 기억한다.
const CLOSED = 'kt.words.closed'
const stored = (key: string): string[] => { try { return JSON.parse(localStorage.getItem(key) ?? '[]') } catch { return [] } }
const recentDocs = () => stored(SAFE_ROOM_RECENT)

// Safe-room은 태그·핀의 읽기 전용 제공자다. 기능 폴더를 import하지 않고 HTTP로만 읽는다(REQ-0052).
async function get<T>(path: string): Promise<T> {
  const r = await fetch('/api/safe-room' + path)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

async function loadWords(): Promise<{ words: Word[]; recent: string[] }> {
  const [index, pins] = await Promise.all([
    get<{ notes: { path: string; tags: string[] }[] }>('/index'),
    get<{ pins: { path: string; quote: string }[] }>('/pins'),
  ])
  const found = new Map<string, Word>()
  const add = (type: Word['type'], word: string, doc: string) => {
    const w = found.get(type + word) ?? { type, word, docs: [] }
    if (!w.docs.includes(doc)) w.docs.push(doc)
    found.set(type + word, w)
  }
  for (const n of index.notes) for (const tag of n.tags) add('tag', tag, n.path)
  for (const p of pins.pins) add('pin', p.quote.trim(), p.path)
  const paths = new Set(index.notes.map(n => n.path))
  return { words: [...found.values()].sort((a, b) => a.word.localeCompare(b.word)), recent: recentDocs().filter(p => paths.has(p)).slice(0, 12) }
}

interface Props {
  notes: KeyNote[]
  selectedId: string | null
  disabled: boolean
  onPick: (word: Word) => void
}

export function WordPanel({ notes, selectedId, disabled, onPick }: Props) {
  const [data, setData] = useState<Awaited<ReturnType<typeof loadWords>> | null>(null)
  const [error, setError] = useState(false)
  const [tick, setTick] = useState(0)
  const [closed, setClosed] = useState(() => stored(CLOSED))

  useEffect(() => {
    setError(false)
    loadWords().then(setData).catch(() => setError(true))
  }, [tick])

  const toggle = (id: string, open: boolean) => {
    if (open !== closed.includes(id)) return
    const next = open ? closed.filter(c => c !== id) : [...closed, id]
    setClosed(next)
    localStorage.setItem(CLOSED, JSON.stringify(next))
  }

  const section = (id: string, label: string, count: number, children: ReactNode) => (
    <details className="kn-group" open={!closed.includes(id)} onToggle={e => toggle(id, e.currentTarget.open)}>
      <summary className="kn-section-title" {...uiId(`KI.words-${id}`)}><ChevronRight size={12} />{label} <span className="kn-count">{count}</span></summary>
      <div className="kn-group-list">{children}</div>
    </details>
  )

  const group = (type: Word['type'], label: string) => {
    const list = data?.words.filter(w => w.type === type) ?? []
    return section(type, label, list.length, list.map(w => {
      const note = notes.find(n => n.source?.type === type && n.source.word === w.word)
      return (
        <div key={w.word} className={`kn-cand${note && note.id === selectedId ? ' kn-note--active' : ''}`} title={`${w.word}\n${w.docs.join('\n')}`} {...uiId('KI.word', w.word)}>
          {note && <span className={`kn-status kn-status--${note.status === 'confirmed' ? 'confirmed' : 'draft'}`}>{note.status === 'confirmed' ? '확인' : note.status === 'suspended' ? '보류' : '초안'}</span>}
          <span className="kn-cand-title">{type === 'tag' ? '#' : ''}{w.word}</span>
          <span className="kn-cand-count">{w.docs.length}</span>
          <button className="kn-icon-btn kn-icon-btn--ok" disabled={disabled} onClick={() => onPick(w)} title={note ? '노트 열기' : '초안 노트 만들기'}><Pointer size={12} /></button>
        </div>
      )
    }))
  }

  return (
    <div className="kn-words" {...uiId('KI.words')}>
      <div className="kn-section-title">
        Safe-room
        <button className="kn-icon-btn kn-refresh" onClick={() => setTick(t => t + 1)} title="최근 문서·태그·핀 다시 읽기"><RefreshCw size={12} /></button>
      </div>
      <div className="kn-words-list">
        {error && <div className="kn-empty">태그·핀을 읽지 못했어요.</div>}
        {!error && !data && <div className="kn-empty">불러오는 중…</div>}
        {data && <>
          {section('recent', '최근 문서', data.recent.length, data.recent.length
            ? data.recent.map(p => <div key={p} className="kn-cand" title={p}><span className="kn-cand-title">{p.slice(p.lastIndexOf('/') + 1)}</span></div>)
            : <div className="kn-empty">Safe-room에서 문서를 열면 여기에 나옵니다.</div>)}
          {group('tag', '태그')}{group('pin', '핀')}
        </>}
      </div>
    </div>
  )
}
