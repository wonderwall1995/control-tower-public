import { useCallback, useEffect, useState } from 'react'
import { toast } from '../toast'
import type { ContextRequest, ContextTc } from '../keyTagging'
import { isUnknownNote } from '@control-tower/shared/key-tagger/context-since.ts'
import { api } from './api'
import { CedSaveButton } from './components/CedSaveButton'
import { KeyNotesPane, type NotesPane } from './components/KeyNotesPane'
import { Modal } from './components/Modal'
import { uiId } from './ui/uiId'
import './styles.css'

type Check = Awaited<ReturnType<TaggerApi['tcCheck']>>[number]
type Data = Awaited<ReturnType<ContextRequest['load']>>
type FileSources = Record<string, { type: string; path?: string; localPath?: string }>

const KIND = { value: '값', column: '컬럼명', table: '테이블명' }
const where = (h: Check['hits'][number]) => `${h.fileName.replace(/\.csv$/i, '')}${h.columnKey ? `.${h.columnKey}` : ''} (${KIND[h.kind]})`
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const fail = (label: string) => (e: unknown) => { toast.error(`${label}: ${message(e)}`, { id: 'kt-context' }) }
// 고른 스냅샷·제품은 이 브라우저에 남긴다.
const saved = (key: string, values: string[], fallback: string) => {
  const v = localStorage.getItem(`tc.terms.${key}`)
  return v !== null && values.includes(v) ? v : fallback
}

