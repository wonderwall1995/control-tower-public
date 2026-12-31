import { useEffect, useState } from 'react'
import { uiId } from '../ui/uiId'
import { sectionHash } from '../pinSource'

type Pin = { path: string; anchor: string; line: number; quote: string }

// Safe-room은 HTTP로만 읽는다(REQ-0052).
async function get<T>(path: string): Promise<T | null> {
  const r = await fetch('/api/safe-room' + path)
  if (r.status === 404) return null
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

// 핀 노트의 출처(문서·절·줄·해시)를 사람 입력 없이 남기고, 절의 원문이 달라졌으면 알린다(REQ-0100).
export function PinOrigin({ source, onRefs }: { source: KeyNoteSource; onRefs: (refs: KeyNoteRef[]) => void }) {
  const [changed, setChanged] = useState<string[]>([])
  const [current, setCurrent] = useState<KeyNoteRef[]>([])
  const key = JSON.stringify([source.word, source.docs, source.refs])

  useEffect(() => {
    let stale = false
    const run = async () => {
      const pins = (await get<{ pins: Pin[] }>('/pins'))?.pins ?? []
      const here = pins.filter(p => p.quote.trim() === source.word && source.docs.includes(p.path))
      const texts = new Map<string, string>()
      const hashOf = async (path: string, anchor: string) => {
        if (!texts.has(path)) texts.set(path, (await get<{ text: string }>('/note?path=' + encodeURIComponent(path)))?.text ?? '')
        return sectionHash(texts.get(path)!, anchor)
      }
      const known = source.refs ?? []
      const diff: string[] = []
      for (const r of known) if (await hashOf(r.path, r.anchor) !== r.hash) diff.push(`${r.path}${r.anchor ? '#' + r.anchor : ''}`)
      // 다시 확인하면 지금 핀의 위치를, 핀을 지웠으면 기존 위치를 새 해시로 남긴다.
      const now: KeyNoteRef[] = []
      for (const p of here.length ? here : known) {
        const hash = await hashOf(p.path, p.anchor)
        if (hash && !now.some(r => r.path === p.path && r.anchor === p.anchor)) now.push({ path: p.path, anchor: p.anchor, line: p.line, hash })
      }
      if (stale) return
      setChanged(diff)
      setCurrent(now)
      const added = now.filter(n => !known.some(r => r.path === n.path && r.anchor === n.anchor))
      // 처음 보는 위치만 더한다. 기존 해시는 사용자가 확인하기 전까지 그대로 둔다.
      if (added.length && !diff.length) onRefs([...known, ...added])
    }
    run().catch(() => {})
    return () => { stale = true }
  }, [key])  // eslint-disable-line react-hooks/exhaustive-deps

  if (!changed.length) return null
  return (
    <div className="kn-stale" role="alert" {...uiId('KI.source-changed')}>
      <span>원문이 바뀌었으니 다시 확인하세요: {changed.join(', ')}</span>
      <button type="button" className="kn-link" onClick={() => { setChanged([]); onRefs(current) }}>확인함</button>
    </div>
  )
}