// TC `맥락 관리`(REQ-0084): Key 노트 화면(후보·노트 / 편집기 / 낱말 열)을 그대로 쓰고, 낱말 열에 Suite별 TC 맥락을 둔다.
export default function ContextModal({ request, onClose }: { request: ContextRequest; onClose: () => void }) {
  const [options, setOptions] = useState<{ snapshots: string[]; products: string[] } | null>(null)
  const [data, setData] = useState<Data | null>(null)
  const [preset, setPreset] = useState<{ product?: string; fileSources?: FileSources } | null>(null)
  const [product, setProduct] = useState('')       // '' = 미분류
  const [snapshot, setSnapshot] = useState('')
  const [checks, setChecks] = useState(new Map<string, Check>())
  const [picked, setPicked] = useState<{ suite: string; word: string } | null>(null)
  const [error, setError] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    Promise.all([api.tcOptions(), request.load(), api.localLoad().catch(() => null)]).then(([o, d, p]) => {
      setOptions(o)
      setData(d)
      setPreset(p as { product?: string; fileSources?: FileSources } | null)
      setProduct(saved('product', ['', ...o.products], o.products[0] ?? ''))
      setSnapshot(saved('snapshot', o.snapshots, o.snapshots[0] ?? ''))
    }).catch(e => setError(message(e)))
  }, [request])

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const choose = (key: 'product' | 'snapshot', value: string) => {
    localStorage.setItem(`tc.terms.${key}`, value)
    if (key === 'product') setProduct(value)
    else { setSnapshot(value); setChecks(new Map()) }
  }

  const check = useCallback(async (from: Data) => {
    if (!snapshot) throw new Error('DB 스냅샷이 없어요. KT에서 DB를 먼저 내려받아 주세요.')
    const words = [...new Set(from.tcs.flatMap(t => t.words))]
    setChecks(new Map((await api.tcCheck(snapshot, words)).map(r => [r.word, r])))
  }, [snapshot])

  const run = async (label: string, work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try { await work() } catch (e) { fail(label)(e) } finally { setBusy(false) }
  }

  const tcsOf = (suite: string, word: string): ContextTc[] => data?.tcs.filter(t => t.suite === suite && t.words.includes(word)) ?? []
  // Suite가 여럿이면 TC ID가 겹치므로 Suite 이름을 붙인다.
  const label = (t: ContextTc) => (data && data.suites.length > 1 ? `${t.suite}/${t.id}` : t.id)
  const noteOf = (pane: NotesPane, word: string) =>
    pane.notes.find(n => n.status !== 'suspended' && (n.source?.type === 'tc' ? n.source.word === word : n.title === word))

  const tc = (pane: NotesPane) => {
    const write = (word: string, tcs: ContextTc[]) =>
      run('문서 작성', () => pane.create(() => api.tcAddTerm(product || null, word, tcs.map(label), snapshot || null)))
    const create = () => {
      if (!title.trim()) return
      setPicked(null)
      void write(title.trim(), []).then(() => setTitle(''))
    }
    const aside = (
      <div className="kn-words">
        <div className="kn-section-title">새 Json 문서</div>
        <div className="kn-context-new">
          <input className="kn-input" value={title} placeholder="문서 제목" onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) create() }} {...uiId('TC.new-title')} />
          <button className="kn-link" disabled={busy || pane.disabled || !title.trim()} onClick={create} {...uiId('TC.new')}>작성</button>
        </div>
        <div className="kn-section-title">
          TC 맥락
          <button className="kn-link kn-refresh" disabled={busy || !data} onClick={() => run('DB 검증', () => check(data!))} {...uiId('TC.check')}>DB 검증</button>
        </div>
        <div className="kn-words-list" {...uiId('TC.words')}>
          {data?.suites.map(suite => {
            const words = [...new Set(data.tcs.filter(t => t.suite === suite).flatMap(t => t.words))]
            return (
              <div key={suite} className="kn-suite">
                <div className="kn-section-title">{suite} <span className="kn-count">{words.length}</span></div>
                {words.length === 0 && <div className="kn-empty">맥락에 적힌 낱말이 없습니다.</div>}
                {words.map(word => {
                  const result = checks.get(word)
                  return (
                    <button
                      key={word}
                      className={`kn-note${picked?.suite === suite && picked.word === word ? ' kn-note--active' : ''}`}
                      disabled={pane.disabled}
                      onClick={() => { setPicked({ suite, word }); pane.select(noteOf(pane, word)?.id ?? null) }}
                      {...uiId('TC.word', word)}
                    >
                      {result && <span className={`kn-status ${result.hits.length ? 'kn-status--confirmed' : 'kn-badge--ref'}`}>{result.hits.length ? '일치' : '없음'}</span>}
                      {noteOf(pane, word) && (isUnknownNote(noteOf(pane, word)!)
                        ? <span className="kn-badge kn-badge--name kn-unknown">정체불명</span>
                        : <span className="kn-badge kn-badge--name">용어</span>)}
                      <span className="kn-cand-title">{word}</span>
                      <span className="kn-cand-count">TC {tcsOf(suite, word).length}개</span>
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    )

    if (!picked) return { aside, head: null }
    const { suite, word } = picked
    const tcs = tcsOf(suite, word)
    const result = checks.get(word)
    const note = noteOf(pane, word)
    const linked = note?.source?.type === 'tc' && tcs.every(t => note.source!.docs.includes(label(t)))
    const accept = (to: string) => run('수정 반영', async () => {
      await request.accept(tcs, word, to)
      const next = await request.load()
      setData(next)
      await check(next)
      setPicked({ suite, word: to })
      pane.select(noteOf(pane, to)?.id ?? null)
      toast.success(`TC ${tcs.length}개의 맥락을 '${to}'(으)로 고쳤어요.`, { id: 'kt-context' })
    })
    const head = (
      <div className="kn-field" {...uiId('TC.head')}>
        <div className="kn-actions">
          <b>{word}</b>
        </div>
        {(!note || (note.source?.type === 'tc' && !linked)) && (
          <button className="kn-context-primary" disabled={busy || pane.disabled || tcs.length === 0} {...uiId('TC.create')}
            onClick={() => write(word, tcs)}>{note ? '이 TC도 문서에 연결' : 'Json 문서 작성'}</button>
        )}
        <div className="kn-members">{tcs.map(t => <span key={t.id} className="kn-member">{t.id}</span>)}</div>
        {result && (result.hits.length
          ? <span className="kn-hint">DB에 있음: {result.hits.map(where).join(', ')}</span>
          : <>
            <span className="kn-hint">DB에 없음. {result.suggestions.length ? `누르면 TC ${tcs.length}개의 맥락을 고칩니다.` : '비슷한 낱말도 없습니다.'}</span>
            <div className="kn-members">
              {result.suggestions.map(s => <button key={s.term} className="kn-link" disabled={busy} onClick={() => accept(s.term)} {...uiId('TC.accept', s.term)}>{s.term} · {s.score}점</button>)}
            </div>
          </>)}
      </div>
    )
    return { aside, head }
  }

  return (
    // display: contents — KT의 색·글꼴 변수만 물려주고 상자는 만들지 않는다.
    <div className="kt-root kt-context" style={{ display: 'contents' }}>
      <Modal title="맥락 관리" uiCode="TC" onClose={onClose} cardClassName="keyinfo-modal-card">
        <div className="keyinfo-product-bar">
          {options?.products.map(p => <button key={p} className={`keyinfo-product-bar-btn${product === p ? ' keyinfo-product-bar-btn--active' : ''}`} onClick={() => choose('product', p)}>{p}</button>)}
          <button className={`keyinfo-product-bar-btn keyinfo-product-bar-btn--issue${product === '' ? ' keyinfo-product-bar-btn--active' : ''}`} onClick={() => choose('product', '')}>미분류</button>
          <CedSaveButton product={product || null} />
          <select className="kn-input kn-context-snapshot" aria-label="DB 스냅샷" value={snapshot} onChange={e => choose('snapshot', e.target.value)} {...uiId('TC.snapshot')}>
            {options?.snapshots.map(s => <option key={s} value={s}>DB 스냅샷: {s}</option>)}
          </select>
        </div>
        {error && <div className="kn-empty" role="alert">{error}</div>}
        {options && (
          <KeyNotesPane
            product={product || null}
            schema={{}}
            fileSources={preset?.product === product ? preset.fileSources ?? null : null}
            tc={tc}
          />
        )}
      </Modal>
    </div>
  )
}
